#!/usr/bin/env node
/**
 * Parse A/B oracle results → scoreboard + fix orchestration order.
 * Expects results-candidate.txt and results-baseline.txt in this directory.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = process.argv[2] ?? dirname(fileURLToPath(import.meta.url));

function parse(label) {
  const text = readFileSync(join(dir, `results-${label}.txt`), 'utf8');
  const rows = [];
  for (const line of text.split('\n')) {
    const m = line.match(/^([✔✖])\s+(.+?)\s+\([\d.]+ms\)$/);
    if (!m) continue;
    const name = m[2];
    const id = (name.match(/\b([FOPA]\d+)\b/) || [])[1] || '?';
    rows.push({ id, name, pass: m[1] === '✔', label });
  }
  return rows;
}

const meta = {
  F1: { cat: 'projection', sev: 2, cost: 1, wave: 1 },
  F2: { cat: 'projection', sev: 2, cost: 1, wave: 1 },
  F3: { cat: 'projection', sev: 1, cost: 1, wave: 1 },
  F4: { cat: 'privacy', sev: 3, cost: 1, wave: 1 },
  O2: { cat: 'privacy', sev: 3, cost: 1, wave: 1, note: 'task.status + general follow-up of person obs' },
  O5: { cat: 'projection', sev: 1, cost: 1, wave: 1, note: 'Follow-up cycles A↔B' },
  O1: { cat: 'privacy', sev: 2, cost: 1, wave: 1, note: 'SOS held like check-ins' },
  O3: { cat: 'privacy', sev: 2, cost: 1, wave: 1, note: 'place privacyClass held + UI' },
  O4: { cat: 'privacy', sev: 2, cost: 1, wave: 1, note: 'Briefing omits responder positions' },
  P1: { cat: 'privacy', sev: 2, cost: 1, wave: 1, note: 'Thread subject on tasks/places generic' },
  A1: { cat: 'ai_race', sev: 2, cost: 2, wave: 0, note: 'Command retag integration test in npm test' },
};

let candidate, baseline;
try {
  candidate = parse('candidate');
  baseline = parse('baseline');
} catch (e) {
  console.error('Missing results files — run run-ab.sh first:', e.message);
  process.exit(1);
}

const byId = (rows) => Object.fromEntries(rows.map((r) => [r.id, r]));
const C = byId(candidate);
const B = byId(baseline);

const lines = [];
const push = (s = '') => lines.push(s);

push('# Hypothesis scoreboard');
push('');
push('| Id | Category | Baseline | Candidate | Verdict | Priority |');
push('|---|---|---|---|---|---|');

const openFails = [];
let failed = false;

for (const id of Object.keys(meta).sort()) {
  const m = meta[id];
  const b = B[id];
  const c = C[id];
  const bp = b ? (b.pass ? 'PASS' : 'FAIL') : '—';
  const cp = c ? (c.pass ? 'PASS' : 'FAIL') : '—';
  let verdict;
  if (m.wave === 0) {
    verdict = 'Covered separately by the Command retag test';
  } else if (m.wave === 1) {
    if (c?.pass && b && !b.pass) verdict = 'FIX HELPED (A/B)';
    else if (c?.pass && b?.pass) verdict = 'already true on HEAD';
    else {
      failed = true;
      verdict = !b || !c ? 'MISSING ORACLE RESULT' : 'FAIL';
    }
  } else {
    if (!c && !b) {
      verdict = 'queued — no oracle yet';
      openFails.push({ id, ...m, score: (m.sev * 2) / m.cost, verdict }); // conf=2 code-read
    } else if (c?.pass) verdict = 'open claim already true';
    else {
      verdict = 'OPEN — still failing';
      const score = (m.sev * 3) / m.cost; // confidence=3: failing oracle
      openFails.push({ id, ...m, score, verdict });
    }
  }
  const pri =
    m.wave === 2 && (!c?.pass)
      ? (((m.sev * (c || b ? 3 : 2)) / m.cost)).toFixed(1)
      : '—';
  push(`| ${id} | ${m.cat} | ${bp} | ${cp} | ${verdict} | ${pri} |`);
}

push('');
push('## Failure categories (open oracles)');
const byCat = {};
for (const f of openFails) {
  (byCat[f.cat] ??= []).push(f);
}
for (const [cat, items] of Object.entries(byCat).sort()) {
  push('');
  push(`### ${cat} (${items.length})`);
  for (const i of items.sort((a, b) => b.score - a.score)) {
    push(`- **${i.id}** score=${i.score.toFixed(1)} — ${i.note || i.verdict}`);
  }
}

push('');
push('## Orchestration order (open only)');
push('');
openFails.sort((a, b) => b.score - a.score);
if (!openFails.length) {
  push(failed ? 'One or more required checks failed above.' : 'No failures in required checks.');
} else {
  let n = 1;
  for (const f of openFails) {
    push(`${n}. **${f.id}** (${f.cat}, score ${f.score.toFixed(1)}): ${f.note}`);
    n++;
  }
  push('');
  push('Suggested batches:');
  const privacy = openFails.filter((f) => f.cat === 'privacy');
  const proj = openFails.filter((f) => f.cat === 'projection');
  if (privacy.length) {
    push(`- **Batch P (privacy holds):** ${privacy.map((f) => f.id).join(', ')} — extend \`heldFromCloud\` / briefing input; product call on O1.`);
  }
  if (proj.length) {
    push(`- **Batch R (read model):** ${proj.map((f) => f.id).join(', ')} — cycle break in projection; port to Kotlin/Swift.`);
  }
}

const out = lines.join('\n') + '\n';
writeFileSync(join(dir, 'SCOREBOARD.md'), out);
console.log(out);

if (failed) process.exitCode = 1;
