#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
//
// media.mjs: a small media engine for people who cut video with an agent.
//
// It looks at recordings, takes sound out of them, joins pieces of sound and
// assembles pieces of picture and sound into one MP4 or WAV from a short
// instruction file. It needs Node.js 22 or later and FFmpeg 6 or later with
// ffprobe, and nothing else: no packages, no login, no network.
//
//   node media.mjs --help
//
// One JSON document goes to standard output; its "say" is one plain sentence
// for the person. Progress goes to standard error.

import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { constants as FS, createReadStream, createWriteStream, existsSync, readFileSync, readdirSync, realpathSync, rmSync, rmdirSync, statSync, accessSync } from 'node:fs';
import { chmod, link, mkdir, open, utimes, readFile, readdir, rename, rm, rmdir, stat, statfs, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

export const VERSION = '0.4.0';
export const FORMAT_VERSION = 1;

const windows = process.platform === 'win32';
const SOUND_RATE = 48000;
const MAX_PIECES = 500;
const MAX_INSTRUCTION_BYTES = 1024 * 1024;
const SEEK_LEAD = 0.5; // seconds read before a piece, so that picture and sound decode cleanly
const FORMATS = ['mov', 'mp4', 'm4a', '3gp', '3g2', 'mj2', 'matroska', 'webm', 'mxf', 'avi', 'mpegts', 'mpeg', 'wav', 'w64',
  'aiff', 'caf', 'flac', 'mp3', 'ogg', 'aac', 'ac3', 'eac3', 'asf', 'flv', 'dv'];
const STANDARD_RATES = [[24000, 1001], [24, 1], [25, 1], [30000, 1001], [30, 1], [50, 1], [60000, 1001], [60, 1]];

// ---- failures

/** A failure with a sentence the person can read. */
export class Fail extends Error {
  constructor(code, say, extra = {}) { super(say); this.code = code; this.extra = extra; }
}

// ---- small things

const round6 = value => Math.round(value * 1e6) / 1e6;
const secondsText = value => (Math.round(value * 1e6) / 1e6).toFixed(6);
const gcd = (a, b) => { while (b) [a, b] = [b, a % b]; return Math.abs(a); };
const rateText = rate => rate.den === 1 ? String(rate.num) : (rate.num / rate.den).toFixed(3).replace(/0+$/, '');
const plural = (count, word) => count + ' ' + word + (count === 1 ? '' : 's');

function lengthText(seconds) {
  const whole = Math.round(seconds);
  if (seconds < 10) return (Math.round(seconds * 100) / 100) + ' s';
  if (seconds < 59.95) return (Math.round(seconds * 10) / 10) + ' s';
  const h = Math.floor(whole / 3600), m = Math.floor(whole % 3600 / 60), s = whole % 60;
  return (h ? h + ' h ' : '') + m + ' min ' + String(s).padStart(2, '0') + ' s';
}

function sizeText(bytes) {
  if (bytes >= 1e9) return (bytes / 1e9).toFixed(1) + ' GB';
  if (bytes >= 1e6) return Math.round(bytes / 1e6) + ' MB';
  return Math.max(1, Math.round(bytes / 1e3)) + ' kB';
}

// What the computer's short error names mean.
function reason(error) {
  const known = { ENOENT: 'a folder on the way to it does not exist', ENOTDIR: 'a part of that path is a file, not a folder', EEXIST: 'a file of that name is in the way',
    EACCES: 'this computer does not allow it', EPERM: 'this computer does not allow it', EROFS: 'that disk can only be read', ENOSPC: 'the disk is full',
    ENAMETOOLONG: 'the name is too long for this disk', EIO: 'the disk gave an error', EBUSY: 'another program holds it', EINVAL: 'the name has characters this disk does not take' };
  return known[error?.code] ?? String(error?.code ?? error?.message ?? error);
}

// Make a folder and those above it. Tells the topmost one it had to make, so that they can be taken away again.
async function makeFolders(folder) {
  const missing = [];
  let at = folder;
  for (;;) {
    let info = null;
    try { info = await stat(at); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (info) { if (!info.isDirectory()) throw Object.assign(new Error('not a folder'), { code: at === folder ? 'EEXIST' : 'ENOTDIR' }); break; }
    missing.unshift(at);
    const parent = path.dirname(at);
    if (parent === at) throw Object.assign(new Error('no root'), { code: 'ENOENT' });
    at = parent;
  }
  for (const one of missing) { try { await mkdir(one); } catch (error) { if (error.code !== 'EEXIST') throw error; } }
  return missing[0] ?? null;
}

let quiet = false;
function progress(text) { if (!quiet) process.stderr.write('[media] ' + text + '\n'); }

// ---- finding FFmpeg

const helperDirectory = () => path.join(os.homedir(), '.laicut', 'bin');

function toolDirectories() {
  const places = [];
  if (process.env.LAICUT_MEDIA_TOOLS) places.push(process.env.LAICUT_MEDIA_TOOLS);
  places.push(helperDirectory());
  if (process.platform === 'darwin') places.push('/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin', '/usr/bin');
  else if (!windows) places.push('/usr/local/bin', '/usr/bin', '/bin', '/home/linuxbrew/.linuxbrew/bin');
  else {
    const local = process.env.LOCALAPPDATA;
    if (local) {
      places.push(path.join(local, 'Microsoft', 'WinGet', 'Links'));
      try {
        const packages = path.join(local, 'Microsoft', 'WinGet', 'Packages');
        for (const pack of readdirSync(packages).filter(name => /^Gyan\.FFmpeg/i.test(name)).sort()) {
          for (const build of readdirSync(path.join(packages, pack)).sort().reverse()) places.push(path.join(packages, pack, build, 'bin'));
        }
      } catch { /* winget has installed nothing here */ }
    }
    places.push(path.join(process.env.ProgramData || 'C:\\ProgramData', 'chocolatey', 'bin'));
    if (process.env.USERPROFILE) places.push(path.join(process.env.USERPROFILE, 'scoop', 'shims'));
  }
  return places.filter(place => path.isAbsolute(place));
}

const tools = new Map();
function findTool(name) {
  if (tools.has(name)) return tools.get(name);
  for (const directory of toolDirectories()) {
    const candidate = path.join(directory, windows ? name + '.exe' : name);
    try {
      const real = realpathSync(candidate);
      if (!statSync(real).isFile()) continue;
      if (!windows) accessSync(real, FS.X_OK);
      tools.set(name, real);
      return real;
    } catch { /* not here */ }
  }
  throw new Fail('no_ffmpeg', 'FFmpeg is not installed on this computer: ' + name + ' was looked for in ' + helperDirectory() +
    ' and in the usual places. The Laicut helper installs it.', { looked_in: toolDirectories() });
}

function toolEnv() {
  const env = { LC_ALL: 'C', LANG: 'C' };
  const keep = windows ? ['SystemRoot', 'windir', 'TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA', 'ProgramData', 'SystemDrive', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE']
    : ['HOME', 'TMPDIR'];
  for (const name of keep) if (process.env[name] !== undefined) env[name] = process.env[name];
  const root = process.env.SystemRoot || 'C:\\Windows';
  env.PATH = windows ? [path.dirname(findTool('ffmpeg')), path.join(root, 'System32'), root].join(path.delimiter) : '/usr/bin:/bin';
  return env;
}

const neutralDirectory = () => windows ? (process.env.SystemRoot || 'C:\\Windows') : '/';

// ---- running FFmpeg

const children = new Set();
let stopping = false;

// A run that is killed outright (a host's timeout does exactly that) cannot stop its FFmpeg or clean up.
// So a small second process holds the other end of a pipe. It is told which programs run and which
// folders are in use; when the pipe closes without a goodbye, it stops those programs and removes those folders.
let guard = null;
function startGuard() {
  if (guard || process.env.LAICUT_MEDIA_NO_GUARD) return;
  try {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--guard', String(process.pid)],
      { detached: true, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'], cwd: neutralDirectory() });
    child.on('error', () => { guard = null; });
    child.stdin.on('error', () => { guard = null; });
    child.unref(); child.stdin.unref?.();
    guard = child;
    for (const folder of workFolders) tellGuard('+f', folder);
    for (const file of temporaryFiles) tellGuard('+f', file);
  } catch { guard = null; }
}
function tellGuard(word, value) {
  if (!guard) return;
  try { guard.stdin.write(word + ' ' + JSON.stringify(value) + '\n'); } catch { guard = null; }
}
// Sets that tell the guard what they hold.
class Guarded extends Set {
  add(value) { if (!this.has(value)) tellGuard('+f', value); return super.add(value); }
  delete(value) { if (this.has(value)) tellGuard('-f', value); return super.delete(value); }
  clear() { for (const value of this) tellGuard('-f', value); super.clear(); }
}

async function guardMain() {
  const pids = new Set(), paths = new Set();
  let pending = '', farewell = false, finishing = false;
  const finish = async () => {
    if (finishing) return;
    finishing = true;
    if (!farewell) {
      for (const pid of pids) { try { process.kill(pid, 'SIGKILL'); } catch { /* it has ended */ } }
      for (let attempt = 0; attempt < 20 && paths.size; attempt++) {
        if (attempt) await new Promise(done => setTimeout(done, 250));
        for (const item of [...paths]) {
          // only what this program names so itself
          if (!/^(\.laicut-media-\d+-[0-9a-f]+\.tmp|tmp-\d+-[0-9a-f]+\.[a-z0-9]+|run-\d+-[0-9a-f]+\.json)$/.test(path.basename(item))) { paths.delete(item); continue; }
          try { rmSync(item, { recursive: true, force: true }); paths.delete(item); } catch { /* a program still holds it */ }
        }
      }
    }
    process.exit(0);
  };
  process.stdin.on('data', chunk => {
    pending += chunk.toString('utf8');
    let at;
    while ((at = pending.indexOf('\n')) >= 0) {
      const line = pending.slice(0, at); pending = pending.slice(at + 1);
      const word = line.slice(0, 2);
      let value;
      try { value = JSON.parse(line.slice(3)); } catch { continue; }
      if (word === '+p') pids.add(value); else if (word === '-p') pids.delete(value);
      else if (word === '+f') paths.add(value); else if (word === '-f') paths.delete(value);
      else if (word === 'by') farewell = true;
    }
  });
  process.stdin.on('end', finish);
  process.stdin.on('close', finish);
  process.stdin.on('error', finish);
}

/**
 * Start ffmpeg or ffprobe with its arguments as a list (never a shell) and wait.
 * Resolves with { code, stdout, stderr }. `onLine` gets every line of standard output as it comes.
 */
function run(tool, args, { onLine, onData, input, capture = true, limit = 64 * 1024 * 1024 } = {}) {
  const executable = findTool(tool);
  return new Promise((resolve, reject) => {
    if (stopping) return reject(new Fail('stopped', 'Stopped.'));
    const child = spawn(executable, args, { cwd: neutralDirectory(), env: toolEnv(), windowsHide: true,
      stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    children.add(child);
    if (child.pid) tellGuard('+p', child.pid);
    // The person keeps working while this runs: the encoder gets what the computer has left over.
    if (tool === 'ffmpeg' && child.pid) { try { os.setPriority(child.pid, 10); } catch { /* not allowed here */ } }
    const out = [];
    let outSize = 0, pending = '', errText = '';
    child.stdout.on('data', chunk => {
      if (onData) onData(chunk);
      else if (onLine) {
        pending += chunk.toString('utf8');
        let at;
        while ((at = pending.indexOf('\n')) >= 0) { onLine(pending.slice(0, at).trim()); pending = pending.slice(at + 1); }
      } else if (capture) {
        outSize += chunk.length;
        if (outSize > limit) child.kill('SIGKILL'); else out.push(chunk);
      }
    });
    child.stderr.on('data', chunk => { errText = (errText + chunk.toString('utf8')).slice(-6000); });
    child.on('error', error => { children.delete(child); reject(new Fail('no_ffmpeg', tool + ' could not be started: ' + error.message)); });
    child.on('close', code => {
      children.delete(child);
      if (child.pid) tellGuard('-p', child.pid);
      if (stopping) return reject(new Fail('stopped', 'Stopped.'));
      resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: errText });
    });
    if (input) {
      child.stdin.on('error', () => { /* ffmpeg ended first; its exit code tells */ });
      input(child.stdin).catch(() => { try { child.stdin.destroy(); } catch { /* closed */ } });
    }
  });
}

// What FFmpeg's last words mean, as a sentence for the person.
function ffmpegFailure(stderr, what, folder) {
  const said = String(stderr ?? '');
  if (/No space left on device|ENOSPC|There is not enough space on the disk|Disk quota exceeded/i.test(said)) {
    return new Fail('disk_full', 'The disk is full: there was not enough room in ' + folder + ' to finish. Free some space or choose another folder, then run it again.');
  }
  if (/File too large|EFBIG/i.test(said)) {
    return new Fail('file_too_large', 'The disk with ' + folder + ' cannot hold a file this large (disks formatted as FAT32 stop at 4 GB). Choose another disk.');
  }
  if (/Permission denied|Operation not permitted|Read-only file system|Access is denied/i.test(said)) {
    return new Fail('no_permission', 'This computer does not let me write into ' + folder + '. Choose another folder for the result.');
  }
  const last = said.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(-3).join(' | ').slice(-500);
  return new Fail('ffmpeg_failed', what + ' did not work. FFmpeg said: ' + (last || 'nothing'), { ffmpeg_said: last });
}

let ffmpegFacts = null;
async function aboutFfmpeg() {
  if (ffmpegFacts) return ffmpegFacts;
  const version = await run('ffmpeg', ['-hide_banner', '-version']);
  const major = Number(/^ffmpeg version \D*(\d+)/m.exec(version.stdout)?.[1] ?? 0);
  const encoders = (await run('ffmpeg', ['-hide_banner', '-encoders'])).stdout;
  const filters = (await run('ffmpeg', ['-hide_banner', '-filters'])).stdout;
  const has = (text, name) => new RegExp('^\\s*\\S+\\s+' + name + '\\s', 'm').test(text);
  ffmpegFacts = {
    version: /^ffmpeg version (\S+)/m.exec(version.stdout)?.[1] ?? 'unknown', major,
    encoders: ['libx264', 'h264_videotoolbox', 'h264_nvenc', 'h264_qsv', 'h264_amf', 'aac'].filter(name => has(encoders, name)),
    tonemap: has(filters, 'zscale') && has(filters, 'tonemap'),
    deinterlace: has(filters, 'bwdif'),
  };
  return ffmpegFacts;
}

// ---- looking at a file

// A recording is read as a local file and nothing else: no network, no
// playlist, no list of other files, no reference inside it that leads away.
function inputOptions(facts) {
  const options = ['-protocol_whitelist', 'file', '-format_whitelist', facts.demuxer, '-f', facts.demuxer];
  if (facts.demuxer === 'mov') options.push('-enable_drefs', '0', '-use_absolute_path', '0');
  return options;
}

function fraction(text) {
  const match = /^(\d+)\/(\d+)$/.exec(String(text ?? ''));
  if (!match || !Number(match[2]) || !Number(match[1])) return null;
  const divisor = gcd(Number(match[1]), Number(match[2]));
  return { num: Number(match[1]) / divisor, den: Number(match[2]) / divisor };
}

const numberOr = (value, otherwise) => { const number = Number(value); return value !== undefined && value !== 'N/A' && Number.isFinite(number) ? number : otherwise; };

function rotationOf(stream) {
  for (const side of stream.side_data_list ?? []) {
    if (side.rotation !== undefined) return ((Math.round(-Number(side.rotation) / 90) * 90) % 360 + 360) % 360;
  }
  const tag = Number(stream.tags?.rotate);
  return Number.isFinite(tag) ? ((Math.round(tag / 90) * 90) % 360 + 360) % 360 : 0;
}

const probes = new Map();

/** Everything this program needs to know about one file. Throws a Fail when it cannot be used at all. */
// Where a track ends by the file's own index, in the file's time.
function endOf(stream, zero, length) {
  const own = numberOr(stream.duration, null);
  return own === null ? length : round6(Math.min(length + 1, numberOr(stream.start_time, zero) - zero + own));
}

export async function probe(file) {
  if (probes.has(file)) return probes.get(file);
  let info;
  try { info = await stat(file); }
  catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw new Fail('file_missing', 'There is no file ' + file + '.', { file });
    if (error.code === 'EACCES' || error.code === 'EPERM') throw new Fail('no_permission', 'This computer does not let me read ' + file + '.', { file });
    throw new Fail('file_unreadable', 'The file ' + file + ' cannot be read (' + reason(error) + '). If it is on an external or network drive, check that the drive is connected.', { file });
  }
  if (info.isDirectory()) throw new Fail('not_a_file', file + ' is a folder, not a file.', { file });
  if (!info.isFile()) throw new Fail('not_a_file', file + ' is not an ordinary file.', { file });
  if (info.size === 0) throw new Fail('file_empty', 'The file ' + file + ' is empty (0 bytes).', { file });

  const asked = await run('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file', '-format_whitelist', FORMATS.join(','),
    '-show_format', '-show_streams', '-of', 'json', file]);
  let data = null;
  try { data = JSON.parse(asked.stdout); } catch { /* handled below */ }
  if (asked.code !== 0 || !data?.format || !Array.isArray(data.streams)) {
    throw new Fail('not_media', 'The file ' + file + ' is not a video or sound recording this program can read, or it is damaged.', { file });
  }
  const demuxer = String(data.format.format_name).split(',')[0];
  if (!FORMATS.includes(demuxer)) throw new Fail('not_media', 'The file ' + file + ' is in a format this program does not read (' + demuxer + ').', { file });

  const zero = numberOr(data.format.start_time, 0);
  const facts = { file, bytes: info.size, modified: info.mtimeMs, demuxer, container: data.format.format_name, zero,
    length: round6(numberOr(data.format.duration, 0)), video: null, sound: [], notes: [], problems: [] };
  if (!(facts.length > 0)) facts.problems.push('its length is unknown');

  const pictures = data.streams.filter(stream => stream.codec_type === 'video' && !stream.disposition?.attached_pic && Number(stream.width) > 0);
  if (pictures.length) {
    const stream = pictures[0];
    const rotation = rotationOf(stream);
    const sar = fraction(String(stream.sample_aspect_ratio ?? '').replace(':', '/')) ?? { num: 1, den: 1 };
    let width = Number(stream.width), height = Number(stream.height);
    if (sar.num !== sar.den) { if (sar.num > sar.den) width = Math.round(width * sar.num / sar.den); else height = Math.round(height * sar.den / sar.num); }
    if (rotation === 90 || rotation === 270) [width, height] = [height, width];
    const transfer = stream.color_transfer;
    const dolby = (stream.side_data_list ?? []).find(side => side.dv_profile !== undefined);
    const bits = /p(\d\d)(le|be)$/.exec(stream.pix_fmt ?? '')?.[1];
    facts.video = {
      index: stream.index, codec: stream.codec_name, profile: stream.profile,
      width, height, stored_width: Number(stream.width), stored_height: Number(stream.height), rotation,
      pixel_format: stream.pix_fmt, bits: bits ? Number(bits) : 8,
      hdr: transfer === 'smpte2084' ? 'PQ' : transfer === 'arib-std-b67' ? 'HLG' : null,
      dolby_vision_profile: dolby ? Number(dolby.dv_profile) : null,
      matrix: stream.color_space, range: stream.color_range, transfer, primaries: stream.color_primaries,
      interlaced: ['tt', 'bb', 'tb', 'bt'].includes(stream.field_order),
      nominal: fraction(stream.r_frame_rate), average: fraction(stream.avg_frame_rate),
      first: round6(numberOr(stream.start_time, zero) - zero),
      length: numberOr(stream.duration, null), frames: numberOr(stream.nb_frames, null),
      end: endOf(stream, zero, facts.length), end_known: numberOr(stream.duration, null) !== null,
      timecode: stream.tags?.timecode ?? data.format.tags?.timecode ?? null,
    };
    if (pictures.length > 1) facts.notes.push('it has ' + pictures.length + ' picture tracks; the first is used');
  }
  let number = 0;
  for (const stream of data.streams.filter(stream => stream.codec_type === 'audio')) {
    number += 1;
    const lossless = /^pcm_|^flac$|^alac$|^wavpack$|^tta$|^ape$|^mlp$|^truehd$/.test(stream.codec_name);
    const depth = Number(stream.bits_per_raw_sample) || Number(stream.bits_per_sample) || (/^(s16|u8)/.test(stream.sample_fmt) ? 16 : 24);
    facts.sound.push({ track: number, index: stream.index, codec: stream.codec_name, language: stream.tags?.language ?? null,
      title: stream.tags?.title ?? null, channels: Number(stream.channels), layout: stream.channel_layout ?? null,
      rate: Number(stream.sample_rate), bits: lossless ? depth : null, lossless,
      first: round6(numberOr(stream.start_time, zero) - zero), default: Boolean(stream.disposition?.default),
      end: endOf(stream, zero, facts.length), end_known: numberOr(stream.duration, null) !== null });
  }
  if (!facts.video && !facts.sound.length) throw new Fail('not_media', 'The file ' + file + ' has neither picture nor sound in it.', { file });
  if (facts.video) await measureRate(facts);
  probes.set(file, facts);
  return facts;
}

// Is the frame rate constant? The container's own numbers are compared, and
// the times of the first 400 frames are read (their times, not their pictures).
async function measureRate(facts) {
  const video = facts.video;
  const read = await run('ffprobe', ['-v', 'error', ...inputOptions(facts), '-select_streams', String(video.index),
    '-read_intervals', '%+#400', '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', facts.file]);
  const times = read.stdout.split(/\r?\n/).filter(line => /^-?\d/.test(line)).map(line => Number(line.split(',')[0])).filter(Number.isFinite).sort((a, b) => a - b);
  // The frames are read in the order they are stored, so the last few times may have gaps that are no gaps.
  if (times.length >= 400) times.length -= 24;
  const steps = [];
  for (let i = 1; i < times.length; i++) steps.push(times[i] - times[i - 1]);
  const sorted = [...steps].sort((a, b) => a - b);
  const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
  const nominal = video.nominal ? video.nominal.num / video.nominal.den : 0;
  const average = video.average ? video.average.num / video.average.den : 0;
  let constant = steps.length >= 2 && median > 0;
  // A container that stores times in milliseconds (Matroska) moves each frame by up to a millisecond.
  if (constant) constant = steps.every(step => Math.abs(step - median) <= Math.max(0.0011, median * 0.02));
  if (constant && nominal && average) constant = Math.abs(nominal - average) / nominal < 0.005;
  if (steps.length < 2) constant = Boolean(nominal && average && Math.abs(nominal - average) / nominal < 0.005);
  video.constant = constant;
  if (constant) {
    const measured = median > 0 ? 1 / median : nominal;
    const exact = video.nominal && Math.abs(nominal - measured) / measured < 0.01 ? video.nominal
      : nearestStandard(measured, 0.01) ?? { num: Math.round(measured * 1000), den: 1000 };
    video.rate = exact;
  } else {
    video.rate = null;
    video.average_rate = average ? Math.round(average * 1000) / 1000 : (median ? Math.round(1000 / median) / 1000 : null);
  }
  if (video.frames === null && video.rate && facts.length) video.frames_about = Math.round((facts.length - video.first) * video.rate.num / video.rate.den);
}

function nearestStandard(value, tolerance = Infinity) {
  let best = null, distance = Infinity;
  for (const [num, den] of STANDARD_RATES) {
    const d = Math.abs(num / den - value) / value;
    if (d < distance) { distance = d; best = { num, den }; }
  }
  return distance <= tolerance ? best : null;
}

// Can a little of the file really be decoded? Costs a fraction of a second.
async function decodes(facts) {
  const args = ['-v', 'error', '-nostdin', '-t', '0.5', ...inputOptions(facts), '-i', facts.file];
  if (facts.video) args.push('-map', '0:' + facts.video.index, '-frames:v', '1');
  for (const track of facts.sound.slice(0, 4)) args.push('-map', '0:' + track.index);
  args.push('-f', 'null', '-');
  const tried = await run('ffmpeg', args);
  if (tried.code === 0) return null;
  const said = tried.stderr.split(/\r?\n/).filter(Boolean).slice(-2).join(' | ').slice(-300);
  return /Decoder .*not found|decoder not found|No decoder|not currently supported/i.test(tried.stderr)
    ? 'this FFmpeg has no decoder for it (' + said + ')' : 'it cannot be decoded (' + said + ')';
}

// A copy that was cut off keeps its index and loses its end. One look near the end tells, and a search finds where the content stops.
async function contentEnd(facts) {
  if (facts.content_end !== undefined) return facts.content_end;
  const stream = facts.video ?? facts.sound[0];
  const there = async time => {
    const read = await run('ffprobe', ['-v', 'error', ...inputOptions(facts), '-select_streams', String(stream.index),
      '-read_intervals', secondsText(facts.zero + time) + '%+#2', '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', facts.file]);
    return read.stdout.split(/\r?\n/).some(line => /^-?\d/.test(line));
  };
  const last = Math.max(0, Math.min(stream.end, facts.length) - 1.5);
  facts.content_end = null;
  if (last <= 0 || await there(last)) return null;
  let low = 0, high = last;
  while (high - low > 0.2) { const middle = (low + high) / 2; if (await there(middle)) low = middle; else high = middle; }
  facts.content_end = Math.round(low * 10) / 10;
  return facts.content_end;
}
const cutOff = (facts, end) => 'it is incomplete: its index promises ' + lengthText(facts.length) + ', but what is in the file ends at about ' + lengthText(end) +
  ' (a copy that was cut off, or a recording that was not finished)';

// Read every frame and every sample of a file, and stop at the first that cannot be read.
async function readThrough(facts) {
  const args = ['-hide_banner', '-v', 'error', '-nostdin', '-nostats', '-progress', 'pipe:1', '-xerror', ...inputOptions(facts), '-i', facts.file];
  if (facts.video) args.push('-map', '0:' + facts.video.index);
  for (const track of facts.sound) args.push('-map', '0:' + track.index);
  args.push('-f', 'null', '-');
  let at = 0, shown = 0;
  const went = await run('ffmpeg', args, { onLine: line => {
    const time = /^out_time_us=(\d+)/.exec(line);
    if (!time) return;
    at = Number(time[1]) / 1e6;
    if (Date.now() - shown > 2000) { shown = Date.now(); progress('check: reading ' + path.basename(facts.file) + ', ' + Math.min(99, Math.floor(100 * at / (facts.length || 1))) + '%'); }
  } });
  if (went.code !== 0 || SOURCE_FAULT.test(went.stderr)) return 'it is damaged near ' + lengthText(at) + ': from there it cannot be read cleanly (' + lastWords(went.stderr) + ')';
  if (at < facts.length - 1) return 'it is incomplete: its index promises ' + lengthText(facts.length) + ' and only ' + lengthText(at) + ' can be read';
  return null;
}
const lastWords = stderr => String(stderr ?? '').split(/\r?\n/).map(line => line.replace(/^\[[^\]]*\]\s*/, '').trim()).filter(Boolean).slice(-1).join('').slice(0, 160) || 'no reason given';

// A recording that is still being written, or was replaced, is not the one that was looked at.
async function assertUnchanged(facts) {
  let info = null;
  try { info = await stat(facts.file); } catch { /* gone */ }
  if (!info || info.size !== facts.bytes || info.mtimeMs !== facts.modified) {
    throw new Fail('source_changed', 'The recording ' + facts.file + ' changed while I was working: it is still being written or copied, or it was replaced. Nothing was made. ' +
      'Run this again when the file is complete.', { file: facts.file });
  }
}

// What a person should know about a file before anything is promised.
function describe(facts, ffmpeg) {
  const notes = [...facts.notes], problems = [...facts.problems];
  const video = facts.video;
  if (video) {
    if (!video.constant) notes.push('its frame rate varies (about ' + (video.average_rate ?? '?') + ' a second), as phones and screen recordings do; pieces are brought to a constant rate by repeating or leaving out frames');
    if (video.rotation) notes.push('it is stored turned by ' + video.rotation + ' degrees and is shown upright, ' + video.width + 'x' + video.height);
    if (video.dolby_vision_profile === 5) problems.push('it is Dolby Vision profile 5, whose colours cannot be converted here');
    else if (video.hdr) {
      if (ffmpeg.tonemap) notes.push('it is HDR (' + video.hdr + (video.dolby_vision_profile ? ', Dolby Vision ' + video.dolby_vision_profile : '') + '); the result is ordinary SDR, with the bright parts brought down, and this is slow');
      else problems.push('it is HDR (' + video.hdr + ') and this FFmpeg has no filters to bring HDR down to ordinary video (zscale, tonemap)');
    } else if (video.bits > 8) notes.push('it is ' + video.bits + '-bit; the result is 8-bit');
    if (video.interlaced) notes.push('it is interlaced; pieces are deinterlaced');
    if (video.first > 0.0005) notes.push('the picture starts ' + video.first + ' s after the sound; time 0 is the start of the file');
    if (video.timecode) notes.push('it carries the timecode ' + video.timecode + '; times here count from the start of the file, not from that timecode');
    if (!facts.sound.length) notes.push('it has no sound; pieces from it are silent');
  }
  const late = facts.sound.filter(track => track.first > 0.0005);
  if (late.length) notes.push('sound track ' + late.map(track => track.track).join(', ') + ' starts ' + late[0].first + ' s after the start of the file; the gap is kept as silence');
  if (facts.sound.length > 1) notes.push('it has ' + facts.sound.length + ' sound tracks; track 1 is used unless another is chosen');
  return { notes, problems };
}

function publicFacts(facts, ffmpeg) {
  const { notes, problems } = describe(facts, ffmpeg);
  const video = facts.video;
  return {
    file: facts.file, usable: problems.length === 0, problems, notes,
    container: facts.container, bytes: facts.bytes, length_s: facts.length, length: lengthText(facts.length),
    picture: video ? {
      codec: video.codec, width: video.width, height: video.height, rotation: video.rotation,
      frame_rate: video.rate ? rateText(video.rate) : null, frame_rate_exact: video.rate ? video.rate.num + '/' + video.rate.den : null,
      frame_rate_constant: video.constant, ...(video.constant ? {} : { frame_rate_average: video.average_rate }),
      frames: video.frames ?? video.frames_about ?? null, frames_exact: video.frames !== null,
      bits: video.bits, hdr: video.hdr, interlaced: video.interlaced, starts_at_s: video.first, timecode: video.timecode,
    } : null,
    sound: facts.sound.map(track => ({ track: track.track, codec: track.codec, language: track.language, title: track.title,
      channels: track.channels, layout: track.layout, sample_rate: track.rate, bits: track.bits, starts_at_s: track.first })),
  };
}

// ---- times

/**
 * A time in an instruction: seconds as a number, or text.
 *   75.4   "75.4"   "1:15.4"   "00:01:15.400"   and with frames "00:01:15:10" (";" before the frames for drop-frame)
 * Returns { seconds } or { frames: [h, m, s, f], drop } to be counted at the file's frame rate, or { error }.
 */
export function parseTime(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? { seconds: value } : { error: 'must be 0 or more' };
  if (typeof value !== 'string') return { error: 'must be a number of seconds or a time such as "00:01:15.400"' };
  const text = value.trim();
  let m;
  if ((m = /^(\d+)(\.\d+)?$/.exec(text))) return { seconds: Number(text) };
  if ((m = /^(\d+):([0-5]?\d)(\.\d+)?$/.exec(text))) return { seconds: Number(m[1]) * 60 + Number(m[2] + (m[3] ?? '')) };
  if ((m = /^(\d+):([0-5]?\d):([0-5]?\d)(\.\d+)?$/.exec(text))) return { seconds: Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] + (m[4] ?? '')) };
  if ((m = /^(\d+):([0-5]\d):([0-5]\d)([:;])(\d\d)$/.exec(text))) return { frames: [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[5])], drop: m[4] === ';' };
  return { error: 'is not a time: write seconds (75.4), "1:15.4", "00:01:15.400", or with frames "00:01:15:10"' };
}

