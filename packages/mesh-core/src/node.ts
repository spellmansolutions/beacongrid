import { base64ToBytes, bytesToBase64, sha256 } from './canonical.ts';
import { createEnvelope, verifyEnvelope } from './envelope.ts';
import { signEnvelope, type EventSigner } from './signing.ts';
import type { JournalStore } from './store.ts';
import { PHOTO_HOP_BUDGET, PROTOCOL_VERSION } from './types.ts';
import type {
  BlobMeta,
  EventEnvelope,
  EventType,
  ModelCaps,
  PeerLink,
  Role,
  WireBlobMeta,
  WireMessage,
} from './types.ts';

export interface MeshNodeOptions {
  deviceId: string;
  incidentId: string;
  role: Role;
  caps: ModelCaps;
  store: JournalStore;
  /** Fetch photo bytes from peers. Records always sync first; turn off for constrained links. */
  wantBlobs?: boolean;
  /** Radio hops a photo may travel from its author (default PHOTO_HOP_BUDGET). */
  photoHopBudget?: number;
  /** Signs every event this node authors (S6). Without one, events go out unsigned. */
  signer?: EventSigner;
  now?: () => Date;
}

export interface PeerInfo {
  deviceId: string;
  role: Role;
  caps: ModelCaps;
  compatible: boolean;
}

interface PeerState {
  link: PeerLink;
  info?: PeerInfo;
  knownEvents: Set<string>;
  knownBlobs: Set<string>;
}

export interface MeshNodeEvents {
  /** A new event entered the journal. `from` is null for locally authored events. */
  event: (e: EventEnvelope, from: string | null) => void;
  blob: (meta: BlobMeta, from: string | null) => void;
  /** A peer confirmed it holds one of our journal's events. */
  ack: (eventId: string, peerId: string) => void;
  peers: (peers: PeerInfo[]) => void;
  rejected: (reason: string, from: string) => void;
  error: (err: unknown) => void;
}

const EVENT_BATCH = 50;

/** Events that travel ahead of everything else when a link opens. */
export const isUrgent = (e: EventEnvelope) => e.eventType.startsWith('sos.');

/**
 * One device's view of RescueMesh: an append-only journal of immutable events plus
 * store-and-forward sync with whichever peers are currently reachable.
 *
 * The journal is a grow-only set keyed by eventId, so sync is idempotent and order-free:
 * any two devices that exchange inventories converge, directly or through intermediaries.
 * Transport-agnostic: a transport calls connectPeer / receive / disconnectPeer.
 */
export class MeshNode {
  readonly deviceId: string;
  readonly incidentId: string;
  readonly role: Role;
  readonly caps: ModelCaps;
  readonly store: JournalStore;
  /** Increments on every handled message; lets tests detect quiescence. */
  activity = 0;

  private wantBlobs: boolean;
  private hopBudget: number;
  /** Hops from the author for photos received this session; photos already on disk count as 0. */
  private blobHops = new Map<string, number>();
  private now: () => Date;
  private signer?: EventSigner;
  private peers = new Map<string, PeerState>();
  private chain: Promise<void> = Promise.resolve();
  private listeners: { [K in keyof MeshNodeEvents]: Set<MeshNodeEvents[K]> } = {
    event: new Set(),
    blob: new Set(),
    ack: new Set(),
    peers: new Set(),
    rejected: new Set(),
    error: new Set(),
  };

  constructor(opts: MeshNodeOptions) {
    this.deviceId = opts.deviceId;
    this.incidentId = opts.incidentId;
    this.role = opts.role;
    this.caps = opts.caps;
    this.store = opts.store;
    this.wantBlobs = opts.wantBlobs ?? true;
    this.hopBudget = opts.photoHopBudget ?? PHOTO_HOP_BUDGET;
    this.now = opts.now ?? (() => new Date());
    this.signer = opts.signer;
  }

  // ---- public API --------------------------------------------------------

  on<K extends keyof MeshNodeEvents>(name: K, fn: MeshNodeEvents[K]): () => void {
    this.listeners[name].add(fn);
    return () => this.listeners[name].delete(fn);
  }

