import { canonicalJson, sha256 } from './canonical.ts';
import { SCHEMA_VERSION } from './types.ts';
import type { EventEnvelope, EventType } from './types.ts';
import { ulid } from './ulid.ts';
import { verifySignature } from './signing.ts';

export type UnsealedEnvelope = Omit<EventEnvelope, 'contentHash' | 'signature'>;

/** Hash covers everything except contentHash and signature, so no field can be altered in transit. */
export async function computeContentHash(e: UnsealedEnvelope | EventEnvelope): Promise<string> {
  const { contentHash: _h, signature: _s, ...rest } = e as EventEnvelope;
  return sha256(canonicalJson(rest));
}

export interface NewEventInput {
  incidentId: string;
  authorDeviceId: string;
  eventType: EventType;
  payload: Record<string, unknown>;
  /** Defaults to now. */
  occurredAt?: Date;
  now?: Date;
}

export async function createEnvelope(input: NewEventInput): Promise<EventEnvelope> {
  const now = input.now ?? new Date();
  const unsealed: UnsealedEnvelope = {
    schemaVersion: SCHEMA_VERSION,
    eventId: ulid(now.getTime()),
    incidentId: input.incidentId,
    eventType: input.eventType,
    authorDeviceId: input.authorDeviceId,
    occurredAt: (input.occurredAt ?? now).toISOString(),
    recordedAt: now.toISOString(),
    payload: input.payload,
  };
  return { ...unsealed, contentHash: await computeContentHash(unsealed), signature: null };
}

export type EnvelopeCheck = { ok: true } | { ok: false; reason: string };

const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** Structural and integrity checks applied to every event received from a peer. */
export async function verifyEnvelope(e: unknown, incidentId: string): Promise<EnvelopeCheck> {
  if (typeof e !== 'object' || e === null) return { ok: false, reason: 'not an object' };
  const env = e as Partial<EventEnvelope>;
  if (env.schemaVersion !== SCHEMA_VERSION) return { ok: false, reason: 'unsupported schemaVersion' };
  if (typeof env.eventId !== 'string' || !ULID_RE.test(env.eventId)) return { ok: false, reason: 'bad eventId' };
  if (env.incidentId !== incidentId) return { ok: false, reason: 'wrong incident' };
  if (typeof env.eventType !== 'string') return { ok: false, reason: 'missing eventType' };
  if (typeof env.authorDeviceId !== 'string' || !env.authorDeviceId) return { ok: false, reason: 'missing author' };
  if (typeof env.occurredAt !== 'string' || typeof env.recordedAt !== 'string') {
    return { ok: false, reason: 'missing timestamps' };
  }
  if (typeof env.payload !== 'object' || env.payload === null || Array.isArray(env.payload)) {
    return { ok: false, reason: 'payload must be an object' };
  }
  let expected: string;
  try {
    expected = await computeContentHash(env as EventEnvelope);
  } catch (err) {
    return { ok: false, reason: `not canonicalisable: ${(err as Error).message}` };
  }
  if (env.contentHash !== expected) return { ok: false, reason: 'contentHash mismatch' };
  // Unsigned events are accepted (older clients, seed data) and flagged at HQ. A signature that
  // is present must be valid: a forged or altered event stops at the first honest hop.
  if (env.signature !== null && env.signature !== undefined && !(await verifySignature(env as EventEnvelope))) {
    return { ok: false, reason: 'bad signature' };
  }
  return { ok: true };
}