// A time with frames, counted from the first frame of the file at the file's own constant frame rate.
function framesToSeconds(parsed, facts) {
  const video = facts.video;
  if (!video) return { error: 'has a frame number, and ' + path.basename(facts.file) + ' has no picture' };
  if (!video.constant) return { error: 'has a frame number, and the frame rate of ' + path.basename(facts.file) + ' varies: write the time with a decimal point instead' };
  const [h, m, s, f] = parsed.frames;
  const base = Math.round(video.rate.num / video.rate.den);
  if (f >= base) return { error: 'has frame ' + f + ', and a second of ' + path.basename(facts.file) + ' has ' + base + ' frames' };
  let count = (h * 3600 + m * 60 + s) * base + f;
  if (parsed.drop) {
    if (video.rate.den !== 1001 || (base !== 30 && base !== 60)) return { error: 'is drop-frame timecode (";"), which exists only at 29.97 and 59.94 frames a second' };
    const dropped = base / 15, minutes = h * 60 + m;
    count -= dropped * (minutes - Math.floor(minutes / 10));
  }
  return { seconds: video.first + count * video.rate.den / video.rate.num };
}

// ---- the instruction

const INSTRUCTION_FIELDS = ['version', 'output', 'pieces', 'size', 'fps', 'fade', 'quality', 'sound'];
const PIECE_FIELDS = ['file', 'start', 'end', 'track', 'silent'];
const SOUND_FIELDS = ['file', 'track', 'offsets'];

function parseRate(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const standard = nearestStandard(value, 0.0005);
    if (standard) return standard;
    if (Number.isInteger(value)) return { num: value, den: 1 };
    return null;
  }
  if (typeof value === 'string') {
    const exact = fraction(value.trim());
    if (exact) return exact;
    if (/^\d+(\.\d+)?$/.test(value.trim())) return parseRate(Number(value));
  }
  return null;
}

/**
 * Read an instruction and everything it names, and turn it into a plan.
 * Every mistake is collected, so that one run tells all of them. Nothing is written.
 */
