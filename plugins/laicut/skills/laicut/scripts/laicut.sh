#!/bin/sh
# Starts a Laicut command with a Node.js that can run it: the one in
# ~/.laicut/bin when it is there, otherwise Node.js 22 or later from this
# computer. Run it from the owner's project folder:
#
#   sh "/path/to/skills/laicut/scripts/laicut.sh" COMMAND [ARGUMENTS]
#
# On Windows this is the way in from Git Bash. PowerShell starts start.mjs.

# Only what the shell has built in is used here: PATH may hold nothing yet.
case $0 in */*) here=${0%/*} ;; *) here=. ;; esac
here=$(CDPATH= cd -- "$here" && pwd -P) || exit 1

for node in "$HOME/.laicut/bin/node" ${USERPROFILE:+"$USERPROFILE/.laicut/bin/node"} node /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node; do
  if "$node" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' >/dev/null 2>&1; then
    exec "$node" "$here/laicut.mjs" "$@"
  fi
done

echo 'Laicut: Node.js 22 or later was not found on this computer, so no Laicut command can run yet.' >&2
ask='Next: Tell the owner in one or two plain sentences that Laicut needs two free programs, Node.js and FFmpeg, and that you can install them into the folder .laicut in their home folder:'
after='Nothing outside that folder changes. Ask for a yes. Only after the yes, run this with the longest time limit your host allows (10 minutes) or in the background, because the download takes minutes; then run the same command again:'
if [ "${OS:-}" = Windows_NT ]; then
  echo "$ask" 'a download of about 210 MB from nodejs.org and github.com (the gyan.dev build of FFmpeg).' "$after" >&2
  echo "  powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File \"$here/install-tools.ps1\" install" >&2
  echo 'The other way, if they already use winget: "winget install OpenJS.NodeJS.LTS" and "winget install Gyan.FFmpeg"; Claude has to be closed and opened again after it.' >&2
elif [ -x /usr/bin/sw_vers ]; then
  echo "$ask" 'a download of about 112 MB (124 MB on a Mac with an Intel processor) from nodejs.org and ffmpeg.martin-riedl.de, about 257 MB (319 MB on an Intel Mac) on the disk.' "$after" >&2
  echo "  sh \"$here/install-tools.sh\" install" >&2
  echo 'The other way, if they already use Homebrew: "brew install node ffmpeg".' >&2
else
  echo 'Next: Tell the owner that Node.js 22 or later and FFmpeg are missing, and ask whether you may install them with the package manager of this system. Then run the same command again.' >&2
fi
exit 1
