// Guidance printed with every command result: what to tell the owner and what
// to do next. Pure functions over the result; no file or network access.

import { preparedAudioStem } from './prepared-audio.mjs';
import { ownerLine, speakCode } from './owner-lines.mjs';
import { missingToolAsk, missingToolNext, toolsInstaller } from './media-tools.mjs';

// Where the finished video is made: one sentence for the owner, and only the
// true one. `video` is the fact of scripts/finished-video.mjs.
const websiteWay = ' If you will want an MP4, upload the full video on the Laicut website instead and I work with that project; if the words, the cut and the subtitles are enough, I go on as planned.';
function videoLine(recordings, video) {
  const withVideo = recordings.filter(item => item.has_video);
  if (!withVideo.length) return { said: '', decide: false };
  if (!video.possible) return { said: ' I cannot make the finished video here: ' + video.why + '.' + websiteWay, decide: true };
  const unfit = withVideo.filter(item => item.local_render === 'not_possible'), fit = withVideo.filter(item => item.local_render !== 'not_possible');
  // A quick look that could not tell: go on, and say where the strict check is made.
  // A recording that the render first has to copy whole: the reason, and the room, before anything starts.
  const room = bytes => bytes >= 1e9 ? (bytes / 1e9).toFixed(1) + ' GB' : Math.max(1, Math.round(bytes / 1e6)) + ' MB';
  const copies = fit.filter(item => item.working_copy?.length).map(item => ' For the finished video the render first makes a private copy of ' + item.name + ' in H.264 (' + item.working_copy.join('; ') + ')' +
    (item.working_copy_bytes ? ': that takes time and about ' + room(item.working_copy_bytes) + ' of free room in the temporary folder, and is removed afterwards.' : ': that takes time and room, and is removed afterwards.')).join('');
  if (!unfit.length) return { said: ' I make the finished video from it on this computer.' + copies +
    (fit.some(item => item.local_render_checked === 'at_render') ? ' A quick look at the file could not tell whether it can be rendered; the strict check is made when the video is rendered.' : ''), decide: false };
  return { said: unfit.map(item => ' The finished video of ' + item.name + ' cannot be made on this computer, because ' + item.local_render_why.join(' and ') + '.').join('') +
    (fit.length ? ' The finished video of ' + fit.map(item => item.name).join(', ') + ' I make on this computer.' + copies : '') + websiteWay, decide: true };
}

const step = (command, args, why, extra = {}) => ({ command, arguments: args, why, ...extra });
const note = (action, why) => (why ? { action, why } : { action });
const background = { background: true };

