# Working from a project that is already in Laicut

> `laicut COMMAND` in this file is the launcher command from the Setup section of SKILL.md.

The recordings are uploaded and transcribed. Nothing needs to be prepared or
transcribed again. FFmpeg is not needed for this route.

## 1. Check the connection

```sh
laicut sources --project PROJECT_UUID
```

If it prints the source list, go to step 3. If it fails with
`Pair this workspace with the project again.`, a missing-record message or
`HTTP 401`, the workspace has no valid connection to this project.

## 2. Connect

When this computer is signed in to Laicut (`login`), you open the owner's
projects yourself. No key, nothing to press:

```sh
laicut projects --find "part of the name"
laicut connect --project PROJECT_UUID
```

`projects` lists the projects this account owns. A project that somebody
shared with the owner is not in it and cannot be connected: Laicut lets an
agent into the owner's own projects only. The same holds for a draft link
and for sending a Script back: both work for the owner of the project, not
for a co-owner, and a Script file that a co-owner downloaded is refused
(`HTTP 403`). Say it plainly: "I can only open projects that are yours in
Laicut. This one was shared with you. Either its owner works on it from
their own Claude, or you ask them to send you a private copy in Laicut:
that copy is your own project, and I open it."

The project ID is also in any Laicut link they give you. A connection lasts 90
days and covers every recording of the project; `connect` again renews it. It
replaces the project's previous connection, also one made on another computer.

An owner who does not want to sign this computer in can give access to a single
project with a key: Project Files, **Connect editing skill**, tick the
recordings, **Create connection key**. Then they run
`connect --project PROJECT_UUID --key` in their own terminal, started with the
launcher as `--help` shows it, and paste the key at the hidden prompt. Never
ask for it in chat.

Then run `sources` again.

## 3. Read the source list

```json
{"project_id": "…", "allow_previews": false, "allow_storyboard": false, "expires_at": "…",
 "sources": [
   {"source_id": "src_1", "file_name": "Interview B.mp4", "duration_s": 2710.4,
    "version": "<64 hex characters>", "status": "ready", "can_read_transcript": true},
   {"source_id": "src_3", "file_name": "Interview A.mov", "duration_s": 1834.2,
    "version": "<64 hex characters>", "status": "ready", "can_read_transcript": true}
 ]}
```

- Source IDs are whatever the project assigned. They need not start at
  `src_0` or be consecutive, and their order is not the order of the brief.
  Two recordings can share a file name; tell them apart by ID and duration.
- `status` other than `ready`, or `version: null`: that recording has no
  finished transcript yet. Tell the owner which one and
  [wait](waiting.md) with `track --project PROJECT_UUID --source-id src_N`.
- `can_read_transcript: false`: ask the owner to reconnect with that
  recording ticked.
- Check the list against the brief before going on. If the brief names a
  recording that is not in the list, say so now.

## Read the transcripts

```sh
laicut transcript --project PROJECT_UUID --source-id src_1
laicut transcript --project PROJECT_UUID --source-id src_3
```

```json
{"project_id": "…", "source_id": "src_1", "version": "<64 hex characters>",
 "segment_count": 412, "file": ".laicut/projects/…/transcripts/src_1_<version>.json"}
```

`file` is the transcript, saved in the workspace. `version` is what the
draft must name for that source. Add `--version VERSION` to fail when the
transcript has changed since you last read it.

For the result as files that you and the owner can use:

```sh
laicut results --project PROJECT_UUID --output ./results
```

It writes a folder for every analyzed recording, or for one with
`--source-id src_1`. SKILL.md lists the files and what each is for.
`transcript.md` starts with an overview: length, speaking time per speaker, the
longest pauses, passages where two speakers meet, words without a usable length,
words that may be misheard. Then come the passages, with each word as
`start–end word`, cleaner cut points, pauses and changes of speaker marked, and
the `source_id` and version a draft needs.

- All times are on the original recording. `subtitles.srt` fits the whole
  recording, not a cut made from it. For a finished cut, build new subtitles
  from the words that stayed, in the order and at the times they have in the cut.
- Subtitles carry the words as recognized. Correct the words listed as possibly
  misheard before anyone publishes them.
- Running it again is safe: a folder with the same transcript is kept, and a
  folder with anything else is never overwritten. The files hold the
  owner's material: keep them on the device unless they say otherwise.

## 4. Offer the three ways on

Offer `guidance.choices`, clickable if your host can: open the processed video
in Laicut Editor (recommended, with `open-editor`), get the result on this computer, or get a
first edit from a prompt. Skip the question only for a way the brief has
already chosen. For a first edit, ask what to make and how long it should be.

For a cut: read [cut.md](cut.md), select, write the plan, read
[draft.md](draft.md), send it, and give the owner the cut sheet with the
draft's Editor link.

## 5. Export

Where the finished video is made follows from the project, and is not a
question for the owner. A project that the owner uploaded on the website
holds the full video: they press Export → MP4 → Start in the Editor, and
Laicut makes it on their plan. A project that came from a file on this
computer holds only the sound: the video is made here from the original,
free. See [deliver.md](deliver.md).

## When the owner comes back another day

Run `status`: it lists the requests started in this workspace and the
projects it has a stored connection to. If the project is not there, ask for
the project or Editor link. Then start at step 1. The connection lasts 90 days. Transcripts you already
saved stay readable in the workspace; run `sources` to see whether their
versions are still current before reusing them.
