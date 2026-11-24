import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEnvelope, projectIncident, type EventType } from '@beacongrid/mesh-core';
import { teamRows } from '../src/state/team.ts';

test('roster: in range beats silence; overdue after the threshold, sorted first; this station left out', async () => {
  const now = new Date('2026-11-24T12:00:00.000Z');
  const mk = (eventType: EventType, author: string, min: number, payload: Record<string, unknown> = {}) =>
    createEnvelope({ incidentId: 'run-x', authorDeviceId: author, eventType, payload, now: new Date(now.getTime() - min * 60_000) });
  const view = projectIncident([
    await mk('device.checkin', 'android-1', 22, { location: { latE7: 1, lonE7: 1, accuracyM: 5, simulated: true } }),
    await mk('device.checkin', 'ios-1', 30),
    await mk('device.checkin', 'field-2', 3),
    await mk('device.named', 'android-1', 40, { name: 'Sam' }),
    await mk('device.checkin', 'web-1', 1),
  ]);
  const rows = teamRows(view, {
    peers: [{ deviceId: 'ios-1', role: 'responder', caps: 'text', compatible: true }],
    heard: new Map([['field-2', { at: new Date(now.getTime() - 60_000), via: 'ios-1' }]]),
    now,
    overdueMin: 15,
    stationId: 'web-1',
  });
  assert.deepEqual(rows.map((r) => [r.deviceId, r.state, r.silentMin]), [['android-1', 'overdue', 22], ['field-2', 'heard', 1], ['ios-1', 'in-range', 30]]);
  assert.equal(rows[0].label, 'Sam (android-1)');
  assert.equal(rows[0].positionAgeMin, 22);
  assert.equal(rows[1].via, 'ios-1');
});
