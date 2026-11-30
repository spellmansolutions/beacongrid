import {
  authorKeys,
  cleanDeviceName,
  keyIdOf,
  MeshNode,
  projectIncident,
  ulid,
  type BlobMeta,
  type EventEnvelope,
  type IncidentView,
  type ModelCaps,
  type ObservationView,
  type PeerInfo,
  type EventSigner,
  type CommentTargetType,
  type CommentView,
  type PlaceKind,
  type PlacePriority,
  type TaskKind,
  type Provenance,
} from "@beacongrid/mesh-core";
import { deviceSigner } from "../journal/deviceKey.ts";
import {
  findContradictions,
  type Contradiction,
} from "../ai/contradictions.ts";
import {
  nearbyReports,
  type NearbyReport,
  type PreSendResult,
} from "../ai/fieldChecks.ts";
import { catchUpInput, threadInput } from "../ai/chatAi.ts";
import { teamRows } from "./team.ts";
import { connectRadioSim } from "@beacongrid/mesh-core/radiosim";
import {
  brief,
  correlate,
  NoRouteError,
  type BriefingResult,
  onDeviceModelState,
  prepareOnDeviceModel,
  preSendCheck,
  catchUp,
  shortenBroadcast,
  summarizeThread,
  type CatchUpResult,
  tagPhoto,
  type ModelState,
  type Purpose,
} from "../ai/router.ts";
import { Gateway, type CloudState } from "../cloud/gateway.ts";
import { heldFromCloud } from "../cloud/privacy.ts";
import {
  firebaseConfigured,
  loadPolicy,
  POLICY_DEFAULTS,
  type Policy,
} from "../firebase.ts";
import {
  deleteIdbStore,
  journalDbName,
  openIdbStore,
  type IdbStore,
} from "../journal/idbStore.ts";
import { newRunId, seedRun } from "./seed.ts";

/**
 * Command web as a RescueMesh node. Owns the journal, the mesh connection, the read model
 * and the auto-tagger that makes inference follow the mesh: when a photo from a device with
 * no model reaches this node, Chrome tags it on-device and the suggestion syncs back.
 *
 * Exposed to React through subscribe/getSnapshot (useSyncExternalStore).
 */

/** Demo incident centre (simulated). */
export const INCIDENT_CENTRE = { lat: 37.7749, lon: -122.4194 };

export type AiStatus =
  | { kind: "working"; purpose: Purpose }
  | { kind: "waiting"; reason: string }
  | { kind: "error"; message: string };

export interface LogEntry {
  id: number;
  at: Date;
  kind: "mesh" | "ai" | "warn" | "info";
  text: string;
}

export interface ReportDraft {
  bytes: Uint8Array;
  mime: string;
  location: {
    latE7: number;
    lonE7: number;
    accuracyM: number;
    simulated: boolean;
  };
  note: string;
  nearby: NearbyReport[];
}

export interface Snapshot {
  deviceId: string;
  label: string;
  incidentId: string;
  radio: "connecting" | "open" | "closed" | "off";
  peers: PeerInfo[];
  simUplink: boolean;
  online: boolean;
  uplink: boolean;
  modelState: ModelState;
  downloadProgress: number | null;
  policy: Policy;
  view: IncidentView;
  events: EventEnvelope[];
  acks: Map<string, string[]>;
  blobs: Set<string>;
  receivedAt: Map<string, Date>;
  /** Authorship check for every event, by eventId (S6). */
  provenance: Map<string, { status: Provenance; keyId?: string }>;
  /** Short id of this station's own signing key, or null when it cannot sign. */
  ownKeyId: string | null;
  /** Team accountability: when each device was last heard (this session) and through which peer. */
  heard: Map<string, { at: Date; via: string }>;
  /** Minutes of silence before a responder is flagged overdue (per browser). */
  overdueMin: number;
  /** Chat: when this station last caught up, and the latest catch-up summary (shown only). */
  chatReadAt: string;
  catchUp: CatchUpResult | null;
  catchUpStatus:
    { kind: "idle" } | { kind: "working" } | { kind: "error"; message: string };
  /** Nearby reports that disagree on open vs blocked (S5). A rule, recomputed on every change. */
  contradictions: Contradiction[];
  aiStatus: Map<string, AiStatus>;
  cloud: CloudState;
  correlating: boolean;
  /** The latest briefing: shown on this station only, never journaled or sent. */
  briefing: BriefingResult | null;
  briefingStatus:
    { kind: "idle" } | { kind: "working" } | { kind: "error"; message: string };
  commanderName: string;
  log: LogEntry[];
}

const RADIOSIM_URL = import.meta.env.VITE_RADIOSIM_URL || "ws://127.0.0.1:8787";
const RADIOSIM_HTTP = RADIOSIM_URL.replace(/^ws/, "http").replace(/\/$/, "");
const RUN_KEY = "beacongrid.run";
const SEEDED_KEY = "beacongrid.seeded";

/** The demo run this station works in. Each run is its own incident: own journal, own cloud copy. */
function activeRun(): string {
  try {
    const saved = localStorage.getItem(RUN_KEY);
    if (saved) return saved;
  } catch {
    /* storage unavailable: a fresh run each load */
  }
  const id = newRunId();
  try {
    localStorage.setItem(RUN_KEY, id);
  } catch {
    /* ignore */
  }
  return id;
}

function storageGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storageSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}

