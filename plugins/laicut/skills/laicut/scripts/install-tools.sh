#!/bin/sh
# What the Laicut helper installs on a Mac, and exactly which files.
# Every download is checked against the SHA-256 written here; a mismatch stops the installation.
HELPER_VERSION=0.1.0
MIN_MACOS=13.5
# Megabytes (millions of bytes, rounded up) of each download and of each program
# on disk, in the order: node, ffmpeg, ffprobe. The build checks them against the files.
DOWNLOAD_MB_arm64="54 29 29"
INSTALLED_MB_arm64="123 67 67"
DOWNLOAD_MB_x64="55 35 34"
INSTALLED_MB_x64="127 96 96"

# Node.js: official build from nodejs.org, signed by the Node.js Foundation.
# Sums are the ones nodejs.org publishes in SHASUMS256.txt for this version.
NODE_VERSION=24.24.0
NODE_URL_arm64=https://nodejs.org/dist/v24.24.0/node-v24.24.0-darwin-arm64.tar.gz
NODE_SHA_arm64=a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14
NODE_URL_x64=https://nodejs.org/dist/v24.24.0/node-v24.24.0-darwin-x64.tar.gz
NODE_SHA_x64=584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272

# FFmpeg and ffprobe: static release builds by Martin Riedl (ffmpeg.martin-riedl.de),
# signed with his Apple Developer ID. GPL version 3 or later (includes x264).
# Sums are the ones published next to each file (ffmpeg.zip.sha256, ffprobe.zip.sha256).
FFMPEG_VERSION=9.1
FFMPEG_URL_arm64=https://ffmpeg.martin-riedl.de/download/macos/arm64/1795207104_9.1/ffmpeg.zip
FFMPEG_SHA_arm64=1f66e9a690a7f1c9e60b012379f8869c11818d1797f45b21dbb2f2564ba61ae1
FFPROBE_URL_arm64=https://ffmpeg.martin-riedl.de/download/macos/arm64/1795207104_9.1/ffprobe.zip
FFPROBE_SHA_arm64=6ef2df5f575042923a28537ab37adf936f28bf3e7b85de23a1447ed447ec1dbd
FFMPEG_URL_x64=https://ffmpeg.martin-riedl.de/download/macos/amd64/1795212433_9.1/ffmpeg.zip
FFMPEG_SHA_x64=35b3d82cccc2c1d644d49d15f5e57eb913a08ef68f798042c90eecec62c51f1e
FFPROBE_URL_x64=https://ffmpeg.martin-riedl.de/download/macos/amd64/1795212433_9.1/ffprobe.zip
FFPROBE_SHA_x64=41ca7b7cba7992e33f1da3f1bf54db8ec103a4d387b1bfac3162062e8b1074ad

# SHA-256 of each program itself, as it lies in ~/.laicut/bin after unpacking. A
# program that already has this sum is the right one and is not downloaded again.
NODE_BIN_SHA_arm64=83f766c7d54f39f0f8f99bf6ae4364c1db505399c2fb270155d3d975d2789c37
FFMPEG_BIN_SHA_arm64=bc18dd239c4e699e080f0d92d3707004a160da54e12f8d4946e4145080143d40
FFPROBE_BIN_SHA_arm64=9f0f5582b5d59c26279309b71fa8d7e2cec23910a2dfb0212e6724f2e18a521d
NODE_BIN_SHA_x64=2e7ddcf69ddc3c213d7bf1e9d01cfa979e8b2d55473968f74c3f2f8d7de987b1
FFMPEG_BIN_SHA_x64=1d6e304464619a50c36dfc9a6a2f08bc124cef7f7901fa66158b9d5df1da9be2
FFPROBE_BIN_SHA_x64=08628babfba2b69c83f5071586d75207feb698594304e4bee0c5c134a258f1d1

# The media.mjs (and its FORMAT.md) this script installs when they lie next to it (see below).
MEDIA_SHA=e41a42f352437461ab19ff6a44fc7193f9fddfe3cf9a53f07fd5632267b55433
FORMAT_SHA=56e9eeeca22ff4205a25c3579b31f6549fc0f558bd6c80f435fdf9e47a38582b

# ---------------------------------------------------------------------------
# Laicut helper for macOS. Puts three tools where the Laicut plugin looks for
# them, for the current user only:
#
#   ~/.laicut/bin/node  ~/.laicut/bin/ffmpeg  ~/.laicut/bin/ffprobe
#   ~/.laicut/bin/helper.json      (what is installed)
#   ~/.laicut/helper/              (licence notices and this script)
#
# If the file media.mjs lies next to this script, and is the one this script
# expects, it is installed too, with a command that runs it:
#   ~/.laicut/bin/laicut-media  ->  node ~/.laicut/helper/media.mjs
#
# It needs no administrator password and must not be run with sudo. It does
# not change PATH, shell profiles, /usr/local or Homebrew, starts nothing in
# the background, and sends nothing: its only network use is downloading the
# files named above. It never reads, changes or removes ~/.laicut/login.
#
#   sh install-tools.sh install     download, check and install (or update)
#   sh install-tools.sh status      show what is installed
#   sh install-tools.sh uninstall   remove the tools, keep the Laicut login
# ---------------------------------------------------------------------------
set -eu
umask 077
PATH=/usr/bin:/bin:/usr/sbin:/sbin
export PATH
unset CDPATH
# This must be a file. Fed to sh through a pipe ("curl ... | sh") it would stop
# reading itself at the next line and do nothing.
if [ ! -f "$0" ] || ! grep -q 'Laicut helper for macOS' "$0" 2>/dev/null; then
  printf 'Laicut helper: this script cannot run from a pipe. Save it as a file, then run: sh install-tools.sh install\n' >&2
  exit 1
