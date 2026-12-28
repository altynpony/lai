import { isPreparedAudioName, preparedAudioStem, recordingStem } from './prepared-audio.mjs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { bindSource } from './bind-source.mjs';
import { prepare, preparedAudio } from './prepare.mjs';
import { intakeDirectory, projectDirectory, readPrivateFile, replacePrivate, uuid, writeImmutable } from './private-state.mjs';
import { resultsMarkdown, resultsReading, resultsSubtitles, resultsText, resultsWords } from './results-file.mjs';
import { safeFolderName } from './platform.mjs';
import { intakeRequest, madeHow, projectRequest, readKey, renewConnection, saveConnection, startIntakeRequest, storedToken } from './skill-connection.mjs';
// The key of a request becomes the key of its project while the recordings are on their way. If the access the
// folder had before was limited by the owner, that is remembered: the request must not widen it afterwards.
async function keepRequestKey(project, token) {
  const earlier = await madeHow(project);
  const same = earlier?.token_sha256 === createHash('sha256').update(token).digest('hex');
  const narrow = same ? earlier.narrow_before === true : !!earlier && (earlier.how === 'key' || earlier.limited === true || earlier.narrow_before === true);
  await saveConnection(project, token, 'request', narrow ? { narrow_before: true } : undefined);
}
/** What a request that was started used, for the line the owner gets and for status: { charge } or {}. */
export async function whatWent(id) {
  try {
    const dir = await intakeDirectory(id);
    const charge = await optionalRecord(dir, 'charge.json');
    if (!charge) return {};
    const speak = (await optionalRecord(dir, 'speak.json'))?.speak;
    return { charge: typeof speak === 'string' ? { ...charge, speak } : charge };
  } catch { return {}; }
}
/** Keeps the language the owner is spoken to in (--speak) with the request, so that later answers use it too. */
export async function rememberSpeak(id, speak) {
  try {
    const dir = await intakeDirectory(id);
    if (typeof speak === 'string' && speak.length <= 40 && !await optionalRecord(dir, 'speak.json')) await record(dir, 'speak.json', { speak });
  } catch { /* the start itself went through */ }
}
/** Give a request up: it is put aside in this folder, and nothing more of it is sent. */
export async function giveUp(id) {
  const dir = await intakeDirectory(id);
  const kept = await optionalRecord(dir, 'request.json', 131072);
  if (!kept) throw Object.assign(new Error('This folder has no request with that id.'), { code: 'ENOENT' });
  if (await optionalRecord(dir, 'arrived.json', 131072)) throw new Error('The recordings of this request have arrived in Laicut, so there is nothing to give up. They are in the project.');
  const project = (await optionalRecord(dir, 'project.json'))?.project_id ?? null;
  await retire(id, 'given_up');
  // The request held the project's one connection. When it was this computer's own request and the access was not
  // limited before, the folder gets back what it had: the whole project. A new project has nothing else in it.
  let whole;
  if (project) { const made = await madeHow(project);
    if (made?.how === 'request' && !made.narrow_before) { try { await renewConnection(project); whole = true; } catch { whole = false; } } }
  return { intake_id: id, status: 'given_up', project_id: project, ...(whole === undefined ? {} : { whole_project: whole }), recordings: (kept.manifest?.files ?? []).map(file => preparedAudioStem(file.file_name) ?? file.file_name) };
}
import { analysedBefore, forgetAnalysed, noteAnalysed, shortCommands, stateDirectory } from './private-state.mjs';
import { renderFit } from './render-fit.mjs';
import { sendPreview } from './skill-draft.mjs';
import { account, login as askToLogIn } from './skill-login.mjs';

const sourceId = /^src_(0|[1-9]\d{0,7})$/;
const hashPattern = /^[0-9a-f]{64}$/;
const terminalStatus = new Set(['unavailable', 'failed', 'cancelled']);
const approvedStatus = new Set(['uploading', 'stored', 'uploaded', 'queued', 'processing', 'ready', ...terminalStatus]);
const attached = new Set(['uploaded', 'queued', 'processing', 'ready']);
const languages = new Set(('en ru be es de uk fr it pt pl cs nl sv no fi tr ar he hi ja ko zh az kk uz ka hy tg tk et lv lt ro tt ba ' +
  'bg sr hr bs sl sk hu el mk sq fa ur id vi th ms da ca bn ta tl sw yue').split(' '));
const hesitationLanguages = new Set(['en', 'ru']);
const defaults = { transcription_language_mode: 'auto', transcription_language: null, skip_diarization: false,
  transcription_prompt: null, mark_hesitations: false };

async function optionalRecord(dir, name, limit = 65536) {
  try { return JSON.parse(await readPrivateFile(path.join(dir, name), limit)); }
  catch (error) { if (error.code === 'ENOENT') return null; if (error instanceof SyntaxError) throw new Error('Invalid private intake record.'); throw error; }
}

async function record(dir, name, value) {
  return writeImmutable(dir, name, Buffer.from(JSON.stringify(value)));
}

const keyOf = async (id, kept) => kept?.token ?? (kept && uuid.test(id) ? await readKey(id) : null);

function nonemptyText(value, max) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
}

export function settingsForFile(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !Object.hasOwn(defaults, k))) {
    throw new Error('Invalid transcription settings.');
  }
  const s = { ...defaults, ...input };
  const hesitations = s.transcription_language_mode === 'hint' && hesitationLanguages.has(s.transcription_language);
  if (input.mark_hesitations === undefined) s.mark_hesitations = hesitations;
  const pair = s.transcription_language_mode === 'multilingual' && typeof s.transcription_language === 'string' ? s.transcription_language.split(',') : [];
  if (!['auto','hint','multilingual'].includes(s.transcription_language_mode) || typeof s.skip_diarization !== 'boolean' ||
      typeof s.mark_hesitations !== 'boolean' || (s.transcription_prompt !== null && !nonemptyText(s.transcription_prompt, 160)) ||
      (s.transcription_language_mode === 'auto' ? s.transcription_language !== null :
        s.transcription_language_mode === 'multilingual' ? pair.length !== 2 || pair[0] === pair[1] || !pair.every(code => languages.has(code)) :
          !languages.has(s.transcription_language))) {
    throw new Error('Invalid language, diarization, hesitation or transcription prompt setting.');
  }
  return { ...s, mark_hesitations: s.mark_hesitations && hesitations };
}

export async function readSettingsFile(filename) {
  const f = await open(filename, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const info = await f.stat();
    if (!info.isFile() || info.size > 24576) throw new Error('Select a small transcription settings JSON file.');
    const buffer = Buffer.alloc(24577);
    const { bytesRead } = await f.read(buffer, 0, buffer.length, 0);
    if (bytesRead !== info.size) throw new Error('The settings file changed.');
    try { return JSON.parse(buffer.toString('utf8', 0, bytesRead)); } catch { throw new Error('Invalid settings JSON.'); }
  } finally { await f.close(); }
}

