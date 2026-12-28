import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { open } from 'node:fs/promises';
import { steadyRename as rename } from './platform.mjs';
import path from 'node:path';
import { discard, keyDirectory, projectDirectory, readPrivateFile, replacePrivate, uuid } from './private-state.mjs';

const tokenShape = /^laicut_skill_[A-Za-z0-9_-]{43}$/;
const api = 'https://api.laicut.com/api/projects/';

function checkedProject(id) {
  if (typeof id !== 'string' || !uuid.test(id)) throw new Error('Provide the Laicut project UUID.');
  return id.toLowerCase();
}

export async function readConnectionInput(input = process.stdin, prompt = process.stderr) {
  const tty = Boolean(input.isTTY);
  const wasRaw = input.isRaw;
  if (tty) {
    prompt.write('Paste the project connection token from Laicut and press Enter (hidden): ');
    input.setRawMode(true);
  }
  return new Promise((resolve, reject) => {
    let value = '';
    const stop = (error) => {
      input.off('data', onData);
      input.off('end', onEnd);
      input.off('error', onError);
      input.pause();
      if (tty) { input.setRawMode(Boolean(wasRaw)); prompt.write('\n'); }
      if (error) reject(error);
      else if (!tokenShape.test(value)) reject(new Error('Expected a short-lived Laicut skill connection token.'));
      else resolve(value);
    };
    const onEnd = () => stop();
    const onError = () => stop(new Error('Could not read the connection.'));
    const onData = chunk => {
      for (const char of chunk.toString('utf8')) {
        if (char === '\n' || char === '\r' || char === '\x04') { stop(); return; }
        if (char === '\x03') { stop(new Error('Connection cancelled.')); return; }
        if (char === '\b' || char === '\x7f') value = value.slice(0, -1);
        else if (char === '\x15') value = '';
        else value += char;
        if (value.length > 100) { stop(new Error('Invalid connection token.')); return; }
      }
    };
    input.on('data', onData).once('end', onEnd).once('error', onError);
    input.resume();
  });
}

/** The key kept on this computer under an ID (a project or a request), or null. */
export async function readKey(id) {
  try { return (await readPrivateFile(path.join(await keyDirectory(id), 'token'), 128)).toString('utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

export async function storedToken(project) {
  const id = checkedProject(project);
  // A key saved by an earlier version stays in the project folder and is read there.
  const value = await readKey(id) ??
    (await readPrivateFile(path.join(await projectDirectory(id, 'connection'), 'token'), 128)).toString('utf8');
  if (!tokenShape.test(value)) throw new Error('Pair this workspace with the project again.');
  return value;
}

async function readJSON(response, maxBytes) {
  let size = 0;
  const parts = [];
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > maxBytes) throw new Error('Laicut returned an oversized response.');
    parts.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(parts).toString('utf8')); }
  catch { throw new Error('Laicut returned an unreadable response.'); }
}

// Laicut keeps one connection per project. A new request, a second recording or a new sign-in replaces it, and
// what this folder holds is then refused (401), or covers only part of the project (403), or is missing. The
// login of this computer makes a new connection to the whole project, and the call is made once more.
const noKey = error => error?.code === 'ENOENT' || (!error?.status && /Pair this workspace/.test(String(error?.message)));
const outside = error => error?.status === 403 && /outside the approved connection/i.test(String(error?.message));
const lostAccess = error => noKey(error) || error?.status === 401 || outside(error);
// Beside each key: how this computer came by it. "login": a connection to the whole project, made under the
// sign-in. "request": made for the recordings of one request. "key": pasted by the owner, who chose on the website
// what it covers. Never the key itself, only its fingerprint.
const fingerprint = token => createHash('sha256').update(String(token)).digest('hex');
export async function madeHow(project) {
  try { const made = JSON.parse(await readPrivateFile(path.join(await keyDirectory(checkedProject(project)), 'made.json'), 4096)); return made && typeof made === 'object' ? made : null; }
  catch { return null; }
}
async function noteMade(project, token, how, extra = {}) {
  try { await replacePrivate(await keyDirectory(checkedProject(project), true), 'made.json', Buffer.from(JSON.stringify({ token_sha256: fingerprint(token), how, at: new Date().toISOString(), ...extra }))); }
  catch { /* without the note the folder asks instead of renewing */ }
}
const accessEnded = (project, error) => Object.assign(new Error(outside(error) ?
  'The access this computer has to the project does not cover that recording: it was limited on the Laicut website, or it was made for some recordings only. It was not widened. Ask the owner whether this computer may have the whole project; only after a yes run connect --project ' + project + ' .' :
  'Laicut no longer accepts the access this computer had to the project. Either it was withdrawn on the Laicut website, or another computer connected to the project and took it over (Laicut keeps one connection per project). Nothing was changed or sent. Ask the owner once whether to connect this computer again; only after a yes run connect --project ' + project + ' .'),
  { code: 'LAICUT_ACCESS_ENDED', status: error?.status ?? 401 });