fi
# Nothing here may ever wait for the keyboard: every command reads from nowhere.
exec </dev/null

ROOT="${HOME:-}/.laicut"
BIN="$ROOT/bin"
HELPER="$ROOT/helper"
DOWNLOADS="$ROOT/.helper-downloads"
MEDIA_SHA=${MEDIA_SHA:-}
FORMAT_SHA=${FORMAT_SHA:-}
LOCK="$ROOT/.helper-lock"
WORK=
LOCKED=no

say() { printf '%s\n' "$*"; }
die() { printf 'Laicut helper: %s\n' "$*" >&2; exit 1; }
cleanup() {
  if [ -n "$WORK" ] && [ -d "$WORK" ] && [ ! -e "$WORK/KEPT.txt" ]; then rm -rf "${WORK:?}"; fi
  if [ "$LOCKED" = yes ]; then rm -rf "${LOCK:?}"; fi
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

check_user() {
  [ "$(uname -s)" = Darwin ] || die "this script is for macOS."
  [ "$(id -u)" -ne 0 ] || die "do not run this with sudo. It installs for one user and needs no administrator rights."
  [ -n "${HOME:-}" ] && [ -d "$HOME" ] || die "no home folder found."
}

mac_arch() {
  # sysctl tells the truth even when this shell runs translated by Rosetta.
  if [ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" = 1 ]; then echo arm64; return; fi
  case "$(uname -m)" in
    x86_64) echo x64 ;;
    arm64) echo arm64 ;;
    *) die "unsupported processor: $(uname -m)." ;;
  esac
}

check_macos() {
  have=$(sw_vers -productVersion)
  have_major=${have%%.*}
  rest=${have#*.}
  have_minor=${rest%%.*}
  case "$have_minor" in ''|*[!0-9]*) have_minor=0 ;; esac
  need_major=${MIN_MACOS%%.*}
  need_minor=${MIN_MACOS#*.}
  if [ "$have_major" -lt "$need_major" ] ||
     { [ "$have_major" -eq "$need_major" ] && [ "$have_minor" -lt "$need_minor" ]; }; then
    die "this Mac has macOS $have. The tools need macOS $MIN_MACOS or later. Nothing was installed."
  fi
}

# A folder only its owner can enter. An existing folder is kept, with whatever
# it holds; its access is only ever tightened.
private_dir() {
  if [ -L "$1" ]; then die "$1 is a link, not a folder. Nothing was changed."; fi
  if [ -e "$1" ] && [ ! -d "$1" ]; then die "$1 exists and is not a folder. Nothing was changed."; fi
  if [ ! -d "$1" ]; then mkdir -m 700 "$1"; fi
  # shellcheck disable=SC3067 # -O (owned by me) is in macOS sh, bash and dash
  [ -O "$1" ] || die "$1 belongs to another user. Nothing was changed."
  chmod u+rwx,go-rwx "$1"
}

sha256_of() {
  if command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | cut -d' ' -f1
  else openssl dgst -sha256 -r "$1" | cut -d' ' -f1
  fi
}

# Only one copy of this script works in ~/.laicut at a time. The lock is a
# folder holding the owner's process number. A lock whose owner is no longer
# running, or that is older than two hours, is left over from a copy that was
# killed, and is taken over.
take_lock() {
  private_dir "$ROOT"
  tries=0
  while ! mkdir "$LOCK" 2>/dev/null; do
    tries=$((tries + 1))
    [ "$tries" -le 8 ] || die "could not get hold of $LOCK (another copy seems to be starting or stopping). Try again in two minutes. Nothing was changed."
    # Only one newcomer at a time may look at a lock that might be dead, and
    # only that one may remove it: otherwise two could each remove the lock
    # the other has just taken.
    if ! mkdir "$LOCK.takeover" 2>/dev/null; then
      if [ -n "$(find "$LOCK.takeover" -maxdepth 0 -mmin +2 2>/dev/null)" ]; then rmdir "$LOCK.takeover" 2>/dev/null || true; fi
      sleep 1; continue
    fi
    owner=$(cat "$LOCK/pid" 2>/dev/null || true)
    dead=no
    case "$owner" in
      '') if [ -n "$(find "$LOCK" -maxdepth 0 -mmin +2 2>/dev/null)" ]; then dead=yes; fi ;; # else its owner is just starting
      *[!0-9]*) dead=yes ;;
      *) if ! kill -0 "$owner" 2>/dev/null || [ -n "$(find "$LOCK" -maxdepth 0 -mmin +120 2>/dev/null)" ]; then dead=yes; fi ;;
    esac
    if [ "$dead" = yes ]; then
      # Still the same lock? (Its owner may have finished meanwhile and another taken it.)
      if [ "$(cat "$LOCK/pid" 2>/dev/null || true)" = "$owner" ]; then rm -rf "${LOCK:?}"; fi
      rmdir "$LOCK.takeover" 2>/dev/null || true
      continue
    fi
    rmdir "$LOCK.takeover" 2>/dev/null || true
    if [ -z "$owner" ]; then sleep 2; continue; fi
    die "another copy of the Laicut helper is working right now (process $owner). Let it finish, then run this again. Nothing was changed."
  done
  LOCKED=yes
  echo "$$" > "$LOCK/pid"
}

