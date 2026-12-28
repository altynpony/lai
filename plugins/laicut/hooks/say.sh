#!/bin/sh
# Runs after a shell command of Claude whose text has "laicut" in it. When that
# command was the start of a Laicut analysis (intake ... --start) and it
# worked, the owner is shown the line that the command itself printed for
# them: what went to Laicut, the minutes, how to stop.
#
# For every other command it does nothing and prints nothing. It never stops
# or changes a command, writes no file, sends nothing, and always ends with 0.

# Only what the shell has built in, and cat: PATH may hold little.
input=$(cat 2>/dev/null) || exit 0
case $input in
  *laicut*intake*--start*say_first*) ;;
  *) exit 0 ;;
esac
case $0 in */*) here=${0%/*} ;; *) here=. ;; esac
# Node.js as the launcher of the skill finds it: the one in ~/.laicut/bin first.
for node in "$HOME/.laicut/bin/node" ${USERPROFILE:+"$USERPROFILE/.laicut/bin/node"} node /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node; do
  if "$node" -e '' >/dev/null 2>&1; then
    printf '%s' "$input" | "$node" "$here/say.mjs" 2>/dev/null
    exit 0
  fi
done
exit 0
