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
  assert.deepEqual([...held.eventIds].sort(), [person.eventId, tag.eventId].sort());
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
  const plain = await mk('comment.added', { commentId: 'c3', target: { type: 'task', id: 't' }, text: 'z' });
  const held = heldFromCloud([person, onPerson, marked, plain]).eventIds;
  assert.ok(held.has(onPerson.eventId) && held.has(marked.eventId) && !held.has(plain.eventId));
});
