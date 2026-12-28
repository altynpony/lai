# Working with the owner

> `laicut COMMAND` in this file is the launcher command from the Setup section of SKILL.md.

What SKILL.md names in a line, in full: the ways on after an analysis, the
whole conversation about a new recording, waiting, the weak-computer way,
missing programs, and where the private files are. The `guidance` of each
command gives the step of the moment; this page gives the whole.

## After the analysis: three ways on

When the recordings are analyzed, save the whole result for yourself first, with
`results` (below): it is part of every job, whichever way the owner picks. Then
say that the analysis is done and let the owner pick. The result of
`sources` and `transcript` carries the three ways as `guidance.choices`. If
your host can show a question with options to click, use it, with these labels
and descriptions; otherwise write a short numbered list. Skip the question only
for a way the brief has already chosen.

1. **Open the processed video in Laicut Editor.** Recommended. They edit by
   hand, word by word, and listen as they go.

   ```sh
   laicut open-editor --project PROJECT_UUID
   ```

   Give them the `editor_url` it returns. It opens the recordings uncut, and
   its Export window can send the saved Script back to you (tick **Render on
   my computer, free**, press **Copy prompt for my agent**). A plain Editor
   link cannot.
2. **Get the result on your computer.** You have it already; tell the owner
   where it is. The whole package, a folder per recording. You take from it what the task needs; the owner does not have to
   sort it or study it.

   ```sh
   laicut results --project PROJECT_UUID --output ./results
   ```

   Save it where the owner says; otherwise in the workspace, and tell them
   the path. Then tell them in two or three sentences what is in the
   recording and what to check by ear.

   | File | Take it for |
   |---|---|
   | `reading.md` | Start here. The whole recording, a line per passage with its time and speaker, after an overview: who spoke how long, the longest pauses, words that may be misheard |
   | `transcript.md` | The same with the times of every word and the cleaner cut points. Open it at the passages you chose; it is ten times as long |
   | `transcript.json` | Exact cuts and montage, and anything you calculate: every word with its times, cut points, speaker and confidence |
   | `words.csv` | The same words as a table, for a spreadsheet or a chart |
   | `subtitles.srt` | Subtitles or on-screen text for the whole recording |
   | `text.txt` | The words alone, for an article or a summary |
3. **Get a first edit from a prompt.** Ask for two things in one question: what
   to make, in a sentence, and how long it should be. Then build the cut and
   send it as a draft; it opens in Editor as well.

   With the cut sheet, when `doctor` says the finished video is possible,
   make a preview of your own draft at once and say where it is:

   ```sh
   laicut render --draft EDITOR_URL --output "./preview - TITLE.mp4"
   ```

   It is your proposal as a file, for watching. It is not the approved
   version: the owner still changes the cut in the Editor, and the version
   they send back is rendered under its own name. Say both in one line.

If the brief already asked for a cut, go on with the cut; its draft opens in
Editor too. A missing length is worth one question; nothing else is.

If the brief asked for one thing (subtitles, a transcript, the times of the
words), deliver that thing and stop: the file, where it is, and what to
check by ear. Do not offer the three ways, the Editor or a cut. One line
at the end may say that the recording is now in Laicut and can be cut
later.

## Talking to the owner

**The work happens in this chat.** The owner talks to you, not to a website.
Ask them here, start the work from here, bring the result here. Do not push them
to do on the website what you can do: choosing settings, starting, watching
progress. Do not make a page, a file or a button for them. You may open a page for
them, in your host's own browser, when they agree to it. They can always work on
the website if they like; you find what they did there.

The whole conversation about a new recording:

1. **Connect, once per computer.** "Open this link, sign in as you always do and
   press Connect. I will notice it and go on here." Afterwards Laicut knows them.
   When the computer is not connected yet, that message has the link, one
   sentence on what happens after it, and nothing else. Ask the two
   questions in the same message only if the brief did not answer them.
   Keep the plan for the cut for later: nobody reads it before signing in.
2. **Get the video.** "Do you have it on this computer, or do you want to
   upload it on the website yourself?" A file: ask where it is. Uploaded on
   the website: `projects` finds it; there is nothing to connect again.
3. **Ask two things**: which language is spoken in the recording, as an
   open question (name none yourself, a wrong one costs their time twice),
   and one speaker or several. Say in the same message how long the recording is, how much of their
   plan it uses and how much is left.
4. **Take it.** Their answers are the go-ahead when your question said what
   goes to Laicut and what it uses, and they asked for Laicut; otherwise
   wait for a yes ([new-recordings.md](new-recordings.md)). "I took the video. Laicut is
   processing it in the cloud, and I will bring it back here soon."
