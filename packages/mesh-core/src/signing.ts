import type { EventEnvelope } from './types.ts';

/**
 * Signed event envelopes (stretch S6).
 *
 * The author signs the UTF-8 bytes of its envelope's contentHash with ECDSA P-256 / SHA-256.
 * contentHash already covers every other field, so the signature covers the whole event.
 * P-256 rather than Ed25519 because it is the curve all three platforms keep in hardware:
 * Android Keystore (StrongBox where present), the iOS Secure Enclave, and WebCrypto with a
 * non-extractable key.
 *
 * Wire form, self-contained so any hop can verify without a key directory:
 *   "es256:" + base64url(65-byte uncompressed public key) + "." + base64url(64-byte r||s)
 *
 * A valid signature proves the event was not altered after signing, by whoever holds that key.
 * It does not prove who the author is: binding keys to devices is trust on first use at HQ
 * (see authorKeys below), and a conflict is shown to a person, never resolved automatically.
 */

export const SIGNATURE_PREFIX = 'es256:';
const ALG = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const SIGN = { name: 'ECDSA', hash: 'SHA-256' } as const;

export interface EventSigner {
  /** Uncompressed P-256 point, 65 bytes. */
  publicKey: Uint8Array;
  /** Raw r||s (64 bytes) over SHA-256(message). */
  sign(message: Uint8Array): Promise<Uint8Array>;
}

export function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(s: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error('not base64url');
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** A WebCrypto signer. Pass extractable=false (the default) so the private key never leaves the browser's key store. */
export async function webCryptoSigner(keyPair?: CryptoKeyPair): Promise<EventSigner & { keyPair: CryptoKeyPair }> {
  const kp = keyPair ?? ((await crypto.subtle.generateKey(ALG, false, ['sign', 'verify'])) as CryptoKeyPair);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  return {
    keyPair: kp,
    publicKey,
    sign: async (m) => new Uint8Array(await crypto.subtle.sign(SIGN, kp.privateKey, m as BufferSource)),
  };
}

export async function signEnvelope(e: EventEnvelope, signer: EventSigner): Promise<EventEnvelope> {
  const sig = await signer.sign(new TextEncoder().encode(e.contentHash));
  return { ...e, signature: `${SIGNATURE_PREFIX}${toBase64Url(signer.publicKey)}.${toBase64Url(sig)}` };
}

export interface ParsedSignature {
  publicKey: Uint8Array;
  sig: Uint8Array;
  /** Short, stable label for the key: first 8 hex chars of SHA-256(publicKey). */
  keyId: string;
}

/** Short, stable label for a public key: first 8 hex chars of SHA-256(key). */
export async function keyIdOf(publicKey: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', publicKey as BufferSource));
  return [...digest.slice(0, 4)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function parseSignature(signature: string): Promise<ParsedSignature | null> {
  if (!signature.startsWith(SIGNATURE_PREFIX)) return null;
  const [pub, sig, extra] = signature.slice(SIGNATURE_PREFIX.length).split('.');
  if (extra !== undefined || !pub || !sig) return null;
  try {
    const publicKey = fromBase64Url(pub);
    const s = fromBase64Url(sig);
    if (publicKey.length !== 65 || publicKey[0] !== 4 || s.length !== 64) return null;
    return { publicKey, sig: s, keyId: await keyIdOf(publicKey) };
  } catch {
    return null;
  }
}

/** True if the signature is well formed and valid for this envelope's contentHash. */
export async function verifySignature(e: Pick<EventEnvelope, 'contentHash' | 'signature'>): Promise<boolean> {
  if (typeof e.signature !== 'string') return false;
  const p = await parseSignature(e.signature);
  if (!p) return false;
  try {
    const key = await crypto.subtle.importKey('raw', p.publicKey as BufferSource, ALG, false, ['verify']);
    return await crypto.subtle.verify(SIGN, key, p.sig as BufferSource, new TextEncoder().encode(e.contentHash));
  } catch {
    return false;
  }
}

/**
 * How far HQ can trust an event's authorship:
 *  - signed: valid signature by the key this author has always used
 *  - unsigned: no signature (seed data, an older client)
 *  - stripped: no signature, but this author signs its other events
 *  - key-conflict: this author id appears under more than one key; someone may be impersonating it
 * Invalid signatures never get this far: verifyEnvelope rejects them at the first hop.
 */
export type Provenance = 'signed' | 'unsigned' | 'stripped' | 'key-conflict';

export interface AuthorKeys {
  /** keyIds seen for each author, in the order first seen. */
  keys: Map<string, string[]>;
  provenance: Map<string, { status: Provenance; keyId?: string }>;
}

/** Trust on first use, computed over the whole journal so the result does not depend on arrival order. */
export async function authorKeys(events: EventEnvelope[]): Promise<AuthorKeys> {
  const keys = new Map<string, string[]>();
  const keyOf = new Map<string, string>();
  const sorted = [...events].sort((a, b) => (a.eventId < b.eventId ? -1 : 1));
  for (const e of sorted) {
    if (typeof e.signature !== 'string') continue;
    const p = await parseSignature(e.signature);
    if (!p) continue;
    keyOf.set(e.eventId, p.keyId);
    const list = keys.get(e.authorDeviceId) ?? [];
    if (!list.includes(p.keyId)) list.push(p.keyId);
    keys.set(e.authorDeviceId, list);
  }
  const provenance = new Map<string, { status: Provenance; keyId?: string }>();
  for (const e of events) {
    const authorKeyList = keys.get(e.authorDeviceId) ?? [];
    const keyId = keyOf.get(e.eventId);
    let status: Provenance;
    if (!keyId) status = authorKeyList.length ? 'stripped' : 'unsigned';
    else status = authorKeyList.length > 1 ? 'key-conflict' : 'signed';
    provenance.set(e.eventId, { status, keyId });
  }
  return { keys, provenance };
}
