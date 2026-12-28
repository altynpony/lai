#!/bin/sh
# Checks that run before every commit and on GitHub. They fail on:
#   - private data: local paths, addresses, keys, and words that belong to
#     other places than this repository;
#   - a version that differs between plugin.json, marketplace.json,
#     CHANGELOG.md and the plugin's README;
#   - a media.mjs or FORMAT.md that does not match the checksum written in
#     the two installer scripts, or installer scripts that disagree;
#   - a hook that is missing, has a file nobody expects, or can do more than
#     show a line;
#   - files that do not belong here, and what the plugin directory refuses.
#
#   sh scripts/check-repository.sh
#
# It reads the files Git knows (tracked, staged and new) and changes nothing.
set -u
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P) || exit 1
cd "$root" || exit 1
plugin=plugins/laicut
scripts=$plugin/skills/laicut/scripts
problems=0
note() { echo "CHECK: $*"; problems=$((problems + 1)); }

list=$(mktemp) || exit 1
trap 'rm -f "$list"' EXIT
git ls-files -z --cached --others --exclude-standard > "$list"
# This script holds the patterns themselves, and the license is a fixed text.
files() { tr '\0' '\n' < "$list" | grep -vE '^(scripts/check-repository\.sh|LICENSE|plugins/laicut/LICENSE)$'; }
search() { files | tr '\n' '\0' | xargs -0 grep -nIE "$@" 2>/dev/null; }

# ---- private data: local paths, addresses, keys

# Addresses in examples and tests use reserved names.
allowed='@example\.(com|org|net|invalid)|@[a-z0-9.-]*\.invalid|/home/linuxbrew/|/home/o/|/Users/(me|you|name|anna|Anna|Анна)/|git@host:|noreply@|@v[0-9]|@anthropic-ai/|laicut@laicut|@NAME|@synced'
found=$(search \
  -e '/Users/[A-Za-z0-9._-]+/' -e '/home/[a-z0-9._-]+/' -e '(^|[^A-Za-z0-9_.~$}])/(tmp|root)/[A-Za-z0-9]' \
  -e '[A-Za-z]:\\+Users\\+[A-Za-z0-9._-]+\\' \
  -e '[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+' \
  -e 'BEGIN [A-Z ]*PRIVATE KEY' -e 'gh[pousr]_[A-Za-z0-9]{20,}' -e 'github_pat_[A-Za-z0-9_]{20,}' \
  -e 'sk-[A-Za-z0-9_-]{20,}' -e 'AKIA[0-9A-Z]{16}' -e 'xox[abprs]-[A-Za-z0-9-]{10,}' \
  -e 'eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}' \
  | grep -vE "$allowed" || true)
if [ -n "$found" ]; then
  note "lines to read before publishing (a path, an address or a key):"
  echo "$found" | cut -c1-220
fi

# ---- private words: other repositories, how the plugin was checked, who wrote it

words=$(search \
  -e 'altynpony/laicut([^-A-Za-z0-9]|$)' -e 'apps/(api|web)([^A-Za-z]|$)' -e 'packages/create-' \
  -e '[Ss]cratchpad' -e '[Cc]oordinator' -e '[Aa]cceptance' -e '[Ss]ub-?agent' -e '[Ss]tand-in for the Laicut' \
  -e "service's (own )?(code|compilers)" -e 'claude-[0-9]' \
  -e '[Cc]laude[ -](Fable|Opus|Sonnet|Haiku|Mythos)' -e '(fable|opus|sonnet|haiku|mythos)-[0-9]' \
  -e 'Co-Authored-By' -e 'claude\.ai/code/session' || true)
if [ -n "$words" ]; then
  note "words that do not belong in a public repository:"
  echo "$words" | cut -c1-220
fi

# ---- files that do not belong in the repository

for f in $(files | grep -iE '(^|/)(\.env(\..*)?|\.DS_Store|Thumbs\.db|desktop\.ini|\.npmrc|id_rsa|id_ed25519)$|\.(pem|p12|key|zip|dmg|pkg|exe|msi|mcpb|dxt|py)$|(^|/)(node_modules|__MACOSX|\.laicut)/' || true); do
  note "this file does not belong here: $f"
