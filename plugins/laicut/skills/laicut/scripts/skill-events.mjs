import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { spawnSync } from 'node:child_process';
import { checkWriter, processAlive, writerIdentity } from './render-driver.mjs';
import { projectDirectory, readPrivateFile, replacePrivate, uuid, writeImmutable } from './private-state.mjs';
import { projectRequest } from './skill-connection.mjs';

const sha = /^[a-f0-9]{64}$/;
const source = /^src_(?:0|[1-9]\d{0,7})$/;
const statuses = new Set(['pending', 'ready', 'failed', 'cancelled', 'unavailable']);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const persist = (dir, name, value) => writeImmutable(dir, name, Buffer.from(JSON.stringify(value)));

async function optional(dir, name) {
  try { return JSON.parse(await readPrivateFile(path.join(dir, name), 8192)); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
function ownerUrl(project, target) {
  if (target.kind === 'draft_selection') return 'https://www.laicut.com/editor/' + project + '?draft=' + target.draft_id;
  return 'https://www.laicut.com/' + (target.kind === 'local_render'
    ? 'editor/' + project + '?script=' + target.script_id : 'projects/' + project);
}

function targetValid(t) {
  if (!t || typeof t !== 'object') return false;
  switch (t.kind) {
    case 'source_analysis': return source.test(t.source_id) && (!t.intake_id || uuid.test(t.intake_id));
    case 'reprocess': return uuid.test(t.request_id);
    case 'draft_selection': return uuid.test(t.draft_id);
    case 'cloud_render':
      if (t.render_id) return uuid.test(t.render_id);
      // A selected saved Script can also be rendered later by its owner in Laicut.
    case 'local_render': return uuid.test(t.draft_id) && uuid.test(t.script_id) && sha.test(t.selection_fingerprint);
    default: return false;
  }
}

function validateReceipt(job, r) {
  const t = job.target;
  if (r?.watch_id !== job.id || r.project_id !== job.project || r.kind !== t.kind ||
      !statuses.has(r.status) || r.owner_url !== ownerUrl(job.project, t) ||
      ['source_id','request_id','render_id','draft_id','script_id'].some(k => t[k] && r[k] !== t[k]) ||
      ['run_id','render_id','draft_id','script_id','request_id'].some(k => r[k] != null && !uuid.test(r[k])) ||
      (r.source_id != null && !source.test(r.source_id)) || (t.kind === 'draft_selection' && r.status === 'ready' && !r.script_id) ||
      (r.status === 'pending' ? r.event != null : !r.event || !uuid.test(r.event.event_id) ||
        r.event.status !== r.status || typeof r.event.acknowledged !== 'boolean')) {
    throw new Error('Laicut returned a different job or notification.');
  }
  return { project_id: job.project, watch_id: job.id, kind: t.kind, status: r.status,
    owner_url: r.owner_url, ...Object.fromEntries(['source_id','request_id','run_id','render_id','draft_id','script_id']
      .filter(k => r[k] != null).map(k => [k,r[k]])),
    ...(sha.test(r.version ?? r.result_version ?? '') ? { result_version: r.version ?? r.result_version } : {}),
    event: r.event ? { event_id: r.event.event_id, status: r.status, acknowledged: r.event.acknowledged } : null };
}

function checked(dir, data, project) {
  if (!data || data.project !== project || !uuid.test(data.id) || !sha.test(data.key) || !targetValid(data.target)) {
    throw new Error('Invalid private job receipt.');
  }
  return { ...data, dir };
}

async function saveWatch(project, target, identity, priorProof, destination) {
  if (!uuid.test(project) || !targetValid(target)) throw new Error('Choose a project and an exact analysis or render.');
  project = project.toLowerCase();
  const dir = await projectDirectory(project, 'events', true);
  const name = 'watch_' + hash(JSON.stringify([target, identity])) + '.json';
  let data = await optional(dir, name);
  if (!data) {
    data = { project, id: randomUUID(), key: randomBytes(32).toString('hex'), target };
    if (priorProof && sha.test(priorProof)) data.reprocess_proof = priorProof;
    if (destination) data.destination = destination;
    try { await persist(dir, name, data); }
    catch (error) { const previous = await optional(dir, name); if (!previous) throw error; data = previous; }
  }
  return checked(dir, data, project);
}

async function all(project) {
  if (!uuid.test(project)) throw new Error('Choose the exact project UUID.');
  project = project.toLowerCase();
  const dir = await projectDirectory(project, 'events', true);
  const names = (await readdir(dir)).filter(x => /^watch_[0-9a-f]{64}\.json$/.test(x));
  return await Promise.all(names.map(async n => ({ ...checked(dir, await optional(dir, n), project), record: n.slice(6, 70) })));
}

// Jobs of this project whose end the owner has not heard about yet, read from
// local records only. `waiting` says whether a live process already waits.
export async function openJobs(project, since) {
  const jobs = [];
  let waiting = false;
  for (const job of await all(project)) {
    const { mtimeMs } = await stat(path.join(job.dir, 'watch_' + job.record + '.json'));
    if (mtimeMs >= since && !await optional(job.dir, 'ack_' + job.id + '.json')) jobs.push({ watch_id: job.id, kind: job.target.kind });
    const waiter = await optional(job.dir, 'waiting.json');
    if (waiter && waiter.until > Date.now() && Number.isSafeInteger(waiter.process_id) && waiter.process_id > 0) {
      try { process.kill(waiter.process_id, 0); waiting = true; } catch { /* that process has ended */ }
    }
  }
  return jobs.map(job => ({ ...job, waiting }));
}

async function request(job, suffix, method, body) {
  const headers = { 'X-Laicut-Watch-Key': job.key, 'Content-Type': 'application/json' };
  if (job.reprocess_proof && method === 'PUT' && !suffix) headers['X-Laicut-Reprocess-Receipt'] = job.reprocess_proof;
  const r = await projectRequest(job.project, 'skill-watches/' + job.id + suffix, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body), bytes: 16384 });
  return validateReceipt(job, r);
}

