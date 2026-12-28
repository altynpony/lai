# Sound and video on this computer, without Laicut: `laicut media`

> `laicut COMMAND` in this file is the launcher command from the Setup section of SKILL.md.

`laicut media` is a small program that ships with the plugin. It looks at
recordings, takes the sound out of a video, joins pieces of sound, and
assembles pieces of picture and sound into one MP4 or WAV from a short
instruction file. It works on this computer only: no Laicut, no sign-in,
nothing is sent anywhere, nothing is charged. So there is nothing to ask the
owner about uploading; say that it stays on their computer. It needs FFmpeg
(`doctor`), and it only reads the recordings. Do not write your own FFmpeg
commands or scripts for what `laicut media` does.

```sh
laicut media check FILE... [--deep]
laicut media sound FILE [--track N | --language CODE] [--from TIME] [--to TIME] [--out FILE.wav] [--original]
laicut media join --out RESULT.wav FILE [--from TIME] [--to TIME] [--track N] FILE ... [--fade SECONDS]
laicut media assemble INSTRUCTION.json [--check] [--out FILE] [--no-cache] [--accept-damaged]
laicut media cache [clear]
laicut media sync PICTURE_FILE SOUND_FILE
laicut media --help
```

Its answer is its own JSON document, not the usual result with `guidance`:
`ok` is true or false, and `say` is one plain sentence for the owner; pass it
on. An assembly of a long video takes minutes: give the command a long time
limit or run it in the background.

`warnings` in the answer lists what the owner must hear even when `ok` is
true: say each one.

## `render` or `media`?

| The owner wants | Use | Why |
|---|---|---|
| The finished video of a cut made in Laicut: a draft, a Script they chose in the Editor | `render` ([deliver.md](deliver.md)) | The exact plan comes from Laicut, for the Script the owner approved, word cuts included |
| "Take the sound out of this video", one sound track, a part of it | `media sound` | Nothing to analyse |
| "Put these pieces together like this": times they give, or times you read in a transcript | `media assemble`, or `media join` for sound only | No new analysis is needed |
| A second camera, or a separate sound recorder under the picture | `media sync`, then `media assemble` with `sound.offsets` | Laicut does not line up or switch cameras |
| A quick change of an existing cut: another order, one piece out, a shorter ending | `media assemble` with the changed list | The pieces are known already |

Do not use `media` to go around the owner's choice: when they are editing a
draft in the Editor, the version that counts is the Script they choose, and
that goes through `render`. A result of `media` is outside the Editor: a
later change to it is made here, not there. Say so before you make it.

**Where the pieces come from.** The words and times of the evidence layer are
the natural source: `transcript.json` and `words.csv` from `results` give the
start and end of every word and passage (use `cut_start_s` and `cut_end_s`
where a clean cut point is wanted). The times of a recording's transcript are
the times of its original file. A WAV made by `media sound` has the same
clock as the recording it came from.

**Two cameras, a separate recorder.** The first choice stays the simple one:
cut on the camera with the better sound. When the owner wants the second
camera or the recorder under the cut, the offset between the files has to be
known. `media sync PICTURE_FILE SOUND_FILE` finds it from the sound of both
and prints it in the form the instruction takes; it refuses when it is not
sure. Only then ask the owner for the time of a clap, or of one clear word,
in each file. Do not guess an offset.

Run `media check` on the files first, then `assemble --check`: it reads the
instruction and every file, and reports every mistake at once, before
anything is made. Tell the owner where the result is, and what `say` says.


**A recording that is not whole.** A copy that was cut off, damage where a
piece lies, or a file that changed during the work stops the work with a
sentence that says where (`source_damaged`, `source_changed`); a frozen
picture or silence is never passed off as the recording. Pass the sentence
on. `check --deep` reads a whole file for damage (as long as playing it
fast). `--accept-damaged` makes the result all the same, with the picture
standing still or silence at those places: only when the owner asks for
exactly that, and say each place from `warnings`. For a copy that was cut
off ("it is incomplete: its index promises ..."; such a file can look
whole, because its index stands in front) do not offer to go on: the rest
of the recording is not in the file. Ask the owner to copy it again from
the camera or the drive.

