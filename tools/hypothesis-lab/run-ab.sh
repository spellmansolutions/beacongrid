#!/usr/bin/env bash
# A/B: run the same oracles against HEAD (baseline) vs working tree (candidate fixes).
# Restores working-tree sources even if interrupted.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
LAB="$ROOT/tools/hypothesis-lab"
BACKUP="$LAB/.ab-backup"
ORACLES=(
  "$LAB/oracles.projection.test.ts"
  "$LAB/oracles.privacy.test.ts"
)
# Source files the Wave-1 fixes touch (restored from HEAD for baseline).
TOUCHED=(
  packages/mesh-core/src/projection.ts
  packages/mesh-core/src/places.ts
  apps/command-web/src/cloud/privacy.ts
  apps/command-web/src/ai/briefing.ts
  apps/command-web/src/ui/TasksPanel.tsx
  apps/command-web/src/ui/PlacesPanel.tsx
  apps/command-web/src/state/commandNode.ts
)

rm -rf "$BACKUP"
mkdir -p "$BACKUP"
cleanup() {
  for f in "${TOUCHED[@]}"; do
    local key="${f//\//_}"
    if [[ -f "$BACKUP/$key" ]]; then
      cp "$BACKUP/$key" "$ROOT/$f"
    fi
  done
  rm -rf "$BACKUP"
}
trap cleanup EXIT

run_oracles() {
  local label="$1"
  echo ""
  echo "======== $label ========"
  # Open oracles may fail — do not abort the A/B.
  set +e
  node --test "${ORACLES[@]}" 2>&1 | tee "$LAB/results-${label}.txt"
  local ec=${PIPESTATUS[0]}
  set -e
  echo "(node --test exit $ec for $label)"
  return 0
}

echo "Hypothesis lab A/B — oracles: ${#ORACLES[@]} files"

# Snapshot candidate sources, then run candidate.
for f in "${TOUCHED[@]}"; do
  cp "$ROOT/$f" "$BACKUP/${f//\//_}"
done
run_oracles "candidate"

# Swap to HEAD for baseline.
git checkout HEAD -- "${TOUCHED[@]}"
echo "(baseline swap check) TasksPanel subject:"
grep -n 'subject=' apps/command-web/src/ui/TasksPanel.tsx | head -3 || true
run_oracles "baseline"

# cleanup trap restores candidate sources
echo ""
echo "Results written to $LAB/results-*.txt"
node "$LAB/scoreboard.mjs"
