# Hypothesis lab — BeaconGrid review follow-ups

## Methodology

1. **State a claim** with category, severity, fix cost.
2. **Write an oracle** (`oracles.*.test.ts`) that passes only if the claim holds.
3. **A/B run** (`./run-ab.sh`): same oracles against **the specified Git revision** (baseline) vs **working tree** (candidate).
4. **Verdict**
   - Wave‑1 / claimed fix: `FAIL→PASS` = **FIX HELPED**; `PASS→FAIL` = regression.
   - Wave‑2 / open: `FAIL` on candidate = still broken; drives orchestration score.
5. **Score** open items: `severity × confidence ÷ fix_cost` (confidence 3 = failing oracle, 2 = code-read only).
6. **Batch by category**, highest score first; product-ambiguous items need a call before coding.

```sh
tools/hypothesis-lab/run-ab.sh 28203d1^   # writes results-*.txt and SCOREBOARD.md
npm test                                # regression suite
```

## Categories

| Id | Meaning |
|---|---|
| `privacy` | Person-related or location data reaching cloud / cloud AI |
| `projection` | Read model wrong vs event journal |
| `sync` | Store-and-forward / gateway reliability |
| `cross_platform` | TS / Kotlin / Swift drift |
| `ai_race` | Concurrent inference / stale UI |

The runner archives the baseline in a temporary directory and overlays the current oracles.
It reads the working tree and Git index without changing either. The baseline defaults to
`HEAD` for testing local changes. Set `AB_OUTPUT_DIR` to choose where reports are saved.
The Command tagging integration test in `npm test` covers A1 using a deferred model response.
