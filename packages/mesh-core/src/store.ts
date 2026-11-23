import type { BlobMeta, EventEnvelope } from './types.ts';

/**
 * The durable local journal. This, not Firestore's offline cache, is the source of truth for
 * capture and mesh forwarding. Implementations: MemoryStore (tests, RadioSim scripts),
 * IndexedDB (Command web), Room (Android), SwiftData/SQLite (iOS).
 */
export interface JournalStore {
  /** Returns true if the event was new. Never overwrites an existing eventId. */
  putEvent(e: EventEnvelope): Promise<boolean>;
  getEvent(eventId: string): Promise<EventEnvelope | undefined>;
  listEventIds(): Promise<string[]>;
  allEvents(): Promise<EventEnvelope[]>;

  putBlob(meta: BlobMeta, data: Uint8Array): Promise<boolean>;
  getBlob(hash: string): Promise<{ meta: BlobMeta; data: Uint8Array } | undefined>;
  listBlobs(): Promise<BlobMeta[]>;

  /** Records that a peer confirmed holding an event (delivery state PEER_RECEIVED). */
  addAck(eventId: string, peerDeviceId: string): Promise<void>;
  getAcks(eventId: string): Promise<string[]>;
}

export class MemoryStore implements JournalStore {
  private events = new Map<string, EventEnvelope>();
  private blobs = new Map<string, { meta: BlobMeta; data: Uint8Array }>();
  private acks = new Map<string, Set<string>>();

  async putEvent(e: EventEnvelope): Promise<boolean> {
    if (this.events.has(e.eventId)) return false;
    this.events.set(e.eventId, e);
    return true;
  }
  async getEvent(eventId: string) {
    return this.events.get(eventId);
  }
  async listEventIds() {
    return [...this.events.keys()];
  }
  async allEvents() {
    return [...this.events.values()];
  }
  async putBlob(meta: BlobMeta, data: Uint8Array): Promise<boolean> {
    if (this.blobs.has(meta.hash)) return false;
    this.blobs.set(meta.hash, { meta, data });
    return true;
  }
  async getBlob(hash: string) {
    return this.blobs.get(hash);
  }
  async listBlobs() {
    return [...this.blobs.values()].map((b) => b.meta);
  }
  async addAck(eventId: string, peerDeviceId: string) {
    let set = this.acks.get(eventId);
    if (!set) this.acks.set(eventId, (set = new Set()));
    set.add(peerDeviceId);
  }
  async getAcks(eventId: string) {
    return [...(this.acks.get(eventId) ?? [])];
  }
}
