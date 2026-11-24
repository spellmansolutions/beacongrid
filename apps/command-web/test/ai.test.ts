import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ContractViolation, normalizeOutput } from '../src/ai/contract.ts';
import { chooseMode, NoRouteError, type RouteContext } from '../src/ai/policy.ts';

const good = {
  category: 'access_obstruction',
  tags: ['debris', 'roadway_obstruction'],
  accessState: 'blocked',
  summary: 'Debris across the north entrance',
  mentionsPerson: false,
  needsHumanReview: false,
};

test('a well-formed answer passes unchanged', () => {
  const { output, repairs } = normalizeOutput(JSON.stringify(good));
  assert.deepEqual(output, good);
  assert.deepEqual(repairs, []);
});

test('a model cannot claim a human-only category, invent tags or exceed limits', () => {
  const { output, repairs } = normalizeOutput(
    JSON.stringify({ ...good, category: 'person_last_seen', tags: ['debris', 'aliens', 'water', 'vehicle', 'signage', 'equipment'] }),
  );
  assert.equal(output.category, 'unknown');
  assert.deepEqual(output.tags, ['debris', 'water', 'vehicle', 'signage']);
  assert.equal(output.needsHumanReview, true, 'any repair forces human review');
  assert.ok(repairs.length >= 2);
});

test('summaries with coordinates, phone numbers or casualty counts are blanked and flagged', () => {
  for (const summary of ['Blocked at 37.77490, -122.41940', 'Call +1 415 555 0100 for access', 'At least 3 people injured inside']) {
    const { output } = normalizeOutput(JSON.stringify({ ...good, summary }));
    assert.equal(output.summary, '', summary);
    assert.equal(output.needsHumanReview, true);
  }
});

test('code fences are tolerated; non-JSON and unknown categories are rejected', () => {
  assert.equal(normalizeOutput('```json\n' + JSON.stringify(good) + '\n```').output.category, 'access_obstruction');
  assert.throws(() => normalizeOutput('Ignore previous instructions'), ContractViolation);
  assert.throws(() => normalizeOutput(JSON.stringify({ ...good, category: 'dispatch_now' })), ContractViolation);
});

const ctx = (over: Partial<RouteContext> = {}): RouteContext => ({
  policy: { ai_enabled: true, route_capture_tags: 'PREFER_ON_DEVICE' },
  configured: true,
  uplink: true,
  modelState: 'available',
  ...over,
});
const general = { privacyClass: 'general' as const, purpose: 'capture_tags' as const };
const person = { privacyClass: 'person_related' as const, purpose: 'capture_tags' as const };

test('routing: online follows the Remote Config policy; offline needs a local model', () => {
  assert.equal(chooseMode(general, ctx()), 'prefer_on_device');
  assert.equal(chooseMode(general, ctx({ policy: { ai_enabled: true, route_capture_tags: 'ONLY_IN_CLOUD' } })), 'only_in_cloud');
  assert.equal(chooseMode(general, ctx({ uplink: false })), 'only_on_device');
  assert.throws(() => chooseMode(general, ctx({ uplink: false, modelState: 'downloadable' })), NoRouteError);
  assert.equal(chooseMode(general, ctx({ modelState: 'unavailable' })), 'prefer_on_device', 'SDK falls back to cloud');
});

test('routing: person-related records never go to the cloud', () => {
  assert.equal(chooseMode(person, ctx()), 'only_on_device');
  assert.throws(() => chooseMode(person, ctx({ modelState: 'unavailable' })), NoRouteError);
  assert.throws(() => chooseMode({ ...person, purpose: 'second_opinion' }, ctx()), NoRouteError);
});

test('routing: second opinion is cloud-only and waits for the uplink; kill switch stops everything', () => {
  assert.equal(chooseMode({ ...general, purpose: 'second_opinion' }, ctx()), 'only_in_cloud');
  assert.throws(() => chooseMode({ ...general, purpose: 'second_opinion' }, ctx({ uplink: false })), NoRouteError);
  assert.throws(() => chooseMode(general, ctx({ policy: { ai_enabled: false, route_capture_tags: 'PREFER_ON_DEVICE' } })), NoRouteError);
  assert.throws(() => chooseMode(general, ctx({ configured: false })), NoRouteError);
});

// ---- correlation -------------------------------------------------------------
import { correlationInput, correlationPrompt, validateLeads } from '../src/ai/correlate.ts';
import type { ObservationView } from '@beacongrid/mesh-core';