/** May this folder take the access back by itself? Only where it worked on the project, and only when this computer's own record explains the refusal. Throws the question for the owner otherwise. */
export async function mayRenew(project, error, used) {
  const id = checkedProject(project);
  if (!await knownHere(id)) { if (noKey(error)) throw error; throw accessEnded(id, error); }
  if (noKey(error)) return true;
  const made = await madeHow(id);
  // This computer made a newer connection than the one that was refused.
  if (made && used && made.token_sha256 !== fingerprint(used)) return true;
  // The connection covers the recordings of one request because this computer asked for exactly that.
  if (outside(error) && made?.how === 'request' && !made.narrow_before) return true;
  if (outside(error) && made && !made.limited) await noteMade(id, used ?? '', made.how, { ...made, token_sha256: made.token_sha256, limited: true });
  // What can be known without taking anything back: is this computer signed in, and is the project still in that account?
  const { account } = await import('./skill-login.mjs');
  const login = await account();
  if (!login) throw Object.assign(new Error('This computer is not signed in to Laicut, so the project cannot be reached from this folder. What is saved in this folder is still here.'), { code: 'LAICUT_SIGNED_OUT', status: 401 });
  if (!outside(error)) {
    let list = null;
    try { list = await accountProjects(login.token); } catch { /* not known */ }
    // The list holds the 20 newest projects; a shorter one is complete.
    if (list && list.length < 20 && !list.some(item => item.project_id === id)) {
      throw Object.assign(new Error('This project is not in the Laicut account this computer is signed in to (' + login.owner_label + '): it was deleted there (Laicut itself removes a project in which every recording failed, three days after the failure, unless an active Creator, Pro or Studio plan keeps it), or it belongs to another account, or it was only shared with this one.'), { code: 'LAICUT_PROJECT_GONE', status: 404 });
    }
  }
  throw accessEnded(id, error);
}
async function knownHere(project) {
  try { await readPrivateFile(path.join(await projectDirectory(checkedProject(project), 'connection'), 'owner.json'), 4096); return true; } catch { /* no record of its owner */ }
  const { intakesHere } = await import('./skill-audio.mjs');
  return (await intakesHere()).some(entry => entry.project_id === String(project).toLowerCase());
}
export async function renewConnection(project) {
  const { account } = await import('./skill-login.mjs');
  const known = await account();
  if (!known) throw Object.assign(new Error('This computer is not signed in to Laicut, so the project cannot be reached from this folder. What is saved in this folder is still here.'), { code: 'LAICUT_SIGNED_OUT', status: 401 });
  const { onItsWay } = await import('./skill-audio.mjs');
  const busy = await onItsWay(project);
  if (busy) throw Object.assign(new Error('A recording of this project is still on its way to Laicut, and until it has arrived the rest of the project cannot be reached from this folder. Run resume --intake ' + busy + ' first. If that recording is not wanted any more, or its file is gone, resume --intake ' + busy + ' --give-up puts it aside.'), { code: 'LAICUT_ON_ITS_WAY', status: 409 });
  try { await connectByLogin(project, known.token); }
  catch (error) {
    if (error?.status !== 404) throw error;
    throw Object.assign(new Error('This project is not in the Laicut account this computer is signed in to (' + known.owner_label + '): it was deleted there (Laicut itself removes a project in which every recording failed, three days after the failure, unless an active Creator, Pro or Studio plan keeps it), or it belongs to another account, or it was only shared with this one.'), { code: 'LAICUT_PROJECT_GONE', status: 404 });
  }
  return true;
}
export async function projectRequest(project, route, options = {}) {
  try { return await projectRequestOnce(project, route, options); }
  catch (error) {
    if (!lostAccess(error)) throw error;
    let stored; try { stored = await storedToken(project); } catch { /* none */ }
    if (options.credential) {
      // A key that the caller read from this folder's store a moment ago, and Laicut refused.
      if (stored !== options.credential || error?.status !== 401) throw error;
    }
    // Only for a project that this folder has worked with, and only when this computer's own record explains the
    // refusal. Otherwise the command stops with the question for the owner: nobody takes back what was withdrawn.
    await mayRenew(project, error, stored);
    await renewConnection(project);
    return projectRequestOnce(project, route, options.credential ? { ...options, credential: await storedToken(project) } : options);
  }
}
async function projectRequestOnce(project, route, { method = 'GET', body, headers, credential, bytes = 1024 * 1024 } = {}) {
  const id = checkedProject(project);
  const token = credential ?? await storedToken(id);
  if (!tokenShape.test(token)) throw new Error('Invalid project connection.');
  // Callers construct routes exclusively from fixed components and validated IDs.
  const skillRoute = /^skill-(?:connections\/sources(?:\/src_(?:0|[1-9]\d{0,7})\/(?:preview|transcript\?version=[0-9a-f]{64}&offset=(?:0|[1-9]\d{0,7})(?:&detail=edit)?))?|reprocess\/[a-f0-9-]{36}|watches\/[a-f0-9-]{36}(?:\/(?:ack|result))?|drafts(?:\/[a-f0-9-]{36}\/(?:selection|render-plan|proposal-render-plan))?|(?:previews|storyboards)\/src_(?:0|[1-9]\d{0,7}))$/.test(route);
  const directPlan = /^instructions\/[0-9a-f-]{36}\/local-render-plan$/.test(route);
  if (!skillRoute && !directPlan) {
    throw new Error('Invalid skill API route.');
  }
  return apiRequest(api + id + '/' + route, token, { method, body, headers, bytes });
}