done
[ -e .gitattributes ] && note ".gitattributes: the plugin directory may refuse a repository that has one with export or filter rules"

# ---- what the plugin directory refuses or holds for a reviewer

[ -f "$plugin/.claude-plugin/plugin.json" ] || note "no $plugin/.claude-plugin/plugin.json"
[ -f "$plugin/README.md" ] || note "the plugin has no README.md"
[ -f "$plugin/LICENSE" ] || note "the plugin has no LICENSE"
[ -f "$plugin/.claude-plugin/icon.png" ] || note "the plugin has no icon"
[ -f LICENSE ] || note "the repository has no LICENSE"
if [ -f LICENSE ] && [ -f "$plugin/LICENSE" ] && ! cmp -s LICENSE "$plugin/LICENSE"; then note "LICENSE differs between the repository and the plugin"; fi
if [ -f NOTICE ] && [ -f "$plugin/NOTICE" ] && ! cmp -s NOTICE "$plugin/NOTICE"; then note "NOTICE differs between the repository and the plugin"; fi

count=$(find "$plugin" -type f | wc -l | tr -d ' ')
[ "$count" -le 512 ] || note "$count files in the plugin, the limit is 512"
[ -z "$(find "$plugin" -type l)" ] || note "there are symbolic links in the plugin"
for f in $(find "$plugin" -type f ! -name '*.png' ! -name '*.jpg' ! -name '*.jpeg' ! -name '*.gif' ! -name '*.webp' ! -name '*.woff' ! -name '*.woff2' ! -name '*.ttf' ! -name '*.otf' | tr ' ' '?'); do
  size=$(wc -c < "$f" | tr -d ' ')
  [ "$size" -le 262144 ] || note "over 256 KiB: $f"
  if [ "$size" -gt 0 ] && ! grep -Iq . "$f"; then note "not a text file: $f"; fi
done

# ---- the hook: three files, and nothing in them but showing a line

hooks=$plugin/hooks
for f in hooks.json say.sh say.mjs; do
  [ -f "$hooks/$f" ] || note "the hook file $hooks/$f is missing"
done
for f in $(find "$hooks" -type f 2>/dev/null | grep -vE "^$hooks/(hooks\.json|say\.sh|say\.mjs)\$" || true); do
  note "a file nobody expects in the hook folder: $f"
done
if [ -f "$hooks/hooks.json" ]; then
  if command -v node >/dev/null 2>&1; then
    node -e 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))' "$hooks/hooks.json" 2>/dev/null || note "$hooks/hooks.json is not valid JSON"
  fi
  # One event, after a command, and only for a command with "laicut" in it.
  events=$(grep -cE '"(PreToolUse|PostToolUseFailure|UserPromptSubmit|SessionStart|SessionEnd|Stop|SubagentStop|Notification|PreCompact|PermissionRequest)"' "$hooks/hooks.json")
  [ "$events" = 0 ] || note "$hooks/hooks.json listens to more than PostToolUse"
  grep -q '"PostToolUse"' "$hooks/hooks.json" || note "$hooks/hooks.json has no PostToolUse"
  handlers=$(grep -c '"command"[[:space:]]*:' "$hooks/hooks.json")
  rooted=$(grep '"command"[[:space:]]*:' "$hooks/hooks.json" | grep -c 'CLAUDE_PLUGIN_ROOT}/hooks/say\.\(sh\|mjs\)')
  narrowed=$(grep -c '"if"[[:space:]]*:[[:space:]]*"[A-Za-z]*([*]laicut[*])"' "$hooks/hooks.json")
  [ "$handlers" -gt 0 ] || note "$hooks/hooks.json runs nothing"
  [ "$rooted" = "$handlers" ] || note "a command in $hooks/hooks.json does not start the plugin's own say.sh or say.mjs"
  [ "$narrowed" = "$handlers" ] || note "a handler in $hooks/hooks.json is not limited to commands with laicut in them"
  if grep -q '"type"[[:space:]]*:[[:space:]]*"\(http\|prompt\|agent\)"' "$hooks/hooks.json"; then note "$hooks/hooks.json has a handler that is not a command"; fi