export async function plan(instruction, base, { outputOverride, acceptDamaged = false } = {}) {
  const errors = [];
  const bad = (where, message) => errors.push({ where, message });
  const finish = () => { if (errors.length) throw new Fail('instruction_invalid', invalidSentence(errors), { errors }); };
  const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const unknown = (object, allowed, where) => {
    for (const key of Object.keys(object)) if (!allowed.includes(key)) bad(where + key, 'is not a field of this format; the fields here are ' + allowed.join(', '));
  };

  if (!isObject(instruction)) { bad('', 'the instruction must be a JSON object'); finish(); }
  unknown(instruction, INSTRUCTION_FIELDS, '');
  if (instruction.version !== FORMAT_VERSION) bad('version', instruction.version === undefined ? 'is missing: write "version": 1' : 'must be ' + FORMAT_VERSION + '; this program knows no other version');

  // the result
  let output = null, kind = null;
  const named = outputOverride ?? instruction.output;
  if (typeof named !== 'string' || !named.trim()) bad('output', 'is missing: the name of the file to make, ending in .mp4 or .wav');
  else {
    output = path.resolve(base, named);
    const ending = path.extname(output).toLowerCase();
    kind = ending === '.mp4' ? 'mp4' : ending === '.wav' ? 'wav' : null;
    let folder = false;
    try { folder = statSync(output).isDirectory(); } catch { /* not there yet */ }
    if (folder) throw new Fail('output_is_folder', output + ' is a folder. Give the result a file name.');
    if (!kind) bad('output', 'must end in .mp4 (picture and sound) or .wav (sound only)');
  }

  // the pieces
  const pieces = [];
  if (!Array.isArray(instruction.pieces) || !instruction.pieces.length) bad('pieces', 'must be a list with at least one piece');
  else if (instruction.pieces.length > MAX_PIECES) bad('pieces', 'has ' + instruction.pieces.length + ' pieces; the most is ' + MAX_PIECES);
  else {
    instruction.pieces.forEach((piece, index) => {
      const where = 'pieces[' + index + '].';
      if (!isObject(piece)) return bad('pieces[' + index + ']', 'must be an object with file, start and end');
      unknown(piece, PIECE_FIELDS, where);
      const entry = { index, number: index + 1, file: null, start: null, end: null, track: 1, silent: false };
      if (typeof piece.file !== 'string' || !piece.file) bad(where + 'file', 'is missing: the recording this piece comes from');
      else { entry.named = piece.file; entry.file = path.resolve(base, piece.file); }
      for (const key of ['start', 'end']) {
        if (piece[key] === undefined) { bad(where + key, 'is missing'); continue; }
        const parsed = parseTime(piece[key]);
        if (parsed.error) bad(where + key, parsed.error); else entry[key] = parsed;
      }
      if (piece.track !== undefined) {
        if (!Number.isInteger(piece.track) || piece.track < 1) bad(where + 'track', 'must be a whole number from 1: the number of the sound track in the file');
        else entry.track = piece.track;
      }
      if (piece.silent !== undefined) {
        if (typeof piece.silent !== 'boolean') bad(where + 'silent', 'must be true or false'); else entry.silent = piece.silent;
      }
      entry.trackChosen = piece.track !== undefined;
      pieces.push(entry);
    });
  }

  // a separate recording of the sound
  let sound = null;
  if (instruction.sound !== undefined) {
    if (!isObject(instruction.sound)) bad('sound', 'must be an object with file and offsets');
    else {
      unknown(instruction.sound, SOUND_FIELDS, 'sound.');
      sound = { file: null, track: 1, offsets: new Map() };
      if (typeof instruction.sound.file !== 'string' || !instruction.sound.file) bad('sound.file', 'is missing: the separate sound recording');
      else sound.file = path.resolve(base, instruction.sound.file);
      if (instruction.sound.track !== undefined) {
        if (!Number.isInteger(instruction.sound.track) || instruction.sound.track < 1) bad('sound.track', 'must be a whole number from 1');
        else sound.track = instruction.sound.track;
      }
      if (!isObject(instruction.sound.offsets) || !Object.keys(instruction.sound.offsets).length) {
        bad('sound.offsets', 'is missing: an object that gives, for each picture file, the time in the sound file where that picture file begins, for example {"camera.mp4": 12.48}');
      } else {
        for (const [name, value] of Object.entries(instruction.sound.offsets)) {
          if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 86400) { bad('sound.offsets.' + name, 'must be a number of seconds (it may be negative)'); continue; }
          const resolved = path.resolve(base, name);
          if (!pieces.some(piece => piece.file === resolved)) bad('sound.offsets.' + name, 'names a file that no piece uses; write it exactly as in the pieces');
          sound.offsets.set(resolved, value);
        }
      }
    }
  }

  // the look and the sound of the result
  let size = null, rate = null, fade = 0.01, quality = 'normal';
  if (instruction.size !== undefined) {
    const m = typeof instruction.size === 'string' ? /^(\d{2,4})x(\d{2,4})$/.exec(instruction.size.trim()) : null;
    if (!m) bad('size', 'must look like "1920x1080"');
    else {
      size = { width: Number(m[1]), height: Number(m[2]) };
      if (size.width % 2 || size.height % 2) bad('size', 'must have even numbers');
      else if (size.width < 64 || size.height < 64 || size.width > 4096 || size.height > 4096 || size.width * size.height > 4096 * 2304) bad('size', 'must be between 64x64 and 4096x2304');
    }
  }
  if (instruction.fps !== undefined) {
    rate = parseRate(instruction.fps);
    if (!rate || rate.num / rate.den < 1 || rate.num / rate.den > 120) { bad('fps', 'must be a frame rate from 1 to 120, such as 25, 29.97 or "30000/1001"'); rate = null; }
  }
  if (instruction.fade !== undefined) {
    if (typeof instruction.fade !== 'number' || !(instruction.fade >= 0) || instruction.fade > 1) bad('fade', 'must be a number of seconds from 0 to 1 (0 means no fades; 0.01 is the usual)');
    else fade = instruction.fade;
  }
  if (instruction.quality !== undefined) {
    if (!['small', 'normal', 'high'].includes(instruction.quality)) bad('quality', 'must be "small", "normal" or "high"'); else quality = instruction.quality;
  }
  if (kind === 'wav') for (const key of ['size', 'fps', 'quality']) if (instruction[key] !== undefined) bad(key, 'has no meaning for a .wav result; leave it out');

  // the files
  const ffmpeg = await aboutFfmpeg();
  const files = new Map(), early = [];
  const look = async (file, where) => {
    if (!file) return null;
    if (!files.has(file)) {
      try {
        const facts = await probe(file);
        const { problems } = describe(facts, ffmpeg);
        let undecodable = problems.length ? null : await decodes(facts);
        if (!problems.length && !undecodable) {
          const end = await contentEnd(facts);
          if (end !== null && acceptDamaged) early.push(path.basename(file) + ' is incomplete: what is in it ends at about ' + lengthText(end) + ' of ' + lengthText(facts.length) + '.');
          else if (end !== null) undecodable = cutOff(facts, end);
        }
        files.set(file, { facts, problem: problems[0] ?? undecodable });
      } catch (error) {
        if (!(error instanceof Fail) || error.code === 'stopped' || error.code === 'no_ffmpeg') throw error;
        files.set(file, { facts: null, problem: error.message, whole: true });
      }
    }
    const known = files.get(file);
    if (known.problem && !known.reported) { known.reported = true; bad(where, known.whole ? known.problem : path.basename(file) + ' cannot be used: ' + known.problem); }
    return known.problem ? null : known.facts;
  };
  for (const piece of pieces) piece.facts = await look(piece.file, 'pieces[' + piece.index + '].file');
  if (sound) {
    sound.facts = await look(sound.file, 'sound.file');
    if (sound.facts) {
      if (!sound.facts.sound.length) bad('sound.file', path.basename(sound.file) + ' has no sound in it');
      else if (sound.track > sound.facts.sound.length) bad('sound.track', 'is ' + sound.track + ', and ' + path.basename(sound.file) + ' has ' + plural(sound.facts.sound.length, 'sound track'));
    }
  }

  // each piece against its file
  const warnings = [...early];
  for (const piece of pieces) {
    const facts = piece.facts, where = 'pieces[' + piece.index + '].';
    if (!facts || !piece.start || !piece.end) continue;
    const name = path.basename(piece.file);
    if (kind === 'mp4' && !facts.video) { bad(where + 'file', name + ' has no picture, and the result is a video'); continue; }
    for (const key of ['start', 'end']) {
      if (piece[key].frames) {
        const counted = framesToSeconds(piece[key], facts);
        if (counted.error) { bad(where + key, counted.error); piece[key] = null; } else piece[key] = counted;
      }
    }
    if (!piece.start || !piece.end) continue;
    let start = piece.start.seconds, end = piece.end.seconds;
    const video = kind === 'mp4' ? facts.video : null;
    const frame = video?.rate ? video.rate.den / video.rate.num : 0;
    // On a file with a constant frame rate a piece begins and ends on a frame of that file.
    if (video?.constant) {
      const snap = time => time <= video.first ? time : video.first + Math.floor((time - video.first) / frame + 0.5 + 1e-6) * frame;
      start = snap(start); end = snap(end);
    }
    const slack = Math.max(0.05, frame);
    if (end > facts.length + slack) { bad(where + 'end', 'is ' + round6(piece.end.seconds) + ' s, and ' + name + ' is only ' + facts.length + ' s long'); continue; }
    end = Math.min(end, facts.length);
    if (!(end > start) && piece.end.seconds > piece.start.seconds) {
      bad(where + 'end', 'is less than one frame after start: ' + name + ' has a frame every ' + Math.round(frame * 1000) + ' ms, and from ' + round6(piece.start.seconds) + ' s to ' + round6(piece.end.seconds) +
        ' s there is none. Give the piece at least one frame'); continue;
    }
    if (!(end > start)) { bad(where + 'end', 'must be later than start (' + round6(piece.start.seconds) + ' s)'); continue; }
    if (end - start < (kind === 'mp4' ? 0 : 0.01)) { bad(where + 'end', 'leaves a piece shorter than a hundredth of a second'); continue; }
    piece.from = start; piece.to = end;

    // where the sound of this piece comes from
    const external = sound?.facts && sound.offsets.has(piece.file);
    if (piece.silent) piece.audio = null;
    else if (external) {
      if (piece.trackChosen) bad(where + 'track', 'cannot be given: the sound of ' + name + ' comes from ' + path.basename(sound.file) + ' (sound.offsets); use sound.track');
      const offset = sound.offsets.get(piece.file);
      piece.audio = { facts: sound.facts, track: sound.facts.sound[sound.track - 1], from: start + offset, external: true };
      if (piece.audio.track) {
        const missing = Math.max(0, -(start + offset)) + Math.max(0, end + offset - sound.facts.length);
        if (missing >= end - start) bad(where + 'start', 'with the offset ' + offset + ' this piece lies outside ' + path.basename(sound.file) + ' (' + sound.facts.length + ' s long): check the sign of the offset');
        else if (missing > 0.02) warnings.push('Piece ' + piece.number + ': ' + round6(missing) + ' s of it lie outside ' + path.basename(sound.file) + ' and are silent.');
      }
    } else if (!facts.sound.length) {
      if (piece.trackChosen) bad(where + 'track', 'is given, and ' + name + ' has no sound');
      piece.audio = null;
      if (kind === 'wav') bad(where + 'file', name + ' has no sound, and the result is a sound file; write "silent": true if a silence of this length is meant');
    } else if (piece.track > facts.sound.length) bad(where + 'track', 'is ' + piece.track + ', and ' + name + ' has ' + plural(facts.sound.length, 'sound track'));
    else {
      piece.audio = { facts, track: facts.sound[piece.track - 1], from: start, external: false };
      const track = piece.audio.track;
      if (track.end_known && end - track.end > 0.1) warnings.push('Piece ' + piece.number + ': the sound of ' + name + ' ends at ' + lengthText(track.end) + ', so the last ' + lengthText(end - track.end) + ' of this piece are silent.');
      if (sound?.facts && kind === 'mp4') warnings.push('Piece ' + piece.number + ' keeps its own sound: ' + name + ' has no offset in sound.offsets.');
    }
  }
  finish();

  // the result's frame rate and size, when the instruction leaves them out
  const made = { kind, file: output, fade, quality, warnings, pieces, decided: [], acceptDamaged, sources: [...files.values()].map(known => known.facts).filter(Boolean) };
  if (kind === 'mp4') {
    const first = pieces[0].facts.video;
    if (!rate) {
      if (first.constant) {
        rate = first.rate;
        if (rate.num / rate.den > 60) { rate = nearestStandard(rate.num / rate.den / 2, 0.01) ?? { num: 30, den: 1 }; made.decided.push('frame rate ' + rateText(rate) + ': half of the first piece\'s, which is above 60'); }
        else made.decided.push('frame rate ' + rateText(rate) + ', as in the first piece');
      } else {
        rate = nearestStandard(first.average_rate || 30);
        made.decided.push('frame rate ' + rateText(rate) + ': the usual rate nearest to the first piece, whose own rate varies');
      }
    }
    if (!size) {
      let { width, height } = first;
      const shrink = Math.min(1, 4096 / width, 4096 / height, Math.sqrt(4096 * 2304 / (width * height)));
      width = Math.max(64, Math.round(width * shrink / 2) * 2); height = Math.max(64, Math.round(height * shrink / 2) * 2);
      size = { width, height };
      made.decided.push('size ' + width + 'x' + height + ', as the first piece is shown');
    }
    made.rate = rate; made.size = size;
    made.sound_rate = SOUND_RATE; made.channels = 2; made.bits = 24;
    // Every piece is a whole number of frames; the sound of a piece is cut to the same length, to the sample.
    let frames = 0;
    for (const piece of pieces) {
      // half a frame counts as a frame (15.5 becomes 16), also when the arithmetic lands a hair below the half
      piece.frames = Math.max(1, Math.floor((piece.to - piece.from) * rate.num / rate.den + 0.5 + 1e-6));
      piece.first_frame = frames;
      const before = Math.round(frames * rate.den * SOUND_RATE / rate.num);
      frames += piece.frames;
      piece.samples = Math.round(frames * rate.den * SOUND_RATE / rate.num) - before;
      piece.length = piece.frames * rate.den / rate.num;
      const video = piece.facts.video;
      if (video.width * size.height !== video.height * size.width && !made.bars) {
        made.bars = true;
        made.decided.push('pieces of another shape are fitted inside ' + size.width + 'x' + size.height + ' with black bars, never stretched or cropped');
      }
      if (video.hdr && !made.hdr) { made.hdr = true; made.decided.push('HDR pieces are brought down to ordinary SDR video (BT.709, 8-bit)'); }
    }
    made.frames = frames;
    made.length = frames * rate.den / rate.num;
    made.samples = Math.round(frames * rate.den * SOUND_RATE / rate.num);
  } else {
    const tracks = pieces.filter(piece => piece.audio).map(piece => piece.audio.track);
    const rates = new Set(tracks.map(track => track.rate));
    made.sound_rate = rates.size === 1 && [...rates][0] >= 8000 && [...rates][0] <= 192000 ? [...rates][0] : SOUND_RATE;
    made.channels = tracks.length && tracks.every(track => track.channels === 1) ? 1 : 2;
    made.bits = tracks.length && tracks.every(track => track.bits !== null && track.bits <= 16) ? 16 : 24;
    if (rates.size > 1) made.decided.push('sound at 48000 Hz, because the pieces differ');
    let position = 0, samples = 0;
    for (const piece of pieces) {
      const before = Math.round(position * made.sound_rate);
      position += piece.to - piece.from;
      piece.samples = Math.max(1, Math.round(position * made.sound_rate) - before);
      piece.length = piece.samples / made.sound_rate;
      samples += piece.samples;
    }
    made.samples = samples;
    made.length = samples / made.sound_rate;
  }
  for (const piece of pieces) piece.fade = Math.min(Math.round(fade * made.sound_rate), Math.floor(piece.samples / 2));

  // the result must not be one of the recordings
  const used = new Set([...pieces.map(piece => piece.file), ...(sound?.file ? [sound.file] : [])]);
  for (const file of used) if (await sameFile(file, output)) throw new Fail('output_is_source', 'The result would be written over the recording ' + output + '. Give the result another name: recordings are never changed.', { file: output });
  return made;
}

function invalidSentence(errors) {
  const first = errors[0];
  const where = first.where ? first.where + ' ' : '';
  return 'The instruction has ' + (errors.length === 1 ? 'a mistake' : errors.length + ' mistakes') + ': ' + where + first.message.replace(/\.+$/, '') +
    (errors.length > 1 ? ' (and ' + (errors.length - 1) + ' more, see errors)' : '') + '. Nothing was made.';
}

async function sameFile(a, b) {
  if (path.resolve(a) === path.resolve(b)) return true;
  if (windows && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()) return true;
  try {
    const [x, y] = await Promise.all([stat(a, { bigint: true }), stat(b, { bigint: true })]);
    return x.ino !== 0n && x.ino === y.ino && x.dev === y.dev;
  } catch { return false; }
}

// ---- the work folder

const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };

// Everything is made in a folder with a temporary name next to where the
// result will be, and only the checked result is moved out of it.
const workFolders = new Guarded();
const PREFIX = '.laicut-media-';

const OURS = 'laicut media.mjs work folder';
const madeFolders = [];

async function workFolder(target, also = []) {
  const parent = path.dirname(target);
  try {
    const first = await makeFolders(parent);
    if (first) madeFolders.push({ first, last: parent });
  } catch (error) { throw new Fail('no_permission', 'The folder ' + parent + ' for the result cannot be made: ' + reason(error) + '. Choose another place for the result.'); }
  await sweep(parent);
  startGuard();
  const token = randomBytes(4).toString('hex');
  const folder = path.join(parent, PREFIX + process.pid + '-' + token + '.tmp');
  try {
    await mkdir(folder);
    workFolders.add(folder);
    await markFolder(folder, token, also);
  } catch (error) {
    if (error.code === 'ENOSPC') throw new Fail('disk_full', 'The disk is full: there is no room in ' + parent + '.');
    throw new Fail('no_permission', 'I cannot write into ' + parent + ': ' + reason(error) + '. Choose another folder for the result.');
  }
  return folder;
}
const markFolder = (folder, token, also = []) => writeFile(path.join(folder, 'owner.json'),
  JSON.stringify({ made_by: OURS, pid: process.pid, token, host: os.hostname(), started: new Date().toISOString(), also }));

function discardSync(folder) {
  try { rmSync(folder, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }); } catch { /* swept by the next run */ }
  workFolders.delete(folder);
}

// Folders that were made only to hold the result are taken away again when there is no result.
function discardMadeFolders() {
  for (const { first, last } of madeFolders.splice(0)) {
    for (let folder = last; folder.length >= first.length && folder.startsWith(first); folder = path.dirname(folder)) {
      try { rmdirSync(folder); } catch { /* not empty, or not there */ }
      try { readdirSync(folder); break; } catch { /* gone; its parent is next */ }
      if (folder === first) break;
    }
  }
}

// A run that was killed outright cannot clean up. The next run in the same folder does it. Only a folder that this
// program made is touched (its name, its mark and the mark's process number agree, and that process is gone),
// and only the files this program makes are removed from it: anything else in it stays, and so does the folder.
const WORK_FILES = /^(owner\.json|piece-\d+\.(mp4|pcm)|result\.[a-z0-9]+|trial-[a-z0-9]+\.mp4|tmp-\d+-[0-9a-f]+\.[a-z0-9]+|picture\.ffconcat)$/;
async function sweep(parent, depth = 0) {
  let names;
  try { names = await readdir(parent); } catch { return; }
  for (const name of names) {
    const match = /^\.laicut-media-(\d+)-([0-9a-f]{8})\.tmp$/.exec(name);
    if (!match) continue;
    const folder = path.join(parent, name);
    try {
      if (!(await stat(folder)).isDirectory()) continue;
      const owner = JSON.parse(await readFile(path.join(folder, 'owner.json'), 'utf8'));
      if (owner.made_by !== OURS || owner.host !== os.hostname() || owner.pid !== Number(match[1]) || owner.token !== match[2]) continue;
      if (alive(owner.pid)) continue;
      for (const inside of await readdir(folder)) {
        if (inside !== 'owner.json' && WORK_FILES.test(inside)) await rm(path.join(folder, inside), { force: true });
      }
      if ((await readdir(folder)).every(inside => inside === 'owner.json')) {
        // what the same run kept elsewhere (--temp)
        if (depth === 0) for (const other of Array.isArray(owner.also) ? owner.also : []) if (typeof other === 'string' && path.isAbsolute(other)) await sweep(path.dirname(other), 1);
        await rm(path.join(folder, 'owner.json'), { force: true });
        await rmdir(folder).catch(() => { /* something in it is not mine */ });
      }
    } catch { /* not ours to judge */ }
  }
}

async function freeSpace(folder, needed, what, shown = folder) {
  let room;
  try { room = await statfs(folder); } catch { return; }
  const free = Number(room.bavail) * Number(room.bsize);
  if (!(Number(room.blocks) > 0) || !Number.isFinite(free)) return; // a network folder that does not tell
  if (free < needed) {
    throw new Fail('disk_full', 'There is not enough room on the disk for ' + what + ': about ' + sizeText(needed) + ' are needed in ' + shown +
      ' and ' + sizeText(free) + ' are free. Free some space or choose another folder.', { needed_bytes: Math.round(needed), free_bytes: free });
  }
}

// Move the checked result into place. Without --overwrite an existing file is never replaced,
// not even one that appeared while the work was running.
async function moveIntoPlace(from, to, overwrite) {
  if (!overwrite) {
    try { await link(from, to); await unlink(from); return; }
    catch (error) {
      if (error.code === 'EEXIST') throw existsFail(to);
      // This disk has no links (exFAT, some network folders): look, then move.
      if (existsSync(to)) throw existsFail(to);
    }
  }
  for (let attempt = 0; ; attempt++) {
    try { await rename(from, to); return; }
    catch (error) {
      if (windows && ['EPERM', 'EACCES', 'EBUSY'].includes(error.code) && attempt < 6) { await new Promise(done => setTimeout(done, 80 * 2 ** attempt)); continue; }
      if (['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw new Fail('no_permission', 'The result is ready, but ' + to + ' could not be replaced: it is open in another program or protected. Close it and run this again.');
      throw new Fail('no_permission', 'The result could not be moved to ' + to + ': ' + reason(error) + '.');
    }
  }
}

const existsFail = file => new Fail('output_exists', 'There already is a file ' + file + '. I did not replace it. Choose another name, or run this again with --overwrite.', { file });

async function refuseExisting(file, overwrite) {
  let info = null;
  try { info = await stat(file); } catch { return; }
  if (info.isDirectory()) throw new Fail('output_is_folder', file + ' is a folder. Give the result a file name.');
  if (!overwrite) throw existsFail(file);
}

// ---- pieces kept between runs
//
// An editor changes one piece of forty and wants the video at once. So the
// encoded pieces of a video are kept in a private folder of the user and used
// again when everything that shaped them is the same. Nothing is kept beside
// the recordings.

const KEEP_BYTES = 10e9, KEEP_DAYS = 14;
const keepFolder = () => process.env.LAICUT_MEDIA_CACHE || path.join(os.homedir(), '.laicut', 'cache', 'media');
const keepLimit = () => { const gb = Number(process.env.LAICUT_MEDIA_CACHE_GB); return Number.isFinite(gb) && gb >= 0 && process.env.LAICUT_MEDIA_CACHE_GB !== undefined ? gb * 1e9 : KEEP_BYTES; };
const keepDays = () => { const days = Number(process.env.LAICUT_MEDIA_CACHE_DAYS); return Number.isFinite(days) && days >= 0 && process.env.LAICUT_MEDIA_CACHE_DAYS !== undefined ? days : KEEP_DAYS; };
const temporaryFiles = new Guarded();
function discardTemporaryFiles() {
  for (const file of temporaryFiles) { try { rmSync(file, { force: true, maxRetries: 4, retryDelay: 100 }); } catch { /* swept by the next run */ } }
  temporaryFiles.clear();
}

async function wholeHash(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file, { highWaterMark: 1 << 20 })) hash.update(chunk);
  return hash.digest('hex');
}

// What a recording is, without reading all of it: its size, its time of change, and three megabytes
// of its content (start, middle, end), so that another file of the same size and time is noticed.
const identities = new Map();
async function identity(facts) {
  if (identities.has(facts.file)) return identities.get(facts.file);
  const handle = await open(facts.file, 'r');
  try {
    const info = await handle.stat();
    const hash = createHash('sha256'), block = Buffer.alloc(1 << 20);
    const places = [...new Set([0, Math.max(0, Math.floor(info.size / 2) - (1 << 19)), Math.max(0, info.size - (1 << 20))])];
    for (const place of places) { const { bytesRead } = await handle.read(block, 0, block.length, place); hash.update(block.subarray(0, bytesRead)); }
    const found = { bytes: info.size, changed: info.mtimeMs, content: hash.digest('hex') };
    identities.set(facts.file, found);
    return found;
  } finally { await handle.close(); }
}

