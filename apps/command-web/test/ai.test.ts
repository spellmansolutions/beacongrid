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
