import { previewAudioHeader } from './prepared-audio.mjs';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { readBinding } from './bind-source.mjs';
import { projectRequest, storedToken } from './skill-connection.mjs';
import { readPrivateFile, uuid } from './private-state.mjs';
import { retainScript } from './select-script.mjs';

const sourceId = /^src_(0|[1-9]\d{0,7})$/;
const digest = /^[0-9a-f]{64}$/;
const maxPlan = 32 * 1024;

function exactKeys(object, keys) {
  return object !== null && typeof object === 'object' && !Array.isArray(object) &&
    Object.keys(object).length === keys.length && keys.every(k => Object.hasOwn(object, k));
}

export function checkedPlan(plan) {
  if (!exactKeys(plan, ['title', 'clips', 'source_versions']) ||
      typeof plan.title !== 'string' || !plan.title.trim() || plan.title.length > 120 ||
      /[\u0000-\u001f\u007f]/.test(plan.title) || !Array.isArray(plan.clips) ||
      !plan.clips.length || plan.clips.length > 160) {
    throw new Error('Expected a title, source_versions and an ordered list of up to 160 clips.');
  }
  const ids = new Set();
  for (const clip of plan.clips) {
    const byTime = exactKeys(clip, ['source_id', 'start_s', 'end_s']) &&
      Number.isFinite(clip.start_s) && Number.isFinite(clip.end_s) &&
      clip.start_s >= 0 && clip.start_s < clip.end_s;
    const byFrame = exactKeys(clip, ['source_id', 'start_frame', 'end_frame']) &&
      Number.isSafeInteger(clip.start_frame) && Number.isSafeInteger(clip.end_frame) &&
      clip.start_frame >= 0 && clip.start_frame < clip.end_frame;
    if ((!byTime && !byFrame) || typeof clip.source_id !== 'string' || !sourceId.test(clip.source_id)) {
      throw new Error('Invalid source range in the plan.');
    }
    ids.add(clip.source_id);
  }
  if (!exactKeys(plan.source_versions, [...ids]) ||
      [...ids].some(id => typeof plan.source_versions[id] !== 'string' || !digest.test(plan.source_versions[id]))) {
    throw new Error('Include the reviewed source version for each referenced source.');
  }
  return plan;
}

async function loadPlan(file) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > maxPlan) throw new Error('Choose a regular draft JSON up to 32 KiB.');
    const bytes = Buffer.alloc(maxPlan + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== info.size || offset > maxPlan) throw new Error('The plan changed while it was being read.');
    let plan;
    try { plan = JSON.parse(bytes.toString('utf8', 0, offset)); } catch { throw new Error('Invalid draft JSON.'); }
    return checkedPlan(plan);
  } finally { await handle.close(); }
}

// The recordings uncut, in project order, as a draft: Editor then knows that the
// owner came from an agent and can hand the finished Script back with one press.
export async function openForEditing(project, only, now = new Date()) {
  const catalog = await projectRequest(project, 'skill-connections/sources');
  const usable = (catalog.sources ?? []).filter(entry => (!only || entry.source_id === only) && sourceId.test(entry.source_id) &&
    entry.status === 'ready' && digest.test(entry.version ?? '') && entry.duration_s > 0);
  if (!usable.length) throw new Error('No analyzed recording is ready to open yet.');
  // Each draft returns one version, so every opening gets a draft of its own.
  const stamp = now.toISOString().slice(0, 16).replace('T', ' ');
  return sendPlan(project, checkedPlan({ title: (usable.length === 1 ? 'Whole recording' : 'Whole recordings') + ', ' + stamp + ' UTC',
    source_versions: Object.fromEntries(usable.map(entry => [entry.source_id, entry.version])),
    // Rounded down to the millisecond, a clip never runs past the end of its source.
    clips: usable.map(entry => ({ source_id: entry.source_id, start_s: 0, end_s: Math.floor(entry.duration_s * 1000) / 1000 })) }));
}

export async function sendDraft(project, filename, afterReprocess) {
  const plan = await loadPlan(filename);
  if (afterReprocess !== undefined) {
    const { verifyReprocessDraft } = await import('./skill-reprocess.mjs');
    await verifyReprocessDraft(project, afterReprocess, plan);
  }
  const bySource = new Map();
  plan.clips.forEach((clip, index) => {
    if (clip.start_frame === undefined) return;
    if (!bySource.has(clip.source_id)) bySource.set(clip.source_id, []);
    bySource.get(clip.source_id).push(index);
  });
  if (bySource.size) {
    const { resolveFrameRanges } = await import('./prepare.mjs');
    const catalog = await projectRequest(project, 'skill-connections/sources');
    for (const [id, indices] of bySource) {
      const hosted = catalog.sources?.find(entry => entry.source_id === id);
      if (catalog.project_id !== project.toLowerCase() || !hosted || hosted.version !== plan.source_versions[id]) {
        throw new Error('Review the current source version before submitting a frame range.');
      }
      const binding = await readBinding(project, id);
      const resolved = await resolveFrameRanges(binding.original, binding.sha256, indices.map(i => plan.clips[i]));
      if (hosted.file_name !== resolved.audio || !resolved.audio || resolved.ranges.length !== indices.length) {
        throw new Error('The indexed frames do not belong to the bound project WAV.');
      }
      indices.forEach((i, n) => {
        const { start_frame, end_frame } = plan.clips[i];
        const { start_s, end_s } = resolved.ranges[n];
        plan.clips[i] = {source_id: id, start_s, end_s, source_frames: {start_frame, end_frame}};
      });
    }
  }
  return sendPlan(project, plan);
}

