/**
 * Projection oracles for the hypothesis lab.
 * Wave 1 (F*): must hold on the fixed tree. Wave 2 (O*): desired behavior for open bugs.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEnvelope, projectIncident, type EventEnvelope } from '../../packages/mesh-core/src/index.ts';

const INCIDENT = 'hyp-lab';
const t = (m: number) => new Date(Date.UTC(2026, 10, 25, 6, m));
const mk = (
  eventType: EventEnvelope['eventType'],
  author: string,
  payload: Record<string, unknown>,
  m: number,
) =>
  createEnvelope({
    incidentId: INCIDENT,
    authorDeviceId: author,
    eventType,
    payload,
    now: t(m),
  });

// ---- Wave 1: claimed fixed -------------------------------------------------

test('F1 projection: reopen after report-back clears outcome', async () => {
  const events = [
    await mk('task.created', 'web', { taskId: 't1', description: 'x', observationIds: [], approvedBy: 'Sam' }, 1),
    await mk('task.status', 'b', { taskId: 't1', status: 'done', outcome: 'cleared', note: 'ok' }, 2),
    await mk('task.status', 'b', { taskId: 't1', status: 'in_progress' }, 3),
  ];
  const task = projectIncident(events).tasks.get('t1')!;
  assert.equal(task.status, 'in_progress');
  assert.equal(task.outcome, null, 'F1: sticky outcome after reopen');
});

test('F2 projection: self-followsUp is ignored', async () => {
  const events = [
    await mk('observation.created', 'a', { observationId: 'self', humanStatement: 'loop', followsUp: 'self' }, 1),
  ];
  const o = projectIncident(events).observations.get('self')!;
  assert.equal(o.followsUp, null, 'F2: self-followsUp must be null');
  assert.deepEqual(o.followUpIds, [], 'F2: must not appear in own followUpIds');
});

test('F3 projection: lat-only observation location is dropped', async () => {
  const events = [
    await mk('observation.created', 'a', { observationId: 'o1', humanStatement: 'x', location: { latE7: 1 } }, 1),
  ];
  assert.equal(projectIncident(events).observations.get('o1')!.location, null, 'F3');
});

test('O5 projection: mutual followsUp cycle should not pollute both sides', async () => {
  // Desired: either drop the cycle edges, or keep one direction — never mutual self-pollution loops
  // that list each other when both claim followsUp of the other.
  const events = [
    await mk('observation.created', 'a', { observationId: 'a1', humanStatement: 'A', followsUp: 'b1' }, 1),
    await mk('observation.created', 'b', { observationId: 'b1', humanStatement: 'B', followsUp: 'a1' }, 2),
  ];
  const view = projectIncident(events);
  const aFollows = view.observations.get('a1')!.followUpIds;
  const bFollows = view.observations.get('b1')!.followUpIds;
  // Characterization of desired policy: break cycles (neither side lists the other).
  assert.deepEqual(aFollows, [], 'O5: cycle A←B should not list B under A');
  assert.deepEqual(bFollows, [], 'O5: cycle B←A should not list A under B');
  assert.equal(view.observations.get('a1')!.followsUp, null);
  assert.equal(view.observations.get('b1')!.followsUp, null);
});
