import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { ownerOnly } from './platform.mjs';

export const indexName = 'frames-v4.bin';
const maxFrames = 12_000_000;
const blockFrames = 8192;

export function sourceTime(pts, clock) {
  const denominator = BigInt(clock.time_base_den);
  const numerator = BigInt(pts) * BigInt(clock.time_base_num) * 1_000_000n - BigInt(clock.source_start_us) * denominator;
  return Number(numerator) / Number(denominator * 1_000_000n);
}

// Exactly one signed native PTS per decoded presentation frame. Missing PTS
// cannot be reconstructed from a frame rate without destroying VFR identity.
export async function writeFrameIndex(directory, stream) {
  const file = await open(join(directory, indexName), 'wx', 0o600);
  const block = Buffer.alloc(blockFrames * 8);
  const hash = createHash('sha256');
  let count = 0, used = 0, previous = -Infinity;
  async function flush() {
    const bytes = block.subarray(0, used);
    hash.update(bytes);
    await file.writeFile(bytes);
    used = 0;
  }
  try {
    for await (const line of createInterface({ input: stream })) {
      if (!line.startsWith('frame|') && line !== 'frame') continue;
      const match = line.match(/(?:^|\|)pts=(-?\d+)(?:\||$)/);
      const pts = match ? Number(match[1]) : NaN;
      if (!Number.isSafeInteger(pts) || pts < previous || ++count > maxFrames) {
        throw new Error('The source has missing or unordered original presentation timestamps, or too many frames.');
      }
      block.writeBigInt64LE(BigInt(pts), used);
      used += 8;
      previous = pts;
      if (used === block.length) await flush();
    }
    if (!count) throw new Error('No source frames with native presentation timestamps.');
    if (used) await flush();
    await file.sync();
    return { frame_count: count, index_sha256: hash.digest('hex') };
  } finally { await file.close(); }
}

export async function openFrameIndex(directory, count, digest) {
  if (!Number.isInteger(count) || count <= 0 || count > maxFrames || !/^[a-f0-9]{64}$/.test(digest)) {
    throw new Error('Invalid private frame index metadata.');
  }
  const file = await open(join(directory, indexName), constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size !== count * 8 || !ownerOnly(info, join(directory, indexName)) ||
        (process.getuid && info.uid !== process.getuid())) throw new Error('Invalid private frame index.');
    const hash = createHash('sha256');
    for await (const chunk of file.createReadStream({ start: 0, autoClose: false })) hash.update(chunk);
    if (hash.digest('hex') !== digest) throw new Error('The original frame index changed.');
    let offset = -1, length = 0;
    const buffer = Buffer.alloc(blockFrames * 8);
    return {
      async ptsAt(frame) {
        if (!Number.isInteger(frame) || frame < 0 || frame >= count) throw new Error('Frame outside the original.');
        if (frame < offset || frame >= offset + length) {
          offset = Math.floor(frame / blockFrames) * blockFrames;
          length = Math.min(blockFrames, count - offset);
          let filled = 0;
          while (filled < length * 8) {
            const { bytesRead } = await file.read(buffer, filled, length * 8 - filled, offset * 8 + filled);
            if (!bytesRead) throw new Error('The original frame index is incomplete.');
            filled += bytesRead;
          }
        }
        return Number(buffer.readBigInt64LE((frame - offset) * 8));
      },
      close: () => file.close(),
    };
  } catch (error) { await file.close(); throw error; }
}

export async function firstAtOrAfter(index, start, end, pts) {
  while (start < end) {
    const middle = start + Math.floor((end - start) / 2);
    if (await index.ptsAt(middle) < pts) start = middle + 1;
    else end = middle;
  }
  return start;
}
