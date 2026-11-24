/** Wire and journal types for RescueMesh. Mirrors packages/event-schema. */

export const SCHEMA_VERSION = 2;
export const PROTOCOL_VERSION = 1;

/** What kind of local model a device can run. Drives "inference follows the mesh". */
export type ModelCaps = 'none' | 'text' | 'image+text';
export type Role = 'responder' | 'lead' | 'commander';
export type InferenceRoute = 'ON_DEVICE' | 'IN_CLOUD';

export type EventType =
  | 'observation.created'
  | 'observation.confirmed'
  | 'ai.suggestion'
  | 'sync.cloud_accepted'
  | 'lead.proposed'
  | 'lead.disposition'
  | 'task.created'
  | 'task.status'
  | 'message.posted'
  | 'broadcast.issued'
  | 'device.named'
  | 'device.checkin'
  | 'rollcall.requested'
  | 'sos.raised'
  | 'sos.acknowledged'
  | 'sos.resolved'
  | 'comment.added'
  | 'place.pinned'
  | 'place.retired';

export interface EventEnvelope {
  schemaVersion: number;
  eventId: string;
  incidentId: string;
  eventType: EventType;
  authorDeviceId: string;
  /** When the thing happened, by the author's clock. */
  occurredAt: string;
  /** When the author's device wrote it to its journal. */
  recordedAt: string;
  payload: Record<string, unknown>;
  /** "sha256:<hex>" over the canonical envelope without contentHash and signature. */
  contentHash: string;
  /** Reserved for signed envelopes (stretch S6). */
  signature: string | null;
}

export interface BlobMeta {
  /** "sha256:<hex>" of the bytes. */
  hash: string;
  mime: string;
  size: number;
}

/**
 * A photo as announced on the wire: how many radio hops it is from the device that took it.
 * Optional, so older clients interoperate (missing means 0). Not part of any hash.
 */
export interface WireBlobMeta extends BlobMeta {
  hops?: number;
}

/**
 * Records travel any distance; a photo is relayed at most this many radio hops from its author.
 * Beyond that only its record moves, and the photo reaches Command through the cloud instead,
 * so one 4 MB photo cannot flood a large mesh.
 */
export const PHOTO_HOP_BUDGET = 3;

export interface AiObservationOutput {
  category: string;
  tags: string[];
  accessState: 'open' | 'partial' | 'blocked' | 'unknown';
  summary: string;
  mentionsPerson: boolean;
  needsHumanReview: boolean;
}

// ---- wire protocol -------------------------------------------------------

export interface HelloMsg {
  t: 'hello';
  v: number;
  incidentId: string;
  deviceId: string;
  role: Role;
  caps: ModelCaps;
}
export interface InventoryMsg {
  t: 'inventory';
  eventIds: string[];
  blobs: WireBlobMeta[];
}
export interface WantMsg {
  t: 'want';
  eventIds: string[];
  blobHashes: string[];
}
export interface EventsMsg {
  t: 'events';
  events: EventEnvelope[];
}
export interface BlobMsg {
  t: 'blob';
  meta: WireBlobMeta;
  dataB64: string;
}
export interface AckMsg {
  t: 'ack';
  eventIds: string[];
  blobHashes: string[];
}

export type WireMessage = HelloMsg | InventoryMsg | WantMsg | EventsMsg | BlobMsg | AckMsg;

/** A one-way pipe to a peer. Transports (RadioSim, Nearby) provide it. */
export interface PeerLink {
  send(msg: WireMessage): void;
}
