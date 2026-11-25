import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MemoryStore,
  MeshNode,
  PROTOCOL_VERSION,
  canonicalJson,
  computeContentHash,
  createEnvelope,
  projectIncident,
  sha256,
  ulid,
  verifyEnvelope,
  deviceLabel,
} from '../src/index.ts';
import type { EventEnvelope } from '../src/index.ts';

const INCIDENT = 'demo-quake-001';

test('canonicalJson sorts keys, drops undefined, keeps null, and rejects non-integers', () => {
  assert.equal(canonicalJson({ b: 1, a: [true, null, 'x'], c: undefined }), '{"a":[true,null,"x"],"b":1}');
  assert.equal(canonicalJson({ z: { y: 2, x: 'é\n"' } }), '{"z":{"x":"é\\n\\"","y":2}}');
  assert.throws(() => canonicalJson({ lat: 51.5 }), /safe integers/);
});

test('sha256 matches the known empty-string digest', async () => {
  assert.equal(await sha256(''), 'sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
});

test('ulid is 26 Crockford characters and sorts by time', () => {
  const a = ulid(1_000);
  const b = ulid(2_000);
  assert.match(a, /^[0-9A-HJKMNP-TV-Z]{26}$/);
  assert.ok(a < b);
});

test('a sealed envelope verifies; any altered field does not', async () => {
  const env = await createEnvelope({
    incidentId: INCIDENT,
    authorDeviceId: 'alpha-01',
    eventType: 'observation.created',
    payload: { observationId: 'obs-1', humanStatement: 'North entrance blocked' },
  });
  assert.deepEqual(await verifyEnvelope(env, INCIDENT), { ok: true });

  const forgedAuthor = { ...env, authorDeviceId: 'mallory' };
  assert.equal((await verifyEnvelope(forgedAuthor, INCIDENT)).ok, false);

  const forgedPayload = { ...env, payload: { ...env.payload, humanStatement: 'All clear' } };
  assert.equal((await verifyEnvelope(forgedPayload, INCIDENT)).ok, false);

  assert.equal((await verifyEnvelope(env, 'another-incident')).ok, false);
  assert.equal(env.contentHash, await computeContentHash(env));
});

async function ev(
  eventType: EventEnvelope['eventType'],
  author: string,
  payload: Record<string, unknown>,
  atMs: number,
): Promise<EventEnvelope> {
  return createEnvelope({ incidentId: INCIDENT, authorDeviceId: author, eventType, payload, now: new Date(atMs) });
}

test('projection is order-independent and keeps AI output separate from human confirmation', async () => {
  const t0 = Date.UTC(2026, 10, 28, 14, 0, 0);
  const created = await ev(
    'observation.created',
    'android-02',
    {
      observationId: 'obs-1',
      kind: 'photo',
      humanStatement: 'Blocked',
      privacyClass: 'general',
      evidenceHashes: ['sha256:' + 'a'.repeat(64)],
      location: { latE7: 377749000, lonE7: -1224194000, accuracyM: 8, simulated: true },
    },
    t0,
  );
  const onDevice = await ev(
    'ai.suggestion',
    'laptop-01', // inference followed the mesh: a different device ran the model
    {
      observationId: 'obs-1',
      purpose: 'capture_tags',
      route: 'ON_DEVICE',
      model: 'gemini-nano',
      promptVersion: 'capture-1',
      output: {
        category: 'access_obstruction',
        tags: ['debris'],
        accessState: 'blocked',
        summary: 'Debris across entrance',
        mentionsPerson: false,
        needsHumanReview: false,
      },
    },
    t0 + 1000,
  );
  const confirmed = await ev(
    'observation.confirmed',
    'android-02',
    {
      observationId: 'obs-1',
      disposition: 'accepted',
      confirmed: { category: 'access_obstruction', tags: ['debris'], accessState: 'blocked', summary: 'Debris' },
    },
    t0 + 2000,
  );
  const cloud = await ev(
    'ai.suggestion',
    'laptop-01',
    {
      observationId: 'obs-1',
      purpose: 'second_opinion',
      route: 'IN_CLOUD',
      model: 'gemini-cloud',
      promptVersion: 'second-1',
      output: {
        category: 'access_obstruction',
        tags: ['debris', 'utility_line_visible'],
        accessState: 'blocked',
        summary: 'Debris and a downed line',
        mentionsPerson: false,
        needsHumanReview: true,
      },
    },
    t0 + 3000,
  );
  const accepted = await ev('sync.cloud_accepted', 'laptop-01', { eventIds: [created.eventId] }, t0 + 4000);

  const forward = projectIncident([created, onDevice, confirmed, cloud, accepted]);
  const shuffled = projectIncident([accepted, cloud, confirmed, onDevice, created]);
  assert.deepEqual(forward, shuffled);

  const obs = forward.observations.get('obs-1')!;
  assert.equal(obs.suggestions.length, 2);
  assert.equal(obs.suggestions[0].inferredByDeviceId, 'laptop-01');
  assert.equal(obs.suggestions[0].route, 'ON_DEVICE');
  assert.equal(obs.confirmed?.byDeviceId, 'android-02');
  assert.equal(obs.aiDisagreement, true, 'cloud second opinion added a tag, so a human should look');
  assert.equal(obs.cloudAccepted, true);
});

test('a task with no named approver never appears: AI cannot dispatch', async () => {
  const t0 = Date.UTC(2026, 10, 28, 15, 0, 0);
  const unapproved = await ev('task.created', 'laptop-01', { taskId: 't-1', description: 'Verify entrance' }, t0);
  const approved = await ev(
    'task.created',
    'laptop-01',
    { taskId: 't-2', description: 'Verify entrance', approvedBy: 'commander-rivera' },
    t0 + 1,
  );
  const status = await ev('task.status', 'ios-01', { taskId: 't-2', status: 'acknowledged' }, t0 + 2);
  const view = projectIncident([unapproved, approved, status]);
  assert.equal(view.tasks.has('t-1'), false);
  assert.equal(view.tasks.get('t-2')?.status, 'acknowledged');
});

test('messages and broadcasts project; a broadcast with no named issuer is ignored', async () => {
  const mk = (eventType: EventEnvelope['eventType'], author: string, payload: Record<string, unknown>) =>
    createEnvelope({ incidentId: INCIDENT, authorDeviceId: author, eventType, payload });
  const events = [
    await mk('message.posted', 'android-1', { messageId: 'm1', text: 'Need a chainsaw at the north road', to: 'all', location: { latE7: 1, lonE7: 2, accuracyM: 10, simulated: true } }),
    await mk('message.posted', 'web-1', { messageId: 'm2', text: 'On its way', to: 'android-1', replyTo: 'm1' }),
    await mk('message.posted', 'web-1', { messageId: 'm3', text: '' }),
    await mk('broadcast.issued', 'web-1', { broadcastId: 'b1', text: 'Avoid Elm St: mudslide', priority: 'urgent', issuedBy: 'Sam', expiresAt: '2026-11-24T12:00:00.000Z' }),
    await mk('broadcast.issued', 'android-1', { broadcastId: 'b2', text: 'All clear' }),
  ];
  const view = projectIncident(events);
  assert.deepEqual([...view.messages.keys()].sort(), ['m1', 'm2']);
  assert.equal(view.messages.get('m1')!.to, null);
  assert.equal(view.messages.get('m2')!.to, 'android-1');
  assert.equal(view.messages.get('m2')!.replyTo, 'm1');
  assert.deepEqual(view.messages.get('m1')!.location, { latE7: 1, lonE7: 2, accuracyM: 10, simulated: true });
  assert.deepEqual([...view.broadcasts.keys()], ['b1']);
  assert.equal(view.broadcasts.get('b1')!.priority, 'urgent');
});

test('devices name themselves; the latest name wins and an empty name clears it', async () => {
  const mk = (author: string, name: unknown, minute: number) =>
    createEnvelope({ incidentId: INCIDENT, authorDeviceId: author, eventType: 'device.named', payload: { name }, now: new Date(Date.UTC(2026, 10, 24, 10, minute)) });
  const events = [await mk('android-1', '  Sam ·\nteam B  ', 1), await mk('android-1', 'Sam, team B', 2), await mk('ios-1', 'Ana', 1), await mk('ios-1', '', 3), await mk('web-1', 'x'.repeat(60), 1)];
  const view = projectIncident(events.reverse());
  assert.equal(view.deviceNames.get('android-1')!.name, 'Sam, team B');
  assert.equal(view.deviceNames.has('ios-1'), false);
  assert.equal(view.deviceNames.get('web-1')!.name.length, 40);
  assert.equal(deviceLabel(view, 'android-1'), 'Sam, team B (android-1)');
  assert.equal(deviceLabel(view, 'nobody'), 'nobody');
});

test('team roster: last heard, last known position, sharing, battery; roll-call answers', async () => {
  const t = (m: number) => new Date(Date.UTC(2026, 10, 24, 10, m));
  const mk = (eventType: EventEnvelope['eventType'], author: string, payload: Record<string, unknown>, m: number) =>
    createEnvelope({ incidentId: INCIDENT, authorDeviceId: author, eventType, payload, now: t(m) });
  const loc = (n: number) => ({ latE7: n, lonE7: n, accuracyM: 10, simulated: true });
  const events = [
    await mk('observation.created', 'seed-team-a', { observationId: 'o0', location: loc(9) }, 0),
    await mk('device.checkin', 'android-1', { location: loc(1), battery: 81, reason: 'start' }, 1),
    await mk('observation.created', 'android-1', { observationId: 'o1', privacyClass: 'general', location: loc(2) }, 3),
    await mk('observation.created', 'android-1', { observationId: 'o2', privacyClass: 'person_related', location: loc(3) }, 4),
    await mk('rollcall.requested', 'web-1', { rollCallId: 'rc1', issuedBy: 'Sam' }, 5),
    await mk('device.checkin', 'ios-1', { reason: 'rollcall', rollCallId: 'rc1' }, 4), // clock behind, still counts
    await mk('device.checkin', 'android-1', { location: loc(4), reason: 'rollcall', rollCallId: 'rc1', battery: 140 }, 6),
  ];
  const view = projectIncident(events.reverse());
  assert.deepEqual([...view.team.keys()].sort(), ['android-1', 'ios-1', 'web-1']);
  const a = view.team.get('android-1')!;
  assert.equal(a.position!.location.latE7, 4);
  assert.equal(a.position!.source, 'checkin');
  assert.equal(a.battery, 81, 'out-of-range battery ignored');
  assert.equal(a.lastEventAt, t(6).toISOString());
  assert.equal(view.team.get('ios-1')!.sharing, false);
  assert.equal(view.team.get('ios-1')!.position, null);
  assert.deepEqual([...view.rollCalls.get('rc1')!.answers.keys()].sort(), ['android-1', 'ios-1']);
});

test('SOS: raised with location, acknowledged by a named person, resolved by the caller', async () => {
  const t = (m: number) => new Date(Date.UTC(2026, 10, 24, 10, m));
  const mk = (eventType: EventEnvelope['eventType'], author: string, payload: Record<string, unknown>, m: number) =>
    createEnvelope({ incidentId: INCIDENT, authorDeviceId: author, eventType, payload, now: t(m) });
  const loc = { latE7: 5, lonE7: 6, accuracyM: 10, simulated: true };
  const events = [
    await mk('sos.raised', 'ios-1', { sosId: 's1', location: loc, battery: 40, reasons: ['injured', 'bogus'], note: 'Leg hurt' }, 1),
    await mk('sos.acknowledged', 'web-1', { sosId: 's1', by: 'Sam' }, 2),
    await mk('sos.acknowledged', 'web-1', { sosId: 's1', by: 'Sam again' }, 3),
    await mk('sos.resolved', 'android-1', { sosId: 's1' }, 4), // not the caller, no name: ignored
    await mk('sos.resolved', 'ios-1', { sosId: 's1', note: 'OK now' }, 5),
    await mk('device.checkin', 'ios-1', { reason: 'sharing_off' }, 0),
  ];
  const view = projectIncident(events.reverse());
  const s = view.sos.get('s1')!;
  assert.deepEqual(s.reasons, ['injured']);
  assert.equal(s.acks.length, 1);
  assert.equal(s.acks[0].by, 'Sam');
  assert.equal(s.resolved!.deviceId, 'ios-1');
  assert.equal(view.team.get('ios-1')!.position!.location.latE7, 5, 'an SOS updates the last known position');
  assert.equal(view.team.get('ios-1')!.sharing, false, 'without turning routine sharing on');
});

test('SOS events jump the queue when a link opens', async () => {
  const a = new MeshNode({ deviceId: 'a', incidentId: INCIDENT, role: 'responder', caps: 'none', store: new MemoryStore() });
  for (let i = 0; i < 120; i++) await a.append('observation.created', { observationId: `o${i}`, humanStatement: 'x' });
  const sos = await a.append('sos.raised', { sosId: 's1', reasons: ['trapped'] });
  const batches: string[][] = [];
  a.connectPeer('b', { send: (m) => void (m.t === 'events' && batches.push(m.events.map((e) => e.eventId))) });
  a.receive('b', { t: 'hello', v: PROTOCOL_VERSION, incidentId: INCIDENT, deviceId: 'b', role: 'responder', caps: 'none' });
  a.receive('b', { t: 'inventory', eventIds: [], blobs: [] });
  for (let i = 0; i < 20 && !batches.length; i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(batches[0][0], sos.eventId);
});

test('distance and direction for alerts', async () => {
  const { distanceAndDirection, simLocation } = await import('../src/index.ts');
  const here = simLocation(0, 0);
  assert.equal(distanceAndDirection(here, simLocation(0, -120)), '120 m N');
  assert.equal(distanceAndDirection(here, simLocation(100, 100)), '141 m SE');
  assert.equal(distanceAndDirection(here, simLocation(5, 5)), 'here');
  assert.equal(distanceAndDirection(here, simLocation(-2000, 0)), '2.0 km W');
});

test('comments, task kinds and report-backs, follow-up links', async () => {
  const t = (m: number) => new Date(Date.UTC(2026, 10, 24, 10, m));
  const mk = (eventType: EventEnvelope['eventType'], author: string, payload: Record<string, unknown>, m: number) =>
    createEnvelope({ incidentId: INCIDENT, authorDeviceId: author, eventType, payload, now: t(m) });
  const events = [
    await mk('observation.created', 'a', { observationId: 'o1', humanStatement: 'Road blocked' }, 1),
    await mk('task.created', 'web', { taskId: 't1', description: 'Clear it', observationIds: ['o1'], approvedBy: 'Sam', kind: 'clear_route' }, 2),
    await mk('task.created', 'web', { taskId: 't2', description: 'x', observationIds: [], approvedBy: 'Sam', kind: 'nonsense' }, 2),
    await mk('comment.added', 'b', { commentId: 'c1', target: { type: 'observation', id: 'o1' }, text: 'Still blocked at 10:05' }, 5),
    await mk('comment.added', 'b', { commentId: 'c2', target: { type: 'bogus', id: 'o1' }, text: 'x' }, 6),
    await mk('observation.created', 'b', { observationId: 'o2', humanStatement: 'Cleared, one lane open', followsUp: 'o1', taskId: 't1' }, 30),
    await mk('task.status', 'b', { taskId: 't1', status: 'done', outcome: 'cleared', note: 'Moved the tree', reportObservationId: 'o2' }, 31),
  ];
  const view = projectIncident(events.reverse());
  assert.equal(view.tasks.get('t1')!.kind, 'clear_route');
  assert.equal(view.tasks.get('t2')!.kind, 'check');
  assert.deepEqual(view.tasks.get('t1')!.outcome!.outcome, 'cleared');
  assert.equal(view.tasks.get('t1')!.outcome!.reportObservationId, 'o2');
  assert.deepEqual(view.observations.get('o1')!.followUpIds, ['o2']);
  assert.equal(view.observations.get('o2')!.followsUp, 'o1');
  assert.deepEqual(view.comments.get('observation:o1')!.map((c) => c.commentId), ['c1']);
});

test('reopening a task clears its report-back; a report cannot follow itself up; partial locations are dropped', async () => {
  const t = (m: number) => new Date(Date.UTC(2026, 10, 24, 10, m));
  const mk = (eventType: EventEnvelope['eventType'], author: string, payload: Record<string, unknown>, m: number) =>
    createEnvelope({ incidentId: INCIDENT, authorDeviceId: author, eventType, payload, now: t(m) });
  const events = [
    await mk('observation.created', 'a', { observationId: 'o1', humanStatement: 'x', location: { latE7: 1 } }, 1),
    await mk('observation.created', 'a', { observationId: 'self', humanStatement: 'loop', followsUp: 'self' }, 2),
    await mk('task.created', 'web', { taskId: 't1', description: 'Check', observationIds: ['o1'], approvedBy: 'Sam' }, 3),
    await mk('task.status', 'b', { taskId: 't1', status: 'done', outcome: 'cleared', note: 'ok' }, 4),
    await mk('task.status', 'b', { taskId: 't1', status: 'in_progress' }, 5),
  ];
  const view = projectIncident(events);
  assert.equal(view.observations.get('o1')!.location, null);
  assert.equal(view.observations.get('self')!.followsUp, null);
  assert.deepEqual(view.observations.get('self')!.followUpIds, []);
  assert.equal(view.tasks.get('t1')!.status, 'in_progress');
  assert.equal(view.tasks.get('t1')!.outcome, null);
});

test('place notes: pinned, retired only by a named person or the author; filtered by priority, distance and kind', async () => {
  const { filterPlaces, simLocation } = await import('../src/index.ts');
  const t = (m: number) => new Date(Date.UTC(2026, 10, 24, 10, m));
  const mk = (eventType: EventEnvelope['eventType'], author: string, payload: Record<string, unknown>, m: number) =>
    createEnvelope({ incidentId: INCIDENT, authorDeviceId: author, eventType, payload, now: t(m) });
  const events = [
    await mk('place.pinned', 'a', { placeId: 'p1', kind: 'hazard', priority: 'urgent', title: 'Gas leak', location: simLocation(0, -400) }, 1),
    await mk('place.pinned', 'a', { placeId: 'p2', kind: 'resource', priority: 'normal', title: 'Water point', location: simLocation(50, 0) }, 2),
    await mk('place.pinned', 'b', { placeId: 'p3', kind: 'closed', priority: 'high', title: 'Bridge closed', location: simLocation(0, 80) }, 3),
    await mk('place.pinned', 'b', { placeId: 'p4', kind: 'info', title: 'no location' }, 3),
    await mk('place.retired', 'c', { placeId: 'p3' }, 4), // no name, not the author: ignored
    await mk('place.retired', 'c', { placeId: 'p2', by: 'Sam', note: 'dry' }, 5),
  ];
  const view = projectIncident(events);
  assert.equal(view.places.has('p4'), false);
  assert.equal(view.places.get('p3')!.retired, null);
  assert.equal(view.places.get('p2')!.retired!.by, 'Sam');
  const here = simLocation(0, 0);
  assert.deepEqual(filterPlaces(view.places.values(), { from: here }).map((x) => [x.place.placeId, x.distanceM]), [['p1', 400], ['p3', 80]]);
  assert.deepEqual(filterPlaces(view.places.values(), { from: here, maxDistanceM: 100 }).map((x) => x.place.placeId), ['p3']);
  assert.deepEqual(filterPlaces(view.places.values(), { priorities: ['high', 'normal'], includeRetired: true }).map((x) => x.place.placeId), ['p3', 'p2']);
  assert.deepEqual(filterPlaces(view.places.values(), { kinds: ['hazard'] }).map((x) => x.place.placeId), ['p1']);
});
