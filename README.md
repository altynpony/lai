<img src="assets/laicut-icon.png" alt="Laicut" width="96" height="96">

# lai
Evidence layer for agentic video production

This is the Laicut plugin for Claude, for people who edit video and do not
program. You point Claude at an interview, a podcast or a talk on your
computer. Laicut returns every word with its time, the speakers and clean cut
points. On that, you and Claude choose and cut; you change the cut word by
word in Laicut Editor. The finished video is then made on your computer from
your original file. The original itself never leaves your computer.

This is an early version, 0.1.5, the first public one. It has been tried on
Linux and in imitations of a Mac and of Windows, not yet on a real Mac or a
real Windows computer.

Everything below is the short version. The plugin's own
[README](plugins/laicut/README.md) has each point in full.

## Install

You need a Laicut account (www.laicut.com) and Claude Code, in the terminal
or in the **Code** tab of the Claude desktop app.

1. In Claude, open **Plugins** (claude.ai/customize/plugins; in the desktop
   app: **Customize**, then **Plugins**).
2. **Add**, then **Add marketplace**, and enter `altynpony/lai`.
3. Choose **Laicut** in the list and select **Add**.

In Claude Code you can also add it from the command line:
`/plugin marketplace add altynpony/lai`, then `/plugin install laicut@laicut`.

In the Code tab of the desktop app choose **Local**, not **Cloud**: the plugin
works with files on your computer.

Then open Claude Code in the folder with your recordings and say what you
want, for example: "Transcribe ~/Videos/interview.mov with Laicut and propose
a five-minute cut." Claude asks you which language is spoken in the
recording and whether one person speaks or several. With the first cut it
offers you the finished video at once, where your computer can make it.

The plugin needs two free programs, Node.js and FFmpeg. If one is missing,
Claude tells you what it would install and asks. It asks for no administrator
password and writes only inside `.laicut` in your home folder.

## Where it works

| | |
|---|---|
| Claude Code on Linux | Everything, the finished video included. |
| Claude Code on a Mac or on Windows | A trial. Everything, the finished video included, but it has been tried only on Linux and in an imitation of a Mac and of Windows, not yet on a real Mac or a real Windows computer. We want to hear what happens on yours: https://github.com/altynpony/lai/issues |
| Cowork | Projects that are already in Laicut. No finished video there. |
| Chat on claude.ai and in the mobile app | Not usable: the plugin has to run commands on a computer. |

## What leaves your computer, and what never does

Sent, always to your own Laicut account:

- the sound track of each recording you name;
- for a video, a small copy of the picture;
- about each file: its name, the size, length and checksums of the prepared
  sound;
- what you tell Claude for the job, and the cuts Claude proposes;
- only when you ask for picture work: still frames from the video and
  Claude's descriptions of the scenes.

What is not sent: the original files, the folders and paths on your computer,
and the finished video.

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
after a shell command of Claude whose text has "laicut" in it. It shows you
the line, keeps nothing and sends nothing; for every other command it does
nothing. It was seen in Claude Code in the terminal. In Cowork and in the
desktop app nobody has seen it yet, so do not count on it there: ask Claude
"what did you send to Laicut, and what did it take?" and it answers from its
notes.

The complete list, the two hosts the plugin talks to, and what is stored
where are in the plugin's README:
[what leaves your computer](plugins/laicut/README.md#what-leaves-your-computer),
[what is stored, and where](plugins/laicut/README.md#what-is-stored-and-where).

## What it costs

| | |
|---|---|
| The plugin | Free. |
| Transcription | Uses the time of your Laicut plan. If you name Laicut for a recording, Claude starts at once and a line shows you how much it takes; otherwise it tells you first and waits for your yes. The time is taken only when the upload has finished. Claude warns you before the same recording is paid for twice. |
| The finished video | Made on your computer, from your original files, free. |
| Subtitles | Subtitles of a whole recording send nothing and cost nothing. |
| Sound and video without Laicut | Works on your computer only: nothing is sent anywhere, and you need no Laicut account for it. |
| An MP4 exported by Laicut itself | Only for a project that holds the full video, uploaded on the Laicut website by you; Laicut exports the MP4 on your plan. |

## What it cannot do

- Open a project that somebody shared with you in Laicut. Claude can open
  only projects that are your own. Either the project's owner works on it
  from their own Claude, or you ask them to send you a private copy in
  Laicut: that copy is a project of your own, and Claude opens it.
- Download a video from a link. Save the file to your computer first, or
  upload it on the Laicut website.
- Write to you by itself when Laicut finishes while the chat is closed. It
  tells you at the start of the next chat in that folder.
- Make a finished video here from other kinds of file (MKV, WebM, AVI) or
  other kinds of video (VP9, AV1, MPEG-4 Part 2 and others).
- Make a finished video above 1080p from Laicut's own cut. If you film in 4K
  and want the cut in 4K, say so: the plugin's own media program then puts
  the same ranges together, up to 4096x2304, and you listen to every join
  before you publish the file.
- Titles, graphics, color or music.

[The finished video](plugins/laicut/README.md#the-finished-video) says which
recordings are cut as they are and which need one more step (uneven frame
times, a track that starts late, HDR).

## Update, sign out, remove

Update, in Claude Code: `claude plugin marketplace update laicut`, then
`claude plugin update laicut@laicut`. Your sign-in and your projects are not
touched by an update. What changed is in the [changelog](CHANGELOG.md).

To end the access from this computer, tell Claude "sign out of Laicut".
**Sign my agents out** on https://www.laicut.com/skill-intakes ends it
everywhere.

Remove: `claude plugin uninstall laicut@laicut`, or remove it under
**Plugins**. To remove what it kept as well, delete the folder `.laicut` in
your home folder and the `.laicut` folders in your projects.

## Whom to write to

- Something does not work, or you tried it on a Mac or on Windows:
  https://github.com/altynpony/lai/issues. Do not attach recordings,
  transcripts or anything from a `.laicut` folder.
- A security problem: privately, as [SECURITY.md](SECURITY.md) says.
- Your account, your plan or the Editor: the Laicut team, through
  https://www.laicut.com.

Agents and developers: [AGENTS.md](AGENTS.md).

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE). The Laicut service,
the Laicut name and the Laicut logo are not covered by it.
