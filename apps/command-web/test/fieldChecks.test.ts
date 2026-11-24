import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ObservationView } from '@beacongrid/mesh-core';
import { nearbyReports, preSendPrompt, ruleCheck, rulesOnlyPreSend, taskBriefPrompt, validatePreSend, validateTaskBrief } from '../src/ai/fieldChecks.ts';

const NOW = new Date('2026-11-24T12:00:00.000Z');
const BASE = { latE7: 377_749_000, lonE7: -1_224_194_000 };
function obs(id: string, dNorth: number, minutesAgo: number, note: string, person = false): ObservationView {
  const at = new Date(NOW.getTime() - minutesAgo * 60_000).toISOString();
  return {
    observationId: id,
    createdEventId: `ev-${id}`,
    authorDeviceId: 'android-1',
    occurredAt: at,
    recordedAt: at,
    kind: 'note',
    humanStatement: note,
    location: { latE7: BASE.latE7 + Math.round((dNorth / 111_320) * 1e7), lonE7: BASE.lonE7, accuracyM: 10, simulated: true },
    privacyClass: person ? 'person_related' : 'general',
    evidenceHashes: [],
    suggestions: [],
    confirmed: null,
    aiDisagreement: false,
    cloudAccepted: false,
  };
}

test('rules mask phones, emails and titled names, and leave places and damage alone', () => {
  const r = ruleCheck('Mrs Alvarez at 12 Elm Street needs insulin, call 415 555 0134 or a.b@example.org');
  assert.deepEqual(r.kinds.sort(), ['email', 'name', 'phone']);
  assert.equal(r.redacted, '[name] at 12 Elm Street needs insulin, call [phone] or [email]');
  assert.deepEqual(ruleCheck('Bridge on North Road: deck cracked near the east end').kinds, []);
  assert.equal(rulesOnlyPreSend('Trees down on 5th').personal, null);
});

test('nearby reports: general, recent and close only, nearest first, numbered', () => {
  const list = [obs('a', 250, 30, 'Mud on the road'), obs('b', 50, 10, 'Rocks across both lanes'), obs('c', 900, 5, 'far'), obs('d', 20, 400, 'old'), obs('e', 10, 5, 'person', true)];
  const near = nearbyReports(list, BASE, NOW);
  assert.deepEqual(near.map((r) => [r.n, r.observationId, r.metres, r.minutesAgo]), [[1, 'b', 50, 10], [2, 'a', 250, 30]]);
  assert.doesNotMatch(preSendPrompt('x', false, near), /obs-|observationId/);
});

test('the model can add personal findings but never clear what the rules found', () => {
  const note = 'Dr Patel says the clinic roof is leaking';
  const r = validatePreSend(JSON.stringify({ personalDetails: false, personalKinds: [], redactedNote: '', photoProblem: 'none', sameAsReport: 0 }), note, false, []);
  assert.deepEqual(r.personal, { kinds: ['name'], redacted: '[name] says the clinic roof is leaking' });

  const note2 = 'Old Tom from the corner house is diabetic and alone';
  const r2 = validatePreSend(
    JSON.stringify({ personalDetails: true, personalKinds: ['name', 'health', 'bogus'], redactedNote: '[name] from the corner house is [health] and alone', photoProblem: 'none', sameAsReport: 0 }),
    note2,
    false,
    [],
  );
  assert.deepEqual(r2.personal, { kinds: ['name', 'health'], redacted: '[name] from the corner house is [health] and alone' });
});

test('a redaction that leaks or balloons is replaced by the rule mask; bad numbers and photo answers are ignored', () => {
  const note = 'Call Mr Jones on 415 555 0134 about the fallen tree';
  const leaky = validatePreSend(JSON.stringify({ personalDetails: true, personalKinds: ['phone'], redactedNote: 'Call [name] on 415 555 0134 about the fallen tree', photoProblem: 'blurry', sameAsReport: 5 }), note, false, []);
  assert.equal(leaky.personal!.redacted, 'Call [name] on [phone] about the fallen tree');
  assert.equal(leaky.photoProblem, 'none', 'no photo attached');
  assert.equal(leaky.sameAs, null, 'no report 5');
  assert.equal(validatePreSend('not json', note, true, []).checkedBy, 'rules');
});

test('a duplicate points at a real nearby report and a photo problem is kept when there is a photo', () => {
  const near = nearbyReports([obs('b', 50, 10, 'Rocks across both lanes')], BASE, NOW);
  const r = validatePreSend(JSON.stringify({ personalDetails: false, personalKinds: [], redactedNote: '', photoProblem: 'too_dark', sameAsReport: 1 }), 'Rocks on the road', true, near);
  assert.equal(r.sameAs!.observationId, 'b');
  assert.equal(r.photoProblem, 'too_dark');
  assert.equal(r.personal, null);
});

test('task briefs keep only points citing a real report, with no unsafe text', () => {
  const ok = validateTaskBrief(
    JSON.stringify({
      points: [
        { text: 'Mudslide blocks both lanes', report: 1 },
        { text: 'Invented', report: 7 },
        { text: '3 injured near the bridge', report: 2 },
      ],
      caution: 'Unknown whether the bridge holds',
    }),
    2,
  );
  assert.deepEqual(ok, { points: [{ text: 'Mudslide blocks both lanes', report: 1 }], caution: 'Unknown whether the bridge holds' });
  assert.equal(validateTaskBrief(JSON.stringify({ points: [{ text: 'x', report: 9 }], caution: '' }), 2), null);
  assert.match(taskBriefPrompt('Check the bridge', [], 2), /2 person-related reports/);
});

test('a model redaction must only replace spans of the note: added words or stray placeholders are refused', async () => {
  const { onlyReplaces } = await import('../src/ai/fieldChecks.ts');
  const note = 'Power lines down outside Mrs Alvarez house, she needs insulin, call her son on 415 555 0134';
  assert.equal(onlyReplaces('Power lines down outside [name] house, she needs [health], call her son on [phone]', note), true);
  assert.equal(onlyReplaces('Power lines down outside [name] house, she needs insulin, call [phone] [email], [address] [health]', note), false);
  assert.equal(onlyReplaces('Power lines down near [name], everyone safe', note), false);
  const r = validatePreSend(
    JSON.stringify({ personalDetails: true, personalKinds: ['name', 'phone', 'health'], redactedNote: 'Power lines down outside [name] house, she needs insulin, call [phone] [email], [address] [health]', photoProblem: 'none', sameAsReport: 0 }),
    note,
    false,
    [],
  );
  assert.equal(r.personal!.redacted, 'Power lines down outside [name] house, she needs insulin, call her son on [phone]');
});

test('the model must show a redaction for its personal-detail finding to count', () => {
  const clean = 'Power lines down across the road, wires on the ground';
  const r = validatePreSend(JSON.stringify({ personalDetails: true, personalKinds: ['name', 'phone'], redactedNote: clean, photoProblem: 'none', sameAsReport: 0 }), clean, true, []);
  assert.equal(r.personal, null);
  const r2 = validatePreSend(JSON.stringify({ personalDetails: true, personalKinds: ['name'], redactedNote: '', photoProblem: 'hazard_not_visible', sameAsReport: 0 }), clean, true, []);
  assert.equal(r2.personal, null);
  assert.equal(r2.photoProblem, 'none', 'hazard_not_visible is no longer a photo problem');
});