const keyOf = shaped => createHash('sha256').update(JSON.stringify(shaped)).digest('hex').slice(0, 40);

/** Open the folder of kept pieces for this run. Null when it cannot be used; then nothing is kept. */
async function openKeep() {
  const folder = keepFolder();
  try {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    if (!windows) await chmod(folder, 0o700);
    const mark = path.join(folder, 'run-' + process.pid + '-' + randomBytes(4).toString('hex') + '.json');
    temporaryFiles.add(mark);
    await writeFile(mark, JSON.stringify({ pid: process.pid, started: Date.now() }), { mode: 0o600 });
    return { folder, mark, used: new Set(), reused: { picture: 0, sound: 0 }, made: { picture: 0, sound: 0 } };
  } catch { return null; }
}

// A kept piece is used only when it is whole: its size and its SHA-256 are those written down when it was made.
async function takeKept(keep, name, must = {}) {
  const data = path.join(keep.folder, name), note = data + '.json';
  try {
    const written = JSON.parse(await readFile(note, 'utf8'));
    const info = await stat(data);
    if (written.key !== name) throw new Error('another piece');
    for (const [key, value] of Object.entries(must)) if (written[key] !== value) throw new Error('not what it should be');
    if (info.size !== written.bytes || await wholeHash(data) !== written.sha256) throw new Error('damaged');
    const now = new Date();
    await utimes(note, now, now); // "last used"
    keep.used.add(name);
    return true;
  } catch (error) {
    if (error.code !== 'ENOENT') { await rm(data, { force: true }).catch(() => {}); await rm(note, { force: true }).catch(() => {}); }
    return false;
  }
}

async function putKept(keep, temporary, name, about) {
  const data = path.join(keep.folder, name), note = data + '.json';
  const written = { ...about, key: name, bytes: (await stat(temporary)).size, sha256: await wholeHash(temporary), made: new Date().toISOString(), by: 'media.mjs ' + VERSION };
  await rm(note, { force: true });
  await rename(temporary, data);
  temporaryFiles.delete(temporary);
  const draft = path.join(keep.folder, 'tmp-' + process.pid + '-' + randomBytes(5).toString('hex') + '.note');
  await writeFile(draft, JSON.stringify(written), { mode: 0o600 });
  await rename(draft, note);
  keep.used.add(name);
}

async function dropKept(keep, names) {
  for (const name of names) { await rm(path.join(keep.folder, name), { force: true }).catch(() => {}); await rm(path.join(keep.folder, name + '.json'), { force: true }).catch(() => {}); }
}

/**
 * Look at the folder of kept pieces and tidy it: what a dead run left, pieces not used for KEEP_DAYS,
 * and the least recently used ones beyond the size limit. The limit shrinks when the disk is nearly
 * full. Pieces that a run in progress may be using are never removed. Returns what is there afterwards.
 */
async function tidyKeep({ folder = keepFolder(), need = 0, everything = false, own = null } = {}) {
  let names;
  try { names = await readdir(folder); } catch { return { folder, pieces: 0, bytes: 0, removed: 0, in_use: 0 }; }
  const now = Date.now();
  let oldestRun = Infinity, otherRuns = 0;
  for (const name of names) {
    const match = /^(tmp|run)-(\d+)-/.exec(name);
    if (!match) continue;
    const file = path.join(folder, name);
    if (!alive(Number(match[2]))) { await rm(file, { force: true }).catch(() => {}); continue; }
    if (match[1] === 'run') {
      try { oldestRun = Math.min(oldestRun, JSON.parse(await readFile(file, 'utf8')).started); } catch { oldestRun = Math.min(oldestRun, now - 86400e3); }
      if (file !== own) otherRuns += 1;
    }
  }
  const entries = [];
  const present = new Set(names);
  for (const name of names) {
    if (/^(tmp|run)-/.test(name)) continue;
    const file = path.join(folder, name);
    try {
      const info = await stat(file);
      if (name.endsWith('.json')) { if (!present.has(name.slice(0, -5)) && now - info.mtimeMs > 3600e3) await rm(file, { force: true }); continue; }
      if (!/\.(mp4|pcm)$/.test(name)) continue;
      if (!present.has(name + '.json')) { if (now - info.mtimeMs > 3600e3) await rm(file, { force: true }); continue; }
      entries.push({ name, bytes: info.size, used: (await stat(file + '.json')).mtimeMs });
    } catch { /* it went away meanwhile */ }
  }
  let total = entries.reduce((sum, entry) => sum + entry.bytes, 0), allowed = keepLimit();
  try {
    const room = await statfs(folder), free = Number(room.bavail) * Number(room.bsize), size = Number(room.blocks) * Number(room.bsize);
    // Kept pieces never take the last room of a disk: a twentieth of it (at most 10 GB) stays free.
    if (size > 0) allowed = Math.max(0, Math.min(allowed, total + free - Math.min(10e9, size / 20) - need));
  } catch { /* a disk that does not tell */ }
  const safe = entry => entry.used >= oldestRun - 1000;
  let removed = 0, inUse = 0;
  for (const entry of entries.sort((a, b) => a.used - b.used)) {
    const old = now - entry.used > keepDays() * 86400e3;
    if (!(everything || old || total > allowed)) continue;
    if (safe(entry) && !(everything && otherRuns === 0)) { inUse += 1; continue; }
    await dropKept({ folder }, [entry.name]);
    entry.gone = true; total -= entry.bytes; removed += 1;
  }
  const left = entries.filter(entry => !entry.gone);
  return { folder, pieces: left.length, bytes: total, removed, in_use: inUse, limit_bytes: keepLimit(), limit_now_bytes: Math.round(allowed), days: keepDays(),
    oldest_used: left.length ? new Date(Math.min(...left.map(entry => entry.used))).toISOString() : null, runs_in_progress: otherRuns };
}

async function commandCache(words) {
  if (words.length > 1 || (words.length === 1 && words[0] !== 'clear')) throw new Fail('usage', 'Write node media.mjs cache, or node media.mjs cache clear.');
  const clear = words[0] === 'clear';
  const state = await tidyKeep({ everything: clear });
  const what = 'Encoded pieces of your recordings are kept in ' + state.folder + ' so that a changed cut is ready quickly';
  const say = clear
    ? (state.pieces ? 'Removed ' + plural(state.removed, 'kept piece') + '; ' + state.pieces + ' are in use by a run in progress and stay until it ends.'
      : 'All kept pieces are removed (' + state.removed + '). ' + state.folder + ' holds nothing of your recordings now.')
    : what + ': ' + plural(state.pieces, 'piece') + ', ' + (state.pieces ? sizeText(state.bytes) : 'nothing') + '. A piece is removed when it was not used for ' + state.days +
      ' days or when the folder passes ' + sizeText(state.limit_bytes) + '; "node media.mjs cache clear" removes all of them now.';
  return { ok: true, command: clear ? 'cache clear' : 'cache', say, ...state };
}

// ---- encoders

function bitrate(made) {
  const factor = { small: 0.55, normal: 1, high: 1.7 }[made.quality];
  const pixels = made.size.width * made.size.height, fps = made.rate.num / made.rate.den;
  return Math.round(8e6 * (pixels / 2073600) ** 0.75 * (fps / 25) ** 0.5 * factor / 1000) * 1000;
}

const ENCODERS = {
  x264: { codec: 'libx264', name: 'libx264 (software)', hardware: false },
  videotoolbox: { codec: 'h264_videotoolbox', name: 'VideoToolbox (the Mac\'s own encoder)', hardware: true },
  nvenc: { codec: 'h264_nvenc', name: 'NVENC (the NVIDIA card\'s encoder)', hardware: true },
  qsv: { codec: 'h264_qsv', name: 'Quick Sync (the Intel processor\'s encoder)', hardware: true },
  amf: { codec: 'h264_amf', name: 'AMF (the AMD card\'s encoder)', hardware: true },
};

function encoderOptions(key, made) {
  const gop = String(Math.max(1, Math.round(2 * made.rate.num / made.rate.den)));
  const b = bitrate(made), rateControl = ['-b:v', String(b), '-maxrate', String(b * 2), '-bufsize', String(b * 2)];
  const colour = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv'];
  const common = ['-profile:v', 'high', '-g', gop, ...colour, '-fps_mode', 'passthrough',
    '-video_track_timescale', String(timescale(made.rate)), '-map_metadata', '-1', '-map_chapters', '-1'];
  switch (key) {
    case 'x264': return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', { small: '25', normal: '20', high: '17' }[made.quality], '-pix_fmt', 'yuv420p', ...common];
    case 'videotoolbox': return ['-c:v', 'h264_videotoolbox', '-allow_sw', '0', '-realtime', '0', ...rateControl, '-bf', '0', '-pix_fmt', 'yuv420p', ...common];
    case 'nvenc': return ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', ...rateControl, '-bf', '0', '-pix_fmt', 'yuv420p', ...common];
    case 'qsv': return ['-c:v', 'h264_qsv', '-preset', 'medium', ...rateControl, '-bf', '0', '-pix_fmt', 'nv12', ...common];
    case 'amf': return ['-c:v', 'h264_amf', '-quality', 'balanced', '-rc', 'vbr_peak', ...rateControl, '-bf', '0', '-pix_fmt', 'nv12', ...common];
    default: throw new Error('unknown encoder');
  }
}

const timescale = rate => rate.den === 1 ? rate.num * 1000 : rate.num;

// The computer's own encoder is used only after it has encoded one second at
// the size and rate of the result and that second came out whole.
async function chooseEncoder(made, folder, wanted) {
  const ffmpeg = await aboutFfmpeg();
  const order = wanted && wanted !== 'auto' ? [wanted]
    : process.platform === 'darwin' ? ['videotoolbox'] : ['nvenc', 'qsv', 'amf'];
  const tried = [];
  for (const key of order) {
    if (key === 'x264') break;
    if (!ffmpeg.encoders.includes(ENCODERS[key].codec)) { tried.push({ encoder: key, result: 'not in this FFmpeg' }); continue; }
    const trial = path.join(folder, 'trial-' + key + '.mp4');
    const frames = Math.round(made.rate.num / made.rate.den);
    const went = await run('ffmpeg', ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i',
      'testsrc2=size=' + made.size.width + 'x' + made.size.height + ':rate=' + made.rate.num + '/' + made.rate.den,
      '-frames:v', String(frames), '-vf', 'format=yuv420p', ...encoderOptions(key, made), '-f', 'mp4', trial]);
    let fine = went.code === 0;
    if (fine) fine = (await countPackets(trial)).count === frames;
    await rm(trial, { force: true });
    tried.push({ encoder: key, result: fine ? 'works' : 'failed its one-second trial' });
    if (fine) return { key, tried };
  }
  if (wanted && !['auto', 'x264'].includes(wanted)) {
    throw new Fail('encoder_unavailable', 'The encoder ' + wanted + ' does not work on this computer (' + tried[0].result + '). Run this again without --encoder.', { tried });
  }
  if (!ffmpeg.encoders.includes('libx264')) throw new Fail('no_encoder', 'This FFmpeg has no H.264 encoder that works on this computer.', { tried });
  return { key: 'x264', tried };
}

async function countPackets(file, stream = 'v:0') {
  const read = await run('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file', '-select_streams', stream, '-show_entries', 'packet=pts_time',
    '-of', 'csv=p=0', file]);
  const times = read.stdout.split(/\r?\n/).filter(line => /^-?\d/.test(line)).map(line => Number(line.split(',')[0]));
  return { ok: read.code === 0, count: times.length, times };
}

// ---- one piece

// Where FFmpeg starts reading for a piece. It jumps to a little before the
// piece when the file lets it land there, and reads from the beginning when not.
async function seekFor(facts, streamIndex, from, isVideo) {
  if (from <= SEEK_LEAD + 0.001) return { seek: null, lead: from };
  const seek = Math.floor((from - SEEK_LEAD) * 1000) / 1000;
  const landing = async index => {
    const landed = await run('ffprobe', ['-v', 'error', ...inputOptions(facts), '-select_streams', String(index),
      '-read_intervals', secondsText(facts.zero + seek) + '%+#1', '-show_entries', 'packet=pts_time,flags', '-of', 'csv=p=0', facts.file]);
    const [time, flags] = (landed.stdout.split(/\r?\n/).find(line => /^-?\d/.test(line)) ?? '').split(',');
    return { ok: landed.code === 0 && Number.isFinite(Number(time)) && time !== undefined, at: Number(time) - facts.zero, key: /K/.test(flags ?? '') };
  };
  const own = await landing(streamIndex);
  let fine = own.ok && own.at <= from - (isVideo ? 0 : 0.03) && (!isVideo || own.key);
  let earliest = own.at;
  if (fine && !isVideo && facts.video) {
    // In a file with picture FFmpeg jumps by the picture: it lands on the key frame before, which can be many seconds earlier,
    // and reads the sound from there. The reading must last from there to the end of the piece.
    const picture = await landing(facts.video.index);
    if (picture.ok) earliest = Math.min(earliest, picture.at); else fine = false;
  }
  return fine ? { seek, lead: from - seek, reach: Math.max(SEEK_LEAD, from - earliest) } : { seek: null, lead: from, slow: true };
}

// The filters that bring the picture of one piece to the result's frame rate, size and colour.
function pictureChain(piece, made, lead, ffmpeg, strict = true) {
  const video = piece.facts.video, { width, height } = made.size;
  const out = made.rate.den / made.rate.num, own = video.rate ? video.rate.den / video.rate.num : (video.average_rate ? 1 / video.average_rate : out);
  // A frame of the result shows the frame of the recording that is on screen at that moment: the last one that starts at or before it.
  // (A recording may write its times a little off, a millisecond in Matroska; that much is forgiven.)
  const forgiven = Math.min(0.002, own / 4, out / 4);
  // (Times are counted in millionths of a second here: some files count in whole frames, and a shift smaller than a frame would be lost.)
  const chain = ['settb=AVTB', 'setpts=PTS-(' + secondsText(lead + forgiven) + ')/TB'];
  if (video.interlaced && ffmpeg.deinterlace) chain.push('bwdif=mode=send_frame:parity=auto:deint=all');
  chain.push('fps=' + made.rate.num + '/' + made.rate.den + ':start_time=0:round=up');
  // fit inside the result, keep the shape
  const scale = Math.min(width / video.width, height / video.height);
  let w = Math.min(width, Math.max(2, Math.round(video.width * scale / 2) * 2)), h = Math.min(height, Math.max(2, Math.round(video.height * scale / 2) * 2));
  if (Math.abs(w - width) <= 2) w = width;
  if (Math.abs(h - height) <= 2) h = height;
  if (video.hdr) {
    chain.push('zscale=w=' + w + ':h=' + h + ':t=linear:npl=100', 'format=gbrpf32le', 'zscale=p=bt709',
      'tonemap=tonemap=hable:desat=0', 'zscale=t=bt709:m=bt709:r=tv', 'format=yuv420p');
  } else {
    const hd = video.height >= 720 || video.width >= 1280;
    const matrix = video.matrix === 'bt709' ? 'bt709' : ['smpte170m', 'bt470bg'].includes(video.matrix) ? 'bt601'
      : video.matrix === 'bt2020nc' ? 'bt2020' : video.matrix === 'smpte240m' ? 'smpte240m' : hd ? 'bt709' : 'bt601';
    const range = video.range === 'pc' ? 'pc' : video.range === 'tv' ? 'tv' : 'auto';
    chain.push('scale=' + w + ':' + h + ':flags=bicubic:in_color_matrix=' + matrix + ':out_color_matrix=bt709:in_range=' + range + ':out_range=tv', 'format=yuv420p');
  }
  chain.push('setsar=1');
  if (w !== width || h !== height) chain.push('pad=' + width + ':' + height + ':' + Math.floor((width - w) / 4) * 2 + ':' + Math.floor((height - h) / 4) * 2 + ':black');
  // The last frame is repeated only as far as the index of the recording says its picture is shorter than the piece.
  // (Where a piece reaches the end of the picture the index may be a little off: a tenth of a second is forgiven there, half a second
  // in containers that give no length for each track.)
  const known = Math.max(0, piece.from + piece.length - video.end), atEnd = piece.from + piece.length > video.end - 0.5;
  const pad = strict ? Math.ceil(known / out) + 1 + Math.ceil(own / out) + (atEnd ? Math.ceil((video.end_known ? 0.1 : 0.5) / out) : 0) : -1;
  chain.push('tpad=stop=' + pad + ':stop_mode=clone', 'trim=end_frame=' + piece.frames, 'setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv');
  return chain.join(',');
}

const soundEnd = piece => Math.min(piece.audio.track.end, piece.audio.facts.length);

// The filters that cut the sound of one piece to its exact number of samples.
function soundChain(piece, made, lead, strict = true) {
  const layout = made.channels === 1 ? 'mono' : 'stereo';
  const chain = ['atrim=start=' + secondsText(Math.max(0, lead)), 'asetpts=PTS-(' + secondsText(lead) + ')/TB',
    'aresample=' + made.sound_rate + ':async=1:first_pts=0', ...(made.keepLayout ? [] : ['aformat=channel_layouts=' + layout]),
    // Silence is added at the end only as far as the index says the sound is shorter than the piece.
    strict ? 'apad=pad_len=' + Math.ceil((Math.max(0, piece.audio.from + piece.length - soundEnd(piece)) +
      (piece.audio.from + piece.length > soundEnd(piece) - 0.5 ? (piece.audio.track.end_known ? 0.1 : 0.5) : 0.03)) * made.sound_rate) : 'apad=whole_len=' + piece.samples,
    'atrim=end_sample=' + piece.samples];
  if (piece.fade > 0) chain.push('afade=t=in:ss=0:ns=' + piece.fade, 'afade=t=out:ss=' + (piece.samples - piece.fade) + ':ns=' + piece.fade);
  return chain.join(',');
}

const rawCodec = made => made.bits === 16 ? ['pcm_s16le', 's16le', 2] : ['pcm_s24le', 's24le', 3];

const PROOF = { width: 32, height: 18, most: 14 };
const proofFrames = piece => [...new Set([0, Math.floor(piece.frames / 2), piece.frames - 1])];
const SOURCE_FAULT = /Invalid data found|corrupt (input packet|decoded frame)|Error (retrieving a packet|during demuxing|processing packet in decoder|submitting (a )?packet to decoder|while decoding|splitting the input)|Decoder thread returned error|partial file|error while decoding|Decoding error/i;

/**
 * Make what is still missing of one piece: its picture file, its sound file, or both.
 * `store` is where pieces live: the folder of kept pieces, or the work folder.
 * A recording that cannot be read cleanly where the piece lies stops the work; with --accept-damaged the
 * piece is made all the same, a warning names the place, and the piece is never kept for later runs.
 */
async function makePiece(piece, made, store, encoder, ffmpeg, onFrames) {
  try { await makePieceOnce(piece, made, store, encoder, ffmpeg, onFrames, true); }
  catch (error) {
    if (!(error instanceof Fail) || error.code !== 'source_damaged' || !made.acceptDamaged) throw error;
    made.warnings.push(error.extra.warning);
    piece.damaged = error.extra.warning;
    progress('piece ' + piece.number + ': ' + error.extra.warning);
    await makePieceOnce(piece, made, store, encoder, ffmpeg, onFrames, false);
  }
}