/** Tell RadioSim (when there is one) which run every device should be in. Resets its layout. */
async function announceRun(incidentId: string): Promise<boolean> {
  try {
    const res = await fetch(`${RADIOSIM_HTTP}/api/incident`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ incidentId }),
    });
    return res.ok;
  } catch {
    return false;
  }
}
/** Give the author's own device a moment to publish its suggestion before we step in. */
const PEER_GRACE_MS = 1200;
/** Extra wait per better-placed tagging station in range. */
const PEER_TURN_MS = 4000;

function deviceIdentity(): { deviceId: string; label: string } {
  const key = "beacongrid.device";
  try {
    const saved = localStorage.getItem(key);
    if (saved) return JSON.parse(saved);
  } catch {
    /* storage unavailable: use a fresh identity */
  }
  const id = {
    deviceId: `web-${Math.random().toString(36).slice(2, 6)}`,
    label: "Staging post (Chrome)",
  };
  try {
    localStorage.setItem(key, JSON.stringify(id));
  } catch {
    /* ignore */
  }
  return id;
}

export class CommandNode {
  private listeners = new Set<() => void>();
  private snap: Snapshot;
  private store!: IdbStore;
  private signer: EventSigner | undefined;
  /** Events with doubtful authorship, and contradiction groups, already reported in the activity log. */
  private flagged = new Set<string>();
  private node!: MeshNode;
  private radio: { close(): void } | null = null;
  private logSeq = 0;
  private refreshQueued = false;
  private inFlight = new Set<string>();
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private blobUrls = new Map<string, string>();
  private gateway: Gateway | null = null;

  constructor() {
    const { deviceId, label } = deviceIdentity();
    this.snap = {
      deviceId,
      label,
      incidentId: activeRun(),
      radio: "off",
      peers: [],
      simUplink: true,
      online: navigator.onLine,
      uplink: navigator.onLine,
      modelState: "unsupported",
      downloadProgress: null,
      policy: { ...POLICY_DEFAULTS },
      view: projectIncident([]),
      events: [],
      acks: new Map(),
      blobs: new Set(),
      receivedAt: new Map(),
      provenance: new Map(),
      ownKeyId: null,
      contradictions: [],
      chatReadAt: "",
      heard: new Map(),
      overdueMin: Number(storageGet("beacongrid.overdueMin")) || 15,
      catchUp: null,
      catchUpStatus: { kind: "idle" },
      aiStatus: new Map(),
      cloud: { kind: "off", reason: "starting" },
      correlating: false,
      briefing: null,
      briefingStatus: { kind: "idle" },
      commanderName: loadCommanderName(),
      log: [],
    };
  }

  // ---- React binding -------------------------------------------------------

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getSnapshot = (): Snapshot => this.snap;

  private set(patch: Partial<Snapshot>): void {
    this.snap = { ...this.snap, ...patch };
    for (const fn of this.listeners) fn();
  }

  private log(kind: LogEntry["kind"], text: string): void {
    const entry: LogEntry = { id: ++this.logSeq, at: new Date(), kind, text };
    this.set({ log: [entry, ...this.snap.log].slice(0, 200) });
  }

  // ---- lifecycle -----------------------------------------------------------

  async start(): Promise<void> {
    this.set({ chatReadAt: storageGet(this.chatReadKey()) ?? "" });
    this.store = await openIdbStore(
      journalDbName(this.snap.incidentId, this.snap.deviceId),
    );
    const modelState = await onDeviceModelState();
    this.signer = await deviceSigner(this.snap.deviceId);
    if (!this.signer)
      this.log(
        "warn",
        "No signing key in this browser: reports from this station go out unsigned",
      );
    this.set({ modelState });
    this.node = this.createNode(modelState);
    if (storageGet(SEEDED_KEY) !== this.snap.incidentId) {
      const n = await seedRun(this.node, INCIDENT_CENTRE).catch(() => 0);
      storageSet(SEEDED_KEY, this.snap.incidentId);
      if (n)
        this.log(
          "info",
          `Demo run ${this.snap.incidentId} started with ${n} earlier reports from two field teams`,
        );
    }
    await this.refresh();

    window.addEventListener("online", this.onConnectivity);
    window.addEventListener("offline", this.onConnectivity);
    setInterval(() => void this.pollModel(), 5000);

    this.connectRadio();
    if (firebaseConfigured) {
      this.gateway = new Gateway({
        incidentId: this.snap.incidentId,
        deviceId: this.snap.deviceId,
        label: this.snap.label,
        node: () => this.node,
        store: () => this.store,
        onState: (cloud) => this.set({ cloud }),
        log: (kind, text) => this.log(kind, text),
      });
      this.gateway.start();
      void this.gateway.setUplink(this.snap.uplink);
    } else {
      this.set({ cloud: { kind: "off", reason: "Firebase not configured" } });
    }
    void loadPolicy().then((policy) => {
      this.set({ policy });
      this.log(
        "info",
        `Routing policy loaded: capture tags ${policy.route_capture_tags.toLowerCase()}`,
      );
      this.scheduleTagging();
    });
    this.log(
      "info",
      `Journal opened for ${this.snap.label} (${this.snap.deviceId})`,
    );
    this.scheduleTagging();
  }

  private capsFor(state: ModelState): ModelCaps {
    return state === "available" ? "image+text" : "none";
  }

