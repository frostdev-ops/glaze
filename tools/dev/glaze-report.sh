#!/usr/bin/env bash
# A student's problem report, fetched from frostdev.io for a maintainer or an agent (docs/diagnostics.md): the gallery
# container's own CLI prints the stored JSON, and tools/dev/glaze-report.js prints a summary of it.
#
#   tools/dev/glaze-report.sh <ref> [folder, default .]     → <folder>/<ref>.json, then the summary
set -euo pipefail
ref="${1:?usage: tools/dev/glaze-report.sh <gr_ref> [folder]}"
dir="${2:-.}"
[[ "$ref" =~ ^gr_[a-z2-7]{12}$ ]] || { echo "not a report reference: $ref" >&2; exit 2; }
mkdir -p "$dir"
out="$dir/$ref.json"
tmp="$(mktemp "$dir/.$ref.XXXXXX")"
trap 'rm -f "$tmp"' EXIT
ssh loothing-vps docker exec glaze-gallery node gallery.mjs --glaze-report "$ref" > "$tmp"
mv "$tmp" "$out"
node "$(dirname "$0")/glaze-report.js" "$out"
echo "$out"
