// Verify local media and execute the final FFmpeg instructions issued by Laicut.
//
// This is the render driver of the Laicut skill 0.8.1, written again in
// Node.js: the same checks in the same order, the same limits, the same
// messages, the same private files. The first driver needed another
// interpreter and could not run on Windows; this one needs only Node.js, and
// no package. Below, "the first driver" means that program. Two ways to use it:
//
//   import { probe, execute, checkWriter } from './render-driver.mjs'
//
//   node render-driver.mjs --probe | --execute      one JSON request on stdin, one JSON answer on stdout
//   node render-driver.mjs --check-delivery PROJECT WATCH alive|gone     prints starting, running or stopped
//
// The second way is the protocol of the first driver, word for word.
//
// The first driver kept one writer at a time with a file lock (flock), which
// the system drops when the process ends. Node.js has no such lock. Here the
// writer leaves its process number and a mark of when that process started;
// "still running" is then asked of the system. See "one writer at a time"
// below for what that changes.

import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants, readFileSync, readlinkSync, rmSync, writeSync } from 'node:fs';
import { chmod, copyFile, link, lstat, mkdir, mkdtemp, open, readFile, readdir, readlink, rename, rm, stat, statfs, symlink } from 'node:fs/promises';
import net from 'node:net';
import { homedir, hostname, tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { findMediaTool, mediaInput, mediaToolEnv } from './media-tools.mjs';
import { ownerOnly, windows } from './platform.mjs';
import { discard, projectDirectory } from './private-state.mjs';

const SOURCE_ID = /^src_(?:0|[1-9][0-9]{0,7})$/;
const SHA256 = /^[0-9a-f]{64}$/;
const MOV_OPTIONS = ['-protocol_whitelist', 'file', '-format_whitelist', 'mov', '-f', 'mov',
  '-enable_drefs', '0', '-use_absolute_path', '0'];
const MAX_RANGES = 160;
const MAX_SOURCE_SECONDS = 86400;
const MAX_FRAMES = MAX_SOURCE_SECONDS * 240;
const MAX_REQUEST = 2 * 1024 * 1024;
const BLOCK = 1024 * 1024;

/** A failure the owner may read: trusted text without names of files, saved words or decoder messages. */
export class InputError extends Error {}

/** What is said about every other failure. Nothing of the failure itself is shown. */
export const GENERIC_FAILURE = 'Render stopped: invalid media, an incomplete FFmpeg encode, or output validation failed.';

/** The one line a failed render may print. */
export const STOPPED = 'The render was stopped. No video was made.';
let stopping = false;
export const failureText = error => stopping ? STOPPED : error instanceof InputError ? error.message : GENERIC_FAILURE;

// ---- values, read as the first driver read them
//
// A request reached the first driver as JSON text written by JSON.stringify. The
// functions below give a JavaScript value the meaning it has after that trip.

// value[key] on a dictionary. A missing key, or a value that is no dict, is an unexpected failure.
function at(value, key) {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, key)) throw new Error('missing value');
  return value[key];
}
const isDict = value => value !== null && typeof value === 'object' && !Array.isArray(value);
// A whole number, as the first driver told one from a fraction. JSON.stringify writes a whole number below 1e21 without a point.
const isInt = value => typeof value === 'number' && Number.isInteger(value) && Math.abs(value) < 1e21;
const isNumber = value => typeof value === 'number';
// A number in a comparison or a sum. True counts as 1; anything else is an unexpected failure.
function number(value) {
  if (typeof value === 'number') return value;
  if (typeof value === 'boolean') return Number(value);
  throw new Error('not a number');
}
const positive = (value, upper) => isNumber(value) && Number.isFinite(value) && 0 < value && value <= upper;

// A fraction read from what ffprobe prints, by the first driver's rules.
function pyFloat(value) {
  if (typeof value === 'number') return value;
  if (typeof value === 'boolean') return Number(value);
  if (typeof value !== 'string') throw new Error('not a number');
  const text = value.replace(/^[ \t\n\r\v\f]+|[ \t\n\r\v\f]+$/g, '');
  if (/^[-+]?(?:[0-9]+(?:_[0-9]+)*\.?(?:[0-9]+(?:_[0-9]+)*)?|\.[0-9]+(?:_[0-9]+)*)(?:[eE][-+]?[0-9]+(?:_[0-9]+)*)?$/.test(text)) return Number(text.replaceAll('_', ''));
  const named = /^([-+]?)(inf|infinity|nan)$/i.exec(text);
  if (!named) throw new Error('not a number');
  return named[2].toLowerCase() === 'nan' ? NaN : named[1] === '-' ? -Infinity : Infinity;
}

// A whole number read from what ffprobe prints, by the first driver's rules.
function pyInt(value) {
  if (typeof value === 'boolean') return Number(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('not an integer');
    return Math.trunc(value);
  }
  if (typeof value !== 'string' || !/^[ \t\n\r\v\f]*[-+]?[0-9]+(?:_[0-9]+)*[ \t\n\r\v\f]*$/.test(value)) throw new Error('not an integer');
  return Number(BigInt(value.replace(/[ \t\n\r\v\f_+]/g, '')));
}

// Are two values that came out of JSON equal, by the first driver's rules (true equals 1).
function pyEqual(a, b) {
  if (typeof a === 'boolean') a = Number(a);
  if (typeof b === 'boolean') b = Number(b);
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return a === b;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((item, index) => pyEqual(item, b[index]));
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && pyEqual(a[key], b[key]));
}

// Six digits after the point. Rounds the exact binary value, halves to the even digit (toFixed rounds halves up).
export function fixed6(value) {
  if (!Number.isFinite(value)) throw new Error('not a finite number');
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, Math.abs(value));
  const bits = view.getBigUint64(0);
  const exponent = Number((bits >> 52n) & 0x7ffn);
  const fraction = bits & ((1n << 52n) - 1n);
  const mantissa = exponent === 0 ? fraction : fraction | (1n << 52n);
  const power = exponent === 0 ? -1074 : exponent - 1075;
  let numerator = mantissa * 1000000n, denominator = 1n;
  if (power >= 0) numerator <<= BigInt(power); else denominator <<= BigInt(-power);
  let whole = numerator / denominator;
  const twice = (numerator % denominator) * 2n;
  if (twice > denominator || (twice === denominator && (whole & 1n))) whole += 1n;
  const digits = whole.toString().padStart(7, '0');
  return (value < 0 || Object.is(value, -0) ? '-' : '') + digits.slice(0, -6) + '.' + digits.slice(-6);
}

// A number as text. A fraction that happens to be whole keeps its ".0".
function pyText(value, wasInt) {
  const text = String(value);
  return wasInt || !/^-?[0-9]+$/.test(text) ? text : text + '.0';
}

// Exact fractions of whole numbers of any size.
const gcd = (a, b) => { while (b) [a, b] = [b, a % b]; return a < 0n ? -a : a; };
const floorDiv = (a, b) => { const q = a / b; return (a % b !== 0n && ((a < 0n) !== (b < 0n))) ? q - 1n : q; };
class Fraction {
  constructor(n, d = 1n) {
    if (d === 0n) throw new Error('zero denominator');
    if (d < 0n) { n = -n; d = -d; }
    const g = gcd(n, d) || 1n;
    this.n = n / g; this.d = d / g;
  }
  static parse(text) {
    if (typeof text === 'boolean') return new Fraction(text ? 1n : 0n);
    if (typeof text === 'number') {
      // A number is taken exactly as it is stored.
      if (!Number.isFinite(text)) throw new Error('not a fraction');
      let d = 1n;
      while (!Number.isInteger(text)) { text *= 2; d *= 2n; }
      return new Fraction(BigInt(text), d);
    }
    if (typeof text !== 'string') throw new Error('not a fraction');
    const m = /^\s*([-+]?)(?=\d|\.\d)(\d*)(?:(?:\/(\d+))?|(?:\.(\d*))?(?:E([-+]?\d+))?)\s*$/i.exec(text);
    if (!m) throw new Error('not a fraction');
    let n = BigInt(m[2] || '0'), d = 1n;
    if (m[3] !== undefined) d = BigInt(m[3]);
    else {
      if (m[4]) { d = 10n ** BigInt(m[4].length); n = n * d + BigInt(m[4]); }
      const e = Number(m[5] ?? 0);
      if (Math.abs(e) > 5000) throw new Error('not a fraction');
      if (e >= 0) n *= 10n ** BigInt(e); else d *= 10n ** BigInt(-e);
    }
    return new Fraction(m[1] === '-' ? -n : n, d);
  }
  times(other) { return new Fraction(this.n * other.n, this.d * other.d); }
  over(other) { return new Fraction(this.n * other.d, this.d * other.n); }
  minus(other) { return new Fraction(this.n * other.d - other.n * this.d, this.d * other.d); }
  abs() { return new Fraction(this.n < 0n ? -this.n : this.n, this.d); }
  compare(other) { const side = this.n * other.d - other.n * this.d; return side < 0n ? -1 : side > 0n ? 1 : 0; }
  equals(other) { return this.n === other.n && this.d === other.d; }
  toNumber() { return Number(this.n) / Number(this.d); }
  limitDenominator(max) {
    if (this.d <= max) return this;
    let p0 = 0n, q0 = 1n, p1 = 1n, q1 = 0n, n = this.n, d = this.d;
    for (;;) {
      const a = floorDiv(n, d), q2 = q0 + a * q1;
      if (q2 > max) break;
      [p0, q0, p1, q1] = [p1, q1, p0 + a * p1, q2];
      [n, d] = [d, n - a * d];
    }
    const k = floorDiv(max - q0, q1);
    const bound1 = new Fraction(p0 + k * p1, q0 + k * q1), bound2 = new Fraction(p1, q1);
    return bound2.minus(this).abs().compare(bound1.minus(this).abs()) <= 0 ? bound2 : bound1;
  }
}
const whole = n => new Fraction(BigInt(n));

// A UUID in any of its spellings, written the usual way.
function pyUuid(text) {
  if (typeof text !== 'string') throw new Error('not a UUID');
  const hex = text.replace('urn:', '').replace('uuid:', '').replace(/^[{}]+|[{}]+$/g, '').replaceAll('-', '');
  if (!/^[0-9a-fA-F]{32}$/.test(hex)) throw new Error('not a UUID');
  const h = hex.toLowerCase();
  return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join('-');
}

// ---- the programs

const running = new Set();

// Start ffmpeg or ffprobe and wait. Nothing it prints as an error is kept or
// shown. A program that takes too long, or ends with an error, is a failure.
// `silent`: the program must also say nothing on its error output.
// A long FFmpeg run gets a guard: a small process that holds a pipe from this one. When this process
// ends without having said "done" (killed outright, a crash, the power button of an agent's host),
// the pipe closes and the guard ends FFmpeg, which would otherwise encode on for hours with nobody waiting.
const GUARD = "const p=Number(process.argv[1]);let s='';const k=()=>{if(!s.includes('done')){try{process.kill(p,'SIGKILL')}catch{}}process.exit(0)};" +
  "process.stdin.on('data',d=>{s+=d});process.stdin.on('end',k);process.stdin.on('error',k);";
function guardOf(child) {
  if (process.env.LAICUT_RENDER_GUARD === '0' || child.pid === undefined) return null;
  try {
    const guard = spawn(process.execPath, ['-e', GUARD, String(child.pid)], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true, detached: !windows });
    guard.on('error', () => {});
    guard.stdin.on('error', () => {});
    guard.unref(); guard.stdin.unref?.();
    return guard;
  } catch { return null; }
}

function run(tool, args, { cwd, timeout, output = 'ignore', limit = 4 * 1024 * 1024, silent = false, input = 'ignore', guarded = false }) {
  const executable = findMediaTool(tool);
  return new Promise((resolve, reject) => {
    let failed = null, settled = false;
    const chunks = [];
    let size = 0;
    const child = spawn(executable, args, { cwd, env: mediaToolEnv(), windowsHide: true,
      stdio: [input, output === 'capture' ? 'pipe' : output, silent ? 'pipe' : 'ignore'] });
    running.add(child);
    const guard = guarded ? guardOf(child) : null;
    const timer = setTimeout(() => { failed ??= new Error('timeout'); child.kill('SIGKILL'); }, timeout);
    const settle = code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      running.delete(child);
      try { guard?.stdin.end('done'); } catch { /* the guard has ended */ }
      // "Reported" means: ended as if all were well, and yet wrote errors. A program that failed has simply failed.
      if (code !== 0 && failed?.reported) failed = new Error('program failed');
      if (failed || code !== 0) reject(failed ?? new Error('program failed'));
      else resolve(Buffer.concat(chunks));
    };
    child.stdout?.on('data', chunk => {
      size += chunk.length;
      if (size > limit) { failed ??= new Error('too much output'); child.kill('SIGKILL'); } else chunks.push(chunk);
    });
    child.stderr?.on('data', () => { failed ??= Object.assign(new Error('the program reported an error'), { reported: true }); });
    child.on('error', error => { failed ??= error; if (child.pid === undefined) settle(null); });
    child.on('close', settle);
  });
}

/** Stop every ffmpeg and ffprobe this process has started. */
export function stopPrograms() {
  for (const child of running) { try { child.kill('SIGKILL'); } catch { /* it has ended */ } }
}

