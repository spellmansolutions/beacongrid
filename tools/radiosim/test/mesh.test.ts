import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MemoryStore, MeshNode } from '@beacongrid/mesh-core';
import type { EventEnvelope, ModelCaps, WireMessage } from '@beacongrid/mesh-core';
import { connectRadioSim } from '@beacongrid/mesh-core/radiosim';
import { attachNode, settle } from '../src/attach.ts';
import { startRadioSim } from '../src/server.ts';
import { RadioSim } from '../src/sim.ts';

const INCIDENT = 'demo-quake-001';

function makeNode(deviceId: string, caps: ModelCaps = 'none', incidentId = INCIDENT): MeshNode {
  return new MeshNode({ deviceId, incidentId, role: 'responder', caps, store: new MemoryStore() });
}

async function ids(node: MeshNode): Promise<string[]> {
  return (await node.store.listEventIds()).sort();
}

function note(n: number): Record<string, unknown> {
  return { observationId: `obs-${n}`, kind: 'note', humanStatement: `Report ${n}`, privacyClass: 'general' };
}

test('two devices in range converge, and the author sees the peer acknowledgement', async () => {
  const sim = new RadioSim();
  const a = makeNode('alpha');
  const b = makeNode('bravo');
  const e1 = await a.append('observation.created', note(1)); // written before any link exists
  attachNode(sim, a);
  attachNode(sim, b);
  await settle([a, b]);
  const e2 = await b.append('observation.created', note(2)); // written while linked
  await settle([a, b]);

  assert.deepEqual(await ids(a), [e1.eventId, e2.eventId].sort());
  assert.deepEqual(await ids(a), await ids(b));
  assert.deepEqual(await a.store.getAcks(e1.eventId), ['bravo']);
  assert.deepEqual(await b.store.getAcks(e2.eventId), ['alpha']);
});

test('replaying the same envelope ten times yields one logical observation', async () => {
  const a = makeNode('alpha');
  const b = makeNode('bravo');
  const sent: WireMessage[] = [];
  a.connectPeer('bravo', { send: (m) => sent.push(m) });
  b.connectPeer('alpha', { send: () => {} });
  b.receive('alpha', { t: 'hello', v: 1, incidentId: INCIDENT, deviceId: 'alpha', role: 'responder', caps: 'none' });
  const env = await a.append('observation.created', note(1));
  let stored = 0;
  b.on('event', () => stored++);
  for (let i = 0; i < 10; i++) b.receive('alpha', { t: 'events', events: [structuredClone(env)] });
  await b.idle();
  assert.equal(stored, 1);
  assert.deepEqual(await ids(b), [env.eventId]);
});

test('store-and-forward: a record crosses a line of devices that never all meet', async () => {
  const sim = new RadioSim({ rangeM: 100 });
  const a = makeNode('alpha');
  const b = makeNode('bravo');
  const c = makeNode('charlie');
  attachNode(sim, a, { x: 0, y: 0 });
  attachNode(sim, b, { x: 80, y: 0 });
  attachNode(sim, c, { x: 160, y: 0 }); // out of alpha's range
  assert.equal(sim.linked('alpha', 'charlie'), false);

  const env = await a.append('observation.created', note(1));
  await settle([a, b, c]);
  assert.deepEqual(await ids(c), [env.eventId], 'charlie got it through bravo');
});

test('a partition heals: both sides keep working offline, then converge', async () => {
  const sim = new RadioSim({ rangeM: 100 });
  const nodes = ['alpha', 'bravo', 'charlie', 'delta'].map((id) => makeNode(id));
  const [a, b, c, d] = nodes;
  attachNode(sim, a, { x: 0, y: 0 });
  attachNode(sim, b, { x: 50, y: 0 });
  attachNode(sim, c, { x: 500, y: 0 });
  attachNode(sim, d, { x: 550, y: 0 });

  for (let i = 0; i < 5; i++) await a.append('observation.created', note(i));
  for (let i = 5; i < 10; i++) await d.append('observation.created', note(i));
  await settle(nodes);
  assert.equal((await ids(b)).length, 5);
  assert.equal((await ids(c)).length, 5);
  assert.notDeepEqual(await ids(b), await ids(c));

  sim.move('charlie', 120, 0); // bravo and charlie are now in range; delta is carried along later
  await settle(nodes);
  assert.equal((await ids(a)).length, 10, 'alpha learns charlie-side history through bravo');
  sim.move('delta', 170, 0);
  await settle(nodes);
  const expected = await ids(a);
  for (const n of nodes) assert.deepEqual(await ids(n), expected, `${n.deviceId} converged`);
});

