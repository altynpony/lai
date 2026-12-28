// Subtitles from the evidence layer, on this computer: for a whole recording,
// or for a cut (a plan file, or the Script the owner chose) with the times of
// the cut. SRT and WebVTT. At most two lines of about 42 characters, broken at
// sense and at pauses, never overlapping. Nothing is sent anywhere.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadTranscripts } from './results-folder.mjs';

const LINE = 42, CUE_S = 7, SHORTEST_S = 1, PAUSE_S = 0.7, UNSURE = 0.5, GAP_S = 0.04;
const timed = word => Number.isFinite(word?.start) && Number.isFinite(word?.end);
const bare = text => String(text ?? '').toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
const small = /^(и|а|но|в|на|с|у|к|о|из|за|по|не|что|как|the|a|an|of|to|in|on|and|or|but|for|at|by|і|у|з|на|да|не|што|як)$/iu;

/** Two lines, each within LINE, broken where a reader would: after punctuation, not after a small word, near the middle. */
export function twoLines(text) {
  if (text.length <= LINE) return text;
  const words = text.split(' ');
  let best = null;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(' '), b = words.slice(i).join(' ');
    if (a.length > LINE || b.length > LINE) continue;
    const cost = Math.abs(a.length - b.length) - (/[,.;:!?…—–]$/u.test(a) ? 12 : 0) + (small.test(bare(words[i - 1])) ? 10 : 0);
    if (!best || cost < best.cost) best = { cost, text: a + '\n' + b };
  }
  return best ? best.text : text;
}
const fits = text => text.length <= LINE || twoLines(text).includes('\n');

/** The owner's corrections: [{ from, to }] or { from: to }. A `from` is a word or a few words in a row, as recognised. */
export function readFixes(value) {
  const list = Array.isArray(value) ? value : Object.entries(value ?? {}).map(([from, to]) => ({ from, to }));
  return list.map(item => {
    if (typeof item?.from !== 'string' || typeof item?.to !== 'string' || !bare(item.from)) throw new Error('The list of corrections needs entries with "from" and "to".');
    return { from: item.from, to: item.to.replace(/\s+/gu, ' ').trim(), parts: item.from.trim().split(/\s+/u).map(bare).filter(Boolean), used: 0 };
  });
}
// Replaces in a list of words; the punctuation around the passage stays.
function applyFixes(words, fixes) {
  for (const fix of fixes) {
    for (let i = 0; i + fix.parts.length <= words.length; i++) {
      if (!fix.parts.every((part, n) => bare(words[i + n].text) === part)) continue;
      const first = words[i], last = words[i + fix.parts.length - 1];
      const lead = /^[^\p{L}\p{N}]*/u.exec(first.text)[0], tail = /[^\p{L}\p{N}]*$/u.exec(last.text)[0];
      first.text = lead + fix.to + tail; first.end = last.end; first.fixed = true;
      words.splice(i + 1, fix.parts.length - 1);
      fix.used++;
    }
  }
}

/** The ranges of a cut, in order: from a plan file ({ clips }) or a saved Script ({ montage_program: { timeline } }). */
export function rangesOf(cut) {
  const clips = cut?.clips ?? cut?.montage_program?.timeline ?? cut?.instructions?.montage_program?.timeline;
  if (!Array.isArray(clips) || !clips.length) throw new Error('This file is neither a draft plan nor a saved Script.');
  const ranges = [];
  for (const clip of clips) {
    if (!Number.isFinite(clip?.start_s) || !Number.isFinite(clip?.end_s) || typeof clip.source_id !== 'string') {
      throw new Error('A clip of this cut has no times in seconds. For a plan made of frame numbers, use the Script the owner chose.');
    }
    let at = clip.start_s;
    const cuts = (clip.manual_intervals ?? []).filter(cut => cut.kind === 'cut').sort((a, b) => a.start_s - b.start_s);
    for (const cut of cuts) {
      if (cut.start_s > at) ranges.push({ source_id: clip.source_id, start: at, end: cut.start_s });
      at = Math.max(at, cut.end_s);
    }
    if (clip.end_s > at) ranges.push({ source_id: clip.source_id, start: at, end: clip.end_s });
  }
  return ranges;
}