free_mb() { # free megabytes on the disk that holds $1
  df -Pk "$1" 2>/dev/null | awk 'NR == 2 { printf "%d", $4 / 1000 }'
}

need_space() { # megabytes needed, folder
  have=$(free_mb "$2")
  case "$have" in ''|*[!0-9]*) return 0 ;; esac # cannot tell: go on, later steps still fail cleanly
  if [ "$have" -lt "$1" ]; then
    die "not enough free disk space: this needs about $1 MB and the disk has $have MB free. Nothing was installed."
  fi
}

download() { # url, file. Gives up on a server that stops answering; continues a partial file.
  # -q first: the person's own ~/.curlrc is not read
  curl -q --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
    --connect-timeout 20 --speed-limit 1000 --speed-time 30 --retry 2 --retry-delay 2 \
    --continue-at - --output "$2" "$1" 2> "$DOWNLOADS/.curl-says"
}

# What was kept from an earlier run can only be thrown away when the server says
# it cannot be continued (it has no such part of the file, or cannot send parts
# at all), never because the network failed once more.
cannot_continue() { # curl's exit code
  case "$1" in
    33|36) return 0 ;;
    22) grep -q ' 416' "$DOWNLOADS/.curl-says" 2>/dev/null ;;
    *) return 1 ;;
  esac
}

download_failed() { # url, curl's exit code, the partial file
  # curl's own reason: its last line that starts "curl: (" (after it may come advice, which is not the reason)
  why=$(grep '^curl: (' "$DOWNLOADS/.curl-says" 2>/dev/null | tail -n 1 || true)
  [ -n "$why" ] || why=$(tail -n 1 "$DOWNLOADS/.curl-says" 2>/dev/null || true)
  why=${why:-curl error $2}
  kept=
  if [ -s "$3" ]; then kept=" What was downloaded so far is kept: run this again to continue."; fi
  case "$2" in
    23) die "could not save the download of $1: the disk is probably full. Nothing was installed. What was downloaded before is kept in $DOWNLOADS; delete that folder if you need the space back." ;;
    22) case "$why" in *" 404"*) die "the file is no longer at $1 (the server answered 404, not found). Nothing was installed. Running this again will not help: a newer Laicut helper is needed." ;; esac
        die "the server refused to give $1 ($why). Nothing was installed.$kept" ;;
    35) die "the secure connection for $1 was cut while it was being set up ($why). That is often a passing fault: run this again. If it keeps happening, a proxy or a security program on this network may be in the way. Nothing was installed.$kept" ;;
    51|53|54|58|59|60|77|83|90|91) die "the secure connection for $1 was refused ($why). That usually means a proxy or a security program on this network inspects connections. Nothing was installed. Running this again on the same network will not help." ;;
    6|7) die "could not reach the server of $1 ($why). Is this Mac connected to the internet? Nothing was installed.$kept" ;;
    28) die "could not download $1: the server stopped answering ($why). Nothing was installed.$kept" ;;
    *) die "could not download $1 ($why). Nothing was installed.$kept" ;;
  esac
}