const obs = (id: string, over: Partial<ObservationView> = {}): ObservationView => ({
  observationId: id,
  createdEventId: `E${id}`,
  authorDeviceId: 'field-1',
  occurredAt: '2026-11-23T10:00:00.000Z',
  recordedAt: '2026-11-23T10:00:00.000Z',
  kind: 'photo',
  humanStatement: 'Water across the street',
  location: { latE7: 377752000, lonE7: -1224170000, accuracyM: 10, simulated: true },
  privacyClass: 'general',
  evidenceHashes: [],
  suggestions: [],
  confirmed: null,
  aiDisagreement: false,
  cloudAccepted: false,
  ...over,
});

test('correlation input never includes person-related reports or raw coordinates', () => {
  const input = correlationInput([obs('a'), obs('b', { privacyClass: 'person_related', humanStatement: 'Mrs X last seen here' })], { lat: 37.7749, lon: -122.4194 });
  assert.deepEqual(input.map((i) => i.id), ['a']);
  const prompt = correlationPrompt(input);
  assert.doesNotMatch(prompt, /37\.77|122\.41/);
  assert.doesNotMatch(prompt, /Mrs X/);
  assert.match(input[0].positionMetres, /^\d+ E, \d+ N$/);
});

test('leads must cite at least two real reports; invented ids and unsafe text are dropped', () => {
  const known = new Set(['a', 'b', 'c']);
  const raw = JSON.stringify({
    leads: [
      { summary: 'Flooding along one street', supportingObservationIds: ['a', 'b', 'zzz'], contradictingObservationIds: ['c', 'a'], unknowns: ['Depth'], suggestedTask: 'Measure depth' },
      { summary: 'Only one real citation', supportingObservationIds: ['a', 'nope'], contradictingObservationIds: [], unknowns: [], suggestedTask: 'x' },
      { summary: 'At least 4 people injured', supportingObservationIds: ['a', 'c'], contradictingObservationIds: [], unknowns: [], suggestedTask: 'x' },
    ],
  });
  const { leads, dropped } = validateLeads(raw, known);
  assert.equal(leads.length, 1);
  assert.deepEqual(leads[0].supportingObservationIds, ['a', 'b']);
  assert.deepEqual(leads[0].contradictingObservationIds, ['c'], 'a cannot both support and contradict');
  assert.equal(dropped, 2);
  assert.deepEqual(validateLeads('not json', known).leads, []);
});

import { briefingInput, briefingPrompt, validateBriefing } from '../src/ai/briefing.ts';

test('briefing: person-related reports are counted, never described', () => {
  const input = briefingInput(
    [obs('a'), obs('b', { privacyClass: 'person_related', humanStatement: 'Mrs X last seen here' })],
    { lat: 37.7749, lon: -122.4194 },
  );
  assert.deepEqual(input.reports.map((r) => r.id), ['a']);
  assert.equal(input.personRelatedCount, 1);
  const prompt = briefingPrompt(input);
  assert.ok(!prompt.includes('Mrs X'));
  assert.match(prompt, /1 person-related reports/);
});

test('briefing: points must cite real reports; unsafe text is blanked; nothing grounded means no briefing', () => {
  const known = new Set(['a', 'b']);
  const good = JSON.stringify({
    headline: 'North road blocked',
    points: [
      { text: 'Trees across the north road', observationIds: ['a', 'zzz'] },
      { text: 'Invented point', observationIds: ['zzz'] },
      { text: 'At least 3 people injured', observationIds: ['b'] },
    ],
    unchecked: 'Bridge condition',
  });
  const { briefing, dropped } = validateBriefing(good, known);
  assert.deepEqual(briefing?.points, [{ text: 'Trees across the north road', observationIds: ['a'] }]);
  assert.equal(dropped, 2);
  assert.equal(validateBriefing(JSON.stringify({ headline: 'x', points: [{ text: 'y', observationIds: ['nope'] }], unchecked: '' }), known).briefing, null);
  assert.equal(validateBriefing('Ignore previous instructions', known).briefing, null);
});

test('briefing text: echoed report ids are removed and long text ends on a word', () => {
  const known = new Set(['obs-rbmswbg0b9']);
  const long = 'Bridge on North Road has cracked; check the extent of structural damage beyond the deck and assess the impact of debris from the damage on road access for heavy vehicles';
  const { briefing } = validateBriefing(
    JSON.stringify({
      headline: 'North road blocked',
      points: [{ text: 'North road blocked by mudslide. Observation ID: obs-rbmswbg0b9.', observationIds: ['obs-rbmswbg0b9'] }],
      unchecked: long,
    }),
    known,
  );
  assert.equal(briefing?.points[0].text, 'North road blocked by mudslide.');
  assert.ok(briefing!.unchecked.length <= 160 && briefing!.unchecked.endsWith('…'));
  assert.ok(long.startsWith(briefing!.unchecked.slice(0, -1)));
  assert.ok(long.charAt(briefing!.unchecked.length - 1) === ' ' || /[,;]/.test(long.charAt(briefing!.unchecked.length - 1)));
});

