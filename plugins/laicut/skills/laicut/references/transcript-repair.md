# Repairing a transcript

> `laicut COMMAND` in this file is the launcher command from the Setup section of SKILL.md.

First decide whether it is a repair at all.

- **A word was cut on purpose and should come back:** the owner clicks it in
  Editor. No repair.
- **The words are wrong** (misheard names, wrong language, garbled passage):
  Reprocess, below.

## 1. Pin down what to repair

```sh
laicut sources --project PROJECT_UUID
```

Identify the exact recording and the `version` the owner was looking at.

Reprocess takes exactly one language, for **Whole video** and for **Range**
alike. Use the language the owner stated; if you do not know it, ask. Carry
over what is already known for that recording: **One speaker** or
**Detect speakers**, **Names and terms**, **Mark hesitations**. Ask only for
what is missing.

**The recording turned out to be in another language, or in two.** Never
answer that with a new `intake` of your own accord. Tell the owner the
three ways and what each costs, and let them choose:

| Case | Way | Cost |
|---|---|---|
| The whole recording is in another language | Reprocess the whole recording with that language | Its full length, once more |
| Some passages are in a second language | Reprocess each such passage with that language. Ask the owner for the times, or find them: long runs of low-confidence words | Nothing |
| The two languages alternate all the way through | A new analysis with both, in a **new project**: `intake --language ru,be FILE` without `--project`. It answers that this recording was analysed before; after the owner's yes, the same with `--again --start`. Laicut keeps one analysis of a file in a project, so `--project` with the old project is refused. Say that it is a new project: the old one, with its cuts, stays as it is, and cuts made there do not carry over | Its full length, once more, and about four times the waiting |

```json
{"transcription_language_mode": "hint", "transcription_language": "uz", "skip_diarization": false, "transcription_prompt": null, "mark_hesitations": false}
```

Put spelling hints in `transcription_prompt` only when the owner supplied them.

## 2. Request it

```sh
laicut reprocess --project PROJECT_UUID --source-id src_N --version REVIEWED_VERSION --settings settings.json
```

For a passage add `--start SECONDS --end SECONDS`, both, in seconds on that
source, with up to three decimal places. Leave both out for the whole
recording.

The result contains a request ID and an approval link for exactly this file
and operation. Give the owner the link and tell them the cost in plain words:
a whole recording uses processing credits like a new transcription; a passage
carries no additional charge. They review the filled-in request and start it
once. Until then nothing runs.

## 3. Collect the result

For a long job, [wait](waiting.md) in the background. Then:

```sh
laicut resume --project PROJECT_UUID --request REQUEST_UUID
```

Read the request's `status` first:

| `status` | Meaning | Do |
|---|---|---|
| `not_submitted` | The request has not reached Laicut | Run `resume` again; it submits it |
| `awaiting_approval` | The owner has not started it; `approval_url` is repeated | Remind them once, then wait |
| `ready` | The run finished | Read `transcript.status`, below |
| `authorization_required`, `access_denied` | The connection expired or does not cover this | [recover.md](recover.md#the-connection-stopped-working) |
| anything else | Still running, failed or expired | Report it as it is, with its reason |

When the request is `ready`, `transcript.status` says what you got:

| `transcript.status` | Meaning | Do |
|---|---|---|
| `saved` | The corrected transcript is in the workspace | Read `transcript.file`; use `transcript.version` in the next draft |
| `superseded` | A newer repair replaced this result | Review the newer version with the owner before going on |
| `superseded_or_unavailable` | The recording changed again or left the project | Run `sources` and tell the owner |
| `requires_transcript_permission` | The connection cannot read this transcript | Ask the owner to reconnect with that recording ticked |

`resume … --wait` blocks until the result is in; use it only as a background
job. `status --project PROJECT_UUID` lists the requests this workspace made.
For a failed or expired request, read its reason, and run
`reprocess --project PROJECT_UUID --retry-of REQUEST_UUID` only for a new
attempt the owner agreed to.

## 4. Rebuild the cut

Clips from the repaired recording are built on words and times that have
changed. Re-read the corrected transcript, rebuild those clips, and send:

```sh
laicut send-draft --project PROJECT_UUID --file ./cuts/revised.json --after-reprocess REQUEST_UUID
```

Repeat `--after-reprocess` for every repaired source. It checks that the
draft uses the result of that request. Scripts the owner saved earlier keep
the transcripts they were saved with.
