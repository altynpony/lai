// Is the original of each recording on this computer, and is it the right file?
import { lstat, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { bindSource, findBinding, knownOnComputer } from './bind-source.mjs';
import { fingerprintOriginal, isMediaFile, measureOriginal } from './prepare.mjs';
import { isPreparedAudioName, preparedAudioStem, recordingStem } from './prepared-audio.mjs';
import { projectRequest } from './skill-connection.mjs';
import { selectedSources } from './select-script.mjs';

// Two readings of the length of one file may differ by a frame or two.
const sameLength = (a, b) => Math.abs(a - b) <= 0.12;
const deepest = 4;
const mostFiles = 1000;

// Browsers and the project download add "src_0_" in front or " (1)" at the end.
const comparable = stem => stem.replace(/^src_\d+_/, '').replace(/ ?\(\d+\)$/, '').replace(/[_\s]+/g, ' ').trim().toLowerCase();

function clock(seconds) {
  const whole = Math.round(seconds);
  const parts = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60];
  return (parts[0] ? parts : parts.slice(1)).map((part, i) => i ? String(part).padStart(2, '0') : part).join(':');
}

async function mediaFiles(places) {
  const found = new Set();
  async function visit(place, depth) {
    const info = await lstat(place);
    if (info.isFile()) { if (isMediaFile(place)) found.add(place); }
    else if (info.isDirectory() && depth <= deepest) {
      for (const entry of await readdir(place, { withFileTypes: true })) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        try { if (entry.isFile() || entry.isDirectory()) await visit(path.join(place, entry.name), depth + 1); }
        catch (error) { if (!['EACCES', 'EPERM', 'ENOENT'].includes(error.code)) throw error; }
      }
    }
    if (found.size > mostFiles) throw new Error('There are too many recordings in this folder. Choose a smaller one.');
  }
  for (const place of places) await visit(await realpath(path.resolve(place)), 0);
  const measured = [];
  for (const file of found) {
    // A damaged or unsupported file is simply not the original.
    try { measured.push(await measureOriginal(file)); } catch { /* next */ }
  }
  return measured;
}

async function boundState(binding) {
  try {
    return (await fingerprintOriginal(binding.original)).sha256 === binding.sha256 ? 'ready' : 'changed';
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) return 'moved';
    throw error;
  }
}

export async function checkOriginals({ project, selection, sourceId, places = [], lookHere = true }) {
  let wanted = sourceId ? [sourceId] : null;
  if (selection) {
    const chosen = await selectedSources(selection);
    if (project && project.toLowerCase() !== chosen.projectId) throw new Error('This selection belongs to another project.');
    project = chosen.projectId;
    wanted = chosen.sourceIds.filter(id => !sourceId || id === sourceId);
  }
  if (!project) throw new Error('Supply the project or the selection.');
  const catalog = await projectRequest(project, 'skill-connections/sources');
  const hosted = (catalog.sources ?? []).filter(entry => !wanted || wanted.includes(entry.source_id));
  if (!hosted.length || (wanted && hosted.length !== wanted.length)) throw new Error('A recording is no longer in the project.');
  let local = places.length ? await mediaFiles(places) : null;
  const sources = [];
  for (const entry of hosted) {
    const sound = isPreparedAudioName(entry.file_name);
    const stem = sound ? preparedAudioStem(entry.file_name) : entry.file_name && recordingStem(entry.file_name);
    const result = { source_id: entry.source_id, name: stem || entry.source_id, duration_s: entry.duration_s,
      laicut_has: sound ? 'sound_only' : 'original' };
    let binding = await findBinding(project, entry.source_id);
    if (!binding) {
      // Another project folder on this computer worked with this recording: the file is taken from there when it is still the same one.
      const known = await knownOnComputer(project, entry.source_id);
      if (known && await boundState(known) === 'ready') {
        try { await bindSource(project, entry.source_id, known.original, known.sha256); binding = await findBinding(project, entry.source_id); result.matched_by = 'known_on_this_computer'; } catch { /* asked as before */ }
      }
    }
    result.status = binding ? await boundState(binding) : 'not_found';
    if (binding) result.file = binding.original;
    if (result.status !== 'ready') {
      if (!local) { try { local = lookHere ? await mediaFiles([process.cwd()]) : []; } catch { local = []; } }
      const fitting = local.filter(file => entry.duration_s > 0 && sameLength(file.duration_s, entry.duration_s) &&
        // The sound that was extracted for Laicut is as long as its video, but it is not the original.
        !isPreparedAudioName(path.basename(file.original)));
      let match;
      if (binding) {
        for (const file of fitting) {
          if ((await fingerprintOriginal(file.original)).sha256 === binding.sha256) { match = file; break; }
        }
      } else {
        const named = fitting.filter(file => stem && comparable(recordingStem(file.original)) === comparable(stem));
        if (named.length === 1) match = named[0];
        // Copies of one file are one file.
        else if (named.length > 1) {
          const prints = new Set();
          for (const file of named) prints.add((await fingerprintOriginal(file.original)).sha256);
          if (prints.size === 1) match = named[0];
        }
      }
      if (match) {
        await bindSource(project, entry.source_id, match.original);
        Object.assign(result, { status: 'ready', file: match.original, matched_by: binding ? 'fingerprint' : 'name_and_length' });
      } else if (!binding && fitting.length) Object.assign(result, { status: 'ask_owner', same_length: fitting.slice(0, 10).map(file => file.original) });
    }
    sources.push(result);
  }
  return { project_id: project.toLowerCase(), ...(selection ? { selection } : {}),
    all_ready: sources.every(source => source.status === 'ready'), searched_files: local?.length ?? 0, sources };
}

// An explicit pairing by the owner still has to be as long as the recording in Laicut.
export async function bindChecked(project, sourceId, filename) {
  let catalog;
  try { catalog = await projectRequest(project, 'skill-connections/sources'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const hosted = catalog?.sources?.find(entry => entry.source_id === sourceId);
  if (hosted?.duration_s > 0) {
    const { duration_s } = await measureOriginal(filename);
    if (!sameLength(duration_s, hosted.duration_s)) {
      throw new Error('This file is ' + clock(duration_s) + ' long and the recording in Laicut is ' + clock(hosted.duration_s) + '. It is not the original.');
    }
  }
  return bindSource(project, sourceId, filename);
}
