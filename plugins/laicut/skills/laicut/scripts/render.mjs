import { access } from 'node:fs/promises';
import path from 'node:path';
import { readBinding } from './bind-source.mjs';
import { findMediaTool } from './media-tools.mjs';
import { discardWork, encoderUsed, execute, failureText, onProgress, probe, stopCleanly, workDirectory } from './render-driver.mjs';
import { draftProof } from './skill-events.mjs';
import { projectRequest, storedToken } from './skill-connection.mjs';
import { keepMap } from './cut-map.mjs';

// The driver says on the error output what the owner may know about a
// failure: one fixed sentence, never a file name. The command then fails
// with the line below, as it always did.
const size = bytes => bytes >= 1e9 ? (bytes / 1e9).toFixed(1) + ' GB' : Math.max(1, Math.round(bytes / 1e6)) + ' MB';
const span = seconds => seconds >= 90 ? 'about ' + Math.round(seconds / 60) + ' min' : 'about ' + Math.max(1, Math.round(seconds)) + ' s';
// What the driver is doing, for the person who waits: a line at the start of a stage and then at most one in ten seconds.
function tellProgress() {
  let last = 0, stage = '';
  onProgress(event => {
    const now = Date.now();
    if (event?.stage === 'checksum') {
      if (event.total_bytes < 200e6) return;
      const done = event.done_bytes >= event.total_bytes;
      if (stage === 'checksum' && !done && now - last < 10000) return;
      if (stage !== 'checksum' && typeof event.why === 'string') process.stderr.write('Laicut: ' + event.why + (/no time of change/.test(event.why) ? '. That is normal for such a disk (an external or network drive); it takes as long as reading the file once.' : '.') + '\n');
      stage = 'checksum'; last = now;
      process.stderr.write('Laicut: checking that the original is the analysed one: ' + size(event.done_bytes) + ' of ' + size(event.total_bytes) +
        (done ? ', done.' : event.seconds_left > 0 ? ', ' + span(event.seconds_left) + ' left.' : '.') + '\n');
    } else if (event?.stage === 'working copy') {
      stage = 'working copy'; last = now;
      process.stderr.write('Laicut: making a private working copy of a recording (' + span(event.seconds) + ' of video, about ' + size(event.total_bytes) + ' in the temporary folder). It is removed when the render ends.\n');
    }
  });
}
// Why an original is first copied whole: said when it is known, before the long part starts.
function tellCopies(found, bindings) {
  const copies = found.working_copies;
  if (!copies || typeof copies !== 'object') return undefined;
  const list = Object.entries(copies).filter(([, reasons]) => Array.isArray(reasons) && reasons.length)
    .map(([source_id, reasons]) => ({ source_id, file: path.basename(String(bindings[source_id]?.original ?? source_id)), reasons }));
  for (const item of list) process.stderr.write('Laicut: ' + item.file + ' was first brought to a private working copy in H.264: ' + item.reasons.join('; ') + '.\n');
  return list.length ? list : undefined;
}
async function runLocal(step, request) {
  try { return await step(request); }
  catch (error) {
    process.stderr.write(failureText(error) + '\n');
    throw Object.assign(new Error('Local render did not complete.'), { said: failureText(error) });
  }
}

/**
 * A preview of the agent's own draft, exactly as proposed: Laicut compiles the
 * plan for the draft (no saved Script, nothing is released or changed), and
 * the same two steps make the file from the originals on this computer.
 */
export async function renderDraft({ projectId, draftId, output, planOnly = false }) {
  for (const executable of ['ffmpeg', 'ffprobe']) findMediaTool(executable);
  let credential;
  try { credential = await storedToken(projectId); }
  catch (error) {
    if (error.code === 'ENOENT') throw new Error('Connect this workspace to the Laicut project before requesting local render instructions.');
    throw error;
  }
  const requestPlan = async sources => {
    const result = await projectRequest(projectId, 'skill-drafts/' + draftId + '/proposal-render-plan', { method: 'POST', credential, bytes: 1024 * 1024,
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sources ? { sources } : {}) });
    if (result?.schema_version !== 1 || result.project_id !== projectId || result.draft_id !== draftId || result.script_id !== draftId) {
      throw new Error('Laicut returned a plan for a different draft or project.');
    }
    return result;
  };
  const { required_source_ids: required } = await requestPlan();
  if (!Array.isArray(required) || !required.length || required.length > 160 || new Set(required).size !== required.length) {
    throw new Error('Laicut returned an invalid source list for this draft.');
  }
  const bindings = {};
  for (const id of required) {
    try { bindings[id] = await readBinding(projectId, id); }
    catch { throw new Error('This folder has not been told yet where the original of ' + id + ' lies. Run originals --project ' + projectId + ' : it finds it, also when another folder on this computer worked with it.'); }
    try { await access(bindings[id].original); }
    catch { throw new Error('An original is no longer where it was. Run originals to find it.'); }
  }
  const dir = await workDirectory();
  const stop = stopCleanly(dir);
  try {
    output = planOnly ? path.join(dir, 'plan-only.mp4') : path.resolve(output);
    tellProgress();
    const found = await runLocal(probe, { directory: dir, bindings, output });
    const { sources, snapshots } = found, working_copies = tellCopies(found, bindings);
    const plan = await requestPlan(sources);
    if (planOnly) return { plan };
    const made = await runLocal(execute, { directory: dir, output, sources, snapshots, plan, snapshot: plan.selection_fingerprint });
    const cut_map = keepMap(output, plan);
    return { preview: true, draft_id: draftId, file: output, atoms: made.atoms, duration_s: made.duration_s, ...(cut_map ? { cut_map } : {}), encoder: encoderUsed(), ...(working_copies ? { working_copies } : {}) };
  } finally {
    stop();
    await discardWork(dir);
  }
}

