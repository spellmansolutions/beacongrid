/**
 * A simulated field device with no on-device model. Joins RadioSim, records a photo
 * observation in its own journal, and waits for the mesh to bring back an AI suggestion
 * from whichever capable node tagged it ("inference follows the mesh").
 *
 *   node tools/radiosim/src/field-sim.ts --photo fixtures/photos/street-flooded.jpg \
 *        --note "Street flooded past the kerb" [--id field-sim-1] [--url ws://127.0.0.1:8787]
 *        [--wait 180] [--confirm] [--access open|partial|blocked] [--stay 120] [--unsigned]
 *
 * --access makes the responder correct the AI's access state when confirming (implies --confirm),
 * for example to stage two nearby reports that disagree (S5).
 *
 * --stay keeps the device on air after its suggestion arrives, so it can receive and
 * acknowledge tasks (task.status) and hear that its records reached the cloud.
 *
 * Each run signs with a fresh key (S6). --unsigned plays an older client. Reusing another
 * device's --id shows impersonation: HQ sees that id under two keys and flags a key conflict.
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { CHECKIN_MOVE_M, MemoryStore, MeshNode, simLocation, ulid, webCryptoSigner } from '@beacongrid/mesh-core';
import type { AiObservationOutput } from '@beacongrid/mesh-core';
import { connectRadioSim } from '@beacongrid/mesh-core/radiosim';

const { values: args } = parseArgs({
  options: {
    photo: { type: 'string' },
    note: { type: 'string', default: '' },
    id: { type: 'string', default: `field-sim-${Math.random().toString(36).slice(2, 5)}` },
    url: { type: 'string', default: 'ws://127.0.0.1:8787' },
    // Default: the demo run RadioSim is on (set by Command), else the original demo incident.
    incident: { type: 'string', default: '' },
    wait: { type: 'string', default: '180' },
    confirm: { type: 'boolean', default: false },
    access: { type: 'string', default: '' },
    stay: { type: 'string', default: '0' },
    unsigned: { type: 'boolean', default: false },
    // Share location like a phone with sharing on: check in at start, on moving 100 m in RadioSim,
    // and in answer to a roll call.
    checkin: { type: 'boolean', default: false },
    // Raise a call for help once the device knows its position, e.g. --sos injured
    sos: { type: 'string', default: '' },
    lat: { type: 'string', default: String(37.7749 + (Math.random() - 0.5) * 0.01) },
    lon: { type: 'string', default: String(-122.4194 + (Math.random() - 0.5) * 0.01) },
  },
});
if (!args.photo) {
  console.error('usage: field-sim.ts --photo <jpg> [--note text] [--id deviceId] [--confirm]');
  process.exit(2);
}

const log = (msg: string) => console.log(`${new Date().toISOString().slice(11, 19)} [${args.id}] ${msg}`);
const incidentId =
  args.incident ||
  ((await fetch(`${args.url!.replace(/^ws/, 'http').replace(/\/$/, '')}/api/state`)
    .then((r) => r.json())
    .then((s: { incidentId?: string | null }) => s.incidentId)
    .catch(() => null)) ?? 'demo-quake-001');
log(`incident ${incidentId}`);
const signer = args.unsigned ? undefined : await webCryptoSigner();
const node = new MeshNode({ deviceId: args.id!, incidentId, role: 'responder', caps: 'none', store: new MemoryStore(), signer });
const observationId = `obs-${ulid(Date.now()).slice(-10).toLowerCase()}`;

node.on('peers', (peers) => log(`peers in range: ${peers.map((p) => `${p.deviceId}(${p.caps})`).join(', ') || 'none'}`));
node.on('ack', (eventId, peer) => log(`delivered ${eventId.slice(-6)} to ${peer}`));
node.on('rejected', (reason, from) => log(`rejected from ${from}: ${reason}`));
const myEvents = new Set<string>();
let lastPos: { x: number; y: number } | null = null;
let sosRaised = false;
let checkedAt: { x: number; y: number } | null = null;
const checkIn = (reason: string, rollCallId?: string) =>
  node.append('device.checkin', {
    reason,
    ...(lastPos ? { location: simLocation(lastPos.x, lastPos.y) } : {}),
    ...(rollCallId ? { rollCallId } : {}),
  });
node.on('event', async (e, from) => {
  if (from && args.checkin && e.eventType === 'rollcall.requested') {
    await checkIn('rollcall', String(e.payload.rollCallId));
    log(`answered roll call ${e.payload.rollCallId}`);
  }
  if (!from) {
    myEvents.add(e.eventId);
    return;
  }
  if (e.eventType === 'sync.cloud_accepted') {
    const mine = (e.payload.eventIds as string[]).filter((id) => myEvents.has(id));
    if (mine.length) log(`cloud accepted ${mine.length} of my events (gateway ${e.payload.gatewayDeviceId})`);
    return;
  }
  if (e.eventType === 'task.created') {
    const assignee = e.payload.assigneeDeviceId;
    if (assignee && assignee !== args.id) return;
    log(`task from ${e.authorDeviceId}, approved by ${e.payload.approvedBy}: ${e.payload.description}`);
    await node.append('task.status', { taskId: e.payload.taskId, status: 'acknowledged' });
    log('acknowledged the task');
    return;
  }
  if (e.eventType !== 'ai.suggestion' || e.payload.observationId !== observationId) return;
  const out = e.payload.output as AiObservationOutput;
  log(`suggestion from ${e.authorDeviceId} via ${from}: ${e.payload.route} · ${out.category} · [${out.tags.join(', ')}] · access ${out.accessState}`);
  log(`summary: ${out.summary}`);
  if (args.confirm || args.access) {
    const accessState = args.access || out.accessState;
    await node.append('observation.confirmed', {
      observationId,
      disposition: accessState === out.accessState ? 'accepted' : 'edited',
      confirmed: { category: out.category, tags: out.tags, accessState, summary: out.summary },
    });
    log(accessState === out.accessState ? 'confirmed the suggestion as the responder' : `confirmed with access corrected to ${accessState}`);
  }
  const stay = Number(args.stay);
  if (stay > 0) {
    clearTimeout(timer);
    log(`staying on air for ${stay}s to receive tasks`);
    setTimeout(() => finish(0), stay * 1000);
  } else {
    setTimeout(() => finish(0), args.confirm || args.access ? 3000 : 1000);
  }
});

const radio = connectRadioSim(node, {
  url: args.url!,
  label: `Field sim ${args.id}`,
  platform: 'node',
  onStatus: (s) => log(`radio ${s}`),
  onEnv: ({ position }) => {
    if (!position || (!args.checkin && !args.sos)) return;
    lastPos = position;
    if (args.sos && !sosRaised) {
      sosRaised = true;
      void node
        .append('sos.raised', { sosId: `sos-${ulid(Date.now()).slice(-10).toLowerCase()}`, location: simLocation(position.x, position.y), reasons: args.sos.split(','), note: '' })
        .then(() => log(`SOS raised (${args.sos})`));
    }
    if (args.checkin && (!checkedAt || Math.hypot(position.x - checkedAt.x, position.y - checkedAt.y) >= CHECKIN_MOVE_M)) {
      checkedAt = position;
      void checkIn('moved').then(() => log(`checked in at ${position.x},${position.y} m`));
    }
  },
});

const bytes = new Uint8Array(readFileSync(args.photo));
const meta = await node.addBlob('image/jpeg', bytes);
await node.append('observation.created', {
  observationId,
  kind: 'photo',
  humanStatement: args.note!.slice(0, 280),
  privacyClass: 'general',
  location: { latE7: Math.round(Number(args.lat) * 1e7), lonE7: Math.round(Number(args.lon) * 1e7), accuracyM: 10, simulated: true },
  evidenceHashes: [meta.hash],
});
log(`recorded ${observationId} with photo ${meta.hash.slice(7, 15)} (${Math.round(meta.size / 1024)} KB); no local model, waiting for the mesh`);

const timer = setTimeout(() => {
  log(`no suggestion within ${args.wait}s`);
  finish(1);
}, Number(args.wait) * 1000);

function finish(code: number) {
  clearTimeout(timer);
  radio.close();
  process.exit(code);
}