test('tampered and foreign-incident events are rejected, never stored or acknowledged', async () => {
  const sim = new RadioSim();
  const a = makeNode('alpha');
  const b = makeNode('bravo');
  const outsider = makeNode('mallory', 'none', 'some-other-incident');
  attachNode(sim, a);
  attachNode(sim, b);
  attachNode(sim, outsider);
  await settle([a, b, outsider]);

  const rejected: string[] = [];
  b.on('rejected', (reason) => rejected.push(reason));
  const good = await a.append('observation.created', note(1));
  const forged: EventEnvelope = { ...good, eventId: good.eventId.slice(0, 25) + 'Z', payload: note(99) };
  b.receive('alpha', { t: 'events', events: [forged] });
  await outsider.append('observation.created', note(2));
  await settle([a, b, outsider]);

  assert.deepEqual(await ids(b), [good.eventId]);
  assert.deepEqual(rejected, ['contentHash mismatch']);
  assert.equal((await ids(outsider)).length, 1, 'the other incident holds only its own event');
  assert.equal((await ids(a)).length, 1, 'and none of its events reached ours');
});

test('on first contact the record arrives before the photo, and the photo is verified by hash', async () => {
  const sim = new RadioSim();
  const phone = makeNode('android-02', 'none');
  const laptop = makeNode('laptop-01', 'image+text');

  // Captured offline, before any peer is in range.
  const photo = new Uint8Array(200_000).map((_, i) => i % 251);
  const meta = await phone.addBlob('image/jpeg', photo);
  await phone.append('observation.created', {
    observationId: 'obs-1',
    kind: 'photo',
    humanStatement: 'Blocked entrance',
    privacyClass: 'general',
    evidenceHashes: [meta.hash],
  });

  const order: string[] = [];
  laptop.on('event', (e) => order.push(e.eventType));
  laptop.on('blob', () => order.push('blob'));
  attachNode(sim, phone);
  attachNode(sim, laptop);
  await settle([phone, laptop]);

  assert.deepEqual(order, ['observation.created', 'blob'], 'record first, bytes second');
  const got = await laptop.store.getBlob(meta.hash);
  assert.ok(got, 'laptop holds the photo');
  assert.deepEqual(got.data, photo);
  assert.equal(phone.connectedPeers()[0].caps, 'image+text', 'the phone can see a model-capable peer');
});

test('a corrupted photo is rejected', async () => {
  const laptop = makeNode('laptop-01', 'image+text');
  const rejected: string[] = [];
  laptop.on('rejected', (reason) => rejected.push(reason));
  laptop.connectPeer('android-02', { send: () => {} });
  laptop.receive('android-02', {
    t: 'hello',
    v: 1,
    incidentId: INCIDENT,
    deviceId: 'android-02',
    role: 'responder',
    caps: 'none',
  });
  laptop.receive('android-02', {
    t: 'blob',
    meta: { hash: 'sha256:' + '0'.repeat(64), mime: 'image/jpeg', size: 3 },
    dataB64: 'AAEC',
  });
  await laptop.idle();
  assert.deepEqual(rejected, ['blob hash mismatch']);
  assert.equal((await laptop.store.listBlobs()).length, 0);
});

test('out of range means dropped: nothing leaks across a broken link', async () => {
  const sim = new RadioSim({ rangeM: 100 });
  const a = makeNode('alpha');
  const b = makeNode('bravo');
  attachNode(sim, a, { x: 0, y: 0 });
  attachNode(sim, b, { x: 50, y: 0 });
  await settle([a, b]);
  sim.setLink('alpha', 'bravo', 'down');
  await a.append('observation.created', note(1));
  await settle([a, b]);
  assert.equal((await ids(b)).length, 0);
  sim.setLink('alpha', 'bravo', 'auto');
  await settle([a, b]);
  assert.equal((await ids(b)).length, 1);
});

test('the WebSocket server relays between real socket clients and honours the topology', async () => {
  const srv = await startRadioSim({ port: 0, rangeM: 100 });
  const url = `ws://127.0.0.1:${srv.port}`;
  const a = makeNode('alpha');
  const b = makeNode('bravo');
  const ca = connectRadioSim(a, { url, platform: 'node' });
  const cb = connectRadioSim(b, { url, platform: 'node' });
  try {
    const env = await a.append('observation.created', note(1));
    await waitFor(async () => (await ids(b)).includes(env.eventId));

    const res = await fetch(`http://127.0.0.1:${srv.port}/api/link`, {
      method: 'POST',
      body: JSON.stringify({ a: 'alpha', b: 'bravo', mode: 'down' }),
    });
    assert.equal(res.status, 200);
    await waitFor(async () => b.connectedPeers().length === 0);
    const env2 = await a.append('observation.created', note(2));
    await new Promise((r) => setTimeout(r, 150));
    assert.equal((await ids(b)).includes(env2.eventId), false, 'link is down');

    await fetch(`http://127.0.0.1:${srv.port}/api/link`, {
      method: 'POST',
      body: JSON.stringify({ a: 'alpha', b: 'bravo', mode: 'auto' }),
    });
    await waitFor(async () => (await ids(b)).includes(env2.eventId));
    const state = (await (await fetch(`http://127.0.0.1:${srv.port}/api/state`)).json()) as { nodes: unknown[] };
    assert.equal(state.nodes.length, 2);
  } finally {
    ca.close();
    cb.close();
    await srv.close();
  }
});

