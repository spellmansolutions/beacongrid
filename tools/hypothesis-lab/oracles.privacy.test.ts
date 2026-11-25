/**
 * Privacy oracles for the hypothesis lab.
 * F4 must pass on fixed tree. O1–O4 characterize open gaps (desired holds).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEnvelope, type EventType } from '../../packages/mesh-core/src/index.ts';
import { heldFromCloud } from '../../apps/command-web/src/cloud/privacy.ts';
import { briefingPrompt, briefingInput } from '../../apps/command-web/src/ai/briefing.ts';
import type { ObservationView } from '../../packages/mesh-core/src/index.ts';

const mk = (eventType: EventType, payload: Record<string, unknown>) =>
  createEnvelope({ incidentId: 'hyp-lab', authorDeviceId: 'a', eventType, payload });

test('F4 privacy: task citing person-related observation is held', async () => {
  const person = await mk('observation.created', {
    observationId: 'obs-p',
    privacyClass: 'person_related',
    kind: 'note',
    humanStatement: 'Mrs X',
  });
  const task = await mk('task.created', {
    taskId: 't',
    observationIds: ['obs-p'],
    approvedBy: 'Sam',
    description: 'Find Mrs X',
  });
  const held = heldFromCloud([person, task]);
  assert.ok(held.eventIds.has(task.eventId), 'F4: person-linked task must be held');
});

test('O1 privacy: SOS location events held like check-ins', async () => {
  const loc = { latE7: 1, lonE7: 2, accuracyM: 5, simulated: true };
  const raised = await mk('sos.raised', { sosId: 's1', location: loc, reasons: ['injury'] });
  const ack = await mk('sos.acknowledged', { sosId: 's1', by: 'Sam' });
  const resolved = await mk('sos.resolved', { sosId: 's1', by: 'Sam' });
  const checkin = await mk('device.checkin', { location: loc });
  const held = heldFromCloud([raised, ack, resolved, checkin]);
  assert.ok(held.eventIds.has(checkin.eventId), 'check-in held (control)');
  assert.ok(held.eventIds.has(raised.eventId), 'O1: sos.raised should be held');
  assert.ok(held.eventIds.has(ack.eventId), 'O1: sos.acknowledged should be held');
  assert.ok(held.eventIds.has(resolved.eventId), 'O1: sos.resolved should be held');
});

test('O2 privacy: task.status and report-back on person-linked task held', async () => {
  const person = await mk('observation.created', {
    observationId: 'obs-p',
    privacyClass: 'person_related',
    kind: 'note',
    humanStatement: 'x',
  });
  const task = await mk('task.created', {
    taskId: 't',
    observationIds: ['obs-p'],
    approvedBy: 'Sam',
    description: 'd',
  });
  const status = await mk('task.status', {
    taskId: 't',
    status: 'done',
    outcome: 'found',
    note: 'Found Mrs X at the library',
  });
  const followUp = await mk('observation.created', {
    observationId: 'obs-fu',
    privacyClass: 'general',
    kind: 'note',
    humanStatement: 'Found Mrs X',
    followsUp: 'obs-p',
    taskId: 't',
  });
  const held = heldFromCloud([person, task, status, followUp]);
  assert.ok(held.eventIds.has(status.eventId), 'O2: task.status on person task held');
  assert.ok(
    held.eventIds.has(followUp.eventId),
    'O2: follow-up report of a person obs should be held (even if marked general)',
  );
});

test('O3 privacy: place.pinned is held when text looks person-related OR has privacyClass', async () => {
  const pin = await mk('place.pinned', {
    placeId: 'p1',
    kind: 'info',
    priority: 'urgent',
    title: 'Missing person last seen',
    text: 'Mrs X, red coat',
    location: { latE7: 1, lonE7: 2, accuracyM: 10, simulated: true },
    privacyClass: 'person_related',
  });
  const held = heldFromCloud([pin]);
  assert.ok(held.eventIds.has(pin.eventId), 'O3: person-related place pin held');
});

test('P1 privacy: thread subjects for tasks and places stay generic', async () => {
  const { readFileSync } = await import('node:fs');
  const { join, dirname } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
  const tasks = readFileSync(join(root, 'apps/command-web/src/ui/TasksPanel.tsx'), 'utf8');
  const places = readFileSync(join(root, 'apps/command-web/src/ui/PlacesPanel.tsx'), 'utf8');
  // Must not pass raw task description / place title into CommentThread subject.
  assert.doesNotMatch(tasks, /subject=\{t\.description\}/);
  assert.match(tasks, /subject=\{`task \(/);
  assert.doesNotMatch(places, /subject=\{`\$\{label\(p\.kind\)\}: \$\{p\.title\}`\}/);
  assert.match(places, /person-related place note|place note \(/);
});

test('O4 privacy: briefing prompt does not include responder position metres', () => {
  const obs: ObservationView = {
    observationId: 'o1',
    createdEventId: 'e1',
    authorDeviceId: 'a',
    occurredAt: '2026-11-25T06:00:00.000Z',
    recordedAt: '2026-11-25T06:00:00.000Z',
    kind: 'note',
    humanStatement: 'Road blocked',
    location: { latE7: 377749000, lonE7: -1224194000, accuracyM: 10, simulated: true },
    privacyClass: 'general',
    evidenceHashes: [],
    suggestions: [],
    confirmed: null,
    aiDisagreement: false,
    cloudAccepted: false,
    followsUp: null,
    taskId: null,
    followUpIds: [],
  };
  const input = briefingInput(
    [obs],
    { lat: 37.7749, lon: -122.4194 },
    undefined,
    [{ minutesSilent: 40, lastPositionMetres: '120 E, 30 N' }],
    [{ minutesAgo: 5, positionMetres: '50 E, 10 N', reasons: ['injury'] }],
  );
  const prompt = briefingPrompt(input);
  // Responder positions must not reach any model; report metres-from-centre may still appear.
  assert.doesNotMatch(prompt, /120 E, 30 N|50 E, 10 N|lastPositionMetres/, 'O4');
  assert.doesNotMatch(prompt, /"positionMetres":"50 E/);
});