const clock2 = seconds => String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
// What check-plan found, as the line for the cut sheet.
function planCheckNote(check) {
  const flagged = check.clips.filter(clip => clip.listen.length);
  return 'plan_check has the evidence for the cut sheet, from the saved result: for each clip the first and last words, both edges, the unsure words and the lengths. ' +
    'Total ' + check.total + ' before joining' + (check.target_s !== undefined ? ', ' + (check.against_target_s === 0 ? 'exactly the target' : Math.abs(check.against_target_s) + ' s ' + (check.against_target_s > 0 ? 'over' : 'under') + ' the target') : '') +
    '; the finished video is a little longer (total_note): say the length to the owner as "about", and take the exact one from the render. ' +
    'Of ' + check.edges.all + ' edges, ' + check.edges.measured_cut_point + ' are measured cut points, ' + check.edges.pause + ' fall in pauses, ' + check.edges.start_or_end_of_recording + ' are the start or the end of a recording, ' +
    check.edges.to_listen + ' are joints to listen to' + (check.edges.not_checked ? ' and ' + check.edges.not_checked + ' could not be checked because the clip has no words there (listen to them too)' : '') + '. ' +
    (flagged.length ? 'Put each clip\'s `listen` into the Listen column as it is: ' + flagged.map(clip => 'clip ' + clip.clip + ': ' + clip.listen.join('; ')).join(' | ') + '.' : 'Nothing is flagged: the Listen column is a dash in every row.') +
    (check.results_are_older ? ' The plan names a newer transcript version than the results folder holds for ' + check.results_are_older.join(', ') + ': run results again before you trust this.' : '') +
    ' Do not look these facts up with a script of your own.';
}
function clock(seconds) {
  if (seconds <= 0) return 'no time';
  if (seconds < 90) return Math.round(seconds) + ' s';
  const minutes = Math.round(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return hours ? hours + ' h ' + (minutes % 60) + ' min' : minutes + ' min';
}

const total = recordings => recordings.reduce((sum, item) => sum + item.duration_s, 0);
const listed = recordings => recordings.length === 1 ? recordings[0].name + ', ' + clock(recordings[0].duration_s)
  : recordings.length + ' recordings, ' + clock(total(recordings)) + ' in total';

const editor = project => 'https://www.laicut.com/editor/' + project;

// Waiting for Laicut's work always comes back to the owner within minutes.
const waitForWork = (project, why, minutes = 10) =>
  step('events', ['--project', project, '--wait', '--report-after', String(minutes)], why, background);

// The three ways on after the analysis, worded for the owner.
const choices = [
  { label: 'Open the processed video in Laicut Editor', description: 'Recommended. Edit by hand, word by word, and listen as you go.' },
  { label: 'Get the result on your computer', description: 'All the files of the analysis: a transcript to read, exact data for every word, subtitles and a table. Your agent takes what your task needs.' },
  { label: 'Get a first edit from a prompt', description: 'Write what to make and how long it should be. I read the transcript, take out everything else and open the first version in the editor.' },
];
const askChoice = note('Ask the owner to pick one of guidance.choices. Use your host\'s clickable question if it has one; otherwise a numbered list.',
  'Skip the question only for a way the brief has already chosen. For a first edit, give them room to write the prompt, ask for the length in the same message, then read the transcript, cut and send-draft.');
const openEditor = project => step('open-editor', ['--project', project],
  'For the first choice. It returns the link to give them; a plain Editor link cannot send their edit back to you.');

// What Laicut has to know before it starts. The owner answers in the chat.
const questions = [
  { question: 'What language is spoken in this recording?', options: [], answer: '--language ru | ru,be | auto',
    note: 'Ask it as an open question and name no language yourself: not from the title, the file name or the language of this chat. Only what the owner has said counts; if they have said it, do not ask. ' +
      'Laicut transcribes in the language it is given, so a wrong one gives a poor transcript, and a second analysis takes the time from their plan again. If they do not know: auto. ' +
      'Two languages take about four times longer, at the same price. It is for truly bilingual recordings, and a rescue for consecutive interpretation, where a speaker and an interpreter take turns. For a few words in another language, choose one language.' },
  { question: 'One speaker or several?', options: ['One', 'Several'], answer: '--speakers one | several' },
  { question: 'Any names or terms I should get right? (optional)', options: [], answer: '--names "…"', note: 'Not a question to wait for: start when the first two are answered.' },
];

// After a render: what was done to an original before it could be cut, in the driver's words, for the owner.
const copyNote = result => result.working_copies?.length ? [note('Tell the owner in one sentence what was done to the picture before the cut: ' +
  result.working_copies.map(item => item.file + ': ' + item.reasons.join('; ')).join('. ') + '. Their original file is unchanged.',
  'An HDR recording comes out as ordinary video with the bright parts compressed, so its look differs from the original on an HDR screen: say that, do not call it a fault.')] : [];
const askToConnect = (result, again) => ({
  tell_owner: 'Connect me to Laicut once on this computer. Open this link, sign in as you always do and press Connect:\n' + result.login_url + '\nI will notice it and go on here.',
  next: [note('The owner cannot see this result. Your message that ends this turn must contain the link ' + result.login_url + ' itself, on a line of its own, whatever you run in between.',
      'Text written before a command may never be shown. Never write "the link above".'),
    step('wait-login', [], 'Start it in the background, then write the message with the link. It waits until they have pressed Connect.', background), again,
    note('If they ask you to open it, and your host has a browser of its own, open the link there and let them sign in themselves.', 'Google may refuse to sign in inside such a browser. Then they open the link in their usual one.')],
});

// What the owner hears about a request that was started: what goes to Laicut, that the original stays, the
// minutes, how to stop; after the upload, its past form. The sentences are in owner-lines.mjs. In Claude Code the
// plugin itself shows it right after the start; status and resume carry it as the fact what_went.
function sayFirst(result) {
  const charge = result.charge ?? {};
  // sent: the upload is over; nothing can be stopped any more, and the time is taken.
  return ownerLine({ recordings: charge.recordings ?? result.recordings, picture: charge.picture ?? result.picture, new_seconds: charge.new_seconds ?? result.new_seconds,
    plan_seconds_before: charge.plan_seconds_before ?? result.plan_seconds_before, sent: !!result.transfers_confirmed }, charge.speak);
}
const sayRule = result => 'say_first is the line for the owner: what went to Laicut, that the original stays, the time it takes, how to stop. In Claude Code the plugin shows it to them by itself, right after this command; ' +
  'you cannot see that, and in other apps it may not be shown. So your next message begins with it, before any other command.' +
  (speakCode(result.charge?.speak) ? '' : ' It is in English because the start had no --speak with a language that has finished sentences (en, ru, be, uk, pl, de, fr, es): say it in the owner\'s language yourself.');
const usedLine = result => { const charge = result.charge; if (!charge?.new_seconds) return '';
  return ' This took ' + clock(charge.new_seconds) + ' of your plan' + (Number.isFinite(charge.plan_seconds_before) ? '; ' + clock(Math.max(0, charge.plan_seconds_before - charge.new_seconds)) + ' is left' : '') + '.'; };
function request(result, video = { possible: true }) {
  const plain = requestSteps(result, video);
  if (!plain || ['started', 'project_removed', 'given_up'].includes(result.status) || !result.charge) return plain;
  // A fact, for when the owner asks what went and what it took; not a line to repeat with every answer.
  return { ...plain, what_went: sayFirst(result) };
}
function requestSteps(result, video) {
  const id = result.intake_id;
  switch (result.status) {
    case 'needs_login':
      return askToConnect(result, note('After it, run the same command again.'));
    case 'needs_answers':
      if (result.plan_seconds_left !== undefined && result.plan_seconds_left < total(result.recordings)) {
        return { tell_owner: 'I have ' + listed(result.recordings) + '. Your plan has ' + clock(result.plan_seconds_left) + ' left, so this does not fit. Nothing was sent. You can add time here: https://www.laicut.com/account . Or tell me which recordings to take now.',
          next: [note('Do not ask the two questions yet. When they have added time, or named fewer recordings, run intake again.')] };
      }
      return {
        tell_owner: 'I have ' + listed(result.recordings) + '. Laicut will use that much of your plan' +
          (result.plan_seconds_left === undefined ? '' : result.plan_seconds_left < total(result.recordings) ? ', and only ' + clock(result.plan_seconds_left) + ' is left'
            : '; you have ' + clock(result.plan_seconds_left) + ' left') +
          '. Laicut gets the sound' + (result.recordings.some(item => item.has_video) ? ' and a small copy of the picture' : '') +
          ', the names of the files, and what you tell me for this job: the language, the speakers, names and terms, and your request if I pass it on. The original stays here.' +
          videoLine(result.recordings, video).said + ' Two questions, and I start.' +
          (result.analysed_before?.length ? ' One thing first: ' + result.analysed_before.map(item => item.name + ' was already analysed from this computer on ' + item.at + ', in the project "' + item.project_name + '"').join('; ') +
            '. Sending it again uses your plan a second time; I can work with the analysis that exists instead.' : ''),
        questions,
        next: [
          ...(result.analysed_before?.length ? [note('Ask which they want before the two questions. The analysis that exists: connect --project ' + result.analysed_before[0].project_id + ' , then sources; it costs nothing. A new analysis: the intake with their answers and --again.')] : []),
          ...(videoLine(result.recordings, video).decide ? [note('Wait for the owner\'s choice about the finished video before you start.',
            'Laicut exports an MP4 only from a project that holds the full video, which the owner uploads on the website. A large file needs time and enough storage on their plan. See references/deliver.md.')] : []),
          note('Ask guidance.questions in the chat, all together, in the owner\'s language. Use your host\'s clickable question if it has one.',
            'Skip a question the owner has already answered. Say the note about two languages when they consider it. Never send them to a page for this.'),
          note('Then run the same intake with their answers as options and --start. It starts the processing.', 'You said above what goes to Laicut and what it uses, so their answer is the go-ahead. Do not ask for a second one. Without --start the command only looks again.'),
          ...(result.recordings.some(item => item.has_video) && !videoLine(result.recordings, video).decide ? [note('Do not ask where the finished video is made: it is made on this computer. Bring up the other way (the owner uploads the full video on the Laicut website, you find it with projects, Laicut exports the MP4) only when they say the computer is weak or short of space, or when an original will not be here later.')] : []),
        ],
      };
    case 'analysed_before': {
      const one = result.analysed_before.length === 1;
      return { tell_owner: result.analysed_before.map(item => item.name + ' was already analysed from this computer on ' + item.at + ', in the Laicut project "' + item.project_name + '".').join(' ') +
          ' Sending ' + (one ? 'it' : 'them') + ' again uses your plan a second time. Shall I work with the analysis that exists, or send ' + (one ? 'it' : 'them') + ' again?',
        next: [note('Nothing was sent. Wait for the owner\'s answer.'),
          ...[...new Set(result.analysed_before.map(item => item.project_id))].map(id => step('connect', ['--project', id], 'The existing analysis: this gives this folder access to that project, at no cost. Then sources.')),
          note('Only if the owner wants a new analysis: run the same intake with --again and --start added. It is charged again.',
            'It was sent from the folder ' + result.analysed_before[0].project_folder + ' .')] };
    }
    case 'ready_to_start': {
      const fits = result.plan_seconds_left === undefined || result.plan_seconds_left >= result.recording_seconds;
      if (!fits) return { tell_owner: 'I have ' + listed(result.recordings) + '. Your plan has ' + clock(result.plan_seconds_left) + ' left, so this does not fit. Nothing was sent. You can add time here: https://www.laicut.com/account . Or tell me which recordings to take now.',
        next: [note('Nothing was sent. When they have added time, or named fewer recordings, run intake again.')] };
      return {
        tell_owner: 'I am about to send ' + listed(result.recordings) + ' to Laicut: ' + (result.recordings.some(item => item.has_video) ? 'the sound and a small copy of the picture go' : 'the sound goes') +
          ' there, the original stays here. It uses ' + clock(result.recording_seconds) + ' of your plan' + (result.plan_seconds_left === undefined ? '' : '; you have ' + clock(result.plan_seconds_left) + ' left') + '.' +
          videoLine(result.recordings, video).said,
        next: [
          note('Nothing has been sent yet.' + (result.looked_first ? ' A start needs a look first, made in the last hour for exactly these recordings, names and answers; that is why nothing started. This call with --start was not a look: run it without --start.' : '') +
              (result.yes_missing ? ' The start was refused: it needs the owner\'s yes (--yes).' : ''),
            result.needs_yes ? 'This recording ' + (result.needs_yes === 'longer_than_an_hour' ? 'is longer than an hour' : 'takes more than a quarter of what is left of the owner\'s plan') +
                ': say the line above and wait for their yes, whoever asked for Laicut. Only after the yes run the start below; --yes says that they agreed.' :
              'Did the owner name Laicut for this recording, or does their own skill or brief send it there? That is their order: run the start below at once; its answer has the sentence they must hear first. ' +
              'Did they not, for example they only asked for subtitles or a cut? Then say the line above and wait for their yes; start only after it.'),
          ...(videoLine(result.recordings, video).decide ? [note('Wait for the owner\'s choice about the finished video before you start.')] : []),
          step('intake', result.start_arguments ?? [], (result.needs_yes ? 'The start, only after the owner\'s yes.' : 'The start.') +
            (result.speak_given ? '' : ' Add --speak and the language you talk with the owner in, for example --speak ru: the line they are shown is then in their language.') +
            ' Its answer has say_first: the line for the owner, with the time it takes.'),
        ],
      };
    }
    case 'project_gone':
      return { tell_owner: 'The Laicut project of ' + listed(result.recordings) + ' is not in the account this computer is signed in to (' + result.owner_label + '): ' +
          (result.other_account ? 'it was sent from another account.' : 'it was deleted there, or it belongs to another account.') +
          ' Its transcript is still in this folder if I saved it. To work with it in Laicut again I would send the recording anew: that uses ' + clock(result.recording_seconds) + ' of your plan' +
          (result.plan_seconds_left === undefined ? '' : ' (you have ' + clock(result.plan_seconds_left) + ' left)') + '. Shall I?',
        next: [note('Nothing was sent. Wait for the owner\'s answer.', 'Other ways out: they sign in with the account that has the project (logout, then login); or you go on from the files in the results folder, which need no Laicut: subtitles, check-plan, media.'),
          step('intake', result.start_arguments ?? [], 'Only after the owner said yes to a new analysis. It makes a new project and is charged.')] };
    case 'not_enough_time':
      return { tell_owner: 'Your plan has ' + clock(result.plan_seconds_left) + ' left, and this needs ' + clock(result.recording_seconds) +
        '. Nothing has started. You can add time in your Laicut account: https://www.laicut.com/account',
        next: [note('When they have added time, run the same command again.')] };
    case 'started':
      return {
        say_first: sayFirst(result),
        next: [note(sayRule(result)),
          step('resume', ['--intake', id], 'This sends the sound and the previews.'),
          note('If the owner says stop: do not run resume, or stop it; then resume --intake ' + id + ' --give-up puts the request aside. Nothing is taken from their plan for a recording whose upload did not finish.')],
      };
    case 'given_up':
      return { tell_owner: 'I stopped the request for ' + (result.recordings?.length ? result.recordings.join(', ') : 'that recording') + '. Nothing more of it is sent, and no time is taken for a recording whose upload had not finished.',
        next: [...(result.project_id && result.whole_project !== true ? [step('connect', ['--project', result.project_id], 'Only if the project holds other recordings that this folder works with: Laicut keeps one connection per project, and the request held it.')] : []),
          note('To analyze the recording after all, run intake for it again: a look first, then the start.')] };
    case 'not_started':
      return { next: [note('This request has not started. Run the same intake with the owner\'s answers again.')] };
    case 'existing_intake':
      if (result.arrived) return { next: [step('sources', ['--project', result.project_id], 'These recordings are in Laicut already, sent from this folder. Nothing was sent or charged now. See what the project holds, then results.')] };
      return { next: [step('resume', ['--intake', id], 'The same request already exists here. Continue it instead of starting another.')] };
    case 'project_removed':
      return { tell_owner: 'Laicut no longer holds the project of ' + (result.recordings?.length ? result.recordings.join(', ') : 'this recording') + '. Laicut removes a recording that it could not analyze three days after the failure, unless an active Creator, Pro or Studio plan keeps it, and a project in which nothing became ready goes with it; or the project was deleted on the website. Your original file is untouched on this computer. Shall I send it again?',
        next: [note('Ask once and wait. Do not run reauthorize: there is nothing to restore.', 'The project is not in the account this computer is signed in to.'),
          note('After a yes: run intake with the same recordings and answers, as for a new recording: the look, then its start. Nothing else is needed first: intake puts this request aside by itself, and nothing more of it is sent.')] };
    case 'needs_reauthorization':
      if (result.refused_early) return { tell_owner: 'Laicut no longer accepts the access this computer had for these recordings, though it had not run out. Either it was withdrawn on the Laicut website, or another computer connected to the project and took it over. Shall I connect this computer again?',
        next: [note('Ask once and wait. Do not restore the access by yourself.'),
          step('reauthorize', ['--intake', id, '--replace'], 'Only after the owner\'s yes; --replace says that they want this computer to have the access again. What Laicut already has is not analyzed or charged again.')] };
      return { next: [step('reauthorize', ['--intake', id], 'The key of this request ran out (it lasts 25 minutes). This restores it. What Laicut already has is not analyzed or charged again.')] };
    case 'connected':
      return { next: [step('sources', ['--project', result.project_id], 'Access is restored. See what the project holds.')] };
    case 'needs_resume':
      return { next: [note('Read issue on each source: a transfer was interrupted.'),
        step('resume', ['--intake', id], 'Run it once more. If the same issue comes back, tell the owner and stop; do not repeat it.')] };
    case 'needs_owner_attention':
      return { next: [note('Read issue and action on each source and tell the owner which recording needs what.')] };
    case 'needs_scene_descriptions':
    case 'transfers_confirmed':
    case 'storyboards_confirmed':
      if (result.processing === 'ready') return { ...(usedLine(result) ? { tell_owner: 'Laicut has analyzed it.' + usedLine(result) } : {}),
        next: [step('sources', ['--project', result.project_id], 'Laicut has analyzed these recordings. See the result.')] };
      if (result.processing === 'needs_attention') return { next: [step('status', ['--intake', id], 'Laicut could not start on a recording. See which one, and tell the owner.')] };
      return {
        tell_owner: (result.processing === 'started' ? 'Your video is in Laicut, and the cloud processing has started.' : 'Your video is in Laicut and waits for its turn in the cloud.') + usedLine(result) +
          ' I will look in 10 minutes and write here.' +
          (result.access_stays_limited ? ' The access you gave this computer on the Laicut website was limited, so here I see the new recording only, not the rest of the project.' : ''),
        next: [waitForWork(result.project_id, 'Say the line above first. Then wait in the background and report when it returns.'),
          step('sources', ['--project', result.project_id], 'Then see which transcripts are ready.'),
          ...(result.status === 'needs_scene_descriptions' ? [note('Send scene pictures only if the owner asked for picture work; then see references/scenes.md.',
            'Being allowed is not being asked.')] : [])],
      };
    default:
      return null;
  }
}

function sources(result, project) {
  const list = Array.isArray(result.sources) ? result.sources : [];
  if (!project || !list.length) return null;
  const ready = list.filter(s => s.status === 'ready' && s.can_read_transcript === true);
  const locked = list.filter(s => s.status === 'ready' && s.can_read_transcript !== true);
  const waiting = list.filter(s => s.status !== 'ready');
  const name = s => preparedAudioStem(s.file_name) || s.file_name || s.source_id;
  // The agent always gets the whole result, whichever way the owner picks.
  const next = ready.length ? [step('results', ['--project', project, '--output', './results'],
    'Run it now, before you offer the choices: it saves the result of ' + ready.map(name).join(', ') + ' for you. Read each reading.md whole: it is the recording as text, a line per passage. Open transcript.md or transcript.json only at the passages you chose, to get word times; never read those two whole for a recording longer than ten minutes.')] : [];
  if (waiting.length) next.push(waitForWork(project,
    waiting.length + ' not analyzed yet: ' + waiting.map(name).join(', ') + '. Tell the owner, then wait in the background. For a recording they uploaded on the website, run track --project ' + project + ' --source-id with its source_id first.'));
  if (locked.length) next.push(note('Ask the owner to reconnect with these ticked under "Transcripts to share with the agent": ' + locked.map(name).join(', ') + '.'));
  if (result.on_its_way) next.unshift(step('resume', ['--intake', result.on_its_way], 'A recording of this project is still on its way to Laicut. Until it has arrived, this list shows only the recordings of that request; the earlier ones are safe and come back with it. Run this first.'));
  const guidance = { next };
  if (ready.length && !waiting.length) {
    guidance.tell_owner = 'The recordings are analyzed. How do you want to go on?';
    guidance.choices = choices;
    next.push(askChoice, openEditor(project));
  }
  return guidance;
}

// Which originals are here, which are not, and where the owner can get them.
function originals(result) {
  const names = list => list.map(source => source.name).join(', ');
  const of = (...statuses) => result.sources.filter(source => statuses.includes(source.status));
  const missing = of('moved', 'not_found'), changed = of('changed'), unsure = of('ask_owner');
  const at = result.selection ? ['--selection', result.selection] : ['--project', result.project_id];
  if (result.all_ready) {
    const byName = result.sources.filter(source => source.matched_by === 'name_and_length');
    return { next: [
      ...(byName.length ? [note('Tell the owner which files you use for ' + names(byName) + '.', 'They match by name and length. From now on the exact file is checked.')] : []),
      ...(result.selection ? [note('Save it next to the original, named after the Script, unless the owner named a place. Say the path when you start; do not ask.'),
        step('render', ['--selection', result.selection, '--output', 'NEW.mp4'], 'Every original is here and is the right file.')]
        : [note('Every original is here and is the right file.')]),
    ] };
  }
  const said = [];
  if (missing.length) said.push('I cannot find the original of ' + names(missing) + ' on this computer.');
  if (changed.length) said.push('The file I have for ' + names(changed) + ' was changed since the analysis, so it is not the original any more.');
  if (unsure.length) said.push('I am not sure which file is the original of ' + names(unsure) + '.');
  const absent = [...missing, ...changed];
  const next = [];
  if (absent.length) {
    next.push(note('Ask the owner which folder it is in, and run originals again with that folder. Never use another file instead.'),
      step('originals', [...at, 'FOLDER'], 'It looks through the folder and keeps only the right file.'));
    const whole = absent.filter(source => source.laicut_has === 'original'), sound = absent.filter(source => source.laicut_has === 'sound_only');
    if (whole.length) next.push(note('Laicut has the whole file of ' + names(whole) + '. The owner can download it: Editor, Export, "Render on my computer", Download; or Project, Files, Original files. Then run originals with their Downloads folder.'));
    if (sound.length) next.push(note('Laicut has only the sound of ' + names(sound) + '. It cannot give the video back; the owner has to find it.'));
  }
  for (const source of unsure) next.push(note('Show the owner same_length for ' + source.name + ' and ask which one it is. Then run bind-source with ' + source.source_id + ' and that file.',
    'They are as long as the recording, but the name is different.'));
  return { tell_owner: said.join(' '), next };
}

function signedIn(result) {
  switch (result.status) {
    case 'logged_in':
      return { tell_owner: 'Laicut is connected: ' + result.owner_label + (result.plan_seconds_left === undefined ? '' : ', ' + clock(result.plan_seconds_left) + ' left on your plan') + '.',
        next: [note('Go on with what the owner asked for. If there is no video yet, ask: is it on this computer (which file), or is it already in Laicut, or do you want to upload it there yourself?',
          'The file goes to intake, and a recording in Laicut is found with projects.'),
        note('Name the account in passing and go on. The owner chose it a moment ago by pressing Connect; a Laicut e-mail that differs from their Claude e-mail is normal. Do not ask whether it is theirs.', 'Only if they say it is the wrong account: logout, then login.')] };
    case 'needs_login':
      return askToConnect(result, note('Then go on with what the owner asked for.'));
    case 'login_not_observed':
      return { tell_owner: 'Laicut is not connected yet. The link is still:\n' + result.login_url + '\nOpen it, sign in and press Connect. Do you need help with it?',
        next: [note('They have not pressed Connect yet. Write the line above, with the link itself on a line of its own. They may never have seen it.'),
          step('wait-login', [], 'Wait again, or end the turn and ask them to write to you when it is done.', background)] };
    default:
      return null;
  }
}

function events(result, project) {
  const next = [];
  for (const event of result.events ?? []) {
    const done = event.status === 'ready';
    if (event.kind === 'source_analysis') next.push(done ? step('sources', ['--project', project], event.source_id + ' is analyzed.')
      : note('Tell the owner that the analysis of ' + event.source_id + ' ended as ' + event.status + ', with owner_url.'));
    else if (event.kind === 'reprocess') next.push(done ? step('resume', ['--project', project, '--request', event.request_id], 'The transcript repair finished. Fetch the result.')
      : note('Tell the owner that the transcript repair ended as ' + event.status + ', with owner_url.'));
    else if (event.kind === 'draft_selection') next.push(done ? step('collect-script', ['--editor-url', editor(project) + '?draft=' + event.draft_id], 'The owner chose a Script for this draft.')
      : note('Tell the owner that the draft ended as ' + event.status + '.'));
    else next.push(note('Tell the owner that the export ended as ' + event.status + ', with owner_url.'));
    next.push(step('ack-event', ['--project', project, '--watch', event.watch_id, '--event', event.event?.event_id], 'After you have told the owner.'));
  }
  const attention = result.attention ?? [];
  if (attention.some(item => item.next === 'restore_project_access')) {
    next.push(note('This computer has no valid key for this project: it was signed out, or the access ended. Restore it, then read events again.'),
      step('connect', ['--project', project], 'It gives this folder its access back by the login, at no cost. If this computer is not signed in, run login first. See references/recover.md.'));
  }
  for (const item of attention.filter(item => item.next !== 'restore_project_access')) next.push(note('A job or its recording is gone or changed. Tell the owner, with owner_url.'));
  if ((result.pending ?? []).length) {
    // Only Laicut's own work is reported on the clock. An owner who is editing is not chased.
    const working = result.pending.some(item => item.kind !== 'draft_selection');
    const why = (next.length ? 'Other jobs are still running. After the steps above, wait for them' : 'Still running. Wait') + ' in the background; do not read again in a loop.';
    next.push(working ? waitForWork(project, why) : step('events', ['--project', project, '--wait'], why, background));
    if (result.still_running && working) {
      return { tell_owner: 'Laicut is still working after ' + result.waited_minutes + ' min; nothing has failed. I will look again in 10 minutes and write here.', next };
    }
  }
  return next.length ? { next } : null;
}

// Some hosts stop every command after a few minutes and keep nothing running
// between commands. There a wait is short, runs in front, and is repeated.
function shortened(guidance) {
  if (!guidance) return guidance;
  const next = guidance.next.map(entry => {
    if (!entry.background) return entry;
    const { background: _, arguments: args, ...rest } = entry;
    const at = args.indexOf('--report-after');
    return { ...rest, arguments: entry.command !== 'events' ? args : [...(at < 0 ? args : args.slice(0, at)), '--report-after', '2'],
      why: rest.why.replaceAll(' in the background', '') + ' This host ends a command after a few minutes: run it in front with a time limit of 3 minutes, and run it again while work is left. Write to the owner when you promised to, about every 10 minutes.' };
  });
  return { ...guidance, next };
}

export function guide(command, result, options = {}) {
  const guidance = guidanceFor(command, result, options);
  return options.shortCommands ? shortened(guidance) : guidance;
}

function guidanceFor(command, result, options) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return null;
  const project = result.project_id ?? options.project;
  // `video`: can the finished video be made here. `holds`: what Laicut has of this project.
  const video = options.video ?? { possible: true };
  const inLaicut = options.holds === 'full_video';
  const soundOnly = options.picture === false && !inLaicut;
  const wav = 'These recordings have no picture: do not offer or mention a video file, a preview MP4 or render. The finished product is a WAV: the owner saves the Script in the Editor and presses Export, Audio · WAV, Start; or you make it here with media assemble and an output that ends in .wav (references/media.md).';
  switch (command) {
    case 'login':
    case 'wait-login':
      return signedIn(result);
    case 'news': {
      const next = [], of = item => item.recordings.join(', ') || 'your recording';
      for (const item of result.projects) {
        for (const entry of events({ pending: [], events: item.finished, attention: item.attention }, item.project_id)?.next ?? []) next.push(entry);
        if (item.working.length) next.push(waitForWork(item.project_id, 'Laicut still works on ' + of(item) + '. Wait in the background.'));
      }
      const done = result.projects.filter(item => item.finished.length), working = result.projects.filter(item => item.working.length);
      const said = [...(done.length ? ['Laicut finished while you were away: ' + done.map(of).join('; ') + '.'] : []), ...(working.length ? ['Laicut is still working on: ' + working.map(of).join('; ') + '.'] : [])];
      return next.length ? { ...(said.length ? { tell_owner: said.join(' ') } : {}), next } : { next: [note('Nothing new from Laicut. Go on with what the owner asked for.')] };
    }
    case 'status':
      if (Array.isArray(result.requests) && !result.requests.length && result.project_id) {
        return { next: [note('No repair was requested for this project. Nothing is wrong: go on with what the owner asked for. sources --project ' + result.project_id + ' shows its recordings.')] };
      }
      if (result.status === 'signed_out') {
        return { next: [note('This computer is not signed in to Laicut, so this is only what the folder itself holds: the requests, the projects and the drafts sent from here. The results folder, subtitles, check-plan and media work without a sign-in.'),
          step('login', [], 'Only when the task needs Laicut again. Give the owner the link.')] };
      }
      if (result.status === 'no_requests' || result.status === 'several_requests') {
        const stored = (result.projects ?? []).filter(p => p.connection_stored);
        const next = stored.map(p => step('sources', ['--project', p.project_id], 'A connection to this project is stored here.'));
        if (result.status === 'several_requests') next.unshift(note('Several requests exist. Pass the one whose recordings match the task with --intake.'));
        if (!next.length) next.push(note('Nothing has been started here. For recordings on this device run intake. For a project already in Laicut ask the owner for its link and connect.'));
        return { next };
      }
      // fall through
    case 'intake':
    case 'resume':
    case 'reauthorize': {
      if (result.request_id) {
        if (result.approval_url) return { tell_owner: 'To correct the transcript, review and start this request: ' + result.approval_url,
          next: [waitForWork(project, 'Wait in the background for the repair.', 10)] };
        if (result.transcript?.status === 'saved') return { next: [note('Read transcript.file, rebuild the clips from that recording and send the draft with --after-reprocess ' + result.request_id + '.')] };
        return null;
      }
      const known = request(result, video);
      if (known) return known;
      if (Array.isArray(result.sources) && project) {
        // Started, but the sound or a preview has not reached Laicut yet.
        if (result.intake_id && result.sources.some(s => ['uploading', 'stored'].includes(s.status) || s.preview === 'pending')) {
          return { next: [step('resume', ['--intake', result.intake_id], 'Started. The sound or a preview has not reached Laicut yet: send it.')] };
        }
        return { next: [note('Report each recording\'s state to the owner in plain words.'),
          step('sources', ['--project', project], 'See which transcripts are ready.')] };
      }
      return null;
    }
    case 'reprocess':
      if (['authorization_required', 'access_denied'].includes(result.status)) {
        return { next: [note('Nothing was sent: this computer has no valid key for this project, or the key does not cover this recording.'),
          step('connect', ['--project', result.project_id ?? project], 'It gives this folder access by the login; the owner confirms it in Laicut, with this recording ticked. Then run the same reprocess again.'),
          note('If this computer is not signed in, run login first. See references/recover.md.')] };
      }
      return result.approval_url ? { tell_owner: 'To correct the transcript, review and start this request: ' + result.approval_url,
        next: [waitForWork(project, 'Wait in the background for the repair.', 10)] } : null;
    case 'doctor': {
      const tools = result.local_tools ?? {};
      const missing = ['ffmpeg', 'ffprobe'].filter(name => tools[name]?.ready !== true);
      const home = result.private_folder?.ready === false ? [note('Before a login: the folder ' + result.private_folder.folder + ' is not the owner\'s alone (' + result.private_folder.problem + '). Laicut keeps the sign-in there and will refuse to. ' +
        (result.private_folder.fix ? 'After a yes from the owner run: ' + result.private_folder.fix : 'Ask the owner to give it to their account alone, or to move it away.'))] : [];
      if (missing.length && options.shortCommands) {
        return { tell_owner: 'This Cowork machine has no FFmpeg, so I cannot prepare a recording from your computer here. I can do that in Claude Code, or you can upload the video on the Laicut website. A recording that is already in Laicut works here as it is.',
          next: [note('Install nothing on the owner\'s computer from here: this machine could not use it. See references/cowork.md.'),
            note('A recording that is already in Laicut needs none of this: find it with projects.')] };
      }
      if (missing.length && result.installed_but_not_used) {
        const aside = result.installed_but_not_used;
        return { tell_owner: aside.checked
            ? 'FFmpeg is installed in ' + aside.folder + ', but I do not use it from there: ' + aside.problem + '. Programs are run only from a folder that nobody but you can change.'
            : 'FFmpeg is installed in ' + aside.folder + ', but the access rules of that folder could not be checked (' + aside.problem.replace(/^the check could not be made \(?|\)$/g, '') + '), so I do not run programs from it yet.',
          next: [note(aside.checked
              ? 'Do not download it again: that would not help. Tell the owner the reason as it stands. The way out is theirs: give the folder to their account alone (' + (process.platform === 'win32' ? 'the folder, Properties, Security' : "chmod -R go-w '" + aside.folder + "'") + '), or install FFmpeg with their package manager (references/tools.md). Then run doctor.'
              : 'Do not download it again: FFmpeg is there. Run doctor once more; a check that failed once often passes. If it says the same, tell the owner the reason as it stands and ask them to look at the folder (the folder, Properties, Security: it must belong to their account), or to install FFmpeg with winget (references/tools.md). Then run doctor.',
            'installed, but not used'),
            note('A recording that is already in Laicut needs none of this: find it with projects.'), ...home] };
      }
      if (missing.length) {
        return { tell_owner: missingToolAsk(),
          next: [note(missingToolNext(), missing.join(' and ') + ' not found, in ~/.laicut/bin or in the system. See references/tools.md.'),
            ...(toolsInstaller() ? [step('install-tools', [], 'Only after the owner said yes. Give it the longest time limit your host allows (10 minutes), or run it in the background: the download takes minutes.')] : []),
            note('A recording that is already in Laicut needs none of this: find it with projects. A weak or full computer is another reason for that way: the owner uploads the full video on the Laicut website.'), ...home] };
      }
      return { next: [note(result.finished_video?.possible === false
          ? 'Preparing recordings is possible here. The finished video cannot be made here: ' + result.finished_video.why + '. Say so when the owner asks for a video file, not before. Agree on the recordings, then run intake.'
          : 'Preparing recordings and making the finished video are possible here. Agree on the recordings, then run intake.'),
        step('login', [], 'Check that this computer is signed in to Laicut. It is needed once.'), ...home] };
    }
    case 'install-tools':
      return result.status === 'installed'
        ? { tell_owner: 'Node.js and FFmpeg are installed in the folder .laicut in your home folder.', next: [step('doctor', [], 'Check them, then go on with the job the owner asked for. Do not stop here.')] }
        : { tell_owner: 'The installation did not finish. Nothing outside the folder .laicut in your home folder was changed.',
          next: [note(result.blocked_by_windows
            ? 'Windows refused to run the installer script, because the file carries the mark of a download from the internet and is not signed. Say exactly that to the owner. Do not remove the mark and do not change the execution policy; offer winget instead (references/tools.md).'
            : 'Read installer_said and tell the owner the reason in one sentence. Do not try other ways of installing without asking. See references/tools.md.')] };
    case 'logout':
      return { tell_owner: 'This computer is signed out of Laicut' + (result.keys_removed ? ', and the ' + (result.keys_removed === 1 ? 'project key' : result.keys_removed + ' project keys') + ' kept on it ' + (result.keys_removed === 1 ? 'is' : 'are') + ' deleted' : '') + '.',
        next: [note('The projects stay in Laicut, and nothing is lost. To go on from this computer: login; then resume or status in the folder of a recording gives that folder its access back, at no cost; for a project that came from the website, projects finds it and connect opens it.')] };
    case 'projects':
      if (result.login_url) return askToConnect(result, note('Then look again.'));
      return { next: result.projects.length ? [note('Find the project the owner means. If more than one fits, ask, with the names and dates.'),
        result.projects.length === 1 ? step('connect', ['--project', result.projects[0].project_id], 'Open it. Nothing for the owner to press.')
          : note('Then run connect --project with the project_id of that one, from the list above. Nothing for the owner to press.')]
        : [note('Nothing with this name. Ask the owner how the recording is called in Laicut, or run projects without --find.')] };
    case 'connect':
      if (result.login_url) return askToConnect(result, note('Then connect again.'));
      return { ...(result.requests_given_up?.length ? { tell_owner: 'This computer is connected to the project again. The recording that had not finished uploading (' +
          result.requests_given_up.flatMap(item => item.recordings).join(', ') + ') was put aside: Laicut keeps one connection per project. Nothing was taken from your plan for it.' } : {}),
        next: [step('sources', ['--project', project], 'The connection is stored. See what the project holds.'),
          ...(result.requests_given_up?.length ? [note('To analyze the recording that was put aside, run intake for it again with --project ' + project + ': a look first, then the start.')] : [])] };
    case 'sources':
      return sources(result, project);
    case 'transcript':
      return { choices, next: [
        note('If the owner has not picked a way on yet: ' + askChoice.action),
        openEditor(project),
        step('results', ['--project', project, '--output', './results'], 'If it is not saved yet: the same transcript as files for any task.'),
        note('For a cut, read references/cut.md before choosing clips and references/draft.md before send-draft.'),
      ] };
    case 'results':
      return { tell_owner: 'The result is on this computer: ' + result.recordings.map(item => item.folder).join(', ') + '. For each recording there is a transcript to read, exact data, a table of words, subtitles and plain text.',
        next: [note('Read reading.md first, whole. Take the word times of the passages you chose from transcript.json or words.csv (search by the passage number or the first words); subtitles.srt for subtitles or titles, text.txt for the words alone.'),
          note('Tell the owner in two or three sentences what is in the recording, who speaks and what to check by ear. Do not paste the files.'),
          note('Use these files for any later task; you do not need to fetch the transcript again.'),
          note('If the owner has not picked a way on yet: ' + askChoice.action), openEditor(project)], choices };
    case 'open-editor':
      return {
        tell_owner: 'Ready to edit: ' + result.editor_url + ' . Click words to cut them and press Save.' +
          (soundOnly ? ' For the finished sound press Export, Audio · WAV, Start.' : inLaicut ? ' For the video file: Export, MP4, Start. Laicut makes it on your plan.'
            : video.possible ? ' For the video file press Export, tick "Render on my computer, free" and press "Copy prompt for my agent". Paste it here, or just tell me it is sent: I make the file from your original, free.'
              : ''),
        next: [
          note('If you can open a browser on the owner\'s computer, open editor_url there.'),
          ...(soundOnly ? [note(wav)] : inLaicut ? [step('events', ['--project', project, '--wait'], 'Wait once, in the background, for the export they start in Laicut.', background)]
            : video.possible ? [step('events', ['--project', project, '--wait'], 'Wait once, in the background, until they send the Script to you from the Export window.', background),
              step('collect-script', ['--editor-url', result.editor_url], 'After they sent it, or when they paste a prompt that starts with "Render my Laicut Script".')]
              : [note('Do not promise a video file: the finished video cannot be made here (' + video.why + '). If the owner asks for one, say that in one sentence. This project holds only the sound, so Laicut cannot export an MP4 of it either; a WAV, the subtitles and the cut itself are available.')]),
        ],
      };
    case 'check-plan':
      return { next: [note(planCheckNote(result), 'Nothing was sent. Change the plan where an edge is not clean and a better place exists (try_s, cut_point_s), run check-plan again, then send-draft.')] };
    case 'send-draft':
      return {
        tell_owner: 'Your draft is in Laicut Editor: ' + result.editor_url +
          (soundOnly || inLaicut || !video.possible ? '' : ' . I can make the finished video of it on this computer, free: now, or after you have looked at the cut.'),
        next: [
          ...(result.plan_check?.clips ? [note(planCheckNote(result.plan_check))] : []),
          ...(soundOnly ? [note('Give the owner the cut sheet with this link.', wav)] : []),
          ...(soundOnly ? [] : [note('Give the owner the cut sheet with this link. Do not ask where the video will be made.', inLaicut
            ? 'This project holds the full video: when the cut is right, the owner presses Export, MP4, Start in the Editor, and Laicut makes the file on their plan.'
            : video.possible ? 'It is made on this computer from the original, free, after they choose a Script: in the Editor they press Export, tick "Render on my computer, free" and press "Copy prompt for my agent"; the button sends the Script, the tick alone does not. If they say now: render --draft ' + result.editor_url + ' --output "./preview - TITLE.mp4" makes the video of this draft as it is; name it a preview, not the approved version. Do not wait for them to find the Export window before you offer it.'
              : 'The finished video cannot be made here: ' + video.why + '. Say so only if they ask for a video file. This project holds only the sound, so Laicut cannot export an MP4 of it either.')]),
          step('events', ['--project', project, '--wait'], inLaicut ? 'Wait once, in the background, for the owner to choose a Script or to start the export in Laicut.' : 'Wait once, in the background, for the owner to choose a Script.', background),
          ...(inLaicut || !video.possible || soundOnly ? [] : [step('collect-script', ['--editor-url', result.editor_url], 'After the owner sent a saved Script from the Export window, or pasted a prompt that starts with "Render my Laicut Script".')]),
        ],
      };
    case 'collect-script':
    case 'select-script':
      if (!result.selection) return null;
      if (soundOnly) return { tell_owner: 'The Script you chose is saved. For the finished sound press Export, Audio · WAV, Start in the Editor.', next: [note(wav)] };
      if (inLaicut) {
        return { tell_owner: 'Laicut holds the full video of this project, so it makes the file: in the Editor press Export, choose MP4 and press Start.',
          next: [step('events', ['--project', project ?? result.selection.split('/')[0], '--wait'], 'Wait once, in the background, for the export in Laicut. Report it as done only when it is.', background),
            ...(video.possible ? [note('Only if the owner says the originals are on this computer and wants the file made here: originals --selection ' + result.selection + ' , then render.')] : [])] };
      }
      if (!video.possible) {
        return { tell_owner: 'The Script you chose is saved. I cannot make the video file here: ' + video.why + '.',
          next: [note('Do not suggest uploading the original: Laicut cannot join it to a project that holds only the sound. A WAV from the Export window, the subtitles and the cut itself are available.')] };
      }
      return { next: [
        step('originals', ['--selection', result.selection], 'Check that the original of every recording in this Script is here and is the right file. The render follows.'),
      ] };
    case 'originals':
      return originals(result);
    case 'subtitles':
      return { tell_owner: 'The subtitles are ready: ' + result.files.join(', ') + ' . ' + result.cues + ' captions' + (result.for === 'cut' ? ', with the times of the cut' : '') + '.' +
          (result.check_by_ear.length ? ' Check by ear: ' + result.check_by_ear.slice(0, 8).map(item => '"' + item.word + '" at ' + clock2(item.at_s)).join(', ') + '.' : ''),
        next: [note('Give the owner the path and the places to check by ear. Do not rewrite the file by hand or with a script of your own.',
          'When the owner corrects a word, put it into a small JSON file, [{"from": "as recognised", "to": "as it should be"}], and run subtitles again with --fixes. ' +
            (result.corrections_kept_in ? 'The corrections are kept in ' + result.corrections_kept_in + ' and used by every later subtitles run on this results folder, without --fixes.' : 'With --transcript the corrections are not kept: pass --fixes each time, or use --results.')),
          ...(result.times === 'before_joining' ? [note('These captions do NOT have the times of the finished video: ' + result.times_note, 'Do not give them to the owner as the subtitles of the video. Make them again with --video after the render, or with --draft or --selection.')] : []),
          ...(result.times === 'compiled_plan' ? [note('The times are those of the plan Laicut compiled for this cut: they fit the video that render makes from it. After the render, subtitles --video FILE gives the same from the map kept beside the file.')] : []),
          ...(result.talking_at_once ? [note(result.talking_at_once_note)] : []),
          ...(result.results_are_older?.length ? [note('The plan names a newer transcript version than the results folder holds for ' + result.results_are_older.join(', ') + ': run results again, then subtitles again.')] : [])] };
    case 'large-video':
      return { tell_owner: 'The video is ready: ' + result.file + ' , ' + result.result?.width + 'x' + result.result?.height + '. Laicut\'s own cut goes up to 1080p, so this one was put together on this computer by the plugin\'s media program, from the same ranges as the cut. ' +
          'Its sound joins are made by that program, not by Laicut: please listen to every join before you publish it.',
        next: [...(result.warnings?.length ? [note('Say these warnings of the media program to the owner as well: ' + result.warnings.map(item => typeof item === 'string' ? item : item?.message ?? JSON.stringify(item)).join(' | '), 'The file was made, and they must still hear this.')] : []),
          note('Say the line above; the sentence about the joins is not optional. If a join clicks or clips a word, the instruction is in ' + result.instruction + ' : move that piece\'s start or end by a frame and run media assemble on it (references/media.md).'),
          ...(result.cut_map ? [note('For subtitles of this file: subtitles --results FOLDER --video "' + result.file + '" .')] : [])] };
    case 'render':
      if (result.preview) {
        return { tell_owner: 'The draft is ready to watch: ' + result.file + ' . It is a preview of my proposal, not the approved version. To change it word by word, the Editor: ' + result.editor_url +
            (result.draft_sent_again ? ' . This link is new: Laicut gave this folder a new access to the project since the draft was sent, so I sent the plan of that draft again, exactly as it was sent then. Both links show the same cut, and a Script you choose on either one reaches me; the video on this computer is made from the new one.' : ''),
          next: [...copyNote(result), note('Say both in one line: where the preview file is, and the Editor link for changes. Its length and size are in file_facts, and checked says what was verified: do not run ffprobe or another program of your own on it. The version the owner sends back from the Editor is rendered under its own name.'), ...afterRender(result)] };
      }
      return { next: [...copyNote(result), note('Tell the owner where the file is and how long it is (file_facts). Ask them to listen at every change of source. Do not run ffprobe or another program of your own on it: checked says what was verified, and file_facts has the length, the size, the picture and the sound.'), ...afterRender(result)] };
    case 'events':
      return events(result, project);
    default:
      return null;
  }
}

