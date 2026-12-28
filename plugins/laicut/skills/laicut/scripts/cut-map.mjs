// Where each piece of the recordings stands in the finished file. Laicut lengthens the edges of a clip to whole
// frames when it compiles a cut, so the finished file is longer than the sum of the clips, and every time in it
// has to come from the compiled plan, never from the clip list. This reads the plan (the same one the render
// executes) and gives the map; render keeps it beside the video, and subtitles and the larger video use it.
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const number = text => Number(text);
const round = value => Math.round(value * 1e6) / 1e6;

const unreadable = () => new Error('The compiled plan of this cut cannot be read for its times.');

/**
 * { duration_s, fps, width, height, pieces: [{ source_id, source_start_s, source_end_s, at_s, length_s,
 *   fade_in_s?, fade_out_s?, sound_start_s?, sound_end_s?, sound_at_s? }] }
 * A piece that is cross-faded with its neighbour overlaps it by fade_in_s (or fade_out_s): both are seen and heard there.
 */
export function mapOfPlan(plan) {
  const inputs = plan?.inputs, graph = String(plan?.filter_graph ?? ''), fps = plan?.output?.fps;
  if (!Array.isArray(inputs) || !inputs.length || !(fps > 0)) throw unreadable();
  const labels = text => [...text.matchAll(/\[([^\]]+)\]/g)].map(found => found[1]);
  const pieces = [], streams = new Map();
  for (const statement of graph.split(';')) {
    const parts = /^((?:\[[^\]]+\])+)([^\[]*)((?:\[[^\]]+\])*)$/.exec(statement.trim());
    if (!parts) continue;
    const ins = labels(parts[1]), outs = labels(parts[3]), body = parts[2];
    const own = /^(\d+):([va]):0$/.exec(ins[0]);
    if (own && ins.length === 1) {
      const index = number(own[1]), input = inputs[index];
      if (!input || !Number.isFinite(input.inpoint_s) || typeof input.source_id !== 'string') throw unreadable();
      const piece = pieces[index] ??= { source_id: input.source_id };
      if (own[2] === 'v') {
        const shown = /^trim=start=([\d.]+):end=([\d.]+)/.exec(body), frames = /trim=end_frame=(\d+)/.exec(body);
        if (!frames && !Number.isFinite(input.duration_s)) throw unreadable();
        const length = frames ? number(frames[1]) / fps : input.duration_s, from = input.inpoint_s + (shown ? number(shown[1]) : 0);
        Object.assign(piece, { source_start_s: round(from), source_end_s: round(from + length), length_s: round(length) });
        for (const out of outs) streams.set(out, { list: [{ index, at: 0 }], length });
      } else {
        const heard = /^atrim=start=([\d.]+):end=([\d.]+)/.exec(body), late = /adelay=([\d.]+)/.exec(body);
        if (heard) Object.assign(piece, { sound_start_s: round(input.inpoint_s + number(heard[1])), sound_end_s: round(input.inpoint_s + number(heard[2])), sound_late_s: late ? number(late[1]) / 1000 : 0 });
      }
      continue;
    }
    if (!ins.length || !ins.every(label => streams.has(label))) continue; // the sound is joined like the picture
    const joined = ins.map(label => streams.get(label));
    let made;
    if (/^concat=/.test(body)) {
      let at = 0; made = { list: [], length: 0 };
      for (const part of joined) { made.list.push(...part.list.map(item => ({ ...item, at: item.at + at }))); at += part.length; }
      made.length = at;
    } else if (/^xfade=/.test(body) && joined.length === 2) {
      const fade = /duration=([\d.]+)/.exec(body), offset = /offset=([\d.]+)/.exec(body);
      if (!fade || !offset) throw unreadable();
      const [a, b] = joined, d = number(fade[1]), o = number(offset[1]);
      pieces[a.list.at(-1).index].fade_out_s = d; pieces[b.list[0].index].fade_in_s = d;
      made = { list: [...a.list, ...b.list.map(item => ({ ...item, at: item.at + o }))], length: o + b.length };
    } else if (joined.length === 1 && /^(null|format|setsar|fps|settb|setpts)\b/.test(body)) made = joined[0];
    else throw unreadable();
    for (const out of outs) streams.set(out, made);
  }
  const out = streams.get('vout');
  if (!out || out.list.length !== inputs.length || new Set(out.list.map(item => item.index)).size !== inputs.length) throw unreadable();
  for (const item of out.list) {
    const piece = pieces[item.index];
    piece.at_s = round(item.at);
    if (piece.sound_start_s !== undefined) { piece.sound_at_s = round(item.at + piece.sound_late_s); delete piece.sound_late_s; }
  }
  const whole = plan.output?.duration_s;
  if (Number.isFinite(whole) && Math.abs(whole - out.length) > 1.5 / fps) throw unreadable();
  return { duration_s: round(Number.isFinite(whole) ? whole : out.length), fps, ...(plan.output?.width ? { width: plan.output.width, height: plan.output.height } : {}),
    pieces: out.list.map(item => pieces[item.index]) };
}

/** The ranges that subtitles reads: what is heard of each piece, and where it starts in the finished file. */
export const rangesOfMap = map => map.pieces.map(piece => {
  // Of a cross-fade, each piece keeps its half: a word is heard where its piece is the louder one.
  const lead = (piece.fade_in_s ?? 0) / 2, tail = (piece.fade_out_s ?? 0) / 2;
  const start = Math.max(piece.sound_start_s ?? piece.source_start_s, piece.source_start_s + lead), end = Math.min(piece.sound_end_s ?? piece.source_end_s, piece.source_end_s - tail);
  return { source_id: piece.source_id, start: round(start), end: round(Math.max(start, end)), at: round(piece.at_s + (start - piece.source_start_s)) };
});

