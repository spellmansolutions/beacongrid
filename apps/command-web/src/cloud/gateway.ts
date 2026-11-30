import { heldFromCloud } from "./privacy.ts";
import {
  bytesToBase64,
  base64ToBytes,
  type EventEnvelope,
  type MeshNode,
} from "@beacongrid/mesh-core";
import { getAuth, onAuthStateChanged, type User } from "firebase/auth";
import {
  collection,
  disableNetwork,
  doc,
  enableNetwork,
  getDoc,
  getFirestore,
  onSnapshot,
  serverTimestamp,
  setDoc,
  writeBatch,
  type Firestore,
  type Unsubscribe,
} from "firebase/firestore";
import { firebaseApp } from "../firebase.ts";
import type { IdbStore } from "../journal/idbStore.ts";

/**
 * Command web as a cloud gateway. The local journal stays the source of truth; Firestore is
 * the shared cloud copy. Whenever the uplink is up this:
 *   - creates the demo run in the cloud and joins it as its commander (or, for an incident an
 *     administrator created, joins with the commander code),
 *   - uploads every journal event and photo the cloud does not have yet, whoever authored it,
 *     except person-related reports and everything about them (see privacy.ts),
 *   - imports events other gateways uploaded (re-verified like any mesh event),
 *   - fetches photos it is missing on demand,
 *   - records sync.cloud_accepted for what it uploaded, so the field learns over the mesh
 *     that its reports reached the cloud.
 * When RadioSim cuts this device's uplink, Firestore is taken offline too.
 */

export type CloudState =
  | { kind: "off"; reason: string }
  | { kind: "connecting" }
  | { kind: "synced"; events: number }
  | { kind: "syncing"; pending: number }
  | { kind: "offline" }
  | { kind: "error"; message: string };

export interface GatewayDeps {
  incidentId: string;
  deviceId: string;
  label: string;
  node: () => MeshNode;
  store: () => IdbStore;
  onState: (s: CloudState) => void;
  log: (kind: "mesh" | "warn" | "info", text: string) => void;
}

const hexOf = (hash: string) => hash.replace(/^sha256:/, "");
const ENVELOPE_KEYS = [
  "schemaVersion",
  "eventId",
  "incidentId",
  "eventType",
  "authorDeviceId",
  "occurredAt",
  "recordedAt",
  "payload",
  "contentHash",
  "signature",
] as const;

function toEnvelope(data: Record<string, unknown>): EventEnvelope {
  const e: Record<string, unknown> = {};
  for (const k of ENVELOPE_KEYS) e[k] = data[k] ?? null;
  return e as unknown as EventEnvelope;
}

function cloudPhotoHashes(events: EventEnvelope[], heldHashes: ReadonlySet<string>): Set<string> {
  return new Set(
    events.flatMap((e) => Array.isArray(e.payload.evidenceHashes) ? e.payload.evidenceHashes : [])
      .filter((h): h is string => typeof h === "string" && !heldHashes.has(h)),
  );
}

export class Gateway {
  private deps: GatewayDeps;
  private db: Firestore | null = null;
  private user: User | null = null;
  private member = false;
  private online = false;
  private cloudIds = new Set<string>();
  private firstSnapshot = false;
  private unsub: Unsubscribe | null = null;
  private running = false;
  private again = false;
  private missingBlobs = new Set<string>();
  private uploadedBlobs = new Set<string>();
  private retryTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(deps: GatewayDeps) {
    this.deps = deps;
  }

  start(): void {
    this.db = getFirestore(firebaseApp());
    this.deps.onState({ kind: "connecting" });
    onAuthStateChanged(getAuth(firebaseApp()), (u) => {
      this.user = u;
      if (u) void this.join();
    });
  }

