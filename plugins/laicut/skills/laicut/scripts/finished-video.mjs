// One fact, kept in one place: can this plugin make the finished video on
// this computer, now? Every text that speaks about the finished video asks
// here: doctor, --help, intake, the Editor links, the Script that was chosen.
//
// Four things have to be true: this build carries the render driver, the
// driver works on this system, FFmpeg and ffprobe are installed, and this is
// not Cowork (its machine is not the owner's computer).
import { spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { findMediaTool, mediaToolEnv, neutralDirectory } from './media-tools.mjs';
import { shortCommands } from './private-state.mjs';

// The systems on which the render driver of this build was confirmed to work.
export const renderSystems = ["darwin","linux","win32"];
const systemNames = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' };
export const driverFile = fileURLToPath(new URL('./render-driver.mjs', import.meta.url));

/** { possible: true } or { possible: false, why: 'a plain reason, for the owner' }. */
export function finishedVideoHere({ platform = process.platform, cowork = shortCommands(), driver = existsSync(driverFile), tool = findMediaTool } = {}) {
  const no = why => ({ possible: false, why });
  if (cowork) return no('Cowork runs on a machine of its own, which has neither your original files nor the programs for it');
  if (!driver) return no('this version of the plugin cannot make video files yet');
  if (!renderSystems.includes(platform)) return no('this version of the plugin cannot make video files on ' + (systemNames[platform] ?? 'this system') + ' yet');
  for (const name of ['ffmpeg', 'ffprobe']) {
    try { tool(name); } catch { return no('FFmpeg is not installed on this computer'); }
  }
  if (platform === 'win32') return { possible: true, trial: 'On Windows the finished video has been tried only in an imitation of Windows, not on a real Windows computer. Say so once before the first one, and that we want to hear what happens: https://github.com/altynpony/lai/issues' };
  return { possible: true };
}

/** One sentence about it, for the owner. */
export const finishedVideoSentence = (fact = finishedVideoHere()) => fact.possible
  ? 'The finished video is made on this computer from your original files, free.'
  : 'The finished video cannot be made here: ' + fact.why + '.';

/**
 * What a finished file is, read from the file itself, for the answer of `render`:
 * the facts an agent would otherwise look up with a program of its own.
 */
export function fileFacts(file) {
  try {
    const probe = spawnSync(findMediaTool('ffprobe'), ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height,avg_frame_rate,nb_frames,duration,sample_rate,channels', '-of', 'json', file],
      { cwd: neutralDirectory(), env: mediaToolEnv(), encoding: 'utf8', timeout: 20000, maxBuffer: 1024 * 1024, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const info = JSON.parse(probe.stdout), picture = info.streams.find(stream => stream.codec_type === 'video'), sound = info.streams.find(stream => stream.codec_type === 'audio');
    const [n, d = '1'] = String(picture?.avg_frame_rate ?? '').split('/');
    return { size_bytes: statSync(file).size, length_s: +Number(info.format.duration).toFixed(3),
      ...(picture ? { picture: { kind: picture.codec_name, width: picture.width, height: picture.height, frames_per_second: +(Number(n) / Number(d)).toFixed(3), frames: Number(picture.nb_frames) || undefined, length_s: +Number(picture.duration).toFixed(3) } } : {}),
      sound: sound ? { kind: sound.codec_name, sample_rate: Number(sound.sample_rate), channels: sound.channels, length_s: +Number(sound.duration).toFixed(3) } : null };
  } catch { return undefined; }
}
export const HOW_CHECKED = 'The render program made the file under a temporary name, read it back and compared it with the plan (the length, the picture and the sound) before it gave the file its name; a file that fails this is thrown away. file_facts is read from the finished file. There is nothing left to measure: ask the owner to watch it.';