# fetch URL SHA256: leaves the checked file at $DOWNLOADS/SHA256.
# A file that was already downloaded and still checks out is used again; a
# download that was cut off is continued. Either way the SHA-256 decides.
fetch() {
  file="$DOWNLOADS/$2"
  part="$file.part"
  if [ -L "$file" ] || [ -d "$file" ]; then rm -rf "${file:?}"; fi
  if [ -L "$part" ] || [ -d "$part" ]; then rm -rf "${part:?}"; fi
  if [ -f "$file" ]; then
    if [ "$(sha256_of "$file")" = "$2" ]; then say "  already downloaded, checksum matches: $1"; return 0; fi
    rm -f "${file:?}"
  fi
  continued=no
  if [ -s "$part" ]; then
    if [ "$(sha256_of "$part")" = "$2" ]; then
      mv -f "$part" "$file"; say "  already downloaded, checksum matches: $1"; return 0
    fi
    continued=yes
    say "  continuing the download of $1"
  else
    say "  downloading $1"
  fi
  rc=0
  download "$1" "$part" || rc=$?
  if [ "$rc" -ne 0 ] && [ "$continued" = yes ] && cannot_continue "$rc"; then
    say "  the server cannot continue it; downloading it from the start"
    rm -f "${part:?}"; continued=no; rc=0
    download "$1" "$part" || rc=$?
  fi
  [ "$rc" -eq 0 ] || download_failed "$1" "$rc" "$part"
  got=$(sha256_of "$part")
  if [ "$got" != "$2" ] && [ "$continued" = yes ]; then
    say "  the continued file does not check out; downloading it from the start"
    rm -f "${part:?}"; rc=0
    download "$1" "$part" || rc=$?
    [ "$rc" -eq 0 ] || download_failed "$1" "$rc" "$part"
    got=$(sha256_of "$part")
  fi
  if [ "$got" != "$2" ]; then
    rm -f "${part:?}"
    printf 'Laicut helper: a downloaded file is not the one this script expects. Nothing was installed.\n' >&2
    printf '  file:             %s\n  expected SHA-256: %s\n  received SHA-256: %s\n' "$1" "$2" "$got" >&2
    exit 1
  fi
  mv -f "$part" "$file"
  say "  checksum matches"
}

# Needs the lock: with it, any work folder still lying around belongs to nobody.
# One that holds earlier files which could not be put back is never removed here.
new_work() {
  for old in "$ROOT"/.helper-tmp.*; do
    if [ -d "$old" ] && [ ! -L "$old" ] && [ ! -e "$old/KEPT.txt" ]; then rm -rf "${old:?}"; fi
  done
  WORK=$(mktemp -d "$ROOT/.helper-tmp.XXXXXX")
  mkdir "$WORK/stage" "$WORK/licenses"
}

unpack_failed() { # what
  die "could not unpack $1 (is the disk full?). Nothing was installed."
}

# The file a tool will be run from: the freshly unpacked one, or, when the one
# already installed was the right one, that.
tool_file() {
  if [ -f "$WORK/stage/$1" ]; then printf '%s\n' "$WORK/stage/$1"; else printf '%s\n' "$BIN/$1"; fi
}

# Run each tool once before anything is replaced.
self_test() {
  for tool in node ffmpeg ffprobe; do
    file=$(tool_file "$tool")
    if [ -L "$file" ] || [ ! -f "$file" ]; then die "$tool is missing from the download. Nothing was installed."; fi
    chmod 700 "$file"
  done
  if ! node_says=$("$(tool_file node)" --version 2>&1); then node_says="(did not start) $node_says"; fi
  if ! ffmpeg_says=$("$(tool_file ffmpeg)" -hide_banner -version 2>&1); then ffmpeg_says="(did not start) $ffmpeg_says"; fi
  if ! ffprobe_says=$("$(tool_file ffprobe)" -hide_banner -version 2>&1); then ffprobe_says="(did not start) $ffprobe_says"; fi
  ok=yes
  [ "$node_says" = "v$NODE_VERSION" ] || ok=no
  case "$ffmpeg_says" in "ffmpeg version $FFMPEG_VERSION"*) ;; *) ok=no ;; esac
  case "$ffprobe_says" in "ffprobe version $FFMPEG_VERSION"*) ;; *) ok=no ;; esac
  if [ "$ok" = no ]; then
    say "  node:    $(printf '%s' "$node_says" | head -n 1)" >&2
    say "  ffmpeg:  $(printf '%s' "$ffmpeg_says" | head -n 1)" >&2
    say "  ffprobe: $(printf '%s' "$ffprobe_says" | head -n 1)" >&2
    if command -v xattr >/dev/null 2>&1 && xattr -p com.apple.quarantine "$(tool_file ffmpeg)" >/dev/null 2>&1; then
      say "  macOS marked the downloaded files as quarantined, so it will not run them from here." >&2
      say "  This script does not remove that mark." >&2
    fi
    # Downloading the same files again would not help, so they are not kept.
    rm -rf "${DOWNLOADS:?}"
    die "the downloaded tools did not start on this Mac. Nothing was installed."
  fi
  # What the Laicut scripts rely on: reading an already open file, and the preview encoder.
  "$(tool_file ffmpeg)" -hide_banner -protocols 2>/dev/null | grep -q '^ *fd$' ||
    die "this FFmpeg cannot read an open file (no fd protocol). Nothing was installed."
  "$(tool_file ffmpeg)" -hide_banner -encoders 2>/dev/null | grep -q ' libx264 ' ||
    die "this FFmpeg has no libx264 encoder. Nothing was installed."
}