  /** Called when the (simulated or real) uplink changes. */
  async setUplink(up: boolean): Promise<void> {
    if (!this.db || up === this.online) return;
    this.online = up;
    if (up) {
      await enableNetwork(this.db);
      this.deps.log("info", "Cloud gateway online");
      if (!this.member && this.user) void this.join();
      this.kick();
    } else {
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
      await disableNetwork(this.db);
      this.deps.onState({ kind: "offline" });
      this.deps.log(
        "info",
        "Cloud gateway offline: journal keeps working locally",
      );
    }
  }

  /** Something changed locally; upload when possible. */
  kick(): void {
    if (this.running) {
      this.again = true;
      return;
    }
    void this.sync();
  }

  private joining = false;

  private async join(): Promise<void> {
    if (this.joining || this.member) return;
    this.joining = true;
    const { incidentId, deviceId, label } = this.deps;
    const db = this.db!;
    const uid = this.user!.uid;
    try {
      const ref = doc(db, `incidents/${incidentId}/members/${uid}`);
      const existing = await getDoc(ref).catch(() => null);
      if (!existing?.exists()) {
        if (/^run-[a-z0-9]{8}$/.test(incidentId)) {
          // A demo run: create it and become its commander in one atomic write.
          const batch = writeBatch(db);
          batch.set(doc(db, `incidents/${incidentId}`), {
            kind: "demo-run",
            title: `Demo run ${incidentId}`,
            createdBy: uid,
            createdAt: serverTimestamp(),
          });
          batch.set(ref, {
            role: "commander",
            deviceId,
            label,
            joinedAt: serverTimestamp(),
          });
          await batch.commit();
          this.deps.log("info", `Created demo run ${incidentId} in the cloud`);
        } else {
          const code = import.meta.env.VITE_INCIDENT_COMMANDER_CODE;
          if (!code)
            throw new Error("no commander code configured for this incident");
          await setDoc(ref, {
            role: "commander",
            deviceId,
            label,
            joinCode: code,
            joinedAt: serverTimestamp(),
          });
          this.deps.log(
            "info",
            "Joined the incident in the cloud as commander",
          );
        }
      }
      this.member = true;
      this.listen();
    } catch (err) {
      this.deps.onState({
        kind: "error",
        message: `could not join incident: ${(err as Error).message}`,
      });
    } finally {
      this.joining = false;
    }
  }

  private listen(): void {
    const db = this.db!;
    this.unsub?.();
    this.unsub = onSnapshot(
      collection(db, `incidents/${this.deps.incidentId}/events`),
      async (snap) => {
        const fresh: EventEnvelope[] = [];
        for (const change of snap.docChanges()) {
          if (change.type !== "added") continue;
          this.cloudIds.add(change.doc.id);
          fresh.push(toEnvelope(change.doc.data()));
        }
        this.firstSnapshot = true;
        if (fresh.length) {
          const added = await this.deps.node().importEvents(fresh);
          if (added)
            this.deps.log(
              "mesh",
              `Imported ${added} event${added === 1 ? "" : "s"} from the cloud`,
            );
        }
        this.kick();
      },
      (err) => this.deps.onState({ kind: "error", message: err.message }),
    );
  }

  private async sync(): Promise<void> {
    if (!this.db || !this.member || !this.firstSnapshot || !this.online) return;
    this.running = true;
    try {
      do {
        this.again = false;
        await this.uploadOnce();
        await this.fetchMissingBlobs();
      } while (this.again && this.online);
    } catch (err) {
      this.deps.onState({ kind: "error", message: (err as Error).message });
      this.deps.log("warn", `Cloud sync failed: ${(err as Error).message}`);
      this.scheduleRetry();
    } finally {
      this.running = false;
    }
  }

