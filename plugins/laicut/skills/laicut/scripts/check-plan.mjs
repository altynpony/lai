// What a draft plan is made of, read from the saved result: for every clip its first and last words,
// how clean each edge is (a measured cut point, a pause, or a joint to listen to), the words inside that
// Laicut was unsure of, the passages where two speak, and the lengths against the length that was asked
// for. It fills the "Listen" column of the cut sheet with evidence. No network, no cost.
import { existsSync, readFileSync } from 'node:fs';
import { loadTranscripts } from './results-folder.mjs';

const UNSURE = 0.5, PAUSE_S = 0.25, NEAR_S = 0.03, QUOTE_WORDS = 5;
const timed = word => Number.isFinite(word?.start) && Number.isFinite(word?.end);
const plain = value => String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, ' ').replace(/\s+/g, ' ').trim();
const round = value => Math.round(value * 1000) / 1000;
export function clockOf(seconds) {
  const tenths = Math.round(seconds * 10), two = value => String(value).padStart(2, '0');
  const h = Math.floor(tenths / 36000), m = Math.floor(tenths / 600) % 60, s = Math.floor(tenths / 10) % 60;
  return (h ? h + ':' + two(m) : two(m)) + ':' + two(s) + '.' + (tenths % 10);
}
/** "90", "1:30", "01:30.5" or "1:02:03" as seconds. */
export function secondsOf(text) {
  const parts = String(text).trim().split(':').map(Number);
  if (!parts.length || parts.length > 3 || parts.some(part => !Number.isFinite(part) || part < 0)) throw new Error('The target length is seconds or minutes:seconds, for example 180 or 3:00.');
  return parts.reduce((sum, part) => sum * 60 + part, 0);
}

function wordsOf(transcript) {
  const all = [];
  (transcript.segments ?? []).forEach((segment, passage) => {
    const speakers = new Set((segment.words ?? []).map(word => word.speaker ?? segment.speaker ?? ''));
    for (const word of segment.words ?? []) {
      if (!plain(word.word)) continue;
      all.push({ text: plain(word.word), start: word.start, end: word.end, timed: timed(word) && word.end > word.start, speaker: plain(word.speaker ?? segment.speaker ?? ''),
        confidence: word.confidence, cut_start: word.cut_start, cut_end: word.cut_end, passage: passage + 1, passage_start: segment.start, mixed: speakers.size > 1 });
    }
  });
  return all.filter(word => timed(word)).sort((a, b) => a.start - b.start);
}

// One edge of a clip. `inner` is the first (or last) word of the clip, `outer` the word left outside.
function edge(side, at, inner, outer) {
  const start = side === 'start';
  if (!inner) return { kind: 'no_words', clean: false, note: 'no words here' };
  const facts = { word: inner.text };
  // The boundary runs through a word?
  const through = [inner, outer].find(word => word && at > word.start + NEAR_S && at < word.end - NEAR_S);
  if (through) return { ...facts, kind: 'inside_a_word', clean: false, cut_word: through.text, word_start_s: round(through.start), word_end_s: round(through.end),
    note: 'the edge falls inside "' + through.text + '" (' + round(through.start) + '–' + round(through.end) + ' s)' };
  const gap = outer ? (start ? inner.start - outer.end : outer.start - inner.end) : null;
  if (gap !== null) facts.gap_s = round(Math.max(0, gap));
  const measured = start ? inner.cut_start : inner.cut_end;
  if (Number.isFinite(measured)) {
    const within = start ? at >= measured - NEAR_S && at <= inner.start + NEAR_S : at <= measured + NEAR_S && at >= inner.end - NEAR_S;
    if (within) return { ...facts, kind: 'measured_cut_point', clean: true, cut_point_s: round(measured) };
    facts.cut_point_s = round(measured);
  }
  if (!outer) return { ...facts, kind: start ? 'start_of_recording' : 'end_of_recording', clean: true };
  if (gap >= PAUSE_S) return { ...facts, kind: 'pause', clean: true };
  const better = Number.isFinite(measured) ? measured : gap > 0 ? (start ? outer.end + gap / 2 : inner.end + gap / 2) : null;
  return { ...facts, kind: 'joint_to_listen', clean: false, neighbour: outer.text, ...(better !== null && Math.abs(better - at) >= 0.02 ? { try_s: round(better) } : {}),
    note: (start ? 'joint before "' + inner.text + '"' : 'joint after "' + inner.text + '"') + ': ' + (gap > 0 ? 'only ' + gap.toFixed(2) + ' s' : 'no gap') + ' to "' + outer.text + '"' +
      (Number.isFinite(measured) ? ', and a measured cut point at ' + round(measured) + ' s' : '') };
}

