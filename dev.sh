#!/bin/bash
# Dev helper for this Alfred workflow.
#
#   ./dev.sh           build dist/<Name>.alfredworkflow and open it (Alfred asks to import/replace)
#   ./dev.sh --sync    copy the files into the already-installed workflow, no prompt
#   ./dev.sh --build   only build the .alfredworkflow into dist/
#
# --sync needs the workflow imported once first. It overwrites files in the installed copy (it does not
# delete files you removed), so don't edit the same workflow in Alfred's editor at the same time.
# Files ignored by .gitignore are never packaged or synced.
set -euo pipefail
cd "$(dirname "$0")"
repo="$PWD"
mode="${1:-}"

# The workflow folder is wherever info.plist lives.
root=""
for d in "" Workflow src; do [ -f "$repo/${d:+$d/}info.plist" ] && { root="$repo${d:+/$d}"; break; }; done
[ -n "$root" ] || { echo "No info.plist found (looked in ., Workflow/, src/)"; exit 1; }
plist_value() { awk -v k="<key>$1</key>" '$0 ~ k {getline; gsub(/.*<string>|<\/string>.*/,""); print; exit}' "$root/info.plist"; }
bundle=$(plist_value bundleid)
name=$(plist_value name | tr ' ' '-')
[ -n "$bundle" ] || { echo "Could not read bundleid from $root/info.plist"; exit 1; }
: "${name:=workflow}"

# Files that belong in the package: tracked + new files, minus .gitignore. At the repo root, repo-only
# files (docs, CI, this script) are left out. Outside a git checkout, every file is included.
package_files() {
  (
    cd "$root"
    if git rev-parse --git-dir >/dev/null 2>&1; then git ls-files -co --exclude-standard .; else find . -type f | sed 's#^\./##'; fi
  ) | grep -v -E '(^|/)\.DS_Store$' | {
    if [ "$root" = "$repo" ]; then
      grep -v -E '^(\.github/|\.gitignore$|dist/|dev\.sh$|logo\.svg$|render-icon\.swift$|README|LICENSE|LICENCE|TODO$)'
    else cat; fi
  } | while IFS= read -r f; do [ -e "$root/$f" ] && echo "$f"; done
}

# Files in a scripts/ folder must be executable or Alfred silently fails to run them.
package_files | grep -E '(^|/)scripts/' | while IFS= read -r f; do
  [ "$(head -c2 "$root/$f" 2>/dev/null)" = "#!" ] && chmod +x "$root/$f"
done || true

mkdir -p "$repo/dist"
out="$repo/dist/$name.alfredworkflow"
rm -f "$out"
(cd "$root" && package_files | zip -q -X "$out" -@)

if [ "$mode" = "--sync" ]; then
  syncroot=$(defaults read com.runningwithcrayons.Alfred-Preferences syncfolder 2>/dev/null || true)
  syncroot="${syncroot/#\~/$HOME}"
  [ -n "$syncroot" ] || syncroot="$HOME/Library/Application Support/Alfred"
  prefs="${ALFRED_PREFS:-$syncroot/Alfred.alfredpreferences}"
  target=""
  for plist in "$prefs"/workflows/*/info.plist; do
    [ -f "$plist" ] || continue
    if grep -qx "[[:space:]]*<string>$bundle</string>" "$plist"; then target=$(dirname "$plist"); break; fi
  done
  [ -n "$target" ] || { echo "Workflow $bundle is not installed in $prefs. Run ./dev.sh once to import it."; exit 1; }
  for stop in "$target"/*.alfredui/scripts/stop; do [ -x "$stop" ] && "$stop" >/dev/null 2>&1 || true; done
  unzip -q -o "$out" -d "$target"
  echo "Synced to $target"
  exit 0
fi

echo "Built dist/$name.alfredworkflow"
if [ "$mode" != "--build" ] && command -v open >/dev/null 2>&1; then open "$out"; fi
