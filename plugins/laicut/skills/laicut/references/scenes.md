# Working with the picture

> `laicut COMMAND` in this file is the launcher command from the Setup section of SKILL.md.

A small preview movie goes to Laicut with every video. Scene pictures and
descriptions are picture work: they go only when the owner asked for it. For a
project connected with a key, the storyboard option under **Connect editing
skill** has to be on as well. Both need the original file bound in this
workspace ([new-recordings.md](new-recordings.md#bind-originals)).

## Scenes and frames

```sh
laicut scenes "/media/Interview A.mov" "/media/Interview B.mp4"
laicut scene-frame --project PROJECT_UUID --source-id src_1 --scene 17
laicut scene-frame --project PROJECT_UUID --source-id src_1 --frame 124
```

`scenes` writes a private scene list per source and returns its manifest.
Each scene has a stable scene ID and a range of original decoded pictures:
`start_frame` is included, `end_frame` is excluded, and frame 0 is the first
decoded picture of that source in presentation order. `keyframe_frame` is the
picture actually shown for the scene. Positions in seconds are there for
playback and for matching transcript words; they also hold on recordings with
a variable frame rate.

`scene-frame --scene N` returns the picture for the N-th scene, counting from
one. `--frame N` returns one exact original picture. If one frame does not
settle what is in a scene, look at more of that scene before describing it.

Always keep the source ID together with a frame number. A frame number alone
identifies nothing.

## Send a storyboard

Do this when the owner asked for picture work and `resume` reports
`needs_scene_descriptions`. That status alone is not a request: being
allowed is not being asked. First confirm with `resume` that the sound track, and the preview if one was allowed, are in.
Transcription can go on meanwhile.

1. Look at the picture for every scene and describe what is visible, in one
   plain sentence. If you run on a remote model and the owner did not agree
   to you seeing the pictures, a person or a local model does this step.
2. Save the descriptions in the workspace before sending, so a dropped
   connection loses nothing:

   ```json
   {"project_id": "PROJECT_UUID", "source_id": "src_1",
    "scenes": [{"scene_id": "scene_1", "description": "A woman in a blue jacket sets a notebook on the table."}]}
   ```

3. Send, once per source:

   ```sh
   laicut send-storyboard --project PROJECT_UUID --source-id src_1 --descriptions ./src_1-descriptions.json
   ```

4. Run `status --intake INTAKE_UUID` and check, per source, the confirmed
   scene, description and image counts. `image_count` is pictures
   transferred; `frame_clock.frame_count` is all frames of the original.

Up to 16 pictures per video are sent, each within 480 × 480 pixels and 64 KiB.
Sending the same description file again is safe after a lost reply. The owner
can review the pictures and edit the captions in Project Files.

A picture made on this device, permission to upload it, and a queued
transcript are not evidence that pictures reached Editor. The receipt is.

## A small movie for playback in Editor

Editor plays a small full-length copy of each video whose original stays
here. After an `intake`, `resume` sends it by itself. For a recording that
was connected another way, send it yourself; the connection needs "Allow
compressed video previews" switched on.

```sh
laicut send-preview --project PROJECT_UUID --source-id src_1
```

It encodes on this device: H.264 at six frames per second, up to 480 pixels on
the long edge and 96 MB, with mono AAC in sync with that sound track. Run it
as a separate process while transcription runs; it may finish after the owner
has opened Editor. If it fails, the sound track and the timeline in Editor
still work.

A preview shows people, text and places. Use the original frame numbers, not
the six-frames-per-second preview, when a clip depends on an exact picture.