export async function render({ projectId, identity, proof, snapshot, timelineSources, output, watchId, planOnly = false }) {
  if (!['darwin', 'linux', 'win32'].includes(process.platform)) throw new Error('Local rendering requires macOS, Linux or Windows.');
  for (const executable of ['ffmpeg', 'ffprobe']) findMediaTool(executable);
  let credential;
  try { credential = await storedToken(projectId); }
  catch (error) {
    if (error.code === 'ENOENT') throw new Error('Connect this workspace to the Laicut project before requesting local render instructions.');
    throw error;
  }
  let route, headers;
  if (identity.draft_id) {
    route = 'skill-drafts/' + identity.draft_id + '/render-plan';
    headers = await draftProof(projectId, identity.draft_id);
  } else {
    if (typeof proof !== 'string' || !/^[\x21-\x7e]{16,4096}$/.test(proof)) {
      throw new Error('Download the saved Script JSON again from Project Files to authorize local rendering.');
    }
    route = 'instructions/' + identity.script_id + '/local-render-plan';
    headers = { 'X-Laicut-Script-Proof': proof };
  }

  async function requestPlan(sources) {
    let result;
    try {
      result = await projectRequest(projectId, route, { method: 'POST', credential, bytes: 1024 * 1024,
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ script_id: identity.script_id, selection_fingerprint: identity.selection_fingerprint, sources }),
      });
    } catch (error) {
      if (!identity.draft_id && error.status === 403) {
        throw new Error('Check the project connection and download this saved Script JSON again from Project Files.');
      }
      throw error;
    }
    if (result?.schema_version !== 1 || result.project_id !== projectId || result.script_id !== identity.script_id ||
        result.draft_id !== identity.draft_id || result.selection_fingerprint !== identity.selection_fingerprint) {
      throw new Error('Laicut returned a plan for a different saved Script or project.');
    }
    return result;
  }

  const { required_source_ids: required } = await requestPlan();
  if (!Array.isArray(required) || !required.length || required.length > timelineSources.size ||
      new Set(required).size !== required.length || !required.every(id => timelineSources.has(id))) {
    throw new Error('Laicut requested originals outside the selected Script or returned an invalid source list.');
  }
  const bindings = {};
  for (const id of required) {
    try { bindings[id] = await readBinding(projectId, id); }
    catch { throw new Error('This folder has not been told yet where the original of ' + id + ' lies. Run originals with the same --selection: it finds it, also when another folder on this computer worked with it.'); }
    try { await access(bindings[id].original); }
    catch { throw new Error('An original is no longer where it was. Run originals to find it.'); }
  }
  const dir = await workDirectory();
  // Ctrl+C or a closed terminal: FFmpeg is stopped and the folder is removed first.
  const stop = stopCleanly(dir);
  try {
    output = planOnly ? path.join(dir, 'plan-only.mp4') : path.resolve(output);
    tellProgress();
    const found = await runLocal(probe, { directory: dir, bindings, output });
    const { sources, snapshots } = found, working_copies = tellCopies(found, bindings);
    const plan = await requestPlan(sources);
    if (planOnly) return { plan };
    const made = await runLocal(execute, { directory: dir, output, watch_id: watchId, sources, snapshots, plan, snapshot });
    const cut_map = keepMap(output, plan);
    return { ...made, ...(cut_map ? { cut_map } : {}), encoder: encoderUsed(), ...(working_copies ? { working_copies } : {}) };
  } finally {
    stop();
    await discardWork(dir);
  }
}