export async function intakeRequest(id, token, route = '') {
  if (typeof id !== 'string' || !uuid.test(id) || !tokenShape.test(token) ||
      !/^(?:\/sources\/src_(?:0|[1-9]\d{0,7})\/(?:upload|complete))?$/.test(route)) throw new Error('Invalid intake request.');
  return apiRequest('https://api.laicut.com/api/skill-intakes/' + id + route, token,
    { method: route ? 'POST' : 'GET', bytes: 65536 });
}

// Read the account this computer is signed in to, or sign out.
export async function loginRequest(token, method = 'GET') {
  if (!tokenShape.test(token) || !['GET', 'DELETE'].includes(method)) throw new Error('Invalid login request.');
  return apiRequest('https://api.laicut.com/api/skill-logins/me', token, { method, bytes: 4096 });
}

// Projects of the account this computer is signed in to, newest first.
/** Is the project in the account this computer is signed in to? true, false, or null when it cannot be known. */
export async function projectInAccount(project) {
  try {
    const { account } = await import('./skill-login.mjs');
    const login = await account();
    if (!login) return null;
    const list = await accountProjects(login.token);
    // The list holds the 20 newest projects; only a shorter one is complete.
    if (list.some(item => item.project_id === String(project).toLowerCase())) return true;
    return list.length < 20 ? false : null;
  } catch { return null; }
}
export async function accountProjects(token, find = '') {
  if (!tokenShape.test(token) || typeof find !== 'string' || find.length > 120) throw new Error('Invalid project search.');
  const { projects } = await apiRequest('https://api.laicut.com/api/skill-logins/me/projects' + (find ? '?q=' + encodeURIComponent(find) : ''), token, { method: 'GET', bytes: 65536 });
  if (!Array.isArray(projects) || !projects.every(item => uuid.test(item?.project_id))) throw new Error('Laicut returned an invalid project list.');
  return projects;
}

