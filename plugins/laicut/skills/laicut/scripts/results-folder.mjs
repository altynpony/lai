// The folder that `results` wrote, read back. Every command that takes a results folder takes any of:
// the folder with one folder per recording, the folder of one recording (it holds transcript.json itself),
// or a transcript.json file.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const read = file => {
  let value;
  try { value = JSON.parse(readFileSync(file, 'utf8')); } catch (error) { if (error.code) throw error; }
  if (!Array.isArray(value?.segments)) throw new Error('This file is not a transcript saved by results: ' + file);
  return value;
};
const isFolder = place => { try { return statSync(place).isDirectory(); } catch { return false; } };

/** The transcript.json of a path that is that file or the folder of one recording. */
export function transcriptFileOf(place) {
  if (isFolder(place)) {
    const inside = path.join(place, 'transcript.json');
    if (existsSync(inside)) return inside;
    throw new Error('There is no transcript.json in ' + place + '. Give a transcript.json, or the folder of one recording that results wrote.');
  }
  return place;
}

/**
 * Map of source_id to the saved transcript. `one` is a single transcript file, for a command that has such an option.
 * A folder that holds the results of several Laicut projects has several recordings under one source_id; then
 * `want` decides ({ project } or { versions: { src_N: version } } from the plan), and nothing is taken silently.
 */
export function loadTranscripts(results, one, want = {}) {
  const all = [];
  const add = file => { const value = read(file); all.push({ ...value, source_id: value.source_id ?? 'src_' + all.length, folder: path.dirname(file) }); };
  if (one) add(transcriptFileOf(one));
  else {
    if (!results || !existsSync(results)) throw new Error('Give the folder that results wrote with --results' + (results ? ' (there is no ' + results + ')' : '') + '.');
    if (!isFolder(results)) add(results);
    else if (existsSync(path.join(results, 'transcript.json'))) add(path.join(results, 'transcript.json'));
    else {
      for (const entry of readdirSync(results, { withFileTypes: true })) {
        const file = path.join(results, entry.name, 'transcript.json');
        if (entry.isDirectory() && existsSync(file)) add(file);
      }
    }
    if (!all.length) throw new Error('There is no transcript.json in ' + results + ' or in the folders inside it. Run results for this project first.');
  }
  let chosen = all;
  const projects = [...new Set(all.map(value => value.project_id ?? ''))];
  if (projects.length > 1) {
    const versions = Object.entries(want.versions ?? {});
    const fit = want.project ? projects.filter(id => id === want.project) :
      versions.length ? projects.filter(id => versions.every(([source, version]) => all.some(value => (value.project_id ?? '') === id && value.source_id === source && value.version === version))) : [];
    if (fit.length !== 1) {
      throw new Error('The folder ' + results + ' holds the results of ' + projects.length + ' Laicut projects (' + all.map(value => path.basename(value.folder)).join(', ') + '), ' +
        (want.project || versions.length ? 'and none of them is the one this cut was made from' : 'so it does not say which recording is meant') +
        '. Give the folder of one recording, or save each project into a folder of its own with results --output.');
    }
    chosen = all.filter(value => (value.project_id ?? '') === fit[0]);
  }
  const map = new Map();
  for (const value of chosen) {
    if (map.has(value.source_id)) throw new Error('The folder ' + results + ' holds two results of ' + value.source_id + ' (' + path.basename(map.get(value.source_id).folder) + ', ' + path.basename(value.folder) + '). Give the folder of one of them.');
    map.set(value.source_id, value);
  }
  return map;
}