// The owner's answers from the chat, for every recording of the request. Null
// when they have not been asked yet: nothing starts on settings nobody chose.
function answeredSettings({ language, speakers, names, hesitations }) {
  if (language === undefined && speakers === undefined && names === undefined && hesitations === undefined) return null;
  if (language === undefined || !['one', 'several'].includes(speakers) || ![undefined, 'yes', 'no'].includes(hesitations)) {
    throw new Error('Give --language and --speakers one|several together, as the owner answered. See --help.');
  }
  const codes = language.toLowerCase().split(',');
  return settingsForFile({
    transcription_language_mode: language === 'auto' ? 'auto' : codes.length > 1 ? 'multilingual' : 'hint',
    transcription_language: language === 'auto' ? null : codes.join(','),
    skip_diarization: speakers === 'one',
    transcription_prompt: names ?? null,
    mark_hesitations: hesitations === 'yes',
  });
}

async function inputSettings(filename, count) {
  const value = await readSettingsFile(filename);
  if (!Array.isArray(value)) return Array.from({ length: count }, () => settingsForFile(value));
  if (value.length !== count) throw new Error('Supply one set of transcription settings per selected source.');
  return value.map(settingsForFile);
}

async function listIntakes(lostKey = []) {
  let dir;
  try { dir = await intakeDirectory(); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const usable = [];
  for (const item of await readdir(dir, { withFileTypes: true })) {
    if (!item.isDirectory() || !uuid.test(item.name)) continue;
    const intake = await intakeDirectory(item.name);
    const request = await optionalRecord(intake, 'request.json', 131072);
    if (!request) continue;
    // A start that Laicut refused, or a request that was replaced on the owner's word: it is not listed any more.
    if (await optionalRecord(intake, 'retired.json')) continue;
    const token = await keyOf(item.name, request);
    if (await optionalRecord(intake, 'superseded.json')) {
      if (!token) lostKey.push({ id: item.name, request });
      continue;
    }
    const arrived = await optionalRecord(intake, 'arrived.json', 131072);
    usable.push({ id: item.name, request: { ...request, token: await keyOf(item.name, request) }, sent: !!await optionalRecord(intake, 'sent.json') || !!arrived,
      arrived: arrived?.at ?? null, project_id: (await optionalRecord(intake, 'project.json'))?.project_id });
  }
  return usable;
}

/** The request of this folder whose recordings are still on their way to this project, if any. Its key is the project's connection until they arrive. */
export async function onItsWay(project, except) {
  for (const local of await listIntakes()) {
    if (local.id !== except && local.project_id === project && !local.arrived && !local.sent && local.request.token) return local.id;
  }
  return null;
}
export const intakesHere = () => listIntakes();
const retire = async (id, why) => { try { await record(await intakeDirectory(id), 'retired.json', { why, at: new Date().toISOString() }); } catch { /* it stays listed */ } };

export async function projectPairingSteps(project) {
  let token;
  try { token = await storedToken(project); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  for (const local of await listIntakes()) {
    if (!token || local.request.token !== token) continue;
    const dir = await intakeDirectory(local.id);
    const identity = await optionalRecord(dir, 'project.json');
    if (identity?.project_id === project) return [{ command: 'reauthorize', arguments: ['--intake', local.id] }];
  }
  return [{ action: 'open_project_files_connect_editing_skill', project_url: 'https://www.laicut.com/projects/' + project,
    source_scope: 'include_the_requested_source_and_transcript_access_if_needed' },
    { command: 'connect', arguments: ['--project', project], input: 'paste_project_token_at_hidden_prompt' }];
}

async function successorOf(id, dir, kept) {
  const previous = await optionalRecord(dir, 'superseded.json');
  if (previous?.intake_id) return previous.intake_id;
  const project = (await optionalRecord(dir, 'project.json'))?.project_id;
  if (!project) throw new Error('This request was never started and its key is not on this computer. Nothing was sent or charged.');
  const known = await account();
  if (!known) throw new Error('This computer is not signed in to Laicut, so the access to this request cannot be restored yet.');
  const { intake_id, secret_hash, expires_at, project_name, ...data } = kept.manifest;
  const successor = await newIntake({ ...data, project_id: project }, kept.originals, id);
  let started;
  try { started = await startUnderLogin(await readIntake(successor), known); }
  catch (error) {
    await retire(successor, 'refused');
    if (error?.status === 404) throw Object.assign(new Error('This project is not in the Laicut account this computer is signed in to (' + known.owner_label + '): it was deleted there (Laicut itself removes a project in which every recording failed, three days after the failure, unless an active Creator, Pro or Studio plan keeps it), or it belongs to another account, or it was only shared with this one.'), { code: 'LAICUT_PROJECT_GONE', status: 404 });
    throw error;
  }
  if (started.status === 'not_enough_time') { await retire(successor, started.status); throw new Error('This request had not started in Laicut before the sign-in changed, and the plan has no time left to start it now. Nothing was sent or charged.'); }
  if (started.status !== 'started') { await retire(successor, started.status); throw new Error('Laicut did not give this folder its access back (' + started.status + ').'); }
  await record(dir, 'superseded.json', { intake_id: successor });
  return successor;
}

async function readIntake(id) {
  if (!id) {
    const all = await listIntakes();
    const pending = all.filter(r => !r.sent);
    // When every request has arrived, the latest one answers; there is nothing to choose.
    const choices = pending.length ? pending : all.some(r => r.arrived) ? [all.filter(r => r.arrived).sort((a, b) => a.arrived < b.arrived ? 1 : -1)[0]] : all;
    if (choices.length !== 1) throw new Error(choices.length ?
      'Choose a local intake with --intake: ' + choices.map(r => r.id).join(', ') : 'Start an intake in this workspace.');
    id = choices[0].id;
  }
  const dir = await intakeDirectory(id);
  const kept = await optionalRecord(dir, 'request.json', 131072);
  // Its recordings arrived: from then on the project's own connection is used, and the key of the request is not needed.
  const arrived = kept && await optionalRecord(dir, 'arrived.json', 131072);
  if (arrived) return { id, dir, ...kept, token: null, arrived };
  const saved = kept && { ...kept, token: await keyOf(id, kept) };
  // The key was removed by logout, or the folder came from another computer.
  // Laicut still has the recordings: a new request for the same project gets a
  // new key under the login, and nothing is analyzed or charged again.
  if (saved && !saved.token) return readIntake(await successorOf(id, dir, kept));
  if (!saved || !/^laicut_skill_[A-Za-z0-9_-]{43}$/.test(saved.token) || saved.manifest?.intake_id !== id || !Array.isArray(saved.originals) ||
      saved.manifest.secret_hash !== createHash('sha256').update(saved.token || '').digest('hex')) {
    throw new Error('Invalid private intake record.');
  }
  const local = { id, dir, ...saved };
  const chosen = await optionalRecord(dir, 'settings.json', 131072);
  if (chosen) local.manifest = withSettings(saved.manifest, chosen);
  return local;
}

// Skills before 0.8 let the owner change the settings on a page. What they
// approved there replaces what this workspace proposed.
function withSettings(manifest, chosen) {
  return { ...manifest, files: manifest.files.map(file => {
    if (!Object.hasOwn(chosen, file.file_name)) throw new Error('Invalid private intake record.');
    return { ...file, settings: settingsForFile(chosen[file.file_name]) };
  }) };
}

async function newIntake(data, originals, attempt = 'initial') {
  // Atomically claim the identity before asking Laicut to start. Even
  // concurrent CLI runs or a crash before request.json reuse the same grant.
  const root = await intakeDirectory(undefined, true);
  // A claim whose key was deleted by logout is dead: the next name is used.
  let key, claim;
  for (let again = 0; ; again++) {
    key = 'intent_' + createHash('sha256').update(JSON.stringify(again ? [attempt, data, originals, again] : [attempt, data, originals])).digest('hex') + '.json';
    claim = await optionalRecord(root, key);
    // A number whose recordings have arrived belongs to that project for good: it is never taken for a new request.
    let arrived = false;
    if (claim) { try { arrived = !!await optionalRecord(await intakeDirectory(claim.id), 'arrived.json', 131072); } catch { arrived = false; } }
    if (!claim || again >= 50 || (!arrived && await keyOf(claim.id, claim))) break;
  }
  if (!claim) {
    claim = { id: randomUUID(), token: 'laicut_skill_' + randomBytes(32).toString('base64url'),
      expires_at: new Date(Date.now() + 29 * 60_000).toISOString() };
    // The key goes to the home folder first; the record in the project folder names it by ID only.
    const { token, ...named } = claim;
    if (!shortCommands()) await saveConnection(claim.id, token, null);
    try { await record(root, key, shortCommands() ? claim : named); }
    catch (error) { const other = await optionalRecord(root, key); if (!other) throw error; claim = other; }
  }
  claim = { ...claim, token: await keyOf(claim.id, claim) };
  if (!uuid.test(claim.id) || !/^laicut_skill_[A-Za-z0-9_-]{43}$/.test(claim.token) || !Number.isFinite(Date.parse(claim.expires_at))) {
    throw new Error('Invalid private intake identity.');
  }
  const { id, token } = claim;
  const manifest = { ...data, intake_id: id, secret_hash: createHash('sha256').update(token).digest('hex'),
    expires_at: claim.expires_at };
  if (Buffer.byteLength(JSON.stringify(manifest)) > 30000) throw new Error('This authorization request is too large.');
  const dir = await intakeDirectory(id, true);
  await record(dir, 'request.json', shortCommands() ? { manifest, originals, token } : { manifest, originals });
  await rm(path.join(dir, 'retired.json'), { force: true });
  return id;
}

export async function startIntake(files, { project, name, settings, prompt, again, start, yes, ...answers } = {}) {
  if (!files.length || files.length > 12 || files.some(f => typeof f !== 'string' || !f)) throw new Error('Choose 1–12 local sources.');
  if ((project && name) || (project && !uuid.test(project)) || (name && !nonemptyText(name, 120)) ||
      (prompt && !(typeof prompt === 'string' && prompt.trim() && prompt.length <= 4000 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(prompt)))) {
    throw new Error('Invalid project, name or editorial instructions.');
  }
  const answered = answeredSettings(answers);
  if (settings && answered) throw new Error('Use either --settings or the answers, not both.');
  const transcription = settings ? await inputSettings(settings, files.length) : answered && files.map(() => answered);
  await prepare(files, { audioOnly: true });
  const originals = [];
  const manifestFiles = [];
  let sum = 0;
  for (const [i, filename] of files.entries()) {
    const a = await preparedAudio(filename);
    sum += a.size_bytes;
    if (sum > 2 ** 31 || a.size_bytes > 2 ** 30 || a.duration_s > 43200) throw new Error('This WAV exceeds the intake limits.');
    if (manifestFiles.some(f => f.file_name === a.file_name)) throw new Error('Choose each distinct prepared original once.');
    originals.push({ original: a.original, sha256: a.original_sha256, file_name: a.file_name, has_video: a.has_video });
    manifestFiles.push({ file_name: a.file_name, size_bytes: a.size_bytes, duration_s: a.duration_s,
      sha256: a.sha256, md5: a.md5, ...(transcription ? { settings: transcription[i] } : {}) });
  }
  const data = { files: manifestFiles };
  if (project) data.project_id = project.toLowerCase();
  if (name) data.project_name = name;
  if (prompt) data.initial_prompt = prompt;
  const known = await account();
  const recordings = [];
  for (const [i, file] of manifestFiles.entries()) recordings.push({ name: preparedAudioStem(file.file_name) ?? path.basename(files[i]), duration_s: file.duration_s, has_video: originals[i].has_video !== false,
    ...(originals[i].has_video !== false ? await renderFit(originals[i].original) : {}) });
  if (!known) return { ...await askToLogIn(null), recordings };
  const before = [];
  for (const [i, original] of originals.entries()) {
    const earlier = await analysedBefore(original.sha256);
    if (earlier && earlier.project_id !== data.project_id) before.push({ name: recordings[i].name, ...earlier });
  }
  // A start needs a look first: the look sends nothing, and its answer has the sentence for the owner.
  // The look belongs to exactly this: these files under these names, this project or name, these answers and this
  // prompt. It is valid for one hour, and only a call without --start makes one.
  const lookFile = 'look_' + createHash('sha256').update(JSON.stringify([originals.map(item => item.sha256), files.map(file => path.basename(file)), data])).digest('hex') + '.json';
  const lookRoot = await intakeDirectory(undefined, true);
  const look = async () => { if (!start) await replacePrivate(lookRoot, lookFile, Buffer.from(JSON.stringify({ at: new Date().toISOString() }))); };
  const looked = async () => { const age = Date.now() - Date.parse((await optionalRecord(lookRoot, lookFile))?.at); return age > -60_000 && age < 3600_000; };
  const recordingSeconds = Math.ceil(manifestFiles.reduce((sum, file) => sum + file.duration_s, 0));
  // A long recording, or one that takes much of what is left: the owner's yes is needed whoever named Laicut.
  const needsYes = recordingSeconds > 3600 ? 'longer_than_an_hour' :
    known.plan_seconds_left !== undefined && recordingSeconds > known.plan_seconds_left / 4 ? 'more_than_a_quarter_of_the_plan' : undefined;
  if (!transcription) {
    return { status: 'needs_answers', owner_label: known.owner_label, recordings, ...(before.length ? { analysed_before: before } : {}),
      ...(known.plan_seconds_left === undefined ? {} : { plan_seconds_left: known.plan_seconds_left }) };
  }
  let id, replaced;
  const lostKey = [], current = await listIntakes(lostKey);
  for (const previous of [...lostKey, ...current]) {
    const { intake_id, secret_hash, expires_at, ...other } = previous.request.manifest;
    if (JSON.stringify(other) !== JSON.stringify(data)) continue;
    // Laicut removed the project of this request (found by resume or status): a new request takes its place, under a
    // number of its own. The old one is put aside only when the new start really happens.
    if (await optionalRecord(await intakeDirectory(intake_id), 'removed.json')) { replaced = [intake_id, 'project_removed']; continue; }
    // A request that was never started and has no key is dead: a new one takes its place, and nothing was charged.
    if (!previous.request.token && !lostKey.includes(previous) && !await optionalRecord(await intakeDirectory(intake_id), 'project.json')) continue;
    id = intake_id;
  }
  if (!id && data.project_id) {
    for (const original of originals) {
      if ((await analysedBefore(original.sha256))?.project_id === data.project_id) throw new Error('Laicut keeps one analysis of a file in a project, so this recording cannot be analyzed a second time into the same project. Nothing was sent or charged.');
    }
  }
  if (id) replaced = undefined;
  let attempt = replaced ? 'again ' + replaced[0] : 'initial';
  const identity = id && await optionalRecord(await intakeDirectory(id), 'project.json');
  if (identity) {
    // The same request exists here. Is its project still in this account? Asked only when nothing is on its way.
    const arrived = await optionalRecord(await intakeDirectory(id), 'arrived.json', 131072);
    let gone = identity.owner_id !== known.owner_id;
    if (!gone && arrived) { try { await projectRequest(identity.project_id, 'skill-connections/sources'); } catch (error) { if (error?.code !== 'LAICUT_PROJECT_GONE' && error?.status !== 404) throw error; gone = true; } }
    if (!gone) return { intake_id: id, status: 'existing_intake', next: arrived ? 'results' : 'resume', project_id: identity.project_id, arrived: !!arrived };
    if (!again) await look();
    if (!again) return { status: 'project_gone', recordings, project_id: identity.project_id, other_account: identity.owner_id !== known.owner_id, owner_label: known.owner_label,
      recording_seconds: recordingSeconds, ...(known.plan_seconds_left === undefined ? {} : { plan_seconds_left: known.plan_seconds_left }) };
    // The owner said yes to a new analysis: a new request is made, and the old one is put aside when it has started.
    replaced = [id, 'project_gone'];
    attempt = 'again ' + id; id = undefined;
  }
  if (!id && before.length && !again) { await look(); return { status: 'analysed_before', recordings, analysed_before: before, recording_seconds: recordingSeconds }; }
  const seen = await looked();
  if (!start || !seen || (needsYes && !yes)) {
    await look();
    return { status: 'ready_to_start', owner_label: known.owner_label, recordings, recording_seconds: recordingSeconds,
      ...(start && !seen ? { looked_first: true } : {}), ...(needsYes ? { needs_yes: needsYes } : {}), ...(start && seen ? { yes_missing: true } : {}),
      ...(known.plan_seconds_left === undefined ? {} : { plan_seconds_left: known.plan_seconds_left }) };
  }
  if (data.project_id) {
    const busy = await onItsWay(data.project_id, id);
    if (busy) throw new Error('A recording of this project is still on its way to Laicut. Run resume --intake ' + busy + ' first, then this command again: Laicut keeps one connection per project, and a new request would cut the first one off. If that recording is not wanted any more, resume --intake ' + busy + ' --give-up puts it aside.');
  }
  const fresh = !id;
  const chosen = id ?? await newIntake(data, originals, attempt);
  let result;
  try { result = await startUnderLogin(await readIntake(chosen), known); }
  catch (error) {
    // A refused start must not stay behind as a request.
    if (fresh) await retire(chosen, 'refused');
    if (error?.status === 409 && data.project_id) throw new Error('Laicut keeps one analysis of a file in a project, so this recording cannot be analyzed a second time into the same project. Nothing was sent or charged.');
    throw error;
  }
  if (result.status !== 'started' && fresh) await retire(chosen, result.status);
  if (result.status === 'started' && replaced && replaced[0] !== chosen) await retire(replaced[0], replaced[1]);
  // The look is used up: another start of the same needs another look.
  if (result.status === 'started') { await rm(path.join(lookRoot, lookFile), { force: true }); result.picture = originals.some(item => item.has_video !== false); }
  return result;
}

// Laicut decides: the login can be ended, and the plan can be used up. Asking
// again for the same request returns the same project and charges nothing more.
async function startUnderLogin(local, known) {
  const { manifest } = local;
  const name = manifest.project_name ?? manifest.files[0].file_name.replace(/ - Laicut [0-9a-f]{12}\.wav$/u, '').slice(0, 120);
  let reply;
  try {
    reply = await startIntakeRequest(local.id, known.token, { manifest: { ...manifest, expires_at: new Date(Date.now() + 25 * 60_000).toISOString() },
      ...(manifest.project_id ? { project_id: manifest.project_id } : { project_name: name }) });
  } catch (error) {
    if (error.status !== 402) throw error;
    return { intake_id: local.id, status: 'not_enough_time', recording_seconds: Math.ceil(manifest.files.reduce((sum, file) => sum + file.duration_s, 0)),
      plan_seconds_left: known.plan_seconds_left ?? 0 };
  }
  const approved = checkedApproval(local, reply);
  if (approved.owner_id !== known.owner_id) throw new Error('Laicut returned an invalid intake identity.');
  await record(local.dir, 'project.json', { owner_id: approved.owner_id, project_id: approved.project_id });
  await record(await projectDirectory(approved.project_id, 'connection', true), 'owner.json', { owner_id: approved.owner_id, project_id: approved.project_id });
  await keepRequestKey(approved.project_id, local.token);
  for (const original of local.originals) {
    await noteAnalysed(original.sha256, { project_id: approved.project_id, project_name: approved.project_name, project_folder: process.cwd(), at: new Date().toISOString().slice(0, 10) });
  }
  const seconds = value => Number.isFinite(value) && value >= 0 ? value : undefined;
  // What the start used, for the sentence the owner hears and for the last answer. The first start of a request counts.
  const charge = { at: new Date().toISOString(), recordings: manifest.files.length, picture: local.originals.some(item => item.has_video !== false),
    new_seconds: seconds(reply.new_seconds) ?? null, plan_seconds_before: seconds(reply.plan_seconds_before) ?? null };
  if (!await optionalRecord(local.dir, 'charge.json')) { try { await record(local.dir, 'charge.json', charge); } catch { /* the start itself went through */ } }
  return { intake_id: local.id, status: 'started', ...targetDetails(approved), recordings: manifest.files.length,
    new_seconds: seconds(reply.new_seconds), plan_seconds_before: seconds(reply.plan_seconds_before), charge };
}

function checkedApproval(local, approved) {
  const m = local.manifest;
  if (!approved || approved.intake_id !== local.id || typeof approved.project_id !== 'string' || !uuid.test(approved.project_id) ||
      (m.project_id && approved.project_id !== m.project_id) || (typeof approved.owner_id !== 'string' || !/^[A-Za-z0-9_-]{1,255}$/.test(approved.owner_id)) ||
      !nonemptyText(approved.owner_label, 320) || !nonemptyText(approved.project_name, 255) ||
      typeof approved.allow_previews !== 'boolean' || !Array.isArray(approved.files) ||
      approved.files.length !== m.files.length) throw new Error('Laicut returned an invalid intake identity.');
  const ids = new Set(), names = new Set();
  for (const f of approved.files) {
    const localFile = m.files.find(l => l.file_name === f.file_name);
    if (!localFile || !isPreparedAudioName(f.file_name) || typeof f.source_id !== 'string' || !sourceId.test(f.source_id) || ids.has(f.source_id) ||
        names.has(f.file_name) || !approvedStatus.has(f.status) || f.sha256 !== localFile.sha256 ||
        f.size_bytes !== localFile.size_bytes || f.duration_s !== localFile.duration_s ||
        !f.settings || Object.keys(defaults).some(k => f.settings[k] !== localFile.settings[k])) {
      throw new Error('The approved WAV identities or transcription settings differ from this local intake.');
    }
    ids.add(f.source_id); names.add(f.file_name);
  }
  if ((approved.initial_prompt ?? null) !== (m.initial_prompt ?? null)) throw new Error('The approved project instructions changed.');
  return approved;
}

async function approval(local) {
  let response;
  try { response = await intakeRequest(local.id, local.token); }
  catch (error) {
    if (error.status === 404 && !await optionalRecord(local.dir, 'project.json')) return { pending: { intake_id: local.id, status: 'not_started' } };
    if ([401,403,404,410].includes(error.status)) {
      // A request's key lasts 25 minutes. Refused earlier than that, it did not run out: the access was withdrawn
      // on the website, or another connection to the project took its place. Only the owner can say which.
      const project = (await optionalRecord(local.dir, 'project.json'))?.project_id;
      if (project && await (await import('./skill-connection.mjs')).projectInAccount(project) === false) {
        const recordings = ((await optionalRecord(local.dir, 'request.json', 131072))?.manifest?.files ?? []).map(file => preparedAudioStem(file.file_name) ?? file.file_name);
        // Noted with the request: the next intake of these recordings puts it aside and starts anew.
        try { await record(local.dir, 'removed.json', { at: new Date().toISOString() }); } catch { /* it is found again next time */ }
        await forgetAnalysed(project);
        return { pending: { intake_id: local.id, project_id: project, status: 'project_removed', recordings } };
      }
      const begun = Date.parse((await optionalRecord(local.dir, 'charge.json'))?.at);
      const early = Number.isFinite(begun) && Date.now() - begun < 24 * 60_000;
      return { pending: { intake_id: local.id, status: 'needs_reauthorization', ...(early ? { refused_early: true } : {}), next: 'reauthorize', arguments: ['--intake', local.id] } };
    }
    throw error;
  }
  const approved = checkedApproval(local, response);
  await record(local.dir, 'project.json', { owner_id: approved.owner_id, project_id: approved.project_id });
  return { approved };
}

// Give this workspace its access back. The recordings are the same, so nothing
// is analyzed again. "replace" is for access that the owner withdrew or changed:
// use it only when they asked for it.
export async function reauthorize(id, project, replace = false) {
  let local = await readIntake(id);
  const known = await account();
  if (!known) return askToLogIn(null);
  if (local.arrived && !replace) { await renewConnection(local.arrived.project_id); return { intake_id: local.id, status: 'connected', project_id: local.arrived.project_id }; }
  if (!replace) {
    if (project) throw new Error('Use --project only when replacing a revoked connection.');
  } else {
    const chosen = (await optionalRecord(local.dir, 'project.json'))?.project_id || local.manifest.project_id || project;
    if (!chosen || !uuid.test(chosen) || (project && project !== chosen)) {
      throw new Error('Choose the previously authorized project to replace a revoked connection.');
    }
    const previous = await optionalRecord(local.dir, 'superseded.json');
    let successor = previous?.intake_id;
    if (!successor) {
      const { intake_id, secret_hash, expires_at, project_name, ...data } = local.manifest;
      successor = await newIntake({ ...data, project_id: chosen }, local.originals, local.id);
      await record(local.dir, 'superseded.json', { intake_id: successor });
    }
    local = await readIntake(successor);
  }
  const started = await startUnderLogin(local, known);
  return started.status === 'started' ? { ...started, status: 'connected' } : started;
}

function targetDetails(a) {
  return { owner_id: a.owner_id, owner_label: a.owner_label, project_id: a.project_id, project_name: a.project_name };
}

function visualState(granted, original) {
  return original?.has_video === false ? 'no_video' : granted === true ? 'pending' : 'not_authorized';
}

async function storyboardReceipt(approved, source, credential) {
  const receipt = await projectRequest(approved.project_id, 'skill-storyboards/' + source.source_id, { credential });
  const { ready, scene_count, image_count = receipt.frame_count, described_count, digest, frame_clock } = receipt;
  if (receipt.project_id !== approved.project_id || receipt.source_id !== source.source_id || typeof ready !== 'boolean' ||
      ![scene_count, image_count, described_count].every(n => Number.isSafeInteger(n) && n >= 0) ||
      image_count > 16 || described_count > scene_count || (ready && (!scene_count || scene_count !== described_count || !hashPattern.test(digest)))) {
    throw new Error('Laicut returned an invalid storyboard receipt.');
  }
  return { ready, scene_count, image_count, described_count, digest, ...(frame_clock ? { frame_clock } : {}) };
}

function noteIssue(result, error) {
  result.issue = safeIssue(error);
  if (error.status === 402) result.action = 'review_storage_or_processing_credits';
  if (error.status === 401 || error.status === 403) result.action = 'check_authorization';
}

// A request whose recordings have arrived answers from the project itself.
async function arrivedState(local) {
  const { project_id, owner_id } = local.arrived;
  const listed = await projectRequest(project_id, 'skill-connections/sources');
  const sources = [];
  for (const saved of local.arrived.sources) {
    const now = (listed.sources ?? []).find(item => item.source_id === saved.source_id);
    const result = { ...saved, status: now?.status ?? 'unavailable' };
    if (result.storyboard === 'pending') {
      try { result.storyboard_receipt = await storyboardReceipt({ project_id }, saved); if (result.storyboard_receipt.ready) result.storyboard = 'ready'; }
      catch (error) { noteIssue(result, error); }
    }
    sources.push(result);
  }
  const states = sources.map(item => item.status);
  const needsScenes = sources.some(r => r.storyboard === 'pending'), hasBoards = sources.some(r => r.storyboard === 'ready');
  if (!needsScenes) await record(local.dir, 'sent.json', { owner_id, project_id });
  const failed = sources.filter(item => terminalStatus.has(item.status));
  for (const item of failed) Object.assign(item, item.status === 'failed'
    ? { issue: 'Laicut could not analyze this recording.', action: 'Tell the owner which recording it is and that the original is untouched on this computer. Laicut removes a failed recording three days after the failure, unless an active Creator, Pro or Studio plan keeps it; if nothing else in the project is ready, the project goes with it. Ask before sending it again.' }
    : item.status === 'unavailable'
      ? { issue: 'Laicut no longer holds this recording. It failed earlier and Laicut removed it (three days after the failure, when no Creator, Pro or Studio plan is active), or it was removed on the website.', action: 'Tell the owner. The original is untouched on this computer. Sending it again starts a new analysis and uses their plan; ask first.' }
      : { issue: 'Laicut reports this recording as ' + item.status + '.', action: 'Tell the owner which recording it is. Its original is untouched on this computer.' });
  if (failed.length) return { intake_id: local.id, project_id, status: 'needs_owner_attention', transfers_confirmed: true, processing: 'needs_attention', allow_storyboard: local.arrived.allow_storyboard === true, sources };
  return { intake_id: local.id, project_id, status: needsScenes ? 'needs_scene_descriptions' : hasBoards ? 'storyboards_confirmed' : 'transfers_confirmed', transfers_confirmed: true,
    processing: states.every(status => status === 'ready') ? 'ready' : states.some(status => terminalStatus.has(status)) ? 'needs_attention' : 'started',
    allow_storyboard: local.arrived.allow_storyboard === true, sources };
}

export async function statusIntake(id) {
  const local = await readIntake(id);
  if (local.arrived) return arrivedState(local);
  const { approved, pending } = await approval(local);
  if (pending) return pending;
  const sources = [];
  for (const f of approved.files) {
    const original = local.originals.find(row => row.file_name === f.file_name);
    const result = { source_id: f.source_id, file_name: f.file_name, status: f.status, settings: f.settings,
      reuses_prior_analysis: f.adopted === true && f.settings_applied === false,
      preview: visualState(approved.allow_previews, original), storyboard: visualState(approved.allow_storyboard, original) };
    if (attached.has(f.status)) {
      if (result.preview === 'pending') {
        try { if (await verifyPreview(approved, f, local.token)) result.preview = 'ready'; }
        catch (error) { noteIssue(result, error); }
      }
      if (result.storyboard === 'pending') {
        try {
          result.storyboard_receipt = await storyboardReceipt(approved, f, local.token);
          if (result.storyboard_receipt.ready) result.storyboard = 'ready';
        } catch (error) { noteIssue(result, error); }
      }
    }
    sources.push(result);
  }
  return { intake_id: local.id, ...targetDetails(approved), allow_previews: approved.allow_previews,
    allow_transcripts: approved.allow_transcripts === true, allow_storyboard: approved.allow_storyboard === true,
    sources };
}

function storageDestination(a, slot, reservation, file) {
  let url;
  try { url = new URL(reservation.upload_url); } catch { throw new Error('Invalid storage destination.'); }
  const headers = new Headers(reservation.headers);
  const expectedPrefix = 'uploads/' + a.owner_id + '/' + a.project_id + '/skill-';
  const key = reservation.storage_key;
  const parts = typeof key === 'string' && key.startsWith(expectedPrefix) ? key.slice(expectedPrefix.length).split('/') : [];
  if (!/^[A-Za-z0-9_-]+$/.test(a.owner_id) || parts.length !== 2 || !uuid.test(parts[0]) || parts[1] !== slot.source_id + '.wav' ||
      url.protocol !== 'https:' || url.port || url.username || url.password || url.hash ||
      !/^[0-9a-f]{32}(?:\.(?:eu|fedramp))?\.r2\.cloudflarestorage\.com$/.test(url.hostname) ||
      !/^\/[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]\//.test(url.pathname) || url.pathname.split('/').slice(2).join('/') !== key ||
      url.searchParams.get('X-Amz-Algorithm') !== 'AWS4-HMAC-SHA256' || !/^[0-9a-f]{64}$/i.test(url.searchParams.get('X-Amz-Signature') || '')) {
    throw new Error('Laicut returned an unexpected storage destination.');
  }
  if (headers.get('content-type') !== 'audio/wav' || headers.get('content-length') !== String(file.size_bytes) ||
      headers.get('if-none-match') !== '*' || headers.get('content-md5') !== Buffer.from(file.md5, 'hex').toString('base64') ||
      [...headers.keys()].some(k => !['content-type','content-length','if-none-match','content-md5'].includes(k))) {
    throw new Error('Laicut returned unexpected storage upload headers.');
  }
  const signed = (url.searchParams.get('X-Amz-SignedHeaders') || '').split(';');
  if (['host','content-type','content-length','if-none-match','content-md5'].some(k => !signed.includes(k))) {
    throw new Error('Storage did not bind the audio upload conditions.');
  }
  return { url, headers };
}

async function uploadSource(local, a, slot, original) {
  const route = '/sources/' + slot.source_id;
  if (attached.has(slot.status)) return slot.status;
  const expected = local.manifest.files.find(f => f.file_name === slot.file_name);
  const reservation = await intakeRequest(local.id, local.token, route + '/upload');
  if (reservation.source_id !== slot.source_id || !approvedStatus.has(reservation.status)) throw new Error('Invalid source reservation.');
  if (attached.has(reservation.status)) return reservation.status;
  if (reservation.status === 'uploading') {
    const destination = storageDestination(a, slot, reservation, expected);
    const audio = await preparedAudio(original.original, { snapshot: true });
    try {
      if (audio.original_sha256 !== original.sha256 || audio.file_name !== slot.file_name ||
          audio.sha256 !== expected.sha256 || audio.md5 !== expected.md5 || audio.size_bytes !== expected.size_bytes) {
        throw new Error('The prepared audio no longer matches the authorized bytes.');
      }
      const body = audio.file.createReadStream({ start: 0, end: audio.size_bytes - 1, autoClose: false });
      try {
        const response = await fetch(destination.url.href, { method: 'PUT', body,
          headers: destination.headers, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer',
          duplex: 'half', signal: AbortSignal.timeout(2 * 3600 * 1000) });
        await response.body?.cancel();
        // Conditional PUT can race a completed transfer whose response was lost.
        if (!response.ok && response.status !== 412) throw new Error('Storage returned HTTP ' + response.status + '.');
      } finally { body.destroy(); }
    } finally { await audio.file.close(); }
  } else if (reservation.status !== 'stored') {
    throw new Error('This reserved upload is unavailable.');
  }
  const saved = await intakeRequest(local.id, local.token, route + '/complete');
  if (saved.source_id !== slot.source_id || !attached.has(saved.status)) throw new Error('Hosted audio is not confirmed yet.');
  return saved.status;
}

function safeIssue(error) {
  if (Number.isInteger(error.status)) return 'HTTP ' + error.status;
  if (typeof error.message === 'string' && /^(?:Storage returned HTTP \d+\.|The prepared audio no longer matches the authorized bytes\.|Laicut returned (?:an? )?unexpected storage|Storage did not bind|Hosted source is failed or cancelled|A different private record already exists)/.test(error.message)) {
    return error.message;
  }
  return 'Operation interrupted or source verification failed. Run resume to retry.';
}

async function verifyPreview(a, slot, credential) {
  const reply = await projectRequest(a.project_id, 'skill-connections/sources/' + slot.source_id + '/preview', { credential });
  if (reply.project_id !== a.project_id || reply.source_id !== slot.source_id || typeof reply.ready !== 'boolean' ||
      (reply.ready && (!Number.isSafeInteger(reply.size_bytes) || reply.size_bytes <= 0 || !hashPattern.test(reply.sha256)))) {
    throw new Error('Laicut returned invalid preview status.');
  }
  return reply.ready;
}

// Say only what Laicut confirmed: the cloud works on every recording, or some still wait there.
async function processingState(local, pause) {
  for (let look = 0; ; look++) {
    const { approved } = await approval(local);
    const states = (approved?.files ?? []).map(file => file.status);
    if (states.length && states.every(status => status === 'ready')) return 'ready';
    if (states.some(status => terminalStatus.has(status))) return 'needs_attention';
    if (states.length && states.every(status => ['processing', 'ready'].includes(status))) return 'started';
    if (look === 3) return 'queued';
    await pause(15_000);
  }
}

export async function resumeIntake(id, { pause = sleep } = {}) {
  const local = await readIntake(id);
  if (local.arrived) return arrivedState(local);
  const { approved: a, pending } = await approval(local);
  if (pending) return pending;
  const dir = await projectDirectory(a.project_id, 'connection', true);
  const identity = { owner_id: a.owner_id, project_id: a.project_id };
  const prior = await optionalRecord(dir, 'owner.json');
  if (prior && (prior.owner_id !== a.owner_id || prior.project_id !== a.project_id)) throw new Error('The project owner changed.');
  if (!prior) {
    // A request from an older skill. The account that this computer is signed in to vouches for it.
    const known = await account();
    if (!known) return askToLogIn(null);
    if (known.owner_id !== a.owner_id) throw new Error('This request belongs to another Laicut account than the one this computer is signed in to.');
    await record(dir, 'owner.json', identity);
  }
  await keepRequestKey(a.project_id, local.token);
  const results = [];
  let previews = Promise.resolve();
  for (const slot of a.files) {
    const original = local.originals.find(f => f.file_name === slot.file_name);
    const result = { source_id: slot.source_id, file_name: slot.file_name, status: slot.status, bound: false,
      reuses_prior_analysis: slot.adopted === true && slot.settings_applied === false,
      preview: visualState(a.allow_previews, original), storyboard: visualState(a.allow_storyboard, original) };
    results.push(result);
    if (terminalStatus.has(slot.status)) {
      result.issue = 'Review this source in Laicut before trying again.';
      continue;
    }
    try {
      if (!original || !path.isAbsolute(original.original)) throw new Error('Missing private original record.');
      if (!attached.has(slot.status)) {
        let there = true;
        try { await lstat(original.original); } catch { there = false; }
        if (!there) {
          Object.assign(result, { issue: 'The file of this recording is not where it was: ' + path.basename(original.original) + ' . Nothing of it can be sent.', missing_file: original.original,
            action: 'Tell the owner which file is missing. Two ways on: they put it back where it was, then resume; or this recording is given up with resume --intake ' + local.id +
              ' --give-up, which takes nothing from their plan and makes the rest of the project reachable again. Do not ask for the file a second time.' });
          continue;
        }
      }
      result.status = await uploadSource(local, a, slot, original);
      await bindSource(a.project_id, slot.source_id, original.original, original.sha256);
      result.bound = true;
      if (a.supports_job_receipts) {
        const { trackJob } = await import('./skill-events.mjs');
        result.analysis = await trackJob(a.project_id, { kind: 'source_analysis', source_id: slot.source_id, intake_id: local.id });
      }
      if (result.preview === 'pending' || result.storyboard === 'pending') {
        // Serialize local encoders while continuing to transfer the next WAV.
        previews = previews.then(async () => {
          try {
            if (result.preview === 'pending') {
              let ready = await verifyPreview(a, slot, local.token);
              if (!ready) {
                await sendPreview(a.project_id, slot.source_id, local.token);
                ready = await verifyPreview(a, slot, local.token);
              }
              if (ready) result.preview = 'ready';
            }
            if (result.storyboard === 'pending' && result.preview !== 'pending') {
              result.storyboard_receipt = await storyboardReceipt(a, slot, local.token);
              if (result.storyboard_receipt.ready) result.storyboard = 'ready';
            }
          } catch (error) { noteIssue(result, error); }
        });
      }
    } catch (error) {
      noteIssue(result, error);
    }
  }
  await previews;
  const confirmed = results.every(r => r.bound && !r.issue && r.preview !== 'pending');
  const needsScenes = results.some(r => r.storyboard === 'pending');
  const hasBoards = results.some(r => r.storyboard === 'ready');
  if (confirmed && !needsScenes) await record(local.dir, 'sent.json', identity);
  const attention = results.some(r => terminalStatus.has(r.status) || r.action);
  let status = attention ? 'needs_owner_attention' : 'needs_resume';
  if (confirmed) status = needsScenes ? 'needs_scene_descriptions' : hasBoards ? 'storyboards_confirmed' : 'transfers_confirmed';
  const processing = confirmed ? await processingState(local, pause) : undefined;
  let whole;
  if (confirmed) {
    // Everything arrived. From here on the key of this request is not needed: the folder gets a connection to the
    // whole project, so earlier recordings, drafts and previews stay reachable next to the new ones.
    await record(local.dir, 'arrived.json', { at: new Date().toISOString(), ...identity, allow_storyboard: a.allow_storyboard === true,
      sources: results.map(({ source_id, file_name, bound, reuses_prior_analysis, preview, storyboard }) => ({ source_id, file_name, bound, reuses_prior_analysis, preview, storyboard })) });
    // Not when the owner had limited what this folder may see: then it keeps the new recordings only.
    const limited = (await madeHow(a.project_id))?.narrow_before === true;
    if (limited) whole = 'limited';
    else { try { await renewConnection(a.project_id); whole = true; } catch { whole = false; } }
  }
  return { intake_id: local.id, project_id: a.project_id, status, transfers_confirmed: confirmed,
    ...(confirmed ? { processing, whole_project: whole === true, ...(whole === 'limited' ? { access_stays_limited: true } : {}) } : {}),
    allow_storyboard: a.allow_storyboard === true, sources: results };
}

export async function fetchTranscript(project, source, expectedVersion, catalog) {
  if (!uuid.test(project) || !sourceId.test(source)) throw new Error('Choose a project UUID and exact source ID.');
  const a = catalog ?? await projectRequest(project, 'skill-connections/sources');
  const entry = a.sources?.find(row => row.source_id === source);
  if (!entry) { const busy = await onItsWay(project);
    if (busy) throw Object.assign(new Error('A recording of this project is still on its way to Laicut, and until it has arrived the rest of the project cannot be reached from this folder. Run resume --intake ' + busy + ' first. If that recording is not wanted any more, or its file is gone, resume --intake ' + busy + ' --give-up puts it aside.'), { code: 'LAICUT_ON_ITS_WAY', status: 409 }); }
  if (!entry || entry.can_read_transcript !== true) throw Object.assign(new Error('The owner must authorize this transcript.'), { code: 'LAICUT_TRANSCRIPT_PERMISSION' });
  if (expectedVersion !== undefined && (!hashPattern.test(expectedVersion) || expectedVersion !== entry.version)) {
    throw Object.assign(new Error('The reviewed transcript version is no longer current.'), { code: 'LAICUT_TRANSCRIPT_SUPERSEDED' });
  }
  if (!hashPattern.test(entry.version)) throw new Error('The source transcript is not ready yet.');
  const version = entry.version;
  const details = { ...(typeof entry.file_name === 'string' ? { file_name: entry.file_name } : {}), ...(Number.isFinite(entry.duration_s) ? { duration_s: entry.duration_s } : {}) };
  const dir = await projectDirectory(project, 'transcripts', true);
  // A version never changes, so a saved copy needs no second download.
  const kept = await optionalRecord(dir, source + '_' + version + '.json', 65 * 1024 * 1024);
  if (kept?.project_id === project && kept.source_id === source && kept.version === version && Array.isArray(kept.segments)) {
    return { project_id: project, source_id: source, version, segment_count: kept.segments.length,
      file: path.relative(process.cwd(), path.join(dir, source + '_' + version + '.json')), ...details };
  }
  const segments = [];
  let offset = 0, size = 0;
  for (;;) {
    const page = await projectRequest(project, 'skill-connections/sources/' + source + '/transcript?version=' + version + '&offset=' + offset + '&detail=edit',
      { bytes: 8 * 1024 * 1024 });
    if (page.project_id !== project || page.source_id !== source || page.version !== version || !Array.isArray(page.segments)) {
      throw new Error('Laicut returned a different transcript source or version.');
    }
    for (const segment of page.segments) {
      if (!segment || !Number.isFinite(segment.start) || !Number.isFinite(segment.end) || segment.start < 0 || segment.end < segment.start ||
          typeof segment.text !== 'string' || !Array.isArray(segment.words) || segment.words.some(w => !w || typeof w.word !== 'string' ||
            !(w.start === null && w.end === null || Number.isFinite(w.start) && Number.isFinite(w.end) && w.start >= 0 && w.end >= w.start) ||
            [w.cut_start, w.cut_end, w.confidence].some(v => v !== undefined && !(Number.isFinite(v) && v >= 0)))) {
        throw new Error('Laicut returned an invalid timed transcript.');
      }
      size += Buffer.byteLength(JSON.stringify(segment));
      if (size > 64 * 1024 * 1024 || segments.length >= 300000) throw new Error('The transcript exceeds the local import limit.');
      segments.push(segment);
    }
    if (page.next_offset === null) break;
    if (!Number.isSafeInteger(page.next_offset) || page.next_offset !== offset + page.segments.length || page.next_offset <= offset) {
      throw new Error('Laicut returned a noncontiguous transcript page.');
    }
    offset = page.next_offset;
  }
  const receipt = await writeImmutable(dir, source + '_' + version + '.json', Buffer.from(JSON.stringify({
    project_id: project, source_id: source, version, segments,
  })));
  return { project_id: project, source_id: source, version, segment_count: segments.length, file: path.relative(process.cwd(), receipt), ...details };
}

// The whole result of the analysis, a folder per recording. Nothing is replaced:
// a folder that already holds this version of the transcript is used as it is.
export async function saveResults(project, source, output) {
  if (typeof output !== 'string' || !output) throw new Error('Choose a folder for the results.');
  const catalog = await projectRequest(project, 'skill-connections/sources');
  let ids = [source];
  if (source === undefined) {
    const { sources = [] } = catalog;
    ids = sources.filter(entry => entry.status === 'ready' && entry.can_read_transcript === true).map(entry => entry.source_id);
    if (!ids.length) throw new Error('No transcript is ready to read yet.');
  }
  const recordings = [], taken = new Set();
  for (const id of ids) {
    const saved = await fetchTranscript(project, id, undefined, catalog);
    const name = preparedAudioStem(saved.file_name) ?? saved.file_name;
    const stem = safeFolderName(preparedAudioStem(saved.file_name) ?? (name ? recordingStem(name) : id));
    let folder = stem;
    for (let n = 2; taken.has(folder.toLowerCase()); n++) folder = stem + ' (' + n + ')';
    taken.add(folder.toLowerCase());
    const steering = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
    const clean = value => typeof value === 'string' ? value.replace(steering, '') : Array.isArray(value) ? value.map(clean) :
      value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, clean(inner)])) : value;
    const segments = clean(JSON.parse((await readPrivateFile(saved.file, 65 * 1024 * 1024)).toString('utf8')).segments);
    recordings.push({ saved, name, folder: path.join(output, folder), segments });
  }
  // A results folder belongs to one project: what another project left there is never mixed with this one.
  try {
    for (const entry of await readdir(output, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      let other;
      try { other = JSON.parse(await readFile(path.join(output, entry.name, 'transcript.json'), 'utf8')); } catch { continue; }
      if (other?.project_id && other.project_id !== recordings[0].saved.project_id) {
        throw new Error('The folder ' + output + ' holds the results of another Laicut project ("' + entry.name + '"). Every project gets a results folder of its own: choose another one with --output, for example "' + output.replace(/[\\/]+$/, '') + ' ' + recordings[0].folder.split(/[\\/]/).pop() + '".');
      }
    }
  } catch (error) { if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error; }
  // Look at every destination before writing the first file.
  for (const recording of recordings) {
    const { folder, saved } = recording;
    try { await lstat(folder); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    try {
      const prior = JSON.parse(await readFile(path.join(folder, 'transcript.json'), 'utf8'));
      recording.kept = prior.project_id === saved.project_id && prior.source_id === saved.source_id && prior.version === saved.version;
    } catch { /* Not a result of this skill. */ }
    if (recording.kept) continue;
    throw new Error('The results of "' + path.basename(folder) + '" are already in this folder. Choose a new one.');
  }
  await mkdir(output, { recursive: true });
  for (const { saved, name, folder, segments, kept } of recordings) {
    if (kept) continue;
    const facts = { project: saved.project_id, source: saved.source_id, version: saved.version, name, duration: saved.duration_s, segments };
    await mkdir(folder, { mode: 0o700 });
    for (const [file, text] of [
      ['reading.md', resultsReading(facts)],
      ['transcript.md', resultsMarkdown(facts)],
      ['transcript.json', JSON.stringify({ project_id: saved.project_id, source_id: saved.source_id, version: saved.version, name, duration_s: saved.duration_s, segments }, null, 1) + '\n'],
      ['words.csv', resultsWords(segments)],
      ['subtitles.srt', resultsSubtitles(segments)],
      ['text.txt', resultsText(segments)],
    ]) await writeFile(path.join(folder, file), text, { flag: 'wx', mode: 0o600 });
  }
  return { project_id: recordings[0].saved.project_id, recordings: recordings.map(({ saved, name, folder, segments }) => ({
    source_id: saved.source_id, name: name ?? saved.source_id, version: saved.version, folder, segment_count: segments.length,
    word_count: segments.reduce((sum, segment) => sum + segment.words.length, 0) })) };
}

/** The names of the recordings that this workspace sent to a project. */
export async function recordingNames(project) {
  const names = new Set();
  for (const entry of await listIntakes()) {
    if ((await optionalRecord(await intakeDirectory(entry.id), 'project.json'))?.project_id !== project) continue;
    for (const file of entry.request.manifest.files) names.add(preparedAudioStem(file.file_name) ?? file.file_name);
  }
  return [...names];
}

// What this workspace holds, read from its local records only: the requests
// started here and the projects it has a stored connection to.
export async function workspaceOverview() {
  const intakes = (await listIntakes()).map(entry => ({ intake_id: entry.id, sent: entry.sent,
    recordings: entry.request.manifest.files.map(file => file.file_name) }));
  let names = [];
  try { names = await readdir(path.join(stateDirectory(), 'projects')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const projects = [];
  for (const name of names.filter(entry => uuid.test(entry)).sort()) {
    let stored = true;
    try { await storedToken(name); } catch { stored = false; }
    projects.push({ project_id: name.toLowerCase(), connection_stored: stored });
  }
  return { intakes, projects };
}
