import { createHash, randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fetchTranscript, projectPairingSteps, readSettingsFile, settingsForFile } from './skill-audio.mjs';
import { projectDirectory, readPrivateFile, uuid, writeImmutable } from './private-state.mjs';
import { projectRequest } from './skill-connection.mjs';

const version = /^[a-f0-9]{64}$/;
const sourceId = /^src_(?:0|[1-9]\d{0,7})$/;
const active = new Set(['queued', 'processing']);
const ended = new Set(['failed', 'cancelled', 'expired', 'stale', 'revoked', 'unavailable']);
const states = new Set(['awaiting_approval', 'ready', ...active, ...ended]);
const actions = { stale: 'review_current_source_version', revoked: 'check_project_authorization',
  unavailable: 'check_source_in_project', expired: 'review_expired_request', failed: 'review_run_in_activity',
  cancelled: 'review_cancelled_run', awaiting_approval: 'open_owner_approval' };

function transient(error) {
  return error.code === 'LAICUT_TRANSPORT' || [429, 500, 502, 503, 504].includes(error.status);
}

async function interrupted(local, error) {
  let status, next;
  if (error.status === 429) { status = 'rate_limited'; next = 'check_outstanding_requests'; }
  else if (transient(error)) { status = error.status ? 'temporarily_unavailable' : 'connection_interrupted'; next = 'resume'; }
  else if (error.status === 401) { status = 'authorization_required'; next = 'restore_project_connection'; }
  else if (error.status === 403) { status = 'access_denied'; next = 'review_project_permission'; }
  else if (error.status === 404) { status = 'request_unavailable'; next = 'check_request_and_project_access'; }
  else if (error.status === 409) { status = 'request_conflict'; next = 'review_current_source_and_request'; }
  else throw error;
  const run = await optional(local.dir, 'run_' + local.request_id + '.json');
  const result = await optional(local.dir, 'result_' + local.request_id + '.json');
  const resumeArgs = ['--project', local.project_id, '--request', local.request_id];
  let recovery;
  if ([401,403].includes(error.status)) recovery = [...await projectPairingSteps(local.project_id), { command: 'resume', arguments: resumeArgs }];
  if (error.status === 404 && !run && await optional(local.dir, 'accepted_' + local.request_id + '.json')) {
    recovery = [{ command: 'reprocess', arguments: ['--project', local.project_id, '--retry-of', local.request_id],
      condition: 'server_verifies_previous_proposal_expired_or_revoked_without_a_run' }];
  }
  return { project_id: local.project_id, request_id: local.request_id, source_id: local.body.source_id,
    status, last_http_status: error.status ?? null, run_id: run?.run_id ?? null, result_version: result?.version ?? null,
    next, arguments: resumeArgs, ...(recovery ? { recovery } : {}) };
}

function projectId(value) {
  if (typeof value !== 'string' || !uuid.test(value)) throw new Error('Choose the exact project UUID.');
  return value.toLowerCase();
}

async function optional(dir, name) {
  try { return JSON.parse(await readPrivateFile(path.join(dir, name), 8192)); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    if (error instanceof SyntaxError) throw new Error('Invalid private reprocess record.');
    throw error;
  }
}

function record(dir, name, data) {
  return writeImmutable(dir, name, Buffer.from(JSON.stringify(data)));
}

function seconds(input) {
  if (!/^(?:0|[1-9]\d{0,6})(?:\.\d{1,3})?$/.test(input ?? '')) throw new Error('Use nonnegative source seconds with up to three decimal places.');
  return Number(input);
}

async function requestBody(options) {
  const source = options['source-id'];
  if (!sourceId.test(source ?? '') || !version.test(options.version ?? '') || !options.settings) {
    throw new Error('Specify one source, its reviewed version and the transcription settings file.');
  }
  const input = await readSettingsFile(options.settings);
  if (!input || input.transcription_language_mode !== 'hint' || typeof input.transcription_language !== 'string' ||
      typeof input.skip_diarization !== 'boolean' || typeof input.mark_hesitations !== 'boolean') {
    throw new Error('Choose an explicit language, One speaker or Detect speakers, and the hesitation setting.');
  }
  const settings = settingsForFile(input);
  if (input.mark_hesitations !== settings.mark_hesitations) throw new Error('The chosen language has no reviewed hesitation sample. Set mark_hesitations to false.');
  if (settings.transcription_prompt) settings.transcription_prompt = settings.transcription_prompt.trim().replace(/\s+/gu, ' ');
  const body = { source_id: source, source_version: options.version, mode: 'whole', settings };
  if (options.start !== undefined || options.end !== undefined) {
    body.mode = 'range';
    body.start_s = seconds(options.start);
    body.end_s = seconds(options.end);
    if (body.end_s <= body.start_s) throw new Error('The end of the repair must follow its start.');
  }
  return body;
}

