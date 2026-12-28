// Sign this computer in to Laicut once, the way `gh auth login` does for GitHub.
// The secret is made and kept here. The owner sees a short link with a code
// derived from it, signs in there and presses Connect.
import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { forgetKeys, loginDirectory, readPrivateFile, replacePrivate, shortCommands } from './private-state.mjs';
import { loginRequest } from './skill-connection.mjs';

const tokenShape = /^laicut_skill_[A-Za-z0-9_-]{43}$/;
const linkLifetime = 3600_000;

async function saved() {
  let bytes;
  try { bytes = await readPrivateFile(path.join(await loginDirectory(), 'login.json'), 1024); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  let value;
  try { value = JSON.parse(bytes.toString('utf8')); } catch { return null; }
  return tokenShape.test(value?.token) ? value : null;
}

async function save(value) {
  await replacePrivate(await loginDirectory(true), 'login.json', Buffer.from(JSON.stringify(value)));
}

const codeOf = token => createHash('sha256').update(token).digest().subarray(0, 16).toString('base64url');

async function identify(login) {
  let reply;
  try { reply = await loginRequest(login.token); }
  catch (error) { if (error.status === 401) return null; throw error; }
  const { owner_id, owner_label, plan_seconds_left, plan_unlimited } = reply;
  if (typeof owner_id !== 'string' || !/^[A-Za-z0-9_-]{1,255}$/.test(owner_id) || typeof owner_label !== 'string' ||
      !(plan_unlimited === true || Number.isFinite(plan_seconds_left))) throw new Error('Laicut returned an invalid account.');
  if (!login.connected) await save({ ...login, connected: true });
  return { token: login.token, owner_id, owner_label, ...(plan_unlimited === true ? {} : { plan_seconds_left }) };
}

/** The account this computer is signed in to, or null. `token` stays inside the scripts. */
export async function account() {
  const login = await saved();
  return login && identify(login);
}

const describe = ({ token, ...known }) => ({ status: 'logged_in', ...known });

/** Report the account, or a short link that connects this computer. */
export async function login(known) {
  const current = known === undefined ? await account() : known;
  if (current) return describe(current);
  let pending = await saved();
  // A link that was used, or that is old, never comes back.
  if (!pending || pending.connected || !(Date.now() - pending.created_at < linkLifetime)) {
    pending = { token: 'laicut_skill_' + randomBytes(32).toString('base64url'), created_at: Date.now() };
    await save(pending);
  }
  return { status: 'needs_login', login_url: 'https://www.laicut.com/connect/' + codeOf(pending.token) };
}

/** Wait for the owner to press Connect. It reads one small answer with growing pauses. */
export async function waitForLogin({ limit = shortCommands() ? 90_000 : 15 * 60_000, wait = sleep, clock = Date.now, say = text => console.error(text) } = {}) {
  const deadline = clock() + limit;
  let remindAt = -Infinity;
  for (let pause = 3000; ; pause = Math.min(pause * 1.5, 15_000)) {
    try {
      const current = await account();
      if (current) return describe(current);
      const pending = await saved();
      if (!pending) throw new Error('Run login first.');
      if (clock() >= remindAt) {
        remindAt = clock() + 60_000;
        say('Laicut: waiting for the owner to press Connect. They must have this link in your message, on a line of its own:\n' + 'https://www.laicut.com/connect/' + codeOf(pending.token));
      }
    } catch (error) {
      if (!(error.code === 'LAICUT_TRANSPORT' || error.status === 429 || error.status >= 500)) throw error;
    }
    if (clock() + pause >= deadline) return login(null).then(link => ({ ...link, status: 'login_not_observed' }));
    await wait(pause);
  }
}

export async function logout() {
  const login = await saved();
  if (login) {
    try { await loginRequest(login.token, 'DELETE'); } catch (error) { if (error.status !== 401) throw error; }
    await save({});
  }
  return { status: 'logged_out', keys_removed: await forgetKeys() };
}