async function makePieceOnce(piece, made, store, encoder, ffmpeg, onFrames, strict) {
  const [codec, format, width] = rawCodec(made);
  const wantPicture = made.kind === 'mp4' && !piece.pictureName, wantSound = !piece.soundName;
  if (!wantPicture && !wantSound) return;
  const made_ = [];
  const temporary = ending => { const file = path.join(store.folder, 'tmp-' + process.pid + '-' + randomBytes(5).toString('hex') + '.' + ending); temporaryFiles.add(file); made_.push(file); return file; };
  const forget = async file => { await rm(file, { force: true }).catch(() => {}); temporaryFiles.delete(file); };
  const pictureFile = wantPicture ? temporary('mp4') : null, soundFile = wantSound ? temporary('pcm') : null, proofFile = wantPicture ? temporary('raw') : null;
  const name = path.basename(piece.file);
  const damaged = (file, at, why) => {
    const where = 'the recording ' + path.basename(file) + ' ' + why;
    return new Fail('source_damaged', 'Piece ' + piece.number + ': ' + where + '. Nothing was made. Copy the recording again or choose other times; ' +
      'with --accept-damaged the result is made all the same, with ' + (made.kind === 'wav' ? '' : 'a frozen picture or ') + 'silence where the recording cannot be read.',
    { file, piece: piece.number, at_s: Math.round(at * 10) / 10, warning: 'Piece ' + piece.number + ': ' + where + (made.kind === 'wav' ? '; from there the sound may be silent or broken.' : '; from there the picture may stand still or be broken and the sound silent.') });
  };
  const sources = [...new Set([piece.facts, piece.audio?.facts].filter(Boolean))];
  try {
    for (const facts of sources) await assertUnchanged(facts);
    const args = ['-hide_banner', '-v', 'error', '-nostdin', '-nostats', '-progress', 'pipe:1'];
    if (strict) args.push('-xerror');
    const graph = [], outputs = [];
    let inputs = 0;
    const addInput = (facts, where) => {
      if (where.seek !== null) args.push('-ss', secondsText(where.seek), '-noaccurate_seek');
      // Reading stops soon after the piece. FFmpeg counts this from where it landed, which is a key frame before the piece.
      args.push('-t', secondsText((where.reach ?? where.lead) + piece.length + 2), ...inputOptions(facts), '-i', facts.file);
      return inputs++;
    };
    piece.slow = false;
    let soundDone = !wantSound, soundFrom = null;
    if (wantPicture) {
      const video = piece.facts.video;
      const where = await seekFor(piece.facts, video.index, piece.from, true);
      if (where.slow) piece.slow = true;
      const input = addInput(piece.facts, where);
      const frames = proofFrames(piece);
      graph.push('[' + input + ':' + video.index + ']' + pictureChain(piece, made, where.lead, ffmpeg, strict) + ',split[v][look]',
        "[look]select='" + frames.map(n => 'eq(n\\,' + n + ')').join('+') + "',scale=" + PROOF.width + ':' + PROOF.height + ':flags=area,format=rgb24[proof]');
      outputs.push(['-map', '[v]', ...encoderOptions(encoder, made), '-f', 'mp4', pictureFile],
        ['-map', '[proof]', '-fps_mode', 'passthrough', '-c:v', 'rawvideo', '-f', 'rawvideo', proofFile]);
      if (wantSound && piece.audio && !piece.audio.external) {
        // The sound of the same file comes through the same reading.
        graph.push('[' + input + ':' + piece.audio.track.index + ']' + soundChain(piece, made, where.lead, strict) + '[a]');
        soundDone = true; soundFrom = piece.facts;
      }
    }
    if (!soundDone && piece.audio) {
      const from = piece.audio.from;
      const where = from > 0 ? await seekFor(piece.audio.facts, piece.audio.track.index, from, false) : { seek: null, lead: from };
      if (where.slow) piece.slow = true;
      const input = addInput(piece.audio.facts, where);
      graph.push('[' + input + ':' + piece.audio.track.index + ']' + soundChain(piece, made, where.lead, strict) + '[a]');
      soundDone = true; soundFrom = piece.audio.facts;
    }
    if (!soundDone) {
      // Silence needs no FFmpeg.
      const handle = await open(soundFile, 'wx'), zeros = Buffer.alloc(1 << 20);
      try { for (let left = piece.samples * made.channels * width; left > 0; left -= zeros.length) await handle.write(zeros, 0, Math.min(left, zeros.length)); }
      finally { await handle.close(); }
    } else if (wantSound) outputs.push(['-map', '[a]', '-c:a', codec, '-f', format, soundFile]);

    if (graph.length) {
      args.push('-filter_complex', graph.join(';'));
      for (const output of outputs) args.push(...output);
      let reached = 0;
      const went = await run('ffmpeg', args, { onLine: line => {
        const frame = /^frame=\s*(\d+)/.exec(line);
        if (frame && wantPicture) onFrames(Number(frame[1]));
        const time = /^out_time_us=(\d+)/.exec(line);
        if (time) { reached = Math.max(reached, Number(time[1]) / 1e6); if (made.kind === 'wav') onFrames(reached); }
      } });
      const faulty = strict && SOURCE_FAULT.test(went.stderr);
      if (went.code !== 0 || faulty) {
        const failure = went.code !== 0 ? ffmpegFailure(went.stderr, 'Piece ' + piece.number + ' (' + name + ')', store.shown ?? store.folder) : null;
        if (!failure || (failure.code === 'ffmpeg_failed' && faulty)) {
          const blamed = [...went.stderr.matchAll(/\[(?:in|vist|aist)#(\d+)/g)].pop();
          const second = blamed && Number(blamed[1]) === 1 && inputs === 2;
          const file = wantPicture && !second ? piece.file : piece.audio.facts.file, start = wantPicture && !second ? piece.from : piece.audio.from;
          throw damaged(file, start + reached, 'cannot be read cleanly near ' + lengthText(Math.max(0, start + reached)) + ' of it: it is damaged or incomplete there (' + lastWords(went.stderr) + ')');
        }
        throw failure;
      }
    }
    for (const facts of sources) await assertUnchanged(facts);
    // The same check for every encoder: the piece has exactly its frames and exactly its samples.
    if (wantSound) {
      const bytes = (await stat(soundFile)).size, got = bytes / made.channels / width;
      if (got < piece.samples && strict && soundFrom) {
        const at = piece.audio.from + got / made.sound_rate;
        throw damaged(soundFrom.file, at, 'has no sound after ' + lengthText(Math.max(0, at)) + ' of it, though its index promises more: it is incomplete or damaged there');
      }
      if (got !== piece.samples) {
        throw new Fail('piece_wrong', 'Piece ' + piece.number + ' came out with the wrong length of sound (' + got + ' samples instead of ' + piece.samples + ').', { hardware: false });
      }
    }
    if (wantPicture) {
      const counted = await countPackets(pictureFile);
      if (counted.ok && counted.count < piece.frames && strict) {
        const at = piece.from + counted.count * made.rate.den / made.rate.num;
        throw damaged(piece.file, at, 'has no picture after ' + lengthText(at) + ' of it, though its index promises more: it is incomplete or damaged there');
      }
      if (!counted.ok || counted.count !== piece.frames) {
        throw new Fail('piece_wrong', 'Piece ' + piece.number + ' came out with ' + counted.count + ' frames instead of ' + piece.frames + '.', { encoder_fault: true });
      }
      await provePicture(piece, made, pictureFile, proofFile);
    }
    if (proofFile) await forget(proofFile);
    const keepIt = strict && store.keep;
    const settle = async (file, key, ending, about) => {
      if (keepIt && key) { await putKept(store.keep, file, key + '.' + ending, about); return key + '.' + ending; }
      return path.basename(file); // it stays under its temporary name and goes when the run ends
    };
    if (wantPicture) { piece.pictureName = await settle(pictureFile, piece.pictureKey, 'mp4', { what: 'picture', frames: piece.frames, proved: true }); if (keepIt && piece.pictureKey) store.keep.made.picture += 1; }
    if (wantSound) { piece.soundName = await settle(soundFile, piece.soundKey, 'pcm', { what: 'sound', samples: piece.samples }); if (keepIt && piece.soundKey) store.keep.made.sound += 1; }
  } catch (error) {
    for (const file of made_) await forget(file);
    throw error;
  }
}

/**
 * Is the picture that the encoder wrote the picture it was given? A few frames of the encoded piece are read back and
 * compared, very small, with the same frames as they went into the encoder. An encoder that writes black, green or
 * another moment does not pass. This is done for every encoder, and it matters most for the computer's own.
 */
async function provePicture(piece, made, pictureFile, proofFile) {
  const frames = proofFrames(piece), size = PROOF.width * PROOF.height * 3;
  let given;
  try { given = await readFile(proofFile); } catch { given = Buffer.alloc(0); }
  const wrong = why => new Fail('piece_wrong', 'Piece ' + piece.number + ' was encoded wrongly: ' + why + '.', { encoder_fault: true });
  if (given.length !== frames.length * size) throw wrong('the frames to compare it with could not be taken');
  const args = ['-hide_banner', '-v', 'error', '-nostdin'];
  const graph = [];
  frames.forEach((n, i) => {
    if (n > 0) args.push('-ss', secondsText((n - 0.5) * made.rate.den / made.rate.num));
    args.push('-protocol_whitelist', 'file', '-i', pictureFile);
    graph.push('[' + i + ':v:0]trim=end_frame=1,setpts=' + i + '/TB[f' + i + ']');
  });
  graph.push(frames.map((n, i) => '[f' + i + ']').join('') + (frames.length > 1 ? 'concat=n=' + frames.length + ':v=1:a=0,' : '') +
    'scale=' + PROOF.width + ':' + PROOF.height + ':flags=area,format=rgb24[o]');
  let got = Buffer.alloc(0);
  const went = await run('ffmpeg', [...args, '-filter_complex', graph.join(';'), '-map', '[o]', '-fps_mode', 'passthrough', '-c:v', 'rawvideo', '-f', 'rawvideo', 'pipe:1'],
    { onData: chunk => { got = Buffer.concat([got, chunk]); } });
  if (went.code !== 0 || got.length !== given.length) throw wrong('it cannot be read back');
  let worst = 0;
  for (let f = 0; f < frames.length; f++) {
    let sum = 0;
    for (let i = f * size; i < (f + 1) * size; i++) sum += Math.abs(given[i] - got[i]);
    worst = Math.max(worst, sum / size);
    if (sum / size > PROOF.most) throw wrong('its frame ' + frames[f] + ' does not show what the recording shows there (it differs by ' + Math.round(sum / size) + ' of 255)');
  }
  piece.proof = Math.round(worst * 10) / 10;
}

// Which pieces of this plan are kept from an earlier run. A piece is the same only if everything that shaped it is the same.
async function findKept(made, keep, encoder, ffmpeg, label, take = true) {
  const [codec] = rawCodec(made);
  const common = { program: VERSION, ffmpeg: ffmpeg.version };
  let shown = 0;
  for (const piece of made.pieces) {
    if (Date.now() - shown > 1000) { shown = Date.now(); progress(label + ': looking for unchanged pieces (' + piece.number + ' of ' + made.pieces.length + ')'); }
    piece.pictureKey = keyOf({ what: 'picture', ...common, file: await identity(piece.facts), stream: piece.facts.video.index, from: round6(piece.from), frames: piece.frames,
      filters: pictureChain(piece, made, 0, ffmpeg), encoder: encoderOptions(encoder, made) });
    if (take && await takeKept(keep, piece.pictureKey + '.mp4', { what: 'picture', frames: piece.frames, proved: true })) { piece.pictureName = piece.pictureKey + '.mp4'; keep.reused.picture += 1; }
    if (!piece.audio) continue;
    piece.soundKey = keyOf({ what: 'sound', ...common, file: await identity(piece.audio.facts), stream: piece.audio.track.index, from: round6(piece.audio.from),
      samples: piece.samples, fade: piece.fade, rate: made.sound_rate, channels: made.channels, codec, filters: soundChain(piece, made, 0) });
    if (take && await takeKept(keep, piece.soundKey + '.pcm', { what: 'sound', samples: piece.samples })) { piece.soundName = piece.soundKey + '.pcm'; keep.reused.sound += 1; }
  }
}

// ---- putting it together

function wavHeader(made, dataBytes) {
  const [, , width] = rawCodec(made);
  const block = made.channels * width, big = dataBytes + 36 > 0xffffffff;
  // Above 4 GB the header is RF64, which every editor of today reads.
  const header = Buffer.alloc(big ? 80 : 44);
  let at = 0;
  const text = value => { header.write(value, at, 'latin1'); at += 4; };
  const u32 = value => { header.writeUInt32LE(value >>> 0, at); at += 4; };
  const u16 = value => { header.writeUInt16LE(value, at); at += 2; };
  const u64 = value => { header.writeBigUInt64LE(BigInt(value), at); at += 8; };
  text(big ? 'RF64' : 'RIFF'); u32(big ? 0xffffffff : dataBytes + 36); text('WAVE');
  if (big) { text('ds64'); u32(28); u64(dataBytes + 72); u64(dataBytes); u64(dataBytes / block); u32(0); }
  text('fmt '); u32(16); u16(1); u16(made.channels); u32(made.sound_rate); u32(made.sound_rate * block); u16(block); u16(width * 8);
  text('data'); u32(big ? 0xffffffff : dataBytes);
  return header;
}

// The sound of all pieces, one after another, byte for byte.
// How loud the sound is, half second by half second (mean square of 16-bit values).
function levelMeter(width, channels, rate) {
  const perWindow = Math.round(rate / 2) * channels, levels = [];
  let carry = null, sum = 0, count = 0;
  return {
    add(chunk) {
      if (carry) { chunk = Buffer.concat([carry, chunk]); carry = null; }
      const whole = Math.floor(chunk.length / width);
      const low = width - 2;
      for (let i = 0, at = low; i < whole; i++, at += width) {
        const value = ((chunk[at] | (chunk[at + 1] << 8)) << 16) >> 16;
        sum += value * value;
        if (++count === perWindow) { levels.push(sum / count); sum = 0; count = 0; }
      }
      if (whole * width < chunk.length) carry = Buffer.from(chunk.subarray(whole * width));
    },
    done() { return levels; },
  };
}
const decibels = level => 10 * Math.log10(level / (32768 * 32768) + 1e-12);

async function pourSound(made, folder, into, onBytes, onChunk) {
  for (const piece of made.pieces) {
    for await (const chunk of createReadStream(path.join(folder, piece.soundName), { highWaterMark: 1 << 20 })) {
      if (stopping) return;
      if (onBytes) onBytes(chunk.length);
      if (onChunk) onChunk(chunk);
      if (!into.write(chunk)) await once(into, 'drain');
    }
  }
}

async function buildWav(made, folder, target, shown = path.dirname(target)) {
  const [, , width] = rawCodec(made);
  const into = createWriteStream(target, { flags: 'wx' });
  let failed = null;
  into.on('error', error => { failed ??= error; });
  try {
    await once(into, 'open');
    into.write(wavHeader(made, made.samples * made.channels * width));
    await pourSound(made, folder, into);
    if (!failed) { into.end(); await once(into, 'close'); }
    if (failed) throw failed;
  } catch (error) {
    into.destroy();
    if (error.code === 'ENOSPC') throw new Fail('disk_full', 'The disk is full: there was not enough room in ' + shown + ' to finish. Free some space or choose another folder, then run it again.');
    if (error.code === 'EFBIG') throw new Fail('file_too_large', 'The disk with ' + shown + ' cannot hold a file this large.');
    throw error;
  }
}

async function buildMp4(made, folder, target, shown = folder) {
  const list = ['ffconcat version 1.0'];
  for (const piece of made.pieces) list.push("file '" + piece.pictureName + "'", 'duration ' + secondsText(piece.length));
  // The list lies beside the pieces and names them without a folder.
  const manifest = path.join(folder, 'tmp-' + process.pid + '-' + randomBytes(5).toString('hex') + '.ffconcat');
  temporaryFiles.add(manifest);
  await writeFile(manifest, list.join('\n') + '\n');
  const [, format] = rawCodec(made);
  const args = ['-hide_banner', '-v', 'error', '-nostats',
    '-f', 'concat', '-safe', '0', '-protocol_whitelist', 'file', '-i', manifest,
    '-f', format, '-ar', String(made.sound_rate), '-ac', String(made.channels), '-protocol_whitelist', 'pipe', '-i', 'pipe:0',
    '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k',
    '-video_track_timescale', String(timescale(made.rate)), '-map_metadata', '-1', '-map_chapters', '-1',
    '-movflags', '+faststart', '-f', 'mp4', target];
  const [, , width] = rawCodec(made);
  const meter = levelMeter(width, made.channels, made.sound_rate);
  const went = await run('ffmpeg', args, { input: stdin => pourSound(made, folder, stdin, null, chunk => meter.add(chunk)).then(() => stdin.end()) });
  if (went.code !== 0) throw ffmpegFailure(went.stderr, 'Joining the pieces', shown);
  made.levels = meter.done();
}

// ---- checking the result

/** The result is read back: its tracks, its length, the time of every frame, and every frame decoded. */
async function checkMp4(made, target, { decode = true } = {}) {
  const wrong = why => new Fail('result_wrong', 'The result did not pass its check (' + why + ') and was thrown away. Nothing was left behind.', { encoder_fault: true });
  const read = await run('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file', '-show_format', '-show_streams', '-of', 'json', target]);
  let data;
  try { data = JSON.parse(read.stdout); } catch { throw wrong('it cannot be read'); }
  const video = data.streams?.filter(stream => stream.codec_type === 'video') ?? [], audio = data.streams?.filter(stream => stream.codec_type === 'audio') ?? [];
  if (video.length !== 1 || audio.length !== 1) throw wrong('it has ' + video.length + ' picture and ' + audio.length + ' sound tracks');
  if (Number(video[0].width) !== made.size.width || Number(video[0].height) !== made.size.height) throw wrong('its size is ' + video[0].width + 'x' + video[0].height);
  const frame = made.rate.den / made.rate.num;
  const packets = await countPackets(target);
  if (!packets.ok || packets.count !== made.frames) throw wrong(packets.count + ' frames instead of ' + made.frames);
  const times = packets.times.sort((a, b) => a - b);
  for (let i = 0; i < times.length; i++) {
    if (Math.abs(times[i] - i * frame) > 0.0006) throw wrong('frame ' + i + ' is at ' + times[i] + ' s instead of ' + round6(i * frame) + ' s');
  }
  const soundLength = Number(audio[0].duration);
  if (!(Math.abs(soundLength - made.length) <= 0.03)) throw wrong('the sound is ' + soundLength + ' s long and the picture ' + round6(made.length) + ' s');
  const checked = { frames: packets.count, picture_s: round6(made.length), sound_s: round6(soundLength), decoded: false };
  if (made.levels) {
    // The sound is decoded again and its loudness compared, half second by half second, with what went into the encoder.
    const meter = levelMeter(2, made.channels, made.sound_rate);
    const heard = await run('ffmpeg', ['-hide_banner', '-v', 'error', '-nostdin', '-protocol_whitelist', 'file', '-i', target, '-map', '0:a:0',
      '-ac', String(made.channels), '-ar', String(made.sound_rate), '-c:a', 'pcm_s16le', '-f', 's16le', 'pipe:1'], { onData: chunk => meter.add(chunk) });
    if (heard.code !== 0) throw wrong('its sound does not decode');
    const levels = meter.done();
    if (Math.abs(levels.length - made.levels.length) > 1) throw wrong('its sound is ' + levels.length / 2 + ' s long instead of ' + made.levels.length / 2 + ' s');
    let apart = 0;
    for (let i = 0; i < Math.min(levels.length, made.levels.length); i++) {
      const put = decibels(made.levels[i]), got = decibels(levels[i]);
      if (put >= -45) apart = Math.max(apart, Math.abs(put - got));
      const off = (put >= -45 && Math.abs(put - got) > 3) || (put < -60 && got > -40);
      if (off) throw wrong('at ' + lengthText(i / 2) + ' its sound is ' + (got < put ? 'quieter' : 'louder') + ' than what was put in, by ' + Math.round(Math.abs(put - got)) + ' dB');
    }
    checked.sound_compared = true; checked.sound_apart_db = Math.round(apart * 10) / 10;
  }
  if (decode) {
    let frames = 0;
    const went = await run('ffmpeg', ['-hide_banner', '-v', 'error', '-nostdin', '-nostats', '-progress', 'pipe:1', '-xerror', '-protocol_whitelist', 'file',
      '-i', target, '-map', '0:v:0', '-map', '0:a:0', '-f', 'null', '-'],
    { onLine: line => { const m = /^frame=\s*(\d+)/.exec(line); if (m) frames = Number(m[1]); } });
    if (went.code !== 0) throw wrong('it does not decode cleanly');
    if (frames !== made.frames) throw wrong(frames + ' frames decode instead of ' + made.frames);
    checked.decoded = true;
  }
  return checked;
}

async function checkWav(made, target) {
  const [, , width] = rawCodec(made);
  const expected = made.samples * made.channels * width;
  const info = await stat(target);
  const read = await run('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file', '-show_entries', 'stream=codec_type,sample_rate,channels,duration', '-of', 'json', target]);
  let stream;
  try { stream = JSON.parse(read.stdout).streams[0]; } catch { /* below */ }
  const header = expected + 36 > 0xffffffff ? 80 : 44;
  if (info.size !== expected + header || !stream || Number(stream.sample_rate) !== made.sound_rate || Number(stream.channels) !== made.channels ||
      Math.abs(Number(stream.duration) - made.length) > 0.001) {
    throw new Fail('result_wrong', 'The result did not pass its check and was thrown away. Nothing was left behind.');
  }
  return { samples: made.samples, sound_s: round6(made.length) };
}

// ---- assemble

/** Carry out a plan: encode the pieces, join them, check the result, move it into place. */
export async function carryOut(made, { overwrite = false, encoder: wanted = 'auto', jobs = 1, decode = true, temp = null, label = 'assemble', keepPieces = false } = {}) {
  await refuseExisting(made.file, overwrite);
  const ffmpeg = await aboutFfmpeg();
  const home = path.dirname(made.file);
  const sources = [...new Set(made.pieces.flatMap(piece => [piece.facts, piece.audio?.facts]).filter(Boolean))];
  for (const facts of sources) await assertUnchanged(facts);
  let folder = null, keep = null, stage = null, done = false;
  if (temp) {
    const parent = path.resolve(temp);
    try { await makeFolders(parent); } catch (error) { throw new Fail('no_permission', 'The folder ' + parent + ' given with --temp cannot be used: ' + reason(error) + '.'); }
    await sweep(parent);
    folder = path.join(parent, PREFIX + process.pid + '-' + randomBytes(4).toString('hex') + '.tmp');
  }
  try {
    stage = await workFolder(made.file, folder ? [folder] : []);
    if (folder) {
      try { await mkdir(folder); workFolders.add(folder); await markFolder(folder, /-([0-9a-f]{8})\.tmp$/.exec(folder)[1]); }
      catch (error) { throw new Fail('no_permission', 'I cannot write into ' + path.dirname(folder) + ', the folder given with --temp: ' + reason(error) + '.'); }
    } else folder = stage;
    const [, , width] = rawCodec(made);
    const soundBytes = made.samples * made.channels * width;
    const pictureBytes = made.kind === 'mp4' ? bitrate(made) * 1.3 / 8 * made.length : 0;
    const finalBytes = made.kind === 'mp4' ? pictureBytes + made.length * 24000 : soundBytes;

    made.pieces.forEach(piece => { piece.name = 'piece-' + String(piece.number).padStart(4, '0'); });
    const target = path.join(stage, 'result' + (made.kind === 'mp4' ? '.mp4' : '.wav'));
    let chosen = { key: null, tried: [] }, fallback = null, checked, distrust = false, kept = null;
    if (made.kind === 'mp4') {
      chosen = await chooseEncoder(made, folder, wanted);
      progress(label + ': ' + plural(made.pieces.length, 'piece') + ', ' + lengthText(made.length) + ', ' + made.size.width + 'x' + made.size.height + ' at ' +
        rateText(made.rate) + ' fps, encoder ' + ENCODERS[chosen.key].codec);
      if (keepPieces && folder === stage) keep = await openKeep();
    } else progress(label + ': ' + plural(made.pieces.length, 'piece') + ', ' + lengthText(made.length));

    const started = Date.now();
    for (;;) {
      let store = null;
      try {
        for (const piece of made.pieces) { piece.pictureName = null; piece.soundName = null; piece.pictureKey = null; piece.soundKey = null; }
        if (keep) {
          keep.reused = { picture: 0, sound: 0 }; keep.made = { picture: 0, sound: 0 };
          await findKept(made, keep, chosen.key, ffmpeg, label, !distrust);
          const framesMissing = made.pieces.filter(piece => !piece.pictureName).reduce((sum, piece) => sum + piece.frames, 0);
          // Room for the new pieces among the kept ones; if the disk of the home folder has none, this run keeps nothing.
          const need = (pictureBytes + soundBytes) * framesMissing / made.frames * 1.05 + 1e6;
          await tidyKeep({ folder: keep.folder, need, own: keep.mark });
          try { await freeSpace(keep.folder, need, 'the pieces'); }
          catch (error) { if (!(error instanceof Fail)) throw error; for (const piece of made.pieces) { piece.pictureName = null; piece.soundName = null; piece.pictureKey = null; piece.soundKey = null; } keep = null; }
          if (keep && keep.reused.picture) progress(label + ': ' + keep.reused.picture + ' of ' + plural(made.pieces.length, 'piece') + ' unchanged, not encoded again');
        }
        store = { folder: keep ? keep.folder : folder, keep, shown: keep ? keep.folder : folder === stage ? home : path.dirname(folder) };
        if (keep) await freeSpace(stage, finalBytes * 1.05 + 1e6, 'the result', home);
        else if (folder === stage) await freeSpace(stage, (pictureBytes + soundBytes + finalBytes) * 1.05 + 1e6, 'this work', home);
        else { await freeSpace(folder, (pictureBytes + soundBytes) * 1.05 + 1e6, 'the pieces', path.dirname(folder)); await freeSpace(stage, finalBytes * 1.05 + 1e6, 'the result', home); }

        await encodeAll(made, store, chosen.key, ffmpeg, Math.max(1, Math.min(jobs, 4, made.pieces.length)), label);
        progress(label + ': joining');
        if (made.kind === 'mp4') { await buildMp4(made, store.folder, target, home); progress(label + ': checking the result'); checked = await checkMp4(made, target, { decode }); }
        else { await buildWav(made, store.folder, target, home); checked = await checkWav(made, target); }
        // The recordings are still the ones that were looked at.
        for (const facts of sources) await assertUnchanged(facts);
        if (keep) kept = { folder: keep.folder, pictures_reused: keep.reused.picture, pictures_encoded: keep.made.picture, sounds_reused: keep.reused.sound, sounds_made: keep.made.sound };
        break;
      } catch (error) {
        if (!(error instanceof Fail)) throw error;
        const failedWork = Boolean(error.extra.encoder_fault) || ['ffmpeg_failed', 'piece_wrong', 'result_wrong'].includes(error.code);
        const hardware = chosen.key && ENCODERS[chosen.key].hardware;
        // Nothing that was part of a failed run stays for later runs.
        if (keep && (failedWork || error.code === 'source_changed' || error.code === 'source_damaged')) { await dropKept(keep, error.code === 'source_damaged' ? [] : [...keep.used]); if (error.code !== 'source_damaged') keep.used.clear(); }
        await rm(target, { force: true });
        if (keep && failedWork && !distrust && keep.reused.picture + keep.reused.sound > 0) {
          // A kept piece may be at fault. They are thrown away and every piece is made anew, once.
          distrust = true;
          progress(label + ': the result did not pass its check with kept pieces; making every piece again');
          continue;
        }
        // The computer's own encoder failed in real work: everything is made again with libx264.
        if (!hardware || wanted === chosen.key || !failedWork) throw error;
        fallback = ENCODERS[chosen.key].codec + ' failed (' + error.message + '); made again with libx264';
        progress(label + ': ' + fallback);
        chosen = { key: 'x264', tried: chosen.tried };
      }
    }
    const bytes = (await stat(target)).size;
    await moveIntoPlace(target, made.file, overwrite);
    done = true;
    return { checked, bytes, encoder: chosen.key, encoder_trials: chosen.tried, fallback, kept, seconds: Math.round((Date.now() - started) / 100) / 10 };
  } finally {
    if (folder && folder !== stage) discardSync(folder);
    if (stage) discardSync(stage);
    discardTemporaryFiles();
    if (!done) discardMadeFolders(); else madeFolders.length = 0;
    if (keep) await tidyKeep({ folder: keep.folder }).catch(() => {});
  }
}

async function encodeAll(made, store, encoder, ffmpeg, jobs, label) {
  const total = made.kind === 'mp4' ? made.frames : made.length;
  const done = made.pieces.map(piece => made.kind === 'mp4' && piece.pictureName ? piece.frames : 0);
  let shown = 0, finished = 0;
  const show = force => {
    const now = Date.now();
    if (!force && now - shown < 1000) return;
    shown = now;
    const sum = done.reduce((a, b) => a + b, 0);
    progress(label + ': ' + Math.min(99, Math.floor(100 * sum / total)) + '% (' + finished + ' of ' + plural(made.pieces.length, 'piece') + ' done)');
  };
  let next = 0;
  const worker = async () => {
    while (next < made.pieces.length) {
      const piece = made.pieces[next++];
      const whole = made.kind === 'mp4' ? piece.frames : piece.length;
      await makePiece(piece, made, store, encoder, ffmpeg, amount => { done[piece.index] = Math.min(whole, amount); show(false); });
      done[piece.index] = whole; finished += 1; show(finished === made.pieces.length);
    }
  };
  const workers = Array.from({ length: jobs }, worker);
  const results = await Promise.allSettled(workers);
  const failed = results.find(result => result.status === 'rejected');
  if (failed) throw failed.reason;
}

function summary(made) {
  return {
    kind: made.kind, length_s: round6(made.length), length: lengthText(made.length),
    ...(made.kind === 'mp4' ? { width: made.size.width, height: made.size.height, frame_rate: rateText(made.rate),
      frame_rate_exact: made.rate.num + '/' + made.rate.den, frames: made.frames } : {}),
    sound: { sample_rate: made.sound_rate, channels: made.channels, ...(made.kind === 'wav' ? { bits: made.bits } : { codec: 'aac' }) },
    pieces: made.pieces.map(piece => ({ piece: piece.number, file: piece.file, start_s: round6(piece.from), end_s: round6(piece.to),
      at_s: round6(made.kind === 'mp4' ? piece.first_frame * made.rate.den / made.rate.num : 0) || 0,
      ...(made.kind === 'mp4' ? { frames: piece.frames } : { samples: piece.samples }),
      sound: !piece.audio ? 'silent' : piece.audio.external ? 'separate recording, from ' + round6(piece.audio.from) + ' s' : 'track ' + piece.audio.track.track,
      ...(piece.slow ? { read_from_the_beginning: true } : {}) })),
  };
}

// ---- the commands

async function commandCheck(files, options = {}) {
  if (!files.length) throw new Fail('usage', 'Name at least one file: node media.mjs check FILE...');
  const ffmpeg = await aboutFfmpeg();
  const results = [];
  for (const file of files) {
    const absolute = path.resolve(file);
    try {
      const facts = await probe(absolute);
      const result = publicFacts(facts, ffmpeg);
      if (result.usable) {
        let problem = await decodes(facts);
        if (!problem) { const end = await contentEnd(facts); if (end !== null) { problem = cutOff(facts, end); result.content_ends_at_s = end; } }
        if (!problem && options.deep) { startGuard(); problem = await readThrough(facts); }
        if (problem) { result.usable = false; result.problems.push(problem); }
        result.read_through = Boolean(options.deep) && !problem;
      }
      results.push(result);
    } catch (error) {
      if (!(error instanceof Fail) || ['stopped', 'no_ffmpeg'].includes(error.code)) throw error;
      results.push({ file: absolute, usable: false, problems: [error.message], notes: [] });
    }
  }
  const usable = results.filter(result => result.usable);
  let say;
  if (results.length === 1) {
    const r = results[0];
    if (!r.usable) say = path.basename(r.file) + ' cannot be used: ' + r.problems[0].replace(/\.$/, '') + '.';
    else {
      const p = r.picture;
      say = path.basename(r.file) + ' can be used: ' + r.length +
        (p ? ', ' + p.width + 'x' + p.height + ' at ' + (p.frame_rate_constant ? p.frame_rate + ' frames a second' : 'a varying frame rate of about ' + p.frame_rate_average) : ', sound only') +
        (r.sound.length ? ', ' + plural(r.sound.length, 'sound track') : ', no sound') + '.' + (r.notes.length ? ' Note: ' + r.notes[0] + '.' : '');
    }
  } else {
    say = usable.length === results.length ? 'All ' + results.length + ' files can be used.'
      : usable.length + ' of ' + results.length + ' files can be used; not usable: ' + results.filter(r => !r.usable).map(r => path.basename(r.file)).join(', ') + '.';
  }
  return { ok: usable.length === results.length, command: 'check', say, ffmpeg: ffmpeg.version, files: results };
}

function chooseTrack(facts, options) {
  if (!facts.sound.length) throw new Fail('no_sound', path.basename(facts.file) + ' has no sound in it.');
  if (options.track !== undefined) {
    const number = Number(options.track);
    if (!Number.isInteger(number) || number < 1 || number > facts.sound.length) {
      throw new Fail('no_such_track', path.basename(facts.file) + ' has ' + plural(facts.sound.length, 'sound track') + '; --track ' + options.track + ' is not one of them.');
    }
    return { track: facts.sound[number - 1], chosen: true };
  }
  if (options.language !== undefined) {
    const found = facts.sound.find(track => (track.language ?? '').toLowerCase() === String(options.language).toLowerCase());
    if (!found) throw new Fail('no_such_track', path.basename(facts.file) + ' has no sound track in the language "' + options.language + '"; it has: ' +
      facts.sound.map(track => track.track + ' (' + (track.language ?? 'no language') + ')').join(', ') + '.');
    return { track: found, chosen: true };
  }
  return { track: facts.sound[0], chosen: false };
}

function timeOption(value, name, facts) {
  if (value === undefined) return null;
  let parsed = parseTime(/^\d+(\.\d+)?$/.test(value) ? Number(value) : value);
  if (parsed.frames) parsed = framesToSeconds(parsed, facts);
  if (parsed.error) throw new Fail('usage', '--' + name + ' ' + parsed.error + '.');
  return parsed.seconds;
}

const ORIGINAL_ENDINGS = { aac: '.m4a', alac: '.m4a', mp3: '.mp3', flac: '.flac', opus: '.opus', vorbis: '.ogg', ac3: '.ac3', eac3: '.eac3' };

async function commandSound(files, options) {
  if (files.length !== 1) throw new Fail('usage', 'Name one file: node media.mjs sound FILE [--track N] [--from TIME] [--to TIME] [--out FILE]');
  const source = path.resolve(files[0]);
  const facts = await probe(source);
  const { track, chosen } = chooseTrack(facts, options);
  const from = timeOption(options.from, 'from', facts) ?? 0;
  let to = timeOption(options.to, 'to', facts) ?? facts.length;
  if (to > facts.length + 0.05) throw new Fail('range_impossible', '--to is ' + round6(to) + ' s, and ' + path.basename(source) + ' is only ' + facts.length + ' s long.');
  to = Math.min(to, facts.length);
  if (!(to > from)) throw new Fail('range_impossible', '--to must be later than --from.');
  const whole = options.from === undefined && options.to === undefined;
  const original = Boolean(options.original);
  const ending = original ? (ORIGINAL_ENDINGS[track.codec] ?? (track.codec.startsWith('pcm_') ? '.wav' : '.mka')) : '.wav';
  const stem = path.join(path.dirname(source), path.basename(source, path.extname(source)));
  const output = options.out ? path.resolve(options.out)
    : stem + (track.track > 1 ? '.track' + track.track : '') + (whole ? '' : '.' + secondsText(from).replace(/\.?0+$/, '') + '-' + secondsText(to).replace(/\.?0+$/, '')) + '.sound' + ending;
  if (await sameFile(source, output)) throw new Fail('output_is_source', 'The result would be written over the recording itself. Give it another name: recordings are never changed.');
  const others = facts.sound.length > 1 && !chosen
    ? ' The file has ' + facts.sound.length + ' sound tracks and none was chosen, so I took the first (' + trackWords(track) + '); the others: ' +
      facts.sound.slice(1).map(t => t.track + ' ' + trackWords(t)).join(', ') + '.' : '';

  if (!original) {
    if (path.extname(output).toLowerCase() !== '.wav') throw new Fail('usage', 'The result of sound is a .wav file; with --original it keeps the format of the recording (' + ending + ').');
    // The same machinery as assemble, with the track's own rate, channels and depth kept.
    const rate = track.rate, samples = Math.max(1, Math.round((to - from) * rate));
    const piece = { index: 0, number: 1, file: source, facts, from, to, samples, length: samples / rate, fade: 0,
      audio: { facts, track, from, external: false } };
    const made = { kind: 'wav', file: output, pieces: [piece], samples, length: samples / rate, sound_rate: rate,
      channels: track.channels, bits: track.bits !== null && track.bits <= 16 ? 16 : 24, warnings: [], decided: [], keepLayout: true,
      acceptDamaged: Boolean(options['accept-damaged']) };
    const done = await carryOut(made, { overwrite: options.overwrite, temp: options.temp, label: 'sound' });
    return { ok: true, command: 'sound', file: output, bytes: done.bytes,
      say: 'The sound of ' + path.basename(source) + (whole ? '' : ' from ' + lengthText(from) + ' to ' + lengthText(to)) + ' is in ' + output + ': ' +
        lengthText(made.length) + ', WAV, ' + rate + ' Hz, ' + plural(track.channels, 'channel') + ', ' + made.bits + '-bit' +
        (made.warnings.length ? '. Note: ' + made.warnings[0] : ', nothing lost.') + others,
      warnings: made.warnings,
      track: track.track, tracks: facts.sound.length, track_chosen: chosen, from_s: round6(from), to_s: round6(to), length_s: round6(made.length),
      sample_rate: rate, channels: track.channels, bits: made.bits, samples, checked: done.checked,
      note: 'Second 0 of this file is second ' + round6(from) + ' of the recording: times found in it' + (from ? ', plus ' + round6(from) + ',' : '') + ' can be used as piece times.' };
  }

  // --original: the sound as it was recorded, not decoded and not encoded again.
  if (options.out && path.extname(output).toLowerCase() !== ending) throw new Fail('usage', 'With --original this track (' + track.codec + ') is written as ' + ending + '; give --out a name that ends so.');
  await refuseExisting(output, options.overwrite);
  const folder = await workFolder(output);
  try {
    await freeSpace(folder, facts.bytes * Math.min(1, (to - from) / facts.length) * 1.05, 'the sound', path.dirname(output));
    const target = path.join(folder, 'result' + ending);
    const args = ['-hide_banner', '-v', 'error', '-nostdin'];
    if (!whole) args.push('-ss', secondsText(from), '-t', secondsText(to - from));
    args.push(...inputOptions(facts), '-i', source, '-map', '0:' + track.index, '-c', 'copy', '-map_metadata', '-1', '-map_chapters', '-1', target);
    const went = await run('ffmpeg', args);
    if (went.code !== 0) throw ffmpegFailure(went.stderr, 'Taking the sound out', path.dirname(output));
    const read = await run('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file', '-show_entries', 'format=duration:stream=codec_name', '-of', 'json', target]);
    let length = NaN;
    try { length = Number(JSON.parse(read.stdout).format.duration); } catch { /* below */ }
    if (!(Math.abs(length - (to - from)) <= 0.5)) throw new Fail('result_wrong', 'The result did not pass its check (it is ' + length + ' s long instead of ' + round6(to - from) + ' s) and was thrown away.');
    const bytes = (await stat(target)).size;
    await moveIntoPlace(target, output, options.overwrite);
    madeFolders.length = 0;
    return { ok: true, command: 'sound', file: output, bytes,
      say: 'The sound of ' + path.basename(source) + ' is in ' + output + ', exactly as it was recorded (' + track.codec + ', ' + lengthText(length) + ').' +
        (whole ? '' : ' A piece cut this way starts on a packet of sound, up to a few hundredths of a second off.') + others,
      track: track.track, tracks: facts.sound.length, track_chosen: chosen, from_s: round6(from), to_s: round6(to), length_s: round6(length), codec: track.codec };
  } finally { discardSync(folder); }
}