function checkedLocal(value, project) {
  if (!value || value.project_id !== project || !uuid.test(value.request_id) || !sourceId.test(value.body?.source_id) ||
      !version.test(value.body?.source_version)) throw new Error('Invalid private reprocess request.');
  return value;
}

async function findRequests(project, id) {
  if (id !== undefined && !uuid.test(id)) throw new Error('Choose the saved reprocess request UUID.');
  const dir = await projectDirectory(project, 'reprocess');
  const found = [];
  for (const name of await readdir(dir)) {
    if (!/^request_[a-f0-9]{64}\.json$/.test(name)) continue;
    const item = checkedLocal(await optional(dir, name), project);
    if (!id || item.request_id === id.toLowerCase()) found.push({ dir, ...item });
  }
  if (!found.length) throw new Error('There is no matching local reprocess request in this project.');
  return found;
}

function validateReceipt(local, receipt) {
  const { body, project_id, request_id } = local;
  const url = 'https://www.laicut.com/skill-reprocess/' + project_id + '/' + request_id;
  if (!receipt || receipt.project_id !== project_id || receipt.request_id !== request_id ||
      receipt.file_name !== local.file_name || receipt.duration_s !== local.duration_s || (receipt.retry_of ?? null) !== (body.retry_of ?? null) ||
      receipt.source_id !== body.source_id || receipt.source_version !== body.source_version || receipt.mode !== body.mode ||
      !states.has(receipt.status) || !version.test(receipt.digest ?? '') || !Number.isFinite(receipt.duration_s) || receipt.duration_s <= 0 ||
      receipt.start_s !== (body.start_s ?? 0) || receipt.end_s !== (body.end_s ?? receipt.duration_s) ||
      receipt.end_s > receipt.duration_s || !receipt.settings ||
      Object.keys(body.settings).some(k => receipt.settings[k] !== body.settings[k]) ||
      receipt.billing?.mode !== (body.mode === 'whole' ? 'standard_processing' : 'unbilled_range') ||
      receipt.billing.estimated_seconds !== (body.mode === 'whole' ? Math.max(1, Math.ceil(receipt.duration_s)) : 0) ||
      (receipt.approval_url != null && receipt.approval_url !== url) || !Number.isFinite(Date.parse(receipt.expires_at)) ||
      (receipt.run_id !== null && !uuid.test(receipt.run_id)) ||
      ((active.has(receipt.status) || receipt.status === 'ready') && !receipt.run_id) ||
      (receipt.status === 'awaiting_approval' && receipt.run_id !== null) || typeof receipt.is_current !== 'boolean' ||
      (receipt.status === 'ready' ? !version.test(receipt.result_version ?? '') : receipt.result_version != null)) {
    throw new Error('Laicut returned a different reprocess request, run, settings or result.');
  }
  return { project_id, request_id, source_id: body.source_id, reviewed_version: body.source_version, mode: body.mode,
    start_s: receipt.start_s, end_s: receipt.end_s, status: receipt.status, run_id: receipt.run_id,
    result_version: receipt.result_version ?? null, is_current: receipt.is_current, expires_at: receipt.expires_at,
    billing: { mode: receipt.billing.mode, estimated_seconds: receipt.billing.estimated_seconds },
    ...(receipt.supports_job_receipts === true ? { supports_job_receipts: true } : {}),
    ...(actions[receipt.status] ? { next: actions[receipt.status] } : {}),
    ...(receipt.status === 'expired' && !receipt.run_id ? { recovery: [{ command: 'reprocess',
      arguments: ['--project', project_id, '--retry-of', request_id] }] } : {}),
    ...(receipt.status === 'awaiting_approval' ? { approval_url: url } : {}) };
}

async function observed(local, method = 'GET') {
  const priorId = method === 'GET' ? local.request_id : local.body.retry_of;
  const proof = priorId ? await optional(local.dir, 'accepted_' + priorId + '.json') : null;
  if (proof && !version.test(proof.digest)) throw new Error('Invalid private proposal receipt.');
  if (method === 'PUT' && local.body.retry_of && !proof) throw new Error('The previous approval receipt is required to replace an expired proposal.');
  const headers = proof ? { 'X-Laicut-Reprocess-Receipt': proof.digest } : {};
  const options = method === 'GET' ? { headers } : { method, headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(local.body) };
  const raw = await projectRequest(local.project_id, 'skill-reprocess/' + local.request_id, options);
  const receipt = validateReceipt(local, raw);
  await record(local.dir, 'accepted_' + local.request_id + '.json', { digest: raw.digest });
  // These immutable pins are written before fetching text. Losing a later
  // response never changes which paid run or transcript we are waiting for.
  const runFile = 'run_' + local.request_id + '.json';
  const prior = await optional(local.dir, runFile);
  if (prior && prior.run_id !== receipt.run_id) throw new Error('The reprocess run identity changed.');
  if (receipt.run_id) await record(local.dir, runFile, { run_id: receipt.run_id });
  if (receipt.status === 'ready') await record(local.dir, 'result_' + local.request_id + '.json', { run_id: receipt.run_id, version: receipt.result_version });
  return receipt;
}