  private createNode(state: ModelState): MeshNode {
    const node = new MeshNode({
      deviceId: this.snap.deviceId,
      incidentId: this.snap.incidentId,
      role: "commander",
      caps: this.capsFor(state),
      store: this.store,
      signer: this.signer,
    });
    node.on("event", (e, from) => {
      if (from) {
        this.snap.receivedAt.set(e.eventId, new Date());
        // Last heard, by this station's clock, and which peer handed it over (the author itself when direct).
        const prev = this.snap.heard.get(e.authorDeviceId);
        if (!prev || prev.at.getTime() < Date.now() - 1000)
          this.snap.heard.set(e.authorDeviceId, { at: new Date(), via: from });
        this.log("mesh", `Received ${e.eventType} from ${from}`);
        if (e.eventType === "sos.raised")
          this.log("warn", `SOS from ${e.authorDeviceId}: needs help`);
      }
      this.queueRefresh();
    });
    node.on("blob", (meta, from) => {
      if (from)
        this.log(
          "mesh",
          `Received photo ${meta.hash.slice(7, 15)} (${Math.round(meta.size / 1024)} KB) from ${from}`,
        );
      this.queueRefresh();
    });
    node.on("ack", () => this.queueRefresh());
    node.on("peers", (peers) => {
      this.set({ peers });
      this.scheduleTagging();
    });
    node.on("rejected", (reason, from) =>
      this.log("warn", `Rejected data from ${from}: ${reason}`),
    );
    node.on("error", (err) => this.log("warn", `Mesh error: ${String(err)}`));
    return node;
  }

  private connectRadio(): void {
    this.radio?.close();
    this.radio = connectRadioSim(this.node, {
      url: RADIOSIM_URL,
      label: this.snap.label,
      platform: "web",
      internet: true,
      onStatus: (radio) => {
        this.set({ radio });
        if (radio === "closed") this.set({ peers: [] });
      },
      onEnv: ({ internet, incidentId }) => {
        // Command owns the run: if RadioSim is on another one, move the room onto ours.
        if (incidentId !== this.snap.incidentId) {
          void announceRun(this.snap.incidentId).then(
            (ok) =>
              ok &&
              this.log(
                "info",
                `RadioSim moved to demo run ${this.snap.incidentId}`,
              ),
          );
        }
        if (internet !== this.snap.simUplink)
          this.log(
            "info",
            `RadioSim uplink ${internet ? "restored" : "cut"} for this device`,
          );
        this.set({ simUplink: internet });
        this.updateUplink();
      },
    });
  }

  private onConnectivity = () => {
    this.set({ online: navigator.onLine });
    this.updateUplink();
  };

  private updateUplink(): void {
    const uplink = this.snap.online && this.snap.simUplink;
    if (uplink !== this.snap.uplink) {
      this.set({ uplink });
      void this.gateway?.setUplink(uplink);
      this.scheduleTagging();
    }
  }

  private async pollModel(): Promise<void> {
    const state = await onDeviceModelState();
    if (state === this.snap.modelState) return;
    const before = this.snap.modelState;
    this.set({ modelState: state });
    this.log("ai", `On-device model: ${before} → ${state}`);
    // Peers learn our capabilities in the hello message, so reconnect when they change.
    if (this.capsFor(before) !== this.capsFor(state)) {
      this.node = this.createNode(state);
      this.connectRadio();
    }
    this.scheduleTagging();
  }

  /** Must be called from a click handler: Chrome only downloads models after a user gesture. */
  async prepareModel(): Promise<void> {
    this.set({ downloadProgress: 0 });
    this.log("ai", "Preparing the on-device model (Gemini Nano in Chrome)");
    try {
      await prepareOnDeviceModel(this.snap.policy, (p) =>
        this.set({ downloadProgress: p }),
      );
      this.log("ai", "On-device model ready");
    } catch (err) {
      this.log("warn", `On-device model could not be prepared: ${String(err)}`);
    } finally {
      this.set({ downloadProgress: null });
      await this.pollModel();
    }
  }

  /**
   * Start a new demo run: a fresh incident with the seed reports, a fresh cloud copy, and every
   * RadioSim device switched to it with the starting layout. Nothing is deleted from the old
   * run's cloud copy (the journal is append-only); this station's local copy of it is dropped.
   */
  async newRun(): Promise<void> {
    const old = this.snap.incidentId;
    const next = newRunId();
    this.radio?.close();
    this.store.close();
    storageSet(RUN_KEY, next);
    await announceRun(next);
    await deleteIdbStore(journalDbName(old, this.snap.deviceId));
    location.reload();
  }

  // ---- read model ------------------------------------------------------------

  private queueRefresh(): void {
    if (this.refreshQueued) return;
    this.refreshQueued = true;
    setTimeout(() => {
      this.refreshQueued = false;
      void this.refresh().then(() => this.scheduleTagging());
    }, 50);
  }

  private async refresh(): Promise<void> {
    const [events, acks, blobs] = await Promise.all([
      this.store.allEvents(),
      this.store.allAcks(),
      this.store.listBlobs(),
    ]);
    const { provenance } = await authorKeys(events);
    const ownKeyId = this.signer ? await keyIdOf(this.signer.publicKey) : null;
    const view = projectIncident(events);
    const held = heldFromCloud(events);
    const contradictions = findContradictions(observationsForAi(view, held));
    for (const c of contradictions) {
      if (this.flagged.has(c.key)) continue;
      this.flagged.add(c.key);
      this.log(
        "warn",
        `Reports disagree on access within ${c.spanM} m: ${c.blocked.length} blocked, ${c.open.length} open (Leads tab)`,
      );
    }
    this.set({
      events,
      view,
      acks,
      blobs: new Set(blobs.map((b) => b.hash)),
      provenance,
      ownKeyId,
      contradictions,
    });
    this.reportProvenance(provenance);
    this.gateway?.kick();
  }