const trackWords = track => [track.language, track.title, plural(track.channels, 'channel'), track.codec].filter(Boolean).join(' ');

async function commandJoin(items, options) {
  if (!options.out) throw new Fail('usage', 'Say where the result goes: node media.mjs join --out RESULT.wav FILE [--from TIME] [--to TIME] FILE ...');
  if (!items.length) throw new Fail('usage', 'Name the files to join, in order.');
  if (options.before_first) throw new Fail('usage', '--' + options.before_first + ' stands before the first file, so it belongs to no file. Write it after the file it is for: join --out RESULT.wav FILE --from TIME --to TIME FILE ...');
  if (options.fade !== undefined && !(Number(options.fade) >= 0)) throw new Fail('usage', '--fade is a number of seconds, for example --fade 0.01.');
  const instruction = { version: FORMAT_VERSION, output: path.resolve(options.out), pieces: [] };
  if (options.fade !== undefined) instruction.fade = Number(options.fade);
  for (const item of items) {
    const facts = await probe(path.resolve(item.file));
    const piece = { file: path.resolve(item.file), start: item.from ?? 0, end: item.to ?? facts.length };
    if (item.track !== undefined) piece.track = Number(item.track);
    instruction.pieces.push(piece);
  }
  const made = await plan(instruction, process.cwd(), { acceptDamaged: Boolean(options['accept-damaged']) });
  if (made.kind !== 'wav') throw new Fail('usage', 'join makes a .wav file. For a video, write an instruction and use assemble.');
  const done = await carryOut(made, { overwrite: options.overwrite, temp: options.temp, label: 'join' });
  return { ok: true, command: 'join', file: made.file, bytes: done.bytes,
    say: 'Joined ' + plural(made.pieces.length, 'piece') + ' of sound into ' + made.file + ': ' + lengthText(made.length) + ', WAV, ' + made.sound_rate + ' Hz, ' +
      plural(made.channels, 'channel') + ', ' + made.bits + '-bit.' + (made.warnings.length ? ' ' + made.warnings[0] : ''),
    result: summary(made), decided: made.decided, warnings: made.warnings, checked: done.checked };
}

