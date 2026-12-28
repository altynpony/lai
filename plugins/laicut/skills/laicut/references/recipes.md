# What else the analysis is good for

> `laicut COMMAND` in this file is the launcher command from the Setup section of SKILL.md.

All of this works from the files `results` wrote. Nothing is sent, nothing
is charged. Say what you did from the text alone; you have not heard the
sound.

## Check a quote

Find it in `reading.md`, then in `transcript.json`. Give the exact words as
recognised, the recording, the time, the speaker, and any word under 0.5
confidence. If the person's wording differs from the recording, show both.
Never confirm a name or a number without saying "check at 12:40".

## The best take

The speaker said it two or three times. Put the takes side by side: time,
length, pauses inside, restarts, unsure words, whether both ends fall in a
pause. Recommend one and name the runner-up. It judges how clean a take
is, not how it was delivered: the owner listens to the two.

## Who spoke how long

The overview in `reading.md` has it. Say whom you took each speaker label
for and why; labels can swap.

## Chapters

From the reading view: a chapter starts at a question or a change of
subject. Give the start time of each and a title in the words used in the
recording. The times are exact, the titles are yours.

## Subtitles

```sh
laicut subtitles --results ./results
laicut subtitles --results ./results --video "./Ledger 52.mp4"
laicut subtitles --results ./results --draft DRAFT_LINK --format both
laicut subtitles --results ./results --selection SELECTION --fixes fixes.json --output "./Ledger 52"
```

The first is for a whole recording (`--source-id src_N` when the folder
holds several). The others are for a cut, with the times of the finished
video. Those times come from the plan that Laicut compiles, never from the
clip list: Laicut lengthens every clip to whole frames and cross-fades the
joins, so the file is longer than the sum of the clips.

- After the render: `--video FILE`. `render` kept the map beside the video
  (`NAME.cut.json`).
- Before a render: `--draft DRAFT_LINK` (your draft) or `--selection` (the
  Script the owner chose, word cuts included). The plugin asks Laicut for
  the compiled plan; the originals must be on this computer.
- `--plan PLAN.json` works without Laicut and adds up the clips as listed:
  the answer says `times: before_joining`, and later captions come early by
  about a tenth of a second per clip. Not for a video that will be shown.

It writes SRT, VTT or both: at most two lines of about 42 characters,
broken at sense and at pauses, never overlapping; where two people talk at
once the captions follow one another (`talking_at_once`: look at those). An
existing file is not replaced; a number is added to the name. Keep one
results folder per project: a folder with the results of two projects is
refused unless the plan says which one is meant.

The answer lists `check_by_ear`: the words Laicut was unsure of, with their
times. Tell the owner; the file itself carries no marks. When the owner
corrects a word, write it into a small file and pass it with `--fixes`:

```json
[{"from": "Городке", "to": "Городке́"}, {"from": "Ковальчук", "to": "Кавальчук"}]
```

`from` is a word, or a few words in a row, as recognised; the punctuation
around it stays. The corrections are kept in the results folder
(`subtitle-fixes.json`) and used by every later `subtitles` run on that
folder, without `--fixes`; a later `--fixes` adds to them. Do not edit the subtitle file by hand or with a script of your
own. Laicut does not burn captions into the picture.

## Moments for shorts

One draft per moment, each a complete thought of the length they ask for,
each with its own Editor link. Say at the start: the finished video keeps
the frame of the original. Laicut does not reframe to vertical and does
not burn in captions.

## A cut list for another editing program

Laicut has no project file for Premiere, Resolve or Final Cut. What you
can give: a table from your plan file with, per clip, the file name, in
and out as timecode at the recording's frame rate, and the first and last
words. The owner rebuilds the cut from it. Call it a cut list, never a
project file.

## Not possible

In Laicut: lining up or switching two cameras, vertical reframing, titles,
graphics, color, music, loudness. Say so in one sentence and name what is
possible instead. For a second camera or a separate recorder there is a way
on this computer, outside the Editor: [media.md](media.md).

## When another skill or pipeline calls you

Another production needs one thing from Laicut: word timings for captions,
the exact time of a quote, subtitles, a cut list. Then:

- Do that one thing. No three ways, no Editor link, no cut, no advice on
  the edit, unless the caller asked.
- The same rules hold for the owner: the sign-in link, the cost in one
  sentence before the start. If the owner has to act, say so in two lines
  and tell the caller that the step is waiting, not failed.
- Hand back paths, not prose. `results` writes them:
  `transcript.json` is `{source_id, version, name, duration_s, segments:
  [{start, end, speaker, text, words: [{word, start, end, speaker,
  confidence, cut_start?, cut_end?}]}]}`, times in seconds on the original
  recording; `words.csv` has the same per word (a word that starts with = + - or @ has
  an apostrophe before it there, so that a spreadsheet does not calculate it); `subtitles.srt` covers the
  whole recording.
- Add one line on what the caller must not trust blindly: the words listed
  as possibly misheard in `reading.md`.