  /** Say once, in the activity log, when an event's authorship is in doubt. Never hidden, never auto-resolved. */
  private reportProvenance(provenance: Snapshot["provenance"]): void {
    for (const [eventId, p] of provenance) {
      if (
        (p.status !== "key-conflict" && p.status !== "stripped") ||
        this.flagged.has(eventId)
      )
        continue;
      this.flagged.add(eventId);
      const e = this.snap.events.find((x) => x.eventId === eventId);
      const who = e?.authorDeviceId ?? "unknown device";
      this.log(
        "warn",
        p.status === "key-conflict"
          ? `${e?.eventType ?? "Event"} claims to be from ${who}, which has signed with more than one key: check before acting on it`
          : `${e?.eventType ?? "Event"} from ${who} arrived unsigned, though that device signs its reports`,
      );
    }
  }

  /** Radio hops this photo crossed to reach this station (0: authored here, or before this session). */
  photoHops(hash: string): number {
    return this.node.photoHops(hash);
  }

  async blobUrl(hash: string): Promise<string | null> {
    const cached = this.blobUrls.get(hash);
    if (cached) return cached;
    const blob = await this.store.getBlob(hash);
    if (!blob) return null;
    const url = URL.createObjectURL(
      new Blob([blob.data as BlobPart], { type: blob.meta.mime }),
    );
    this.blobUrls.set(hash, url);
    return url;
  }

  // ---- authoring ---------------------------------------------------------------

  /** A report entered at the staging post itself (also how judges try the app without phones). */
  // ---- calls for help (SOS) ----------------------------------------------------

  /** A named person at this station has seen the call and is acting on it. Travels back to the caller. */
  async acknowledgeSos(sosId: string): Promise<void> {
    const by = this.snap.commanderName.trim();
    if (!by) throw new Error("Enter the commander name first");
    await this.node.append("sos.acknowledged", { sosId, by });
    this.log("info", `SOS acknowledged by ${by}`);
  }

  /** Help reached them: closes the call for everyone. */
  async resolveSos(sosId: string, note = ""): Promise<void> {
    const by = this.snap.commanderName.trim();
    if (!by) throw new Error("Enter the commander name first");
    await this.node.append("sos.resolved", {
      sosId,
      by,
      note: note.slice(0, 140),
    });
    this.log("info", `SOS resolved by ${by}`);
  }

  // ---- team accountability -----------------------------------------------------

  setOverdueMin(min: number): void {
    storageSet("beacongrid.overdueMin", String(min));
    this.set({ overdueMin: min });
  }

  /** Ask every device to answer; phones reply with a check-in carrying the roll call's id. */
  async rollCall(): Promise<void> {
    const issuedBy = this.snap.commanderName.trim();
    if (!issuedBy) throw new Error("Enter the commander name first");
    await this.node.append("rollcall.requested", {
      rollCallId: `rc-${ulid(Date.now()).slice(-10).toLowerCase()}`,
      issuedBy,
    });
    this.log("info", `Roll call by ${issuedBy}`);
  }

  // ---- chat and broadcasts ------------------------------------------------------

  private chatReadKey(): string {
    return `beacongrid.chatRead.${this.snap.incidentId}`;
  }

  /** Mark the chat read up to now (per browser, per run). */
  markChatRead(): void {
    const now = new Date().toISOString();
    storageSet(this.chatReadKey(), now);
    this.set({ chatReadAt: now });
  }

  /** The pre-send check on a message: personal details and the photo. On-device only. */
  async checkMessage(
    text: string,
    file: File | null,
  ): Promise<PreSendResult & { latencyMs: number }> {
    const img = file ? await downscale(file) : null;
    return preSendCheck(
      { note: text, image: img?.bytes, mime: img?.mime, nearby: [] },
      { modelState: this.snap.modelState },
    );
  }

  /** Post to everyone, or address one device. Every device relays and can read it: addressed, not private. */
  async postMessage(m: {
    text: string;
    to: string | null;
    file: File | null;
    personRelated: boolean;
    replyTo?: string | null;
  }): Promise<void> {
    let meta: BlobMeta | null = null;
    if (m.file) {
      const img = await downscale(m.file);
      meta = await this.node.addBlob(img.mime, img.bytes);
    }
    await this.node.append("message.posted", {
      messageId: `msg-${ulid(Date.now()).slice(-10).toLowerCase()}`,
      to: m.to ?? "all",
      text: m.text.trim().slice(0, 500),
      authorLabel: this.snap.commanderName.trim().slice(0, 40),
      privacyClass: m.personRelated ? "person_related" : "general",
      evidenceHashes: meta ? [meta.hash] : [],
      ...(m.replyTo ? { replyTo: m.replyTo } : {}),
    });
  }

  /** A commander's broadcast: relayed to every device, shown until it expires. */
  async issueBroadcast(b: {
    text: string;
    priority: "info" | "urgent";
    minutes: number;
  }): Promise<void> {
    const issuedBy = this.snap.commanderName.trim();
    if (!issuedBy) throw new Error("Enter the commander name first");
    await this.node.append("broadcast.issued", {
      broadcastId: `bc-${ulid(Date.now()).slice(-10).toLowerCase()}`,
      text: b.text.trim().slice(0, 280),
      priority: b.priority,
      issuedBy,
      expiresAt: new Date(Date.now() + b.minutes * 60_000).toISOString(),
    });
    this.log("info", `Broadcast (${b.priority}) issued by ${issuedBy}`);
  }