  private scheduleRetry(): void {
    if (!this.online || this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      this.kick();
    }, 30_000);
  }

  private async uploadOnce(): Promise<void> {
    const { incidentId } = this.deps;
    const db = this.db!;
    const store = this.deps.store();
    const all = await store.allEvents();
    const held = heldFromCloud(all);
    const eligible = all.filter((e) => !held.eventIds.has(e.eventId));
    const events = eligible.filter((e) => !this.cloudIds.has(e.eventId));
    if (events.length)
      this.deps.onState({ kind: "syncing", pending: events.length });

    // An event can arrive before its photo. Revisit hashes even for events already uploaded.
    const hashes = cloudPhotoHashes(eligible, held.blobHashes);
    let failed = false;
    for (const hash of hashes) {
      if (this.uploadedBlobs.has(hash)) continue;
      const blob = await store.getBlob(hash);
      if (!blob) continue;
      const ref = doc(db, `incidents/${incidentId}/blobs/${hexOf(hash)}`);
      try {
        if (!(await getDoc(ref)).exists()) {
          await setDoc(ref, {
            hash,
            mime: blob.meta.mime,
            size: blob.meta.size,
            dataB64: bytesToBase64(blob.data),
            uploadedBy: this.user!.uid,
            uploadedAt: serverTimestamp(),
          });
        }
        this.uploadedBlobs.add(hash);
      } catch (err) {
        failed = true;
        this.deps.log(
          "warn",
          `Photo ${hash.slice(7, 15)} not uploaded: ${(err as Error).message}`,
        );
      }
    }

    const accepted: string[] = [];
    for (const e of events) {
      try {
        await setDoc(doc(db, `incidents/${incidentId}/events/${e.eventId}`), {
          ...e,
          uploadedBy: this.user!.uid,
          uploadedAt: serverTimestamp(),
        });
        this.cloudIds.add(e.eventId);
        if (e.eventType !== "sync.cloud_accepted") accepted.push(e.eventId);
      } catch (err) {
        failed = true;
        this.deps.log(
          "warn",
          `Event ${e.eventType} ${e.eventId.slice(-6)} not uploaded: ${(err as Error).message}`,
        );
      }
    }
    if (accepted.length) {
      this.deps.log(
        "mesh",
        `Uploaded ${accepted.length} event${accepted.length === 1 ? "" : "s"} to the cloud`,
      );
      // Tell the mesh: these are safe in the cloud. This event is uploaded on the next pass.
      await this.deps
        .node()
        .append("sync.cloud_accepted", {
          eventIds: accepted,
          gatewayDeviceId: this.deps.deviceId,
        });
      this.again = true;
    }
    if (failed) {
      this.deps.onState({ kind: "error", message: "Cloud upload incomplete. Retrying." });
      this.scheduleRetry();
    } else if (!this.again) {
      this.deps.onState({ kind: "synced", events: this.cloudIds.size });
    }
  }

  /** Fetch attachments for cloud events when they have not crossed the local mesh. */
  private async fetchMissingBlobs(): Promise<void> {
    const db = this.db!;
    const store = this.deps.store();
    const events = await store.allEvents();
    const held = heldFromCloud(events);
    const wanted = cloudPhotoHashes(
      events.filter((e) => this.cloudIds.has(e.eventId) && !held.eventIds.has(e.eventId)),
      held.blobHashes,
    );
    for (const hash of wanted) {
      if (this.missingBlobs.has(hash) || (await store.getBlob(hash))) continue;
      const snap = await getDoc(
        doc(db, `incidents/${this.deps.incidentId}/blobs/${hexOf(hash)}`),
      );
      if (!snap.exists()) {
        this.missingBlobs.add(hash);
        setTimeout(() => {
          this.missingBlobs.delete(hash);
          if (this.online) this.kick();
        }, 30_000);
        continue;
      }
      const d = snap.data();
      const meta = await this.deps
        .node()
        .addBlob(String(d.mime), base64ToBytes(String(d.dataB64)));
      if (meta.hash !== hash)
        this.deps.log(
          "warn",
          `Cloud photo ${hash.slice(7, 15)} failed its hash check`,
        );
      else
        this.deps.log(
          "mesh",
          `Fetched photo ${hash.slice(7, 15)} from the cloud`,
        );
    }
  }
}