  /** Author a new event: journal it durably, then offer it to every reachable peer. */
  async append(
    eventType: EventType,
    payload: Record<string, unknown>,
    opts: { occurredAt?: Date } = {},
  ): Promise<EventEnvelope> {
    const unsigned = await createEnvelope({
      incidentId: this.incidentId,
      authorDeviceId: this.deviceId,
      eventType,
      payload,
      occurredAt: opts.occurredAt,
      now: this.now(),
    });
    const env = this.signer ? await signEnvelope(unsigned, this.signer) : unsigned;
    await this.run(async () => {
      await this.store.putEvent(env);
      this.emit('event', env, null);
      this.forwardEvents([env], null);
    });
    return env;
  }

  /** Bring in events obtained outside the mesh (for example from Firestore). Verified like any other. */
  async importEvents(events: EventEnvelope[]): Promise<number> {
    let added = 0;
    await this.run(async () => {
      const fresh = await this.acceptEvents(events, null);
      added = fresh.length;
      this.forwardEvents(fresh, null);
    });
    return added;
  }

  /** Store photo bytes content-addressed and announce them. Peers pull blobs after records. */
  async addBlob(mime: string, data: Uint8Array): Promise<BlobMeta> {
    const meta: BlobMeta = { hash: await sha256(data), mime, size: data.byteLength };
    await this.run(async () => {
      const inserted = await this.store.putBlob(meta, data);
      if (inserted) {
        this.emit('blob', meta, null);
        this.announceBlob(meta, null);
      }
    });
    return meta;
  }

  connectPeer(peerId: string, link: PeerLink): void {
    void this.run(async () => {
      this.peers.set(peerId, { link, knownEvents: new Set(), knownBlobs: new Set() });
      this.send(link, {
        t: 'hello',
        v: PROTOCOL_VERSION,
        incidentId: this.incidentId,
        deviceId: this.deviceId,
        role: this.role,
        caps: this.caps,
      });
      this.send(link, {
        t: 'inventory',
        eventIds: await this.store.listEventIds(),
        blobs: this.relayable(await this.store.listBlobs()),
      });
    });
  }

  disconnectPeer(peerId: string): void {
    void this.run(async () => {
      if (this.peers.delete(peerId)) this.emitPeers();
    });
  }

  /** Called by a transport for every message from a peer. Handled strictly in arrival order. */
  receive(peerId: string, msg: WireMessage): void {
    void this.run(() => this.handle(peerId, msg));
  }

  connectedPeers(): PeerInfo[] {
    return [...this.peers.values()].flatMap((p) => (p.info ? [p.info] : []));
  }

  /** Resolves once every queued operation has been processed. */
  async idle(): Promise<void> {
    let tail: Promise<void>;
    do {
      tail = this.chain;
      await tail;
    } while (tail !== this.chain);
  }

  // ---- internals ---------------------------------------------------------

  private run(fn: () => Promise<void>): Promise<void> {
    const next = this.chain.then(async () => {
      this.activity++;
      try {
        await fn();
      } catch (err) {
        this.emit('error', err);
      }
    });
    this.chain = next;
    return next;
  }

  private emit<K extends keyof MeshNodeEvents>(name: K, ...args: Parameters<MeshNodeEvents[K]>): void {
    for (const fn of this.listeners[name]) {
      try {
        (fn as (...a: unknown[]) => void)(...args);
      } catch (err) {
        if (name !== 'error') this.emit('error', err);
      }
    }
  }

  private emitPeers(): void {
    this.emit('peers', this.connectedPeers());
  }

  private send(link: PeerLink, msg: WireMessage): void {
    try {
      link.send(msg);
    } catch (err) {
      this.emit('error', err);
    }
  }