async function sync(job) {
  const cached = await optional(job.dir, 'ack_' + job.id + '.json');
  if (cached) return validateReceipt(job, cached);
  const registered = 'registered_' + job.id + '.json';
  const exists = await optional(job.dir, registered);
  let r = exists ? null : await request(job, '', 'PUT', job.target);
  if (!exists) await persist(job.dir, registered, { watch_id: job.id });
  if (job.target.kind === 'local_render' && !await optional(job.dir, 'result_' + job.id + '.json')) {
    await recoverPublishedRender(job);
  }
  const result = job.target.kind === 'local_render' && await optional(job.dir, 'result_' + job.id + '.json');
  if (result && !await optional(job.dir, 'reported_' + job.id + '.json')) {
    r = await request(job, '/result', 'PUT', result);
    if (r.status !== result.status) throw new Error('Laicut has not confirmed the local render report.');
    await persist(job.dir, 'reported_' + job.id + '.json', { watch_id: job.id });
  }
  r ??= await request(job, '', 'GET');
  if (r.event?.acknowledged) await persist(job.dir, 'ack_' + job.id + '.json', r);
  return r;
}

function recoverable(job, error) {
  // The access ended and only the owner can say whether it should come back: a waiting command stops with that question.
  if (error?.code === 'LAICUT_ACCESS_ENDED') throw error;
  const retry = ['ENOENT','LAICUT_TRANSPORT'].includes(error.code) || [401,403,404,409,410,429,500,502,503,504].includes(error.status);
  if (!retry) throw error;
  const next = error.code === 'ENOENT' || [401,403].includes(error.status) ? 'restore_project_access' :
    [404,409,410].includes(error.status) ? 'review_job_access' : 'resume_events';
  return { project_id: job.project, watch_id: job.id, kind: job.target.kind, status: 'unconfirmed',
    owner_url: ownerUrl(job.project, job.target), http_status: error.status ?? null, next };
}
async function observe(job) {
  try { return await sync(job); } catch (error) { return recoverable(job, error); }
}

export async function trackJob(project, target, { identity = null, priorProof } = {}) {
  return observe(await saveWatch(project, target, identity, priorProof));
}

export async function draftProof(project, draft) {
  const known = (await all(project)).find(j => j.target.kind === 'draft_selection' && j.target.draft_id === draft);
  return known ? { 'X-Laicut-Watch-Id': known.id, 'X-Laicut-Watch-Key': known.key } : {};
}

