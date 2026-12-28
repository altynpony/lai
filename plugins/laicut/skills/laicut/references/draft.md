# Sending a draft to Editor

> `laicut COMMAND` in this file is the launcher command from the Setup section of SKILL.md.

## The plan file

Write the plan as a JSON file in the workspace, for example
`cuts/opening-exchange.json`, and keep it: every revision starts from it.

```json
{
  "title": "Opening exchange",
  "source_versions": {"src_3": "VERSION_OF_SRC_3", "src_1": "VERSION_OF_SRC_1"},
  "clips": [
    {"source_id": "src_3", "start_s": 842.31, "end_s": 859.84},
    {"source_id": "src_1", "start_s": 220.12, "end_s": 241.0},
    {"source_id": "src_3", "start_s": 1330.6, "end_s": 1351.42}
  ]
}
```

The format is strict. A plan that breaks it is rejected before anything is sent.
Before you send, `laicut check-plan --file PLAN.json --results ./results`
shows what the plan is made of ([cut.md](cut.md#read-before-you-select));
`send-draft` returns the same facts as `plan_check` when the results folder
is `./results` or is named with `--results`.

- Exactly three top-level keys: `title`, `source_versions`, `clips`.
- `title`: 1–120 characters, one line.
- `clips`: 1–160, in playing order. Each clip has exactly three keys, either
  `source_id`, `start_s`, `end_s` (seconds on that source) or `source_id`,
  `start_frame`, `end_frame` ([frames](#clips-chosen-by-picture)). One
  coordinate system per clip.
- No other keys anywhere. Quotes, reasons and notes belong in the cut sheet.
  `Invalid source range in the plan.` usually means an extra key in a clip.
- `source_versions`: one entry for every source the clips use and no others.
  Each value is the `version` printed by `sources` for the transcript you
  actually read.
- The file is at most 32 KiB.

## Send it

```sh
laicut send-draft --project PROJECT_UUID --file ./cuts/opening-exchange.json
```

```json
{"project_id": "…", "draft_id": "…",
 "editor_url": "https://www.laicut.com/editor/PROJECT_UUID?draft=DRAFT_UUID"}
```

Give the owner `editor_url` with the cut sheet. Keep the link: it is how you
later collect the Script they choose ([deliver.md](deliver.md)). The result
may also contain a `notification` entry; that is the receipt for
[waiting](waiting.md) on their choice.

A draft is an immutable proposal. It does not touch the project's Scripts or
anything the owner has open. Sending the identical plan again returns the same
draft. Laicut takes 32 drafts in 24 hours from one connection (`open-editor`
counts too), so do not send variations you have not been asked for.

## What the owner does in Editor

Tell them this in one or two lines the first time; do not recite it every round.

- The link opens your proposal. They sign in to Laicut as usual.
- In Transcript, a click on a word cuts or restores it; Cmd/Ctrl-click plays
  from it.
- To keep file order, they save the Script from the transcript.
- To keep an arranged order such as B → A → B, they arrange the occurrences in
  Director mode and save **From montage**.
- For the video file they save the Script, press **Export**, tick **Render
  on my computer, free** and press **Copy prompt for my agent**. That
  button sends the Script to you; the tick alone does not. Then they paste
  the prompt here, or simply write "sent": `collect-script` works either
  way. Each draft can return one version. (In a project that holds the
  full video, uploaded on the website, they press Export → MP4 → Start and
  Laicut makes it.)

## Revising

The owner's edits stay in Laicut. You cannot read a draft they changed back
as an editable plan, and a new draft does not carry their manual changes over.

- **A word, a pause, the order of two clips:** faster by hand in Editor. Say
  so instead of sending a new draft.
- **A structural change** ("shorten the middle by eight seconds", "swap the
  ending for another answer"): change your plan file, keep everything the
  owner asked to keep exactly as it was, send it as a new draft with a new
  title, and give a new cut sheet that marks what changed and the old and
  new totals.
- Before sending, tell the owner that hand edits made on the previous draft
  are not in the new one, and list the ones you know about so they can redo
  them.
- After a transcript repair, rebuild the affected clips from the corrected
  transcript and send with `--after-reprocess REQUEST_UUID`, once per repaired
  source ([transcript-repair.md](transcript-repair.md)).

## Clips chosen by picture

For a clip chosen by what is seen, give original frame numbers:
`{"source_id": "src_3", "start_frame": 100, "end_frame": 172}`. Frame 0 is the
first decoded picture of that source; `start_frame` is included, `end_frame`
is excluded.

This works only for a source that was prepared in this workspace and is bound
to its original file ([new-recordings.md](new-recordings.md#bind-originals)).
The command resolves the frames to times on the device and sends both. If the
source was uploaded to Laicut some other way, use seconds.

## When send-draft fails

| Message | Meaning | Do |
|---|---|---|
| `Expected a title, source_versions and an ordered list of up to 160 clips.` | Top-level shape is wrong | Fix the three keys |
| `Invalid source range in the plan.` | A clip has an extra or missing key, a negative or reversed range, or a bad source ID | Fix that clip |
| `Include the reviewed source version for each referenced source.` | `source_versions` does not match the sources used, or a value is not a version | Copy versions from `sources` |
| `Laicut returned HTTP 409.` | A source changed or left the project since you read it | Run `sources`, re-read that transcript, rebuild its clips |
| `Laicut returned HTTP 422.` | A clip runs past the end of its source or is shorter than a millisecond | Check against `duration_s` |
| `Laicut returned HTTP 429.` | Laicut takes 32 drafts in 24 hours from one connection | Tell the owner that the next version can be sent tomorrow, or changed by hand in the Editor now |
| `Laicut returned HTTP 401.` | The connection expired | [Reconnect](existing-project.md#2-connect) |