# media.mjs travels beside this script (or inside the installer). It is taken
# only when it is exactly the file this script was made for.
stage_media() { # folder that may hold media.mjs
  [ -n "$MEDIA_SHA" ] || return 0
  if [ -L "$1/media.mjs" ] || [ ! -f "$1/media.mjs" ]; then return 0; fi
  got=$(sha256_of "$1/media.mjs")
  if [ "$got" != "$MEDIA_SHA" ]; then
    printf 'Laicut helper: the file media.mjs next to this script is not the one this script expects. Nothing was installed.\n' >&2
    printf '  file:             %s\n  expected SHA-256: %s\n  found SHA-256:    %s\n' "$1/media.mjs" "$MEDIA_SHA" "$got" >&2
    exit 1
  fi
  cp "$1/media.mjs" "$WORK/media.mjs" 2>/dev/null || die "could not copy media.mjs (is the disk full?). Nothing was installed."
  chmod 600 "$WORK/media.mjs"
  # Its description for agents, FORMAT.md, comes along when it is the expected one.
  if [ -n "$FORMAT_SHA" ] && [ ! -L "$1/FORMAT.md" ] && [ -f "$1/FORMAT.md" ] && [ "$(sha256_of "$1/FORMAT.md")" = "$FORMAT_SHA" ]; then
    cp "$1/FORMAT.md" "$WORK/FORMAT.md" 2>/dev/null || die "could not copy FORMAT.md (is the disk full?). Nothing was installed."
    chmod 600 "$WORK/FORMAT.md"
  fi
  # The command finds Node and media.mjs from its own place, whatever the
  # current folder is and whatever letters or spaces the path has.
  cat > "$WORK/laicut-media" <<'LAUNCHER'
#!/bin/sh
# Laicut media tool: runs media.mjs with the Node.js the Laicut helper installed.
# Works when started through a link, and whatever CDPATH says.
unset CDPATH
self=$0
while [ -L "$self" ]; do
  target=$(readlink "$self") || exit 1
  case "$target" in /*) self=$target ;; *) self=$(dirname "$self")/$target ;; esac
done
bin=$(cd -P "$(dirname "$self")" && pwd -P) || exit 1
exec "$bin/node" "$bin/../helper/media.mjs" "$@"
LAUNCHER
  chmod 700 "$WORK/laicut-media"
}

# A place a file is about to be moved to must be empty or hold a file. A
# folder, or a link that leads to a folder, would swallow the file instead.
plain_target() {
  if [ -d "$1" ]; then die "$1 is a folder or a link to a folder, not a file. Nothing was replaced."; fi
  if [ -e "$1" ] && [ ! -f "$1" ]; then die "$1 is not an ordinary file. Nothing was replaced."; fi
}

place_of() {
  case "$1" in
    node|ffmpeg|ffprobe|helper.json|laicut-media) printf '%s\n' "$BIN/$1" ;;
    *) printf '%s\n' "$HELPER/$1" ;;
  esac
}

# All or nothing. Each old file is first moved aside, then the new one moved
# in; if any step fails, everything done so far is put back.
PLACED=
put() { # name; the new file is $WORK/new/NAME
  place=$(place_of "$1")
  if [ -e "$place" ] || [ -L "$place" ]; then
    mv "$place" "$WORK/old/$1" 2>/dev/null || put_back "$1"
  fi
  PLACED="$1 $PLACED"
  mv "$WORK/new/$1" "$place" 2>/dev/null || put_back "$1"
}

put_back() { # the name that failed
  lost=no
  for name in $PLACED; do
    place=$(place_of "$name")
    rm -rf "${place:?}" 2>/dev/null || true
    if [ -e "$WORK/old/$name" ] || [ -L "$WORK/old/$name" ]; then
      mv "$WORK/old/$name" "$place" 2>/dev/null || lost=yes
    fi
  done
  if [ "$lost" = yes ]; then
    # The earlier files are not thrown away: the work folder stays, and says what it is.
    printf 'Earlier Laicut helper files that could not be put back. Safe to delete once the helper works again.\n' > "$WORK/KEPT.txt" 2>/dev/null || true
    rm -rf "${WORK:?}/new" "${WORK:?}/stage" 2>/dev/null || true
    die "could not put $1 in place, and could not put everything back as it was. The earlier files are kept in $WORK/old. Run this again to install afresh."
  fi
  die "could not put $1 in place (is the disk full?). Everything is back as it was before. Nothing was changed."
}

publish() {
  private_dir "$BIN"
  private_dir "$HELPER"
  # Everything is prepared in one folder, and every place is checked, before the first file moves.
  mkdir "$WORK/new" "$WORK/old"
  names=
  for tool in node ffmpeg ffprobe; do
    if [ -f "$WORK/stage/$tool" ]; then mv "$WORK/stage/$tool" "$WORK/new/$tool"; names="$names $tool"; fi
  done
  mv "$WORK/licenses" "$WORK/new/licenses"; names="$names licenses"
  if [ -f "$WORK/media.mjs" ]; then
    mv "$WORK/media.mjs" "$WORK/new/media.mjs"; mv "$WORK/laicut-media" "$WORK/new/laicut-media"
    names="$names media.mjs laicut-media"
    if [ -f "$WORK/FORMAT.md" ]; then mv "$WORK/FORMAT.md" "$WORK/new/FORMAT.md"; names="$names FORMAT.md"; fi
  fi
  if [ -f "$0" ] && [ -r "$0" ]; then
    cp "$0" "$WORK/new/laicut-helper.sh" 2>/dev/null || die "could not copy this script (is the disk full?). Nothing was changed."
    chmod 700 "$WORK/new/laicut-helper.sh"
    names="$names laicut-helper.sh"
  fi
  wanted=$(printf '{"name":"laicut-helper","version":"%s","ffmpeg":"%s","node":"%s"}' "$HELPER_VERSION" "$FFMPEG_VERSION" "$NODE_VERSION")
  printf '%s\n' "$wanted" > "$WORK/new/helper.json" 2>/dev/null || die "could not write helper.json (is the disk full?). Nothing was changed."
  chmod 600 "$WORK/new/helper.json"
  names="$names helper.json" # last: it changes only when everything else is in place
  for name in node ffmpeg ffprobe helper.json laicut-media media.mjs FORMAT.md laicut-helper.sh; do plain_target "$(place_of "$name")"; done
  # From the first move to the last check a stop signal is not obeyed: the old
  # programs are in the work folder then, and stopping would delete them.
  trap '' HUP INT TERM
  for name in $names; do put "$name"; done
  # Look at the result before saying it worked.
  for name in node ffmpeg ffprobe helper.json; do
    if [ -L "$BIN/$name" ] || [ ! -f "$BIN/$name" ]; then put_back "$name"; fi
  done
  [ "$(cat "$BIN/helper.json")" = "$wanted" ] || put_back helper.json
  PLACED=
  trap 'exit 1' HUP INT TERM
  rm -rf "${DOWNLOADS:?}"
  # Unpack folders that installer runs which died left behind (never the one this run was started from).
  for old in "$ROOT"/.helper-pkg.*; do
    if [ -d "$old" ] && [ ! -L "$old" ] && [ ! "$old" -ef "${from:-/nonexistent}" ]; then rm -rf "${old:?}" 2>/dev/null || true; fi
  done
  say "Installed in $BIN: Node.js $NODE_VERSION, FFmpeg $FFMPEG_VERSION, ffprobe $FFMPEG_VERSION."
  if [ -f "$BIN/laicut-media" ]; then say "The Laicut media tool is installed too: $BIN/laicut-media"; fi
  say "To remove them later: sh \"$HELPER/laicut-helper.sh\" uninstall"
}

write_notice() {
  cat > "$WORK/licenses/NOTICE.txt" <<NOTICE
Laicut helper $HELPER_VERSION put these programs in ~/.laicut/bin. Laicut did not
write them; each was downloaded from its publisher by the install script.

Node.js $NODE_VERSION
  from $1
  Licence: MIT and others, see Node-LICENSE.txt in this folder.

FFmpeg $FFMPEG_VERSION and ffprobe $FFMPEG_VERSION (static build by Martin Riedl)
  from $2
  and  $3
  Licence: GNU General Public License, version 3 or later. This build includes
  x264 and x265 (GPL). Licence text: https://www.gnu.org/licenses/gpl-3.0.txt
  Source code: https://ffmpeg.org/releases/ffmpeg-$FFMPEG_VERSION.tar.xz
  Build script and library list: https://git.martin-riedl.de/ffmpeg/build-script
  FFmpeg is a trademark of Fabrice Bellard. https://ffmpeg.org
NOTICE
}

# True when the installed program is already exactly the pinned one.
in_place() { # tool, sha256 of the program
  [ -f "$BIN/$1" ] && [ ! -L "$BIN/$1" ] && [ "$(sha256_of "$BIN/$1")" = "$2" ]
}

install_from_network() {
  check_user
  check_macos
  arch=$(mac_arch)
  if [ "$arch" = arm64 ]; then
    node_url=$NODE_URL_arm64 node_sha=$NODE_SHA_arm64 node_bin=$NODE_BIN_SHA_arm64
    ffmpeg_url=$FFMPEG_URL_arm64 ffmpeg_sha=$FFMPEG_SHA_arm64 ffmpeg_bin=$FFMPEG_BIN_SHA_arm64
    ffprobe_url=$FFPROBE_URL_arm64 ffprobe_sha=$FFPROBE_SHA_arm64 ffprobe_bin=$FFPROBE_BIN_SHA_arm64
    download_mb=$DOWNLOAD_MB_arm64 installed_mb=$INSTALLED_MB_arm64
  else
    node_url=$NODE_URL_x64 node_sha=$NODE_SHA_x64 node_bin=$NODE_BIN_SHA_x64
    ffmpeg_url=$FFMPEG_URL_x64 ffmpeg_sha=$FFMPEG_SHA_x64 ffmpeg_bin=$FFMPEG_BIN_SHA_x64
    ffprobe_url=$FFPROBE_URL_x64 ffprobe_sha=$FFPROBE_SHA_x64 ffprobe_bin=$FFPROBE_BIN_SHA_x64
    download_mb=$DOWNLOAD_MB_x64 installed_mb=$INSTALLED_MB_x64
  fi
  say "Laicut helper $HELPER_VERSION: Node.js $NODE_VERSION from nodejs.org, FFmpeg and ffprobe $FFMPEG_VERSION"
  say "from ffmpeg.martin-riedl.de, for this Mac's processor ($arch), into $BIN"
  script_dir=$(dirname "$0")
  take_lock
  # A program that is already the right one is left alone and not downloaded
  # again. That also lets a repair work while Laicut is running from this Node.
  get_node=yes get_ffmpeg=yes get_ffprobe=yes
  down=0 disk=0
  # shellcheck disable=SC2086 # the two lists are three numbers each, on purpose
  set -- $download_mb $installed_mb
  total=$(($4 + $5 + $6))
  node_licence=no
  if [ -f "$HELPER/licenses/Node-LICENSE.txt" ] && [ ! -L "$HELPER/licenses/Node-LICENSE.txt" ]; then node_licence=yes; fi
  if in_place node "$node_bin" && [ "$node_licence" = no ]; then
    # The program is right but its licence text is gone: the package is fetched for the text alone.
    get_node=licence; down=$((down + $1)); say "  node is already the right one; its licence text is missing and is fetched again"
  elif in_place node "$node_bin"; then get_node=no; say "  node is already the right one; left as it is"; else down=$((down + $1)) disk=$((disk + $4)); fi
  if in_place ffmpeg "$ffmpeg_bin"; then get_ffmpeg=no; say "  ffmpeg is already the right one; left as it is"; else down=$((down + $2)) disk=$((disk + $5)); fi
  if in_place ffprobe "$ffprobe_bin"; then get_ffprobe=no; say "  ffprobe is already the right one; left as it is"; else down=$((down + $3)) disk=$((disk + $6)); fi
  if [ "$down" -gt 0 ]; then
    say "Download: about $down MB. On disk afterwards: about $total MB."
  else
    say "Nothing needs to be downloaded."
  fi
  # While installing, the downloads and the unpacked tools are on disk together.
  # What an earlier, interrupted run already downloaded does not count again.
  kept=0
  if [ -d "$DOWNLOADS" ] && [ ! -L "$DOWNLOADS" ]; then
    kept=$(du -sk "$DOWNLOADS" 2>/dev/null | awk '{ printf "%d", $1 / 1000 }')
    case "$kept" in ''|*[!0-9]*) kept=0 ;; esac
  fi
  need=$((down + disk + 15 - kept))
  [ "$need" -ge "$((disk + 15))" ] || need=$((disk + 15))
  need_space "$need" "$ROOT"
  new_work
  stage_media "$script_dir"
  private_dir "$DOWNLOADS"
  # Downloads this version does not use are left over from an older one.
  for old in "$DOWNLOADS"/* "$DOWNLOADS"/.[!.]*; do
    case "${old##*/}" in
      "$node_sha"|"$node_sha.part"|"$ffmpeg_sha"|"$ffmpeg_sha.part"|"$ffprobe_sha"|"$ffprobe_sha.part") ;;
      *) if [ -e "$old" ] || [ -L "$old" ]; then rm -rf "${old:?}"; fi ;;
    esac
  done
  if [ "$get_node" != no ]; then fetch "$node_url" "$node_sha"; fi
  if [ "$get_ffmpeg" = yes ]; then fetch "$ffmpeg_url" "$ffmpeg_sha"; fi
  if [ "$get_ffprobe" = yes ]; then fetch "$ffprobe_url" "$ffprobe_sha"; fi
  if [ "$get_node" = yes ]; then
    mkdir "$WORK/node"
    tar -xzf "$DOWNLOADS/$node_sha" -C "$WORK/node" --strip-components=1 \
      "node-v$NODE_VERSION-darwin-$arch/bin/node" "node-v$NODE_VERSION-darwin-$arch/LICENSE" \
      >/dev/null 2>&1 || unpack_failed "Node.js"
    mv "$WORK/node/bin/node" "$WORK/stage/node" 2>/dev/null || unpack_failed "Node.js"
    mv "$WORK/node/LICENSE" "$WORK/licenses/Node-LICENSE.txt" 2>/dev/null || unpack_failed "Node.js"
  elif [ "$get_node" = licence ]; then
    mkdir "$WORK/node"
    tar -xzf "$DOWNLOADS/$node_sha" -C "$WORK/node" --strip-components=1 "node-v$NODE_VERSION-darwin-$arch/LICENSE" \
      >/dev/null 2>&1 || unpack_failed "Node.js"
    mv "$WORK/node/LICENSE" "$WORK/licenses/Node-LICENSE.txt" 2>/dev/null || unpack_failed "Node.js"
  else
    cp "$HELPER/licenses/Node-LICENSE.txt" "$WORK/licenses/Node-LICENSE.txt" 2>/dev/null || unpack_failed "the licence notices"
  fi
  # -o: never ask whether to overwrite.
  if [ "$get_ffmpeg" = yes ]; then
    unzip -o -q "$DOWNLOADS/$ffmpeg_sha" ffmpeg -d "$WORK/stage" >/dev/null 2>&1 || unpack_failed "FFmpeg"
  fi
  if [ "$get_ffprobe" = yes ]; then
    unzip -o -q "$DOWNLOADS/$ffprobe_sha" ffprobe -d "$WORK/stage" >/dev/null 2>&1 || unpack_failed "ffprobe"
  fi
  write_notice "$node_url" "$ffmpeg_url" "$ffprobe_url" 2>/dev/null || unpack_failed "the licence notices"
  self_test
  publish
}

