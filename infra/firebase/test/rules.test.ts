/**
 * Firestore rules tests. Run inside the emulator:
 *   npm run test:rules -w infra/firebase
 */
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, test } from 'node:test';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { createEnvelope, signEnvelope, webCryptoSigner, type EventType } from '@beacongrid/mesh-core';
import { doc, serverTimestamp, setDoc, getDoc, updateDoc, deleteDoc, writeBatch } from 'firebase/firestore';

const INC = 'demo-quake-001';
let env: RulesTestEnvironment;

before(async () => {
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8085').split(':');
  env = await initializeTestEnvironment({
    projectId: 'demo-beacongrid',
    firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8'), host, port: Number(port) },
  });
});
after(async () => env?.cleanup());

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, `incidents/${INC}`), { name: 'Demo quake' });
    await setDoc(doc(db, `incidents/${INC}/private/config`), { joinCode: 'field-code', commanderCode: 'command-code' });
  });
});

const db = (uid: string | null) => (uid ? env.authenticatedContext(uid).firestore() : env.unauthenticatedContext().firestore());

async function join(uid: string, role: 'responder' | 'commander', code: string) {
  return setDoc(doc(db(uid), `incidents/${INC}/members/${uid}`), {
    role,
    deviceId: `dev-${uid}`,
    label: uid,
    joinCode: code,
    joinedAt: serverTimestamp(),
  });
}

async function sealed(eventType: EventType, payload: Record<string, unknown>, incidentId = INC) {
  return createEnvelope({ incidentId, authorDeviceId: 'android-02', eventType, payload });
}

function upload(uid: string, e: Record<string, unknown> & { eventId: string }, path = `incidents/${INC}/events/${e.eventId}`) {
  return setDoc(doc(db(uid), path), { ...e, uploadedBy: uid, uploadedAt: serverTimestamp() });
}

test('joining needs a valid code for the claimed role, as yourself, once', async () => {
  await assertFails(join('alice', 'responder', 'wrong'));
  await assertFails(join('alice', 'commander', 'field-code'), 'field code cannot make a commander');
  await assertFails(setDoc(doc(db('mallory'), `incidents/${INC}/members/alice`), { role: 'responder', deviceId: 'x', label: 'x', joinCode: 'field-code', joinedAt: serverTimestamp() }));
  await assertSucceeds(join('alice', 'responder', 'field-code'));
  await assertFails(updateDoc(doc(db('alice'), `incidents/${INC}/members/alice`), { role: 'commander' }), 'no role escalation');
  await assertFails(deleteDoc(doc(db('alice'), `incidents/${INC}/members/alice`)));
  await assertFails(getDoc(doc(db('alice'), `incidents/${INC}/private/config`)), 'join codes are never readable');
});

test('non-members and signed-out users can neither read nor write an incident', async () => {
  const e = await sealed('observation.created', { observationId: 'obs-1', kind: 'note', humanStatement: 'x' });
  await assertFails(upload('stranger', e));
  await assertFails(getDoc(doc(db('stranger'), `incidents/${INC}/events/${e.eventId}`)));
  await assertFails(getDoc(doc(db(null), `incidents/${INC}`)));
  await join('alice', 'responder', 'field-code');
  await assertSucceeds(upload('alice', e));
  await assertFails(getDoc(doc(db('stranger'), `incidents/${INC}/events/${e.eventId}`)));
  await assertSucceeds(getDoc(doc(db('alice'), `incidents/${INC}/events/${e.eventId}`)));
});

test('a member gateway can upload events authored by other devices, but the journal is append-only', async () => {
  await join('alice', 'responder', 'field-code');
  const e = await sealed('observation.created', { observationId: 'obs-2', kind: 'photo', humanStatement: 'Road blocked' });
  await assertSucceeds(upload('alice', e));
  await assertFails(upload('alice', e), 'second write to the same eventId is an update');
  await assertFails(updateDoc(doc(db('alice'), `incidents/${INC}/events/${e.eventId}`), { payload: { tampered: true } }));
  await assertFails(deleteDoc(doc(db('alice'), `incidents/${INC}/events/${e.eventId}`)));
});

test('envelopes must be well formed and filed under their own id and incident', async () => {
  await join('alice', 'responder', 'field-code');
  const e = await sealed('observation.created', { observationId: 'obs-3', kind: 'note', humanStatement: 'x' });
  await assertFails(upload('alice', e, `incidents/${INC}/events/01ARZ3NDEKTSV4RRFFQ69G5FAV`), 'id mismatch');
  await assertFails(upload('alice', { ...e, schemaVersion: 1 }));
  await assertFails(upload('alice', { ...e, contentHash: 'md5:abc' }));
  await assertFails(upload('alice', { ...e, eventType: 'admin.grant' }));
  await assertFails(upload('alice', { ...e, extra: 1 }));
  const other = await sealed('observation.created', { observationId: 'obs-4', kind: 'note', humanStatement: 'x' }, 'other-incident');
  await assertFails(upload('alice', other), 'wrong incident');
  await assertFails(setDoc(doc(db('alice'), `incidents/${INC}/events/${e.eventId}`), { ...e, uploadedBy: 'someone-else', uploadedAt: serverTimestamp() }));
});

