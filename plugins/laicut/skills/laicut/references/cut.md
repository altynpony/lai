# Building the cut

Defaults for a speech-led piece. The owner's brief overrides any of them.

Three rules come before the rest:

- **Propose a cut a person can change.** Few clips, each one a complete
  thought. Word-level clean-up is one click for the owner in Editor and hard
  to undo in a proposal made of fragments.
- **Every clip is evidence.** A clip is a source, a transcript version and a
  time range on that source. Quote the words exactly as transcribed. Say
  nothing about the picture unless you looked at a frame.
- **Never change what a speaker said.** No joins that drop a negation, a
  condition or the question an answer belonged to.

## Read before you select

Fetch the transcript of every source the brief could touch
([existing-project.md](existing-project.md#read-the-transcripts)). Each one is
saved as a file in the workspace:

```json
{"project_id": "…", "source_id": "src_1", "version": "<64 hex characters>",
 "segments": [
   {"start": 12.48, "end": 19.02, "speaker": "SPEAKER_01", "text": "We found the ledger in March.",
    "words": [{"word": "We", "start": 12.48, "end": 12.61, "speaker": "SPEAKER_01"}, …]}
 ]}
```

Times are seconds on that source. `speaker` is present only when speaker
detection ran. A word can have `"start": null, "end": null`: it was heard but
not timed.

A long recording does not fit in your context and does not need to. Print a
reading view, one line per segment, and search it:

```sh
laicut reading-view TRANSCRIPT_FILE
```

`laicut` is the launcher command from the Setup section of SKILL.md. This one
prints plain lines, not JSON: the start in seconds, the speaker and the text.

Find candidate passages in that view, then open only those segments, with one
or two neighbours on each side, to get the word times. `results` saves the
same view with an overview on top as `reading.md`.

`laicut check-plan --file PLAN.json --results ./results --target 3:00` looks
at all three for a whole plan, sends nothing and costs nothing: for each
clip the first and last words, how clean each edge is (`measured_cut_point`,
`pause`, or `joint_to_listen` with a better place in `try_s`), the unsure
words with their times, passages where two speak, and the lengths against
the target. The total is the sum of the clips as listed (`total_is:
before_joining`): the finished video is about a tenth of a second longer
per clip, so say lengths as "about" until the render has given the exact one. Run it on the plan before `send-draft`, move the edges it
flags, and copy each clip's `listen` into the Listen column. `send-draft`
returns the same as `plan_check`. Do not compute these with a script of
your own.

Before you settle on a clip, look at three things the transcript has and
plain text does not:

- **Confidence.** A word under 0.5 (the mark `results` uses for "may be
  misheard") inside a clip goes into the Listen column, by name. A name, a
  number or a negation under 0.5 is a reason to prefer another take of the
  same thought, if there is one.
- **Cut points.** A boundary with `cut_start` or `cut_end`, or with a gap of
  0.25 s or more to the neighbouring word, is clean. A boundary with
  neither is a join to list for listening. When two passages say the same,
  take the one with clean boundaries.
- **Two speakers in one passage.** The overview lists them. A clip that
  starts or ends there carries the other voice; list it.

Keep the `version` of each transcript you read. The draft must name it.

## Select

1. **Start from the structure in the brief.** "Open with the second speaker,
   give context from the first interview, return to the second" is three
   clips in that order: B → A → B. Do not improve the order.
2. **One clip is one complete thought.** It starts at the first word of a
   sentence and ends at the last word of a sentence. It must make sense to
   someone who never heard the question.
3. **Prefer one longer passage to several stitched fragments.** Every join
   inside an answer is a place the owner has to check by ear.
4. **Leave fillers, false starts and hesitations in.** The owner removes them
   by clicking words in Editor. Cut inside a sentence only when the brief's
   length cannot be met otherwise, and list each such cut for listening.
5. **The same range can appear twice.** A repeated occurrence is a separate
   clip in the list.
6. **Silence, a reaction, room tone:** allowed. Give the exact range and say
   in the cut sheet why it is there.

## Count the length, do not estimate it

The length of the cut is the sum of `end_s − start_s` over the clips. Add it
up. If it is over the target, drop a whole clip before trimming words. State
the total and the target in the cut sheet. If the brief's length and its
required content cannot both be met, say so and offer the two closest
versions; do not quietly drop required content.

## Set the boundaries

A clip plays exactly the range you give. Nothing snaps it to words.

- **A word with `cut_start` or `cut_end`:** use those times on that side. They
  are measured on the sound and are cleaner than the word's own times.
- **Start** in the silence before the first word: halfway between the previous
  word's `end` and the first word's `start`.
- **End** in the silence after the last word: halfway between its `end` and
  the next word's `start`. Leave the last word room to finish.
- **No silence on that side** (the speaker runs on): cut at the word boundary
  and list the join for listening.
- **Never use an untimed word as a boundary.** Use the nearest timed word and
  list the clip for listening.
- Stay inside the source: `0 ≤ start_s < end_s ≤ duration_s`. Use up to three
  decimal places.

## What the transcript cannot tell you

- **Who is speaking.** Speaker labels can be wrong or swap mid-recording. When the brief depends on a person ("start with the
  second interviewee"), identify them from the file and from what they say,
  and list the clip for listening.
- **Whether a word was recognized correctly.** Names, numbers, places and
  terms are the usual errors in any transcript. Do not build a clip on a
  sentence that does not fit its context until someone has listened to it.
  Tell the owner where it is.
- **What the picture shows.** A visual claim needs a frame you looked at or a
  recorded scene description ([scenes.md](scenes.md)). Otherwise write
  "picture not checked".

## The cut sheet

Give the owner this with the Editor link. It carries what the plan file
cannot: the plan holds ranges only.

| # | Source | Speaker | In – Out | Length | Quote, first and last words | Why it is here | Listen |
|---|---|---|---|---|---|---|---|
| 1 | Interview B | Maria | 14:02.3 – 14:19.8 | 17.5 s | "We found the ledger … nobody had opened it." | Opens on the discovery, as asked | – |
| 2 | Interview A | Petro | 03:40.1 – 04:01.0 | 20.9 s | "The archive was closed … until that spring." | Context for the ledger | Name "Horodok" |
| 3 | Interview B | Maria | 22:10.6 – 22:31.4 | 20.8 s | "So when I read … that is the whole story." | Returns to B, closes the thought | Join after "read" |

Total 59.2 s, target 60 s.

- "Source" is the file name the owner knows, not the source ID. For equal
  names use the numbering Laicut shows: "Interview (1)", "Interview (2)".
- "Listen" names the exact thing to check. A dash means nothing is flagged.
- Under the table, one or two lines on what you left out and why, when the
  brief mentioned it.
- One line on how sure the evidence is: "All eleven boundaries fall in
  pauses; two words to check by ear: 'Horodok' at 03:52, 'fifty' at 14:10."
- Do not ask where the finished video will be made: it is made on this
  computer from the original ([deliver.md](deliver.md)).

## Cuts that look right on paper and fail by ear

- A clip that opens on "and", "but", "so", or on a pronoun whose referent
  you cut: "He told me that…".
- A clip that ends on an unfinished thought or on a rising "and then…".
- Soundbites with no context between them.
- An answer joined to a question it did not answer.
- Reordering inside one answer so that cause and effect change places.
- A paraphrase in the "Quote" column.
- Twenty short clips where five would do.
- Hitting the target length to the tenth of a second at the cost of a
  sentence's last word.
