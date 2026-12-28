# Working in Claude's Cowork

Cowork runs your commands in a small Linux machine, not on the owner's own computer.
Four things differ from a terminal: every command ends after about three
minutes, nothing keeps running between commands, only the folder the owner
connected is kept, and the programs installed on that computer, FFmpeg
included, are not there. The skill notices this and adapts its guidance. Your
part:

- **Work inside the connected folder.** Change into it in the same command,
  every time: `cd "/path/to/connected folder" && laicut COMMAND`. If no folder
  is connected, ask the owner to add the folder with their recordings. The
  login of this skill is kept in that folder, so use the same folder next time
  and the owner never signs in again.
- **Start every chat with `news`.** Nobody else tells you that a video has
  finished.
- **Give long commands the longest time limit your host allows** (180 seconds):
  `intake`, `resume`, `results`. When one is cut off, run it again; it
  continues with what is already done.
- **Wait in front, in short rounds.** Run the wait from `guidance.next`. It
  returns after two minutes. Run it again while work is left. Write to the owner
  after about 10 minutes, as you promised, or as soon as the result is here. End
  the turn earlier only after telling them to write to you later.
- **Temporary files may stay.** Deleting in the owner's folder is off by default.
  The skill works without it. Do not ask for permission to delete because of this
  skill.
- **When `doctor` says FFmpeg is missing here**, installing it on the owner's
  computer does not help: this machine cannot use it, and nothing installed
  here stays. Install nothing from Cowork. Say that preparing a recording from
  their computer works in Claude Code, or that they can upload the video on
  the Laicut website; a recording that is already in Laicut needs no FFmpeg
  (`projects`, then [existing-project.md](existing-project.md)).
- **When Laicut cannot be reached** (`The connection to Laicut was
  interrupted.` on the first command), this machine may not be allowed to
  reach `api.laicut.com`. Tell the owner; the network settings of Cowork are
  theirs to change.
- **Not here:** lists of scenes and a render on the owner's computer need
  FFmpeg 6 or later and the originals, which this machine may not have;
  `doctor` shows `sound_and_previews_only`. Do that part in Claude Code. The
  keys of the projects are kept in the connected folder here, with the login.
