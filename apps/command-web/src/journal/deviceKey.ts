import { webCryptoSigner, type EventSigner } from '@beacongrid/mesh-core';

/**
 * This station's event-signing key (S6): a WebCrypto ECDSA P-256 key pair generated with
 * extractable=false and kept in IndexedDB. The browser can sign with it but no script, ours
 * included, can read the private key out. One key per device id, kept across demo runs.
 */

const DB = 'beacongrid:keys';

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

export async function deviceSigner(deviceId: string): Promise<EventSigner | undefined> {
  try {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore('keys');
    const db = await req(open);
    try {
      const saved = (await req(db.transaction('keys').objectStore('keys').get(deviceId))) as CryptoKeyPair | undefined;
      if (saved) return await webCryptoSigner(saved);
      const signer = await webCryptoSigner();
      await req(db.transaction('keys', 'readwrite').objectStore('keys').put(signer.keyPair, deviceId));
      return signer;
    } finally {
      db.close();
    }
  } catch {
    return undefined;
  }
}
