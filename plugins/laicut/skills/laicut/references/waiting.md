# Waiting for long jobs

> `laicut COMMAND` in this file is the launcher command from the Setup section of SKILL.md.

Transcription, the owner's sign-in, their choice of a Script and an export
all take longer than a turn. Wait with one local process, not with repeated
turns. The waiter is a small Node process with growing pauses; it uses no
model, GPU or browser.

The owner sees none of this. Before you start a waiter, tell them what is
running and when you will report. Report at that time even
when nothing has changed. Silence looks like a failure.

## The owner's sign-in

`login` returns a link. After you have given it to the owner, run `wait-login`
once, as a background job. It returns `logged_in` as soon as they pressed
Connect, or `login_not_observed` after 15 minutes. If your host cannot run
background jobs, ask them to write to you when it is done, and end the turn.

## News

`news` tells what finished since the owner last heard of it, for every project of
this workspace. It asks Laicut only when something is open. Nothing runs it for
you: run it yourself at the start of every chat in a folder that has `.laicut/`.

## Everything else

Each long job leaves a receipt in the workspace: a recording being analyzed,
a repair, a draft waiting for the owner's choice, an export.

```sh
laicut events --project PROJECT_UUID
laicut events --project PROJECT_UUID --wait --report-after 10
```

Without `--wait` it reads once. With `--wait` it looks after ten minutes and then
every five, and returns as soon as something finished or needs attention. While
the owner is editing a draft it looks three times a minute apart, then backs off.
`--report-after MINUTES` (1–60) also returns after that time with
`"still_running": true` and `waited_minutes`: tell the owner, then start it again.
Use 10. Without it the wait lasts up to 24 hours; that is right only while the
owner is editing a draft, because nobody needs to be told that they are editing.

How long an analysis takes depends on the recording and on how busy Laicut is.
Do not promise a finishing time. Say when you will report.

Start **one** `--wait` as a background job and let the turn end. Add `--notify` for a desktop notification on macOS,
or on Linux with `notify-send`, when your host cannot wake you.

```json
{"project_id": "…",
 "pending":   [{"watch_id": "…", "kind": "source_analysis", "status": "pending", "source_id": "src_1", "owner_url": "…"}],
 "events":    [{"watch_id": "…", "kind": "draft_selection", "status": "ready", "draft_id": "…", "script_id": "…",
                "owner_url": "…", "event": {"event_id": "…", "status": "ready", "acknowledged": false}}],
 "attention": []}
```

- `events`: finished or failed. For each one tell the owner which recording,
  repair or export it was, what to look at, and give `owner_url`. Then confirm
  that you told them:

  ```sh
  laicut ack-event --project PROJECT_UUID --watch WATCH_UUID --event EVENT_UUID
  ```

- `status` is `pending`, `ready`, `failed`, `cancelled` or `unavailable`.
- `kind` tells you what to do next when it is `ready`: `source_analysis` →
  read the transcript; `reprocess` →
  `resume --project PROJECT_UUID --request REQUEST_UUID`; `draft_selection` →
  `collect-script`; `cloud_render` or `local_render` → report the export.
- `attention`: the receipt could not be confirmed. `next` says why:
  `restore_project_access` → [reconnect](recover.md#the-connection-stopped-working);
  `review_job_access` → the job or its source is gone or changed, tell the owner.
- `pending`: still running. Nothing to report. `--wait` returns at the first
  finished job, so when others are still pending, confirm the finished one with
  `ack-event` and start one new `--wait`.

A job that was not started through this workspace can be added:

```sh
laicut track --project PROJECT_UUID --source-id src_N
laicut track --project PROJECT_UUID --render RENDER_UUID
```

Receipts survive a restart of your host. A stopped agent application cannot
be woken by Laicut; say so when the owner expects a message that cannot come,
and tell them what to ask you when they return. A render made on this device
while offline keeps its report queued; `events` sends it after reconnecting.