**Kept pieces.** So that a changed instruction is ready quickly, `assemble`
keeps the encoded pieces of a video in `~/.laicut/cache/media`: in the
owner's home folder, readable by them alone, never beside the recordings.
They are pieces of the owner's recordings. A piece goes after 14 days
without use, or when the folder passes 10 GB. `media cache` says what is
there, `media cache clear` removes it, `--no-cache` keeps nothing. Say this
once when you first assemble a video for an owner, and clear it when they
ask to remove what Laicut left on the computer. `kept_pieces` in the answer
says how many pieces were used again.
If the disk that holds the kept pieces fills up during a run, the answer
is `disk_full` although the result itself would fit: run the same command
with `--no-cache`.

**Tell the owner what was changed.** `media assemble` moves a start or an
end to the nearest frame, and its answer gives the times that were used
(`result.pieces`) and what was decided for you (`decided`). When they differ
from what the owner asked for, say so with the numbers. An offset that was
measured (`media sync`, a clap) is a fact: never change it yourself to make
something fit, and never without telling the owner; if the result is out of
step, say so and measure again.
## The assemble instruction, version 1

One JSON file tells `laicut media` which pieces of which recordings to put together, in order.

    laicut media assemble cut.json --check     # reads everything, makes nothing
    laicut media assemble cut.json             # makes the result

Run `laicut media check FILE...` on the recordings first: it gives their length, frame rate and sound tracks.

### Fields

| Field | | Meaning |
|---|---|---|
| `version` | required | Always `1`. |
| `output` | required | The file to make. `.mp4` is picture and sound, `.wav` is sound only. |
| `pieces` | required | 1 to 500 pieces, played in this order. |
| `pieces[].file` | required | The recording the piece comes from. |
| `pieces[].start`, `pieces[].end` | required | Where the piece begins and ends in that recording. |
| `pieces[].track` | optional | Which sound track of the file, counted from 1. Default 1. |
| `pieces[].silent` | optional | `true`: the piece has no sound. |
| `size` | optional | `"1920x1080"`. Even numbers, at most 4096x2304. Default: the first piece as it is shown. |
| `fps` | optional | `25`, `29.97`, `"30000/1001"`. Default: the frame rate of the first piece. |
| `fade` | optional | Seconds of sound fade at the start and end of every piece. Default `0.01`; `0` for none. |
| `quality` | optional | `"small"`, `"normal"` (default) or `"high"`. |
| `sound.file` | optional | A separate sound recording to lay under the picture. |
| `sound.track` | optional | Which track of that recording. Default 1. |
| `sound.offsets` | with `sound` | For each picture file: the time in the sound file at which that picture file starts. |

There are no other fields. An unknown field, a missing file, a time outside the file or an `end` that is not after `start` is an error: nothing is made, and `errors` lists every mistake with the field it is in.

**Paths** are relative to the folder of the instruction file. Absolute paths work; `~` does not. The result is never written over a recording, and never over an existing file unless `--overwrite` is given.

**Times** are a number of seconds (`75.4`) or text: `"75.4"`, `"1:15.4"`, `"00:01:15.400"`, or with a frame number `"00:01:15:10"` (`;` before the frames for drop-frame). Time 0 is the start of the file. A frame number counts frames of that file from its first frame; it is not the camera's timecode, and it cannot be used on a file whose frame rate varies. A WAV made by `laicut media sound` has the same clock, so times from a transcript of it can be used as they are.

**Offsets.** `laicut media sync camera-A.mp4 recorder.wav` finds the number by comparing the sound of the two, and its answer has the `sound` object ready in `instruction`; it refuses when it cannot be sure. By hand: `offset = (time of a clap in the sound file) - (time of the same clap in the picture file)`. It is positive when the recorder was started before the camera. Write the picture file exactly as in the pieces. Pieces of files that are not listed keep their own sound. With an offset of the wrong sign the piece falls outside the sound file, and the instruction is refused.