  async shorten(
    text: string,
  ): Promise<{ text: string | null; route: string; latencyMs: number }> {
    return shortenBroadcast(text, {
      policy: this.snap.policy,
      uplink: this.snap.uplink,
      modelState: this.snap.modelState,
    });
  }

  /** A chat message that describes the ground becomes a report; the note tagger then structures it. */
  async fileMessageAsReport(messageId: string): Promise<void> {
    const m = this.snap.view.messages.get(messageId);
    if (!m || !m.text.trim()) return;
    await this.node.append("observation.created", {
      observationId: `obs-${ulid(Date.now()).slice(-10).toLowerCase()}`,
      kind: m.evidenceHashes.length ? "photo" : "note",
      humanStatement: m.text.trim().slice(0, 280),
      privacyClass: m.privacyClass,
      ...(m.location ? { location: m.location } : {}),
      evidenceHashes: m.evidenceHashes,
      fromMessageId: m.messageId,
      reportedBy: m.authorDeviceId,
    });
    this.log("info", `Message from ${m.authorDeviceId} filed as a report`);
  }

  /** "What did I miss": on-device first. Shown only, never journaled. */
  async makeCatchUp(): Promise<void> {
    if (this.snap.catchUpStatus.kind === "working") return;
    this.set({ catchUpStatus: { kind: "working" } });
    const since =
      this.snap.chatReadAt || new Date(Date.now() - 60 * 60_000).toISOString();
    try {
      const held = heldFromCloud(await this.store.allEvents());
      const input = catchUpInput(
        [...this.snap.view.messages.values()].map((m) =>
          held.eventIds.has(m.eventId) ? { ...m, privacyClass: "person_related" } : m,
        ),
        [...this.snap.view.broadcasts.values()],
        {
          since,
          stationId: this.snap.deviceId,
          now: new Date(),
        },
      );
      const r = await catchUp(input, {
        policy: this.snap.policy,
        uplink: this.snap.uplink,
        modelState: this.snap.modelState,
      });
      this.set({ catchUp: r, catchUpStatus: { kind: "idle" } });
      this.log(
        "ai",
        `Chat catch-up over ${r.items.length} items: ${r.route} in ${r.latencyMs} ms`,
      );
      this.markChatRead();
    } catch (err) {
      this.set({
        catchUpStatus: { kind: "error", message: (err as Error).message },
      });
    }
  }

  /** Prepare a report entered at this station; nothing is sealed until saveDraft. */
  async draftReport(file: File, humanStatement: string): Promise<ReportDraft> {
    const { bytes, mime } = await downscale(file);
    const jitter = () => (Math.random() - 0.5) * 0.01;
    const location = {
      latE7: Math.round((INCIDENT_CENTRE.lat + jitter()) * 1e7),
      lonE7: Math.round((INCIDENT_CENTRE.lon + jitter()) * 1e7),
      accuracyM: 25,
      simulated: true,
    };
    const note = humanStatement.trim().slice(0, 280);
    return {
      bytes,
      mime,
      location,
      note,
      nearby: nearbyReports(
        [...this.snap.view.observations.values()],
        location,
        new Date(),
      ),
    };
  }

  /** The on-device pre-send check: personal details, photo usability, repeats of nearby reports. */
  async checkDraft(
    draft: ReportDraft,
  ): Promise<PreSendResult & { latencyMs: number }> {
    const r = await preSendCheck(
      {
        note: draft.note,
        image: draft.bytes,
        mime: draft.mime,
        nearby: draft.nearby,
      },
      { modelState: this.snap.modelState },
    );
    const found = [
      r.personal && `personal details (${r.personal.kinds.join(", ")})`,
      r.photoProblem !== "none" &&
        `photo: ${r.photoProblem.replace(/_/g, " ")}`,
      r.sameAs && `same as a report ${r.sameAs.metres} m away`,
    ].filter(Boolean);
    this.log(
      "ai",
      `Pre-send check (${r.checkedBy === "model" ? `ON_DEVICE in ${r.latencyMs} ms` : "rules only, no on-device model"}): ${found.length ? found.join("; ") : "nothing found"}`,
    );
    return r;
  }

  /** Seal a checked draft. `withPhoto: false` files the note alone, sparing the mesh a repeat photo. */
  async saveDraft(
    draft: ReportDraft,
    opts: { note: string; withPhoto: boolean; personRelated?: boolean },
  ): Promise<void> {
    const meta: BlobMeta | null = opts.withPhoto
      ? await this.node.addBlob(draft.mime, draft.bytes)
      : null;
    await this.node.append("observation.created", {
      observationId: `obs-${ulid(Date.now()).slice(-10).toLowerCase()}`,
      kind: meta ? "photo" : "note",
      humanStatement: opts.note.trim().slice(0, 280),
      privacyClass: opts.personRelated ? "person_related" : "general",
      location: draft.location,
      evidenceHashes: meta ? [meta.hash] : [],
    });
    this.log(
      "info",
      `${meta ? "Photo report" : "Note (photo left out)"}${opts.personRelated ? " (about a person · stays off the cloud)" : ""} added at the staging post`,
    );
  }

  async confirm(
    obs: ObservationView,
    disposition: "accepted" | "edited",
    confirmed: {
      category: string;
      tags: string[];
      accessState: string;
      summary: string;
    },
  ) {
    await this.node.append("observation.confirmed", {
      observationId: obs.observationId,
      disposition,
      confirmed,
    });
  }