// FFmpeg 7 and later read the filter plan with "-/filter_complex FILE";
// "-filter_complex_script FILE", which the first driver passed, is gone since FFmpeg 8.
// Both mean the same: the text of the file is the filter plan.
const planOptions = new Map();
function planOption() {
  const executable = findMediaTool('ffmpeg');
  if (!planOptions.has(executable)) {
    const said = spawnSync(executable, ['-version'], { env: mediaToolEnv(), encoding: 'utf8', timeout: 10000, windowsHide: true,
      maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    if (said.status !== 0) throw new Error('ffmpeg does not start');
    const version = /^ffmpeg version n?([0-9]+)\./.exec(said.stdout);
    planOptions.set(executable, version && Number(version[1]) < 7 ? '-filter_complex_script' : '-/filter_complex');
  }
  return planOptions.get(executable);
}

// ---- the private folder of one render

/**
 * A new folder for the copies of the originals, the manifests and the encode.
 * macOS and Linux: in the temporary folder, open to the owner alone (0700).
 * Windows: under .laicut in the home folder, whose access rules are checked.
 */
export async function workDirectory() {
  let dir;
  if (!windows) dir = await mkdtemp(path.join(tmpdir(), 'laicut-render-'));
  else {
    let base = homedir();
    for (const name of ['.laicut', 'tmp']) {
      base = path.join(base, name);
      try { await mkdir(base, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    dir = await mkdtemp(path.join(base, 'render-'));
  }
  try { await checkWorkDirectory(dir); } catch (error) { await discard(dir); throw error; }
  // Beside the folder: whose it is. A later run removes the folders of processes that are no more
  // (one that was killed outright cannot tidy up, and a working copy can be as large as its original).
  try {
    const me = await writerIdentity();
    const note = await open(dir + '.owner', 'wx', 0o600);
    try { await note.writeFile(me.process_id + ' ' + me.process_token); } finally { await note.close(); }
  } catch { /* then this folder is never swept */ }
  await sweepWork(path.dirname(dir), path.basename(dir)).catch(() => {});
  return dir;
}

// Remove private render folders of our own whose process has ended, and only those: a folder is ours
// when a note beside it names the process that made it, and it goes when that process is gone.
async function sweepWork(base, own) {
  const prefix = windows ? 'render-' : 'laicut-render-';
  for (const name of await readdir(base)) {
    if (!name.startsWith(prefix) || !name.endsWith('.owner') || name === own + '.owner') continue;
    const note = path.join(base, name), dir = note.slice(0, -'.owner'.length);
    try {
      const info = await lstat(note);
      if (!info.isFile() || info.size > 200 || (process.getuid && info.uid !== process.getuid())) continue;
      const found = /^([0-9]{1,10}) (\S{1,100})$/.exec(await readFile(note, 'utf8'));
      if (!found || await processAlive(Number(found[1]), found[2])) continue;
      let folder = null;
      try { folder = await lstat(dir); } catch { /* gone already */ }
      if (folder) {
        if (!folder.isDirectory() || (process.getuid && folder.uid !== process.getuid())) continue;
        await discardWork(dir);
      }
      await rm(note, { force: true });
    } catch { /* another run tidies it */ }
  }
}

/** Remove the private folder of a render with everything in it. */
export async function discardWork(directory) {
  if (windows) {
    // Windows does not delete a read-only file, and the copies of the originals are read-only.
    try {
      for (const name of await readdir(directory)) {
        // Never through a link: behind it lies an original, which is not ours to change.
        try { const file = path.join(directory, name); if (!(await lstat(file)).isSymbolicLink()) await chmod(file, 0o600); } catch { /* removed below, or reported there */ }
      }
    } catch { /* the folder is gone */ }
  }
  await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  if (typeof directory === 'string') await rm(directory + '.owner', { force: true }).catch(() => {});
}

async function checkWorkDirectory(directory) {
  if (typeof directory !== 'string') throw new Error('no folder');
  const notPrivate = new InputError('The private render folder is not private.');
  const info = await lstat(directory);
  if (!info.isDirectory()) throw notPrivate;
  if (!windows) {
    if ((process.getuid && info.uid !== process.getuid()) || (info.mode & 0o077) !== 0) throw notPrivate;
    return;
  }
  // Under .laicut the access rules are read. Elsewhere only the owner's own
  // folder counts, which Windows keeps to the account, the system and the administrators.
  let fine = false;
  try { fine = ownerOnly(info, directory); } catch { throw notPrivate; }
  if (!fine) {
    const inside = path.relative(homedir(), path.resolve(directory));
    if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) throw notPrivate;
  }
}

// ---- the originals

// One open file per original: what is checked is what is read. A link, a
// pipe or a device is refused. Opening without waiting keeps a pipe from
// hanging the command.
async function regularFile(file) {
  let named;
  if (windows) {
    // Windows cannot refuse a link while opening, so the name and the open file are compared.
    named = await lstat(file, { bigint: true });
    if (named.isSymbolicLink()) throw new Error('a link');
  }
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const info = await handle.stat({ bigint: true });
    // A folder is no file to read at all; the first driver failed on it without these words.
    if (info.isDirectory()) throw new Error('a folder');
    if (!info.isFile()) throw new InputError('Inputs must be regular local files.');
    if (named && (named.ino !== info.ino || named.dev !== info.dev)) throw new Error('replaced');
  } catch (error) { await handle.close(); throw error; }
  return handle;
}

const MOVED = 'An original is not where it was: it was moved, renamed or deleted. Put it back, or run originals to show Laicut where it is now.';
const A_LINK = 'An original is given as a link to a file. Give the file itself.';
const A_FOLDER = 'An original is given as a folder. Give the video file itself.';
const NO_INDEX = 'This file is incomplete: it ends before its index, so the recording or the copy of it did not finish. Copy it again from the camera or the drive.';
const CUT_OFF = 'This file is incomplete: it is shorter than its own index says. Copy it again from the camera or the drive.';
const USED_FOLDER = 'The private render folder has been used before. Start the render again; each render takes a fresh folder.';
const OUTPUT_APPEARED = 'A file with the name of the output appeared while the video was being made. It was not replaced. Choose another name and render again.';
const NEWER_PLAN = 'This render plan is of a kind these Laicut tools do not know. Update the Laicut tools on this computer.';
const LINE_BREAK = 'The name or the folder of an original contains a line break, which a render on this computer cannot read. Rename it.';

// An original, opened with a sentence for each way it can be no file to read.
async function openOriginal(file) {
  let named;
  try { named = await lstat(file); }
  catch (error) { if (['ENOENT', 'ENOTDIR'].includes(error.code)) throw new InputError(MOVED); throw error; }
  if (named.isSymbolicLink()) throw new InputError(A_LINK);
  if (named.isDirectory()) throw new InputError(A_FOLDER);
  return regularFile(file);
}

const TOP_BOXES = new Set(['ftyp', 'styp', 'moov', 'mdat', 'free', 'skip', 'wide', 'uuid', 'moof', 'mfra', 'meta', 'sidx', 'ssix', 'prft', 'pnot', 'pdin', 'emsg', 'junk', 'PICT', 'udta']);
// Do the boxes of a MOV/MP4 lie within the file, and is its index among them? Reads box headers only.
async function boxState(handle) {
  const length = (await handle.stat({ bigint: true })).size;
  const head = Buffer.alloc(16);
  let position = 0n, index = false;
  for (let boxes = 0; position < length && boxes < 500_000; boxes += 1) {
    const { bytesRead } = await handle.read(head, 0, 16, position);
    if (bytesRead < 8) return index ? 'whole' : 'no index';
    let size = BigInt(head.readUInt32BE(0));
    if (size === 1n) { if (bytesRead < 16) return 'cut'; size = head.readBigUInt64BE(8); }
    else if (size === 0n) size = length - position;
    if (size < 8n) return index ? 'whole' : 'no index';
    if (head.toString('latin1', 4, 8) === 'moov') index = true;
    if (position + size > length) {
      const kind = head.toString('latin1', 4, 8);
      // Behind a whole index, bytes that are no box of a MOV/MP4 (a note some program appended) are not a part
      // of the recording: nothing the index points to is missing. A known box that runs past the end is.
      if (index && !TOP_BOXES.has(kind)) return 'whole';
      return index || kind === 'moov' ? 'cut' : 'no index';
    }
    position += size;
  }
  return index ? 'whole' : 'no index';
}
async function refuseIncomplete(handle) {
  const state = await boxState(handle);
  if (state === 'no index') throw new InputError(NO_INDEX);
  if (state === 'cut') throw new InputError(CUT_OFF);
}

// Does the disk an original lies on keep a time of last change that can be trusted? Only then a
// remembered proof is believed. FAT and exFAT (the usual format of large external drives), and many
// network folders, keep none: there another file of the same size and time of writing would pass.
const timesKnown = new Map(), kindKnown = new Map();
const TRUSTED_LINUX = new Set([0xEF53, 0x58465342, 0x9123683E, 0x01021994, 0x2FC12FC1, 0xF2F52010, 0x794C7630]);
async function trustedTimes(resolved) {
  const wish = process.env.LAICUT_RENDER_TIMES;
  if (wish === 'trusted') return true;
  if (wish === 'untrusted') return false;
  const folder = path.dirname(resolved);
  if (timesKnown.has(folder)) return timesKnown.get(folder);
  let trusted = false, kind = null;
  try {
    if (process.platform === 'linux') { const type = Number((await statfs(folder)).type); kind = '0x' + type.toString(16); trusted = TRUSTED_LINUX.has(type); }
    else if (process.platform === 'darwin') {
      kind = macDiskKind(folder, systemSays);
      trusted = ['apfs', 'hfs'].includes(kind);
    } else if (windows) {
      const root = path.parse(folder).root;
      if (/^[A-Za-z]:\\$/.test(root)) {
        const said = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "[System.IO.DriveInfo]::new('" + root[0] + ":\\').DriveFormat"],
          { encoding: 'utf8', timeout: 20000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
        kind = (said.stdout ?? '').trim() || null;
        trusted = ['NTFS', 'ReFS'].includes(kind);
      }
    }
  } catch { /* not known: not trusted */ }
  timesKnown.set(folder, trusted);
  kindKnown.set(folder, kind);
  return trusted;
}
const systemSays = (program, args) => {
  const said = spawnSync(program, args, { env: { LC_ALL: 'C', LANG: 'C', PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }, encoding: 'utf8', timeout: 10000, maxBuffer: 4 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
  if (said.status !== 0 || typeof said.stdout !== 'string') throw new Error('no answer');
  return said.stdout;
};
/**
 * The kind of file system a folder lies on, on macOS, by the manuals of its own programs: `df -P`
 * names the mount point in the last column of its one line, `mount` lists every mount as
 * "DEVICE on MOUNT POINT (kind, option, ...)". Names may hold spaces and brackets. Null when not found.
 */
function macDiskKind(folder, says) {
  const lines = says('/bin/df', ['-P', folder]).split('\n').filter(line => line.trim());
  if (lines.length !== 2) return null; // a name with a line break, or no answer: not known
  // Filesystem  512-blocks  Used  Available  Capacity  Mounted on
  const found = /\s-?\d+\s+-?\d+\s+-?\d+\s+\d+%\s+(\/.*)$/.exec(lines[1]);
  if (!found) return null;
  const kinds = new Set();
  for (const line of says('/sbin/mount', []).split('\n')) {
    const options = line.lastIndexOf(' (');
    if (options < 0 || !line.endsWith(')') || !line.slice(0, options).endsWith(' on ' + found[1])) continue;
    const kind = /^([A-Za-z0-9_.-]+)[,)]/.exec(line.slice(options + 2));
    if (kind) kinds.add(kind[1].toLowerCase());
  }
  // A device whose own name ends in " on /Volumes/X" could pose as another mount: two answers are no answer.
  return kinds.size === 1 ? [...kinds][0] : null;
}

// A fingerprint of 64 places spread over the file. Where change times cannot be trusted it is taken
// with the proof and again before and after FFmpeg: not the whole file a second time, but far more than size and date.
async function sampled(handle, size) {
  const digest = createHash('sha256');
  const block = Buffer.alloc(256 * 1024);
  const total = Number(size), places = Math.min(64, Math.max(1, Math.ceil(total / block.length)));
  for (let i = 0; i < places; i += 1) {
    const position = places === 1 ? 0 : Math.floor((total - block.length) * i / (places - 1));
    const { bytesRead } = await handle.read(block, 0, block.length, Math.max(0, position));
    digest.update(block.subarray(0, bytesRead));
  }
  return digest.digest('hex');
}

async function readFully(handle, buffer) {
  let filled = 0;
  while (filled < buffer.length) {
    const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, null);
    if (!bytesRead) break;
    filled += bytesRead;
  }
  return filled;
}

async function writeFully(handle, buffer, length) {
  let written = 0;
  while (written < length) written += (await handle.write(buffer, written, length - written, null)).bytesWritten;
}

const BOXES = new Set(['ftyp', 'moov', 'mdat', 'wide', 'free']);

// ---- reading an original where it lies
//
// The first driver copied every original into the private folder. People who
// cut long recordings keep them on large disks, and a copy of 100 GB on the
// system disk is not an option. So an original is read in place:
// - it is proven to be the analysed file by its SHA-256, read through one open
//   file, and the proof is remembered together with the file's identity
//   (device, file number, size, time of last write, time of last change);
// - where the disk can clone (APFS, btrfs, XFS, ReFS: same volume as the
//   private folder), the private copy is a clone, which costs no room;
// - otherwise the private folder holds a link to the original under a private
//   name, and the identity is compared again before FFmpeg starts, after it has
//   ended and before anything is published. A file that changed in between
//   (any write, replacement or renaming moves its time of change) stops the render.
// What is weaker than a copy: a change is noticed by the identity, not made
// impossible; a system that keeps no time of change (FAT, exFAT, some network
// folders) shows only size and time of writing.

const identityOf = info => [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].map(String);
const IN_PLACE = 'in place';

let listener = null;
/** Have the driver say how far it is: fn({ stage: 'checksum', done_bytes, total_bytes, seconds_left }) about twice a second, or null. */
export function onProgress(fn) { listener = typeof fn === 'function' ? fn : null; }
const say = event => { try { listener?.(event); } catch { /* a listener's trouble is not the render's */ } };

// Proofs that are remembered: which identity had which SHA-256.
const proofFile = () => path.join(homedir(), '.laicut', 'proofs', 'originals.json');
async function readProofs() {
  try {
    const handle = await open(proofFile(), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > 4 * 1024 * 1024 || (!windows && (info.mode & 0o077))) return {};
      const known = JSON.parse((await handle.readFile()).toString('utf8'));
      return isDict(known) ? known : {};
    } finally { await handle.close(); }
  } catch { return {}; }
}
async function rememberProof(key, identity, sha256) {
  try {
    const dir = path.dirname(proofFile());
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const known = await readProofs();
    known[key] = { identity, sha256, at: Date.now() };
    const kept = Object.entries(known).sort((a, b) => (b[1]?.at ?? 0) - (a[1]?.at ?? 0)).slice(0, 400);
    const temp = proofFile() + '.' + process.pid + '.tmp';
    const handle = await open(temp, 'w', 0o600);
    try { await handle.writeFile(JSON.stringify(Object.fromEntries(kept))); } finally { await handle.close(); }
    await rename(temp, proofFile());
  } catch { /* the next render reads the file again */ }
}

// The SHA-256 of an open original: remembered when this very file was proven before, read otherwise.
async function provenDigest(handle, info, resolved) {
  const identity = identityOf(info);
  const key = createHash('sha256').update(resolved).digest('hex');
  const known = (await readProofs())[key];
  const trusted = await trustedTimes(resolved);
  const why = trusted ? 'the checksum of this original is taken once and remembered'
    : process.env.LAICUT_RENDER_TIMES === 'untrusted' || kindKnown.get(path.dirname(resolved)) ? 'this disk keeps no time of change that can be trusted, so the original is read at every render'
      : 'the kind of this disk could not be found out, so the original is read at every render';
  if (trusted && process.env.LAICUT_RENDER_REHASH !== '1' && isDict(known) && pyEqual(known.identity, identity) && typeof known.sha256 === 'string' && SHA256.test(known.sha256)) {
    return { digest: known.sha256, remembered: true };
  }
  const digest = createHash('sha256');
  const block = Buffer.allocUnsafe(BLOCK);
  const total = Number(info.size), started = Date.now();
  let position = 0, told = 0;
  for (;;) {
    const { bytesRead } = await handle.read(block, 0, block.length, position);
    if (!bytesRead) break;
    digest.update(block.subarray(0, bytesRead));
    position += bytesRead;
    const now = Date.now();
    if (now - told >= 500) {
      told = now;
      const speed = position / Math.max(0.001, (now - started) / 1000);
      say({ stage: 'checksum', done_bytes: position, total_bytes: total, seconds_left: Math.round(Math.max(0, total - position) / speed), why });
    }
  }
  // What was read must be one state of the file.
  if (!pyEqual(identityOf(await handle.stat({ bigint: true })), identity)) throw new InputError('An original changed while it was read.');
  const found = digest.digest('hex');
  say({ stage: 'checksum', done_bytes: position, total_bytes: total, seconds_left: 0, why });
  if (trusted) await rememberProof(key, identity, found);
  return { digest: found, remembered: false, weak: !trusted };
}

/**
 * Prove an original and give it its private name in the folder of the render:
 * a clone where the disk can make one, a link otherwise, and where neither can
 * be made (Windows without the right to make links) a note of where it lies.
 * Private ASCII names keep local file names out of manifests, program
 * arguments and errors. Returns the SHA-256.
 */
async function snapshotSource(original, snapshot, expected) {
  const resolved = path.resolve(original);
  const stream = await openOriginal(resolved);
  let identity, digest, weak = false, sample = null;
  try {
    const info = await stream.stat({ bigint: true });
    identity = identityOf(info);
    const header = Buffer.alloc(12);
    if ((await stream.read(header, 0, 12, 0)).bytesRead !== 12 || !BOXES.has(header.toString('latin1', 4, 8))) {
      throw new InputError('Local MP4 rendering requires a self-contained MOV or MP4 original.');
    }
    await refuseIncomplete(stream);
    let proof = await provenDigest(stream, info, resolved);
    // A remembered proof that says "another file" is not believed without reading: the file is read once more.
    if (expected !== null && proof.remembered && proof.digest !== expected) proof = await provenDigestFresh(stream, info, resolved);
    digest = proof.digest;
    weak = proof.weak === true;
    if (weak) sample = await sampled(stream, info.size);
    if (expected !== null && digest !== expected) {
      throw new InputError('A local file is not the original that was analyzed: it was edited or replaced. Run originals.');
    }
  } finally { await stream.close(); }
  let placed = false;
  if (process.env.LAICUT_RENDER_PLACE !== 'link' && process.env.LAICUT_RENDER_PLACE !== 'path') {
    try {
      await copyFile(resolved, snapshot, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE_FORCE);
      await chmod(snapshot, 0o400);
      placed = true;
    } catch { await discard(snapshot); }
  }
  if (!placed && process.env.LAICUT_RENDER_PLACE !== 'path') {
    try {
      await symlink(resolved, snapshot, 'file');
      // A link that does not lead to this very file (some systems make one that leads nowhere) is no link.
      placed = (await lstat(snapshot)).isSymbolicLink() && pyEqual(identityOf(await stat(snapshot, { bigint: true })), identity);
    } catch { /* no right to make links */ }
    if (!placed) await rm(snapshot, { force: true }).catch(() => {});
  }
  if (!placed) {
    if (/[\r\n]/.test(resolved)) throw new InputError(LINE_BREAK);
    const note = await open(snapshot + '.path', 'wx', 0o600);
    try { await note.writeFile(resolved); } finally { await note.close(); }
  }
  // Read in place from a disk without trustworthy change times: the fingerprint of places is part of what must stay the same.
  if (weak && (await placeOf(snapshot))) {
    const mark = await open(snapshot + '.weak', 'wx', 0o600);
    try { await mark.writeFile(sample); } finally { await mark.close(); }
  }
  // The file that got the private name is still the file that was proven.
  const now = await stat(resolved, { bigint: true });
  if (!now.isFile() || !pyEqual(identityOf(now), identity)) throw new InputError('An original changed while it was read.');
  return digest;
}
async function provenDigestFresh(handle, info, resolved) {
  const saved = process.env.LAICUT_RENDER_REHASH;
  process.env.LAICUT_RENDER_REHASH = '1';
  try { return await provenDigest(handle, info, resolved); }
  finally { if (saved === undefined) delete process.env.LAICUT_RENDER_REHASH; else process.env.LAICUT_RENDER_REHASH = saved; }
}

// Where the original behind a private name lies, when it is read in place; null for a private file (a clone, a working copy).
async function placeOf(file) {
  let info;
  try { info = await lstat(file); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    try { return { where: (await readFile(file + '.path', 'utf8')), byPath: true }; }
    catch { if (/^src_[0-9]+\.mp4$/.test(path.basename(file))) throw new InputError('A private render input changed.'); return null; }
  }
  if (info.isSymbolicLink()) return { where: await readlink(file), byPath: false };
  return null;
}

// Windows knows "read-only" for everyone or for no one, so a read-only file shows as 0444 there.
const SNAPSHOT_MODE = windows ? 0o444n : 0o400n;

// What a private input is right now. A private file: its own identity. An
// original read in place: the identity of the original, marked as such.
async function snapshotIdentity(file) {
  const place = await placeOf(file);
  if (place) {
    let info;
    try { info = await stat(place.where, { bigint: true }); } catch { throw new InputError(MOVED); }
    if (!info.isFile()) throw new InputError('A private render input changed.');
    if (!await exists(file + '.weak')) return [IN_PLACE, ...identityOf(info)];
    const handle = await regularFile(place.where);
    try { return [IN_PLACE, ...identityOf(info), 'places', await sampled(handle, info.size)]; } finally { await handle.close(); }
  }
  const info = await lstat(file, { bigint: true });
  if (!info.isFile() || info.nlink !== 1n || (info.mode & 0o7777n) !== SNAPSHOT_MODE) throw new InputError('A private render input changed.');
  return identityOf(info);
}

// How a program is given a private input: by its private name, or, where no
// link could be made, as an open file, so that its name is in no argument.
async function withInput(directory, name, tool, use) {
  const place = await placeOf(path.join(directory, name));
  if (!place?.byPath) return use(MOV_OPTIONS, name, 'ignore');
  const reader = mediaInput(findMediaTool(tool));
  if (!reader) throw new Error('this program cannot read an open file');
  const handle = await regularFile(place.where);
  try {
    return await use(['-protocol_whitelist', reader.protocol, '-format_whitelist', 'mov', '-f', 'mov', '-enable_drefs', '0', '-use_absolute_path', '0'], reader.url, handle.fd);
  } finally { await handle.close(); }
}

// The presentation times that ffprobe wrote, one line each.
async function* timestamps(handle) {
  const block = Buffer.allocUnsafe(BLOCK);
  let rest = '', position = 0;
  const one = line => {
    const comma = line.indexOf(',');
    const raw = (comma < 0 ? line : line.slice(0, comma)).replace(/^[ \t\n\r\v\f]+|[ \t\n\r\v\f]+$/g, '');
    if (!raw) return null;
    if (!/^-?[0-9]{1,19}$/.test(raw)) throw new InputError('The original has an unknown frame timestamp.');
    return BigInt(raw);
  };
  for (;;) {
    const { bytesRead } = await handle.read(block, 0, BLOCK, position);
    if (!bytesRead) break;
    position += bytesRead;
    const lines = (rest + block.toString('latin1', 0, bytesRead)).split('\n');
    rest = lines.pop();
    if (rest.length > BLOCK) throw new InputError('The original has an unknown frame timestamp.');
    for (const line of lines) { const pts = one(line); if (pts !== null) yield pts; }
  }
  if (rest) { const pts = one(rest); if (pts !== null) yield pts; }
}

async function frameRate(directory, name, video) {
  // Read packet timing without decoding images. B frames can arrive out of order.
  const base = Fraction.parse(at(video, 'time_base'));
  const report = path.join(directory, 'packets_' + name + '.csv');
  const packets = await open(report, 'wx+', 0o600);
  try {
    await withInput(directory, name, 'ffprobe', (options, input, stdin) => run('ffprobe', ['-v', 'error', ...options, '-select_streams', 'v:0',
      '-show_packets', '-show_entries', 'packet=pts', '-of', 'csv=p=0', input], { cwd: directory, output: packets.fd, timeout: 900_000, input: stdin }));
    if ((await packets.stat()).size > 40 * MAX_FRAMES) throw new InputError('The frame timing report is too large.');

    let first = null, last = null, count = 0;
    for await (const pts of timestamps(packets)) {
      first = first === null || pts < first ? pts : first;
      last = last === null || pts > last ? pts : last;
      count += 1;
    }
    if (!(3 <= count && count <= MAX_FRAMES) || first >= last) throw new InputError("Could not verify the original's frame count.");
    const candidates = [];
    for (const field of ['r_frame_rate', 'avg_frame_rate']) {
      const value = isDict(video) && Object.hasOwn(video, field) ? video[field] : null;
      if (value !== null && value !== '' && value !== 'N/A' && value !== '0/0') {
        const rate = Fraction.parse(value);
        if (rate.n > 0n && !candidates.some(known => known.equals(rate))) candidates.push(rate);
      }
    }
    if (!candidates.length) candidates.push(new Fraction(BigInt(count - 1), last - first).over(base).limitDenominator(100_000n));
    for (const rate of candidates) {
      if (rate.compare(whole(1)) < 0 || rate.compare(whole(240)) > 0) continue;
      // A compact bitmap proves every presentation frame occurs exactly once.
      // Do the grid check in native integer ticks, including fractional frame rates.
      const { n: num, d: den } = base.times(rate);
      const tolerance = Math.max(0.0001, rate.toNumber() * 0.000002);
      const allowed = Number(den) * tolerance;
      const seen = new Uint8Array(count);
      let even = true;
      for await (const pts of timestamps(packets)) {
        const position = (pts - first) * num;
        const index = floorDiv(position + floorDiv(den, 2n), den);
        if (index >= BigInt(count)) { even = false; break; }
        // The first driver counted a negative index from the end of the list.
        const slot = Number(index < 0n ? index + BigInt(count) : index);
        if (slot < 0) throw new Error('index out of range');
        const apart = position - index * den;
        if (seen[slot] || (apart < 0n ? -apart : apart) > allowed) { even = false; break; }
        seen[slot] = 1;
      }
      if (even) return { rate, count };
    }
  } finally {
    await packets.close();
    await discard(report);
  }
  throw Object.assign(new InputError('This original has no constant frame timing that could be verified.'), { variable: true });
}

async function probeJson(directory, name) {
  const fields = 'format=duration,start_time:stream=codec_type,codec_name,width,height,start_time,start_pts,' +
    'avg_frame_rate,r_frame_rate,time_base,nb_frames,duration,sample_rate,channels,color_transfer:stream_side_data=rotation';
  const printed = await withInput(directory, name, 'ffprobe', (options, input, stdin) => run('ffprobe', ['-v', 'error', ...options, '-show_entries', fields, '-of', 'json', input],
    { cwd: directory, output: 'capture', timeout: 60_000, input: stdin }));
  return JSON.parse(printed.toString('utf8'));
}

const optional = (value, key, otherwise) => isDict(value) && Object.hasOwn(value, key) ? value[key] : otherwise;

// `wide`: also what FFmpeg cuts just as exactly though the first driver refused it: ProRes and DNxHD/DNxHR
// (every frame stands alone), more kinds of PCM, ALAC, MP3; of several sound tracks the first, the one
// that was analysed and the one the plan's "a:0" means; tracks that are neither picture nor sound are not read.
async function originalFacts(directory, name, digest, info = null, wide = false) {
  info ??= await probeJson(directory, name);
  const streams = at(info, 'streams');
  if (!Array.isArray(streams) || !streams.every(isDict)) throw new Error('no streams');
  const videos = streams.filter(s => optional(s, 'codec_type', null) === 'video');
  const audio = streams.filter(s => optional(s, 'codec_type', null) === 'audio');
  if (videos.length !== 1 || (!wide && (audio.length > 1 || audio.length + 1 !== streams.length))) {
    throw new InputError('Use a self-contained MOV/MP4 with one video stream and up to one audio stream.');
  }
  const video = videos[0];
  if (!(wide ? COPY_VIDEO : ['h264', 'hevc']).includes(at(video, 'codec_name')) ||
      (audio.length && !(wide ? COPY_AUDIO : ['aac', 'pcm_s16le', 'pcm_s24le', 'pcm_s32le']).includes(at(audio[0], 'codec_name')))) {
    throw new InputError(NOT_READABLE);
  }
  for (const item of wide ? [at(info, 'format'), video, ...audio.slice(0, 1)] : [at(info, 'format'), ...streams]) {
    if (!isDict(item)) throw new Error('no stream');
    if (!(Math.abs(pyFloat(optional(item, 'start_time', 0))) <= 0.001)) {
      throw new InputError('The tracks of this original do not all start at zero.');
    }
  }
  const duration = pyFloat(at(at(info, 'format'), 'duration'));
  const { rate, count } = await frameRate(directory, name, video);
  const declared = optional(video, 'duration', null);
  const videoDuration = declared === null || declared === '' || declared === 'N/A' ? count / rate.toNumber() : pyFloat(declared);
  // A file cut off behind its index still says its full length, and has too few frames for it.
  if (Math.abs(videoDuration * rate.toNumber() - count) > 1.01) {
    throw new InputError('This original has not the number of frames that its length says, as a file has that was cut off or not copied whole. Copy it again from the camera or the drive.');
  }
  // The size as it is shown: FFmpeg turns an upright recording while it decodes it.
  const [width, height] = shownSize(video);
  if (!positive(duration, 86400) || !positive(videoDuration, 86400) ||
      Math.min(number(width), number(height)) < 2 || Math.max(number(width), number(height)) > 16384) {
    throw new InputError('Unsupported original duration or video geometry.');
  }
  return { sha256: digest, duration_s: duration, video_duration_s: videoDuration, width, height, has_audio: audio.length > 0,
    fps_num: Number(rate.n), fps_den: Number(rate.d), frame_count: count, timing_mode: 'cfr' };
}

// ---- originals that FFmpeg cannot cut directly

const COPY_VIDEO = ['h264', 'hevc', 'prores', 'dnxhd'];
const COPY_AUDIO = ['aac', 'pcm_s16le', 'pcm_s24le', 'pcm_s32le', 'pcm_s16be', 'pcm_s24be', 'pcm_s32be', 'pcm_f32le', 'pcm_f32be', 'alac', 'mp3'];
const STANDARD_RATES = [[24000, 1001], [24, 1], [25, 1], [30000, 1001], [30, 1], [48, 1], [50, 1], [60000, 1001], [60, 1]];
const NO_PICTURE = 'This original has no picture, so no video can be rendered from it.';
const NOT_READABLE = 'A render on this computer reads H.264, HEVC, ProRes or DNxHD/DNxHR video with AAC, PCM, ALAC or MP3 sound, in a MOV or MP4 file.';

/**
 * Why an original cannot be cut as it is, though it can be rendered: a list
 * of reasons, empty when it can be cut directly. Throws for a file that
 * cannot be rendered at all. Decided from what ffprobe said about the
 * private copy, whose bytes are already proven to be the original's.
 */
function copyReasons(info) {
  const streams = at(info, 'streams');
  if (!Array.isArray(streams) || !streams.every(isDict)) throw new Error('no streams');
  const kind = type => streams.filter(s => optional(s, 'codec_type', null) === type);
  const videos = kind('video'), audio = kind('audio');
  if (!videos.length) throw new InputError(NO_PICTURE);
  if (videos.length !== 1) throw new InputError('Use a self-contained MOV/MP4 with one video stream and up to one audio stream.');
  if (!COPY_VIDEO.includes(at(videos[0], 'codec_name')) || (audio.length && !COPY_AUDIO.includes(at(audio[0], 'codec_name')))) throw new InputError(NOT_READABLE);
  const reasons = [];
  const hdr = hdrOf(videos[0]);
  if (hdr) reasons.push('HDR picture (' + hdr + '): brought down to ordinary video (SDR, BT.709), the bright parts compressed');
  const format = at(info, 'format');
  if (!isDict(format)) throw new Error('no format');
  if ([format, videos[0], ...audio.slice(0, 1)].some(item => !(Math.abs(pyFloat(optional(item, 'start_time', 0))) <= 0.001))) {
    reasons.push('picture and sound do not start together: the later one is filled from the start of the file');
  }
  return reasons;
}

// How far the picture is turned when shown (a phone held upright stores it lying and says "turn by 90").
function turnOf(video) {
  const side = optional(video, 'side_data_list', null);
  if (!Array.isArray(side)) return 0;
  for (const item of side) {
    const turn = isDict(item) ? Number(optional(item, 'rotation', NaN)) : NaN;
    if (Number.isFinite(turn)) return ((Math.round(turn) % 360) + 360) % 360;
  }
  return 0;
}
// Width and height as shown. FFmpeg swaps them for a quarter turn, with or without mirroring.
function shownSize(video) {
  const width = at(video, 'width'), height = at(video, 'height');
  const turn = turnOf(video);
  return turn === 90 || turn === 270 ? [height, width] : [width, height];
}
const hdrOf = video => ({ smpte2084: 'PQ', 'arib-std-b67': 'HLG' })[optional(video, 'color_transfer', '')] ?? null;

// The frame rate for the copy of a recording whose own frame times are uneven.
function steadyRate(video) {
  const numberOf = field => {
    const value = optional(video, field, null);
    try { return typeof value === 'string' && value !== '0/0' && value !== 'N/A' && value !== '' ? Fraction.parse(value).toNumber() : 0; } catch { return 0; }
  };
  const nominal = numberOf('r_frame_rate'), average = numberOf('avg_frame_rate');
  // A nominal rate above 120 means frame times on a fine clock with no rate at all: the finest usual grid loses the fewest frames.
  const wanted = nominal >= 1 && nominal <= 120 ? nominal : nominal > 120 ? 60 : average;
  if (!(wanted >= 1)) return [30, 1];
  let best = null;
  for (const rate of STANDARD_RATES) {
    const apart = Math.abs(rate[0] / rate[1] - wanted) / wanted;
    if (apart <= 0.015 && (!best || apart < best.apart)) best = { rate, apart };
  }
  // Otherwise the next rate above, so that no frame of the recording has to be left out.
  return best ? best.rate : STANDARD_RATES.find(rate => rate[0] / rate[1] >= wanted) ?? [60, 1];
}

let hdrKnown = null;
function hdrFilters() {
  if (hdrKnown === null) {
    const said = spawnSync(findMediaTool('ffmpeg'), ['-hide_banner', '-filters'], { env: mediaToolEnv(), encoding: 'utf8', timeout: 20000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    hdrKnown = / zscale /.test(said.stdout ?? '') && / tonemap /.test(said.stdout ?? '');
  }
  return hdrKnown;
}
const gigabytes = bytes => (Math.round(bytes / 1e8) / 10).toFixed(1);
// About how large a working copy gets: half a bit for each pixel of each frame, and 24-bit sound.
function workingCopyBytes(video, duration, rate, hasSound) {
  const pixels = number(at(video, 'width')) * number(at(video, 'height'));
  return Math.round(duration * (pixels * rate * 0.5 + (hasSound ? 2_400_000 : 0)) / 8);
}

/**
 * Replace the private copy of an original by a working copy that FFmpeg can
 * cut exactly: H.264 at a constant frame rate, one sound track as PCM, both
 * from time zero. The clock stays the one of the analysis: zero is the start
 * of the file (its earliest track), a frame or a sound is at the time it had.
 * A constant-rate recording keeps every frame; an uneven one gets, at each
 * moment of the new grid, the frame that was showing then.
 */
async function makeWorkingCopy(directory, name, info, variable) {
  const video = at(info, 'streams').find(s => s.codec_type === 'video');
  const hasSound = at(info, 'streams').some(s => s.codec_type === 'audio');
  let rate = null;
  if (!variable) {
    try { const exact = await frameRate(directory, name, video); rate = [exact.rate.n, exact.rate.d]; }
    catch (error) { if (!error.variable) throw error; }
  }
  rate ??= steadyRate(video);
  const duration = pyFloat(at(at(info, 'format'), 'duration'));
  if (!positive(duration, MAX_SOURCE_SECONDS)) throw new InputError('Unsupported original duration or video geometry.');
  // HDR is brought down as the other Laicut tool does it: linear light, BT.709 primaries, the bright parts compressed, BT.709 limited range.
  const hdr = hdrOf(video);
  if (hdr && !hdrFilters()) throw new InputError('This original is HDR (' + hdr + '), and the FFmpeg on this computer cannot bring HDR down to ordinary video.');
  const sdr = hdr ? 'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,' : '';
  const tags = hdr ? ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv'] : [];
  const graph = '[0:v:0]fps=' + rate[0] + '/' + rate[1] + ':start_time=0:round=near,' + sdr + 'scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1,format=yuv420p[v]' +
    (hasSound ? ';[0:a:0]aresample=async=1:min_comp=0.001:min_hard_comp=0.001:first_pts=0[a]' : '');
  const made = 'copy_' + name;
  // Said before the work starts: how much room the copy takes, and a plain refusal when there is not enough.
  const needed = workingCopyBytes(video, duration, Number(rate[0]) / Number(rate[1]), hasSound);
  let free = null;
  try { const disk = await statfs(directory); free = Number(disk.bavail) * Number(disk.bsize); } catch { /* unknown: FFmpeg will say */ }
  if (free !== null && free < needed * 1.1) {
    throw new InputError('This original needs a working copy of about ' + gigabytes(needed) + ' GB in the temporary folder, and only ' + gigabytes(free) + ' GB are free there.');
  }
  say({ stage: 'working copy', total_bytes: needed, seconds: duration });
  const before = await snapshotIdentity(path.join(directory, name));
  try {
    await withInput(directory, name, 'ffmpeg', (options, input, stdin) => run('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-nostats', '-n', ...options, '-i', input,
      '-filter_complex', graph, '-map', '[v]', ...(hasSound ? ['-map', '[a]'] : []), '-map_metadata', '-1', '-map_chapters', '-1',
      '-t', fixed6(duration), '-fps_mode', 'passthrough', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '14', '-pix_fmt', 'yuv420p', ...tags,
      '-g', String(Math.max(1, Math.round(Number(rate[0]) / Number(rate[1])))), ...(hasSound ? ['-c:a', 'pcm_s24le'] : []),
      '-f', 'mov', '-movflags', '+faststart', made], { cwd: directory, timeout: 86_400_000, input: stdin, silent: true, guarded: true }));
    // The original was one and the same file for the whole reading.
    if (!pyEqual(await snapshotIdentity(path.join(directory, name)), before)) throw new InputError('An original changed while it was read.');
    // The private name passes from the original (a link, a note or a clone: removed, never followed) to the working copy.
    const old = path.join(directory, name);
    try { if (!(await lstat(old)).isSymbolicLink()) await chmod(old, 0o600); } catch { /* a note only */ }
    await rm(old, { force: true });
    await rm(old + '.path', { force: true });
    await rm(old + '.weak', { force: true });
    await rename(path.join(directory, made), path.join(directory, name));
    await chmod(path.join(directory, name), 0o400);
  } finally { await discard(path.join(directory, made)); }
}

/** The facts of one verified private copy; a working copy is made first where the original needs one. */
async function factsOrCopy(directory, name, digest) {
  const info = await probeJson(directory, name);
  let streams = optional(info, 'streams', null), reasons = [], variable = false;
  // What the first driver accepted goes the first driver's way, check for check.
  const plain = Array.isArray(streams) && streams.every(isDict) && streams.length <= 2 && !streams.some(s => hdrOf(s));
  if (plain) {
    try { return { facts: await originalFacts(directory, name, digest, info), reasons }; }
    catch (error) {
      if (!(error instanceof InputError)) throw error;
      if (error.variable) { variable = true; reasons.push('uneven frame times: brought to a constant frame rate'); }
    }
  }
  reasons = [...copyReasons(info), ...reasons];
  if (!reasons.length) {
    try { return { facts: await originalFacts(directory, name, digest, info, true), reasons }; }
    catch (error) {
      if (!error.variable) throw error;
      variable = true;
      reasons.push('uneven frame times: brought to a constant frame rate');
    }
  }
  await makeWorkingCopy(directory, name, info, variable);
  try { return { facts: await originalFacts(directory, name, digest), reasons }; }
  catch (error) {
    if (error instanceof InputError) throw new InputError('A working copy of this original could not be verified.');
    throw error;
  }
}

/**
 * What a render by Laicut's plan accepts as an original, in words. Every other
 * file is refused by `probe` with the sentence given in `checkOriginal`.
 */
export const ACCEPTED_ORIGINALS = Object.freeze({
  container: 'a self-contained MOV or MP4 file (first box ftyp, moov, mdat, wide or free); a regular file, not a link, pipe or folder',
  streams: 'exactly one video stream; the first audio stream is used, as in the analysis; other tracks are left out',
  video: COPY_VIDEO,
  audio: COPY_AUDIO,
  directly: 'constant frame rate with picture and sound from zero: read where the file lies and cut as it is, no copy',
  working_copy: 'uneven frame times, or a track that starts late: first brought to a private constant-rate H.264 copy on the same clock, ' +
    'which takes time and room (about half a bit for each pixel of each frame); refused in a plain sentence when the room is not there',
  shown: 'a recording stored lying and shown turned or mirrored (a phone held upright) is cut as it is shown, and its width and height are given as shown',
  hdr: 'HDR (HLG or PQ) is first brought down to ordinary BT.709 video in a working copy, and the answer says so',
  frame_rate: 'from 1 to 240 frames per second',
  length: 'more than 0 and at most 86400 seconds',
  picture: 'both sides from 2 to 16384 pixels',
  count: 'from 1 to 160 originals in one render',
});

/**
 * Whether one file can be an original of a render by plan: the same reading
 * and the same checks as `probe`, on a private copy that is removed again.
 * Answers { usable: true, sha256, facts, working_copy: [reasons, empty when cut directly] } or { usable: false, reason }, where
 * `reason` is the sentence `probe` would refuse with. Reads the whole file.
 */
export async function checkOriginal(file) {
  const directory = await workDirectory();
  const stop = stopCleanly(directory);
  try {
    if (typeof file !== 'string') throw new Error('no original');
    const sha256 = await snapshotSource(file, path.join(directory, 'src_0.mp4'), null);
    const { facts, reasons } = await factsOrCopy(directory, 'src_0.mp4', sha256);
    return { usable: true, sha256, facts, working_copy: reasons };
  } catch (error) {
    return { usable: false, reason: failureText(error) };
  } finally { stop(); await discardWork(directory); }
}

/**
 * A quick answer, before anything is promised, to "can this file be an
 * original of a render?" It reads the header, the index and the times of the
 * first frames through one open file: no copy, no checksum, a second or two
 * even for a very large file. Answers
 *   { answer: 'yes', facts, working_copy: [reasons, empty when it is cut as it is], not_proven }
 *   { answer: 'no', reason }             the sentence the render would refuse with
 *   { answer: 'unknown', reason }        it could not be told quickly
 * What 'yes' does NOT prove; the render's own check (`probe`) proves each of these:
 * - that the file is the original that was analysed: no checksum is taken here;
 * - that every frame is on the grid: only the times of the first frames and the
 *   average over the whole index are looked at, so a recording that turns uneven
 *   later is found only at the render (it then gets a working copy, not a refusal);
 * - that the whole file is there and decodes: a file cut off behind its index passes here;
 * - that a working copy, where one is needed, can be made and verified.
 */
export async function quickCheckOriginal(file) {
  const NOT_PROVEN = ['that this is the analysed original (no checksum is taken)', 'frame times after the first frames', 'that the whole file decodes'];
  let handle;
  try {
    if (typeof file !== 'string') throw new Error('no original');
    try { handle = await openOriginal(path.resolve(file)); }
    catch (error) { if (error instanceof InputError) throw error; return { answer: 'no', reason: 'This file cannot be opened as a regular local file.' }; }
    const header = Buffer.alloc(12);
    // Read at a given place, so that the open file still stands at its start for ffprobe.
    if ((await handle.read(header, 0, 12, 0)).bytesRead !== 12 || !BOXES.has(header.toString('latin1', 4, 8))) {
      return { answer: 'no', reason: 'Local MP4 rendering requires a self-contained MOV or MP4 original.' };
    }
    await refuseIncomplete(handle);
    const reader = mediaInput(findMediaTool('ffprobe'));
    if (!reader) return { answer: 'unknown', reason: 'This ffprobe cannot read an open file.' };
    let info;
    try {
      const fields = 'format=duration,start_time:stream=index,codec_type,codec_name,width,height,start_time,avg_frame_rate,r_frame_rate,time_base,nb_frames,duration,color_transfer:stream_side_data=rotation:packet=pts,stream_index';
      const printed = await run('ffprobe', ['-v', 'error', '-protocol_whitelist', reader.protocol, '-format_whitelist', 'mov', '-f', 'mov', '-enable_drefs', '0',
        '-use_absolute_path', '0', '-read_intervals', '%+#900', '-show_entries', fields, '-of', 'json', '-i', reader.url],
      { cwd: tmpdir(), output: 'capture', timeout: 30_000, input: handle.fd });
      info = JSON.parse(printed.toString('utf8'));
    } catch { return { answer: 'unknown', reason: 'The file could not be read quickly; the render will check it in full.' }; }
    const reasons = copyReasons(info);
    const video = info.streams.find(s => s.codec_type === 'video');
    const duration = pyFloat(at(info.format, 'duration'));
    const [width, height] = shownSize(video);
    if (!positive(duration, MAX_SOURCE_SECONDS) || Math.min(number(width), number(height)) < 2 || Math.max(number(width), number(height)) > 16384) {
      return { answer: 'no', reason: 'Unsupported original duration or video geometry.' };
    }
    // Constant or not: the first frame times against a grid, and the average of the whole index against the same rate.
    const numberOf = value => { try { return typeof value === 'string' && !['0/0', 'N/A', ''].includes(value) ? Fraction.parse(value).toNumber() : 0; } catch { return 0; } };
    const base = numberOf(optional(video, 'time_base', '')), average = numberOf(optional(video, 'avg_frame_rate', ''));
    const times = (Array.isArray(info.packets) ? info.packets : []).filter(p => p.stream_index === video.index && Number.isFinite(Number(p.pts)))
      .map(p => Number(p.pts) * base).sort((a, b) => a - b);
    // Frames are stored out of their order of showing, so the last few read may have gaps that are none.
    if (times.length > 60) times.length -= 24;
    let fps = null, even = null;
    if (times.length >= 3 && base > 0) {
      const steps = times.slice(1).map((t, i) => t - times[i]).sort((a, b) => a - b);
      const step = steps[Math.floor(steps.length / 2)];
      even = step > 0 && steps.every(gap => Math.abs(gap - step) <= Math.max(1.5 * base, step * 0.001));
      if (even && average > 0) even = Math.abs(average * step - 1) < 0.002;
      if (even) fps = average > 0 ? average : 1 / step;
    }
    if (even === false) reasons.push('uneven frame times: brought to a constant frame rate');
    if (even && !(fps >= 1 && fps <= 240)) return { answer: 'no', reason: 'This original has no constant frame timing that could be verified.' };
    const hasSound = info.streams.some(s => s.codec_type === 'audio');
    return { answer: 'yes', facts: { duration_s: duration, width, height, has_audio: hasSound, fps: even ? Math.round(fps * 1000) / 1000 : null },
      working_copy: reasons, ...(reasons.length ? { working_copy_bytes: workingCopyBytes(video, duration, even ? fps : steadyRate(video).reduce((n, d) => n / d), hasSound) } : {}), not_proven: even === null ? ['whether the frame rate is constant', ...NOT_PROVEN] : NOT_PROVEN };
  } catch (error) {
    return error instanceof InputError ? { answer: 'no', reason: error.message } : { answer: 'unknown', reason: 'The file could not be read quickly; the render will check it in full.' };
  } finally { await handle?.close(); }
}

/**
 * The quick answer in the shape of `checkOriginal`: { usable: true, facts, working_copy, not_proven },
 * { usable: false, reason }, or { usable: null, reason } when it cannot be told quickly.
 * It takes no checksum, so there is no `sha256`; what else it does not prove is said at `quickCheckOriginal`.
 */
export async function checkOriginalQuick(file) {
  const { answer, ...rest } = await quickCheckOriginal(file);
  return { usable: answer === 'yes' ? true : answer === 'no' ? false : null, ...rest };
}

async function isDirectory(target) {
  try { return (await stat(target)).isDirectory(); } catch { return false; }
}
async function exists(target) {
  try { await lstat(target); return true; } catch { return false; }
}

async function probeSources(request) {
  const sources = at(request, 'bindings');
  const output = at(request, 'output');
  if (typeof output !== 'string') throw new Error('no output');
  if (path.extname(output).toLowerCase() !== '.mp4' || !await isDirectory(path.dirname(output)) || await exists(output)) {
    throw new InputError('Choose a new MP4 in an existing output directory.');
  }
  if (!isDict(sources) || !(1 <= Object.keys(sources).length && Object.keys(sources).length <= MAX_RANGES)) {
    throw new InputError('The saved Script needs between 1 and 160 bound originals.');
  }
  const directory = at(request, 'directory');
  await checkWorkDirectory(directory);
  const facts = {}, snapshots = {}, copies = {};
  for (const [key, source] of Object.entries(sources)) {
    if (!SOURCE_ID.test(key)) throw new InputError('Invalid original binding.');
    const digest = at(source, 'sha256');
    if (typeof digest !== 'string') throw new Error('no fingerprint');
    if (!SHA256.test(digest)) throw new InputError('Invalid original binding.');
    const name = key + '.mp4';
    const original = at(source, 'original');
    if (typeof original !== 'string') throw new Error('no original');
    await snapshotSource(original, path.join(directory, name), digest);
    const checked = await factsOrCopy(directory, name, digest);
    facts[key] = checked.facts;
    if (checked.reasons.length) copies[key] = checked.reasons;
    snapshots[key] = await snapshotIdentity(path.join(directory, name));
  }
  // Only said when there is one, so that nothing changes for originals that are cut directly.
  return Object.keys(copies).length ? { sources: facts, snapshots, working_copies: copies } : { sources: facts, snapshots };
}

// ---- the finished file

const noLinks = error => ['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EISDIR', 'EACCES', 'EMLINK'].includes(error.code);

// Give a finished private file a name in `dir` that no file has yet. The file
// appears whole (a hard link). Where the disk has no hard links, the name is
// created for this file alone and then filled. False when the name is taken.
async function placeNew(dir, name, bytes) {
  const temp = path.join(dir, '.' + randomUUID());
  const destination = path.join(dir, name);
  const handle = await open(temp, 'wx', 0o600);
  try {
    try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
    try { await link(temp, destination); return true; }
    catch (error) {
      if (error.code === 'EEXIST') return false;
      if (!noLinks(error)) throw error;
    }
  } finally { await discard(temp); }
  let created;
  try { created = await open(destination, 'wx', 0o600); }
  catch (error) { if (error.code === 'EEXIST') return false; throw error; }
  try { await created.writeFile(bytes); await created.sync(); } finally { await created.close(); }
  return true;
}

async function copyIntoFrom(source, target, position) {
  const block = Buffer.allocUnsafe(BLOCK);
  for (;;) {
    const { bytesRead } = await source.read(block, 0, BLOCK, position);
    if (!bytesRead) break;
    position += bytesRead;
    await writeFully(target, block, bytesRead);
  }
}
const copyInto = (source, target) => copyIntoFrom(source, target, 0);

// Never replace another export, including two renders that finish together.
async function publish(staged, output) {
  await chmod(staged, 0o600);
  let linkless = false;
  try { await link(staged, output); return; }
  catch (error) {
    if (error.code !== 'EXDEV') {
      if (!noLinks(error) || await exists(output)) throw error;
      linkless = true;
    }
  }
  const source = await open(staged, constants.O_RDONLY);
  try {
    if (!linkless) {
      // Another disk: copy next to the destination first, then name the whole copy.
      const temp = path.join(path.dirname(output), '.laicut-export-' + randomUUID().slice(0, 8));
      const target = await open(temp, 'wx', 0o600);
      try {
        try { await copyInto(source, target); } finally { await target.close(); }
        try { await link(temp, output); return; }
        catch (error) { if (!noLinks(error) || await exists(output)) throw error; }
      } finally { await discard(temp); }
    }
    // A disk without hard links (exFAT, FAT32, some network drives), where
    // the first driver stopped. The name is created for this export alone, so nothing
    // that exists is replaced; then the export is written under that name.
    const created = await open(output, 'wx', 0o600);
    let whole = false;
    try { await copyIntoFrom(source, created, 0); await created.sync(); whole = true; }
    finally { await created.close(); if (!whole) await discard(output); }
  } finally { await source.close(); }
}

async function receiptDirectory(project) {
  const id = pyUuid(project);
  try { return await projectDirectory(id, 'events'); }
  catch { throw new InputError('The local render receipt directory is unavailable.'); }
}

// ---- one writer at a time
//
// The first driver: the writer holds an exclusive flock on writer_<watch>.lock
// for as long as it lives and writes its process number into the file. Whoever gets
// the lock knows that no writer lives, and writes "closed" so that none can
// start late. The system drops a flock when its process ends, however it ends.
//
// Here, with the same file and the same three contents (empty, a process
// number, "closed"):
//   - The writer first creates claim_<watch>.json, which can be created once.
//     Then it writes "<process number> <start mark>" into the lock file. It
//     reads the file again before it writes the receipt and before it
//     publishes, and stops when the text is no longer its own. At the end it
//     writes "closed" itself.
//   - "Does the writer live?" is asked of the system: is there a process with
//     that number, and did it start at the marked moment (Linux: /proc; macOS:
//     ps). On Windows, where process numbers come back quickly, the writer
//     keeps a named pipe open instead, and Windows removes that pipe when the
//     process ends, however it ends.
//   - A writer that cannot be judged from here (another computer, another
//     container) counts as running: nothing is closed over a writer that may live.

const hostMark = createHash('sha256').update(hostname()).digest('hex').slice(0, 8);
const pipeName = pid => '\\\\.\\pipe\\laicut-render-' + pid;

// When a process started, as the system tells it, and its process-number space. Empty when unknown.
function startOf(pid) {
  try {
    if (process.platform === 'linux') {
      const text = readFileSync('/proc/' + pid + '/stat', 'latin1');
      const fields = text.slice(text.lastIndexOf(')') + 2).split(' ');
      let space = '';
      try { space = (/[0-9]+/.exec(readlinkSync('/proc/' + pid + '/ns/pid')) ?? [''])[0]; } catch { /* not ours to read */ }
      return /^[0-9]+$/.test(fields[19] ?? '') ? { start: fields[19], space } : { start: '', space };
    }
    if (process.platform === 'darwin') {
      const said = spawnSync('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], { env: { LC_ALL: 'C', TZ: 'UTC' }, encoding: 'utf8',
        timeout: 5000, maxBuffer: 4096, stdio: ['ignore', 'pipe', 'ignore'] });
      const when = said.status === 0 ? Date.parse(said.stdout.trim() + ' UTC') : NaN;
      return { start: Number.isFinite(when) ? String(when / 1000) : '', space: '' };
    }
  } catch { /* unknown */ }
  return { start: '', space: '' };
}

let pipe;
function servePipe() {
  pipe ??= new Promise(resolve => {
    const server = net.createServer(socket => { socket.on('error', () => {}); socket.end(); });
    server.on('error', () => resolve(false));
    server.listen(pipeName(process.pid), () => { server.unref(); resolve(true); });
  });
  return pipe;
}

function pipeOnce(pid) {
  return new Promise(resolve => {
    const socket = net.connect(pipeName(pid));
    const done = alive => { socket.destroy(); resolve(alive); };
    socket.setTimeout(3000, () => done(true));
    socket.on('connect', () => done(true));
    // Only "there is no such pipe" says that the process is gone.
    socket.on('error', error => done(error.code !== 'ENOENT'));
  });
}

// A process without its pipe is gone, or another one got its number. One
// answer of "no such pipe" is not believed: between two callers a pipe can be
// missing for a moment, and a wrong "gone" would close a running render.
async function pipeAnswers(pid) {
  try { process.kill(pid, 0); } catch (error) { if (error.code === 'ESRCH') return false; }
  for (let attempt = 0; attempt < 8; attempt++) {
    if (await pipeOnce(pid)) return true;
    await sleep(250);
  }
  return false;
}

let identity;
/** This process as a writer: its number, and the mark by which it is told from a later process with the same number. */
export function writerIdentity() {
  identity ??= (async () => {
    let mark = 'N';
    if (windows) mark = await servePipe() ? 'P' : 'N';
    else {
      const { start, space } = startOf(process.pid);
      if (start) mark = (process.platform === 'linux' ? 'L' : 'D') + start + (space ? '-' + space : '');
    }
    return { process_id: process.pid, process_token: '1.' + hostMark + '.' + mark };
  })();
  return identity;
}

/** Does this process still live? True when it cannot be told from here. */
export async function processAlive(pid, token) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  const mark = /^1\.([0-9a-f]{8})\.(?:(N)|(P)|([LD])([0-9]+)(?:-([0-9]+))?)$/.exec(typeof token === 'string' ? token : '');
  if (mark && mark[1] !== hostMark) return true;
  if (mark?.[3]) return windows ? pipeAnswers(pid) : true;
  if (mark?.[6] && process.platform === 'linux') {
    const mine = startOf(process.pid).space;
    if (mine && mine !== mark[6]) return true;
  }
  try { process.kill(pid, 0); }
  catch (error) { if (error.code === 'ESRCH') return false; return true; }
  if (mark?.[5]) {
    const { start } = startOf(pid);
    if (start && start !== mark[5]) return false;
  }
  return true;
}

async function openLease(dir, watch) {
  const file = path.join(dir, 'writer_' + watch + '.lock');
  if (windows) {
    try { if ((await lstat(file)).isSymbolicLink()) throw new InputError('Invalid private render lease.'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const handle = await open(file, constants.O_RDWR | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0), 0o600);
  try {
    const info = await handle.stat();
    if (!info.isFile() || (process.getuid && info.uid !== process.getuid()) || (!windows && (info.mode & 0o077)) || info.nlink !== 1) {
      throw new InputError('Invalid private render lease.');
    }
  } catch (error) { await handle.close(); throw error; }
  return handle;
}

async function readLease(handle) {
  const buffer = Buffer.alloc(512);
  const { bytesRead } = await handle.read(buffer, 0, 512, 0);
  return buffer.toString('latin1', 0, bytesRead);
}

async function writeLease(handle, text) {
  const bytes = Buffer.from(text, 'latin1');
  await handle.write(bytes, 0, bytes.length, 0);
  await handle.truncate(bytes.length);
}

const claimName = watch => 'claim_' + watch + '.json';

// The claim of a watch: absent, { closed }, { pid, token }, or unreadable (being written, or damaged).
async function readClaim(dir, watch) {
  const file = path.join(dir, claimName(watch));
  for (let attempt = 0; ; attempt++) {
    let text, age;
    try {
      const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      try {
        const info = await handle.stat();
        if (!info.isFile() || info.size > 512) return { unreadable: true, stale: true };
        age = Date.now() - info.mtimeMs;
        text = (await handle.readFile()).toString('utf8');
      } finally { await handle.close(); }
    } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    try {
      const value = JSON.parse(text);
      if (value?.closed === true) return { closed: true };
      if (Number.isSafeInteger(value?.pid) && (value.token === undefined || typeof value.token === 'string')) return { pid: value.pid, token: value.token };
    } catch { /* not whole yet */ }
    // Only a disk without hard links shows a claim before its text is whole.
    if (attempt >= 10) return { unreadable: true, stale: age > 10_000 };
    await sleep(100);
  }
}

const REFUSED = 'This local render attempt is already claimed or closed.';

// Become the one writer of this watch, or throw.
async function claimWriter(dir, watch) {
  const { process_id: pid, process_token: token } = await writerIdentity();
  if (!await placeNew(dir, claimName(watch), Buffer.from(JSON.stringify({ pid, token })))) throw new InputError(REFUSED);
  const mine = pid + ' ' + token;
  const lease = await openLease(dir, watch);
  try {
    if (await readLease(lease) !== '') throw new InputError(REFUSED);
    await writeLease(lease, mine);
    if (await readLease(lease) !== mine) throw new InputError(REFUSED);
  } finally { await lease.close(); }
  const still = async () => {
    const lease = await openLease(dir, watch);
    try { return await readLease(lease) === mine; } finally { await lease.close(); }
  };
  return {
    // Before anything is published: nobody has closed this attempt meanwhile.
    async verify() { if (!await still()) throw new InputError(REFUSED); },
    // The writer is done, whatever the outcome. The first driver said this by ending.
    async release() {
      try {
        const lease = await openLease(dir, watch);
        try { if (await readLease(lease) === mine) await writeLease(lease, 'closed'); } finally { await lease.close(); }
      } catch { /* a later check closes it: this process will be gone */ }
    },
  };
}

/**
 * The state of the writer of one render: 'starting' (not claimed yet, and the
 * command that will claim it lives), 'running', or 'stopped'. 'stopped' also
 * closes the attempt, so that nothing can be published for it later.
 * `launcher` is 'alive' or 'gone': the command that was started for this render.
 */
export async function checkWriter(project, watchId, launcher) {
  if (launcher !== 'alive' && launcher !== 'gone') throw new InputError('Invalid launcher state.');
  const dir = await receiptDirectory(project);
  const watch = pyUuid(watchId);
  const lease = await openLease(dir, watch);
  try {
    const text = await readLease(lease);
    const close = async () => { await writeLease(lease, 'closed'); return 'stopped'; };
    if (text.startsWith('closed')) return 'stopped';
    if (text !== '') {
      const claimed = /^([0-9]{1,15})(?: (\S+))?$/.exec(text);
      if (claimed && await processAlive(Number(claimed[1]), claimed[2])) return 'running';
      return await close();
    }
    for (;;) {
      const claim = await readClaim(dir, watch);
      if (claim === null) {
        if (launcher === 'alive') return 'starting';
        // Fence a writer that is still starting after its launcher died, before it can publish.
        if (await placeNew(dir, claimName(watch), Buffer.from(JSON.stringify({ closed: true })))) return await close();
        continue;
      }
      if (claim.closed) return await close();
      if (claim.unreadable) return claim.stale ? await close() : 'running';
      return await processAlive(claim.pid, claim.token) ? 'running' : await close();
    }
  } finally { await lease.close(); }
}

// ---- the instructions
//
// This is an operand allowlist for the FFmpeg filters used by the plan format.
// Expressions, additional options, and filters that can read or write files never pass.
const TIME = '(?:0|[1-9][0-9]{0,4})(?:\\.[0-9]{1,6})?';
const TIMELINE_TIME = '(?:0|[1-9][0-9]{0,7})(?:\\.[0-9]{1,6})?';
const FILTERS = new RegExp('^(?:' + [
  `(?:a?trim)=start=${TIME}:end=${TIME}`,
  'trim=end_frame=[1-9][0-9]{0,7}', 'settb=AVTB', '(?:a?setpts)=PTS-STARTPTS',
  'setsar=1', 'tpad=stop=1:stop_mode=clone', 'format=yuv420p',
  'anullsrc=channel_layout=stereo:sample_rate=48000', 'aresample=48000',
  'adelay=[0-9]{1,4}(?:\\.[0-9]{1,6})?:all=1', `apad=whole_dur=${TIME}`, 'aformat=sample_fmts=fltp:channel_layouts=stereo',
  `xfade=transition=fade:duration=${TIME}:offset=${TIMELINE_TIME}`, `afade=t=(?:in|out):st=${TIMELINE_TIME}:d=${TIME}`,
  `acrossfade=d=${TIME}:c1=tri:c2=tri`, 'concat=n=(?:[1-9][0-9]?|1[0-5][0-9]|160):(?:v=1:a=0|v=0:a=1)',
  'null', 'anull',
].join('|') + ')$');
const LABEL_AHEAD = /^\[(?:[a-z][a-z0-9_]{0,31}|[0-9]{1,3}:[va]:0)\]/;
const LABEL = /^\[(?:[a-z][a-z0-9_]{0,31}|[0-9]{1,3}:[va]:0)\]$/;

function codePoints(text) {
  let count = 0;
  for (let at = 0; at < text.length; at++, count++) {
    const unit = text.charCodeAt(at);
    if (unit >= 0xd800 && unit < 0xdc00 && at + 1 < text.length) { const next = text.charCodeAt(at + 1); if (next >= 0xdc00 && next < 0xe000) at++; }
  }
  return count;
}

/**
 * The one change this driver makes to a plan that has passed the check, and only to this exact wording:
 *   atrim=start=S:end=E,asetpts=PTS-STARTPTS,aresample=48000
 * becomes
 *   atrim=start=S:end=E,asetpts=PTS-S/TB,aresample=48000:async=1:min_comp=0.001:min_hard_comp=0.001:first_pts=0
 * Why. The plan counts a piece's sound in samples, as if they followed each other without a break. In a
 * recording whose sound packets have a hole or overlap in their times (files joined into one, a looped
 * file, a recorder that dropped a packet) they do not: with a hole of 21 ms in a piece, the sound after
 * the hole came 21 ms early and the piece ended one packet short, so an honest cut was refused for its
 * length; with an overlap the sound came late and nothing was noticed. With this wording every sample
 * stands at the time its packet gives it, holes are silence, and a piece that begins inside a hole
 * begins with that silence. For sound without holes the samples are the same as before.
 */
function soundOnItsClock(graph) {
  return graph.replace(new RegExp(`atrim=start=(${TIME}):end=(${TIME}),asetpts=PTS-STARTPTS,aresample=48000(?=[,\\[])`, 'g'),
    (_, start, end) => `atrim=start=${start}:end=${end},asetpts=PTS-${start}/TB,aresample=48000:async=1:min_comp=0.001:min_hard_comp=0.001:first_pts=0`);
}

export function validateGraph(graph, output) {
  if (typeof graph !== 'string' || !(1 <= codePoints(graph) && codePoints(graph) <= 512 * 1024)) {
    throw new InputError('Invalid FFmpeg filter plan size.');
  }
  const width = at(output, 'width'), height = at(output, 'height'), fps = at(output, 'fps');
  const geometry = new Set([`scale=${width}:${height}:force_original_aspect_ratio=decrease`,
    `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`, 'fps=' + fixed6(number(fps))]);
  for (let chain of graph.split(';')) {
    for (let label; (label = LABEL_AHEAD.exec(chain));) chain = chain.slice(label[0].length);
    const bracket = chain.indexOf('[');
    if (bracket < 0 || !LABEL.test(chain.slice(bracket))) throw new InputError('Invalid FFmpeg filter wiring.');
    for (const operation of chain.slice(0, bracket).split(',')) {
      if (!geometry.has(operation) && !FILTERS.test(operation)) {
        throw new InputError('Unsupported FFmpeg instruction in the render plan. Update the Laicut tools on this computer.');
      }
    }
  }
}

export function checkedOutput(plan) {
  const output = at(plan, 'output');
  const [width, height, fps, frames, duration, gop] = ['width', 'height', 'fps', 'frames', 'duration_s', 'gop'].map(key => at(output, key));
  if (![width, height].every(n => isInt(n) && 2 <= n && n <= 1920 && n % 2 === 0) ||
      Math.min(width, height) > 1080 || !positive(fps, 240) || fps < 1 ||
      !isInt(frames) || frames < 1 || !positive(duration, MAX_RANGES * (MAX_SOURCE_SECONDS + 1)) ||
      Math.abs(duration * fps - frames) > 0.5 || !isInt(gop) || !(1 <= gop && gop <= 480)) {
    throw new InputError('Invalid output requirements in the local render plan.');
  }
  return output;
}

// ---- the encoder

const ENCODERS = { videotoolbox: 'h264_videotoolbox', nvenc: 'h264_nvenc', qsv: 'h264_qsv', amf: 'h264_amf' };
let encoderReport = { used: null, tried: [], fallback: false };
/** Which encoder made the last render of this process: { used: 'x264' | 'videotoolbox' | 'nvenc' | 'qsv' | 'amf', tried: [...], fallback }. */
export const encoderUsed = () => ({ ...encoderReport, tried: [...encoderReport.tried], ...(transitionsReport ? { transitions: transitionsReport } : {}) });

// The video options for one encoder. 'x264' is the first driver's command, word for word.
function encoderOptions(key, output) {
  const gop = pyText(at(output, 'gop'), true);
  if (key === 'x264') {
    return ['-c:v', 'libx264', '-preset', 'medium', '-crf', '23', '-pix_fmt', 'yuv420p',
      '-profile:v', 'high', '-level', '5.1', '-threads:v', '2', '-threads:a', '1', '-g', gop, '-sc_threshold', '0'];
  }
  // These encoders take a bit rate, not a quality: about 8 Mb/s for 1920x1080 at 25 frames a second.
  const rate = Math.round(Math.min(40e6, Math.max(1.5e6, output.width * output.height * output.fps * 0.155)));
  const control = ['-b:v', String(rate), '-maxrate', String(rate * 2), '-bufsize', String(rate * 2)];
  const common = ['-profile:v', 'high', '-threads:a', '1', '-g', gop];
  switch (key) {
    case 'videotoolbox': return ['-c:v', 'h264_videotoolbox', '-allow_sw', '0', '-realtime', '0', ...control, '-bf', '0', '-pix_fmt', 'yuv420p', ...common];
    case 'nvenc': return ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', ...control, '-bf', '0', '-pix_fmt', 'yuv420p', ...common];
    case 'qsv': return ['-c:v', 'h264_qsv', '-preset', 'medium', ...control, '-bf', '0', '-pix_fmt', 'nv12', ...common];
    case 'amf': return ['-c:v', 'h264_amf', '-quality', 'balanced', '-rc', 'vbr_peak', ...control, '-bf', '0', '-pix_fmt', 'nv12', ...common];
    default: throw new Error('unknown encoder');
  }
}

/**
 * The computer's own H.264 encoder, when this FFmpeg has one and it has just
 * encoded one second at the size and frame rate of this render, with every
 * frame there. Null otherwise: then libx264 is used. LAICUT_RENDER_ENCODER
 * chooses: 'auto' (the default), 'x264', or one of videotoolbox, nvenc, qsv, amf.
 */
async function ownEncoder(directory, output) {
  encoderReport = { used: null, tried: [], fallback: false };
  const wanted = process.env.LAICUT_RENDER_ENCODER || 'auto';
  if (wanted === 'x264') return null;
  const order = Object.hasOwn(ENCODERS, wanted) ? [wanted] : process.platform === 'darwin' ? ['videotoolbox'] : ['nvenc', 'qsv', 'amf'];
  let listed;
  try { listed = (await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-encoders'], { cwd: directory, output: 'capture', timeout: 20_000 })).toString('latin1'); }
  catch { return null; }
  const frames = Math.max(1, Math.round(output.fps));
  for (const key of order) {
    if (!new RegExp('^ V\\S* +' + ENCODERS[key] + ' ', 'm').test(listed)) { encoderReport.tried.push({ encoder: key, result: 'not in this FFmpeg' }); continue; }
    const trial = 'trial_' + key + '.mp4';
    let fine = false;
    try {
      await run('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-nostats', '-n', '-f', 'lavfi', '-i',
        'testsrc2=size=' + output.width + 'x' + output.height + ':rate=' + fixed6(output.fps), '-frames:v', String(frames), '-vf', 'format=yuv420p',
        ...encoderOptions(key, output), '-f', 'mp4', trial], { cwd: directory, timeout: 120_000 });
      const packets = await run('ffprobe', ['-v', 'error', ...MOV_OPTIONS, '-select_streams', 'v:0', '-show_entries', 'packet=pts', '-of', 'csv=p=0', trial],
        { cwd: directory, output: 'capture', timeout: 60_000 });
      fine = packets.toString('latin1').split('\n').filter(line => /^-?[0-9]/.test(line)).length === frames;
    } catch { /* it does not work here */ }
    await discard(path.join(directory, trial));
    encoderReport.tried.push({ encoder: key, result: fine ? 'works' : 'failed its one-second trial' });
    if (fine) return key;
  }
  return null;
}

// A computer's own encoder can end well and still have made a wrong picture (black, green, torn: a
// driver's fault). So the start of the plan is made once more with the software encoder, one second
// of it, and the two must show the same picture, frame for frame.
async function samePicture(directory, args, output) {
  const frames = Math.max(1, Math.min(at(output, 'frames'), Math.round(at(output, 'fps'))));
  try {
    await run('ffmpeg', [...args, ...encoderOptions('x264', output), '-c:a', 'aac', '-t', fixed6(frames / at(output, 'fps')), 'reference.mp4'], { cwd: directory, timeout: 600_000 });
    await run('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-nostats', ...MOV_OPTIONS, '-i', 'completed.mp4', ...MOV_OPTIONS, '-i', 'reference.mp4',
      '-filter_complex', '[0:v:0][1:v:0]psnr=stats_file=likeness.log', '-frames:v', String(frames), '-f', 'null', '-'], { cwd: directory, timeout: 600_000 });
    const lines = (await readFile(path.join(directory, 'likeness.log'), 'utf8')).split('\n').filter(Boolean);
    const likeness = lines.map(line => { const found = / psnr_avg:(\S+)/.exec(line); return found ? (found[1] === 'inf' ? Infinity : Number(found[1])) : NaN; });
    if (likeness.length < frames || !likeness.slice(0, frames).every(value => value >= 24)) throw new Error('the encoder made another picture');
  } finally {
    await discard(path.join(directory, 'reference.mp4'));
    await discard(path.join(directory, 'likeness.log'));
  }
}

// Where each piece of the plan lies in the finished picture, read from the plan's own filter text:
// [{ input, at (seconds in the result), from (seconds after the input's start), length }], or null when it cannot be read.
function piecesOf(graph, fps) {
  const streams = new Map();
  for (const statement of graph.split(';')) {
    const found = /^((?:\[[^\]]+\])+)(.*?)\[([^\]]+)\]$/.exec(statement);
    if (!found) return null;
    const inputs = found[1].slice(1, -1).split(']['), filters = found[2].split(','), name = found[3];
    const source = /^([0-9]+):v:0$/.exec(inputs[0]);
    if (source && inputs.length === 1) {
      const trim = /^trim=start=([0-9.]+):end=([0-9.]+)$/.exec(filters[0]);
      if (!trim) return null;
      const frames = filters.map(f => /^trim=end_frame=([0-9]+)$/.exec(f)).find(Boolean);
      const length = frames ? Number(frames[1]) / fps : Number(trim[2]) - Number(trim[1]);
      streams.set(name, { length, pieces: [{ input: Number(source[1]), at: 0, from: Number(trim[1]), length }] });
      continue;
    }
    if (/^[0-9]+:a:0$/.test(inputs[0])) continue;
    const known = inputs.map(label => streams.get(label));
    if (known.some(stream => !stream)) continue; // sound, which lies as the picture does
    const fade = /^xfade=transition=fade:duration=[0-9.]+:offset=([0-9.]+)$/.exec(filters[0]);
    if (fade && known.length === 2) {
      const offset = Number(fade[1]);
      streams.set(name, { length: offset + known[1].length, pieces: [...known[0].pieces, ...known[1].pieces.map(piece => ({ ...piece, at: piece.at + offset }))] });
    } else if (/^concat=n=[0-9]+:v=1:a=0$/.test(filters[0])) {
      let at = 0; const pieces = [];
      for (const stream of known) { pieces.push(...stream.pieces.map(piece => ({ ...piece, at: piece.at + at }))); at += stream.length; }
      streams.set(name, { length: at, pieces });
    } else if (known.length === 1) streams.set(name, known[0]);
    else return null;
  }
  return streams.get('vout')?.pieces ?? null;
}

/**
 * Before the encode: does the plan's chain of cross-fades give the number of pictures the plan
 * promises? It is tried with FFmpeg itself on pictures of 2x2 points, each piece exactly as many
 * as the plan gives it; that takes a second or so. Why: with frame rates like 29.97 the plan writes
 * the place of a cross-fade in millionths of a second, a hair after the frame it means; where only
 * one frame of a piece is left there, FFmpeg starts the fade a frame late, finds the piece ended,
 * and the picture's times start again from zero, so the video ends there. Seen with 160 pieces from
 * recordings of 25, 29.97 and 23.976 frames. Such a plan is refused here, not after the whole encode.
 */
// Every cross-fade a millisecond earlier, well inside the same frame (as Laicut's own next skill does it).
const steadyTransitions = graph => graph.replace(/(xfade=transition=fade:duration=[0-9.]+:offset=)([0-9.]+)/g,
  (_, head, offset) => head + fixed6(Math.max(0, Number(offset) - 0.001)));

/**
 * The plan's filter text as it is run: as it came when its cross-fades give the planned number of
 * pictures (then nothing is changed); with every cross-fade a millisecond earlier when only that
 * gives the planned number; refused when neither does.
 */
let transitionsReport = null;
async function fittingGraph(directory, plan, output) {
  transitionsReport = null;
  const sent = at(plan, 'filter_graph');
  const first = await rehearse(directory, sent, output);
  if (first === null || first === at(output, 'frames')) return sent;
  const steady = steadyTransitions(sent);
  const second = await rehearse(directory, steady, output);
  if (second === at(output, 'frames')) { transitionsReport = 'a millisecond earlier: as sent, the plan gave ' + first + ' of ' + at(output, 'frames') + ' pictures'; return steady; }
  throw new InputError('This plan would lose its picture at a cross-fade between recordings of different frame rates (' + first + ' pictures where ' +
    at(output, 'frames') + ' are planned), so nothing was rendered. Change the cut a little at such a join, or ask Laicut for the plan again after its next update.');
}

// The number of pictures the cross-fade chain of this filter text gives, or null when it has none or could not be tried.
async function rehearse(directory, text, output) {
  const video = new Set(), made = [];
  const fps = fixed6(at(output, 'fps'));
  for (const statement of text.split(';')) {
    const found = /^((?:\[[^\]]+\])+)(.*?)\[([^\]]+)\]$/.exec(statement);
    if (!found) continue;
    const inputs = found[1].slice(1, -1).split('][');
    if (/^[0-9]+:v:0$/.test(inputs[0]) && inputs.length === 1) {
      const frames = /(?:^|,)trim=end_frame=([0-9]+)(?:,|$)/.exec(found[2]);
      if (!frames) return null;
      made.push(`color=s=2x2:r=${fps},trim=end_frame=${frames[1]},settb=AVTB,format=gray[${found[3]}]`);
      video.add(found[3]);
    } else if (inputs.every(label => video.has(label))) { made.push(statement); video.add(found[3]); }
  }
  if (!video.has('vout') || !made.some(statement => /\]xfade=/.test(statement))) return null;
  try {
    const graph = await open(path.join(directory, 'rehearsal.graph'), 'wx', 0o600);
    try { await graph.writeFile(made.join(';')); } finally { await graph.close(); }
    try {
      await run('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-nostats', '-n', '-filter_complex_threads', '1', planOption(), 'rehearsal.graph',
        '-map', '[vout]', '-f', 'rawvideo', '-pix_fmt', 'gray', 'rehearsal.raw'], { cwd: directory, timeout: 900_000 });
      return (await stat(path.join(directory, 'rehearsal.raw'))).size / 4;
    } catch { return null; } // it could not be tried: the finished video is counted in any case
  } finally {
    await discard(path.join(directory, 'rehearsal.graph'));
    await discard(path.join(directory, 'rehearsal.raw'));
  }
}

