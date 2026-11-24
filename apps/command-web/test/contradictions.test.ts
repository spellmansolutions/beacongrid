import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ObservationView } from '@beacongrid/mesh-core';
import { distanceM, findContradictions, verificationTask } from '../src/ai/contradictions.ts';

const BASE = { latE7: 377_749_000, lonE7: -1_224_194_000 };
/** dNorth metres north of the base point. */
function obs(id: string, access: string | null, opts: { dNorth?: number; at?: string; confirmed?: boolean; person?: boolean; noLocation?: boolean } = {}): ObservationView {
  const output = { category: 'roadway_status', tags: [], accessState: access, summary: '', mentionsPerson: false };
  return {
    observationId: id,
    createdEventId: `ev-${id}`,
    authorDeviceId: 'android-1',
    occurredAt: opts.at ?? '2026-11-24T10:00:00.000Z',
    recordedAt: opts.at ?? '2026-11-24T10:00:00.000Z',
    kind: 'photo',
    humanStatement: '',
    location: opts.noLocation ? null : { latE7: BASE.latE7 + Math.round(((opts.dNorth ?? 0) / 111_320) * 1e7), lonE7: BASE.lonE7, accuracyM: 10, simulated: true },
    privacyClass: opts.person ? 'person_related' : 'general',
    evidenceHashes: [],
    suggestions:
      access && !opts.confirmed
        ? [{ eventId: `s-${id}`, output: output as never, route: 'ON_DEVICE', model: 'm', promptVersion: 'p', purpose: 'capture_tags', inferredByDeviceId: 'web', at: '' }]
        : [],
    confirmed: access && opts.confirmed ? { eventId: `c-${id}`, category: 'roadway_status', tags: [], accessState: access, summary: '', disposition: 'accepted', byDeviceId: 'web', at: '' } : null,
    aiDisagreement: false,
    cloudAccepted: false,
  };
}

test('distance is about right over a hundred metres', () => {
  assert.ok(Math.abs(distanceM(BASE, { latE7: BASE.latE7 + 8983, lonE7: BASE.lonE7 }) - 100) < 1);
});

test('open and blocked within the radius make one contradiction; far apart or agreeing do not', () => {
  const found = findContradictions([obs('a', 'blocked'), obs('b', 'open', { dNorth: 60 }), obs('c', 'open', { dNorth: 900 }), obs('d', 'blocked', { dNorth: 2000 })]);
  assert.equal(found.length, 1);
  assert.deepEqual(found[0].observationIds, ['a', 'b']);
  assert.equal(found[0].spanM, 60);
  assert.equal(findContradictions([obs('a', 'blocked'), obs('b', 'blocked', { dNorth: 10 }), obs('c', 'partial', { dNorth: 5 })]).length, 0);
});

test('partial, unknown, untagged, unlocated and person-related reports never take part', () => {
  const found = findContradictions([
    obs('a', 'blocked'),
    obs('b', 'partial', { dNorth: 5 }),
    obs('c', 'unknown', { dNorth: 5 }),
    obs('d', null, { dNorth: 5 }),
    obs('e', 'open', { noLocation: true }),
    obs('f', 'open', { dNorth: 5, person: true }),
  ]);
  assert.equal(found.length, 0);
});

test('a chain of reports along one stretch is one card, with sides in time order', () => {
  const found = findContradictions([
    obs('a', 'blocked', { at: '2026-11-24T10:00:00.000Z' }),
    obs('b', 'open', { dNorth: 100, at: '2026-11-24T10:30:00.000Z' }),
    obs('c', 'blocked', { dNorth: 200, at: '2026-11-24T10:10:00.000Z' }),
  ]);
  assert.equal(found.length, 1);
  assert.deepEqual(found[0].blocked.map((s) => s.observationId), ['a', 'c']);
  assert.equal(found[0].spanM, 200);
  assert.equal(found[0].mayHaveCleared, true, 'every open report is newer');
  assert.equal(found[0].mayHaveClosed, false);
  assert.match(verificationTask(found[0]), /cleared/);
});

test('a person\'s confirmation outranks the AI suggestion, and the result does not depend on input order', () => {
  const a = obs('a', 'open', { confirmed: true, at: '2026-11-24T10:20:00.000Z' });
  const b = obs('b', 'blocked', { dNorth: 30, at: '2026-11-24T10:00:00.000Z' });
  const one = findContradictions([a, b]);
  assert.deepEqual(one, findContradictions([b, a]));
  assert.equal(one[0].open[0].confirmed, true);
  assert.equal(one[0].blocked[0].confirmed, false);
  // Newest says blocked: it may have just closed.
  const c = findContradictions([obs('x', 'open'), obs('y', 'blocked', { dNorth: 20, at: '2026-11-24T11:00:00.000Z' })])[0];
  assert.equal(c.mayHaveClosed, true);
  assert.match(verificationTask(c), /now blocked/);
});

test('reports minutes apart are simultaneous: no claim that the way changed', () => {
  const c = findContradictions([
    obs('a', 'blocked', { at: '2026-11-24T10:00:00.000Z' }),
    obs('b', 'open', { dNorth: 40, at: '2026-11-24T10:04:00.000Z' }),
  ])[0];
  assert.equal(c.mayHaveCleared, false);
  assert.equal(c.mayHaveClosed, false);
  assert.match(verificationTask(c), /disagree/);
});