// The words of a transcript as a flat list with the speaker of each.
function wordsOf(transcript) {
  const all = [];
  for (const segment of transcript.segments ?? []) {
    const list = (segment.words ?? []).some(timed) ? segment.words : [{ word: segment.text, start: segment.start, end: segment.end }];
    for (const word of list) {
      const text = String(word.word ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/gu, ' ').trim();
      if (text && timed(word)) all.push({ text, start: word.start, end: Math.max(word.end, word.start), speaker: word.speaker ?? segment.speaker ?? '', confidence: word.confidence });
    }
  }
  return all;
}

/**
 * The cues. `transcripts` is a Map of source_id to a saved transcript.json; `ranges` is null for a whole
 * recording (then `source` names it). Returns { cues, unsure, duration_s }.
 */
export function buildCues({ transcripts, ranges, source, fixes = [] }) {
  const pieces = ranges ?? [{ source_id: source, start: 0, end: Infinity }];
  const words = [];
  let offset = 0;
  pieces.forEach((range, piece) => {
    const transcript = transcripts.get(range.source_id);
    if (!transcript) throw new Error('There is no saved transcript of ' + range.source_id + ' in the results folder. Run results for this project first.');
    // With the compiled plan each piece says where it stands in the finished file (`at`); without it the pieces follow one another.
    const base = Number.isFinite(range.at) ? range.at : offset;
    for (const word of wordsOf(transcript)) {
      const middle = (word.start + word.end) / 2;
      if (middle < range.start || middle >= range.end) continue;
      words.push({ ...word, piece, source_id: range.source_id, source_start: word.start,
        start: Math.max(word.start, range.start) - range.start + base, end: Math.min(word.end, range.end) - range.start + base });
    }
    if (Number.isFinite(range.end)) offset = base + range.end - range.start;
  });
  applyFixes(words, fixes);
  // 1. Hard breaks: a join of the cut, another speaker, a pause. 2. Inside a run, sentences. 3. A sentence that is too
  // long for one caption is halved where a reader would halve it (after a comma, not after a small word, near the
  // middle), and so on; sentences that are short enough share a caption. No caption is left with a single stray word
  // when its neighbours can take it.
  const text = list => list.map(word => word.text).join(' ');
  const ok = list => fits(text(list)) && list.at(-1).end - list[0].start <= CUE_S;
  const halve = list => {
    if (ok(list) || list.length < 2) return [list];
    let best = null;
    for (let at = 1; at < list.length; at++) {
      const a = text(list.slice(0, at)).length, b = text(list.slice(at)).length;
      const cost = Math.abs(a - b) - (/[,;:—–]$/u.test(list[at - 1].text) ? 16 : 0) + (small.test(bare(list[at - 1].text)) ? 12 : 0) +
        (at === 1 || at === list.length - 1 ? 30 : 0);
      if (!best || cost < best.cost) best = { cost, at };
    }
    return [...halve(list.slice(0, best.at)), ...halve(list.slice(best.at))];
  };
  const runs = [];
  for (const word of words) {
    const run = runs.at(-1), last = run?.at(-1);
    if (last && word.piece === last.piece && word.speaker === last.speaker && word.start - last.end < PAUSE_S) run.push(word); else runs.push([word]);
  }
  const cues = [];
  for (const run of runs) {
    const sentences = [[]];
    for (const word of run) { sentences.at(-1).push(word); if (/[.!?…]["»”)]?$/u.test(word.text)) sentences.push([]); }
    let held = null;
    const flush = () => { if (held) { for (const part of halve(held)) cues.push({ start: part[0].start, end: part.at(-1).end, text: text(part), speaker: part[0].speaker, piece: part[0].piece }); held = null; } };
    for (const sentence of sentences.filter(list => list.length)) {
      if (held && ok([...held, ...sentence]) && (text(held).length <= LINE / 2 || text(sentence).length <= LINE / 2)) { held = [...held, ...sentence]; continue; }
      flush();
      held = sentence;
    }
    flush();
  }
  // Two people talking at once come from the transcript as passages that overlap. Captions follow one another:
  // in order of their start, the earlier one ends where the next begins, and one that would be left with no time
  // of its own waits until the one before it is over. No caption ends before it starts.
  cues.sort((a, b) => a.start - b.start || a.end - b.end);
  let overlaps = 0;
  cues.forEach((one, index) => {
    const before = cues[index - 1];
    if (!before || one.start >= before.end) return;
    overlaps++;
    if (one.start - before.start >= SHORTEST_S / 2) before.end = one.start - 0.001;
    else { const length = Math.max(one.end - one.start, GAP_S); one.start = before.end + 0.001; one.end = one.start + length; }
  });
  // Long enough to read, never over the next one, never past the end of its piece of the cut.
  cues.forEach((one, index) => {
    const next = cues[index + 1]?.start ?? Infinity;
    one.end = Math.max(Math.min(Math.max(one.end, one.start + SHORTEST_S), next - (next === Infinity ? 0 : 0.001)), one.start + GAP_S);
    if (one.end > next) one.end = next;
    one.text = twoLines(one.text);
  });
  const unsure = words.filter(word => typeof word.confidence === 'number' && word.confidence < UNSURE && !word.fixed)
    .map(word => ({ word: word.text, at_s: +word.start.toFixed(2), ...(ranges ? { in_recording_s: +word.source_start.toFixed(2), source_id: word.source_id } : {}), confidence: word.confidence }));
  return { cues, unsure, overlaps, duration_s: ranges ? +offset.toFixed(3) : (cues.at(-1)?.end ?? 0) };
}

const stamp = (seconds, comma) => {
  const ms = Math.max(0, Math.round(seconds * 1000)), two = value => String(value).padStart(2, '0');
  return two(Math.floor(ms / 3600000)) + ':' + two(Math.floor(ms / 60000) % 60) + ':' + two(Math.floor(ms / 1000) % 60) + (comma ? ',' : '.') + String(ms % 1000).padStart(3, '0');
};
export const toSrt = cues => cues.map((cue, i) => (i + 1) + '\n' + stamp(cue.start, true) + ' --> ' + stamp(cue.end, true) + '\n' + cue.text + '\n').join('\n');
export const toVtt = cues => 'WEBVTT\n\n' + cues.map(cue => stamp(cue.start) + ' --> ' + stamp(cue.end) + '\n' + cue.text.replace(/-->/g, '→') + '\n').join('\n');

const free = file => { if (!existsSync(file)) return file; const { dir, name, ext } = path.parse(file); for (let n = 2; ; n++) { const other = path.join(dir, name + ' (' + n + ')' + ext); if (!existsSync(other)) return other; } };

// The owner's corrections are kept in the results folder and used for every later version.
const FIXES = 'subtitle-fixes.json';
function keptFixes(results, given) {
  const folder = results && existsSync(results) && statSync(results).isDirectory() ? results : null;
  const file = folder ? path.join(folder, FIXES) : null;
  let kept = [];
  if (file && existsSync(file)) { try { kept = JSON.parse(readFileSync(file, 'utf8')); } catch { kept = []; } if (!Array.isArray(kept)) kept = Object.entries(kept ?? {}).map(([from, to]) => ({ from, to })); }
  if (!given) return { list: kept, file: kept.length ? file : undefined };
  const fresh = Array.isArray(given) ? given : Object.entries(given ?? {}).map(([from, to]) => ({ from, to }));
  readFixes(fresh);
  const all = [...kept.filter(item => !fresh.some(other => bare(other.from) === bare(item?.from ?? ''))), ...fresh];
  let saved;
  if (file) { try { writeFileSync(file, JSON.stringify(all, null, 1) + '\n'); saved = file; } catch { saved = undefined; } }
  return { list: all, file: saved };
}

/**
 * The command. `openSelection` reads the Script the owner chose. `compiled` asks Laicut for the compiled plan of a
 * draft link or a selection and gives its map, or throws; `readMap` reads the map that render kept beside a video.
 */
export async function subtitles(options, openSelection, { compiled, readMap, rangesOfMap } = {}) {
  let ranges = null, title, source = options['source-id'], want = {}, times, timesNote, plan, whole;
  if ([options.plan, options.selection, options.draft].filter(Boolean).length > 1) throw new Error('Give one of --plan, --draft and --selection.');
  if (options.video && (options.plan || options.draft)) throw new Error('With --video the times come from the map beside the video; leave out --plan and --draft.');
  if (options.plan) { plan = JSON.parse(readFileSync(options.plan, 'utf8')); ranges = rangesOf(plan); title = plan.title; want = { versions: plan.source_versions }; }
  else if (options.selection) { const { saved } = await openSelection(options.selection); ranges = rangesOf(saved); title = saved.name; want = { project: String(options.selection).split('/')[0].toLowerCase() }; }
  else if (options.draft) { const project = /\/editor\/([0-9a-f-]{36})/i.exec(options.draft)?.[1]; if (project) want = { project: project.toLowerCase() }; }
  const transcripts = loadTranscripts(options.results, options.transcript, want);
  const kept = keptFixes(options.transcript ? null : options.results, options.fixes ? JSON.parse(readFileSync(options.fixes, 'utf8')) : null);
  const fixes = readFixes(kept.list);
  const joins = ranges ? ranges.length : 0;
  if (options.video) {
    const map = readMap(options.video);
    ranges = rangesOfMap(map); whole = map.duration_s; times = 'finished_video'; title ??= path.basename(options.video, path.extname(options.video));
  } else if (options.draft || options.selection) {
    // Before a render: the compiled plan is asked for, so the times are those the finished video will have.
    try { const map = await compiled(options); ranges = rangesOfMap(map); whole = map.duration_s; times = 'compiled_plan'; }
    catch (error) {
      if (!ranges) throw new Error('The compiled plan of this draft could not be had (' + String(error?.message ?? error).slice(0, 200) + '). Give --plan with the plan file for times before joining, or render first and give --video.');
      times = 'before_joining'; timesNote = String(error?.message ?? error).slice(0, 200);
    }
  } else if (ranges) times = 'before_joining';
  if (!ranges) {
    if (!source) { if (transcripts.size !== 1) throw new Error('The results folder holds several recordings. Name one with --source-id (' + [...transcripts.keys()].join(', ') + ').'); source = [...transcripts.keys()][0]; }
    if (!transcripts.has(source)) throw new Error('There is no saved transcript of ' + source + ' in the results folder.');
    title = transcripts.get(source).name;
  }
  const stale = plan ? Object.entries(plan.source_versions ?? {}).filter(([id, version]) => transcripts.get(id)?.version && transcripts.get(id).version !== version).map(([id]) => id) : [];
  // The plan was made from another result than this folder holds: an older one, or the result of another project
  // under the same source id. From the files alone the two cannot be told apart, and the second would put the words
  // of another recording under this cut. So nothing is written.
  if (stale.length) throw new Error('The plan was made from another transcript of ' + stale.join(', ') + ' than the results folder holds: the folder has an older result, or the result of another Laicut project. ' +
    'Subtitles from it could carry the words of another recording, so nothing was written. Run results for the project of this plan again, into a folder of its own, and give that folder with --results.');
  const formats = { srt: ['srt'], vtt: ['vtt'], both: ['srt', 'vtt'] }[options.format ?? 'srt'];
  if (!formats) throw new Error('The format is srt, vtt or both.');
  const { cues, unsure, overlaps, duration_s } = buildCues({ transcripts, ranges, source, fixes });
  if (!cues.length) throw new Error('No words with times fall into this ' + (ranges ? 'cut' : 'recording') + ', so there is nothing to write.');
  const stem = options.output ? options.output.replace(/\.(srt|vtt)$/i, '') : String(title || 'subtitles').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').trim() || 'subtitles';
  const files = formats.map(format => { const file = free(path.resolve(stem + '.' + format)); mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, format === 'srt' ? toSrt(cues) : toVtt(cues)); return file; });
  return { files, for: ranges ? 'cut' : 'recording', ...(title ? { title } : {}), cues: cues.length, duration_s: whole ?? duration_s, pieces: ranges?.length,
    ...(times ? { times } : {}),
    ...(times === 'before_joining' ? { times_note: 'These times add up the clips as the plan lists them. Laicut lengthens every clip to whole frames and adds a short cross-fade when it compiles the cut, so the finished video is longer, about a tenth of a second per clip (' +
      joins + ' here), and later captions come early by that much. For the times of the finished video: after the render, subtitles --video FILE; before it, subtitles --draft LINK or --selection (the originals must be on this computer).' +
      (timesNote ? ' The compiled plan could not be had now: ' + timesNote : '') } : {}),
    ...(overlaps ? { talking_at_once: overlaps, talking_at_once_note: 'In ' + overlaps + ' place' + (overlaps === 1 ? '' : 's') + ' two people talk at once; the captions there follow one another, the earlier one cut short. Look at them.' } : {}),
    longest_line: Math.max(...cues.flatMap(cue => cue.text.split('\n').map(line => line.length))),
    check_by_ear: unsure.slice(0, 40), ...(unsure.length > 40 ? { check_by_ear_more: unsure.length - 40 } : {}),
    corrections: fixes.map(fix => ({ from: fix.from, to: fix.to, replaced: fix.used })), ...(kept.file ? { corrections_kept_in: kept.file } : {}) };
}
