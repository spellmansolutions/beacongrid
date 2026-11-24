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
