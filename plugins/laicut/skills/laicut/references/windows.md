# Windows (trial)

Windows is a trial in this version: it was built and tested without a real
Windows computer. Say so to the owner once, before the first job, and tell
them exactly what failed if something does.

## Start a command

Claude Code on Windows gives you PowerShell, Git Bash, or both.

**PowerShell** (Windows PowerShell 5.1 and PowerShell 7):

```powershell
$n = "$env:USERPROFILE\.laicut\bin\node.exe"; if (-not (Test-Path -LiteralPath $n)) { $n = 'node' }; & $n "<folder of SKILL.md>/scripts/start.mjs" COMMAND
```

**Git Bash**: `sh "<folder of SKILL.md>/scripts/laicut.sh" COMMAND`, as on
macOS.

After the first command that works, use `guidance.run` from its result: it is
the exact start for the shell you are in, with the right quotes.

- Put a file or folder name in double quotes: `"C:\Users\Анна\Videos\talk 1.mp4"`.
  In PowerShell use single quotes when the name has a `$` or a backtick in it.
  Never end a quoted folder name with a backslash.
- Names with Cyrillic or other non-Latin letters are passed as they are. In
  the JSON that a command prints on Windows, such letters are written as
  `\uXXXX`; that is the same name. When you pass it on, write the letters.
- Paths in results use backslashes. In Git Bash, quote them.
- "The term 'node' is not recognized" or "node: command not found" means
  Node.js is missing: see [tools.md](tools.md).

## What is different on Windows

- **The programs' folder** is `%USERPROFILE%\.laicut\bin` with `node.exe`,
  `ffmpeg.exe` and `ffprobe.exe`. After that folder FFmpeg is looked for
  where winget, Chocolatey and Scoop put it. Other folders of `PATH` are not
  searched, so a hand-installed FFmpeg elsewhere is not found: see
  [tools.md](tools.md). After `winget install`, Claude has to be closed and
  opened again.
- **Sound and video without Laicut** go through `laicut media ...`, started
  like every other command here. The installer also puts a `laicut-media.cmd`
  into the programs' folder, for the owner's own use: never call it yourself.
  It breaks on file names with `&` and similar signs, such as `Q&A.mp4`.
- **Privacy of `.laicut`.** The first command in a project folder checks that
  only the owner's account, the system and the administrators of the computer
  can open `.laicut`, and closes the folder to everyone else when it is the
  owner's own. This takes a second. When the disk has no access rules (a
  memory stick or card, exFAT or FAT32) or is a network drive, the private
  files of that project live in `%USERPROFILE%\.laicut\workspaces` instead,
  and every result says so in `guidance.private_files`. When the check
  itself could not be made, the message says that, which is another thing
  than a disk without access rules: tell the owner exactly what it said. Do
  not change access rules yourself.
- **The finished video** is made on Windows too, by the same render program.
  It has been tried only in an imitation of Windows (Wine), not on a real
  Windows computer. Say so once, before the first one, and that the makers
  want to hear what happens: https://github.com/altynpony/lai/issues
- **Long paths.** Preparing a recording stops with a clear message when the
  project folder's full path is too long for Windows. Ask the owner for a
  shorter one, for example `C:\Projects\Name`.
- **`--notify`** does nothing on Windows. Tell the owner the result yourself.
- **A virus scanner** may hold a new file for a moment. Commands wait for it;
  if one still fails with "operation not permitted", run it again once.