async function waitFor(cond: () => Promise<boolean>, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!(await cond())) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 20));
  }
}

test('a new demo run tells every device the run id and restores the starting layout', () => {
  const sim = new RadioSim({ rangeM: 100 });
  const got: Record<string, unknown[]> = { a: [], b: [] };
  sim.join({ id: 'a', internet: true }, (o) => got.a.push(o));
  sim.join({ id: 'b' }, (o) => got.b.push(o));
  sim.move('b', 500, 0);
  sim.setInternet('a', false);
  sim.setLink('a', 'b', 'down');
  assert.equal(sim.linked('a', 'b'), false);

  sim.setIncident('run-abc12345');
  const snap = sim.snapshot();
  assert.equal(snap.incidentId, 'run-abc12345');
  assert.equal(sim.linked('a', 'b'), true, 'back in range, override cleared');
  assert.equal(snap.nodes.find((n) => n.id === 'a')!.internet, true, 'uplink restored to its join state');
  const bPos = snap.nodes.find((n) => n.id === 'b')!;
  assert.ok(got.b.some((o) => JSON.stringify(o) === JSON.stringify({ type: 'env', internet: false, incidentId: 'run-abc12345', position: { x: bPos.x, y: bPos.y } })));
  // Moving a device tells it where it now is (its simulated GPS).
  assert.ok(got.b.some((o) => JSON.stringify(o) === JSON.stringify({ type: 'env', internet: false, incidentId: null, position: { x: 500, y: 0 } })));
  // A device joining later learns the run and its position on join.
  const late: { type: string; incidentId?: string; position?: { x: number; y: number } }[] = [];
  sim.join({ id: 'c' }, (o) => late.push(o as never));
  assert.equal(late[0].incidentId, 'run-abc12345');
  assert.equal(typeof late[0].position?.x, 'number');
});

test('hop budget: a record crosses five hops, its photo stops after three', async () => {
  const sim = new RadioSim({ rangeM: 100 });
  const names = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot'];
  const nodes = names.map((n) => makeNode(n));
  nodes.forEach((n, i) => attachNode(sim, n, { x: i * 80, y: 0 })); // a line: each hears only its neighbours
  const photo = await nodes[0].addBlob('image/jpeg', new Uint8Array([1, 2, 3, 4]));
  const env = await nodes[0].append('observation.created', { ...note(1), kind: 'photo', evidenceHashes: [photo.hash] });
  await settle(nodes);

  for (const n of nodes) assert.deepEqual(await ids(n), [env.eventId], `${n.deviceId} has the record`);
  const has = await Promise.all(nodes.map(async (n) => Boolean(await n.store.getBlob(photo.hash))));
  assert.deepEqual(has, [true, true, true, true, false, false], 'photo reaches delta (3 hops), not echo');
  assert.deepEqual(nodes.slice(0, 4).map((n) => n.photoHops(photo.hash)), [0, 1, 2, 3]);
});

test('a client that sends no hop count interoperates (counted as the author)', async () => {
  const a = makeNode('alpha');
  const sent: WireMessage[] = [];
  a.connectPeer('legacy', { send: (m) => sent.push(m) });
  a.receive('legacy', { t: 'hello', v: 1, incidentId: INCIDENT, deviceId: 'legacy', role: 'responder', caps: 'none' });
  const data = new Uint8Array([9, 9, 9]);
  const { sha256, bytesToBase64 } = await import('@beacongrid/mesh-core');
  const meta = { hash: await sha256(data), mime: 'image/jpeg', size: 3 };
  a.receive('legacy', { t: 'inventory', eventIds: [], blobs: [meta] });
  a.receive('legacy', { t: 'blob', meta, dataB64: bytesToBase64(data) });
  await a.idle();
  assert.ok(sent.some((m) => m.t === 'want' && m.blobHashes.includes(meta.hash)));
  assert.equal(a.photoHops(meta.hash), 1);
});

test('a reconnect under the same device id survives the old socket closing late', async () => {
  const { WebSocket } = await import('ws');
  const srv = await startRadioSim({ port: 0, rangeM: 100 });
  const url = `ws://127.0.0.1:${srv.port}/mesh?deviceId=web-reload&platform=web`;
  const open = (ws: InstanceType<typeof WebSocket>) => new Promise((r) => ws.once('open', r));
  const nodes = async () =>
    ((await (await fetch(`http://127.0.0.1:${srv.port}/api/state`)).json()) as { nodes: { id: string }[] }).nodes.map((n) => n.id);
  try {
    const first = new WebSocket(url);
    await open(first);
    const second = new WebSocket(url); // the reloaded page joins before the old socket closes
    await open(second);
    first.close();
    await new Promise((r) => first.once('close', r));
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(await nodes(), ['web-reload']);
    second.close();
    await new Promise((r) => second.once('close', r));
    await waitFor(async () => (await nodes()).length === 0);
  } finally {
    await srv.close();
  }
});
