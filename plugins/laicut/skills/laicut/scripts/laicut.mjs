#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findMediaTool, helperSetAside, helperUrl, installedHelper, mediaInput, mediaToolEnv, neutralDirectory, toolsInstaller } from './media-tools.mjs';
import { installTools } from './media-tools.mjs';
import { readBinding } from './bind-source.mjs';
import { editorLink, listSelections, renderSelected, selectScript } from './select-script.mjs';

import { accountProjects, connect, connectByLogin, projectRequest } from './skill-connection.mjs';
import { collectScript, sendDraft, sendPreview } from './skill-draft.mjs';
import { startReprocess, reprocessStatus } from './skill-reprocess.mjs';
import { fetchTranscript, reauthorize, resumeIntake, startIntake, statusIntake, saveResults, workspaceOverview } from './skill-audio.mjs';
import { guide, guideError } from './skill-guide.mjs';
import { account, login, logout, waitForLogin } from './skill-login.mjs';
import { keepStateOutOfGit, shortCommands, stateNote, stateOutsideProject, workspaceFile } from './private-state.mjs';
import { portableJson, startOfCommand, windows, windowsFolderProblem } from './platform.mjs';
import { finishedVideoHere, finishedVideoSentence } from './finished-video.mjs';
import { isPreparedAudioName } from './prepared-audio.mjs';

// What Laicut has of a project: only the sound that this plugin sent, or the full video that the owner uploaded on the website.
async function projectHolds(project) {
  try {
    const sources = (await projectRequest(project, 'skill-connections/sources')).sources ?? [];
    const sound = sources.filter(entry => isPreparedAudioName(entry.file_name)).length;
    return !sources.length ? undefined : sound === sources.length ? 'sound_only' : sound ? 'mixed' : 'full_video';
  } catch { return undefined; }
}

// Do the recordings that this folder sent to the project have a picture? false: none of them has. undefined: not known here.
async function projectPicture(project) {
  try {
    const { intakesHere } = await import('./skill-audio.mjs');
    const sent = (await intakesHere()).filter(entry => entry.project_id === project).flatMap(entry => entry.request.originals ?? []);
    return sent.length ? sent.some(item => item.has_video !== false) : undefined;
  } catch { return undefined; }
}
const SOUND_ONLY = 'The recordings of this project have no picture, so there is no video to make. The finished product is a WAV: in the Editor the owner saves the Script and presses Export, Audio · WAV, Start; or it is made on this computer with media assemble and an output that ends in .wav (references/media.md).';

// How a command is started, written out for the shell this one was started
// from. The launcher next to this file chooses the Node.js to use.
const startWith = startOfCommand(fileURLToPath(new URL('.', import.meta.url)).replace(/[\\/]$/, ''));