  private async handle(peerId: string, msg: WireMessage): Promise<void> {
    const peer = this.peers.get(peerId);
    if (!peer) return; // link already gone

    if (msg.t === 'hello') {
      peer.info = {
        deviceId: msg.deviceId,
        role: msg.role,
        caps: msg.caps,
        compatible: msg.v === PROTOCOL_VERSION && msg.incidentId === this.incidentId,
      };
      this.emitPeers();
      return;
    }
    // Nothing is exchanged with a peer from another incident or protocol version.
    if (!peer.info?.compatible) return;

    switch (msg.t) {
      case 'inventory':
        return this.onInventory(peer, msg.eventIds, msg.blobs);
      case 'want':
        return this.onWant(peer, msg.eventIds, msg.blobHashes);
      case 'events':
        return this.onEvents(peerId, peer, msg.events);
      case 'blob':
        return this.onBlob(peerId, peer, msg.meta, msg.dataB64);
      case 'ack':
        return this.onAck(peerId, peer, msg.eventIds, msg.blobHashes);
    }
  }

  /** Hop count travels with each photo we hold; ones at the end of their budget are not offered. */
  private withHops(meta: BlobMeta): WireBlobMeta {
    return { hash: meta.hash, mime: meta.mime, size: meta.size, hops: this.blobHops.get(meta.hash) ?? 0 };
  }

  private relayable(blobs: BlobMeta[]): WireBlobMeta[] {
    return blobs.map((b) => this.withHops(b)).filter((b) => b.hops! < this.hopBudget);
  }

  private async onInventory(peer: PeerState, eventIds: string[], blobs: WireBlobMeta[]): Promise<void> {
    for (const id of eventIds) peer.knownEvents.add(id);
    for (const b of blobs) peer.knownBlobs.add(b.hash);

    const ours = await this.store.listEventIds();
    const oursSet = new Set(ours);
    const wantEvents = eventIds.filter((id) => !oursSet.has(id));

    const wantBlobHashes: string[] = [];
    if (this.wantBlobs) {
      for (const b of blobs) {
        if ((b.hops ?? 0) >= this.hopBudget) continue; // past its hop budget: the record is enough
        if (!(await this.store.getBlob(b.hash))) wantBlobHashes.push(b.hash);
      }
    }
    if (wantEvents.length || wantBlobHashes.length) {
      this.send(peer.link, { t: 'want', eventIds: wantEvents, blobHashes: wantBlobHashes });
    }

    // Records first: push everything this peer is not known to hold.
    const toPush: EventEnvelope[] = [];
    for (const id of ours) {
      if (peer.knownEvents.has(id)) continue;
      const e = await this.store.getEvent(id);
      if (e) toPush.push(e);
    }
    this.sendEvents(peer, toPush);

    // Then tell the peer about blobs it has not heard of; it pulls what it wants.
    const unseen = this.relayable(await this.store.listBlobs()).filter((b) => !peer.knownBlobs.has(b.hash));
    if (unseen.length) {
      for (const b of unseen) peer.knownBlobs.add(b.hash);
      this.send(peer.link, { t: 'inventory', eventIds: [], blobs: unseen });
    }
  }

  private async onWant(peer: PeerState, eventIds: string[], blobHashes: string[]): Promise<void> {
    const events: EventEnvelope[] = [];
    for (const id of eventIds) {
      const e = await this.store.getEvent(id);
      if (e) events.push(e);
    }
    this.sendEvents(peer, events);
    for (const hash of blobHashes) {
      const blob = await this.store.getBlob(hash);
      if (blob) this.send(peer.link, { t: 'blob', meta: this.withHops(blob.meta), dataB64: bytesToBase64(blob.data) });
    }
  }

  private async onEvents(peerId: string, peer: PeerState, events: EventEnvelope[]): Promise<void> {
    const before = new Set(events.map((e) => e?.eventId));
    const fresh = await this.acceptEvents(events, peerId);
    // Acknowledge every valid event we now hold, including duplicates, so the sender can
    // mark delivery. Invalid events are not acknowledged.
    const held: string[] = [];
    for (const id of before) {
      if (typeof id === 'string' && (await this.store.getEvent(id))) {
        held.push(id);
        peer.knownEvents.add(id);
      }
    }
    if (held.length) this.send(peer.link, { t: 'ack', eventIds: held, blobHashes: [] });
    this.forwardEvents(fresh, peerId);
  }

