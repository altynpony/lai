import path from 'node:path';
import { fingerprintOriginal } from './prepare.mjs';
import { keyDirectory, projectDirectory, readPrivateFile, replacePrivate, uuid, writeImmutable } from './private-state.mjs';

/** Where this computer last saw the original of a recording: { original, sha256 } or null. Kept beside the project's key. */
export async function knownOnComputer(projectId, sourceId) {
  try {
    const entry = JSON.parse((await readPrivateFile(path.join(await keyDirectory(projectId), 'originals.json'), 256 * 1024)).toString('utf8'))?.[sourceId];
    return typeof entry?.original === 'string' && path.isAbsolute(entry.original) && /^[a-f0-9]{64}$/.test(entry.sha256 ?? '') ? { original: entry.original, sha256: entry.sha256 } : null;
  } catch { return null; }
}
async function rememberOnComputer(projectId, sourceId, original, sha256) {
  try {
    const dir = await keyDirectory(projectId, true);
    let all = {};
    try { all = JSON.parse((await readPrivateFile(path.join(dir, 'originals.json'), 256 * 1024)).toString('utf8')) ?? {}; } catch { /* the first one */ }
    if (all[sourceId]?.original === original && all[sourceId]?.sha256 === sha256) return;
    all[sourceId] = { original, sha256 };
    await replacePrivate(dir, 'originals.json', Buffer.from(JSON.stringify(all)));
  } catch { /* a convenience: the folder's own record is the one that counts */ }
}

function checkIds(projectId, sourceId) {
  if (typeof projectId !== 'string' || !uuid.test(projectId) ||
      typeof sourceId !== 'string' || !/^src_(0|[1-9][0-9]{0,7})$/.test(sourceId)) {
    throw new Error('Provide the project UUID and an exact project source ID such as src_0.');
  }
}

export async function bindSource(projectId, sourceId, filename, expectedSha256) {
  checkIds(projectId, sourceId);
  const { original, sha256 } = await fingerprintOriginal(filename);
  if (expectedSha256 !== undefined && sha256 !== expectedSha256) throw new Error('The original no longer matches the approved source.');
  const prior = await findBinding(projectId, sourceId);
  if (prior && prior.sha256 !== sha256) throw new Error('This is a different file from the original of this recording.');
  const record = { schema_version: 1, project_id: projectId.toLowerCase(), source_id: sourceId, original, sha256 };
  const bytes = Buffer.from(JSON.stringify(record) + '\n');
  try {
    const dir = await projectDirectory(projectId, 'bindings', true);
    // The fingerprint of a recording never changes; the place of the file may.
    if (prior && prior.original !== original) await replacePrivate(dir, sourceId + '.json', bytes);
    else await writeImmutable(dir, sourceId + '.json', bytes);
  } catch (error) {
    if (error.code) throw new Error('Could not save the private source binding.');
    throw error;
  }
  await rememberOnComputer(record.project_id, sourceId, original, sha256);
  return { project_id: record.project_id, source_id: sourceId, sha256 };
}

/** The binding, or null when this recording has none here. */
export async function findBinding(projectId, sourceId) {
  checkIds(projectId, sourceId);
  let record;
  try {
    const dir = await projectDirectory(projectId, 'bindings');
    const bytes = await readPrivateFile(path.join(dir, sourceId + '.json'), 32 * 1024);
    record = JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    if (error.code || error instanceof SyntaxError) throw new Error('Could not read the private source binding.');
    throw error;
  }
  if (record?.schema_version !== 1 || record.project_id !== projectId.toLowerCase() ||
      record.source_id !== sourceId || typeof record.original !== 'string' || !path.isAbsolute(record.original) ||
      record.original.includes('\0') || typeof record.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(record.sha256)) {
    throw new Error('The private source binding is invalid.');
  }
  // Render checks the media snapshot against this fingerprint before using it.
  return { original: record.original, sha256: record.sha256 };
}

export async function readBinding(projectId, sourceId) {
  const binding = await findBinding(projectId, sourceId);
  if (!binding) throw new Error('This project source needs a local original. Run originals to find it.');
  return binding;
}
