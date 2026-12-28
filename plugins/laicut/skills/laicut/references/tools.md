# When Node.js or FFmpeg is missing

Every Laicut command needs Node.js 22 or later. Preparing a recording and
making the finished video also need FFmpeg with ffprobe, version 6 or later. A project that is already in
Laicut needs no FFmpeg. `laicut doctor` says what is there.

The programs are looked for in `~/.laicut/bin` first (on Windows
`%USERPROFILE%\.laicut\bin`), then where the system and its package managers
put programs.

## What to do

1. **Say it and ask.** In one or two plain sentences, in the owner's language:
   Laicut needs two free programs, Node.js and FFmpeg; you can install them
   into the folder `.laicut` in their home folder; say how big the download
   is, how much room it takes on the disk and where it comes from (below);
   nothing outside that folder changes. Ask:
   "Shall I?" `guidance.tell_owner` of `doctor`, and the `Next:` line of a
   failed command, have the sentence with the numbers.
2. **Wait for a yes.** No yes, no installation. A "yes" to something else in
   the same message does not count.
3. **Install.** When a Laicut command can start (only FFmpeg is missing):

   ```sh
   laicut install-tools
   ```

   When no command starts because Node.js is missing, run the script itself.
   It is in the `scripts` folder next to SKILL.md:

   ```sh
   sh "<folder of SKILL.md>/scripts/install-tools.sh" install
   ```

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "<folder of SKILL.md>\scripts\install-tools.ps1" install
   ```

   The download takes minutes, and a command is normally stopped after two.
   Run it with the longest time limit your host allows (10 minutes), or in
   the background, and wait for it. It prints what it did. If it was cut
   off, run it again.
4. **Run `laicut doctor`, then go on with the job** the owner asked for. Do not
   stop to report the installation as a result of its own.

| | Mac | Windows (trial) |
|---|---|---|
| Download | about 112 MB (124 MB on a Mac with an Intel processor) | about 210 MB |
| On the disk | about 257 MB (319 MB on an Intel Mac) | about 298 MB |
| Node.js from | nodejs.org | nodejs.org |
| FFmpeg from | ffmpeg.martin-riedl.de | github.com (the gyan.dev build of FFmpeg) |
| Goes into | `~/.laicut/bin` | `%USERPROFILE%\.laicut\bin` |

The script checks every download against a checksum written inside it, needs
no administrator password, and changes nothing outside `.laicut` in the home
folder: no `PATH`, no settings, nothing in the background. Never run it with
`sudo`. `install-tools.sh uninstall` (or `install-tools.ps1 uninstall`)
removes the programs again, and with them the kept pieces of the media
program (`~/.laicut/cache/media`), and keeps the sign-in.

If it fails, tell the owner what it printed, in one sentence, and offer the
other way below. If Windows refuses to run the script ("is not digitally
signed", "cannot be loaded"), the file carries the mark of a download from
the internet: say that plainly. Do not remove the mark, do not change the
execution policy, and never use `-ExecutionPolicy Bypass`. Do not try to download the programs yourself.

## The other way: a package manager

For an owner who already uses one and prefers it. Ask before you run it.

- Mac, Homebrew: `brew install node ffmpeg` (only `ffmpeg` when commands
  already start).
- Windows, winget: `winget install OpenJS.NodeJS.LTS` and
  `winget install Gyan.FFmpeg`. **Claude has to be closed and opened again
  after it**, otherwise it does not see the new programs. Say so to the owner.
- Linux: there is no installer script for Linux. FFmpeg comes from the
  package manager (`sudo apt install ffmpeg`). Node.js has to be 22 or
  later, and the package manager of many systems is older: `apt` on Ubuntu
  24.04 gives Node.js 18, which does not start the plugin. What works: the
  archive for Linux from nodejs.org, unpacked into the home folder, with its
  `bin/node` linked as `~/.laicut/bin/node`; or the NodeSource packages; or
  a version manager the owner already uses. Check with `node --version`
  before you say it is done, and ask before each of these.

If the owner wants neither, the alternative for a recording is uploading the
full video on the Laicut website; start that only if they choose it.

## In Cowork

Nothing installed in Cowork stays, and the owner's own programs are not
visible there. See [cowork.md](cowork.md).