  async secondOpinion(obs: ObservationView): Promise<void> {
    await this.runAi(obs, "second_opinion", true);
  }

  async retag(obs: ObservationView): Promise<void> {
    await this.runAi(obs, "capture_tags", true);
  }

  // ---- leads and tasks ----------------------------------------------------------

  /** Stored as typed (trimming per keystroke would eat spaces); trimmed where it is used. */
  setCommanderName(name: string): void {
    const clean = name.slice(0, 60);
    try {
      localStorage.setItem("beacongrid.commander", clean);
    } catch {
      /* ignore */
    }
    this.set({ commanderName: clean });
    // Other devices see this station by the commander's name too, a moment after typing stops.
    if (this.nameTimer) clearTimeout(this.nameTimer);
    this.nameTimer = setTimeout(() => void this.publishName(), 2000);
  }

  private nameTimer: ReturnType<typeof setTimeout> | undefined;

  /** device.named for this station, only when the name differs from what the journal says. */
  private async publishName(): Promise<void> {
    const name = cleanDeviceName(this.snap.commanderName);
    if (
      !this.node ||
      name === (this.snap.view.deviceNames.get(this.snap.deviceId)?.name ?? "")
    )
      return;
    await this.node.append("device.named", { name });
  }

  /** Cloud correlation across every general report. Proposals only: a person decides. */
  async findLeads(): Promise<void> {
    if (this.snap.correlating) return;
    this.set({ correlating: true });
    try {
      const view = this.snap.view;
      const held = heldFromCloud(await this.store.allEvents());
      const r = await correlate(
        observationsForAi(view, held),
        INCIDENT_CENTRE,
        {
          policy: this.snap.policy,
          uplink: this.snap.uplink,
        },
      );
      for (const l of r.leads) {
        await this.node.append("lead.proposed", {
          leadId: `lead-${ulid(Date.now()).slice(-10).toLowerCase()}`,
          ...l,
          route: "IN_CLOUD",
          model: r.model,
          promptVersion: r.promptVersion,
          latencyMs: r.latencyMs,
        });
      }
      this.log(
        "ai",
        `Correlation: ${r.leads.length} lead${r.leads.length === 1 ? "" : "s"} proposed (IN_CLOUD, ${r.latencyMs} ms)` +
          (r.dropped ? `; ${r.dropped} dropped for bad citations` : ""),
      );
    } catch (err) {
      this.log("warn", `Correlation not run: ${(err as Error).message}`);
    } finally {
      this.set({ correlating: false });
    }
  }

  /** Offline briefing of this station's journal: on-device when possible. Not journaled. */
  /** With `since` (ISO time): a shift handover covering only what changed since then. */
  async makeBriefing(since?: string): Promise<void> {
    if (this.snap.briefingStatus.kind === "working") return;
    this.set({ briefingStatus: { kind: "working" } });
    try {
      const view = this.snap.view;
      const held = heldFromCloud(await this.store.allEvents());
      const r = await brief(
        observationsForAi(view, held),
        INCIDENT_CENTRE,
        {
          policy: this.snap.policy,
          uplink: this.snap.uplink,
          modelState: this.snap.modelState,
        },
        since,
        teamRows(this.snap.view, {
          peers: this.snap.peers,
          heard: this.snap.heard,
          now: new Date(),
          overdueMin: this.snap.overdueMin,
          stationId: this.snap.deviceId,
        })
          .filter((r) => r.state === "overdue")
          .map((r) => ({ minutesSilent: r.silentMin })),
        [...view.sos.values()]
          .filter((x) => !x.resolved)
          .map((x) => ({
            minutesAgo: Math.max(
              0,
              Math.round((Date.now() - Date.parse(x.at)) / 60_000),
            ),
            reasons: x.reasons,
          })),
        [...view.tasks.values()]
          .filter((t) =>
            t.outcome &&
            !held.eventIds.has(t.eventId) &&
            !held.eventIds.has(t.outcome.eventId) &&
            Date.now() - Date.parse(t.outcome.at) < 3 * 3600_000,
          )
          .sort((a, b) => (a.outcome!.at < b.outcome!.at ? 1 : -1))
          .map((t) => ({
            task: `${t.kind.replace(/_/g, " ")}: ${t.description.slice(0, 80)}`,
            outcome: t.outcome!.outcome.replace(/_/g, " "),
            note: t.outcome!.note.slice(0, 140),
            minutesAgo: Math.max(
              0,
              Math.round((Date.now() - Date.parse(t.outcome!.at)) / 60_000),
            ),
            reportId: t.outcome!.reportObservationId,
          })),
      );
      this.set({ briefing: r, briefingStatus: { kind: "idle" } });
      this.log(
        "ai",
        `Briefing from ${r.reportCount} reports: ${r.route} in ${r.latencyMs} ms`,
      );
    } catch (err) {
      this.set({
        briefingStatus: { kind: "error", message: (err as Error).message },
      });
      this.log("warn", `Briefing not made: ${(err as Error).message}`);
    }
  }

  async disposeLead(
    leadId: string,
    disposition: "accepted" | "dismissed",
  ): Promise<void> {
    const by = this.snap.commanderName.trim();
    if (!by) throw new Error("Enter the commander name first");
    await this.node.append("lead.disposition", { leadId, disposition, by });
  }