async function commandAssemble(files, options) {
  if (files.length !== 1) throw new Fail('usage', 'Name one instruction file: node media.mjs assemble INSTRUCTION.json');
  const file = path.resolve(files[0]);
  let text;
  try {
    const info = await stat(file);
    if (info.size > MAX_INSTRUCTION_BYTES) throw new Fail('instruction_invalid', 'The instruction file ' + file + ' is larger than 1 MB; that is not an instruction.');
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (error instanceof Fail) throw error;
    throw new Fail('file_missing', 'There is no instruction file ' + file + '.', { file });
  }
  let instruction;
  try { instruction = JSON.parse(text.replace(/^\uFEFF/, '')); }
  catch (error) { throw new Fail('instruction_invalid', 'The instruction file is not valid JSON: ' + error.message + '. Nothing was made.', { errors: [{ where: '', message: error.message }] }); }
  const encoder = options.encoder ?? 'auto';
  if (!['auto', ...Object.keys(ENCODERS)].includes(encoder)) throw new Fail('usage', 'There is no encoder "' + encoder + '". --encoder takes auto, ' + Object.keys(ENCODERS).join(', ') + '.');
  const jobs = options.jobs === undefined ? 1 : Number(options.jobs);
  if (!Number.isInteger(jobs) || jobs < 1 || jobs > 4) throw new Fail('usage', '--jobs takes a whole number from 1 to 4, and "' + options.jobs + '" is not one.');
  const made = await plan(instruction, path.dirname(file), { outputOverride: options.out ? path.resolve(options.out) : undefined, acceptDamaged: Boolean(options['accept-damaged']) });
  const common = { file: made.file, result: summary(made), decided: made.decided, warnings: made.warnings };
  if (options.check) {
    let exists = false;
    try { await stat(made.file); exists = true; } catch { /* free */ }
    return { ok: true, command: 'assemble', checked_only: true,
      say: 'The instruction is right: it would make ' + path.basename(made.file) + ', ' + lengthText(made.length) + ' from ' + plural(made.pieces.length, 'piece') +
        (made.kind === 'mp4' ? ', ' + made.size.width + 'x' + made.size.height + ' at ' + rateText(made.rate) + ' frames a second' : '') + '. Nothing was made yet.' +
        (exists && !options.overwrite ? ' A file of that name exists already; it will not be replaced without --overwrite.' : ''),
      output_exists: exists, ...common };
  }
  const done = await carryOut(made, { overwrite: options.overwrite, encoder, jobs,
    decode: !options['quick-check'], temp: options.temp, keepPieces: !options['no-cache'] });
  const say = made.kind === 'mp4'
    ? 'The video is ready: ' + made.file + ', ' + lengthText(made.length) + ' from ' + plural(made.pieces.length, 'piece') + ', ' + made.size.width + 'x' + made.size.height +
      ' at ' + rateText(made.rate) + ' frames a second, ' + sizeText(done.bytes) + '. It was read back and checked: ' + plural(done.checked.frames, 'frame') + ', sound and picture the same length.'
    : 'The sound is ready: ' + made.file + ', ' + lengthText(made.length) + ' from ' + plural(made.pieces.length, 'piece') + ', ' + sizeText(done.bytes) + '.';
  const unchanged = done.kept && done.kept.pictures_reused
    ? ' ' + done.kept.pictures_reused + ' of ' + plural(made.pieces.length, 'piece') + ' had not changed since an earlier run and ' + (done.kept.pictures_reused === 1 ? 'was' : 'were') + ' not encoded again.' : '';
  return { ok: true, command: 'assemble', say: say + unchanged + (made.warnings.length ? ' Note: ' + made.warnings[0] : ''), bytes: done.bytes, ...common,
    ...(done.kept ? { kept_pieces: done.kept } : {}),
    ...(made.kind === 'mp4' ? { encoder: ENCODERS[done.encoder].codec, encoder_name: ENCODERS[done.encoder].name, encoder_trials: done.encoder_trials,
      ...(done.fallback ? { fallback: done.fallback } : {}) } : {}),
    checked: done.checked, took_s: done.seconds };
}

// ---- sync: how far apart two recordings of the same event are

const SYNC_RATE = 8000, HOP = 80; // sound is compared at 8 kHz; loudness is followed in steps of 10 ms

function fft(re, im, inverse) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = 2 * Math.PI / len * (inverse ? 1 : -1), wr = Math.cos(angle), wi = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0, half = len >> 1; k < half; k++) {
        const a = i + k, b = a + half;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        const next = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = next;
      }
    }
  }
}

// c[lag] = sum over n of a[n] * b[n + lag], for every lag from -(a.length - 1) to b.length - 1.
// Returns a function of the lag.
function correlate(a, b) {
  let size = 1;
  while (size < a.length + b.length) size <<= 1;
  const ar = new Float64Array(size), ai = new Float64Array(size), br = new Float64Array(size), bi = new Float64Array(size);
  ar.set(a); br.set(b);
  fft(ar, ai, false); fft(br, bi, false);
  for (let i = 0; i < size; i++) {
    const r = ar[i] * br[i] + ai[i] * bi[i], m = ar[i] * bi[i] - ai[i] * br[i];
    ar[i] = r; ai[i] = m;
  }
  fft(ar, ai, true);
  return lag => ar[(lag + size) % size] / size;
}

// How loud the sound is, every 10 ms, as the change against the half second around it.
function loudness(samples) {
  const count = Math.floor(samples.length / HOP) - 1;
  if (count < 1) return { feature: new Float64Array(0), lively: 0, moments: [], quiet: true };
  const level = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    let sum = 0;
    for (let j = i * HOP, end = j + 2 * HOP; j < end; j++) sum += samples[j] * samples[j];
    level[i] = sum / (2 * HOP);
  }
  // Nothing counts as quieter than 40 dB below the loud parts: digital silence must not outweigh everything else.
  const ordered = Float64Array.from(level).sort(), floor = Math.max(1e-10, ordered[Math.floor(count * 0.9)] * 1e-4);
  // Short loud moments in an otherwise even sound (a clap, a slate): 20 dB above the usual level, counted once per half second.
  const usual = Math.max(ordered[Math.floor(count / 2)], 1e-9), moments = [];
  for (let i = 0; i < count && moments.length < 50; i++) {
    if (level[i] > usual * 100 && (!moments.length || i * HOP / SYNC_RATE - moments[moments.length - 1] > 0.5)) moments.push(Math.round(i * HOP / SYNC_RATE * 100) / 100);
  }
  const quiet = ordered[Math.floor(count * 0.9)] < 1e-7;
  for (let i = 0; i < count; i++) level[i] = Math.log(Math.max(level[i], floor));
  const feature = new Float64Array(count), sums = new Float64Array(count + 1);
  for (let i = 0; i < count; i++) sums[i + 1] = sums[i] + level[i];
  let mean = 0, square = 0;
  for (let i = 0; i < count; i++) {
    const from = Math.max(0, i - 25), to = Math.min(count, i + 26);
    feature[i] = level[i] - (sums[to] - sums[from]) / (to - from);
    mean += feature[i];
  }
  mean /= count;
  for (let i = 0; i < count; i++) { feature[i] -= mean; square += feature[i] * feature[i]; }
  const deviation = Math.sqrt(square / count);
  if (deviation > 0) for (let i = 0; i < count; i++) feature[i] /= deviation;
  // Is nearly all that changes in it packed into a second or so? Then a match would rest on one event.
  const squares = Float64Array.from(feature, value => value * value).sort().reverse(), top = Math.max(1, Math.min(150, Math.floor(count / 10)));
  let packed = 0;
  for (let i = 0; i < top; i++) packed += squares[i];
  return { feature, lively: deviation, moments, quiet, peaky: packed > 0.5 * count };
}

// The best lag and how far it stands out. `near` (a lag and a reach) limits the search.
function bestLag(a, b, { least = 300, near = null } = {}) {
  const at = correlate(a, b);
  const low = near ? Math.max(-(a.length - least), near.lag - near.reach) : -(a.length - least);
  const high = near ? Math.min(b.length - least, near.lag + near.reach) : b.length - least;
  let best = -Infinity, lag = 0;
  for (let l = low; l <= high; l++) { const value = at(l); if (value > best) { best = value; lag = l; } }
  let second = -Infinity, secondLag = null, sum = 0, squares = 0, count = 0;
  for (let l = low; l <= high; l++) {
    const value = at(l);
    sum += value; squares += value * value; count += 1;
    if (Math.abs(l - lag) > 100 && value > second) { second = value; secondLag = l; }
  }
  const deviation = Math.sqrt(Math.max(1e-12, squares / count - (sum / count) ** 2));
  // between the three values around the top, the true top
  const left = at(lag - 1), right = at(lag + 1), bend = left - 2 * best + right;
  const fine = bend < 0 ? 0.5 * (left - right) / bend : 0;
  const overlap = Math.min(a.length, b.length - lag) - Math.max(0, -lag);
  return { lag, exact: lag + fine, best, second, secondLag, stands: (best - sum / count) / deviation, share: best / Math.max(1, overlap) };
}

/**
 * Compare two sounds (Float32Array at 8 kHz). Returns { offset, ... } where offset is the time in
 * `sound` at which `picture` starts, or { refuse: reason }.
 */
export function compareSounds(picture, sound) {
  const a = loudness(picture), b = loudness(sound);
  const seconds = n => n * HOP / SYNC_RATE;
  if (a.feature.length < 300 || b.feature.length < 300) return { refuse: 'too_short', why: 'one of the two is shorter than three seconds' };
  for (const [one, name] of [[a, 'the picture file'], [b, 'the sound file']]) {
    const few = list => list.length >= 1 && list.length <= 3;
    if (one.lively >= 0.25 && !(one.peaky && few(one.moments))) continue;
    if (few(one.moments)) {
      const at = list => list.map(time => time + ' s').join(' and ');
      const both = few(a.moments) && few(b.moments);
      let why = name + ' is even but for ' + (one.moments.length === 1 ? 'one short loud moment' : one.moments.length + ' short loud moments') + ' at ' + at(one.moments) +
        ', perhaps a clap, and that is too little to be sure';
      let hint = '.';
      if (both) {
        why += '; ' + (one === a ? 'the sound file' : 'the picture file') + ' has such a moment at ' + at(one === a ? b.moments : a.moments);
        hint = a.moments.length === 1 && b.moments.length === 1
          ? ': if both are the same clap, the offset is ' + Math.round((b.moments[0] - a.moments[0]) * 100) / 100 + ', which you can check by ear.'
          : ': which of these moments belong together has to be decided by ear.';
      }
      return { refuse: 'one_loud_moment', why, hint, loud_moments: { picture: a.moments, sound: b.moments } };
    }
    if (one.quiet) return { refuse: 'silence', why: name + ' is silent', hint: '; the offset has to be found by ear.' };
    return { refuse: 'steady_noise', why: name + ' is one steady noise (hiss, wind, a fan): whatever else is in it is covered and nothing stands out that could be compared',
      hint: '; the offset has to be found by ear or by a clap that is louder than the noise.' };
  }
  const whole = bestLag(a.feature, b.feature);
  const facts = { stands_out: Math.round(whole.stands * 10) / 10, likeness: Math.round(whole.share * 100) / 100,
    runner_up: Math.round(whole.second / whole.best * 100) / 100, runner_up_offset: whole.secondLag === null ? null : seconds(whole.secondLag) };
  const nowhere = { refuse: 'no_match', why: 'the two do not sound like the same event anywhere', ...facts };
  if (whole.share < 0.12) return nowhere;
  if (whole.second > 0.7 * whole.best && whole.share > 0.3) {
    return { refuse: 'ambiguous', why: 'the sound fits almost as well ' + Math.abs(Math.round(seconds(whole.secondLag - whole.lag) * 10) / 10) +
      ' s away, as music or a sound that repeats does', ...facts };
  }
  if (whole.stands < 8 || whole.second > 0.7 * whole.best) return nowhere;

  // The same again in stretches of half a minute along the recordings: do they agree, and do the two devices drift apart?
  const from = Math.max(0, -whole.lag), to = Math.min(a.feature.length, b.feature.length - whole.lag);
  const stretch = Math.min(3000, to - from), places = Math.max(1, Math.min(9, Math.floor((to - from) / stretch)));
  const points = [];
  for (let k = 0; k < places; k++) {
    const start = places === 1 ? from : Math.round(from + (to - from - stretch) * k / (places - 1));
    const part = a.feature.subarray(start, start + stretch);
    const reach = 150;
    const low = Math.max(0, start + whole.lag - reach), high = Math.min(b.feature.length, start + whole.lag + stretch + reach);
    const other = b.feature.subarray(low, high);
    let energy = 0;
    for (const value of part) energy += value * value;
    if (energy / stretch < 0.2) continue; // a quiet stretch tells nothing
    const local = bestLag(part, other, { least: stretch, near: { lag: start + whole.lag - low, reach } });
    if (local.share < 0.1 || local.second > 0.85 * local.best) continue;
    let offset = seconds(local.exact + low - start);
    // to the sample, from the sound waves themselves, where they are alike enough
    const wave = waveLag(picture, sound, start * HOP, stretch * HOP, Math.round(offset * SYNC_RATE));
    if (wave !== null) offset = wave / SYNC_RATE;
    points.push({ at: seconds(start + stretch / 2), offset, exact: wave !== null });
  }
  if (!points.length) return { refuse: 'no_match', why: 'no stretch of the two could be matched closely', ...facts };
  const sorted = points.map(point => point.offset).sort((x, y) => x - y), median = sorted[Math.floor(sorted.length / 2)];
  let drift = 0, base = median, middle = points[Math.floor(points.length / 2)].at;
  const span = points[points.length - 1].at - points[0].at;
  let agreeing = points.filter(point => Math.abs(point.offset - median) < 0.5);
  if (agreeing.length >= 3 && span >= 120) {
    // a straight line through the stretches: its slope is the drift
    const n = agreeing.length, mx = agreeing.reduce((s, q) => s + q.at, 0) / n, my = agreeing.reduce((s, q) => s + q.offset, 0) / n;
    let sxy = 0, sxx = 0;
    for (const q of agreeing) { sxy += (q.at - mx) * (q.offset - my); sxx += (q.at - mx) ** 2; }
    drift = sxx > 0 ? sxy / sxx : 0;
    base = my - drift * mx;
    const spread = Math.max(...agreeing.map(q => Math.abs(q.offset - (base + drift * q.at))));
    if (spread > 0.03 || Math.abs(drift) > 0.001) {
      return { refuse: 'inconsistent', why: 'different parts of the recordings give different offsets (up to ' + Math.round(spread * 1000) + ' ms apart)', ...facts };
    }
  } else {
    if (Math.max(...sorted) - Math.min(...sorted) > 0.03) return { refuse: 'inconsistent', why: 'different parts of the recordings give different offsets', ...facts };
    base = median; middle = 0;
  }
  if (agreeing.length < Math.ceil(points.length * 0.6)) return { refuse: 'inconsistent', why: 'only some parts of the recordings fit together', ...facts };
  const first = seconds(from), last = seconds(to);
  const value = at => base + drift * at;
  return { offset: drift ? value((first + last) / 2) : base, offset_at_start: value(first), offset_at_end: value(last), drift_per_hour: drift * 3600,
    overlap: [first, last], stretches: points.length, to_the_sample: points.every(point => point.exact), ...facts };
}

// The lag between the waves of one stretch, searched 40 ms to both sides of a first guess. Null when the waves are not alike.
function waveLag(picture, sound, start, length, guess) {
  const reach = 320, size = Math.min(length, 1 << 17); // 16 s are plenty
  const a = new Float64Array(size), b = new Float64Array(size + 2 * reach);
  const begin = start + Math.floor((length - size) / 2);
  let ea = 0, eb = 0;
  for (let i = 1; i < size; i++) { const j = begin + i; if (j < picture.length) { a[i] = picture[j] - picture[j - 1]; ea += a[i] * a[i]; } }
  for (let i = 1; i < b.length; i++) { const j = begin + guess - reach + i; if (j > 0 && j < sound.length) { b[i] = sound[j] - sound[j - 1]; eb += b[i] * b[i]; } }
  if (!(ea > 0) || !(eb > 0)) return null;
  const at = correlate(a, b);
  let best = -Infinity, lag = 0;
  for (let l = 0; l <= 2 * reach; l++) { const value = at(l); if (value > best) { best = value; lag = l; } }
  if (lag === 0 || lag === 2 * reach) return null;
  // alike enough: the top is a real share of what two equal waves would give
  if (best / Math.sqrt(ea * eb) < 0.2) return null;
  const left = at(lag - 1), right = at(lag + 1), bend = left - 2 * best + right;
  return guess - reach + lag + (bend < 0 ? 0.5 * (left - right) / bend : 0);
}

