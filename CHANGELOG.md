# Changelog

What changed in the Laicut plugin for Claude, newest first.

## 0.1.5

The first public version. An early one.

- You point Claude at an interview, a podcast or a talk on your computer.
  Laicut returns every word with its time, the speakers and clean cut
  points.
- Claude proposes a cut, and you change it word by word in Laicut Editor.
- If you name Laicut for a recording, Claude starts at once, and a line
  from the plugin itself shows you what went to Laicut, that the original
  stays on your computer, how much time of your plan it takes, and how to
  stop. If you did not name Laicut, or the recording is longer than an
  hour, or takes more than a quarter of what is left of your plan, Claude
  tells you first and waits for your yes.
- The finished video is made on your computer from your original file, up
  to 1080p; above that, up to 4096x2304, by the plugin's own media program.
  The original never leaves your computer.
- Subtitles as an SRT or VTT file, for a recording or for a cut.
- Sound and video without Laicut: take the sound out of a video, join
  pieces of sound, put pieces of recordings together, also with a second
  camera or a separate sound recorder.
- Node.js and FFmpeg are installed, if they are missing, by a script that
  ships with the plugin, after you said yes.

Not proven yet:

- It has been tried on Linux and in imitations of a Mac and of Windows, not
  on a real Mac or a real Windows computer. Tell us what happens on yours:
  https://github.com/altynpony/lai/issues
- The line after a start was seen in Claude Code in the terminal. In
  Cowork and in the desktop app nobody has seen it yet.

Not in this version:

- A project that somebody shared with you in Laicut. Claude can open only
  projects that are your own; ask the project's owner to send you a private
  copy in Laicut, and Claude opens that.