// Small pictures (one, or several that follow each other) and a third of a second of sound at one time of one private file.
async function tasteOf(directory, name, seconds, sound, fit = null, pictures = 1, stretch = 0.3) {
  const tool = 'ffmpeg';
  try {
    await withInput(directory, name, tool, (options, input, stdin) => run(tool, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-nostats', '-ss', fixed6(Math.max(0, seconds)), ...options, '-i', input,
      '-map', '0:v:0', '-frames:v', String(pictures), '-vf', (fit ? `scale=${fit[0]}:${fit[1]}:force_original_aspect_ratio=decrease,pad=${fit[0]}:${fit[1]}:(ow-iw)/2:(oh-ih)/2,` : '') + 'scale=16:16:flags=area,format=gray', '-f', 'rawvideo', 'taste.raw',
      ...(sound ? ['-map', '0:a:0', '-t', fixed6(stretch), '-ac', '2', '-ar', '8000', '-f', 's16le', 'taste.pcm'] : [])], { cwd: directory, timeout: 120_000, input: stdin }));
    const all = await readFile(path.join(directory, 'taste.raw'));
    const heard = sound ? await readFile(path.join(directory, 'taste.pcm')) : null;
    const shown = [];
    for (let start = 0; start + 256 <= all.length; start += 256) {
      const picture = all.subarray(start, start + 256);
      const mean = picture.reduce((sum, value) => sum + value, 0) / 256;
      const spread = Math.sqrt(picture.reduce((sum, value) => sum + (value - mean) ** 2, 0) / 256);
      shown.push({ picture, mean, spread });
    }
    // How loud each of the two channels is, over all of the stretch and over its middle (0.05 s left out at either end).
    const loud = [0, 0], inner = [0, 0];
    if (heard) {
      const frames = heard.length >> 2;
      for (const channel of [0, 1]) {
        let whole = 0, middle = 0, counted = 0;
        for (let i = 0; i < frames; i += 1) {
          const value = heard.readInt16LE(i * 4 + channel * 2) ** 2;
          whole += value;
          if (i >= 400 && i < frames - 400) { middle += value; counted += 1; }
        }
        loud[channel] = frames ? Math.sqrt(whole / frames) : 0;
        inner[channel] = counted ? Math.sqrt(middle / counted) : 0;
      }
    }
    return { shown, loud, inner };
  } finally {
    await discard(path.join(directory, 'taste.raw'));
    await discard(path.join(directory, 'taste.pcm'));
  }
}