export async function rememberSelection(project, selection, target) {
  if (!targetValid({ ...target, kind: 'local_render' }) || !sha.test(selection.sha256)) throw new Error('Invalid released Script.');
  const dir = await projectDirectory(project, 'events', true);
  const name = 'selection_' + selection.sha256 + '.json';
  await persist(dir, name, target);
  return trackJob(project, { kind: 'cloud_render', ...target });
}

/** What was collected for a selection (the draft and its fingerprint), read only; null when it came another way. */
export async function selectionTarget(selection) {
  const [project, script, snapshot] = selection.split('/');
  if (!uuid.test(project) || !uuid.test(script) || !sha.test(snapshot)) throw new Error('Invalid local render selection.');
  let dir;
  try { dir = await projectDirectory(project, 'events'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  const target = await optional(dir, 'selection_' + snapshot + '.json');
  return target && target.script_id === script ? target : null;
}
export async function localDelivery(selection, output) {
  const [project, script, snapshot] = selection.split('/');
  if (!uuid.test(project) || !uuid.test(script) || !sha.test(snapshot)) throw new Error('Invalid local render selection.');
  let dir;
  try { dir = await projectDirectory(project,'events'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  const target = await optional(dir, 'selection_' + snapshot + '.json');
  if (!target) return null;
  if (target.script_id !== script) throw new Error('Local render receipt belongs to a different Script.');
  // process_token tells this process from a later one with the same number.
  return saveWatch(project, { kind: 'local_render', ...target }, randomUUID(), null,
    { output: path.resolve(output), snapshot, ...await writerIdentity() });
}

async function writerState(job, destination) {
  let launcher = 'alive';
  if (typeof destination.process_token === 'string') {
    if (!await processAlive(destination.process_id, destination.process_token)) launcher = 'gone';
  } else {
    // A render that an earlier version started.
    try { process.kill(destination.process_id, 0); }
    catch (error) { if (error.code !== 'ESRCH') throw error; launcher = 'gone'; }
  }
  let state;
  try { state = await checkWriter(job.project, job.id, launcher); } catch { /* said below */ }
  if (!['starting','running','stopped'].includes(state)) {
    throw new Error('Could not verify the local renderer. Retry events in this workspace.');
  }
  return state;
}

async function publishedFileMatches(output, proof) {
  let file;
  try { file = await open(output, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) { if (['ENOENT','ENOTDIR','ELOOP'].includes(error.code)) return false; throw error; }
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size !== proof.size_bytes) return false;
    const digest = createHash('sha256');
    for await (const chunk of file.createReadStream({ autoClose: false })) digest.update(chunk);
    return digest.digest('hex') === proof.output_sha256;
  } finally { await file.close(); }
}

async function recoverPublishedRender(job) {
  const dest = job.destination;
  if (!dest || !Number.isSafeInteger(dest.process_id) || dest.process_id < 1 || !path.isAbsolute(dest.output)) {
    throw new Error('Invalid private render destination.');
  }
  const state = await writerState(job, dest);
  if (state === 'running') return;
  const proof = await optional(job.dir, 'proof_' + job.id + '.json');
  if (proof) {
    if (proof.script_sha256 !== dest.snapshot || !sha.test(proof.output_sha256) ||
        !Number.isSafeInteger(proof.size_bytes) || proof.size_bytes <= 0) throw new Error('Invalid private export receipt.');
    if (await publishedFileMatches(dest.output, proof)) {
      await persist(job.dir, 'result_' + job.id + '.json', { status: 'ready', selection_fingerprint: job.target.selection_fingerprint,
        output_sha256: proof.output_sha256, size_bytes: proof.size_bytes });
      return;
    }
  }
  if (state === 'stopped') await persist(job.dir, 'result_' + job.id + '.json', {
    status: 'failed', selection_fingerprint: job.target.selection_fingerprint });
}

export async function reportDelivery(job, result) {
  const data = { status: result.status, selection_fingerprint: job.target.selection_fingerprint };
  if (result.status === 'ready') {
    if (!sha.test(result.output_sha256) || !Number.isSafeInteger(result.size_bytes) || result.size_bytes < 1) {
      throw new Error('Cannot identify the completed export.');
    }
    Object.assign(data, { output_sha256: result.output_sha256, size_bytes: result.size_bytes });
  } else if (result.status === 'failed') {
    // The render may stop after publishing the MP4 but before reporting it.
    // Resolve the native proof before treating that transport failure as a failed export.
    if (await optional(job.dir, 'proof_' + job.id + '.json')) {
      await recoverPublishedRender(job);
      const recovered = await optional(job.dir, 'result_' + job.id + '.json');
      if (recovered) {
        const delivery = await observe(job);
        if (recovered.status === 'ready') delivery.recovered_file = {
          output_sha256: recovered.output_sha256, size_bytes: recovered.size_bytes };
        return delivery;
      }
    }
  } else throw new Error('Invalid local render outcome.');
  await persist(job.dir, 'result_' + job.id + '.json', data);
  return observe(job);
}

export async function acknowledge(project, id, event) {
  if (!uuid.test(id) || !uuid.test(event)) throw new Error('Choose the exact watch and event IDs.');
  const job = (await all(project)).find(j => j.id === id);
  if (!job) throw new Error('This workspace has no such job receipt.');
  const cached = await optional(job.dir, 'ack_' + id + '.json');
  if (cached?.event?.event_id === event) return validateReceipt(job, cached);
  const r = await request(job, '/ack', 'PUT', { event_id: event });
  if (!r.event?.acknowledged || r.event.event_id !== event) throw new Error('Notification acknowledgement was not confirmed.');
  await persist(job.dir, 'ack_' + id + '.json', r);
  return r;
}

function desktopNotification() {
  // Fixed local notification text keeps media and filenames out of shell and OS logs.
  const args = process.platform === 'darwin'
    ? ['/usr/bin/osascript','-e','display notification "Open your Laicut workspace for the result." with title "Laicut job update"']
    : ['/usr/bin/notify-send','Laicut job update','Open your Laicut workspace for the result.'];
  const proc = spawnSync(args[0], args.slice(1), { stdio: 'ignore', timeout: 5000 });
  return proc.status === 0 ? 'submitted_to_desktop' : 'desktop_unavailable';
}

// With reportAfter the wait also ends after that many minutes while work still
// runs, so the agent can tell the owner where things stand and wait again.
export async function events(project, { wait = false, notify = false, reportAfter, pause = sleep, clock = Date.now } = {}) {
  const minutes = reportAfter === undefined ? 24 * 60 : Number(reportAfter);
  if (reportAfter !== undefined && (!wait || !Number.isInteger(minutes) || minutes < 1 || minutes > 60)) {
    throw new Error('Use --report-after with --wait and a whole number of minutes from 1 to 60. See --help.');
  }
  const started = clock(), until = started + minutes * 60 * 1000;
  let interval, reads = 0;
  for (;;) {
    const jobs = await all(project);
    const entries = [];
    for (const job of jobs) {
      if (!await optional(job.dir, 'ack_' + job.id + '.json')) entries.push(await observe(job));
    }
    const notices = entries.filter(r => r.event && !r.event.acknowledged);
    const attention = entries.filter(r => r.status === 'unconfirmed' && r.next !== 'resume_events');
    const result = { project_id: project, pending: entries.filter(r => !r.event && !attention.includes(r)), events: notices, attention };
    if (notify && notices.length) {
      const fresh = [];
      for (const n of notices) {
        const job = jobs.find(j => j.id === n.watch_id);
        if (!await optional(job.dir, 'toast_' + job.id + '.json')) fresh.push(job);
      }
      if (fresh.length) {
        result.desktop = desktopNotification();
        if (result.desktop === 'submitted_to_desktop') for (const job of fresh) await persist(job.dir, 'toast_' + job.id + '.json', { submitted: true });
      }
    }
    if (!wait || notices.length || attention.length || !result.pending.length || clock() >= until) {
      return wait && result.pending.length && !notices.length && !attention.length
        ? { ...result, still_running: true, waited_minutes: Math.round((clock() - started) / 60000) } : result;
    }
    // Laicut's own work: the first look after ten minutes, then every five. An owner who
    // is editing presses Export at any moment: three looks a minute apart, then back off.
    reads++;
    if (!result.pending.some(item => item.kind === 'draft_selection')) interval = reads === 1 ? 600000 : 300000;
    else interval = reads <= 3 ? 60000 : Math.min(interval * 2, 300000);
    const rest = Math.min(interval, until - clock());
    await replacePrivate(jobs[0].dir, 'waiting.json', Buffer.from(JSON.stringify({ process_id: process.pid, until: Date.now() + rest + 60000 })));
    await pause(rest);
  }
}
