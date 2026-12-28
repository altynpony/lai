import { createHash, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdtemp, open, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ownerOnly, windows } from './platform.mjs';

const legacyName = /^audio-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.wav$/;
const generatedName = /^([\p{L}\p{N}][\p{L}\p{M}\p{N} ._()-]*) - Laicut [0-9a-f]{12}\.wav$/u;

const suffixLength = ' - Laicut 000000000000.wav'.length;

export function isPreparedAudioName(name) {
  if (typeof name !== 'string' || !name.endsWith('.wav') || name.length > 240 ||
      [...name].length > 120 || Buffer.byteLength(name) > 180 || name.normalize('NFC') !== name) return false;
  if (legacyName.test(name)) return true;
  const stem = name.match(generatedName)?.[1];
  return Boolean(stem && !stem.includes('..') && !stem.includes('  ') && /[\p{L}\p{M}\p{N})]$/u.test(stem));
}

export function preparedAudioStem(name) {
  return isPreparedAudioName(name) ? name.match(generatedName)?.[1] ?? null : null;
}

/** A file name as it appears in the name of its prepared sound, without the extension. */
export function recordingStem(original) {
  const basename = path.win32.basename(path.basename(original));
  const rawStem = basename.slice(0, basename.length - path.extname(basename).length);
  const cleaned = rawStem.normalize('NFC').replace(/[^\p{L}\p{M}\p{N} ._()-]+/gu, ' ')
    .replace(/\.{2,}/g, ' ').replace(/ +/g, ' ').replace(/^[^\p{L}\p{N}]+/u, '');
  let stem = '';
  let bytes = suffixLength;
  let codepoints = suffixLength;
  for (const character of cleaned) {
    bytes += Buffer.byteLength(character);
    if (++codepoints > 120 || bytes > 180) break;
    stem += character;
  }
  return stem.replace(/[^\p{L}\p{M}\p{N})]+$/u, '') || 'Recording';
}

export function makePreparedAudioName(original) {
  return recordingStem(original) + ' - Laicut ' + randomBytes(6).toString('hex') + '.wav';
}

export function previewAudioHeader(name) {
  if (!isPreparedAudioName(name)) throw new Error('Invalid prepared WAV name.');
  return legacyName.test(name) ? { 'X-Laicut-Audio': name } :
    { 'X-Laicut-Audio-UTF8': Buffer.from(name, 'utf8').toString('base64url') };
}

const maxPreparedBytes = 86400 * 32000 + 4096;

async function readHeader(file, length, position) {
  const buffer = Buffer.alloc(length);
  if ((await file.read(buffer, 0, length, position)).bytesRead !== length) throw new Error('Incomplete prepared WAV.');
  return buffer;
}

async function pcmRange(file, size, duration) {
  const riff = await readHeader(file, 12, 0);
  if (riff.toString('ascii', 0, 4) !== 'RIFF' || riff.toString('ascii', 8, 12) !== 'WAVE' ||
      riff.readUInt32LE(4) !== size - 8) throw new Error('Expected a complete prepared PCM WAV.');
  let fmt = false;
  let software = false;
  let pos = 12;
  while (pos <= 4088 && pos + 8 < size) {
    const chunk = await readHeader(file, 8, pos);
    const type = chunk.toString('ascii', 0, 4);
    const length = chunk.readUInt32LE(4);
    pos += 8;
    if (pos + length > size) break;
    if (type === 'fmt ' && !fmt && length === 16) {
      const header = await readHeader(file, length, pos);
      if (header.readUInt16LE(0) !== 1 || header.readUInt16LE(2) !== 1 || header.readUInt32LE(4) !== 16000 ||
          header.readUInt32LE(8) !== 32000 || header.readUInt16LE(12) !== 2 || header.readUInt16LE(14) !== 16) break;
      fmt = true;
    } else if (type === 'LIST' && fmt && !software && length >= 13 && length <= 80) {
      // FFmpeg can include its own short Lavf version. Reject user metadata or additional tracks.
      const field = await readHeader(file, length, pos);
      const labelSize = field.readUInt32LE(8);
      if (field.toString('ascii', 0, 8) !== 'INFOISFT' || 12 + labelSize + labelSize % 2 !== length ||
          !/^Lavf[0-9]+(?:\.[0-9]+){1,3}\0$/.test(field.toString('latin1', 12, 12 + labelSize))) break;
      software = true;
    } else if (type === 'data' && fmt && pos + length === size && length > 0 && length % 2 === 0 &&
               Number.isFinite(duration) && Math.abs(length / 32000 - duration) <= 0.001) {
      return pos;
    } else break;
    pos += length + length % 2;
  }
  throw new Error('The prepared WAV must contain one source-clock mono 16 kHz PCM track.');
}

// Snapshot an approved derivative before transferring bytes. The unlinked temp
// file has no pathname another process could replace while the request runs.
export async function inspectPreparedWav(name, duration, snapshot = false) {
  const file = await open(name, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let copy;
  let work;
  try {
    const info = await file.stat({ bigint: true });
    if (!info.isFile() || info.nlink !== 1n || !ownerOnly(info, name) || info.size < 44n ||
        info.size > BigInt(maxPreparedBytes) || (process.getuid && info.uid !== BigInt(process.getuid()))) {
      throw new Error('The prepared WAV must be a private, single-link file.');
    }
    const size = Number(info.size);
    const start = await pcmRange(file, size, duration);
    if (snapshot) {
      work = await mkdtemp(path.join(tmpdir(), 'laicut-wav-'));
      const destination = path.join(work, 'audio');
      copy = await open(destination, 'wx+', 0o600);
      await unlink(destination);
    }
    const sha = createHash('sha256'), md5 = createHash('md5'), pcm = createHash('sha256');
    let offset = 0;
    for await (const chunk of file.createReadStream({ start: 0, end: size - 1, autoClose: false })) {
      sha.update(chunk);
      md5.update(chunk);
      if (offset + chunk.length > start) pcm.update(chunk.subarray(Math.max(0, start - offset)));
      if (copy) await copy.writeFile(chunk);
      offset += chunk.length;
    }
    const after = await file.stat({ bigint: true });
    if (offset !== size || info.size !== after.size || info.mtimeNs !== after.mtimeNs || info.ctimeNs !== after.ctimeNs) {
      throw new Error('The prepared WAV changed while it was being verified.');
    }
    const verified = { size_bytes: size, duration_s: (size - start) / 32000, sha256: sha.digest('hex'),
      md5: md5.digest('hex'), pcm_sha256: pcm.digest('hex'), file: copy };
    copy = undefined;
    return verified;
  } finally {
    await file.close();
    if (copy) await copy.close();
    if (work) await rm(work, { recursive: true, force: true }).catch(error => { if (!windows) throw error; });
  }
}
