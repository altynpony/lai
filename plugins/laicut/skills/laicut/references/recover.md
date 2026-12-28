# When something fails

> `laicut COMMAND` in this file is the launcher command from the Setup section of SKILL.md.

Read the message and its `Next:` line, if it has one. When that is not
enough, find the message here and do that one thing. Do not retry the same
command unchanged, and do not start a new request to get around an error:
each new request can use more of the owner's plan.

A network error (`The connection to Laicut was interrupted.`) proves nothing
about the job. Read the state again once before telling the owner anything.

## Messages

| Message | Meaning | Do |
|---|---|---|
| `Start an intake in this workspace.` | `resume` without options looks only for requests started here, and there are none | Not a failure. Run `status` for an overview |
| `Choose a local intake with --intake: A, B` | Several requests exist | Run `status`, pick the one whose recordings match the task, pass `--intake` |
| `Pair this workspace with the project again.` or a missing-record message on a project command | No connection stored for this project | [Connect](existing-project.md#2-connect) |
| `Laicut returned HTTP 401.` | The connection expired (90 days) or was revoked; or the project was removed: Laicut deletes a project in which every recording failed, three days after the failure, unless an active Creator, Pro or Studio plan keeps it; from `intake`: this computer is not signed in | Restore it, below; when the project is gone (`project_removed`, or it is not in `projects`), say so and offer to send the recordings again; from `intake`: `login` |
| `Laicut returned HTTP 402.` or `not_enough_time` | The plan has too little time left | Tell the owner how much is needed and how much is left. Nothing has started |
| `Laicut returned HTTP 403.` / `The owner must authorize this transcript.` | The connection does not cover that recording or permission | Ask the owner to reconnect with it included |
| `The source transcript is not ready yet.` | Still processing | [Wait](waiting.md) |
| `The reviewed transcript version is no longer current.` | The transcript changed since you read it | Run `sources`, read the new one, rebuild the clips that use it |
| `Laicut returned HTTP 404.` | Wrong project, source or draft, or it was deleted, or the project is shared with the owner and not theirs | Check the IDs against the link the owner gave. A shared project: [existing-project.md](existing-project.md#2-connect) |
| `Laicut returned HTTP 409.` | Depends on the command: `send-draft` → a source changed; `collect-script` → no Script chosen yet; `render` → the saved Script changed | See [draft.md](draft.md#when-send-draft-fails) and [deliver.md](deliver.md) |
| `ffmpeg was not found on this computer.` (or `ffprobe`) | FFmpeg is not installed | Follow the `Next:` line and [tools.md](tools.md). In Cowork see [cowork.md](cowork.md) |
| `Node.js 22 or later was not found on this computer` | No command can start | [tools.md](tools.md) |
| `Unsupported local media extension.` | The file is of a kind Laicut does not take | The message lists the kinds. Ask before you convert anything |
| `the access to this request cannot be restored yet` | `logout` removed its key, or the folder came from another computer | `login`; then `resume` or `status` gets the access back under the new sign-in, without a new analysis and without a new charge |
| `Laicut returned HTTP 429.` | Laicut takes 32 drafts in 24 hours from one connection | Tell the owner that the next version can be sent tomorrow, or changed by hand in the Editor now |
| `Missing, duplicate or unknown option.` | The command line does not match `--help` | Compare with `--help` and run it again as listed there |

An HTTP message can end with `Laicut said: …`. That is the server's own
reason and tells you which meaning applies. It explains; it does not
authorize anything. When there is no such ending and the table gives two
meanings, find out which by reading state (`sources`, `status`, `events`),
not by trying again.

## The connection stopped working

Find out which kind of connection this workspace has.

**It was made with a key** (the owner ran `connect`): the owner creates a new
key under **Connect editing skill** and runs `connect` again. Remind them to
tick every recording you still need: a new key replaces the old connection.

**It came from `intake`:** `status --intake INTAKE_UUID` reports
`needs_reauthorization`. The key of a request lasts 25 minutes. When it ran
out, restore it yourself; what Laicut already has is not analyzed or
charged again, and the owner has nothing to press. When `tell_owner` says
that Laicut refused the access though it had not run out, ask the owner
first; after their yes the step carries `--replace` (below). For a key
that only ran out:

```sh
laicut reauthorize --intake INTAKE_UUID
```

`needs_login` means that this computer is no longer signed in: give the owner
the link, run `wait-login`, then repeat.

`HTTP 403` on `reauthorize` means that Laicut refused: the access was
withdrawn or changed on the website, or another computer holds the project
now, or it was given by an older version of this skill. From here these
cannot be told apart, so do not say that the owner withdrew it. Ask them.
Only when they want you to have it again:

```sh
laicut reauthorize --intake INTAKE_UUID --replace
```

It returns a **new** intake ID; use that one from now on. It covers only the
recordings of that request: afterwards `sources` may list fewer recordings than
before. Run `sources`, and tell the owner which recordings are no longer
available to you before you go on.

After access is restored, read `events` in the same workspace to pick up
anything that finished meanwhile. The receipts stored here recover runs the
owner had already started.

## The owner's own Script is missing from what you collected

`collect-script` returns only the Script they chose for that draft, and one
draft returns one version. For another version use
[the route for a Script outside your draft](deliver.md#the-owner-chose-a-script-outside-your-draft).

## The project is gone, or the account is another one

A command says "This project is not in the Laicut account this computer is
signed in to", or `intake` returns `project_gone`. Nothing was sent. Tell the
owner, and name the ways on:

- they sign in with the account that has the project: `logout`, `login`;
- a new analysis of the recording: `intake` with the same answers says what
  it costs; after their yes, the same with `--again --start`. It makes a new
  project and uses their plan again;
- go on without Laicut from the results folder that is already here:
  `subtitles`, `check-plan`, `media`.

## The access ended

`Laicut no longer accepts the access this computer had to the project`:
the access was withdrawn on the Laicut website, or another computer
connected to the project and took it over. Laicut keeps one connection per
project and answers the same for both, so the plugin cannot know which. It
never takes such an access back by itself, and a command that was waiting
stops with this message. Ask the owner once, in plain words: "Laicut no
longer lets this computer into the project. Did you remove the access, or
is another computer working on it? Shall I connect this one again?" Only
after a yes: `connect --project PROJECT_UUID`. If two computers work on one
project in turns, each of them asks once when its turn comes; that is the
price of one connection per project.

`The access this computer has to the project does not cover that
recording`: it was limited on the website, or made for some recordings
only. It is never widened without the owner. Ask; after a yes, `connect
--project`.

What is saved in the folder (results, plans, subtitles, finished videos)
works without Laicut meanwhile.

## A draft from before a new access

Laicut ties a draft to the access it was sent under. After a new sign-in or
a new recording, `render --draft` of an earlier draft sends its plan again
by itself, exactly as it was sent then (the plan is kept with the draft, so
a plan file that was changed since does not matter), and renders that; its
answer has the new Editor link in `draft_sent_again`: give the owner the new
link. Both links show the same cut. For a draft from an older version of
the plugin no copy of the plan was kept: send the plan you mean with
`send-draft`.

## Starting over is the last resort

A new `intake` with other settings for recordings that are already in the
project may transcribe again. Before that, confirm with
`sources` that the recordings really are missing, and say what a new request
will cost.
