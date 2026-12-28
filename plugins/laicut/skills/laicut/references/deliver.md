# Delivering the approved version

> `laicut COMMAND` in this file is the launcher command from the Setup section of SKILL.md.

Export only when the owner asks for it, and only the Script they chose. A
newer timestamp, an open tab or your own latest draft does not identify their
choice. If they have not chosen, wait for them.

## Where the finished video is made

Not a question for the owner. It follows from what Laicut holds of the
project and from what this computer can do:

| Laicut holds | The finished video | Who starts it |
|---|---|---|
| Only the sound and a small preview: every project that this plugin brought in from a file | On this computer, from the original, free | The owner sends the saved Script from the Export window (**Render on my computer**); you run `render`, below |
| The full video: a project that the owner uploaded on the website | In Laicut, on the owner's plan | The owner, in Editor: open the saved Script, Export → MP4 (720p or 1080p) → Start. You wait with `events` |

Whether this computer can make the video at all is one fact: `doctor` reports
it as `finished_video`, and `intake`, `open-editor`, `send-draft` and
`collect-script` word their guidance by it. When it says no, say the reason
it gives, once, when the owner asks for a video file.

For a project that holds only the sound, never offer or mention an MP4
export in Laicut: its Export window has none, only WAV and **Render on my
computer**. Never tell the owner to upload the original in order to export a
cut made in such a project; Laicut cannot join the two.

For a recording without picture the finished product is a WAV: the owner
saves the Script and presses Export → Audio · WAV → Start. Say that instead
of anything about video.

The website way is for a weak or full computer, or a recording that cannot
be rendered here (`intake` says so before anything is sent). It is chosen at
the start: the owner uploads the full video on the Laicut website, and you
find that project with `projects` and `connect`. Bring it up only then.

Report an export in Laicut as done only after Activity shows a completed
download.

## The owner pasted a prompt from Laicut

In the Export window of the Editor the owner ticks **Render on my computer,
free** and presses **Copy prompt for my agent**: a prompt that starts with
"Render my Laicut Script". It has the draft
link and the names of the recordings. The owner has chosen the Script and the
place to render, so do not ask about either again. In this order:

1. `collect-script` with the link from the prompt, below.
2. `doctor`. If FFmpeg or ffprobe is missing, follow [tools.md](tools.md):
   say what you would install and ask before installing.
