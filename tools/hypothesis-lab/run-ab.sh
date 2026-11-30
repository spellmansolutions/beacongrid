#!/usr/bin/env bash
# Run current oracles against an archived revision and the current working tree.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
LAB="tools/hypothesis-lab"
OUT="${AB_OUTPUT_DIR:-$ROOT/$LAB}"
BASELINE="${1:-HEAD}"
SCRATCH="$(mktemp -d)"
trap 'rm -rf -- "$SCRATCH"' EXIT
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
git -C "$ROOT" archive "$BASELINE" | tar -xf - -C "$SCRATCH"
mkdir -p "$SCRATCH/$LAB"
cp "$ROOT/$LAB"/oracles.*.test.ts "$SCRATCH/$LAB/"
ORACLES=("$LAB/oracles.projection.test.ts" "$LAB/oracles.privacy.test.ts")

run_oracles() {
  local label="$1" tree="$2" status=0
  printf '\n======== %s ========\n' "$label"
  (cd "$tree" && node --test --test-reporter=spec "${ORACLES[@]}") > "$OUT/results-${label}.txt" 2>&1 || status=$?
  cat "$OUT/results-${label}.txt"
  printf '(node --test exit %s for %s)\n' "$status" "$label"
  return "$status"
}

candidate_status=0
run_oracles candidate "$ROOT" || candidate_status=$?
run_oracles baseline "$SCRATCH" || true
node "$ROOT/$LAB/scoreboard.mjs" "$OUT"
exit "$candidate_status"