export async function startReprocess(options) {
  const project = projectId(options.project);
  const retry = options['retry-of'];
  const previous = retry === undefined ? null : (await findRequests(project, retry))[0];
  let body;
  if (previous && Object.keys(options).every(k => ['project', 'retry-of'].includes(k))) {
    const { retry_of, ...saved } = previous.body;
    body = saved;
  } else body = await requestBody(options);
  if (previous) {
    if (previous.body.source_id !== body.source_id) throw new Error('Choose the original source when retrying a request.');
    let prior;
    try { prior = await observed(previous); }
    catch (error) {
      if (error.status !== 404 || !await optional(previous.dir, 'accepted_' + previous.request_id + '.json') ||
          await optional(previous.dir, 'run_' + previous.request_id + '.json')) throw error;
      // A rotated grant cannot inspect an unapproved old proposal. The API
      // verifies the receipt and absence of a run before making a successor.
    }
    if (prior && !ended.has(prior.status)) throw new Error('Only a finished unsuccessful request can be retried with a new approval.');
    if (!prior?.run_id) {
      const { retry_of, ...priorBody } = previous.body;
      if (JSON.stringify(priorBody) !== JSON.stringify(body)) throw new Error('A replacement must retain the original version, range and transcription settings.');
      body.retry_of = previous.request_id;
    }
  }
  const dir = await projectDirectory(project, 'reprocess', true);
  const hash = createHash('sha256').update(JSON.stringify([body, retry ?? null])).digest('hex');
  const name = 'request_' + hash + '.json';
  let item = await optional(dir, name);
  if (!item) {
    let catalog;
    try { catalog = await projectRequest(project, 'skill-connections/sources'); }
    catch (error) {
      if (error.status === 401 || error.status === 403 || error.code === 'ENOENT') {
        return { status: error.status === 403 ? 'access_denied' : 'authorization_required', project_id: project,
          source_id: body.source_id, proposal_submitted: false, recovery: await projectPairingSteps(project) };
      }
      throw error;
    }
    const source = catalog.sources?.find(s => s.source_id === body.source_id);
    if (catalog.project_id !== project || !source || source.version !== body.source_version) throw new Error('Review the current, authorized source version before requesting reprocessing.');
    if (body.mode === 'range' && !(Number.isFinite(source.duration_s) && body.end_s <= source.duration_s && (body.start_s > 0 || body.end_s < source.duration_s))) {
      throw new Error('Choose a strict subrange inside the original, or omit both bounds for the whole source.');
    }
    if (!Number.isFinite(source.duration_s) || source.duration_s <= 0) throw new Error('The original source duration is unavailable.');
    item = { project_id: project, request_id: randomUUID(), file_name: source.file_name ?? null, duration_s: source.duration_s, body };
    try { await record(dir, name, item); }
    catch (error) { const winner = await optional(dir, name); if (!winner) throw error; item = winner; }
  }
  const local = { dir, ...checkedLocal(item, project) };
  if (JSON.stringify(local.body) !== JSON.stringify(body)) throw new Error('Private reprocess request changed.');
  try {
    const receipt = await readOrSubmit(local, true);
    if (receipt.supports_job_receipts) {
      const { trackJob } = await import('./skill-events.mjs');
      const proof = await optional(local.dir, 'accepted_' + local.request_id + '.json');
      receipt.notification = await trackJob(project, { kind: 'reprocess', request_id: local.request_id }, { priorProof: proof?.digest });
    }
    return receipt;
  } catch (error) { return interrupted(local, error); }
}

async function readOrSubmit(local, submit) {
  try { return await observed(local); }
  catch (error) {
    if (error.status !== 404) throw error;
    if (await optional(local.dir, 'accepted_' + local.request_id + '.json')) throw error;
    if (submit) return observed(local, 'PUT');
    return { project_id: local.project_id, request_id: local.request_id, source_id: local.body.source_id,
      status: 'not_submitted', next: 'resume' };
  }
}