// After a render: where the times of the finished file are, and the way to more than 1080p.
const afterRender = result => result.cut_map ? [note('Subtitles of this file: subtitles --results FOLDER --video "' + result.file + '" . The map kept beside the video (' + result.cut_map.split(/[\\/]/).pop() +
  ') says where each piece stands in it; times added up from the clip list would come early.',
  'Laicut\'s cuts go up to 1080p. Only if the owner asks for more (a 4K recording): large-video with the same --draft or --selection and --size, for example 3840x2160. Say then that its sound joins are made by the plugin\'s own program and must be listened to.')] : [];
// One line on the way forward after a failure, or '' when there is nothing sure to say.
export function guideError(command, error, args = []) {
  const message = String(error?.message ?? '');
  const at = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const project = at('--project') ?? 'with its id (projects lists them)';
  const usesConnection = ['sources', 'transcript', 'results', 'open-editor', 'send-draft', 'send-preview', 'send-storyboard', 'collect-script',
    'events', 'track', 'ack-event', 'reprocess', 'originals', 'selections', 'bind-source'].includes(command) || (['status', 'resume'].includes(command) && at('--project'));
  const noStoredConnection = usesConnection && error?.code === 'ENOENT' &&
    /[\\/]\.laicut(?:[\\/]workspaces[\\/][0-9a-f]{24})?(?:[\\/](?:projects|keys)(?:[\\/][0-9a-f-]{36}(?:[\\/]connection)?(?:[\\/]token)?)?)?$/i.test(String(error.path ?? ''));
  if (/was not found on this computer/.test(message) || /cannot be made here: (FFmpeg|Node)/.test(message)) return missingToolNext();
  if (error?.code === 'LAICUT_ACCESS_ENDED') return 'Stop here and ask the owner the question above once, in plain words. Do not run connect, reauthorize or login to get the access back by yourself, and do not repeat this command. What is saved in this folder (results, plans, subtitles) still works without Laicut.';
  if (command === 'connect' && (error?.status === 404 || error?.status === 403)) return 'This project is not in the account this computer is signed in to. Run projects to see the ones that are, and take the id from there; if the owner means a project of another account, they sign in with that one (logout, then login). A project that somebody shared with the owner cannot be opened from here: Laicut lets an agent into the owner\'s own projects only. Then its owner works on it from their own Claude, or the person asks that owner to send them a private copy in Laicut: the copy is a project of their own, and you open that.';
  if (/installs no programs on this system/.test(message)) return 'On Linux, Node.js and FFmpeg come from the system\'s own packages. Tell the owner the command for their system (for example: sudo apt install ffmpeg) and let them run it; then run doctor.';
  if (error?.code === 'LAICUT_SIGNED_OUT') return 'Run login and give the owner the link; after the sign-in run the same command again. Nothing is analyzed or charged for that. status, without options, lists what this folder holds meanwhile.';
  if (/plan has no time left to start it now/.test(message)) return 'Tell the owner: they can add time at https://www.laicut.com/account . Then run the same command again.';
  if (/Choose the exact Laicut Editor draft link/.test(message)) return 'The link is the editor_url that send-draft returned: https://www.laicut.com/editor/PROJECT?draft=DRAFT . status lists the drafts sent from this folder with their links.';
  if (error?.code === 'ENOENT' && ['send-draft', 'check-plan', 'send-preview', 'reading-view'].includes(command)) return 'The file named in the command is not there. List the folder and run the command again with the right path.';
  if (/^(Supply|Give) /.test(message)) return 'Run --help and use the command as listed there.';
  if (['prepare', 'intake'].includes(command) && /Could not read or prepare the local source/.test(message)) {
    return 'A file was not found or cannot be read. List the folder, check the exact name and spelling, and run the command again with that path. If the file is not there, ask the owner where it is.';
  }
  if (/ffprobe failed on the selected local media/.test(message)) {
    return 'FFmpeg cannot read this file as a recording: it is damaged, still being copied, or not a video or sound file. Tell the owner which file, and ask for another copy or the right file. Do not convert or repair it without asking.';
  }
  if (/Not private: /.test(message)) {
    return 'The folder named above can be opened by other accounts, so Laicut keeps nothing in it. Run doctor: it names the folder and the command that repairs it. Run that command only after a yes from the owner, then this command again.';
  }
  if (/have no picture, so there is no video to make/.test(message)) return 'Tell the owner that in one sentence and offer the WAV. Do not try another program for a video.';
  if (/finished video cannot be made here/.test(message)) return 'Tell the owner the reason above in one plain sentence. The chosen Script is safe in Laicut. Do not suggest uploading the original for this project: Laicut cannot join it to a project that holds only the sound.';
  if (/Unsupported local media extension/.test(message)) return 'Tell the owner which kinds of file Laicut takes (the line above lists them). Another kind has to be converted first; ask before you convert anything.';
  if (['resume', 'status', 'reauthorize'].includes(command) && at('--intake') && error?.code === 'ENOENT') {
    return 'This folder has no request with that id. Run status, without options, from the project folder where the recordings were sent: it lists the requests. A request made on another computer cannot be continued here; start it with intake.';
  }
  if (error?.code === 'LAICUT_PROJECT_GONE' || /is not in the Laicut account this computer is signed in to/.test(message)) {
    return 'Nothing was sent or charged. Tell the owner what the line above says, and the ways on: for a project that was shared with them, its owner works on it from their own Claude, or they ask its owner to send them a private copy in Laicut, which is then a project of their own; sign in with the account that has the project (logout, then login); or analyze the recording anew, which uses their plan again: run intake with the same recordings and answers, it says what that costs and waits for their yes; or go on from the results folder that is already here, which needs no Laicut (subtitles, check-plan, media).';
  }
  if (/still on its way to Laicut/.test(message)) return 'Run the resume command named above, then this command again. If resume says that the file of that recording is missing, tell the owner once and take the way out it names (--give-up); do not keep asking for the file.';
  if (/cannot be analyzed a second time into the same project/.test(message)) {
    return 'For another language or other settings there are two ways. A repair of the transcript in the same project: see references/transcript-repair.md (reprocess). Or a new project: the same intake without --project, with --again; the old project and its cuts stay as they are. Say which one you take and what it costs before you start.';
  }
  if (/never started and its key is not on this computer/.test(message)) return 'Run intake with the same recordings and answers: it starts the request anew. Nothing was charged for the old one.';
  if (/access to this request cannot be restored yet/.test(message)) return 'Run login, give the owner the link, and after the sign-in run the same command again: the access comes back and nothing is analyzed or charged again.';
  if (/did not give this folder its access back/.test(message)) return 'Tell the owner that Laicut refused to restore the access to this project from this computer, and ask whether the project still exists in their account (projects lists them). Do not send the recordings again without their yes.';
  if (error?.status === 401 || /Pair this workspace/.test(message) || noStoredConnection) {
    if (['login', 'wait-login', 'logout', 'intake', 'reauthorize'].includes(command)) return 'Run login: this computer is not signed in to Laicut.';
    if (noStoredConnection) {
      return 'This computer has no key for project ' + project + ', or there is no such project here. Run status, without options, to see the projects of this folder, and projects to see those of the account. Then connect --project with the id of the right one gives this folder access; the owner confirms it in Laicut.';
    }
    return 'This workspace has no valid connection to the project. If access came from an intake, run reauthorize --intake INTAKE_UUID. Otherwise run connect --project ' + project + '.';
  }
  if (['render', 'large-video', 'subtitles'].includes(command) && typeof error?.said === 'string') {
    const said = error.said;
    if (/not where it was/.test(said)) return 'Tell the owner that the original was moved, renamed or deleted, and ask where it is now. Then run originals with the same --selection (or --project for a draft) and --source-id src_N --original PATH, and render again.';
    if (/given as a link|given as a folder/.test(said)) return 'Run originals again with the path of the video file itself (--source-id src_N --original PATH): not a shortcut or link to it, and not its folder. Then render again.';
    if (/This file is incomplete|was cut off or not copied whole/.test(said)) return 'Tell the owner that this copy of the recording is not whole, and ask them to copy it again from the camera or the drive. Then run originals for it and render again. Laicut analyzed the sound of the whole recording, so nothing is sent again.';
    if (/cross-fade between recordings of different frame rates/.test(said)) return 'Nothing was rendered. Two ways out: fewer changes between recordings of different frame rates in the cut (move such a join, or put two pieces of the same recording together), then send-draft and render again; or make this cut with the media program, which joins without cross-fades: large-video with the same --draft or --selection (references/deliver.md), and say that its sound joins must be listened to.';
    if (/contains a line break/.test(said)) return 'Ask the owner to rename the file or folder (its name contains a line break), then run originals for it and render again.';
    if (/does not show or sound as the originals do/.test(said)) return 'Render once more. If it says the same again, tell the owner the sentence above as it stands and report it (https://github.com/altynpony/lai/issues); do not give them a file made another way without saying so.';
    if (/appeared while the video was being made/.test(said)) return 'Choose another --output name and render again. The file that appeared was not touched.';
    if (/HDR/.test(said)) return 'Tell the owner the sentence above. The way out is a newer FFmpeg (references/tools.md), or the full video uploaded on the Laicut website.';
    if (/only .+ GB are free/.test(said)) return 'Tell the owner how much room is needed and how much is free; after they made room, render again.';
  }
  if (command === 'render' && /original/.test(message)) return 'Run originals with the same --selection (for a draft: with --project and the project id of the link). It names the recording and looks for the file; if it does not find it, ask the owner where the file is now. Then render again.';
  if (command === 'render' && /did not complete/.test(message)) return 'The line above has the reason. If it is about an original, run originals with the same --selection; otherwise see references/deliver.md.';
  if (error?.code === 'LAICUT_TRANSCRIPT_SUPERSEDED') return 'Run sources, read the new transcript and rebuild the clips that use it.';
  if (error?.status === 403 && command === 'reauthorize') {
    return 'Laicut refused to give this access back: it was withdrawn or changed on the website, or another computer holds the project now; from here that cannot be told apart. Ask the owner. Only if they want this computer to have it again, run reauthorize with --replace.';
  }
  if (error?.status === 403 || error?.code === 'LAICUT_TRANSCRIPT_PERMISSION') {
    return 'Ask the owner to reconnect with this recording ticked under "Transcripts to share with the agent".';
  }
  if (error?.status === 409) {
    return {
      'send-draft': 'A recording changed since you read it. Run sources, read that transcript again and rebuild its clips.',
      'collect-script': 'The owner has not chosen a Script for this draft yet. Wait for them; do not collect again in a loop.',
      render: 'The saved Script changed after you collected it. Collect it again.',
    }[command] ?? 'Read the state with sources, status or events before trying again.';
  }
  if (error?.status === 429) return 'Stop sending and tell the owner.';
  if (error?.code === 'LAICUT_TRANSPORT') return 'The network failed, which says nothing about the job. Read the state once before telling the owner anything.';
  if (/Start an intake in this workspace/.test(message)) {
    return 'Nothing was started here. Run status for an overview, intake for recordings on this device, or projects for those in Laicut.';
  }
  if (/Choose a local intake with --intake/.test(message)) return 'Run status to see the requests, and pass the one whose recordings match the task.';
  if (/not ready yet/.test(message)) return 'Start events --project ' + project + ' --wait once, in the background.';
  if (/option|Unknown command|positional/.test(message)) return 'Run --help and use the command as listed there.';
  return '';
}