// Does the small picture of the result show what this small picture of the original shows?
function samePictureSmall(meant, made) {
  if (meant.spread < 6) {
    // A plain picture (black, one colour): the result is as plain and about as bright.
    return made.spread < 12 && Math.abs(made.mean - meant.mean) < 48;
  }
  if (made.spread < Math.max(1.5, 0.15 * meant.spread)) return false;
  if (meant.mean >= 40 && made.mean < 0.25 * meant.mean) return false;
  let together = 0;
  for (let i = 0; i < 256; i += 1) together += (meant.picture[i] - meant.mean) * (made.picture[i] - made.mean);
  return together / (256 * meant.spread * Math.max(made.spread, 1e-9)) >= 0.2;
}

/**
 * Before anything is published, with every encoder: at up to eight places spread over the result, in
 * the middle of a piece each (pieces of a second and more when there are eight of them, else any piece
 * of three pictures and more), a small picture and a short stretch of sound are compared with the
 * original at the place the plan gives (the original fitted into the result's shape as the plan fits
 * it). The picture may be the original's at that moment or one frame of the result before or after
 * it: where every frame differs from the next (a strobe light, flashes, very fast cuts) the two
 * readers are that far apart. A result that is black, plain or silent where the original is not,
 * that shows something else, that is far quieter or has lost one of its two channels, is not
 * published. It reads sixteen short stretches, not the files.
 */