fi
if [ -f "$hooks/say.mjs" ]; then
  other=$(grep -E "^[[:space:]]*import |require\(|import\(" "$hooks/say.mjs" | grep -v "^import process from 'node:process';\$" || true)
  [ -z "$other" ] || note "$hooks/say.mjs loads more than node:process: $other"
fi
for f in say.sh say.mjs; do
  [ -f "$hooks/$f" ] || continue
  # It may not stop or change a command, write, or open a connection.
  bad=$(grep -nE 'exit\(? *[1-9]|permissionDecision|"decision"|updatedInput|additionalContext|fetch\(|https?://|writeFile|appendFile|createWriteStream|curl |wget |[^2]>[[:space:]]*[A-Za-z~$"/.]' "$hooks/$f" | grep -vE '>/dev/null|=>' || true)
  [ -z "$bad" ] || { note "$hooks/$f does more than show a line:"; echo "$bad" | cut -c1-200; }
done

# ---- one version everywhere

first() { sed -n "$1" "$2" 2>/dev/null | head -n 1; }
version=$(first 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$plugin/.claude-plugin/plugin.json")
market=$(first 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' .claude-plugin/marketplace.json)
log=$(first 's/^## \([0-9][0-9A-Za-z.+-]*\).*/\1/p' CHANGELOG.md)
# The README names its version in its first lines: "... the first public one: version 0.1.5, built from ...".
readme=$(sed -n '1,12p' "$plugin/README.md" 2>/dev/null | sed -n 's/.*[Vv]ersion \([0-9][0-9]*\.[0-9][0-9A-Za-z.+-]*[0-9A-Za-z]\).*/\1/p' | head -n 1)
[ -n "$version" ] || note "plugin.json has no version"
[ "$market" = "$version" ] || note "marketplace.json says version '$market', plugin.json says '$version'"
# The history begins with the first public version: no section for a version nobody outside has.
for old in $(sed -n 's/^## \(0\.1\.[0-4]\)\([^0-9].*\)\{0,1\}$/\1/p' CHANGELOG.md); do
  note "CHANGELOG.md has a section for $old, which was never published"
done
[ "$log" = "$version" ] || note "the newest section of CHANGELOG.md is '$log', plugin.json says '$version'"
[ -n "$readme" ] || note "the plugin's README names no version in its first twelve lines"
if [ -n "$readme" ] && [ "$readme" != "$version" ]; then note "the plugin's README says version '$readme', plugin.json says '$version'"; fi

# ---- the media program and its format are the ones the installers expect

sum() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
pin() { # file, name of the variable in install-tools.sh, name in install-tools.ps1
  [ -f "$scripts/$1" ] || { note "$scripts/$1 is missing"; return; }
  real=$(sum "$scripts/$1")
  in_sh=$(first "s/^$2=\\([0-9a-f]\\{64\\}\\)\$/\\1/p" "$scripts/install-tools.sh")
  in_ps=$(first "s/^\\\$$3 = '\\([0-9a-f]\\{64\\}\\)'.*/\\1/p" "$scripts/install-tools.ps1")
  [ -n "$in_sh" ] || note "install-tools.sh has no checksum $2"
  [ -n "$in_ps" ] || note "install-tools.ps1 has no checksum \$$3"
  [ "$in_sh" = "$real" ] || note "$1 does not match $2 in install-tools.sh"
  [ "$in_ps" = "$real" ] || note "$1 does not match \$$3 in install-tools.ps1"
}
if [ -f "$scripts/install-tools.sh" ] && [ -f "$scripts/install-tools.ps1" ]; then
  pin media.mjs MEDIA_SHA MediaSha
  pin FORMAT.md FORMAT_SHA FormatSha
else
  note "the installer scripts are missing from $scripts"
fi
# Every other copy of FORMAT.md in the repository must be the plugin's, byte for byte.
for f in $(files | grep -E '(^|/)FORMAT\.md$' | grep -v "^$scripts/FORMAT.md\$" || true); do
  cmp -s "$f" "$scripts/FORMAT.md" || note "$f differs from the plugin's FORMAT.md"
done

if [ "$problems" -gt 0 ]; then
  echo "$problems thing(s) to look at above."
  exit 1
fi
echo "Repository checks passed (plugin version $version, $count files in the plugin)."
