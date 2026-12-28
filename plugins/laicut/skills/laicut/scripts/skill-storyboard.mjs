import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { readBinding } from './bind-source.mjs';
import { preparedScenes } from './prepare.mjs';
import { readPrivateFile, uuid } from './private-state.mjs';
import { projectRequest, storedToken } from './skill-connection.mjs';

async function readDescriptions(filename, project, sourceId, scenes) {
  const file = await open(filename, constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_RDONLY);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 5 * 1024 * 1024) throw new Error('Choose a scene description JSON file up to 5 MiB.');
    const data = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await file.read(data, offset, data.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== stat.size) throw new Error('The scene descriptions changed while being read.');
    let input;
    try { input = JSON.parse(data.toString('utf8', 0, offset)); } catch { throw new Error('Invalid description JSON.'); }
    if (!input || input.project_id !== project || input.source_id !== sourceId) {
      throw new Error('The reviewed descriptions do not match the selected project and source.');
    }
    if (!Array.isArray(input.scenes) || input.scenes.length !== scenes.length) throw new Error('Supply a reviewed description for every scene.');
    const entries = new Map();
    for (const row of input.scenes) {
      if (!row || typeof row.scene_id !== 'string' || entries.has(row.scene_id) ||
          typeof row.description !== 'string' || !row.description.trim() || [...row.description.trim()].length > 512) {
        throw new Error('Each scene needs a distinct ID and a description of 1–512 characters.');
      }
      entries.set(row.scene_id, row.description.trim());
    }
    return entries;
  } finally { await file.close(); }
}

export async function sendStoryboard(project, id, file) {
  if (!uuid.test(project) || !/^src_(?:0|[1-9]\d{0,7})$/.test(id)) throw new Error('Choose a project and source.');
  const route = 'skill-storyboards/' + id;
  project = project.toLowerCase();
  const credential = await storedToken(project);
  const catalog = await projectRequest(project, 'skill-connections/sources', { credential });
  const hosted = catalog.sources?.find(item => item.source_id === id);
  if (catalog.project_id !== project || catalog.allow_storyboard !== true || !hosted) {
    throw new Error('The owner must authorize storyboard transfer for this source.');
  }
  if (catalog.allow_previews === true) {
    const preview = await projectRequest(project, 'skill-connections/sources/' + id + '/preview', { credential });
    if (preview.project_id !== project || preview.source_id !== id || preview.ready !== true) {
      throw new Error('Confirm the approved review video with resume before sending scene descriptions.');
    }
  }
  const current = await projectRequest(project, route, { credential });
  if (current.project_id !== project.toLowerCase() || current.source_id !== id) throw new Error('Unexpected storyboard identity.');
  const binding = await readBinding(project, id);
  const local = await preparedScenes(binding.original, binding.sha256);
  if (local.audio !== hosted.file_name) throw new Error('The storyboard does not match the approved audio source.');
  const descriptions = await readDescriptions(file, project, id, local.scenes);
  const images = [];
  const scenes = [];
  for (const [index, row] of local.scenes.entries()) {
    const sceneId = 'scene_' + (index + 1);
    if (!descriptions.has(sceneId)) throw new Error('Missing description for ' + sceneId);
    const entry = { start: row.start, end: row.end, keyframe_time: row.keyframe_time, start_frame: row.start_frame,
      end_frame: row.end_frame, keyframe_frame: row.keyframe_frame, start_pts: row.start_pts, end_pts: row.end_pts,
      keyframe_pts: row.keyframe_pts, description: descriptions.get(sceneId) };
    if (row.keyframe) {
      const stem = 'shot-' + String(index + 1).padStart(5, '0') + '-frame-' + String(row.keyframe_frame).padStart(8, '0');
      const name = row.keyframe;
      if (![stem + '.png', stem + '.jpg'].includes(name) || images.length >= 16) throw new Error('Unexpected prepared frame reference.');
      const bytes = await readPrivateFile(path.join(local.dir, name), 65536);
      if (createHash('sha256').update(bytes).digest('hex') !== row.keyframe_sha256) {
        throw new Error('A prepared frame changed before publication.');
      }
      const mime_type = name.endsWith('.png') ? 'image/png' : 'image/jpeg';
      entry.image = { mime_type, data: bytes.toString('base64') };
      images.push({ scene_number: index + 1, keyframe_frame: row.keyframe_frame, keyframe_pts: row.keyframe_pts, mime_type });
    }
    scenes.push(entry);
  }
  if (!images.length) throw new Error('No representative frame is ready for this source.');
  const body = JSON.stringify({ audio: local.audio, frame_clock: local.frame_clock, scenes });
  if (Buffer.byteLength(body) > 8 * 1024 * 1024) throw new Error('The storyboard exceeds the 8 MiB transfer budget.');
  const sent = await projectRequest(project, route, { credential, method: 'PUT', body, headers: { 'Content-Type': 'application/json' } });
  const verified = await projectRequest(project, route, { credential });
  if (verified.project_id !== project.toLowerCase() || verified.source_id !== id || verified.ready !== true ||
      verified.image_count !== images.length || verified.scene_count !== scenes.length || verified.described_count !== scenes.length ||
      !verified.frame_clock || Object.entries(local.frame_clock).some(([k, v]) => verified.frame_clock[k] !== v) ||
      !Array.isArray(verified.images) || verified.images.length !== images.length || images.some((image, i) => {
        const saved = verified.images[i];
        return !saved || Object.entries(image).some(([k, v]) => saved[k] !== v) || !/^[a-f0-9]{64}$/.test(saved.sha256) ||
          !Number.isSafeInteger(saved.size_bytes) || saved.size_bytes <= 0 || saved.size_bytes > 65536;
      }) ||
      !/^[a-f0-9]{64}$/.test(verified.digest) || sent.digest !== verified.digest) {
    throw new Error('Laicut has not confirmed the complete reviewed storyboard.');
  }
  return verified;
}
