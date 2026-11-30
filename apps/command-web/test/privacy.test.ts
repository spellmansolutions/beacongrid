import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEnvelope, type EventType } from '@beacongrid/mesh-core';
import { heldFromCloud } from '../src/cloud/privacy.ts';

test('the gateway holds back person-related reports, everything about them and their photos', async () => {
  const mk = (eventType: EventType, payload: Record<string, unknown>) => createEnvelope({ incidentId: 'run-x', authorDeviceId: 'a', eventType, payload });
  const person = await mk('observation.created', { observationId: 'obs-p', privacyClass: 'person_related', kind: 'photo', humanStatement: 'x', evidenceHashes: ['sha256:p'] });
  const tag = await mk('ai.suggestion', { observationId: 'obs-p', purpose: 'capture_tags' });
  const general = await mk('observation.created', { observationId: 'obs-g', privacyClass: 'general', kind: 'photo', humanStatement: 'y', evidenceHashes: ['sha256:g'] });
  const task = await mk('task.created', { taskId: 't', observationIds: ['obs-p', 'obs-g'], approvedBy: 'S', description: 'd' });
  const held = heldFromCloud([person, tag, general, task]);
  assert.deepEqual(
    [...held.eventIds].sort(),
    [person.eventId, tag.eventId, task.eventId].sort(),
  );
  assert.deepEqual([...held.blobHashes], ['sha256:p']);
});

test('person-related chat messages and their photos stay off the cloud too', async () => {
  const mk = (payload: Record<string, unknown>) => createEnvelope({ incidentId: 'run-x', authorDeviceId: 'a', eventType: 'message.posted', payload });
  const person = await mk({ messageId: 'm1', text: 'x', privacyClass: 'person_related', evidenceHashes: ['sha256:m'] });
  const general = await mk({ messageId: 'm2', text: 'y', privacyClass: 'general' });
  const held = heldFromCloud([person, general]);
  assert.deepEqual([...held.eventIds], [person.eventId]);
  assert.deepEqual([...held.blobHashes], ['sha256:m']);
});

test('location check-ins stay off the cloud', async () => {
  const c = await createEnvelope({ incidentId: 'run-x', authorDeviceId: 'a', eventType: 'device.checkin', payload: { location: { latE7: 1, lonE7: 1, accuracyM: 5, simulated: true } } });
  assert.deepEqual([...heldFromCloud([c]).eventIds], [c.eventId]);
});

test('comments on a person-related report, or marked person-related, stay off the cloud', async () => {
  const mk = (eventType: 'observation.created' | 'comment.added', payload: Record<string, unknown>) => createEnvelope({ incidentId: 'run-x', authorDeviceId: 'a', eventType, payload });
  const person = await mk('observation.created', { observationId: 'op', privacyClass: 'person_related' });
  const onPerson = await mk('comment.added', { commentId: 'c1', target: { type: 'observation', id: 'op' }, text: 'x' });
  const marked = await mk('comment.added', { commentId: 'c2', target: { type: 'task', id: 't' }, text: 'y', privacyClass: 'person_related' });
  const general = await mk('observation.created', { observationId: 'og' });
  const plain = await mk('comment.added', { commentId: 'c3', target: { type: 'observation', id: 'og' }, text: 'z' });
  const held = heldFromCloud([person, general, onPerson, marked, plain]).eventIds;
  assert.ok(held.has(onPerson.eventId) && held.has(marked.eventId) && !held.has(plain.eventId));
});

test('SOS events and person-related place pins stay off the cloud', async () => {
  const mk = (eventType: EventType, payload: Record<string, unknown>) =>
    createEnvelope({ incidentId: 'run-x', authorDeviceId: 'a', eventType, payload });
  const loc = { latE7: 1, lonE7: 2, accuracyM: 5, simulated: true };
  const raised = await mk('sos.raised', { sosId: 's1', location: loc });
  const ack = await mk('sos.acknowledged', { sosId: 's1', by: 'Sam' });
  const pin = await mk('place.pinned', {
    placeId: 'p1',
    title: 'Mrs X',
    privacyClass: 'person_related',
    location: loc,
    kind: 'info',
  });
  const generalPin = await mk('place.pinned', {
    placeId: 'p2',
    title: 'Water',
    privacyClass: 'general',
    location: loc,
    kind: 'resource',
  });
  const held = heldFromCloud([raised, ack, pin, generalPin]).eventIds;
  assert.ok(held.has(raised.eventId) && held.has(ack.eventId) && held.has(pin.eventId));
  assert.ok(!held.has(generalPin.eventId));
});