  /** A person approves a task; only then does it exist. AI never dispatches. */
  async approveTask(t: {
    description: string;
    leadId: string | null;
    observationIds: string[];
    assigneeDeviceId: string | null;
    kind?: TaskKind;
  }) {
    const approvedBy = this.snap.commanderName.trim();
    if (!approvedBy) throw new Error("Enter the commander name first");
    await this.node.append("task.created", {
      taskId: `task-${ulid(Date.now()).slice(-10).toLowerCase()}`,
      description: t.description.trim().slice(0, 200),
      ...(t.leadId ? { leadId: t.leadId } : {}),
      observationIds: t.observationIds,
      ...(t.assigneeDeviceId ? { assigneeDeviceId: t.assigneeDeviceId } : {}),
      kind: t.kind ?? "check",
      approvedBy,
    });
    this.log(
      "info",
      `Task approved by ${approvedBy}${t.assigneeDeviceId ? ` for ${t.assigneeDeviceId}` : ""}`,
    );
  }

  // ---- comments, place notes, report-backs --------------------------------------

  /** A comment on a report, task, place, lead or SOS. Travels the mesh like everything else. */
  async addComment(c: {
    targetType: CommentTargetType;
    targetId: string;
    text: string;
    file: File | null;
    personRelated: boolean;
  }): Promise<void> {
    let meta: BlobMeta | null = null;
    if (c.file) {
      const img = await downscale(c.file);
      meta = await this.node.addBlob(img.mime, img.bytes);
    }
    // Comments on a person-related report stay off the cloud even if the box was left unchecked.
    const onPersonReport =
      c.targetType === "observation" &&
      this.snap.view.observations.get(c.targetId)?.privacyClass ===
        "person_related";
    await this.node.append("comment.added", {
      commentId: `cm-${ulid(Date.now()).slice(-10).toLowerCase()}`,
      target: { type: c.targetType, id: c.targetId },
      text: c.text.trim().slice(0, 500),
      authorLabel: this.snap.commanderName.trim().slice(0, 40),
      privacyClass:
        c.personRelated || onPersonReport ? "person_related" : "general",
      evidenceHashes: meta ? [meta.hash] : [],
    });
  }

  /** Pin a note to a place on the map. */
  async pinPlace(p: {
    kind: PlaceKind;
    priority: PlacePriority;
    title: string;
    text: string;
    lon: number;
    lat: number;
    personRelated?: boolean;
  }): Promise<void> {
    await this.node.append("place.pinned", {
      placeId: `pl-${ulid(Date.now()).slice(-10).toLowerCase()}`,
      kind: p.kind,
      priority: p.priority,
      title: p.title.trim().slice(0, 80),
      text: p.text.trim().slice(0, 280),
      privacyClass: p.personRelated ? "person_related" : "general",
      location: {
        latE7: Math.round(p.lat * 1e7),
        lonE7: Math.round(p.lon * 1e7),
        accuracyM: 10,
        simulated: true,
      },
      by: this.snap.commanderName.trim().slice(0, 60),
    });
  }

  /** No longer valid: a named person takes the note down for everyone (it stays in the journal). */
  async retirePlace(placeId: string, note = ""): Promise<void> {
    const by = this.snap.commanderName.trim();
    if (!by) throw new Error("Enter the commander name first");
    await this.node.append("place.retired", {
      placeId,
      by,
      note: note.slice(0, 140),
    });
  }

  /**
   * Apply a report-back to the report it follows up: the original takes the follow-up's
   * category and access state (from its confirmation, else its AI tags), confirmed by this
   * station as an edit. A person presses the button; nothing changes on its own.
   */
  async applyFollowUp(originalId: string, followUpId: string): Promise<void> {
    const orig = this.snap.view.observations.get(originalId);
    const f = this.snap.view.observations.get(followUpId);
    const src =
      f?.confirmed ??
      f?.suggestions.find((s) => s.purpose === "capture_tags")?.output;
    if (!orig || !f || !src) throw new Error("the follow-up has no tags yet");
    await this.node.append("observation.confirmed", {
      observationId: originalId,
      sourceObservationId: followUpId,
      disposition: "edited",
      confirmed: {
        category: src.category,
        tags: src.tags,
        accessState: src.accessState,
        summary:
          `Updated by report-back ${followUpId}: ${f.humanStatement}`.slice(
            0,
            120,
          ),
      },
    });
    this.log(
      "info",
      `Report ${originalId} updated from report-back ${followUpId}`,
    );
  }

  async summarizeThread(
    subject: string,
    comments: CommentView[],
  ): Promise<CatchUpResult> {
    const held = heldFromCloud(await this.store.allEvents());
    const safeComments = comments.filter((c) => !held.eventIds.has(c.eventId));
    return summarizeThread(subject, threadInput(safeComments, new Date()), {
      policy: this.snap.policy,
      uplink: this.snap.uplink,
      modelState: this.snap.modelState,
    });
  }

  // ---- inference follows the mesh ----------------------------------------------

  /**
   * Several stations may be able to tag the same photo. The best-placed one goes first: a
   * device with an on-device image model, then any commander station (cloud), lowest id
   * breaking ties. Others wait their turn and usually find the suggestion already there.
   */
  private taggingRank(): number {
    const score = (caps: string, role: string) =>
      caps === "image+text" ? 2 : role === "commander" ? 1 : 0;
    const mine = score(this.capsFor(this.snap.modelState), "commander");
    return this.snap.peers.filter((p) => {
      if (!p.compatible) return false;
      const theirs = score(p.caps, p.role);
      return (
        theirs > mine || (theirs === mine && p.deviceId < this.snap.deviceId)
      );
    }).length;
  }

  private scheduleTagging(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(
      () => void this.tagUntagged(),
      PEER_GRACE_MS + this.taggingRank() * PEER_TURN_MS,
    );
  }

