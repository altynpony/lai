# The assemble instruction, version 1

One JSON file tells `media.mjs` which pieces of which recordings to put together, in order.

    node media.mjs assemble cut.json --check     # reads everything, makes nothing
    node media.mjs assemble cut.json             # makes the result

Run `node media.mjs check FILE...` on the recordings first: it gives their length, frame rate and sound tracks.

## Fields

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

**Times** are a number of seconds (`75.4`) or text: `"75.4"`, `"1:15.4"`, `"00:01:15.400"`, or with a frame number `"00:01:15:10"` (`;` before the frames for drop-frame). Time 0 is the start of the file. A frame number counts frames of that file from its first frame; it is not the camera's timecode, and it cannot be used on a file whose frame rate varies. A WAV made by `media.mjs sound` has the same clock, so times from a transcript of it can be used as they are.

**Offsets.** `node media.mjs sync camera-A.mp4 recorder.wav` finds the number by comparing the sound of the two, and its answer has the `sound` object ready in `instruction`; it refuses when it cannot be sure. By hand: `offset = (time of a clap in the sound file) - (time of the same clap in the picture file)`. It is positive when the recorder was started before the camera. Write the picture file exactly as in the pieces. Pieces of files that are not listed keep their own sound. With an offset of the wrong sign the piece falls outside the sound file, and the instruction is refused.

## What is decided for you

- A piece starts and ends on a frame of its file: times are moved to the nearest frame, and `result.pieces` in the answer gives the times used. A piece lasts a whole number of frames of the result, and its sound is cut to exactly that length, so sound and picture stay together however many pieces follow.
- Another frame rate, or a varying one (phones, screen recordings), is brought to the result's rate by repeating or leaving out frames. Speed and length do not change.
- A piece of another shape is fitted inside the result with black bars. Nothing is stretched or cropped. Rotated phone video is turned upright.
- The picture of the result is always H.264, 8-bit, BT.709 SDR. HDR pieces are brought down to SDR, which is slow. Nothing comes out HDR.
- A recording that is cut off, damaged where a piece lies, or changed during the work stops the work, and the answer says where. A frozen picture or silence is never passed off as the recording; `--accept-damaged` makes the result all the same and names each place in `warnings`.
- Encoded pieces of a video are kept for 14 days in `~/.laicut/cache/media`, so that a changed instruction is ready quickly. `node media.mjs cache clear` removes them, and `--no-cache` keeps none.
- The sound of an MP4 is AAC, stereo, 48 kHz. A WAV keeps the sample rate when all pieces share one, and is otherwise 48 kHz. Sound that by the file's own index starts late or ends early is filled with silence, and `warnings` says so.

## Example 1: one interview cut to pieces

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

## Example 2: two cameras with a separate recorder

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

## Example 3: sound only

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

## The answer

One JSON document on standard output. `ok` is true or false, and `say` is one plain sentence for the person. On success there are also `file`, `result` (length, size, frame rate, and for each piece the times and frames used), `decided` (what was chosen because the instruction left it out), `warnings`, `encoder` and `checked` (what was counted when the result was read back). On failure there is `error`, a code such as `instruction_invalid`, `file_missing`, `output_exists`, `disk_full`, `source_damaged`, `source_changed` or `stopped`, and for an instruction `errors`, a list of `{ "where", "message" }`. Exit code 0 means done, 1 failed, 2 a wrong command line, 130 stopped.