/** The facts. `plan` is a draft plan with clips in seconds; `transcripts` the map from loadTranscripts. */
export function checkPlan(plan, transcripts, target) {
  if (!Array.isArray(plan?.clips) || !plan.clips.length) throw new Error('This plan has no clips.');
  const cache = new Map();
  const wordsFor = id => { if (!cache.has(id)) cache.set(id, wordsOf(transcripts.get(id))); return cache.get(id); };
  const stale = [];
  for (const [id, version] of Object.entries(plan.source_versions ?? {})) {
    const saved = transcripts.get(id);
    if (saved?.version && version !== saved.version) stale.push(id);
  }
  const clips = plan.clips.map((clip, index) => {
    if (!Number.isFinite(clip.start_s) || !Number.isFinite(clip.end_s)) throw new Error('Clip ' + (index + 1) + ' has no times in seconds; this check reads plans with start_s and end_s.');
    const transcript = transcripts.get(clip.source_id);
    if (!transcript) throw new Error('There is no saved transcript of ' + clip.source_id + ' in the results folder. Run results for this project first.');
    const all = wordsFor(clip.source_id);
    const inside = all.filter(word => { const middle = (word.start + word.end) / 2; return middle >= clip.start_s && middle < clip.end_s; });
    const first = inside[0], last = inside.at(-1);
    const before = first ? all[all.indexOf(first) - 1] : undefined, after = last ? all[all.indexOf(last) + 1] : undefined;
    const startEdge = edge('start', clip.start_s, first, before), endEdge = edge('end', clip.end_s, last, after);
    const sentence = /[.!?…]["»”)]?$/u;
    const speakers = new Map();
    for (const word of inside) speakers.set(word.speaker, (speakers.get(word.speaker) ?? 0) + (word.end - word.start));
    const unsure = inside.filter(word => typeof word.confidence === 'number' && word.confidence < UNSURE)
      .map(word => ({ word: word.text, at_s: round(word.start), at: clockOf(word.start), confidence: word.confidence }));
    const two = [...new Map(inside.filter(word => word.mixed).map(word => [word.passage, { passage: word.passage, at_s: round(word.passage_start), at: clockOf(word.passage_start) }])).values()];
    const quote = list => list.map(word => word.text).join(' ');
    const listen = [
      ...[startEdge, endEdge].filter(one => !one.clean).map(one => one.note),
      ...(first && before && !sentence.test(before.text) ? ['starts in the middle of a sentence'] : []),
      ...(last && !sentence.test(last.text) ? ['ends before the sentence does'] : []),
      ...unsure.map(item => '"' + item.word + '" at ' + item.at + ' may be misheard (' + item.confidence + ')'),
      ...two.map(item => 'two voices in the passage at ' + item.at),
    ];
    return { clip: index + 1, source_id: clip.source_id, source: plain(transcript.name) || clip.source_id, speakers: [...speakers].sort((a, b) => b[1] - a[1]).map(([name]) => name).filter(Boolean),
      in_s: clip.start_s, out_s: clip.end_s, in: clockOf(clip.start_s), out: clockOf(clip.end_s), length_s: round(clip.end_s - clip.start_s), words: inside.length,
      first_words: quote(inside.slice(0, QUOTE_WORDS)), last_words: quote(inside.slice(-QUOTE_WORDS)), start_edge: startEdge, end_edge: endEdge,
      unsure_words: unsure, two_speakers: two, listen };
  });
  const total = round(clips.reduce((sum, clip) => sum + clip.length_s, 0));
  const edges = clips.flatMap(clip => [clip.start_edge, clip.end_edge]);
  const count = kind => edges.filter(one => one.kind === kind).length;
  return { title: plan.title, clips, total_s: total, total: clockOf(total),
    // The sum of the clips as listed. Laicut lengthens every clip to whole frames and cross-fades the joins when it compiles the cut.
    total_is: 'before_joining',
    total_note: 'This is the sum of the clips as the plan lists them. The finished video is longer: Laicut lengthens every clip to whole frames and adds a short cross-fade at each join, about a tenth of a second per clip (about ' +
      round(clips.length * 0.11) + ' s for these ' + clips.length + '; 12 clips of 13.0 s were measured at 14.4 s). The exact length is in the answer of render (duration_s).',
    ...(Number.isFinite(target) ? { target_s: target, against_target_s: round(total - target), against_target_is: 'before_joining' } : {}),
    // Every edge is in exactly one of these: the numbers add up to `all`.
    edges: { all: edges.length, measured_cut_point: count('measured_cut_point'), pause: count('pause'), start_or_end_of_recording: count('start_of_recording') + count('end_of_recording'),
      to_listen: edges.filter(one => one.kind === 'joint_to_listen' || one.kind === 'inside_a_word').length, not_checked: count('no_words'),
      ...(count('no_words') ? { not_checked_note: 'An edge of a clip without words (silence, music, a place Laicut heard nothing in) cannot be checked from the transcript: listen to it.' } : {}) },
    unsure_words: clips.reduce((sum, clip) => sum + clip.unsure_words.length, 0),
    ...(stale.length ? { results_are_older: stale } : {}) };
}

/** The command: reads the plan and the results folder. Sends nothing. */
export function checkPlanFile(options) {
  if (!options.file) throw new Error('Supply the draft plan with --file.');
  let plan;
  try { plan = JSON.parse(readFileSync(options.file, 'utf8')); } catch (error) { if (error.code) throw error; throw new Error('Invalid draft JSON.'); }
  const results = options.results ?? (existsSync('results') ? 'results' : undefined);
  if (!results) throw new Error('Give the folder that results wrote with --results.');
  return { plan_file: options.file, ...checkPlan(plan, loadTranscripts(results, undefined, { versions: plan?.source_versions }), options.target === undefined ? undefined : secondsOf(options.target)) };
}