3. [Check the originals](#check-the-originals).
4. Save the video next to the original, under the name of the Script, with
   a number added if that name is taken. Say where it will be in the same
   message in which you start. Ask only when that folder cannot be written
   to, or when the owner has named another place before.

A prompt can reach you in a workspace that did not make this draft; then
`collect-script` finds no connection or no draft. Look for the workspace where
these recordings were prepared before you ask the owner for anything.

## Collect the Script the owner chose

After the owner sent a saved Script to you from the Export window:

```sh
laicut collect-script --editor-url "https://www.laicut.com/editor/PROJECT_UUID?draft=DRAFT_UUID"
```

Use the draft link exactly as `send-draft` returned it. The result has
`selection` (`PROJECT_UUID/SCRIPT_UUID/SHA256`). Keep that value: it pins the
exact saved version, including for retries.

`HTTP 409` here means the owner has not chosen a Script for this draft yet.

## Check the originals

```sh
laicut originals --selection "SELECTION"
laicut originals --selection "SELECTION" "/Volumes/Footage" ~/Downloads
```

It says for every recording in the Script whether its original is here and is
the right file. Give it files or folders and it looks for the missing ones; it
goes four folders deep, so choose the footage folder, not the whole disk.

| `status` | Meaning | Do |
|---|---|---|
| `ready` | The right file is here. `matched_by: name_and_length` means there was no earlier fingerprint to compare with | Tell the owner which file it is in that case; go on |
| `moved` | The file is not where it was | Ask for the folder, run again with it |
| `changed` | The file was edited or exported again | It cannot be used; ask for the original |
| `not_found` | No original is known here yet | Ask for the folder, run again with it |
| `ask_owner` | `same_length` lists files that fit by length but have another name | Show them, ask, then `bind-source` |

`laicut_has: original` means that Laicut holds the whole file, because it was
uploaded in full. The owner can download it in the Export window (tick **Render
on my computer**) or in Project → Files → Original files; then run `originals`
with their Downloads folder. `sound_only` means that Laicut never had the
video: only the owner can find it.

Never replace a missing original with a preview, a copy from another service
or a file that is only similar.

## Render on this device

Needs FFmpeg and ffprobe, and the original of every recording in the Script
([above](#check-the-originals)). `doctor` says under `finished_video` whether
this computer can do it, and why not.
It works on macOS, Linux and Windows. On Windows it has been tried only in an
imitation of Windows: say so once (`doctor`, `finished_video.trial`).


```sh
laicut render --selection "SELECTION" --output ./reviewed-cut.mp4
```

Use an output name that does not exist yet and leave disk space for temporary
files. What happens: Laicut works out which recordings survive the owner's
edits; this device measures those originals and sends their IDs, fingerprints
and stream measurements; Laicut returns the FFmpeg instructions for that
exact Script; this device checks and runs them. Paths, originals and the
finished file never leave the device.

Limits of the renderer on this device:

- 1–160 ranges after the owner's word cuts.
- The finished video is up to 1080p: Laicut's cuts go no higher. For more
  (a 4K recording), `laicut large-video --selection SELECTION --size
  3840x2160 --output NEW.mp4` (or `--draft DRAFT_LINK`) puts the same
  compiled ranges together with the media program of this plugin, up to
  4096x2304. Its sound joins are made by that program, not by Laicut: say
  so, and ask the owner to listen to every join. Offer it only when they
  ask for more than 1080p.
- `render` keeps a small file beside the video, `NAME.cut.json`: where each
  piece of the recordings stands in the finished file. Laicut lengthens
  every clip to whole frames and cross-fades the joins, so the file is
  longer than the sum of the clips; `subtitles --video` takes its times
  from this map. Leave it beside the video.
- What an original has to be (container, kind of video and sound) is looked
  at by `intake` for every recording, before anything is sent:
  `local_render: possible` or `not_possible` with the reasons in plain
  words. Trust that answer, not a list from memory: the limits belong to the
  render program and change with it. The look takes a second and no
  checksum; the strict check is the render's own.
- **A working copy.** A recording with uneven frame times, a track that
  starts late, or HDR picture is first copied whole into a private H.264
  file. `intake` says so (`working_copy` with the reasons, and
  `working_copy_bytes`, the free room it needs in the temporary folder),
  and `tell_owner` has the sentence: say it before the start, not when the
  render is already running. The answer of `render` repeats what was done in
  `working_copies`. An HDR recording comes out as ordinary video; say that
  its look differs from the original on an HDR screen.
- An upright phone video is cut as it is shown; `shown` in the answer of
  `intake` and `file_facts` after the render give the size as shown.

While it runs, `render` writes lines that start with `Laicut:` to the error
output: the checksum of a large original with the time left (taken once per
file, then remembered), and a working copy when one is made. Pass them on to
the owner in a few words when the wait is long. The answer has `encoder`:
which encoder made the file, and whether the computer's own was tried and
left for x264.

If the Script or the media is outside these limits, say which limit, and
offer what is possible: change the Script, or export a WAV in Laicut. An MP4
from Laicut would need the full video uploaded on the website as a project
of its own, analysed again on the owner's plan; say that plainly and let
them decide. `intake` warns about these limits before anything is sent
(`local_render: not_possible`).

## When the render on this device fails

Find the cause before you say anything about alternatives. Work down this
list and stop at the first thing that is wrong.

1. **The message.** If it ends with `Laicut said: …`, that is the server's
   own reason; start there. The line before `Laicut: Local render did not
   complete.` is the render program's own sentence for the owner: say that
   one, not a guess of yours. "The render was stopped. No video was made."
   means that somebody stopped it (Ctrl+C, a closed window); nothing is
   wrong with the files.
2. **Tools.** `doctor`: FFmpeg and ffprobe both `ready`.
3. **Originals.** `originals --selection "SELECTION"`: every one `ready`. A
   moved file is found again when you add its folder; a re-exported or edited
   file cannot be used.
4. **Media.** For each original, `intake FILE`, without answers, says in
   plain words whether it can be rendered here, and sends nothing:
   `local_render: not_possible` with the reasons.
5. **The Script.** More than 160 ranges after the owner's word cuts cannot be
   rendered here.
6. **Connection.** `HTTP 401`: reconnect. `HTTP 409`: the saved Script changed
   after you collected it; collect it again.
7. **Disk.** The output name is free and there is room for temporary files.

Tell the owner the cause in one sentence and what would fix it. If you can
fix it yourself (rebinding, a new output name, reconnecting), do that and
render once more. Only when the cause cannot be fixed here, lay out the
alternatives and let them choose. A failed render is not permission to
upload the originals or to start a paid export.

`The finished video cannot be made here: …` means what it says, and names
the reason. The chosen Script is safe in Laicut.

## Check the file before you report it

- The answer of `render` has the facts: `file_facts` (length, size, picture,
  sound, read from the finished file) and `checked` (what the render program
  compared with the plan). Do not run a program of your own on the file.
  Compare the length with your cut sheet total. The owner's edits explain a
  difference; if you cannot account for it, say so.
- Say "checked" ("проверен") only for what was checked, and say by whom:
  "the render program compared the length, the picture and the sound with
  the plan, and looked at N places whether the picture and the sound are
  those of the original" is what `checked` gives you (`encoder.places` is
  N, at most 8). You have not watched or listened
  to the file: never say or imply that you did. What only ears and eyes can
  judge, name it and leave it to the owner.
- Play every change of source, and the words the owner restored or cut.
- Report the output path, the name of the Script it was made from, the
  duration, and anything that did not match.

## The owner chose a Script outside your draft

Use this when the connection expired, or when they prefer a Script that did
not come from your draft.

1. The owner opens **Projects → Scripts**, and gives you the link of the
   chosen version: `https://www.laicut.com/editor/PROJECT_UUID?script=SCRIPT_UUID`.
2. In **Project → Files → Scripts** they choose
   **Download edit script (JSON)** for that version and save it into the
   workspace. The Markdown download with a similar name is the readable text,
   not this.
3. Select it, then render as above with the `selection` it returns:

   ```sh
   laicut select-script --editor-url "https://www.laicut.com/editor/PROJECT_UUID?script=SCRIPT_UUID" --script ./chosen-script.json
   ```

The workspace must be connected to the same project. The download is valid
for rendering for 24 hours; after that, or for a file from an older release,
the owner downloads the same version again.

## Coming back to a render later

```sh
laicut selections --project PROJECT_UUID
```

lists the selections kept in this workspace. Several can belong to one
project. If it is not clear which one the owner means, ask for the Script
link. `editor-link --project PROJECT_UUID --script-id SCRIPT_UUID` only
formats a link from two known IDs.