const usage = `Laicut commands
  doctor
  install-tools                          (Node.js and FFmpeg into ~/.laicut/bin; only after the owner said yes)
  prepare FILE [FILE ...]
  scenes FILE [FILE ...]
  scene-frame --project UUID --source-id src_N (--scene N | --frame ORIGINAL_FRAME)
  send-storyboard --project UUID --source-id src_N --descriptions FILE
  login                                  (once per computer; a short link for the owner)
  wait-login
  logout
  projects [--find TEXT]                 (what the owner already has in Laicut)
  intake FILE [FILE ...]                 (a look: what to ask and say to the owner; sends nothing)
  intake --language CODE|CODE,CODE|auto --speakers one|several [--names TEXT] [--hesitations yes|no] [--project UUID | --name TITLE] [--prompt TEXT] FILE [FILE ...]
  intake --settings FILE [--project UUID | --name TITLE] [--prompt TEXT] FILE [FILE ...]
                                         (with the answers it still only looks, and answers what to tell the owner;
                                          --start: send and start; needs that look, made in the last hour for the same files, names and answers;
                                          --yes: the owner agreed (needed for more than an hour, or more than a quarter of their plan);
                                          --speak LANGUAGE: the language you talk with the owner in, for the line they are shown at the start
                                            (finished sentences: en, ru, be, uk, pl, de, fr, es; English for any other);
                                          --again: analyse a recording a second time, after the owner said so)
  resume [--intake UUID]
  resume --intake UUID --give-up         (put a request aside whose recording is not wanted or whose file is gone)
  status [--intake UUID]                 (also what a started request sent and used: what_went)
  reprocess --project UUID --source-id src_N --version REVIEWED_VERSION --settings FILE [--start SECONDS --end SECONDS] [--retry-of REQUEST_UUID]
  reprocess --project UUID --retry-of REQUEST_UUID
  events --project UUID [--wait [--report-after MINUTES]] [--notify]
  news                                   (what finished since the owner last heard; run it first in a new chat)
  track --project UUID (--render RENDER_UUID | --source-id src_N)
  ack-event --project UUID --watch UUID --event UUID
  status --project UUID [--request REQUEST_UUID]
  resume --project UUID [--request REQUEST_UUID] [--wait]
  reauthorize [--intake UUID] [--replace --project UUID]
  transcript --project UUID --source-id src_N [--version REVIEWED_VERSION]
  results --project UUID [--source-id src_N] [--output FOLDER]   (without --output: ./results in the project folder)
  reading-view TRANSCRIPT_FILE           (one line per segment: start, speaker, text)
  subtitles --results FOLDER [--video FINISHED.mp4 | --draft DRAFT_LINK | --selection SELECTION | --plan PLAN.json] [--source-id src_N] [--fixes FIXES.json] [--format srt|vtt|both] [--output NAME]
                                         (--video: the times of the finished file, from the map render kept beside it; --draft, --selection: of the compiled plan; --plan: before joining)
                                         (subtitles of a recording, or of a cut with the times of the cut; on this computer)
  media check|sound|join|assemble|sync ...  (sound and video on this computer, without Laicut; media --help)
  originals (--project UUID | --selection PROJECT_UUID/SCRIPT_UUID/SHA256) [--source-id src_N] [FILE_OR_FOLDER ...]
  bind-source --project UUID --source-id src_N --original FILE
  connect --project UUID [--key]         (by login; --key takes a key on hidden input)
  sources --project UUID
  open-editor --project UUID [--source-id src_N]
  check-plan --file PLAN.json [--results FOLDER] [--target SECONDS|M:SS]
  send-draft --project UUID --file PLAN.json [--results FOLDER] [--target SECONDS|M:SS] [--after-reprocess REQUEST_UUID]...
  send-preview --project UUID --source-id src_N
  collect-script --editor-url DRAFT_LINK
  editor-link --project UUID --script-id UUID
  select-script --editor-url URL --script FILE
  selections --project UUID
  render --selection PROJECT_UUID/SCRIPT_UUID/SHA256 --output NEW.mp4
  render --draft DRAFT_LINK --output PREVIEW.mp4   (a preview of your own draft, before the owner chose a version)
  large-video (--selection SELECTION | --draft DRAFT_LINK) [--size WIDTHxHEIGHT] [--quality small|normal|high] --output NEW.mp4
                                         (the same cut above 1080p, up to 4096x2304, put together by the media program; listen to its joins)

Run a command from the owner's project folder, which is the workspace:
  ${startWith} COMMAND
status without options gives an overview of this workspace.
Every result carries guidance: what to tell the owner and what to do next.
prepare runs locally. render requests final instructions from Laicut and runs FFmpeg on the local originals.`;

function named(args, names) {
  const values = new Map();
  for (let n = 0; n < args.length; n += 2) {
    if (!names.includes(args[n]) || values.has(args[n]) || !args[n + 1]) {
      throw new Error('Missing, duplicate or unknown option. See --help.');
    }
    values.set(args[n], args[n + 1]);
  }
  if (values.size !== names.length) throw new Error('Missing required option. See --help.');
  return names.map(name => values.get(name));
}

function intakeArguments(args, names, filesAllowed = false) {
  const options = {}, files = [];
  let pathsOnly = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!pathsOnly && arg === '--') { pathsOnly = true; continue; }
    if (!pathsOnly && arg.startsWith('--')) {
      const name = arg.slice(2);
      if (!names.includes(name) || (name !== 'after-reprocess' && Object.hasOwn(options, name))) {
        throw new Error((names.includes(name) ? 'The option --' + name.slice(0, 40) + ' was given twice.' : 'This command has no option --' + name.slice(0, 40) + '.') +
          ' It takes: ' + names.map(one => '--' + one).join(', ') + '. See --help.');
      }
      if (['replace','wait','notify','key','again','start','yes','give-up'].includes(name)) { options[name] = true; continue; }
      const value = args[++i];
      if (!value || value.startsWith('--')) throw new Error('The option --' + name + ' needs a value after it.');
      if (name === 'after-reprocess') (options[name] ??= []).push(value);
      else options[name] = value;
    } else if (filesAllowed) files.push(arg);
    else throw new Error('Unexpected positional argument.');
  }
  return { files, options };
}

