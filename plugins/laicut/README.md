# Laicut for Claude

**Laicut is the evidence layer for agentic video production.**

This is an early version, the first public one: version 0.1.5, built from the
public Laicut skill 0.8.1.

You point Claude at an interview, a podcast or a talk on your computer. Claude
pulls out the sound track, makes a small copy of the picture and brings both
to Laicut. Laicut returns every word with its time, the speakers and clean cut
points. On that, you and Claude choose and cut; you change the cut word by
word in Laicut Editor. The finished video is then made on your computer from
your original file ([where that works](#where-it-works)). The original
itself never leaves your computer.

You need a Laicut account (www.laicut.com). Transcription uses the time of
your Laicut plan. If you name Laicut for a recording, Claude starts at once
and a line shows you how much it takes; otherwise it tells you first and
waits for your yes ([the rule](#what-leaves-your-computer)).

## Install

**From the marketplace (the main way)**

1. In Claude, open **Plugins** (claude.ai/customize/plugins; in the desktop
   app: **Customize**, then **Plugins**).
2. **Add**, then **Add marketplace**, and enter `altynpony/lai`.
3. Choose **Laicut** in the list and select **Add**.

**From a file**

1. Open **Plugins** as above.
2. **Add**, then **Upload plugin**, and choose `laicut-plugin.zip`.

Either way the plugin is recorded on your Claude account. To use it in Claude
Code, be signed in there to the **same Claude account**, then start Claude
Code again or run `/reload-plugins`. In Claude Code you can also add it from
the command line: `/plugin marketplace add altynpony/lai`, then
`/plugin install laicut@laicut`.
A plugin installed that way stays in Claude Code and is not added to your
account.

In the Code tab of the desktop app, let Claude run on your computer: where
the app asks where Claude runs (the **Runs on** menu, or the environment
selector under the prompt box), choose **Local**, not **Cloud**. The plugin
works with the files on your computer, and a cloud session cannot see them.

Then say what you want, for example: "Transcribe ~/Videos/interview.mov with
Laicut and propose a five-minute cut."

Claude Code asks before it runs a program for the first time. The commands
of this plugin all end in `laicut.sh` (on Windows, `start.mjs`): that is the
plugin's own launcher, and every step of the work goes through it, about
fifteen times for one video. If you trust the plugin, you can choose "Yes,
and don't ask again" for it; if you would rather see each step, keep
answering.

## Where it works

| | |
|---|---|
| Claude Code on Linux | Everything, the finished video included. |
| Claude Code on a Mac or on Windows | A trial. Everything, the finished video included, but it has been tried only on Linux and in an imitation of a Mac and of Windows, not yet on a real Mac or a real Windows computer. We want to hear what happens on yours: https://github.com/altynpony/lai/issues |
| Cowork | Projects that are already in Laicut. A recording from your computer only when that Cowork machine has FFmpeg. No finished video there. Cowork forgets its home folder, so there the sign-in and the access keys are kept in the project folder, in `.laicut/`: do not hand that folder to anybody else. |
| Chat on claude.ai and in the mobile app | Not usable: the plugin has to run commands on a computer. |

Claude checks this on your computer (`doctor` reports it as `finished_video`)
and tells you before anything is sent when the finished video cannot be made
there.

## What it needs on your computer

Two free programs: Node.js (22 or later) and FFmpeg (6 or later). Claude
checks for them first.

If one is missing, Claude tells you what it would install and asks. After
your yes it runs a script that ships with this plugin (`install-tools.sh` on
a Mac, `install-tools.ps1` on Windows). The script downloads Node.js from
nodejs.org. FFmpeg comes from ffmpeg.martin-riedl.de on a Mac; on Windows
it is the gyan.dev build, downloaded from github.com. The script
checks each download against a checksum
written in the script, and puts the programs into `.laicut/bin` in your home
folder, and its own notes and licence texts into `.laicut/helper` next to
it. On a Mac that is a download of about 112 MB (124 MB on a Mac with an Intel processor) and
about 257 MB (319 MB on an Intel Mac) on the disk; on Windows a download of
about 210 MB and about 298 MB on the disk. With them it
puts a copy of the media program of this plugin there, as the command
`laicut-media` in `.laicut/bin`, for use outside Claude. It asks for no
administrator password and writes only inside `.laicut` in your home folder. You can read the script before
you say yes. There is no such script for Linux: there FFmpeg comes from the
package manager, and Node.js 22 or later from nodejs.org when the package
manager's is older (Ubuntu 24.04 gives Node.js 18, which is too old).

If you already use Homebrew (`brew install node ffmpeg`) or winget
(`winget install OpenJS.NodeJS.LTS`, `winget install Gyan.FFmpeg`), that
works as well. After winget, close Claude and open it again.

Files Laicut takes: `.mp4 .mov .m4v .mkv .webm` (video) and
`.m4a .wav .mp3 .flac .ogg .opus` (sound).

## The finished video

It is made on your computer, from your original files, free. Claude does not
ask you where. For that:

- the originals must be on this computer when the video is made. They are
  read where they lie: a large original is not copied, and its checksum is
  taken once and remembered. On a disk that keeps no trustworthy time of
  change (some external and network drives) it is read whole at every
  render instead, which takes as long as reading the file once; the render
  says so;
- an original is a MOV or MP4 file with one picture track: H.264, HEVC,
  ProRes or DNxHD/DNxHR video, with AAC, PCM, ALAC or MP3 sound, from 1 to
  240 frames a second, up to 24 hours long. When it has several sound
  tracks, the first is used, as in the analysis;
- with a constant frame rate, and picture and sound that start together, it
  is cut as it is;
- the cut has at most 160 ranges;
- the finished video is up to 1080p, because Laicut's cuts go no higher.

**More than 1080p.** If you film in 4K and want the cut in 4K, say so. The
plugin's own media program then puts the same ranges of your originals
together, up to 4096x2304. The picture is the same cut; the sound joins are
made by that program and not by Laicut, so listen to every join before you
publish the file. Claude tells you this when it makes such a file.

Before the finished video gets its name, the render program compares its
length, picture and sound with the plan, and at up to 8 places a small
picture and a short stretch of sound with the original. That is a check
against black, silence and the wrong picture, not a viewing: watch the
video before you publish it.

Beside each finished video the plugin keeps a small file, `NAME.cut.json`:
where each piece of your recordings stands in the video. Subtitles of the
video take their times from it. It holds times and the names `src_0`,
`src_1`; nothing of the content.

Three kinds of recording need one more step, and Claude tells you which,
why, and how much free room it takes, before anything starts:

- **uneven frame times** (many phone videos and screen recordings) and **a
  track that starts late**: the render first makes a private working copy of
  that whole recording in H.264, at a constant frame rate. It takes time and
  room in the temporary folder, and is removed when the render ends. If the
  room is not there, the render says so and makes nothing;
- **HDR video** (HLG or PQ): the same working copy, brought down to ordinary
  video (SDR, BT.709) with the bright parts compressed. The finished video is
  ordinary video, so on an HDR screen it looks different from the original.

A video filmed upright on a phone, which the file stores lying with a note
to turn it, is cut as it is shown: upright.

What cannot be rendered here: other kinds of file (MKV, WebM, AVI), other
kinds of video (VP9, AV1, MPEG-4 Part 2 and others), and a file with more
than one picture track. Claude looks at each video before anything is sent
(a look of a second or two; the strict check is made at the render) and
tells you then, with the reason, if it cannot be made into a finished video
here.

The video is encoded by your computer's own encoder when a short trial shows
that it works (VideoToolbox on a Mac; NVENC, Quick Sync or AMF on other
computers), and otherwise by x264.

A recording without a picture has no finished video: its finished product
is a WAV, exported in Laicut Editor (Export, Audio · WAV) or made on your
computer.

Laicut itself exports an MP4 only for a project that holds the full video. A
project that this plugin brought in holds the sound and a small copy of the
picture; its Export window offers a WAV and **Render on my computer**. So if
your computer is weak or short of space, or the file does not fit the limits
above, the other way has to be chosen at the start: upload the full video on
the Laicut website yourself, and tell Claude; it finds that project and works
with it, and Laicut exports the MP4 on your plan. A large file needs time and
enough storage on your plan.

## Subtitles

Ask for subtitles of a recording, or of a cut. Claude writes an SRT or VTT
file next to your project from the words and times that Laicut found: at
most two lines of about 42 characters, broken at pauses and at the sense.
For a cut the times are those of the finished video: Laicut lengthens each
piece a little when it joins them, so the times are taken from the cut as
Laicut compiled it, or from the finished file, not added up from the list
of pieces. Claude tells you which words Laicut was unsure of, so that you
can listen to them; correct a name once and it is kept in the results
folder (`subtitle-fixes.json`) and used in every later version. Where two
people talk at once, the captions follow one another; Claude names those
places. Subtitles of a whole recording send nothing and cost nothing; for
a cut that is not rendered yet, the plugin asks Laicut for the compiled
cut, which costs nothing.

## Sound and video without Laicut

The plugin also carries a small program for jobs that need no analysis: take
the sound out of a video, join pieces of sound, or put pieces of your
recordings together into one MP4 or WAV, also with a second camera or a
separate sound recorder (it finds by the sound how far apart they were
started). Ask Claude in plain words ("take the sound out of
this video"). It works on your computer only: nothing is sent anywhere, and
you need no Laicut account for it. Your recordings are only read.

So that a changed cut is ready quickly, this program keeps encoded pieces
of your recordings in `~/.laicut/cache/media`, a folder that only your
account can read. They are removed after 14 days without use, and the
folder is kept under 10 GB. To remove them now, tell Claude "clear the
media cache", or delete that folder. A video larger than 1080p is made by
this program too, so its pieces are kept the same way.

## What leaves your computer

If you name Laicut for a recording, or a skill of your own does, that is
your order: Claude starts at once, without asking again. Right after the
start a line shows you what went to Laicut, that the original stays on your
computer, how much time of your plan it takes, and how to stop; the time is
taken only when the upload has finished. If you did not name Laicut, Claude
tells you all that first and waits for your yes. It also asks and waits,
whoever named Laicut, when the recording is longer than an hour, or takes
more than a quarter of what is left of your plan.

That line comes from the plugin itself, not from Claude: the plugin has one
hook (`hooks/`), a small program that Claude Code runs on your computer
after a shell command of Claude whose text has "laicut" in it. It looks
only at whether the command was the start of a Laicut analysis and at what
that command answered, shows you the line, keeps nothing and sends
nothing; for every other command it does nothing. The line is in English,
Russian, Belarusian, Ukrainian, Polish, German, French or Spanish, as
Claude says which language you speak, and in English otherwise. It was
seen in Claude Code in the terminal. In Cowork and in the desktop app
nobody has seen it yet, so do not count on it there: ask Claude "what did
you send to Laicut, and what did it take?" and it answers from its notes.

For its work the plugin talks to two hosts and to no other:

- `api.laicut.com`, the Laicut service;
- the storage that Laicut names for each upload, a host of the form
  `<account>.r2.cloudflarestorage.com` (Cloudflare R2). Only the sound goes
  there. Everything else, the small copy of the picture included, goes to
  `api.laicut.com`.

Apart from that, only if you say yes to installing Node.js and FFmpeg: the
install script downloads Node.js from `nodejs.org`, and FFmpeg from
`ffmpeg.martin-riedl.de` (Mac) or `github.com` (Windows). Nothing of
yours is sent there.

What is sent, always to your own Laicut account:

- **the sound track** of each recording you name, as a file prepared on your
  computer;
- for a video, **a small copy of the picture** (a preview);
- **about each file:** its name, the size, length and checksums of the
  prepared sound;
- **the project's title** (the name of the first recording unless you give
  another);
- **what you tell Claude for the job:** the language, one speaker or several,
  names and terms to recognise, whether to mark hesitations, and your
  request for the edit when Claude passes it on (it tells you when it does);
- **search text**, when Claude looks for a project by name;
- **the cuts Claude proposes** (which passages of which recording, in what
  order, with a title), and requests to correct a transcript, with
  their settings;
- **for the finished video:** the checksums and technical measurements of the
  originals used (frame rate, size, length), so that Laicut can return the
  exact cutting instructions; and, when the video is made, the checksum and
  the size of the finished file, so that Laicut can show it as done;
- **only when you ask for picture work:** still frames from the video and
  Claude's descriptions of the scenes;
- **for the sign-in:** a code made on your computer, which you confirm in
  your browser. Your password never passes through Claude or this plugin.

What is not sent: the original files, the folders and paths on your computer,
and the finished video.

Claude itself reads the transcripts, and frames if you ask for picture work,
in order to work with them. That is a transfer to Claude, under your Claude
account's terms.

## What is stored, and where

On your computer:

- in your project folder, `.laicut/`: the prepared sound, the small copy of
  the picture, scene lists and frames, records of what was sent, and where
  your originals are, and the cuts as they were sent. It is kept out of Git
  by a file of its own inside it;
- if the project folder is on a disk that cannot keep files to you alone (an
  external drive in exFAT or FAT, a network drive), the same things are kept
  in `~/.laicut/workspaces/` instead, and Claude tells you. A small file,
  `.laicut-workspace`, in the project folder then holds the id of that
  place; it is not a secret, and with it the folder or the drive can be
  renamed. If the project folder is the top folder of a Git repository, the
  plugin adds one line, `/.laicut-workspace`, to the end of that copy's
  `.git/info/exclude`, so that Git does not offer the file for a commit. It
  only adds that line: the file is not rewritten, and nothing is written
  through a link. In a subfolder of a repository, a worktree or a submodule
  it adds nothing; there you may want to ignore the file yourself;
- in your home folder, `~/.laicut/`: the sign-in (`login`), the access keys
  of your projects (`keys`; beside each key a note of how the access was
  made, and where the originals of that project were last seen on this
  computer, so that a second project folder finds them), a list of the recordings already analysed from
  this computer (`analysed`: a fingerprint of each original, its project and
  folder, the date), so that Claude can warn you before the same recording is
  paid for twice, a list of originals whose checksum was already taken for
  a render (`proofs/originals.json`: a fingerprint of the file's path, its
  size and times and its checksum, for at most 400 files; no names, nothing
  of the content), so that a large original is read whole only once, and
  the programs if the script installed them (`bin`, `helper`). The keys are not in the project folder, so copying a project
  folder to somebody else gives them no access. (Cowork is the exception:
  see the table above.);
- the results you ask for (transcripts, subtitles, a table of words), in the
  folder you choose.

In Laicut, in your account: what was sent, and what Laicut makes of it (the
transcript, the project, drafts and saved Scripts). You manage and delete it
on www.laicut.com.

To end the access from this computer, tell Claude "sign out of Laicut": it
ends the sign-in and deletes the keys on this computer. It leaves the
notes beside the keys, the
kept pieces of the media program (`cache`), the
list of analysed recordings, the remembered checksums (`proofs`), the
installed programs and everything in your project folders; to remove those
as well, delete the folder `.laicut` in your home folder and the `.laicut`
folders in your projects. After a new sign-in
Claude gets the access to your earlier recordings back without a new
analysis and without a new charge. **Sign my agents out** on
https://www.laicut.com/skill-intakes ends it everywhere.

Laicut keeps one connection per project. If you remove this computer's
access to a project on the website, or connect another computer to the
project, Laicut refuses this one, and the plugin cannot tell which of the
two happened. It does not take the access back by itself: Claude asks you
once whether to connect again. An access that you limited to some
recordings is not widened without your word either: when another recording
goes into such a project, Claude reaches the new one only, not the earlier
ones, until you say so. One thing works differently, and you should know
it: if you sign out of Laicut on this computer and sign in again, Claude
has the access to your projects again, also to one whose access you had
removed on the website, and nobody asks.

If Laicut cannot analyse a recording, it keeps that recording while a
Creator, Pro or Studio plan is active; with any other plan it removes it
three days after the failure, and a project in which nothing became ready
goes with it. Your original is on your computer and is not touched; Claude says so
and asks before it sends the recording again.

## Not in this version

- A project that somebody shared with you in Laicut. Claude can open only
  projects that are your own. Either the project's owner works on it from
  their own Claude, or you ask them to send you a private copy in Laicut:
  that copy is a project of your own, and Claude opens it.
- Downloading a video from a link. Save the file to your computer first, or
  upload it on the Laicut website.
- Claude does not write to you by itself when Laicut finishes while the chat
  is closed. It tells you at the start of the next chat in that folder.

## License

Apache-2.0. See `LICENSE` and `NOTICE`. Source: https://github.com/altynpony/lai
