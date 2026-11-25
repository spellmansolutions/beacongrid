# Hypothesis lab — BeaconGrid review follow-ups

## Methodology

1. **State a claim** with category, severity, fix cost.
2. **Write an oracle** (`oracles.*.test.ts`) that passes only if the claim holds.
3. **A/B run** (`./run-ab.sh`): same oracles against **HEAD** (baseline) vs **working tree** (candidate).
4. **Verdict**
   - Wave‑1 / claimed fix: `FAIL→PASS` = **FIX HELPED**; `PASS→FAIL` = regression.
   - Wave‑2 / open: `FAIL` on candidate = still broken; drives orchestration score.
5. **Score** open items: `severity × confidence ÷ fix_cost` (confidence 3 = failing oracle, 2 = code-read only).
6. **Batch by category**, highest score first; product-ambiguous items need a call before coding.

```sh
tools/hypothesis-lab/run-ab.sh   # writes results-*.txt + SCOREBOARD.md
npm test                         # regression suite (82)
```

## Categories

| Id | Meaning |
|---|---|
| `privacy` | Person-related or location data reaching cloud / cloud AI |
| `projection` | Read model wrong vs event journal |
| `sync` | Store-and-forward / gateway reliability |
| `cross_platform` | TS / Kotlin / Swift drift |
| `ai_race` | Concurrent inference / stale UI |

## Latest A/B (candidate vs HEAD)

| Id | Verdict |
|---|---|
| F1–F4, O2, O5 | **FIX HELPED** (fail on HEAD, pass on candidate) |
| O1, O3, O4 | **OPEN** (fail both) |
| A1, P1 | Queued (code-read; oracles not yet automated) |

See `SCOREBOARD.md` after each `run-ab.sh`.