// Why the folder with the sign-in and the programs is not the owner's alone, or null.
function homeFolderProblem() {
  if (shortCommands()) return null;
  const root = path.join(homedir(), '.laicut');
  for (const dir of [root, path.join(root, 'login'), path.join(root, 'keys')]) {
    let info;
    try { info = lstatSync(dir); } catch { continue; }
    if (!info.isDirectory()) return { folder: dir, problem: 'it is not a plain folder' };
    if (windows) { const problem = windowsFolderProblem(root); if (problem) return { folder: root, problem }; continue; }
    if (process.getuid && info.uid !== process.getuid()) return { folder: dir, problem: 'another account owns it' };
    if (Number(info.mode) % 0o100 !== 0) return { folder: dir, problem: 'other accounts can open it', fix: "chmod -R go-rwx '" + root.replaceAll("'", "'\\''") + "'" };
  }
  return null;
}

function doctor() {
  const report = { node: { version: process.version, ready: true } };
  for (const [name, flag] of [['ffmpeg', '-version'], ['ffprobe', '-version']]) {
    try {
      const executable = findMediaTool(name);
      const version = execFileSync(executable, [flag], {
        cwd: neutralDirectory(), env: mediaToolEnv(), encoding: 'utf8', timeout: 10000, windowsHide: true,
        maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe']
      }).split(/\r?\n/, 1)[0];
      // An older Linux build prepares sound and previews. Scene lists and local renders need version 6.
      const reader = mediaInput(executable);
      report[name] = { version, ready: Boolean(reader), ...(reader?.protocol === 'file' ? { sound_and_previews_only: true } : {}) };
    } catch {
      report[name] = { ready: false };
    }
  }
  const helper = installedHelper(), installer = toolsInstaller(), home = homeFolderProblem(), aside = helperSetAside();
  return { hosted_editor: 'https://www.laicut.com', local_tools: report, ...(aside && report.ffmpeg.ready !== true ? { installed_but_not_used: aside } : {}),
    helper: helper ? { installed: true, ...helper } : { installed: false, ...(helperUrl ? { download: helperUrl } : {}) },
    ...(installer ? { can_install: { command: 'install-tools', download: installer.size, on_disk: installer.disk, from: installer.from } } : {}),
    private_folder: home ? { ready: false, ...home } : { ready: true },
    finished_video: finishedVideoHere() };
}

// What the driver says about its comparison of the finished file with the originals.
const moved = encoder => typeof encoder?.transitions === 'string' ? ' So that every picture of the plan is there, the render program set the transitions between the pieces ' + encoder.transitions + '.' : '';
const placesCompared = encoder => Number.isInteger(encoder?.places) && encoder.places > 0
  ? ' It also compared a small picture and a short stretch of sound of the finished file with the original at ' + encoder.places + ' place' + (encoder.places === 1 ? '' : 's') + ' (the middle of a piece each): not black, not silent, and the same picture to within one frame. That is ' + encoder.places + ' place' + (encoder.places === 1 ? '' : 's') + ', not the whole file.' + moved(encoder)
  : typeof encoder?.places === 'string' ? ' The finished file was ' + encoder.places + '.' + moved(encoder) : moved(encoder);
