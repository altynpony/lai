#!/usr/bin/env bash
# Replaces plugins/laicut with a finished plugin build, then checks the result.
#
#   scripts/refresh.sh <built-plugin-folder> [<folder-with-the-plugin's-tests>]
#
# The first folder is the one that holds .claude-plugin/plugin.json. From the
# second, the tests that need nothing but the built plugin (plugin.test.mjs and
# windows.test.mjs) are copied into tests/. Nothing is committed; read
# the diff.
set -euo pipefail

src="${1:-${LAICUT_PLUGIN_BUILD:-}}"
tests_src="${2:-${LAICUT_PLUGIN_TESTS:-}}"
if [ -z "$src" ]; then
  echo "usage: scripts/refresh.sh <built-plugin-folder> [<folder-with-the-plugin's-tests>]" >&2
  exit 2
fi
src="$(cd "$src" && pwd)"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
dest="$root/plugins/laicut"

[ -f "$src/.claude-plugin/plugin.json" ] || { echo "no .claude-plugin/plugin.json in $src" >&2; exit 1; }

# A clean copy: files that left the build leave the repository too.
rm -rf "$dest"
mkdir -p "$dest"
cp -R "$src/." "$dest/"
find "$dest" \( -name .DS_Store -o -name Thumbs.db -o -name desktop.ini \) -type f -delete
find "$dest" -name __MACOSX -type d -prune -exec rm -rf {} +

if [ -n "$tests_src" ]; then
  tests_src="$(cd "$tests_src" && pwd)"
  rm -rf "$root/tests"
  mkdir -p "$root/tests"
  # Only the tests that need nothing but the built plugin.
  for name in plugin.test.mjs windows.test.mjs; do
    [ -f "$tests_src/$name" ] && cp "$tests_src/$name" "$root/tests/$name"
  done
fi

# The marketplace lists the plugin under the version the build has.
version="$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$dest/.claude-plugin/plugin.json" | head -n 1)"
if [ -n "$version" ]; then
  sed -i.bak 's/\("version"[[:space:]]*:[[:space:]]*"\)[^"]*"/\1'"$version"'"/' "$root/.claude-plugin/marketplace.json"
  rm -f "$root/.claude-plugin/marketplace.json.bak"
fi

problems=0
sh "$root/scripts/check-repository.sh" || problems=$((problems + 1))

if command -v claude >/dev/null 2>&1; then
  claude plugin validate "$root" --strict || problems=$((problems + 1))
  claude plugin validate "$dest" --profile directory --strict || problems=$((problems + 1))
else
  echo "claude is not installed here, so validation was skipped"
fi

if ls "$root"/tests/*.test.mjs >/dev/null 2>&1; then
  LAICUT_PLUGIN="$dest" node --test "$root"/tests/*.test.mjs || problems=$((problems + 1))
fi

echo
git -C "$root" status --short | head -n 40 || true
if [ "$problems" -gt 0 ]; then
  echo "$problems check(s) failed above."
  exit 1
fi
echo "Done. Read the diff, then commit."