async function retainResult(local, receipt) {
  if (receipt.status !== 'ready') return receipt;
  if (!receipt.is_current) return { ...receipt, transcript: { status: 'superseded' } };
  const catalog = await projectRequest(local.project_id, 'skill-connections/sources');
  const entry = catalog.sources?.find(item => item.source_id === local.body.source_id);
  if (catalog.project_id !== local.project_id || !entry || entry.version !== receipt.result_version) {
    return { ...receipt, is_current: false, transcript: { status: 'superseded_or_unavailable' } };
  }
  if (!entry.can_read_transcript) return { ...receipt, transcript: { status: 'requires_transcript_permission' } };
  const name = 'read_' + local.request_id + '.json';
  const prior = await optional(local.dir, name);
  if (prior) {
    const dir = await projectDirectory(local.project_id, 'transcripts');
    const filename = path.join(dir, local.body.source_id + '_' + receipt.result_version + '.json');
    let bytes;
    try { bytes = await readPrivateFile(filename, 65 * 1024 * 1024); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (prior.version !== receipt.result_version || prior.run_id !== receipt.run_id ||
        (bytes && prior.sha256 !== createHash('sha256').update(bytes).digest('hex'))) throw new Error('The saved reprocess transcript changed.');
    if (bytes) return { ...receipt, transcript: { status: 'saved', project_id: local.project_id, source_id: local.body.source_id,
      version: prior.version, segment_count: prior.segment_count, file: path.relative(process.cwd(), filename) } };
  }
  let saved;
  try { saved = await fetchTranscript(local.project_id, local.body.source_id, receipt.result_version); }
  catch (error) {
    if (error.code === 'LAICUT_TRANSCRIPT_PERMISSION') return { ...receipt, transcript: { status: 'requires_transcript_permission' } };
    if (error.code !== 'LAICUT_TRANSCRIPT_SUPERSEDED' && ![404,409].includes(error.status)) throw error;
    const latest = await observed(local);
    if (latest.status !== 'ready') return latest;
    if (!latest.is_current) return { ...latest, transcript: { status: 'superseded' } };
    throw error;
  }
  const sha256 = createHash('sha256').update(await readPrivateFile(saved.file, 65 * 1024 * 1024)).digest('hex');
  await record(local.dir, name, { run_id: receipt.run_id, version: saved.version, sha256, segment_count: saved.segment_count });
  return { ...receipt, transcript: { status: 'saved', ...saved } };
}

export async function reprocessStatus(project, id, { resume = false, wait = false, pause = delay } = {}) {
  project = projectId(project);
  const pending = await findRequests(project, id);
  if (wait && (!resume || pending.length !== 1)) throw new Error('Choose one reprocess request for resume --wait.');
  const requests = [];
  for (const local of pending) {
    try {
      let current = await readOrSubmit(local, resume);
      let interval = 60000;
      const until = Date.now() + 24 * 60 * 60 * 1000;
      while (wait && active.has(current.status) && Date.now() < until) {
        await pause(interval);
        interval = Math.min(interval * 2, 300000);
        for (let attempt = 0; ; attempt++) {
          try { current = await observed(local); break; }
          catch (error) {
            if (!transient(error) || attempt >= 2) throw error;
            await pause(30_000);
          }
        }
      }
      requests.push(resume ? await retainResult(local, current) : current);
    } catch (error) { requests.push(await interrupted(local, error)); }
  }
  return requests.length === 1 ? requests[0] : { project_id: project, requests };
}

export async function verifyReprocessDraft(project, ids, plan) {
  const selected = Array.isArray(ids) ? ids : [ids];
  if (!selected.length || selected.length > 160 || selected.some(id => typeof id !== 'string' || !uuid.test(id))) {
    throw new Error('Choose up to 160 reviewed reprocess request UUIDs.');
  }
  const requests = await findRequests(projectId(project));
  const covered = new Set(), matches = [];
  for (const id of new Set(selected.map(value => value.toLowerCase()))) {
    const local = requests.find(entry => entry.request_id === id);
    const source = local?.body.source_id;
    if (!local || !Object.hasOwn(plan.source_versions, source)) throw new Error('A selected reprocess request does not belong to a source used by this plan.');
    if (covered.has(source)) throw new Error('Choose one reviewed reprocess result per source in the draft.');
    covered.add(source);
    matches.push(local);
  }
  for (const local of matches) {
    const receipt = await observed(local);
    const read = await optional(local.dir, 'read_' + local.request_id + '.json');
    if (receipt.status !== 'ready' || !receipt.is_current || !read || read.run_id !== receipt.run_id ||
        read.version !== receipt.result_version || plan.source_versions[receipt.source_id] !== receipt.result_version) {
      throw new Error('Read the exact completed reprocess transcript with resume and use its version in this draft.');
    }
  }
}