# Used by the Laicut Helper installer package, which carries the files itself.
install_from_folder() {
  check_user
  check_macos
  from=$1
  [ -d "$from" ] || die "no such folder: $from"
  for tool in node ffmpeg ffprobe; do
    if [ -L "$from/$tool" ] || [ ! -f "$from/$tool" ]; then die "$tool is missing from the installer. Nothing was installed."; fi
  done
  take_lock
  # On the same disk the tools are moved, which needs no room; otherwise they are copied.
  if [ "$(df -Pk "$from" 2>/dev/null | awk 'NR == 2 { print $1 }')" != "$(df -Pk "$ROOT" 2>/dev/null | awk 'NR == 2 { print $1 }')" ]; then
    if [ "$(mac_arch)" = arm64 ]; then sizes=$INSTALLED_MB_arm64; else sizes=$INSTALLED_MB_x64; fi
    # shellcheck disable=SC2086 # three numbers, on purpose
    set -- $sizes
    need_space "$(($1 + $2 + $3 + 15))" "$ROOT"
  else
    need_space 15 "$ROOT"
  fi
  new_work
  stage_media "$from"
  for tool in node ffmpeg ffprobe; do
    mv "$from/$tool" "$WORK/stage/$tool" 2>/dev/null || cp "$from/$tool" "$WORK/stage/$tool" 2>/dev/null ||
      die "could not copy $tool (is the disk full?). Nothing was installed."
  done
  rmdir "$WORK/licenses"
  cp -R "$from/licenses" "$WORK/licenses" 2>/dev/null || die "could not copy the licence notices (is the disk full?). Nothing was installed."
  chmod -R u+rwX,go-rwx "$WORK/licenses"
  self_test
  publish
}

