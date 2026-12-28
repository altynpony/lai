// A look at an original, before anything is sent: can the finished video be
// made from it on this computer?
//
// The answer belongs to the render driver: its checkOriginal(file) reads the
// file as the render will and says usable or not. So a limit that the driver
// drops is dropped here in the same build, and there is one source. The words
// for the owner are ours: the header of the file usually names the reason
// (whyNotRenderable below); when it does not, the driver's refusal is put into
// plain words. A build without the driver answers from the header alone.
import { spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import path from 'node:path';
import { findMediaTool, mediaToolEnv, neutralDirectory } from './media-tools.mjs';

// THE QUICK CHECK PLUGS IN HERE. When the driver exports checkOriginalQuick(file) with the same answer as
// checkOriginal ({ usable: true } or { usable: false, reason }) but from a look of a second or two, it is used
// and the notice about reading the whole file is not printed. It may also answer { usable: null }: it cannot
// tell quickly. Then the header decides what is said now, and the strict check is the one the render makes.
let checkOriginal = null, quick = false;
try {
  const driver = await import('./render-driver.mjs');
  if (typeof driver.checkOriginalQuick === 'function') { checkOriginal = driver.checkOriginalQuick; quick = true; }
  else if (typeof driver.checkOriginal === 'function') checkOriginal = driver.checkOriginal;
}
catch { /* this build has no driver: scripts/finished-video.mjs says so */ }
/** What ffprobe is asked for; the driver's own list is given the same. */
export const headerFields = 'format=format_name,start_time:stream=codec_type,codec_name,r_frame_rate,avg_frame_rate,start_time:stream_disposition=attached_pic';

const rate = value => { const [a, b = '1'] = String(value ?? '').split('/'); const n = Number(a) / Number(b); return Number.isFinite(n) && n > 0 ? n : null; };

/** Why the header of a file rules out the render on this computer. An empty list: nothing does. */
export function whyNotRenderable(info, fileName) {
  const why = [];
  const streams = info?.streams ?? [];
  const videos = streams.filter(s => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const audio = streams.filter(s => s.codec_type === 'audio');
  if (!videos.length) return why;
  if (!['.mov', '.mp4', '.m4v'].includes(path.extname(fileName).toLowerCase()) || !/mov|mp4/.test(String(info.format?.format_name ?? ''))) why.push('the file is not MOV or MP4');
  if (videos.length !== 1) why.push('it has more than one video stream');
  else {
    if (!['h264', 'hevc'].includes(videos[0].codec_name)) why.push('the video is ' + (videos[0].codec_name ?? 'of an unknown kind') + ', not H.264 or HEVC');
    const r = rate(videos[0].r_frame_rate), average = rate(videos[0].avg_frame_rate);
    if (r && average && Math.abs(r - average) / r > 0.002) why.push('the frame rate is variable (' + average.toFixed(2) + ' on average, ' + r.toFixed(2) + ' nominal)');
  }
  if (audio.length > 1) why.push('it has more than one sound stream');
  else if (audio.length && !['aac', 'pcm_s16le', 'pcm_s24le', 'pcm_s32le'].includes(audio[0].codec_name)) why.push('the sound is ' + audio[0].codec_name + ', not AAC or PCM');
  // Picture and sound have to start together, at zero.
  const late = [info.format, ...videos, ...audio].map(item => Number(item?.start_time ?? 0)).filter(start => Number.isFinite(start) && Math.abs(start) > 0.001);
  // In another container the times mean something else, and the container is already the reason.
  if (late.length && !why.includes('the file is not MOV or MP4')) why.push('the picture or the sound starts ' + Math.max(...late.map(Math.abs)).toFixed(2) + ' s late in the file');
  return why;
}

// The driver's refusals at the look, in the words an owner understands. A sentence that is not known here is the
// driver's own: its sentences are written for the owner and name no file.
function plainRefusal(reason) {
  const text = String(reason ?? '');
  if (/frame timing|frame timestamp/i.test(text)) return 'its frame times could not be verified';
  if (/cannot be opened as a regular local file|regular local files/i.test(text)) return 'it is not a plain file on this computer (a link, a folder, or it cannot be opened)';
  if (/one video stream/i.test(text)) return 'it has more than one picture track';
  if (/self-contained/i.test(text)) return 'the file is not a MOV or MP4';
  if (/no picture/i.test(text)) return 'it has no picture';
  if (/reads H\.264/i.test(text)) return 'the picture or the sound is of a kind the render program does not read (it reads H.264, HEVC, ProRes and DNxHD/DNxHR video with AAC, PCM, ALAC or MP3 sound)';
  if (/duration or video geometry/i.test(text)) return 'its length or picture size is outside what the render program takes';
  if (/cannot bring HDR down/i.test(text)) return 'it is HDR video, and the FFmpeg on this computer cannot bring HDR down to ordinary video';
  return text ? text.replace(/\.$/, '').replace(/^[A-Z]/, first => first.toLowerCase()) : 'the render program does not accept this file';
}

function header(original) {
  try {
    const result = spawnSync(findMediaTool('ffprobe'), ['-v', 'error', '-show_entries',
      headerFields, '-of', 'json', original],
      { cwd: neutralDirectory(), env: mediaToolEnv(), encoding: 'utf8', timeout: 20000, maxBuffer: 1024 * 1024, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    return result.status === 0 ? whyNotRenderable(JSON.parse(result.stdout), original) : null;
  } catch { return null; }
}

/**
 * { local_render: 'possible' } or { local_render: 'not_possible', local_render_why: [...] }; {} when it cannot be told.
 * With 'possible' there may be: `shown` (width and height as the picture is shown, so an upright phone video is upright),
 * `working_copy` (why the render first makes a private copy of the whole recording) with `working_copy_bytes` (the room
 * it needs), and `local_render_checked` ('quick': a look of a second; 'at_render': even that could not tell).
 */
export async function renderFit(original) {
  // Without a driver, and only then, the header of the file answers.
  if (!checkOriginal) {
    const seen = header(original);
    return seen === null ? {} : seen.length ? { local_render: 'not_possible', local_render_why: seen } : { local_render: 'possible' };
  }
  if (!quick) {
    // The whole file is read once, as the render will read it. Say so before it starts.
    let size = 0;
    try { size = statSync(original).size; } catch { /* the check says what is wrong */ }
    if (size > Number(process.env.LAICUT_NOTICE_BYTES ?? 500e6)) process.stderr.write('Laicut: reading ' + path.basename(original) + ' (' + (size / 1e9).toFixed(1) + ' GB) once, to see whether the finished video can be made from it on this computer. About ' + Math.max(1, Math.round(size / 6e9)) + ' min; nothing is sent.\n');
  }
  let answer;
  try { answer = await checkOriginal(original); } catch { return {}; }
  if (answer?.usable === true) {
    const copy = Array.isArray(answer.working_copy) ? answer.working_copy.filter(item => typeof item === 'string') : [];
    return { local_render: 'possible',
      ...(answer.facts?.width && answer.facts?.height ? { shown: { width: answer.facts.width, height: answer.facts.height } } : {}),
      ...(copy.length ? { working_copy: copy, ...(Number.isFinite(answer.working_copy_bytes) ? { working_copy_bytes: answer.working_copy_bytes } : {}) } : {}),
      ...(quick ? { local_render_checked: 'quick' } : {}) };
  }
  if (answer?.usable === false) return { local_render: 'not_possible', local_render_why: [plainRefusal(answer.reason)] };
  // It could not be told quickly: go on, and say where the strict check is made.
  return { local_render: 'possible', local_render_checked: 'at_render',
    local_render_note: 'A quick look could not tell. The strict check of this file is made when the video is rendered.' };
}