function draftOfLink(link) {
  let url;
  try { url = new URL(link); } catch { throw new Error('Choose the exact Laicut Editor draft link.'); }
  const project = url.pathname.split('/')[2]?.toLowerCase(), draft = url.searchParams.get('draft')?.toLowerCase();
  if (url.origin !== 'https://www.laicut.com' || !/^\/editor\/[0-9a-f-]{36}$/i.test(url.pathname) || !/^[0-9a-f-]{36}$/.test(draft ?? '')) throw new Error('Choose the exact Laicut Editor draft link.');
  return { project, draft };
}
// The plan that Laicut compiles for a draft link or a chosen Script, from the originals on this computer. No file is made.
async function compiledPlan({ draft, selection }) {
  if (!finishedVideoHere().possible) throw new Error('this build or this computer cannot read the originals for the compiled plan');
  if (draft) { const { project, draft: id } = draftOfLink(draft); const { renderDraft } = await import('./render.mjs'); return renderDraft({ projectId: project, draftId: id, planOnly: true }); }
  const { compiledSelection } = await import('./select-script.mjs');
  return compiledSelection(selection);
}
async function main([command, ...args]) {
  if (!command || ['--help', '-h', 'help'].includes(command)) { console.log(usage + '\n' + finishedVideoSentence() + (finishedVideoHere().possible ? '' : ' So originals, render and selections are of no use here.')); return; }
  let result;
  switch (command) {
    case 'doctor':
      named(args, []);
      result = doctor();
      break;
    case 'install-tools':
      named(args, []);
      result = installTools();
      break;
    case 'subtitles': {
      const { options } = intakeArguments(args, ['results', 'transcript', 'plan', 'selection', 'draft', 'video', 'source-id', 'fixes', 'format', 'output']);
      const { subtitles } = await import('./subtitles.mjs');
      const { openSelection } = await import('./select-script.mjs');
      const { mapOfPlan, rangesOfMap, readMap } = await import('./cut-map.mjs');
      result = await subtitles(options, openSelection, { readMap, rangesOfMap, compiled: async chosen => mapOfPlan((await compiledPlan(chosen)).plan) });
      break;
    }
    // The chosen cut larger than Laicut's plans go: the compiled ranges, put together by the media program from the originals.
    case 'large-video': {
      const { options } = intakeArguments(args, ['selection', 'draft', 'size', 'quality', 'output']);
      if (!options.selection === !options.draft) throw new Error('Supply the cut with --selection or with --draft.');
      const video = finishedVideoHere();
      if (!video.possible) throw new Error('The finished video cannot be made here: ' + video.why + '. Nothing was changed.');
      const { largeVideo } = await import('./cut-map.mjs');
      const { readBinding } = await import('./bind-source.mjs');
      const project = options.selection ? String(options.selection).split('/')[0].toLowerCase() : draftOfLink(options.draft).project;
      result = await largeVideo({ compiled: () => compiledPlan(options), originalOf: async id => (await readBinding(project, id)).original, output: options.output, size: options.size, quality: options.quality });
      break;
    }
    // Sound and video on this computer, without Laicut: the media program answers by itself.
    case 'media': {
      const { spawnSync } = await import('node:child_process');
      const done = spawnSync(process.execPath, [fileURLToPath(new URL('./media.mjs', import.meta.url)), ...process.argv.slice(3)], { stdio: 'inherit', windowsHide: true });
      if (done.error) throw new Error('The media program could not be started.');
      process.exitCode = done.status ?? 1;
      break;
    }
    // A transcript as one line per segment: start, speaker, text. Plain lines, not JSON.
    case 'reading-view': {
      if (args.length !== 1 || args[0].startsWith('--')) throw new Error('Give one transcript file. See --help.');
      const { readFileSync } = await import('node:fs');
      const { transcriptFileOf } = await import('./results-folder.mjs');
      let saved;
      try { saved = JSON.parse(readFileSync(transcriptFileOf(args[0]), 'utf8')); } catch (error) { if (error.code) throw error; }
      if (!Array.isArray(saved?.segments)) throw new Error('This file is not a transcript saved by transcript or results.');
      // Like every other output: no control characters from the transcript reach the terminal, and on Windows the text is ASCII with \u escapes.
      const clean = value => String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, ' ').replace(/ +/g, ' ').trim();
      for (const segment of saved.segments) console.log(portableJson(Number(segment.start).toFixed(2) + '\t' + clean(segment.speaker) + '\t' + clean(segment.text)));
      break;
    }
    case 'scenes':
    case 'prepare': {
      if (!args.length) throw new Error('Supply at least one local media file.');
      const { prepare } = await import('./prepare.mjs');
      result = await prepare(args);
      break;
    }
    case 'intake': {
      const { files, options: given } = intakeArguments(args, ['project', 'name', 'settings', 'prompt', 'language', 'speakers', 'names', 'hesitations', 'again', 'start', 'yes', 'speak'], true);
      // --speak is the language Claude talks with the owner in: for the line they are shown, not for Laicut.
      const { speak, ...options } = given;
      result = await startIntake(files, options);
      if (speak && result?.status === 'started' && result.intake_id) {
        await (await import('./skill-audio.mjs')).rememberSpeak(result.intake_id, speak);
        if (result.charge) result.charge = { ...result.charge, speak };
      }
      if (result?.status === 'ready_to_start') result.speak_given = !!speak;
      // The command that starts what the look showed: the same one, with --start (and --yes where the owner's yes is needed).
      if (['ready_to_start', 'project_gone', 'analysed_before'].includes(result.status)) result.start_arguments = [...args.filter(arg => !['--start', '--again', '--yes'].includes(arg)), ...(result.status !== 'ready_to_start' || args.includes('--again') ? ['--again'] : []), '--start', ...(result.needs_yes ? ['--yes'] : [])];
      break;
    }
    case 'reprocess': {
      const { options } = intakeArguments(args, ['project','source-id','version','settings','start','end','retry-of']);
      result = await startReprocess(options);
      break;
    }
    case 'resume':
    case 'status': {
      const { options } = intakeArguments(args, ['intake', 'project', 'request', ...(command === 'resume' ? ['wait', 'give-up'] : [])]);
      if (options['give-up']) {
        if (!options.intake || options.project) throw new Error('Supply the request to give up with --intake.');
        const { giveUp } = await import('./skill-audio.mjs');
        result = await giveUp(options.intake);
        break;
      }
      if (options.project) {
        if (options.intake) throw new Error('Select either an audio intake or a project reprocess request.');
        try { result = await reprocessStatus(options.project, options.request, { resume: command === 'resume', wait: options.wait }); }
        catch (error) {
          // A project this folder is connected to, with no repair yet: an ordinary state, not a fault.
          const none = error.code === 'ENOENT' || /no matching local reprocess request/.test(error.message);
          if (!none || options.request) throw error;
          const { storedToken } = await import('./skill-connection.mjs');
          try { await storedToken(options.project); } catch { throw error; }
          result = { project_id: options.project.toLowerCase(), requests: [] };
        }
      } else {
        if (options.request || options.wait) throw new Error('Choose the project for the reprocess request.');
        if (command === 'status' && !options.intake) {
          // An empty workspace, or one with several requests, is an ordinary state to report.
          const overview = await workspaceOverview();
          const open = overview.intakes.filter(entry => !entry.sent);
          const { draftsOf } = await import('./drafts-ledger.mjs');
          for (const project of overview.projects) { const drafts = await draftsOf(project.project_id); if (drafts.length) project.drafts = drafts; }
          if ((open.length ? open : overview.intakes).length !== 1) {
            result = { status: overview.intakes.length ? 'several_requests' : 'no_requests', ...overview };
            break;
          }
          // Signed out: the list of what this folder holds is still an answer.
          if (overview.intakes.length && !await (await import('./skill-login.mjs')).account()) { result = { status: 'signed_out', ...overview }; break; }
        }
        result = command === 'resume' ? await resumeIntake(options.intake) : await statusIntake(options.intake);
        if (result?.intake_id) { const { whatWent } = await import('./skill-audio.mjs'); Object.assign(result, await whatWent(result.intake_id)); }
        if (command === 'status' && result?.project_id) {
          const drafts = await (await import('./drafts-ledger.mjs')).draftsOf(result.project_id);
          if (drafts.length) result.drafts = drafts;
        }
      }
      break;
    }
    case 'news': {
      named(args, []);
      const { news } = await import('./skill-news.mjs');
      result = await news();
      break;
    }
    case 'login':
      named(args, []);
      result = await login();
      break;
    case 'wait-login':
      named(args, []);
      result = await waitForLogin();
      break;
    case 'logout':
      named(args, []);
      result = await logout();
      break;
    case 'reauthorize': {
      const { options } = intakeArguments(args, ['intake', 'project', 'replace']);
      result = await reauthorize(options.intake, options.project, options.replace);
      break;
    }
    case 'transcript': {
      const { options } = intakeArguments(args, ['project','source-id','version']);
      result = await fetchTranscript(options.project, options['source-id'], options.version);
      break;
    }
    case 'results': {
      const { options } = intakeArguments(args, ['project','source-id','output']);
      if (!options.project) throw new Error('Supply the project: results --project PROJECT_UUID . The files go to the folder results in the project folder, or to the folder named with --output.');
      result = await saveResults(options.project, options['source-id'], options.output ?? path.resolve('results'));
      break;
    }
    case 'bind-source': {
      const { bindChecked } = await import('./originals.mjs');
      result = await bindChecked(...named(args, ['--project', '--source-id', '--original']));
      break;
    }
    case 'originals': {
      const { files, options } = intakeArguments(args, ['project','selection','source-id'], true);
      const { checkOriginals } = await import('./originals.mjs');
      result = await checkOriginals({ project: options.project, selection: options.selection, sourceId: options['source-id'], places: files });
      break;
    }
    case 'connect': {
      const { options } = intakeArguments(args, ['project', 'key']);
      if (!options.project) throw new Error('Supply the project.');
      const known = options.key ? null : await account();
      result = options.key ? await connect(options.project) : known ? await connectByLogin(options.project, known.token) : await login(null);
      if (result?.connected) {
        // Laicut keeps one connection per project, so a request of this folder that had not arrived is cut off by this one: it is put aside and said.
        const { intakesHere, giveUp } = await import('./skill-audio.mjs');
        const dropped = [];
        for (const entry of await intakesHere()) if (entry.project_id === result.project_id && !entry.arrived && !entry.sent) dropped.push(await giveUp(entry.id));
        if (dropped.length) result.requests_given_up = dropped.map(({ intake_id, recordings }) => ({ intake_id, recordings }));
      }
      break;
    }
    case 'projects': {
      const { options } = intakeArguments(args, ['find']);
      const known = await account();
      result = known ? { owner_label: known.owner_label, projects: await accountProjects(known.token, options.find) } : await login(null);
      break;
    }
    case 'sources': {
      const [project] = named(args, ['--project']);
      result = await projectRequest(project, 'skill-connections/sources');
      {
        const { onItsWay } = await import('./skill-audio.mjs');
        const busy = await onItsWay(String(project).toLowerCase());
        if (busy) result.on_its_way = busy;
      }
      break;
    }
    case 'check-plan': {
      const { options } = intakeArguments(args, ['file', 'results', 'target']);
      const { checkPlanFile } = await import('./check-plan.mjs');
      result = checkPlanFile(options);
      break;
    }
    case 'send-draft': {
      const { options } = intakeArguments(args, ['project','file','after-reprocess','results','target']);
      if (!options.project || !options.file) throw new Error('Supply the project and draft plan file.');
      result = await sendDraft(options.project, options.file, options['after-reprocess']);
      // The facts of check-plan, when the saved result is at hand. The draft is sent either way.
      try {
        const { checkPlanFile } = await import('./check-plan.mjs');
        const { plan_file: ignored, ...facts } = checkPlanFile(options);
        result.plan_check = facts;
      } catch (error) { result.plan_check = { status: 'not_checked', why: String(error.message ?? error) }; }
      {
        const { noteDraft } = await import('./drafts-ledger.mjs');
        let title;
        try { title = JSON.parse((await import('node:fs')).readFileSync(options.file, 'utf8')).title; } catch { /* the plan was read and sent already */ }
        const { keepPlan } = await import('./drafts-ledger.mjs');
        const kept = await keepPlan(result.project_id, result.draft_id, options.file);
        await noteDraft(result.project_id, { draft_id: result.draft_id, title, plan_file: options.file, ...(kept ? { plan_as_sent: kept } : {}), editor_url: result.editor_url });
      }
      break;
    }
    case 'events': {
      const { options } = intakeArguments(args, ['project','wait','notify','report-after']);
      const { events } = await import('./skill-events.mjs');
      result = await events(options.project, { ...options, reportAfter: options['report-after'] });
      break;
    }
    case 'open-editor': {
      const { options } = intakeArguments(args, ['project','source-id']);
      if (!options.project) throw new Error('Supply the project.');
      const { openForEditing } = await import('./skill-draft.mjs');
      result = await openForEditing(options.project, options['source-id']);
      break;
    }
    case 'track': {
      const cloud = args.includes('--render');
      const [project, id] = named(args, ['--project', cloud ? '--render' : '--source-id']);
      const { trackJob } = await import('./skill-events.mjs');
      result = await trackJob(project, cloud ? { kind: 'cloud_render', render_id: id } : { kind: 'source_analysis', source_id: id });
      break;
    }
    case 'ack-event': {
      const { acknowledge } = await import('./skill-events.mjs');
      result = await acknowledge(...named(args, ['--project','--watch','--event']));
      break;
    }
    case 'scene-frame': {
      const exactFrame = args.includes('--frame');
      const [project, id, number] = named(args, ['--project', '--source-id', exactFrame ? '--frame' : '--scene']);
      const { original, sha256 } = await readBinding(project, id);
      const { localSceneFrame } = await import('./prepare.mjs');
      result = await localSceneFrame(original, sha256, number, { exactFrame });
      break;
    }
    case 'send-storyboard': {
      const { sendStoryboard } = await import('./skill-storyboard.mjs');
      result = await sendStoryboard(...named(args, ['--project', '--source-id', '--descriptions']));
      break;
    }
    case 'send-preview':
      result = await sendPreview(...named(args, ['--project', '--source-id']));
      break;
    case 'collect-script':
      result = await collectScript(...named(args, ['--editor-url']));
      if (result?.selection) {
        const { noteChosen } = await import('./drafts-ledger.mjs');
        const link = new URL(named(args, ['--editor-url'])[0]);
        await noteChosen(result.selection.split('/')[0], link.searchParams.get('draft'), result.selection, result.name);
      }
      break;
    case 'editor-link':
      result = { url: editorLink(...named(args, ['--project', '--script-id'])) };
      break;
    case 'select-script':
      result = await selectScript(...named(args, ['--editor-url', '--script']));
      break;
    case 'selections':
      result = await listSelections(...named(args, ['--project']));
      break;
    case 'render': {
      const video = finishedVideoHere();
      if (!video.possible) throw new Error('The finished video cannot be made here: ' + video.why + '. Nothing was changed.');
      const { noteVideo } = await import('./drafts-ledger.mjs');
      const { fileFacts, HOW_CHECKED } = await import('./finished-video.mjs');
      if (args.includes('--draft')) {
        const [link, output] = named(args, ['--draft', '--output']);
        let url;
        try { url = new URL(link); } catch { throw new Error('Choose the exact Laicut Editor draft link.'); }
        const project = url.pathname.split('/')[2]?.toLowerCase(), draft = url.searchParams.get('draft')?.toLowerCase();
        if (url.origin !== 'https://www.laicut.com' || !/^\/editor\/[0-9a-f-]{36}$/i.test(url.pathname) || !/^[0-9a-f-]{36}$/.test(draft ?? '')) throw new Error('Choose the exact Laicut Editor draft link.');
        if (await projectPicture(project) === false) throw new Error(SOUND_ONLY);
        const { renderDraft } = await import('./render.mjs');
        let made, again;
        try { made = await renderDraft({ projectId: project, draftId: draft, output }); }
        catch (error) {
          const { mayRenew, renewConnection } = await import('./skill-connection.mjs');
          if (error?.code === 'LAICUT_ACCESS_ENDED') throw error;
          const lost = /Connect this workspace to the Laicut project/.test(String(error?.message));
          const unknown = error?.status === 404 && /draft not found/i.test(String(error?.message));
          if (!lost && !unknown) throw error;
          if (lost) { try { await mayRenew(project, Object.assign(new Error('No key.'), { code: 'ENOENT' })); } catch { throw error; } await renewConnection(project); }
          try { made = await renderDraft({ projectId: project, draftId: draft, output }); }
          catch (second) {
            if (!(second?.status === 404 && /draft not found/i.test(String(second?.message)))) throw second;
            // Laicut ties a draft to the access it was sent under. The plan is still here: send it again.
            const { draftsOf, noteDraft } = await import('./drafts-ledger.mjs');
            const { existsSync } = await import('node:fs');
            const entry = (await draftsOf(project)).find(item => item.draft_id === draft);
            // The plan as it was sent then, never the file as it is now: the file may have become another cut since.
            const asSent = entry?.plan_as_sent && existsSync(entry.plan_as_sent) ? entry.plan_as_sent : null;
            if (!asSent) throw new Error('This draft was sent under an access to the project that Laicut has since replaced, so Laicut no longer gives it to this folder, and the plan as it was sent then is not kept here' +
              (entry?.plan_file ? ' (the file ' + entry.plan_file + ' may have changed since)' : '') + '. Send the plan you mean with send-draft and render the new draft link.');
            const sent = await sendDraft(project, asSent);
            const { keepPlan } = await import('./drafts-ledger.mjs');
            const kept = await keepPlan(project, sent.draft_id, asSent);
            await noteDraft(project, { draft_id: sent.draft_id, title: entry.title, plan_file: entry.plan_file, ...(kept ? { plan_as_sent: kept } : {}), editor_url: sent.editor_url });
            again = { earlier_draft: draft, draft_id: sent.draft_id, editor_url: sent.editor_url, plan: 'as it was sent then' };
            made = await renderDraft({ projectId: project, draftId: sent.draft_id, output });
          }
        }
        result = { ...made, editor_url: again?.editor_url ?? link, ...(again ? { draft_sent_again: again } : {}) };
        Object.assign(result, { file_facts: fileFacts(result.file), checked: HOW_CHECKED + placesCompared(result.encoder) });
        await noteVideo(project, result.draft_sent_again?.draft_id ?? draft, result.file);
        break;
      }
      const chosen = named(args, ['--selection', '--output']);
      if (await projectPicture(String(chosen[0]).split('/')[0]) === false) throw new Error(SOUND_ONLY);
      result = await renderSelected(...chosen);
      Object.assign(result, { file: path.resolve(chosen[1]), file_facts: fileFacts(path.resolve(chosen[1])), checked: HOW_CHECKED + placesCompared(result.encoder) });
      await noteVideo(chosen[0].split('/')[0], chosen[0], path.resolve(chosen[1]));
      break;
    }
    default: throw new Error('Unknown command. See --help.');
  }
  if (result !== undefined) {
    const at = args.indexOf('--project');
    const guideOptions = { project: at >= 0 ? args[at + 1] : undefined, shortCommands: shortCommands() };
    if (['open-editor', 'send-draft', 'collect-script', 'select-script'].includes(command)) {
      const of = result.project_id ?? (at >= 0 ? args[at + 1] : undefined) ?? result.selection?.split('/')[0];
      Object.assign(guideOptions, { video: finishedVideoHere(), holds: of ? await projectHolds(of) : undefined, picture: of ? await projectPicture(of) : undefined });
    } else if (command === 'intake') guideOptions.video = finishedVideoHere();
    if (['sources', 'results'].includes(command) && guideOptions.project) guideOptions.picture = await projectPicture(String(guideOptions.project).toLowerCase());
    const guidance = guide(command, result, guideOptions);
    if (guideOptions.picture === false && guidance?.choices) guidance.choices = guidance.choices.map(choice => ({ ...choice, label: String(choice.label).replace('processed video', 'processed recording') }));
    const outside = stateOutsideProject();
    const links = [...new Set((String(guidance?.tell_owner ?? '').match(/https:\/\/[^\s"'<>]+/g) ?? []).map(link => link.replace(/[.,;:!?)]+$/, '')))];
    const extra = {
      run: startWith + ' COMMAND [ARGUMENTS]',
      ...(links.length ? { links_for_owner: links,
        links_rule: 'The owner sees only your messages, never this result. The message they read last, at the end of this turn, must contain each of links_for_owner in full, on a line of its own. A link you wrote before running another command may never reach them: write it again. Never write "the link above".' } : {}),
      ...(outside ? { private_files: 'This project folder is on a disk that cannot keep files to the owner alone (exFAT or FAT on an external drive, a network drive). Laicut keeps its private files for this folder on this computer instead, in ' + outside +
        ' . Paths in results point there. The originals and the results stay where they are. On another computer this folder starts anew.' +
        (stateNote() === 'new' ? ' The small file ' + workspaceFile + ' in the project folder holds the id of that place; it is not a secret. With it the folder can be renamed and the drive can get another name or letter.'
          : stateNote() === 'unknown' ? ' WARNING: the file ' + workspaceFile + ' in this folder names a place that this computer does not have: the folder was used with Laicut on another computer, or the private files were deleted here. The earlier requests of this folder are not on this computer. Tell the owner before anything is sent again: an analysis that exists is found with projects and connect, and costs nothing.'
            : stateNote() === 'by_path' ? ' This disk cannot be written to, so the place is tied to the path of the folder: under another name or drive letter it starts anew.' : '') } : {}),
    };
    console.log(portableJson(JSON.stringify(guidance ? { ...result, guidance: { ...extra, ...guidance } } : outside ? { ...result, guidance: extra } : result, null, 2)));
  }
}

try {
  await main(process.argv.slice(2));
  await keepStateOutOfGit();
} catch (error) {
  await keepStateOutOfGit();
  // Avoid emitting arbitrary terminal control characters in filenames or tool errors.
  const ioErrors = {
    ENOENT: 'A selected file or saved project record is missing. Check the workspace, selection and chosen paths.',
    ENOTDIR: 'Choose an existing directory and check the selected path.',
    EACCES: 'The local command could not access a selected file or directory.',
    EPERM: 'The local command lacks permission to access the selected file or directory.',
    ELOOP: 'Choose a regular local file in the private workspace.',
  };
  const message = String(ioErrors[error.code] ?? error.message ?? 'Command failed.').replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ');
  console.error(`Laicut: ${message.slice(0, 600)}`);
  const argv = process.argv.slice(2);
  const next = guideError(argv[0], error, argv);
  if (next) console.error('Next: ' + next);
  process.exitCode = 1;
}