async function sameAtPlaces(directory, plan, output, sources) {
  const pieces = piecesOf(at(plan, 'filter_graph'), at(output, 'fps'));
  const inputs = at(plan, 'inputs');
  if (!pieces) { encoderReport.places = 'not compared: the plan could not be read for it'; return; }
  const rate = number(at(output, 'fps'));
  const usable = least => pieces.filter(piece => piece.length >= least && isDict(inputs[piece.input]));
  let pool = usable(1);
  if (pool.length < 8) pool = usable(3 / rate - 1e-9);
  const step = Math.max(1, pool.length / 8), chosen = [];
  for (let i = 0; i < pool.length && chosen.length < 8; i += step) chosen.push(pool[Math.floor(i)]);
  let compared = 0;
  const began = Date.now();
  for (const piece of chosen) {
    const input = inputs[piece.input], key = at(input, 'source_id'), middle = piece.length / 2;
    const sound = at(sources[key], 'has_audio') === true;
    const own = number(at(sources[key], 'fps_num')) / number(at(sources[key], 'fps_den'));
    // One frame of the result, or of the original when that is longer, to either side; never more than 45 ms.
    const aside = Math.min(0.045, Math.max(1 / rate, 1 / own));
    const moment = at(input, 'inpoint_s') + piece.from + middle;
    const early = Math.min(aside, moment);
    // The stretch of sound stays inside the piece; in a piece too short for a stretch worth hearing, only the picture is compared.
    const stretch = Math.min(0.3, middle - 0.03), heard = sound && stretch >= 0.14;
    const made = await tasteOf(directory, 'completed.mp4', piece.at + middle, heard, null, 1, stretch);
    const meant = await tasteOf(directory, key + '.mp4', moment - early, heard, [at(output, 'width'), at(output, 'height')],
      Math.min(9, Math.max(3, Math.round((early + aside) * own) + 1)), stretch);
    if (made.shown.length !== 1 || !meant.shown.length) throw new InputError(NOT_THE_SAME);
    if (!meant.shown.some(picture => samePictureSmall(picture, made.shown[0]))) throw new InputError(NOT_THE_SAME);
    // Sound: what is clearly heard in the middle of the original's stretch is heard in the result, in each channel;
    // a tenth of the loudness and less is not the same sound.
    if (heard) {
      for (const channel of [0, 1]) {
        if (meant.inner[channel] >= 60 && made.loud[channel] < 0.08 * meant.inner[channel]) throw new InputError(NOT_THE_SAME);
      }
    }
    compared += 1;
  }
  encoderReport.places = compared;
  encoderReport.places_seconds = (Date.now() - began) / 1000;
}
const NOT_THE_SAME = 'The finished video does not show or sound as the originals do at the places that were compared, so it was not published. Render again.';

