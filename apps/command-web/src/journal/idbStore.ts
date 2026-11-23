import type { BlobMeta, EventEnvelope, JournalStore } from '@beacongrid/mesh-core';

/**
 * Durable journal for Command web in IndexedDB. Same contract as MemoryStore: events are
 * immutable and keyed by eventId, blobs are content-addressed, acks are a set per event.
 * One database per incident and device, so a reset only needs to delete one database.
 */

const VERSION = 1;

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('transaction aborted'));
  });
}

export function journalDbName(incidentId: string, deviceId: string): string {
  return `beacongrid:${incidentId}:${deviceId}`;
}

export async function openIdbStore(name: string): Promise<IdbStore> {
  const open = indexedDB.open(name, VERSION);
  open.onupgradeneeded = () => {
    const db = open.result;
    if (!db.objectStoreNames.contains('events')) db.createObjectStore('events', { keyPath: 'eventId' });
    if (!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs', { keyPath: 'meta.hash' });
    if (!db.objectStoreNames.contains('acks')) db.createObjectStore('acks', { keyPath: 'eventId' });
  };
  return new IdbStore(await req(open));
}

export async function deleteIdbStore(name: string): Promise<void> {
  await req(indexedDB.deleteDatabase(name));
}

export class IdbStore implements JournalStore {
  private db: IDBDatabase;
  constructor(db: IDBDatabase) {
    this.db = db;
  }

  close(): void {
    this.db.close();
  }

  async putEvent(e: EventEnvelope): Promise<boolean> {
    const tx = this.db.transaction('events', 'readwrite');
    const store = tx.objectStore('events');
    const existing = await req(store.getKey(e.eventId));
    if (existing === undefined) store.add(e);
    await done(tx);
    return existing === undefined;
  }

  async getEvent(eventId: string): Promise<EventEnvelope | undefined> {
    return req(this.db.transaction('events').objectStore('events').get(eventId));
  }

  async listEventIds(): Promise<string[]> {
    const keys = await req(this.db.transaction('events').objectStore('events').getAllKeys());
    return keys.map(String);
  }

  async allEvents(): Promise<EventEnvelope[]> {
    return req(this.db.transaction('events').objectStore('events').getAll());
  }

  async putBlob(meta: BlobMeta, data: Uint8Array): Promise<boolean> {
    const tx = this.db.transaction('blobs', 'readwrite');
    const store = tx.objectStore('blobs');
    const existing = await req(store.getKey(meta.hash));
    if (existing === undefined) store.add({ meta, data });
    await done(tx);
    return existing === undefined;
  }

  async getBlob(hash: string): Promise<{ meta: BlobMeta; data: Uint8Array } | undefined> {
    return req(this.db.transaction('blobs').objectStore('blobs').get(hash));
  }

  async listBlobs(): Promise<BlobMeta[]> {
    const all: { meta: BlobMeta }[] = await req(this.db.transaction('blobs').objectStore('blobs').getAll());
    return all.map((b) => b.meta);
  }

  async addAck(eventId: string, peerDeviceId: string): Promise<void> {
    const tx = this.db.transaction('acks', 'readwrite');
    const store = tx.objectStore('acks');
    const row: { eventId: string; peers: string[] } | undefined = await req(store.get(eventId));
    const peers = new Set(row?.peers ?? []);
    if (!peers.has(peerDeviceId)) {
      peers.add(peerDeviceId);
      store.put({ eventId, peers: [...peers] });
    }
    await done(tx);
  }

  async getAcks(eventId: string): Promise<string[]> {
    const row: { peers: string[] } | undefined = await req(this.db.transaction('acks').objectStore('acks').get(eventId));
    return row?.peers ?? [];
  }

  /** All acks at once, for rendering delivery state without one query per event. */
  async allAcks(): Promise<Map<string, string[]>> {
    const rows: { eventId: string; peers: string[] }[] = await req(this.db.transaction('acks').objectStore('acks').getAll());
    return new Map(rows.map((r) => [r.eventId, r.peers]));
  }
}