// Pair this workspace with a project of that account. The key is made and kept here.
export async function connectByLogin(project, login) {
  const id = checkedProject(project);
  if (!tokenShape.test(login)) throw new Error('Invalid login request.');
  const token = 'laicut_skill_' + randomBytes(32).toString('base64url');
  const reply = await apiRequest('https://api.laicut.com/api/skill-logins/me/projects/' + id + '/connect', login, { method: 'POST', bytes: 4096,
    body: JSON.stringify({ secret_hash: createHash('sha256').update(token).digest('hex') }), headers: { 'Content-Type': 'application/json' } });
  if (reply.project_id !== id) throw new Error('Laicut returned a different project.');
  await saveConnection(id, token, 'login');
  return { project_id: id, name: reply.name, connected: true };
}

// Start a request that the owner agreed to in the chat, proved by the login of this computer.
export async function startIntakeRequest(id, token, body) {
  if (typeof id !== 'string' || !uuid.test(id) || !tokenShape.test(token)) throw new Error('Invalid intake request.');
  return apiRequest('https://api.laicut.com/api/skill-intakes/' + id + '/start', token,
    { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' }, bytes: 65536 });
}

// Laicut's own short reason for a refusal, when the reply carries one. Only a
// plain `detail` string of bounded size is kept, with control characters removed.
// Anything else leaves the status hint to stand alone.
async function serverReason(response) {
  try {
    const reply = await readJSON(response, 4096);
    const detail = typeof reply?.detail === 'string' ? reply.detail : '';
    const text = detail.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/ {2,}/g, ' ').trim();
    return text.length <= 300 ? text : '';
  } catch {
    try { await response.body?.cancel(); } catch { /* the reply is already consumed or closed */ }
    return '';
  }
}

async function apiRequest(url, token, { method, body, headers, bytes }) {
  let response;
  try {
    response = await fetch(url, {
      method, body, headers: { ...headers, Authorization: 'Bearer ' + token }, redirect: 'error',
      duplex: 'half', signal: AbortSignal.timeout(method === 'PUT' ? 600000 : 45000),
    });
  } catch {
    throw Object.assign(new Error('The connection to Laicut was interrupted.'), { code: 'LAICUT_TRANSPORT' });
  }
  if (!response.ok) {
    const reason = await serverReason(response);
    const hint = {
      401: 'Pair this workspace again; the connection may have expired.',
      403: 'This connection does not authorize the operation.',
      404: 'Check the project, source or draft identity.',
      409: 'Check the reviewed source versions, preview binding or the saved Script selection in Editor.',
      413: 'The submission exceeds the server limit.',
      422: 'Check the source ranges, versions and media format.',
      429: 'The project has reached its submission limit.',
    };
    throw Object.assign(new Error('Laicut returned HTTP ' + response.status + '. ' + (hint[response.status] ?? 'Try again later.') +
      (reason ? ' Laicut said: ' + reason : '')), { status: response.status });
  }
  return response.status === 204 ? null : readJSON(response, bytes);
}

export async function connect(project) {
  const id = checkedProject(project);
  const token = await readConnectionInput();
  await projectRequest(id, 'skill-connections/sources', { credential: token });
  await saveConnection(id, token);
  return { project_id: id, connected: true };
}

export async function saveConnection(id, token, how = 'key', extra) {
  if (!tokenShape.test(token)) throw new Error('Invalid project connection.');
  const dir = await keyDirectory(checkedProject(id), true);
  const temp = path.join(dir, '.' + randomUUID());
  const file = await open(temp, 'wx', 0o600);
  try {
    try { await file.writeFile(token); await file.sync(); } finally { await file.close(); }
    await rename(temp, path.join(dir, 'token'));
  } finally { await discard(temp); }
  if (how) await noteMade(id, token, how, extra);
}