  private async tagUntagged(): Promise<void> {
    for (const obs of this.snap.view.observations.values()) {
      // Photos, and typed notes from devices that could not structure them.
      if (obs.confirmed || (obs.kind === "note" && !obs.humanStatement.trim()))
        continue;
      if (obs.suggestions.some((s) => s.purpose === "capture_tags")) continue;
      // A failed request is retried by a person (Retry), not in a loop.
      if (this.snap.aiStatus.get(obs.observationId)?.kind === "error") continue;
      await this.runAi(obs, "capture_tags", false);
    }
  }

  private async runAi(
    obs: ObservationView,
    purpose: Purpose,
    manual: boolean,
  ): Promise<void> {
    const key = `${obs.observationId}:${purpose}`;
    if (this.inFlight.has(key)) return;
    this.inFlight.add(key);
    try {
      const hash = obs.evidenceHashes[0];
      const blob = hash ? await this.store.getBlob(hash) : undefined;
      if (hash && !blob) {
        this.setAi(obs.observationId, {
          kind: "waiting",
          reason: "record arrived; photo still crossing the mesh",
        });
        return;
      }
      const events = await this.store.allEvents();
      const held = heldFromCloud(events);
      const suggestions = (journal: EventEnvelope[]) =>
        projectIncident(journal).observations.get(obs.observationId)?.suggestions
          .filter((s) => s.purpose === purpose) ?? [];
      const existing = new Set(suggestions(events).map((s) => s.eventId));
      if (!manual && existing.size) return;
      this.setAi(obs.observationId, { kind: "working", purpose });
      const r = await tagPhoto(
        {
          image: blob?.data,
          mime: blob?.meta.mime,
          humanStatement: obs.humanStatement,
          privacyClass:
            held.eventIds.has(obs.createdEventId) ||
            (hash && held.blobHashes.has(hash))
              ? "person_related"
              : obs.privacyClass,
          purpose,
        },
        {
          policy: this.snap.policy,
          uplink: this.snap.uplink,
          modelState: this.snap.modelState,
        },
      );
      // A peer may have tagged while we waited; do not double-author the same purpose.
      const latest = suggestions(await this.store.allEvents());
      if (latest.some((s) => !existing.has(s.eventId))) {
        this.setAi(obs.observationId, null);
        this.log(
          "ai",
          `Skipped ${purpose} for ${obs.observationId}: a peer already suggested`,
        );
        return;
      }
      await this.node.append("ai.suggestion", {
        observationId: obs.observationId,
        purpose,
        route: r.route,
        model: r.model,
        promptVersion: r.promptVersion,
        latencyMs: r.latencyMs,
        inferredForDeviceId: obs.authorDeviceId,
        output: r.output,
        ...(r.repairs.length ? { repairs: r.repairs } : {}),
      });
      this.setAi(obs.observationId, null);
      const where =
        obs.authorDeviceId === this.snap.deviceId
          ? "own report"
          : `${blob ? "photo" : "note"} from ${obs.authorDeviceId}`;
      this.log(
        "ai",
        `${purpose === "second_opinion" ? "Second opinion" : "Tagged"} ${where}: ${r.route} in ${r.latencyMs} ms`,
      );
    } catch (err) {
      if (err instanceof NoRouteError) {
        this.setAi(obs.observationId, { kind: "waiting", reason: err.message });
        if (manual)
          this.log("warn", `No route for ${obs.observationId}: ${err.message}`);
      } else {
        this.setAi(obs.observationId, {
          kind: "error",
          message: String((err as Error)?.message ?? err),
        });
        this.log(
          "warn",
          `AI request failed for ${obs.observationId}: ${String((err as Error)?.message ?? err)}`,
        );
      }
    } finally {
      this.inFlight.delete(key);
    }
  }

  private setAi(observationId: string, status: AiStatus | null): void {
    const aiStatus = new Map(this.snap.aiStatus);
    if (status) aiStatus.set(observationId, status);
    else aiStatus.delete(observationId);
    this.set({ aiStatus });
  }
}

function observationsForAi(
  view: IncidentView,
  held: ReturnType<typeof heldFromCloud>,
): ObservationView[] {
  return [...view.observations.values()].map((obs) => ({
    ...obs,
    privacyClass: held.eventIds.has(obs.createdEventId)
      ? "person_related"
      : obs.privacyClass,
    confirmed: obs.confirmed && !held.eventIds.has(obs.confirmed.eventId)
      ? obs.confirmed
      : null,
    suggestions: obs.suggestions.filter((s) => !held.eventIds.has(s.eventId)),
  }));
}

function loadCommanderName(): string {
  try {
    return localStorage.getItem("beacongrid.commander") ?? "";
  } catch {
    return "";
  }
}

/** Field photos are downscaled before they enter the journal: smaller mesh frames, same evidence. */
async function downscale(
  file: File,
  maxSide = 1280,
): Promise<{ bytes: Uint8Array; mime: string }> {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
    const canvas = new OffscreenCanvas(
      Math.round(bmp.width * scale),
      Math.round(bmp.height * scale),
    );
    canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const out = await canvas.convertToBlob({
      type: "image/jpeg",
      quality: 0.85,
    });
    return {
      bytes: new Uint8Array(await out.arrayBuffer()),
      mime: "image/jpeg",
    };
  } catch {
    return {
      bytes: new Uint8Array(await file.arrayBuffer()),
      mime: file.type || "image/jpeg",
    };
  }
}