### What is decided for you

- A piece starts and ends on a frame of its file: times are moved to the nearest frame, and `result.pieces` in the answer gives the times used. A piece lasts a whole number of frames of the result, and its sound is cut to exactly that length, so sound and picture stay together however many pieces follow.
- Another frame rate, or a varying one (phones, screen recordings), is brought to the result's rate by repeating or leaving out frames. Speed and length do not change.
- A piece of another shape is fitted inside the result with black bars. Nothing is stretched or cropped. Rotated phone video is turned upright.
- The picture of the result is always H.264, 8-bit, BT.709 SDR. HDR pieces are brought down to SDR, which is slow. Nothing comes out HDR.
- A recording that is cut off, damaged where a piece lies, or changed during the work stops the work, and the answer says where. A frozen picture or silence is never passed off as the recording; `--accept-damaged` makes the result all the same and names each place in `warnings`.
- Encoded pieces of a video are kept for 14 days in `~/.laicut/cache/media`, so that a changed instruction is ready quickly. `laicut media cache clear` removes them, and `--no-cache` keeps none.
- The sound of an MP4 is AAC, stereo, 48 kHz. A WAV keeps the sample rate when all pieces share one, and is otherwise 48 kHz. Sound that by the file's own index starts late or ends early is filled with silence, and `warnings` says so.

### Example 1: one interview cut to pieces

```json
{
  "version": 1,
  "output": "interview-cut.mp4",
  "pieces": [
    { "file": "interview.mp4", "start": 12.5, "end": 63.2 },
    { "file": "interview.mp4", "start": "00:04:10.000", "end": "00:04:42.360" },
    { "file": "interview.mp4", "start": "00:09:01:12", "end": "00:09:30:00" }
  ]
}
```

### Example 2: two cameras with a separate recorder

The recorder was started first. The clap is at 14.20 s in `recorder.wav`, at 1.72 s in `camera-A.mp4` and at 9.05 s in `camera-B.mov`, so the offsets are 14.20 - 1.72 = 12.48 and 14.20 - 9.05 = 5.15. The cutaway keeps no sound.

```json
{
  "version": 1,
  "output": "talk.mp4",
  "size": "1920x1080",
  "fps": 25,
  "sound": {
    "file": "recorder.wav",
    "offsets": { "camera-A.mp4": 12.48, "camera-B.mov": 5.15 }
  },
  "pieces": [
    { "file": "camera-A.mp4", "start": 30, "end": 52.4 },
    { "file": "camera-B.mov", "start": 45.08, "end": 61 },
    { "file": "cutaway.mp4", "start": 3, "end": 7, "silent": true },
    { "file": "camera-A.mp4", "start": 71.2, "end": 95 }
  ]
}
```

### Example 3: sound only

```json
{
  "version": 1,
  "output": "podcast.wav",
  "fade": 0.02,
  "pieces": [
    { "file": "intro.wav", "start": 0, "end": 8.5 },
    { "file": "interview.mp4", "start": "1:02.3", "end": "14:40", "track": 2 },
    { "file": "outro.wav", "start": 0, "end": 6 }
  ]
}
```

`size`, `fps` and `quality` have no meaning for a `.wav` result and are refused there.

### The answer

One JSON document on standard output. `ok` is true or false, and `say` is one plain sentence for the person. On success there are also `file`, `result` (length, size, frame rate, and for each piece the times and frames used), `decided` (what was chosen because the instruction left it out), `warnings`, `encoder` and `checked` (what was counted when the result was read back). On failure there is `error`, a code such as `instruction_invalid`, `file_missing`, `output_exists`, `disk_full`, `source_damaged`, `source_changed` or `stopped`, and for an instruction `errors`, a list of `{ "where", "message" }`. Exit code 0 means done, 1 failed, 2 a wrong command line, 130 stopped.