  /** Verify and journal events. Returns the ones that were new. */
  private async acceptEvents(events: EventEnvelope[], from: string | null): Promise<EventEnvelope[]> {
    const fresh: EventEnvelope[] = [];
    for (const e of events) {
      const check = await verifyEnvelope(e, this.incidentId);
      if (!check.ok) {
        this.emit('rejected', check.reason, from ?? 'import');
        continue;
      }
      const existing = await this.store.getEvent(e.eventId);
      if (existing) {
        if (existing.contentHash !== e.contentHash) {
          this.emit('rejected', 'eventId reused with different content', from ?? 'import');
        }
        continue;
      }
      await this.store.putEvent(e);
      fresh.push(e);
      this.emit('event', e, from);
    }
    return fresh;
  }

  private async onBlob(peerId: string, peer: PeerState, wire: WireBlobMeta, dataB64: string): Promise<void> {
    const meta: BlobMeta = { hash: wire.hash, mime: wire.mime, size: wire.size };
    const hops = (typeof wire.hops === 'number' && wire.hops >= 0 ? wire.hops : 0) + 1;
    let data: Uint8Array;
    try {
      data = base64ToBytes(dataB64);
    } catch {
      this.emit('rejected', 'blob not base64', peerId);
      return;
    }
    if ((await sha256(data)) !== meta.hash || data.byteLength !== meta.size) {
      this.emit('rejected', 'blob hash mismatch', peerId);
      return;
    }
    peer.knownBlobs.add(meta.hash);
    const inserted = await this.store.putBlob(meta, data);
    if (inserted || hops < (this.blobHops.get(meta.hash) ?? Infinity)) this.blobHops.set(meta.hash, hops);
    this.send(peer.link, { t: 'ack', eventIds: [], blobHashes: [meta.hash] });
    if (inserted) {
      this.emit('blob', meta, peerId);
      this.announceBlob(meta, peerId);
    }
  }

  private async onAck(peerId: string, peer: PeerState, eventIds: string[], blobHashes: string[]): Promise<void> {
    for (const hash of blobHashes) peer.knownBlobs.add(hash);
    for (const id of eventIds) {
      peer.knownEvents.add(id);
      if (await this.store.getEvent(id)) {
        await this.store.addAck(id, peerId);
        this.emit('ack', id, peerId);
      }
    }
  }

  private sendEvents(peer: PeerState, events: EventEnvelope[]): void {
    // A call for help jumps the queue: SOS events go in the first batch, whatever the backlog.
    events = [...events].sort((a, b) => Number(isUrgent(b)) - Number(isUrgent(a)));
    for (let i = 0; i < events.length; i += EVENT_BATCH) {
      const batch = events.slice(i, i + EVENT_BATCH);
      for (const e of batch) peer.knownEvents.add(e.eventId);
      this.send(peer.link, { t: 'events', events: batch });
    }
  }

  /** Store-and-forward: pass new events to every other compatible peer that lacks them. */
  private forwardEvents(events: EventEnvelope[], exceptPeerId: string | null): void {
    if (!events.length) return;
    for (const [peerId, peer] of this.peers) {
      if (peerId === exceptPeerId || !peer.info?.compatible) continue;
      this.sendEvents(
        peer,
        events.filter((e) => !peer.knownEvents.has(e.eventId)),
      );
    }
  }

  private announceBlob(meta: BlobMeta, exceptPeerId: string | null): void {
    const wire = this.withHops(meta);
    if (wire.hops! >= this.hopBudget) return;
    for (const [peerId, peer] of this.peers) {
      if (peerId === exceptPeerId || !peer.info?.compatible || peer.knownBlobs.has(meta.hash)) continue;
      peer.knownBlobs.add(meta.hash);
      this.send(peer.link, { t: 'inventory', eventIds: [], blobs: [wire] });
    }
  }

  /** Radio hops between this device and the author of a photo it holds (0 for its own). */
  photoHops(hash: string): number {
    return this.blobHops.get(hash) ?? 0;
  }
}