export const mapFileOf = video => path.join(path.dirname(video), path.basename(video, path.extname(video)) + '.cut.json');

/** Keep the map beside the finished video. Returns its path, or undefined when it could not be written. */
export function keepMap(video, plan, extra = {}) {
  try {
    const file = mapFileOf(video);
    writeFileSync(file, JSON.stringify({ what: 'Where each piece of the recordings stands in ' + path.basename(video) + ', in seconds. Written by the Laicut plugin; subtitles --video reads it.',
      video: path.basename(video), size_bytes: statSync(video).size, ...extra, ...mapOfPlan(plan) }, null, 1) + '\n');
    return file;
  } catch { return undefined; }
}

/** The map kept beside a finished video. */
export function readMap(video) {
  const file = mapFileOf(video);
  if (!existsSync(video)) throw new Error('There is no such video: ' + video);
  if (!existsSync(file)) throw new Error('There is no cut map beside this video (' + path.basename(file) + '). render writes it; for a video made another way, give --draft or --selection instead.');
  let map;
  try { map = JSON.parse(readFileSync(file, 'utf8')); } catch { map = null; }
  if (!Array.isArray(map?.pieces) || !map.pieces.length) throw new Error('The cut map beside this video cannot be read: ' + file);
  if (map.size_bytes !== statSync(video).size) throw new Error('The cut map ' + path.basename(file) + ' belongs to another file than this video (the sizes differ). Render the cut again, or give --draft or --selection.');
  return map;
}

/**
 * The same cut larger than Laicut's plans go (1080p): the compiled ranges, put together by the media program of
 * this plugin from the originals. `compiled` gives { plan }; `originalOf` the file of a recording.
 */
export async function largeVideo({ compiled, originalOf, output, size, quality }) {
  if (!output || path.extname(output).toLowerCase() !== '.mp4') throw new Error('Supply the MP4 to make with --output.');
  if (size !== undefined && !/^\d{2,4}x\d{2,4}$/.test(size)) throw new Error('The size is WIDTHxHEIGHT, for example 3840x2160; at most 4096x2304.');
  const { plan } = await compiled();
  const map = mapOfPlan(plan);
  const target = path.resolve(output), instruction = path.join(path.dirname(target), path.basename(target, '.mp4') + '.assemble.json');
  if (existsSync(target)) throw new Error('This file exists already: ' + target + ' . Choose another name.');
  const pieces = [];
  // Where Laicut cross-fades two pieces, each keeps its half of the overlap, so the length stays the one of the plan.
  for (const piece of map.pieces) pieces.push({ file: await originalOf(piece.source_id), start: round(piece.source_start_s + (piece.fade_in_s ?? 0) / 2), end: round(piece.source_end_s - (piece.fade_out_s ?? 0) / 2) });
  writeFileSync(instruction, JSON.stringify({ version: 1, output: target, ...(size ? { size } : {}), fps: map.fps, ...(quality ? { quality } : {}), pieces }, null, 1) + '\n');
  const done = spawnSync(process.execPath, [fileURLToPath(new URL('./media.mjs', import.meta.url)), 'assemble', instruction], { encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] });
  let answer;
  try { answer = JSON.parse(done.stdout); } catch { answer = null; }
  if (!answer?.ok) {
    // Nothing was made, so the instruction written for it is not left beside the owner's files.
    try { rmSync(instruction, { force: true }); } catch { /* it stays; harmless */ }
    throw new Error('The larger video was not made. ' + (answer?.say ?? 'The media program gave no answer.'));
  }
  // The map of this file comes from what the media program reports that it used, not from the plan.
  const used = Array.isArray(answer.result?.pieces) && answer.result.pieces.length === pieces.length && answer.result.pieces.every(piece => Number.isFinite(piece.start_s) && Number.isFinite(piece.end_s) && Number.isFinite(piece.at_s));
  let cut_map;
  if (used) {
    try {
      const file = mapFileOf(target);
      writeFileSync(file, JSON.stringify({ what: 'Where each piece of the recordings stands in ' + path.basename(target) + ', in seconds. Written by the Laicut plugin; subtitles --video reads it.',
        video: path.basename(target), size_bytes: statSync(target).size, made_by: 'media assemble', duration_s: answer.result.length_s, fps: map.fps, width: answer.result.width, height: answer.result.height,
        pieces: answer.result.pieces.map((piece, index) => ({ source_id: map.pieces[index].source_id, source_start_s: piece.start_s, source_end_s: piece.end_s, at_s: piece.at_s, length_s: round(piece.end_s - piece.start_s) })) }, null, 1) + '\n');
      cut_map = file;
    } catch { cut_map = undefined; }
  }
  return { file: answer.file ?? target, made_by: 'media assemble', instruction, pieces: pieces.length, planned_s: map.duration_s, result: answer.result, ...(answer.warnings?.length ? { warnings: answer.warnings } : {}),
    ...(answer.decided ? { decided: answer.decided } : {}), encoder: answer.encoder, checked: answer.checked, ...(cut_map ? { cut_map } : {}), said: answer.say };
}