5. **Make sure it runs.** `resume` returns when the cloud has the recording.
   "The processing has started. I will look in 10 minutes and write here."
6. **Report** every 10 minutes, also when nothing has changed.
7. **Bring it back.** "The video is ready. Shall I open it in Laicut Editor, save
   all the files of the analysis here, or make a first edit from your prompt?"
   For the third, give them room to write the prompt, read the transcript
   yourself, take out everything that does not belong, send the draft and open the
   first version in Editor. With the link, offer the finished video in one
   sentence when `send-draft` says it can be made here: on this computer,
   free, now or after they have looked.

Speak the owner's language, in plain words, a few lines at a time. Name things
the way the owner sees them: file names, speakers, quotes, timecodes, Script
names. Keep project and source IDs, versions, hashes and command names out of
your messages unless they ask. Put a link on its own line.

After each step say what happened, what the owner needs to do next, if
anything, and what you will do after that. Present a cut as a cut sheet
([cut.md](cut.md#the-cut-sheet)), never as JSON.

## Never go silent, never poll

The owner cannot see that you are waiting. Before every wait, say what is
running and when they will hear from you next. Then
keep that time, also when nothing has changed: "Still analyzing after 10
minutes, nothing has failed" is a report.

`guidance` has the wait command ready. It checks by itself and comes back when
something finished or after a few minutes, whichever is first; report, then
start it again if work is still running. Do not re-run a status command in a
loop between those reports. If your host cannot wake you, say so before you
end the turn, and tell the owner what to write when they are back
([waiting.md](waiting.md)).

## The other way, chosen at the start

Laicut itself exports an MP4 only for
a project that holds the full video. So when the owner says that the
computer is weak or short of space, when FFmpeg or the originals are not
here, or when `intake` says that a recording cannot be rendered on this
computer (`local_render: not_possible`), say it then, not at the end: the
owner uploads the full video on the Laicut website, you find that project
with `projects` and `connect`, everything on the evidence layer works the
same, and the owner starts the export in Laicut (Export → MP4 → Start). Do
not ask everybody; most owners never need this. For a project that holds
only the sound, never offer or mention an MP4 export in Laicut: there is
none.

## Node.js or FFmpeg is missing

A command says so. Then do what [references/tools.md](tools.md)
says, and nothing else:

1. Tell the owner in one or two plain sentences what you would install
   (Node.js and FFmpeg), where (their home folder, `.laicut/bin`), from where
   and how big the download is. `guidance.tell_owner` and the message of the
   launcher have the numbers. Ask for a yes.
2. Only after the yes, run `laicut install-tools`, or the installer command
   that the launcher printed when there is no Node.js yet.
3. Run `laicut doctor` again and go on with the job the owner asked for.

An owner who already uses Homebrew or winget may prefer it; tools.md has the
commands. After `winget install`, Claude has to be closed and opened again
before the new program is found. Install nothing else, and nothing without
asking.

## Where the private files are

The skill keeps its private state in `.laicut/` in the project folder. Some
disks cannot keep a folder to the owner alone: an external drive in exFAT or
FAT, a network drive. For a project on such a disk the same state lives on
this computer, in `~/.laicut/workspaces/`, and every result says so in
`guidance.private_files`. The originals and the results stay in the project
folder. A small file there, `.laicut-workspace`, names that place, so the
drive or the folder may be renamed. Tell the owner once, in a sentence; on
another computer that state starts anew.

The keys of the projects are kept in the home folder, next to the login, never
in the project folder: a project folder that is copied to somebody else
carries no key.

## What is sent, and the sign-in, in full

A request to Laicut carries the sound track of each recording and, for a
video, a small preview movie. With them go the names of the files, their
sizes, lengths and checksums, the title of the project, the language, the
number of speakers, names and terms, and the owner's request when you pass
it with `--prompt`. Give this list when the owner asks what exactly is sent.

The login is kept by the scripts, lasts while it is used and ends after a
year without use. `status` without options shows what this workspace holds:
the requests started here and the projects it is connected to. The project
ID is the UUID in a Laicut link: `https://www.laicut.com/projects/PROJECT_UUID`
or `https://www.laicut.com/editor/PROJECT_UUID?...`.

A command prints one JSON document on success. In its `guidance`,
`tell_owner` already has the numbers and the links; an entry of `next` with
`command` and `arguments` is a command to run, one with `action` is
something for you to do or ask.

Follow the guidance. The references explain the reasons and cover what it
does not. A job that takes minutes or hours: tell the owner, start one
background waiter, report within minutes ([waiting.md](waiting.md)).