async function validateOutput(directory, name, output) {
  const info = await probeJson(directory, name);
  const streams = at(info, 'streams');
  if (!Array.isArray(streams)) throw new Error('no streams');
  const only = kind => {
    const found = streams.filter(s => at(s, 'codec_type') === kind);
    if (found.length !== 1) throw new Error('not one stream');
    return found[0];
  };
  const video = only('video'), audio = only('audio');
  const durations = [at(info, 'format'), video, audio].map(s => pyFloat(at(s, 'duration')));
  if (streams.length !== 2 || at(video, 'codec_name') !== 'h264' || at(audio, 'codec_name') !== 'aac' ||
      pyInt(at(audio, 'sample_rate')) !== 48000 || !pyEqual(at(audio, 'channels'), 2) ||
      !pyEqual(at(video, 'width'), at(output, 'width')) || !pyEqual(at(video, 'height'), at(output, 'height')) ||
      pyInt(at(video, 'nb_frames')) !== at(output, 'frames') ||
      !durations.every(n => Math.abs(n - at(output, 'duration_s')) <= Math.max(0.05, 1 / at(output, 'fps')))) {
    throw new InputError("The output did not match the saved plan's frame count, duration or streams.");
  }
  await wholeFile(directory, name);
  return durations[0];
}

// The index of an MP4 sits at its front, so a file that lost its end still
// shows the right frames and length. (The first driver accepted such a file.)
// Here the boxes of the file must fill it exactly, with nothing missing and
// nothing after them, and its last seconds must decode without an error.
async function wholeFile(directory, name) {
  const handle = await open(path.join(directory, name), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const length = BigInt((await handle.stat()).size);
    const seen = new Set();
    const head = Buffer.alloc(16);
    let position = 0n, boxes = 0;
    while (position < length) {
      if (++boxes > 64) throw new Error('too many boxes');
      const { bytesRead } = await handle.read(head, 0, 16, position);
      if (bytesRead < 8) throw new Error('a cut box');
      let size = BigInt(head.readUInt32BE(0));
      if (size === 1n) { if (bytesRead < 16) throw new Error('a cut box'); size = head.readBigUInt64BE(8); if (size < 16n) throw new Error('a bad box'); }
      else if (size < 8n) throw new Error('a bad box');
      seen.add(head.toString('latin1', 4, 8));
      position += size;
    }
    if (position !== length || !['ftyp', 'moov', 'mdat'].every(box => seen.has(box))) throw new Error('the file is not whole');
  } finally { await handle.close(); }
  await run('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-nostats', '-xerror', '-err_detect', 'explode', '-threads', '2',
    ...MOV_OPTIONS, '-sseof', '-3', '-i', name, '-map', '0:v:0', '-map', '0:a:0', '-f', 'null', '-'], { cwd: directory, timeout: 600_000, silent: true });
}

