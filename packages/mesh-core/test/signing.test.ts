import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  authorKeys,
  computeContentHash,
  createEnvelope,
  MemoryStore,
  MeshNode,
  signEnvelope,
  verifyEnvelope,
  verifySignature,
  webCryptoSigner,
} from '../src/index.ts';
import type { EventEnvelope, PeerLink, WireMessage } from '../src/index.ts';

const INCIDENT = 'demo-quake-001';

const report = (author: string, statement: string) =>
  createEnvelope({
    incidentId: INCIDENT,
    authorDeviceId: author,
    eventType: 'observation.created',
    payload: { observationId: `obs-${statement.length}`, humanStatement: statement },
  });

test('a signed envelope verifies; altering it, even with a recomputed hash, does not', async () => {
  const signer = await webCryptoSigner();
  const env = await signEnvelope(await report('alpha-01', 'North entrance blocked'), signer);
  assert.match(env.signature!, /^es256:[A-Za-z0-9_-]{87}\.[A-Za-z0-9_-]{86}$/);
  assert.equal(await verifySignature(env), true);
  assert.deepEqual(await verifyEnvelope(env, INCIDENT), { ok: true });

  // A relay rewrites the statement and fixes up the hash so the integrity check passes.
  const forged = { ...env, payload: { ...env.payload, humanStatement: 'North entrance is open' } } as EventEnvelope;
  forged.contentHash = await computeContentHash(forged);
  assert.deepEqual(await verifyEnvelope(forged, INCIDENT), { ok: false, reason: 'bad signature' });

  // Garbage in the signature field is rejected, not ignored.
  assert.deepEqual(await verifyEnvelope({ ...env, signature: 'es256:abc.def' }, INCIDENT), { ok: false, reason: 'bad signature' });
  // No signature at all is still accepted (older clients); HQ flags it.
  assert.deepEqual(await verifyEnvelope({ ...env, signature: null }, INCIDENT), { ok: true });
});

test('a MeshNode with a signer signs what it authors, and a forged relay is dropped at the next hop', async () => {
  const signer = await webCryptoSigner();
  const a = new MeshNode({ deviceId: 'alpha', incidentId: INCIDENT, role: 'field', caps: 'none', store: new MemoryStore(), signer });
  const env = await a.append('observation.created', { observationId: 'obs-1', humanStatement: 'Bridge out' });
  assert.equal(await verifySignature(env), true);

  const b = new MeshNode({ deviceId: 'bravo', incidentId: INCIDENT, role: 'command', caps: 'none', store: new MemoryStore() });
  const rejected: string[] = [];
  b.on('rejected', (r) => rejected.push(r));
  const forged = { ...env, payload: { ...env.payload, humanStatement: 'Bridge fine' } } as EventEnvelope;
  forged.contentHash = await computeContentHash(forged);
  assert.equal(await b.importEvents([forged]), 0);
  assert.deepEqual(rejected, ['bad signature']);
  assert.equal(await b.importEvents([env]), 1);
});

test('HQ provenance: signed, unsigned, stripped and key conflicts, independent of arrival order', async () => {
  const alpha = await webCryptoSigner();
  const impostor = await webCryptoSigner();
  const a1 = await signEnvelope(await report('alpha', 'one'), alpha);
  const a2 = await signEnvelope(await report('alpha', 'two two'), alpha);
  const stripped = { ...(await signEnvelope(await report('alpha', 'three 3'), alpha)), signature: null };
  const seed = await report('seed-team-a', 'seed report');
  const c1 = await signEnvelope(await report('charlie', 'c one'), await webCryptoSigner());
  const c2 = await signEnvelope(await report('charlie', 'c two!'), impostor);

  const all = [a1, a2, stripped, seed, c1, c2];
  for (const order of [all, [...all].reverse()]) {
    const { provenance, keys } = await authorKeys(order);
    assert.equal(provenance.get(a1.eventId)!.status, 'signed');
    assert.equal(provenance.get(a2.eventId)!.status, 'signed');
    assert.equal(provenance.get(a1.eventId)!.keyId, provenance.get(a2.eventId)!.keyId);
    assert.equal(provenance.get(stripped.eventId)!.status, 'stripped');
    assert.equal(provenance.get(seed.eventId)!.status, 'unsigned');
    assert.equal(provenance.get(c1.eventId)!.status, 'key-conflict');
    assert.equal(provenance.get(c2.eventId)!.status, 'key-conflict');
    assert.equal(keys.get('charlie')!.length, 2);
  }
});

test('signed events cross a relay that does not sign, and still verify at the far end', async () => {
  const signer = await webCryptoSigner();
  const mk = (id: string, s?: typeof signer) =>
    new MeshNode({ deviceId: id, incidentId: INCIDENT, role: 'field', caps: 'none', store: new MemoryStore(), signer: s });
  const [a, relay, c] = [mk('a', signer), mk('relay'), mk('c')];
  const wire = (x: MeshNode, y: MeshNode) => {
    const link = (to: MeshNode, fromId: string): PeerLink => ({
      send: (m: WireMessage) => queueMicrotask(() => to.receive(fromId, JSON.parse(JSON.stringify(m)))),
    });
    x.connectPeer(y.deviceId, link(y, x.deviceId));
    y.connectPeer(x.deviceId, link(x, y.deviceId));
  };
  wire(a, relay);
  wire(relay, c);
  const env = await a.append('observation.created', { observationId: 'obs-9', humanStatement: 'Gas smell' });
  for (let i = 0; i < 50 && !(await c.store.getEvent(env.eventId)); i++) await new Promise((r) => setTimeout(r, 5));
  const got = await c.store.getEvent(env.eventId);
  assert.ok(got);
  assert.equal(got.signature, env.signature);
  assert.equal(await verifySignature(got), true);
});