test('task.status and general follow-ups of a person-related report stay off the cloud', async () => {
  const mk = (eventType: EventType, payload: Record<string, unknown>) =>
    createEnvelope({ incidentId: 'run-x', authorDeviceId: 'a', eventType, payload });
  const person = await mk('observation.created', { observationId: 'op', privacyClass: 'person_related' });
  const task = await mk('task.created', { taskId: 't', observationIds: ['op'], approvedBy: 'Sam', description: 'd' });
  const status = await mk('task.status', { taskId: 't', status: 'done', outcome: 'cleared', note: 'ok' });
  const followUp = await mk('observation.created', {
    observationId: 'ofu',
    privacyClass: 'general',
    followsUp: 'op',
    humanStatement: 'found them',
    evidenceHashes: ['sha256:fu'],
  });
  const held = heldFromCloud([person, task, status, followUp]);
  assert.ok(held.eventIds.has(status.eventId));
  assert.ok(held.eventIds.has(followUp.eventId));
  assert.ok(held.blobHashes.has('sha256:fu'));
});


test('privacy follows report-back chains and mesh-only threads independently of arrival order', async () => {
  const mk = (eventType: EventType, payload: Record<string, unknown>) =>
    createEnvelope({ incidentId: 'run-x', authorDeviceId: 'a', eventType, payload });
  const root = await mk('observation.created', { observationId: 'root', privacyClass: 'person_related' });
  const first = await mk('observation.created', { observationId: 'first', followsUp: 'root' });
  const second = await mk('observation.created', { observationId: 'second', followsUp: 'first' });
  const task = await mk('task.created', { taskId: 'task', observationIds: ['second'] });
  const report = await mk('observation.created', { observationId: 'report', taskId: 'task', evidenceHashes: ['sha256:report'] });
  const outcome = await mk('task.status', { taskId: 'task', status: 'done', reportObservationId: 'report' });
  const pin = await mk('place.pinned', { placeId: 'private', privacyClass: 'person_related' });
  const retired = await mk('place.retired', { placeId: 'private', note: 'sensitive detail' });
  const onPlace = await mk('comment.added', { target: { type: 'place', id: 'private' }, evidenceHashes: ['sha256:comment'] });
  const onTask = await mk('comment.added', { target: { type: 'task', id: 'task' } });
  const onSos = await mk('comment.added', { target: { type: 'sos', id: 'sos' } });
  const publicPin = await mk('place.pinned', { placeId: 'public' });
  const publicComment = await mk('comment.added', { target: { type: 'place', id: 'public' } });
  const privateEvents = [root, first, second, task, report, outcome, pin, retired, onPlace, onTask, onSos];
  for (const events of [privateEvents, [...privateEvents].reverse()]) {
    const { eventIds, blobHashes } = heldFromCloud([...events, publicPin, publicComment]);
    assert.deepEqual(eventIds, new Set(privateEvents.map((e) => e.eventId)));
    assert.deepEqual(blobHashes, new Set(['sha256:report', 'sha256:comment']));
  }
});

test('dependent events wait for missing records and release when the records are public', async () => {
  const mk = (eventType: EventType, payload: Record<string, unknown>) =>
    createEnvelope({ incidentId: 'run-x', authorDeviceId: 'a', eventType, payload });
  const report = await mk('observation.created', { observationId: 'child', followsUp: 'parent' });
  const suggestion = await mk('ai.suggestion', { observationId: 'child' });
  const parent = await mk('observation.created', { observationId: 'parent' });
  assert.deepEqual(heldFromCloud([report, suggestion]).eventIds, new Set([report.eventId, suggestion.eventId]));
  assert.equal(heldFromCloud([report, suggestion, parent]).eventIds.size, 0);
});


test('legacy SOS chat details and replies stay on the mesh', async () => {
  const mk = (payload: Record<string, unknown>) =>
    createEnvelope({ incidentId: 'run-x', authorDeviceId: 'a', eventType: 'message.posted', payload });
  const sos = await mk({ messageId: 'sos', text: 'SOS update (s1): injury' });
  const reply = await mk({ messageId: 'r', replyTo: 'sos', text: 'Coming to you' });
  const plain = await mk({ messageId: 'p', text: 'Road closed' });
  assert.deepEqual(heldFromCloud([reply, plain, sos]).eventIds, new Set([sos.eventId, reply.eventId]));
});