async function sha256Of(file) {
  const digest = createHash('sha256');
  const stream = await regularFile(file);
  try {
    const block = Buffer.allocUnsafe(BLOCK);
    for (;;) {
      const length = await readFully(stream, block);
      if (!length) break;
      digest.update(block.subarray(0, length));
    }
  } finally { await stream.close(); }
  return digest.digest('hex');
}

async function executePlan(request, delivery) {
  const plan = at(request, 'plan'), sources = at(request, 'sources');
  const output = checkedOutput(plan);
  validateGraph(at(plan, 'filter_graph'), output);
  const inputs = at(plan, 'inputs');
  const mismatch = () => {
    if (!Array.isArray(inputs) || !(1 <= inputs.length && inputs.length <= MAX_RANGES) || !isInt(at(plan, 'atoms')) ||
        at(plan, 'atoms') !== inputs.length) return true;
    const ids = new Set();
    for (const item of inputs) {
      const id = at(item, 'source_id');
      if (id !== null && typeof id === 'object') throw new Error('unhashable');
      ids.add(typeof id === 'string' ? 'text:' + id : id);
    }
    if (!isDict(sources)) throw new Error('no sources');
    const keys = Object.keys(sources);
    if (ids.size !== keys.length || !keys.every(key => ids.has('text:' + key))) return true;
    return !pyEqual(at(plan, 'source_sha256'), Object.fromEntries(keys.map(key => [key, at(sources[key], 'sha256')])));
  };
  if (mismatch()) throw new InputError('The render plan does not match the verified originals.');
  const directory = at(request, 'directory');
  await checkWorkDirectory(directory);
  if (Object.hasOwn(plan, 'schema_version') && plan.schema_version !== 1) throw new InputError(NEWER_PLAN);
  for (const name of ['completed.mp4', 'filters.graph', 'input_0.ffconcat']) if (await exists(path.join(directory, name))) throw new InputError(USED_FOLDER);

  const verifySnapshots = async () => {
    for (const key of Object.keys(sources)) {
      if (!SOURCE_ID.test(key) || !pyEqual(await snapshotIdentity(path.join(directory, key + '.mp4')), at(at(request, 'snapshots'), key))) {
        throw new InputError('An original snapshot changed after Laicut prepared the render plan.');
      }
    }
  };

  await verifySnapshots();
  const args = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-nostats', '-n', '-copyts', '-filter_complex_threads', '2'];
  let totalInputDuration = 0;
  for (const [index, item] of inputs.entries()) {
    const key = at(item, 'source_id');
    if (typeof key !== 'string' || !SOURCE_ID.test(key) || !Object.hasOwn(sources, key)) {
      throw new InputError('The render plan references an unbound original.');
    }
    const [start, end, duration] = ['inpoint_s', 'outpoint_s', 'duration_s'].map(name => at(item, name));
    const invalid = () => {
      if (!isNumber(start) || !(0 <= start)) return true;
      const whole = number(at(sources[key], 'duration_s'));
      return !(start < whole) || !positive(end, whole + 60) || end <= start || !positive(duration, whole + 1);
    };
    if (invalid()) throw new InputError('Invalid FFmpeg input range.');
    totalInputDuration += duration;
    const manifest = `input_${index}.ffconcat`;
    const file = await open(path.join(directory, manifest), 'wx', 0o600);
    try {
      // Where no link could be made (Windows without that right), this private manifest names the original itself.
      const place = await placeOf(path.join(directory, key + '.mp4'));
      const named = place?.byPath ? place.where.replaceAll("'", "'\\''") : key + '.mp4';
      await file.writeFile(`ffconcat version 1.0\nfile '${named}'\noption format_whitelist mov\n` +
        'option enable_drefs 0\noption use_absolute_path 0\n' +
        `inpoint ${fixed6(start)}\noutpoint ${fixed6(end)}\nduration ${fixed6(duration)}\n`);
    } finally { await file.close(); }
    args.push('-threads', '1', '-f', 'concat', '-safe', '0', '-protocol_whitelist', 'file', '-i', manifest);
  }
  if (at(output, 'duration_s') > totalInputDuration + inputs.length / at(output, 'fps') + 0.001) {
    throw new InputError('The export duration exceeds the supplied FFmpeg inputs.');
  }
  const graphText = await fittingGraph(directory, plan, output);
  const graphFile = await open(path.join(directory, 'filters.graph'), 'wx', 0o600);
  try { await graphFile.writeFile(soundOnItsClock(graphText)); } finally { await graphFile.close(); }
  const staged = path.join(directory, 'completed.mp4');
  args.push(planOption(), 'filters.graph', '-map', '[vout]', '-map', '[aout]', '-map_metadata', '-1', '-map_chapters', '-1');
  const ending = ['-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '192k', '-movflags', '+faststart',
    '-t', pyText(at(output, 'duration_s') + 1, isInt(at(output, 'duration_s'))), 'completed.mp4'];
  // The computer's own encoder first, when one has proven itself; whatever it makes passes the same checks,
  // and when it fails, or its file does, the software encoder makes the video as the first driver did.
  const own = await ownEncoder(directory, output);
  let duration = null;
  if (own) {
    try {
      await run('ffmpeg', [...args, ...encoderOptions(own, output), ...ending], { cwd: directory, timeout: 86_400_000, guarded: true });
      const measuredLength = await validateOutput(directory, 'completed.mp4', output);
      await samePicture(directory, args, output);
      await sameAtPlaces(directory, plan, output, sources);
      duration = measuredLength;
      encoderReport.used = own;
    } catch {
      await discard(staged);
      encoderReport.fallback = true;
    }
  }
  if (duration === null) {
    // FFmpeg is asked to say errors only. When it says anything, it could not read part of an original
    // (a damaged or cut-off recording: it fills the gap with whatever it has and ends as if all were well).
    try { await run('ffmpeg', [...args, ...encoderOptions('x264', output), ...ending], { cwd: directory, timeout: 86_400_000, silent: true, guarded: true }); }
    catch (error) {
      // An original that was moved, deleted or changed while FFmpeg worked is the reason, and is said as such.
      if (!stopping) await verifySnapshots();
      if (error.reported) throw new InputError('FFmpeg reported errors while it read the originals, so nothing was published. An original may be damaged or incomplete.');
      throw error;
    }
    try {
      duration = await validateOutput(directory, 'completed.mp4', output);
      await sameAtPlaces(directory, plan, output, sources);
    } catch (error) {
      if (!stopping) await verifySnapshots();
      throw error;
    }
    encoderReport.used = 'x264';
  }
  await verifySnapshots();
  const report = { script_id: at(plan, 'script_id'), script_sha256: at(request, 'snapshot'), atoms: inputs.length, duration_s: duration };
  if (delivery) {
    report.output_sha256 = await sha256Of(staged);
    report.size_bytes = (await stat(staged)).size;
    await delivery.claim.verify();
    if (!await placeNew(delivery.dir, 'proof_' + delivery.watch + '.json', Buffer.from(JSON.stringify(report)))) throw new Error('a receipt exists');
    await delivery.claim.verify();
  }
  const destination = at(request, 'output');
  if (typeof destination !== 'string') throw new Error('no output');
  if (await exists(destination)) throw new InputError(OUTPUT_APPEARED);
  try { await publish(staged, destination); }
  catch (error) { if (error.code === 'EEXIST') throw new InputError(OUTPUT_APPEARED); throw error; }
  return report;
}