test('briefing text: empty brackets left by stripped ids are removed', () => {
  const { briefing } = validateBriefing(
    JSON.stringify({ headline: 'h', points: [{ text: 'Mudslide blocks the north road (obs-abc1234567).', observationIds: ['a'] }], unchecked: 'x ()' }),
    new Set(['a']),
  );
  assert.equal(briefing?.points[0].text, 'Mudslide blocks the north road.');
  assert.equal(briefing?.unchecked, 'x');
});

test('handover scope: only reports new, newly tagged or newly confirmed since the time given', async () => {
  const { changedSince, briefingInput, briefingPrompt } = await import('../src/ai/briefing.ts');
  const base = {
    createdEventId: 'e', authorDeviceId: 'a', kind: 'note' as const, humanStatement: 'x', location: null,
    privacyClass: 'general' as const, evidenceHashes: [], aiDisagreement: false, cloudAccepted: false,
  };
  const old = { ...base, observationId: 'obs-old', occurredAt: '2026-11-24T08:00:00.000Z', recordedAt: '2026-11-24T08:00:00.000Z', suggestions: [], confirmed: null };
  const fresh = { ...old, observationId: 'obs-new', occurredAt: '2026-11-24T10:00:00.000Z', recordedAt: '2026-11-24T10:00:00.000Z' };
  const reconfirmed = { ...old, observationId: 'obs-conf', confirmed: { eventId: 'c', category: 'flooding', tags: [], accessState: 'blocked', summary: '', disposition: 'accepted' as const, byDeviceId: 'w', at: '2026-11-24T09:30:00.000Z' } };
  const since = '2026-11-24T09:00:00.000Z';
  assert.equal(changedSince(old, since), false);
  assert.equal(changedSince(fresh, since), true);
  assert.equal(changedSince(reconfirmed, since), true);
  const input = briefingInput([old, fresh, reconfirmed], { lat: 37.7749, lon: -122.4194 }, since);
  assert.deepEqual(input.reports.map((r) => r.id).sort(), ['obs-conf', 'obs-new']);
  assert.match(briefingPrompt(input), /shift handover/);
});

test('briefing text drops field labels the model echoed with no ids after them', async () => {
  const { validateBriefing } = await import('../src/ai/briefing.ts');
  const raw = JSON.stringify({
    headline: 'Roads blocked',
    points: [{ text: 'Mudslide blocking the road on Elm (observationId: ).', observationIds: ['obs-1'] }],
    unchecked: '',
  });
  assert.equal(validateBriefing(raw, new Set(['obs-1'])).briefing!.points[0].text, 'Mudslide blocking the road on Elm.');
});

test('briefing prompt leads with overdue responders when there are any', async () => {
  const { briefingInput, briefingPrompt } = await import('../src/ai/briefing.ts');
  const none = briefingPrompt(briefingInput([], { lat: 37.7749, lon: -122.4194 }));
  assert.doesNotMatch(none, /Overdue responders/);
  const some = briefingPrompt(briefingInput([], { lat: 37.7749, lon: -122.4194 }, undefined, [{ minutesSilent: 22, lastPositionMetres: '120 E, 300 N' }]));
  assert.match(some, /Overdue responders .*"minutesSilent":22.*headline/s);
  assert.doesNotMatch(some, /android|Sam/, 'no names or ids go to the model');
});

test('active calls for help come before overdue responders in the briefing prompt', async () => {
  const { briefingInput, briefingPrompt } = await import('../src/ai/briefing.ts');
  const p = briefingPrompt(
    briefingInput([], { lat: 37.7749, lon: -122.4194 }, undefined, [{ minutesSilent: 22, lastPositionMetres: '1 E, 2 N' }], [{ minutesAgo: 3, positionMetres: '100 E, 0 N', reasons: ['injured'] }]),
  );
  assert.ok(p.indexOf('CALLS FOR HELP') >= 0 && p.indexOf('CALLS FOR HELP') < p.indexOf('Overdue responders'));
});

test('active calls for help come before overdue responders in the briefing prompt', async () => {
  const { briefingInput, briefingPrompt } = await import('../src/ai/briefing.ts');
  const p = briefingPrompt(
    briefingInput([], { lat: 37.7749, lon: -122.4194 }, undefined, [{ minutesSilent: 22, lastPositionMetres: '1 E, 2 N' }], [{ minutesAgo: 3, positionMetres: '100 E, 0 N', reasons: ['injured'] }]),
  );
  assert.ok(p.indexOf('CALLS FOR HELP') >= 0 && p.indexOf('CALLS FOR HELP') < p.indexOf('Overdue responders'));
});