status() {
  check_user
  if [ -f "$BIN/helper.json" ]; then
    cat "$BIN/helper.json"
    for tool in node ffmpeg ffprobe; do
      if [ -x "$BIN/$tool" ]; then say "$BIN/$tool: present"; else say "$BIN/$tool: MISSING"; fi
    done
    if [ -x "$BIN/laicut-media" ] && [ -f "$HELPER/media.mjs" ]; then say "$BIN/laicut-media: present"; fi
  else
    say "The Laicut helper is not installed for this user."
  fi
}

uninstall() {
  check_user
  if [ -L "$ROOT" ] || [ -L "$BIN" ] || [ -L "$HELPER" ]; then die "a Laicut folder is a link. Nothing was removed."; fi
  if [ ! -d "$ROOT" ]; then say "The Laicut helper is not installed for this user."; return 0; fi
  take_lock
  if [ -d "$BIN" ]; then
    for name in helper.json node ffmpeg ffprobe laicut-media; do
      if [ -d "$BIN/$name" ] && [ ! -L "$BIN/$name" ]; then die "$BIN/$name is a folder, which the helper never puts there. Nothing was removed."; fi
    done
    for name in helper.json node ffmpeg ffprobe laicut-media; do
      if [ -f "$BIN/$name" ] || [ -L "$BIN/$name" ]; then
        rm -f "${BIN:?}/${name:?}" 2>/dev/null || die "could not remove $BIN/$name. Some of the tools may still be there; run this again."
      fi
    done
    rmdir "$BIN" 2>/dev/null || true # stays if anything else is in it
  fi
  for old in "$ROOT"/.helper-tmp.* "$ROOT"/.helper-pkg.* "$DOWNLOADS"; do
    if [ -d "$old" ] && [ ! -L "$old" ]; then rm -rf "${old:?}"; fi
  done
  if [ -L "$DOWNLOADS" ]; then rm -f "${DOWNLOADS:?}"; fi
  if [ -d "$HELPER" ]; then rm -rf "${HELPER:?}"; fi
  # What the media tool kept to save work (encoded pieces): it is the helper's
  # own and can be made again. Nothing else under ~/.laicut is touched.
  if [ -d "$ROOT/cache" ] && [ ! -L "$ROOT/cache" ]; then
    if [ -L "$ROOT/cache/media" ]; then rm -f "${ROOT:?}/cache/media"
    elif [ -d "$ROOT/cache/media" ]; then rm -rf "${ROOT:?}/cache/media"; fi
    rmdir "$ROOT/cache" 2>/dev/null || true # stays if anything else is in it
  fi
  say "Removed the Laicut helper tools. Your Laicut login and projects in $ROOT were left as they are."
}

case "${1:-}" in
  install|update) install_from_network ;;
  install-from) [ $# -eq 2 ] || die "usage: install-from FOLDER"; install_from_folder "$2" ;;
  status) status ;;
  uninstall) uninstall ;;
  *) say "usage: sh $0 install | status | uninstall"; exit 2 ;;
esac