test('only a commander can approve a task or decide on a lead', async () => {
  await join('alice', 'responder', 'field-code');
  await join('carol', 'commander', 'command-code');
  const task = await sealed('task.created', { taskId: 't1', description: 'Verify the north entrance', approvedBy: 'carol' });
  const disp = await sealed('lead.disposition', { leadId: 'l1', disposition: 'accepted', by: 'carol' });
  await assertFails(upload('alice', task));
  await assertFails(upload('alice', disp));
  await assertSucceeds(upload('carol', task));
  await assertSucceeds(upload('carol', disp));
  const status = await sealed('task.status', { taskId: 't1', status: 'acknowledged' });
  await assertSucceeds(upload('alice', status), 'responders report task status');
});

test('photo blobs are content-addressed, bounded and immutable', async () => {
  await join('alice', 'responder', 'field-code');
  const hex = 'a'.repeat(64);
  const blob = { hash: `sha256:${hex}`, mime: 'image/jpeg', size: 3, dataB64: 'AAAA', uploadedBy: 'alice', uploadedAt: serverTimestamp() };
  await assertFails(setDoc(doc(db('alice'), `incidents/${INC}/blobs/${'b'.repeat(64)}`), blob), 'hash must match id');
  await assertFails(setDoc(doc(db('alice'), `incidents/${INC}/blobs/${hex}`), { ...blob, mime: 'text/html' }));
  await assertFails(setDoc(doc(db('alice'), `incidents/${INC}/blobs/${hex}`), { ...blob, size: 5_000_000 }));
  await assertSucceeds(setDoc(doc(db('alice'), `incidents/${INC}/blobs/${hex}`), blob));
  await assertFails(updateDoc(doc(db('alice'), `incidents/${INC}/blobs/${hex}`), { dataB64: 'BBBB' }));
  await assertFails(getDoc(doc(db('stranger'), `incidents/${INC}/blobs/${hex}`)));
});

function createRun(uid: string, runId: string, createdBy = uid) {
  const d = db(uid);
  const b = writeBatch(d);
  b.set(doc(d, `incidents/${runId}`), { kind: 'demo-run', title: 'Demo run', createdBy, createdAt: serverTimestamp() });
  b.set(doc(d, `incidents/${runId}/members/${uid}`), { role: 'commander', deviceId: `dev-${uid}`, label: uid, joinedAt: serverTimestamp() });
  return b.commit();
}

test('anyone signed in can start a demo run they alone command; nobody can take over a run', async () => {
  await assertFails(createRun('alice', 'not-a-run-id'), 'only run-xxxxxxxx ids');
  await assertFails(createRun('alice', 'run-aaaaaaaa', 'bob'), 'cannot create a run in someone else\'s name');
  await assertSucceeds(createRun('alice', 'run-aaaaaaaa'));
  await assertSucceeds(getDoc(doc(db('alice'), 'incidents/run-aaaaaaaa')));
  // The run exists now: joining it as commander without its creation batch fails, as does re-creating it.
  await assertFails(setDoc(doc(db('bob'), 'incidents/run-aaaaaaaa/members/bob'), { role: 'commander', deviceId: 'x', label: 'x', joinedAt: serverTimestamp() }));
  await assertFails(createRun('bob', 'run-aaaaaaaa'));
  await assertFails(getDoc(doc(db('bob'), 'incidents/run-aaaaaaaa')));
  // A commander membership alone, without creating the incident in the same batch, is refused.
  await assertFails(setDoc(doc(db('bob'), 'incidents/run-bbbbbbbb/members/bob'), { role: 'commander', deviceId: 'x', label: 'x', joinedAt: serverTimestamp() }));
  // The creator can upload commander-only events.
  const t = await sealed('task.created', { taskId: 't1', description: 'Check the bridge', approvedBy: 'Sam' }, 'run-aaaaaaaa');
  await assertSucceeds(upload('alice', t, `incidents/run-aaaaaaaa/events/${t.eventId}`));
});

test('a signature, when present, must have the es256 wire form', async () => {
  await join('alice', 'responder', 'field-code');
  const signed = await signEnvelope(await sealed('observation.created', { observationId: 'obs-5', kind: 'note', humanStatement: 'x' }), await webCryptoSigner());
  await assertSucceeds(upload('alice', signed));
  const e = await sealed('observation.created', { observationId: 'obs-6', kind: 'note', humanStatement: 'x' });
  await assertFails(upload('alice', { ...e, signature: 'x'.repeat(5000) }));
  await assertFails(upload('alice', { ...e, signature: 'ed25519:abc' }));
});

test('anyone in the incident can post a message; only a commander can upload a broadcast', async () => {
  await join('alice', 'responder', 'field-code');
  await join('carol', 'commander', 'command-code');
  const msg = await sealed('message.posted', { messageId: 'm1', text: 'Need a chainsaw', to: 'all' });
  await assertSucceeds(upload('alice', msg));
  const b = await sealed('broadcast.issued', { broadcastId: 'b1', text: 'Avoid Elm St', priority: 'urgent', issuedBy: 'Carol' });
  await assertFails(upload('alice', b));
  await assertSucceeds(upload('carol', b));
});