// A request as the first driver received it: JSON text of at most 2 MiB.
function received(request) {
  const text = JSON.stringify(request);
  if (text === undefined) throw new Error('no request');
  if (Buffer.byteLength(text) > MAX_REQUEST) throw new InputError('The render request exceeds the supported size.');
  return JSON.parse(text);
}

/**
 * Copy the bound originals into the private folder, check each against its
 * fingerprint and measure it. `request`: { directory, bindings: { src_N: { original, sha256 } }, output }.
 * Returns { sources, snapshots }.
 */
export async function probe(request) {
  return probeSources(received(request));
}

async function executeReceived(request) {
  const watchId = isDict(request) && Object.hasOwn(request, 'watch_id') ? request.watch_id : null;
  if (!isDict(request)) throw new Error('no request');
  if (watchId === null || watchId === false || watchId === 0 || watchId === '' ||
      (Array.isArray(watchId) && !watchId.length) || (isDict(watchId) && !Object.keys(watchId).length)) return executePlan(request);
  const watch = pyUuid(watchId);
  const dir = await receiptDirectory(at(at(request, 'plan'), 'project_id'));
  const claim = await claimWriter(dir, watch);
  try { return await executePlan(request, { dir, watch, claim }); }
  finally { await claim.release(); }
}

/**
 * Check the instructions, run FFmpeg, check the result and give it its name.
 * `request`: { directory, output, watch_id, sources, snapshots, plan, snapshot }.
 * Returns the report: { script_id, script_sha256, atoms, duration_s } and, with a watch, { output_sha256, size_bytes }.
 */
export async function execute(request) {
  return executeReceived(received(request));
}

/**
 * While a render runs: when the command is told to stop (Ctrl+C, a closed
 * terminal, a kill), FFmpeg is stopped and the private folder is removed
 * before this process ends. Returns the function that ends the watch.
 */
export function stopCleanly(directory) {
  const signals = windows ? ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] : ['SIGINT', 'SIGTERM', 'SIGHUP'];
  const handlers = new Map();
  for (const signal of signals) {
    const handler = () => {
      stopping = true;
      stopPrograms();
      try { writeSync(2, STOPPED + '\n'); } catch { /* nobody listens */ }
      if (directory) { try { rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* it stays, private */ } }
      for (const [name, known] of handlers) process.removeListener(name, known);
      if (windows) process.exit(1);
      process.kill(process.pid, signal);
    };
    handlers.set(signal, handler);
    process.on(signal, handler);
  }
  return () => { for (const [name, known] of handlers) process.removeListener(name, known); };
}

/** For the tests that compare this driver with the first one. */
export const tested = { frameRate, pyText, isInt, macDiskKind };

// ---- started as a program

async function standardInput(limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > limit) break;
    chunks.push(chunk);
  }
  return { bytes: Buffer.concat(chunks), tooLong: size > limit };
}

// JSON.parse refuses NaN and Infinity as bad JSON; the first driver named them.
function namesConstant(text) {
  return /(?:NaN|Infinity)/.test(text.replace(/"(?:[^"\\]|\\.)*"/gs, '""'));
}

async function main(argv) {
  if (argv.length === 4 && argv[0] === '--check-delivery') {
    console.log(await checkWriter(...argv.slice(1)));
    return;
  }
  if (argv.length !== 1 || !['--probe', '--execute'].includes(argv[0])) throw new InputError('Use the workspace render command.');
  const { bytes, tooLong } = await standardInput(MAX_REQUEST);
  if (tooLong) throw new InputError('The render request exceeds the supported size.');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  let request;
  try { request = JSON.parse(text); }
  catch (error) { if (namesConstant(text)) throw new InputError('JSON must contain finite numbers.'); throw error; }
  const result = argv[0] === '--probe' ? await probeSources(request) : await executeReceived(request);
  console.log(JSON.stringify(result));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.umask(0o077);
  const stop = stopCleanly();
  main(process.argv.slice(2)).then(() => { stop(); }, error => {
    stopPrograms();
    process.stderr.write(failureText(error) + '\n');
    process.exitCode = 1;
    stop();
  });
}