async function sendPlan(project, plan) {
  if (Buffer.byteLength(JSON.stringify(plan)) > maxPlan) throw new Error('The resolved proposal exceeds 32 KiB.');
  const result = await projectRequest(project, 'skill-drafts', {
    method: 'POST', body: JSON.stringify(plan), headers: { 'Content-Type': 'application/json' },
  });
  if (result.project_id !== project.toLowerCase() || !uuid.test(result.draft_id)) {
    throw new Error('Laicut returned an invalid draft identity.');
  }
  const receipt = { project_id: result.project_id, draft_id: result.draft_id,
    editor_url: 'https://www.laicut.com/editor/' + result.project_id + '?draft=' + result.draft_id };
  if (result.supports_job_receipts) {
    const { trackJob } = await import('./skill-events.mjs');
    receipt.notification = await trackJob(result.project_id, { kind: 'draft_selection', draft_id: result.draft_id });
  }
  return receipt;
}

export async function collectScript(link) {
  let url;
  try { url = new URL(link); } catch { throw new Error('Provide the Editor link returned by send-draft.'); }
  const parts = url.pathname.split('/');
  const entries = [...url.searchParams.entries()];
  if (url.origin !== 'https://www.laicut.com' || url.username || url.password || url.hash ||
      parts.length !== 3 || parts[1] !== 'editor' || !uuid.test(parts[2]) ||
      entries.length !== 1 || entries[0][0] !== 'draft' || !uuid.test(entries[0][1])) {
    throw new Error('Choose the exact Laicut Editor draft link.');
  }
  const project = parts[2].toLowerCase();
  const draft = entries[0][1].toLowerCase();
  const { draftProof, rememberSelection } = await import('./skill-events.mjs');
  const selected = await projectRequest(project, 'skill-drafts/' + draft + '/selection', {
    headers: await draftProof(project, draft), bytes: 8 * 1024 * 1024 });
  if (selected.success !== true || selected.project_id !== project || selected.draft_id !== draft ||
      !uuid.test(selected.script_id) || selected.instructions?.id !== selected.script_id) {
    throw new Error('Laicut returned an invalid saved Script selection.');
  }
  const bytes = Buffer.from(JSON.stringify({ success: true, instructions: selected.instructions }));
  const retained = await retainScript(project, selected.script_id, bytes);
  if (!selected.selection_fingerprint) return retained;
  const cloud = await rememberSelection(project, retained, { draft_id: draft, script_id: selected.script_id,
    selection_fingerprint: selected.selection_fingerprint });
  return { ...retained, cloud_render: cloud };
}

export async function sendPreview(project, id, credential) {
  if (!sourceId.test(id)) throw new Error('Provide a project source ID.');
  const binding = await readBinding(project, id);
  credential ??= await storedToken(project);
  const context = await projectRequest(project, 'skill-connections/sources', { credential });
  if (context.allow_previews !== true) throw new Error('The project owner must enable preview uploads for this connection.');
  const source = context.sources.find(source => source.source_id === id);
  if (!source) throw new Error('This source is no longer attached to the project.');
  const { preparePreview } = await import('./prepare.mjs');
  const preview = await preparePreview(binding.original, binding.sha256);
  if (source.file_name !== preview.audio) throw new Error('The project source does not match this prepared audio upload.');
  const bytes = await readPrivateFile(preview.path, 96_000_000);
  if (bytes.length !== preview.size_bytes || createHash('sha256').update(bytes).digest('hex') !== preview.sha256) {
    throw new Error('The prepared preview changed. No preview was sent.');
  }
  const reply = await projectRequest(project, 'skill-previews/' + id, {
    credential, method: 'PUT', body: bytes, headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(bytes.length),
      ...previewAudioHeader(preview.audio) },
  });
  if (reply.source_id !== id || reply.size_bytes !== bytes.length) throw new Error('Laicut did not confirm the preview.');
  return { project_id: project.toLowerCase(), source_id: id, size_bytes: bytes.length };
}
