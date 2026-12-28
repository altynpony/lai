import { constants } from 'node:fs';
import { open, readdir } from 'node:fs/promises';
import path from 'node:path';
import { projectDirectory, readPrivateFile, uuid, writeImmutable } from './private-state.mjs';
import { createHash } from 'node:crypto';

const digestPattern = /^[a-f0-9]{64}$/;
const digestOf = bytes => createHash('sha256').update(bytes).digest('hex');
const byteLimit = 64 * 1024 * 1024;

export function editorLink(projectId, scriptId) {
  if (!uuid.test(projectId) || !uuid.test(scriptId)) {
    throw new Error('Provide a project UUID and a saved Script UUID.');
  }
  return `https://www.laicut.com/editor/${projectId.toLowerCase()}?script=${scriptId.toLowerCase()}`;
}

function readEditorLink(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('Expected the saved Script link from Projects.'); }
  const parts = url.pathname.split('/');
  const ids = url.searchParams.getAll('script');
  if (url.origin !== 'https://www.laicut.com' || url.username || url.password ||
      url.hash || parts.length !== 3 || parts[1] !== 'editor' || !uuid.test(parts[2]) ||
      ids.length !== 1 || !uuid.test(ids[0]) || [...url.searchParams.keys()].some(k => k !== 'script')) {
    throw new Error('Choose a specific saved Script in Projects and use its www.laicut.com Editor link.');
  }
  return { projectId: parts[2].toLowerCase(), scriptId: ids[0].toLowerCase() };
}

export async function selectScript(editorURL, filename) {
  const { projectId, scriptId } = readEditorLink(editorURL);
  const file = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size < 2 || info.size > byteLimit) {
      throw new Error('Choose a regular saved Script JSON file up to 64 MiB.');
    }
    const size = info.size;
    const bytes = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const { bytesRead } = await file.read(bytes, offset, size - offset, offset);
      if (!bytesRead) throw new Error('The Script changed during selection.');
      offset += bytesRead;
    }
    if ((await file.stat()).size !== size) throw new Error('The Script changed during selection.');
    return await retainScript(projectId, scriptId, bytes);
  } finally { await file.close(); }
}

// A browser download and an explicitly released remote Script share one receipt.
export async function retainScript(projectId, scriptId, bytes) {
  if (!uuid.test(projectId) || !uuid.test(scriptId) || bytes.length > byteLimit) {
    throw new Error('Invalid project, saved Script or snapshot size.');
  }
  projectId = projectId.toLowerCase();
  scriptId = scriptId.toLowerCase();
  selectedData(bytes, scriptId);
  const sha = digestOf(bytes);
  const dir = await projectDirectory(projectId, 'scripts', true);
  await writeImmutable(dir, scriptId + '_' + sha + '.json', bytes);
  return receipt(projectId, scriptId, sha);
}

function selectedData(bytes, scriptId) {
  let data;
  try { data = JSON.parse(bytes.toString('utf8')); } catch { throw new Error('Invalid Script JSON.'); }
  if (data?.success !== true || typeof data.instructions?.id !== 'string' ||
      data.instructions.id.toLowerCase() !== scriptId) {
    throw new Error('The downloaded Script does not match the Script selected in the Editor.');
  }
  return data.instructions;
}

function receipt(projectId, scriptId, sha) {
  return { project_id: projectId, script_id: scriptId, sha256: sha, selection: [projectId, scriptId, sha].join('/') };
}

export async function listSelections(projectId) {
  let files;
  try {
    const dir = await projectDirectory(projectId, 'scripts');
    files = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const selections = [];
  for (const file of files) {
    const match = /^([0-9a-f-]{36})_([a-f0-9]{64})\.json$/.exec(file.name);
    if (file.isFile() && match && uuid.test(match[1])) selections.push(receipt(projectId.toLowerCase(), match[1], match[2]));
  }
  return selections.sort((a, b) => a.selection.localeCompare(b.selection));
}

export async function openSelection(selection) {
  const [projectId, scriptId, sha, ...extra] = selection.split('/');
  if (!uuid.test(projectId) || !uuid.test(scriptId) || !digestPattern.test(sha) || extra.length) {
    throw new Error('Use the complete selection returned by select-script.');
  }
  const dir = await projectDirectory(projectId, 'scripts');
  const filename = path.join(dir, scriptId.toLowerCase() + '_' + sha + '.json');
  const bytes = await readPrivateFile(filename, byteLimit);
  if (digestOf(bytes) !== sha) throw new Error('The stored selection changed.');
  const saved = selectedData(bytes, scriptId.toLowerCase());
  const timeline = saved.montage_program?.timeline;
  if (!Array.isArray(timeline) || timeline.length < 1 || timeline.length > 160) {
    throw new Error('Local MP4 requires a saved MontageProgram with 1–160 clips. For video in Laicut use hosted export.');
  }
  const ids = new Set();
  for (const clip of timeline) {
    if (typeof clip?.source_id !== 'string' || !/^src_(0|[1-9][0-9]{0,7})$/.test(clip.source_id)) {
      throw new Error('The saved montage contains an invalid source ID.');
    }
    ids.add(clip.source_id);
  }
  return { projectId, scriptId, sha, saved, ids };
}

/** The recordings that a chosen Script uses. */
export async function selectedSources(selection) {
  const { projectId, ids } = await openSelection(selection);
  return { projectId: projectId.toLowerCase(), sourceIds: [...ids] };
}

/** The plan that Laicut compiles for a chosen Script, from the originals on this computer. Makes no file and reports nothing. */
export async function compiledSelection(selection) {
  const { projectId, scriptId, sha, saved, ids } = await openSelection(selection);
  const { render } = await import('./render.mjs');
  const { selectionTarget } = await import('./skill-events.mjs');
  const target = await selectionTarget(selection);
  const identity = target ? { draft_id: target.draft_id ?? null, script_id: target.script_id, selection_fingerprint: target.selection_fingerprint } :
    { draft_id: null, script_id: scriptId, selection_fingerprint: saved.local_render_fingerprint };
  if (!digestPattern.test(identity.selection_fingerprint) || (!target && !saved.local_render_token)) throw new Error('This selection cannot be compiled here.');
  return render({ projectId, identity, proof: target ? undefined : saved.local_render_token, snapshot: sha, timelineSources: ids, planOnly: true });
}
export async function renderSelected(selection, output) {
  const { projectId, scriptId, sha, saved, ids } = await openSelection(selection);
  const { render } = await import('./render.mjs');
  const { localDelivery, reportDelivery } = await import('./skill-events.mjs');
  const job = await localDelivery(selection, output);
  const identity = job?.target ?? {
    draft_id: null, script_id: scriptId, selection_fingerprint: saved.local_render_fingerprint,
  };
  if (!digestPattern.test(identity.selection_fingerprint) || (!job && !saved.local_render_token)) {
    throw new Error('Download this saved Script JSON again from Project Files and use select-script, or collect the released Editor draft.');
  }
  const request = { projectId, identity, proof: job ? undefined : saved.local_render_token,
    snapshot: sha, timelineSources: ids, output, watchId: job?.id };
  if (!job) return render(request);
  let result;
  try { result = await render(request); }
  catch (error) {
    const delivery = await reportDelivery(job, { status: 'failed' });
    if (delivery.recovered_file) {
      return { script_id: scriptId, script_sha256: sha, ...delivery.recovered_file, delivery };
    }
    throw error;
  }
  const delivery = await reportDelivery(job, { ...result, status: 'ready' });
  return { ...result, delivery };
}