// The sound of one track as numbers at 8 kHz, on the clock of the file (second 0 is the start of the file).
async function soundForSync(facts, track) {
  const most = 4 * 3600 * SYNC_RATE;
  let samples = new Float32Array(Math.min(most, Math.ceil((facts.length + 5) * SYNC_RATE))), filled = 0, odd = null;
  const went = await run('ffmpeg', ['-hide_banner', '-v', 'error', '-nostdin', '-nostats', ...inputOptions(facts), '-i', facts.file, '-t', '14400',
    '-filter_complex', '[0:' + track.index + ']aresample=' + SYNC_RATE + ':async=1:first_pts=0,aformat=sample_fmts=s16:channel_layouts=mono[a]',
    '-map', '[a]', '-c:a', 'pcm_s16le', '-f', 's16le', '-'],
  { onData: chunk => {
    if (odd) { chunk = Buffer.concat([odd, chunk]); odd = null; }
    if (chunk.length % 2) { odd = chunk.subarray(chunk.length - 1); chunk = chunk.subarray(0, chunk.length - 1); }
    const count = chunk.length / 2;
    if (filled + count > samples.length) {
      const larger = new Float32Array(Math.min(most, Math.max(samples.length * 2, filled + count)));
      larger.set(samples.subarray(0, filled)); samples = larger;
    }
    for (let i = 0; i < count && filled < samples.length; i++) samples[filled++] = chunk.readInt16LE(i * 2) / 32768;
  } });
  if (went.code !== 0) throw ffmpegFailure(went.stderr, 'Reading the sound of ' + path.basename(facts.file), path.dirname(facts.file));
  return samples.subarray(0, filled);
}

async function commandSync(named, options) {
  if (named.length !== 2) throw new Fail('usage', 'Name the picture file and the sound file: node media.mjs sync PICTURE_FILE SOUND_FILE [--track N] [--sound-track N]');
  const files = named.map(name => path.resolve(name));
  const [picture, sound] = [await probe(files[0]), await probe(files[1])];
  const one = chooseTrack(picture, { track: options.track }).track, other = chooseTrack(sound, { track: options['sound-track'] }).track;
  progress('sync: reading the sound of both');
  const [a, b] = await Promise.all([soundForSync(picture, one), soundForSync(sound, other)]);
  progress('sync: comparing');
  const found = compareSounds(a, b);
  const names = path.basename(files[0]) + ' and ' + path.basename(files[1]);
  const measures = { stands_out: found.stands_out, likeness: found.likeness, runner_up: found.runner_up };
  if (found.refuse) {
    return { ok: false, command: 'sync', error: 'sync_refused', reason: found.refuse,
      say: 'I cannot tell how far apart ' + names + ' are: ' + found.why + '. I did not guess' + (found.hint ?? '; the offset has to be found by ear or by a clap.'),
      ...(found.loud_moments ? { loud_moments_s: found.loud_moments } : {}), ...measures };
  }
  const ms = value => Math.round(value * 1000);
  const offset = Math.round(found.offset * 10000) / 10000;
  const compared = found.overlap[1] - found.overlap[0];
  const apart = found.offset_at_end - found.offset_at_start;
  const drifting = Math.abs(apart) >= 0.02;
  const sure = found.stands_out >= 12 && found.runner_up <= 0.5 ? 'sure' : 'fairly sure';
  const apartText = Math.abs(offset) < 120 ? Math.round(Math.abs(offset) * 100) / 100 + ' s' : lengthText(Math.abs(offset));
  let say = path.basename(files[1]) + ' was started ' + apartText + (offset >= 0 ? ' before ' : ' after ') + path.basename(files[0]) + ': the offset is ' + offset + '. ' +
    'I am ' + sure + ': the two were compared over ' + lengthText(compared) + ' in ' + plural(found.stretches, 'place') +
    (found.to_the_sample ? ', to the sample' : ', to a few milliseconds') + '.';
  if (drifting) {
    say += ' The two devices drift apart by ' + Math.abs(ms(apart)) + ' ms over that time (' + Math.abs(ms(found.drift_per_hour)) + ' ms an hour): the offset fits the middle; for pieces near the start use ' +
      round4(found.offset_at_start) + ', near the end ' + round4(found.offset_at_end) + '.';
  } else if (compared >= 600) say += ' They do not drift apart (' + Math.abs(ms(apart)) + ' ms over that time).';
  return { ok: true, command: 'sync', say, offset, sure,
    instruction: { sound: { file: named[1], ...(other.track > 1 ? { track: other.track } : {}), offsets: { [named[0]]: offset } } },
    offset_at_start: round4(found.offset_at_start), offset_at_end: round4(found.offset_at_end), drift_ms: ms(apart), drift_ms_per_hour: ms(found.drift_per_hour),
    drifting, compared_from_s: round6(found.overlap[0]), compared_to_s: round6(found.overlap[1]), places: found.stretches, to_the_sample: found.to_the_sample,
    picture_track: one.track, sound_track: other.track, ...measures,
    note: 'offset is the time in the sound file at which the picture file starts. The names in "instruction" are as you wrote them: they must be the same as in the pieces, relative to the instruction file.' };
}
const round4 = value => Math.round(value * 10000) / 10000;

// ---- the command line

const HELP = `media.mjs ${VERSION}: look at recordings, take sound out, join sound, find the offset of a recorder, assemble a video.
Works on this computer only. Needs FFmpeg (found in ~/.laicut/bin, then in the usual places).

  node media.mjs check FILE... [--deep]
  node media.mjs sound FILE [--track N | --language CODE] [--from TIME] [--to TIME] [--out FILE.wav] [--original]
  node media.mjs join --out RESULT.wav FILE [--from TIME] [--to TIME] [--track N] FILE ... [--fade SECONDS]
  node media.mjs sync PICTURE_FILE SOUND_FILE [--track N] [--sound-track N]
  node media.mjs assemble INSTRUCTION.json [--check] [--out FILE] [--encoder auto|x264|videotoolbox|nvenc|qsv|amf]
                [--accept-damaged] [--no-cache]
  node media.mjs cache [clear]
  node media.mjs version

WHAT COMES BACK
  Standard output: one JSON document. "ok" is true or false. "say" is one plain sentence for the
  person; pass it on. On failure: "error" (a code such as file_missing, instruction_invalid,
  output_exists, disk_full, source_damaged, source_changed, stopped) and, for an instruction,
  "errors": a list of {where, message} with every mistake found. "warnings" is a list of things
  the person must hear even when ok is true. Standard error: progress, one line a second.
  Exit code: 0 done, 1 failed, 2 wrong command line, 130 stopped.

WHAT IS PROMISED
  Recordings are only read, never changed. An existing file is never replaced unless --overwrite
  is given. The result is made under a temporary name in the folder it will live in, read back and
  checked (every frame, the length of sound and picture), and only then given its name. A few
  frames of every encoded piece are compared with the recording, and the loudness of the result's
  sound with what was put in, so an encoder that writes black or silence does not pass.
  A recording that is cut off, damaged where a piece lies, or changed during the work stops the
  work with a sentence that says where; a frozen picture or silence is never passed off as the
  recording. Stopping the command (Ctrl-C) leaves nothing behind; when the command is killed
  outright, a small helper process stops its FFmpeg and removes its temporary files within seconds,
  and the next run in the same folder removes whatever is still there. FFmpeg may read local files only.

TIMES
  A number of seconds (75.4), or text: "75.4", "1:15.4", "00:01:15.400", or with a frame number
  "00:01:15:10" (";" before the frames for drop-frame at 29.97 and 59.94). Time 0 is the start of
  the file; a frame number counts frames of that file from its first frame, not camera timecode.
  Transcripts made from a "sound" WAV use the same clock.

check FILE...
  For each file: length, frame rate and whether it is constant, the size as shown (after rotation),
  sound tracks with language and channels, "usable", "problems" (why not) and "notes" (what will
  happen to it: variable frame rate, HDR, rotation, late sound). Run it before promising anything.
  A copy that was cut off is found at once ("content_ends_at_s"). Damage in the middle of a file
  is found only by reading all of it: --deep does that (as long as playing the file fast), and it
  is found in any case when a piece that lies on it is made.

sound FILE
  The sound of a recording as WAV: same sample rate and channels, 16-bit when the recording is
  16-bit, else 24-bit. Second 0 of the WAV is second 0 of the recording (or --from), also when the
  sound track starts late. --track N (from 1) or --language rus chooses a track; without a choice
  track 1 is taken and "say" tells so. --original copies the track undecoded (.m4a, .mp3, ...).
  Without --out the result goes next to the recording: NAME.sound.wav.

join --out RESULT.wav FILE [--from TIME] [--to TIME] [--track N] FILE ...
  Pieces of sound, one after another, into one WAV. --from, --to and --track belong to the file
  before them. A file name that begins with "-": write --file NAME. For more, use assemble.

sync PICTURE_FILE SOUND_FILE
  Finds the offset for "sound.offsets": how far a separate recorder (or a second camera) is from
  the camera, by comparing the sound of the two. "offset" is the number; "instruction" is the
  "sound" object ready to put into an instruction; "say" tells how sure it is. Long recordings
  are compared in up to nine places, and "drift_ms" tells how far the two devices run apart
  between the first and the last. It refuses rather than guesses ("error": "sync_refused", with
  "reason": silence, steady_noise, one_loud_moment, no_match, ambiguous, inconsistent, too_short):
  then the offset has to come from the person. With one_loud_moment (a lone clap in an even
  room) "loud_moments_s" tells where the claps are, and "say" what the offset is if they are the
  same clap. --track and --sound-track choose the sound tracks (from 1).

assemble INSTRUCTION.json
  --check     read the instruction and every file it names, report, make nothing
  --out FILE  write the result here instead of the instruction's "output"
  --encoder   auto (default): the computer's own encoder when a one-second trial proves it,
              otherwise libx264. If the computer's encoder fails later, everything is made again
              with libx264 and the answer says so in "fallback".
  --jobs N    encode N pieces at once (1 to 4; default 1)
  --quick-check  skip decoding the whole result in the final check (frame times are still read)
  --temp DIR  make the pieces in DIR and keep none of them for later runs
  --no-cache  keep nothing between runs and use nothing kept
  --accept-damaged  make the result also when a recording is cut off or cannot be read where a
              piece lies: the picture stands still or the sound is silent there, "warnings" names
              each place, and such a piece is never kept. Only when the person asks for it.

KEPT PIECES (the cache)
  So that a changed instruction is ready quickly, assemble keeps the encoded pieces of a video in
  ~/.laicut/cache/media, a folder of the user that others cannot read, never beside the recordings.
  A piece is used again only when its recording (size, time of change, part of its content), its
  times, size, frame rate, quality, encoder, FFmpeg and media.mjs are all the same; a kept piece
  that is damaged is noticed (SHA-256) and made again. Only a piece that passed its own checks
  (its recording read cleanly and unchanged, its frames compared with the recording) is kept.
  Changing the order, the fades or the separate sound does not encode the picture again. The
  result is checked as strictly as ever.
  These are pieces of the person's recordings. A piece goes when it was not used for 14 days,
  or when the folder passes 10 GB (less when the disk is nearly full).
  "cache" tells what is there; "cache clear" removes it all; --no-cache keeps nothing.
  The answer of assemble tells in "kept_pieces" how many pieces were used again.

THE INSTRUCTION (version 1)
  {
    "version": 1,                      required, always 1
    "output": "cut.mp4",               required; .mp4 = picture and sound, .wav = sound only
    "pieces": [                        required; 1 to ${MAX_PIECES}, played in this order
      { "file": "interview.mp4", "start": 12.5, "end": "00:01:03.200" },
      { "file": "interview.mp4", "start": 95, "end": 110.04, "track": 2 },
      { "file": "b-roll.mov", "start": 3, "end": 8, "silent": true }
    ],
    "size": "1920x1080",               optional; default: the first piece as it is shown
    "fps": 25,                         optional; 25, 29.97, "30000/1001"...; default: the first piece
    "fade": 0.01,                      optional; seconds of sound fade at both ends of every piece; 0 = none
    "quality": "normal",               optional; "small", "normal" or "high"
    "sound": {                         optional; a separate sound recording laid under the picture
      "file": "recorder.wav",
      "track": 1,
      "offsets": { "interview.mp4": 12.48 }
    }
  }
  Paths are relative to the folder of the instruction file (absolute paths work too; "~" does not).
  An unknown field, a missing file or a range outside the file is an error, and nothing is made.
  piece.track   which sound track of the file (from 1; default 1)
  piece.silent  true: this piece has no sound
  sound.offsets for each picture file: the time in the sound file at which that picture file starts.
                offset = (time of a clap in the sound file) - (time of the same clap in the picture file).
                Positive when the recorder was started first. Pieces of files not listed keep their own sound.

WHAT IS DECIDED FOR YOU
  Frames: a piece starts and ends on a frame of its file (times are moved to the nearest one) and
    lasts a whole number of result frames; its sound is cut to exactly the same length, so sound
    and picture cannot drift apart however many pieces follow. "result.pieces" tells the times used.
  Frame rate: other rates and variable rates are brought to the result's rate by repeating or
    leaving out frames; speed and length do not change. Every frame of the result shows the frame
    of the recording that is on screen at that moment, never one from before or after the piece.
  Size: a piece of another shape is fitted inside the result with black bars, never stretched or
    cropped. Rotated phone video is turned upright.
  Colour: the result is always H.264, 8-bit 4:2:0, BT.709 SDR. HDR (PQ, HLG, Dolby Vision 8) is
    brought down to SDR (slow); if this FFmpeg cannot do that, or the file is Dolby Vision
    profile 5, the instruction is refused. Nothing comes out HDR.
  Sound: MP4 gets AAC stereo 48 kHz 192 kb/s. WAV keeps the sample rate when all pieces share one.
    Sound that by the file's own index starts late or ends early is filled with silence
    ("warnings" says so when it is more than a tenth of a second); sound that is missing
    without the index saying so is damage, see above.
`;

function parseArguments(argv) {
  const flags = new Set(['accept-damaged', 'deep', 'no-cache', 'overwrite', 'check', 'original', 'quick-check', 'quiet', 'help']);
  const valued = new Set(['sound-track', 'out', 'track', 'language', 'from', 'to', 'encoder', 'jobs', 'temp', 'fade', 'file']);
  const options = {}, files = [], items = [];
  let literal = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!literal && arg === '--') { literal = true; continue; }
    if (!literal && arg.startsWith('--')) {
      const equals = arg.indexOf('=');
      const name = arg.slice(2, equals < 0 ? undefined : equals);
      if (flags.has(name) && equals < 0) { options[name] = true; continue; }
      if (!valued.has(name)) throw new Fail('usage', 'There is no option --' + name + '. See node media.mjs --help.');
      const value = equals < 0 ? argv[++i] : arg.slice(equals + 1);
      if (value === undefined) throw new Fail('usage', 'The option --' + name + ' needs a value.');
      if (name === 'file') { files.push(value); items.push({ file: value }); continue; }
      if (['from', 'to', 'track'].includes(name)) { if (items.length) items[items.length - 1][name] = value; else options.before_first ??= name; }
      options[name] = value;
      continue;
    }
    if (!literal && arg === '-h') { options.help = true; continue; }
    if (!literal && arg.startsWith('-') && arg.length > 1) {
      throw new Fail('usage', 'There is no option ' + arg + '. If it is a file whose name begins with "-", write --file ' + arg + ' .');
    }
    files.push(arg); items.push({ file: arg });
  }
  return { options, files, items };
}

function emit(document) {
  let text = JSON.stringify(document, null, 2);
  // A Windows console may read the output in another alphabet than it was written in; plain letters arrive whole.
  if (windows) text = text.replace(/[\u0080-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  process.stdout.write(text + '\n');
}

function stop(signal) {
  if (stopping) return;
  stopping = true;
  for (const child of children) { try { child.kill('SIGKILL'); } catch { /* it has ended */ } }
  // The folders are removed when the programs have let go of their files.
  const finish = () => {
    for (const folder of [...workFolders]) discardSync(folder);
    discardTemporaryFiles();
    discardMadeFolders();
    tellGuard('by', 1);
    emit({ ok: false, error: 'stopped', say: 'Stopped. Nothing was made and nothing was left behind.', signal });
    process.exit(130);
  };
  const wait = () => children.size ? setTimeout(wait, 20) : finish();
  setTimeout(finish, 3000).unref();
  wait();
}

async function main(argv) {
  let command = argv[0];
  if (command === '--guard') return guardMain().then(() => new Promise(() => {}));
  try {
    if (!command || command === '--help' || command === '-h' || command === 'help') { process.stdout.write(HELP); return 0; }
    const { options, files, items } = parseArguments(argv.slice(1));
    if (options.help) { process.stdout.write(HELP); return 0; }
    quiet = Boolean(options.quiet);
    let result;
    if (command === 'version' || command === '--version') {
      let ffmpeg = null;
      try { ffmpeg = await aboutFfmpeg(); } catch { /* reported as missing */ }
      result = { ok: true, command: 'version', say: 'media.mjs ' + VERSION + (ffmpeg ? ' with FFmpeg ' + ffmpeg.version : '; FFmpeg was not found') + '.',
        version: VERSION, instruction_version: FORMAT_VERSION, node: process.version,
        ffmpeg: ffmpeg ? { version: ffmpeg.version, path: findTool('ffmpeg'), encoders: ffmpeg.encoders, hdr_to_sdr: ffmpeg.tonemap } : null };
    } else if (command === 'check') result = await commandCheck(files, options);
    else if (command === 'sound') result = await commandSound(files, options);
    else if (command === 'join') result = await commandJoin(items, options);
    else if (command === 'sync') result = await commandSync(files, options);
    else if (command === 'cache') result = await commandCache(files);
    else if (command === 'assemble') result = await commandAssemble(files, options);
    else throw new Fail('usage', 'There is no command "' + command + '". The commands are check, sound, join, sync, assemble, cache. See node media.mjs --help.');
    tellGuard('by', 1);
    emit(result);
    return result.ok ? 0 : 1;
  } catch (error) {
    if (stopping) return new Promise(() => {}); // the stop handler ends the process
    for (const folder of [...workFolders]) discardSync(folder);
    discardTemporaryFiles();
    discardMadeFolders();
    tellGuard('by', 1);
    if (error instanceof Fail) {
      emit({ ok: false, command, error: error.code, say: error.message, ...error.extra });
      return error.code === 'usage' ? 2 : 1;
    }
    const full = error?.code === 'ENOSPC';
    emit({ ok: false, command, error: full ? 'disk_full' : 'unexpected',
      say: full ? 'The disk is full: there was not enough room to finish. Nothing was left behind.'
        : error?.code && error?.path ? 'I could not work with ' + error.path + ': ' + reason(error) + '. Nothing was made and nothing was left behind.'
          : 'Something unexpected went wrong inside media.mjs (' + String(error?.message ?? error).split('\n')[0].slice(0, 200) + '). Nothing was made and nothing was left behind. This is a fault of the program, not of your files.',
      ...(full ? {} : { detail: String(error?.stack ?? error).slice(0, 2000) }) });
    return 1;
  }
}

const invoked = process.argv[1] && (() => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (invoked) {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) { try { process.on(signal, () => stop(signal)); } catch { /* not on this system */ } }
  main(process.argv.slice(2)).then(code => { process.exitCode = code; });
}
