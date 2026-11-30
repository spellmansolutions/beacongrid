import type { AiObservationOutput, EventEnvelope, InferenceRoute } from './types.ts';

/**
 * Deterministic read model built from the journal. Every client computes the same view from
 * the same set of events, regardless of the order they arrived in.
 */

export interface SuggestionView {
  eventId: string;
  output: AiObservationOutput;
  route: InferenceRoute;
  model: string;
  promptVersion: string;
  purpose: 'capture_tags' | 'second_opinion';
  /** The device that ran the model. Differs from the author when inference followed the mesh. */
  inferredByDeviceId: string;
  at: string;
}

export interface ConfirmedView {
  eventId: string;
  category: string;
  tags: string[];
  accessState: string;
  summary: string;
  disposition: 'accepted' | 'edited' | 'manual';
  byDeviceId: string;
  at: string;
}

export type DeliveryState = 'LOCAL_ONLY' | 'PEER_RECEIVED' | 'CLOUD_ACCEPTED';

export interface ObservationView {
  observationId: string;
  createdEventId: string;
  authorDeviceId: string;
  occurredAt: string;
  recordedAt: string;
  kind: 'photo' | 'note';
  humanStatement: string;
  location: { latE7: number; lonE7: number; accuracyM: number; simulated: boolean } | null;
  privacyClass: 'general' | 'person_related';
  evidenceHashes: string[];
  suggestions: SuggestionView[];
  confirmed: ConfirmedView | null;
  /** True when a cloud second opinion differs from the on-device answer. Needs a human look. */
  aiDisagreement: boolean;
  cloudAccepted: boolean;
  /** Set on a report filed as a task's report-back: the report it follows up, and the task. */
  followsUp: string | null;
  taskId: string | null;
  /** Report-backs that follow this report up, oldest first. */
  followUpIds: string[];
}

export interface LeadView {
  leadId: string;
  eventId: string;
  summary: string;
  supportingObservationIds: string[];
  contradictingObservationIds: string[];
  unknowns: string[];
  suggestedTask: string;
  route: InferenceRoute;
  model: string;
  proposedAt: string;
  disposition: 'pending' | 'accepted' | 'dismissed';
  dispositionBy: string | null;
}

export const TASK_KINDS = ['check', 'clear_route', 'deliver', 'cordon', 'search', 'escort', 'other'] as const;
export type TaskKind = (typeof TASK_KINDS)[number];
/** What a responder found when they did the task. */
export const TASK_OUTCOMES = ['confirmed', 'cleared', 'worse', 'not_found', 'unreachable', 'done'] as const;
export type TaskOutcome = (typeof TASK_OUTCOMES)[number];

export interface TaskView {
  taskId: string;
  eventId: string;
  description: string;
  leadId: string | null;
  observationIds: string[];
  assigneeDeviceId: string | null;
  approvedBy: string;
  status: 'open' | 'acknowledged' | 'in_progress' | 'done' | 'unable';
  createdAt: string;
  kind: TaskKind;
  /** The report-back, when the task is done or could not be done. */
  outcome: { eventId: string; outcome: TaskOutcome; note: string; reportObservationId: string | null; byDeviceId: string; at: string } | null;
}

export type CommentTargetType = 'observation' | 'task' | 'place' | 'sos' | 'lead';

export interface CommentView {
  commentId: string;
  eventId: string;
  targetType: CommentTargetType;
  targetId: string;
  authorDeviceId: string;
  authorLabel: string;
  text: string;
  evidenceHashes: string[];
  privacyClass: 'general' | 'person_related';
  at: string;
}

export const PLACE_KINDS = ['hazard', 'closed', 'resource', 'meeting_point', 'landing_zone', 'info'] as const;
export type PlaceKind = (typeof PLACE_KINDS)[number];
export const PLACE_PRIORITIES = ['urgent', 'high', 'normal'] as const;
export type PlacePriority = (typeof PLACE_PRIORITIES)[number];

/** A note pinned to a place by anyone: a hazard, a closed area, a water point, a meeting point. */
export interface PlaceView {
  placeId: string;
  eventId: string;
  authorDeviceId: string;
  kind: PlaceKind;
  priority: PlacePriority;
  title: string;
  text: string;
  location: Location;
  at: string;
  privacyClass: 'general' | 'person_related';
  retired: { by: string; deviceId: string; at: string; note: string } | null;
}

/** A chat message. `to` null = everyone on the incident. Every device relays and can read it: addressed, not private. */
export interface MessageView {
  messageId: string;
  eventId: string;
  authorDeviceId: string;
  /** Optional sender name ("Sam, team B"). */
  authorLabel: string;
  to: string | null;
  text: string;
  evidenceHashes: string[];
  replyTo: string | null;
  privacyClass: 'general' | 'person_related';
  location: { latE7: number; lonE7: number; accuracyM: number; simulated: boolean } | null;
  at: string;
}

/** A commander's broadcast to every device. Relayed like any event; shown until it expires. */
export interface BroadcastView {
  broadcastId: string;
  eventId: string;
  authorDeviceId: string;
  issuedBy: string;
  text: string;
  priority: 'info' | 'urgent';
  expiresAt: string;
  at: string;
}

export interface IncidentView {
  observations: Map<string, ObservationView>;
  leads: Map<string, LeadView>;
  tasks: Map<string, TaskView>;
  messages: Map<string, MessageView>;
  broadcasts: Map<string, BroadcastView>;
  /** Every device heard from (seed authors excluded): last event, last known position. */
  team: Map<string, TeamMemberView>;
  rollCalls: Map<string, RollCallView>;
  /** Calls for help, active and resolved. */
  sos: Map<string, SosView>;
  /** Comment threads, keyed "<targetType>:<targetId>", oldest first. */
  comments: Map<string, CommentView[]>;
  places: Map<string, PlaceView>;
  /** Human-readable names devices gave themselves (device.named); the latest wins. */
  deviceNames: Map<string, { name: string; at: string }>;
  cloudAcceptedEventIds: Set<string>;
}

export interface TeamMemberView {
  deviceId: string;
  /** Latest recordedAt of anything this device authored (its own clock). */
  lastEventAt: string;
  /** Latest location it reported, from a check-in, report or message. */
  position: { location: { latE7: number; lonE7: number; accuracyM: number; simulated: boolean }; at: string; source: 'checkin' | 'report' | 'message' } | null;
  battery: number | null;
  /** False once its latest check-in came without a location (sharing switched off). */
  sharing: boolean;
}

type Location = { latE7: number; lonE7: number; accuracyM: number; simulated: boolean };

export const SOS_REASONS = ['injured', 'trapped', 'lost', 'medical', 'danger'] as const;
export type SosReason = (typeof SOS_REASONS)[number];

export interface SosView {
  sosId: string;
  eventId: string;
  deviceId: string;
  at: string;
  location: Location | null;
  battery: number | null;
  reasons: SosReason[];
  note: string;
  acks: { by: string; deviceId: string; at: string }[];
  /** Set when the caller says they are OK, or a named person says help reached them. */
  resolved: { by: string; deviceId: string; at: string; note: string } | null;
}

export interface RollCallView {
  rollCallId: string;
  eventId: string;
  issuedBy: string;
  at: string;
  /** deviceId → when it answered (its clock). */
  answers: Map<string, string>;
}


function locationOf(v: unknown): Location | null {
  const loc = v as Record<string, unknown> | undefined;
  return loc && typeof loc.latE7 === 'number' && typeof loc.lonE7 === 'number'
    ? { latE7: loc.latE7, lonE7: loc.lonE7, accuracyM: typeof loc.accuracyM === 'number' ? loc.accuracyM : 0, simulated: loc.simulated === true }
    : null;
}

/** A device's display name with its id, or the id alone: "Sam · team B (android-38c6)". */
export function deviceLabel(view: Pick<IncidentView, 'deviceNames'>, deviceId: string): string {
  const n = view.deviceNames.get(deviceId)?.name;
  return n ? `${n} (${deviceId})` : deviceId;
}

/** Names are short, single-line and trimmed; anything else is ignored. */
export function cleanDeviceName(v: unknown): string {
  return typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) : '';
}

function byTimeThenId(a: EventEnvelope, b: EventEnvelope): number {
  return a.occurredAt < b.occurredAt ? -1 : a.occurredAt > b.occurredAt ? 1 : a.eventId < b.eventId ? -1 : 1;
}

function str(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}
function strArr(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

function sameAnswer(a: AiObservationOutput, b: AiObservationOutput): boolean {
  const tags = (x: AiObservationOutput) => [...x.tags].sort().join(',');
  return a.category === b.category && a.accessState === b.accessState && tags(a) === tags(b);
}

export function projectIncident(events: EventEnvelope[]): IncidentView {
  const view: IncidentView = {
    observations: new Map(),
    leads: new Map(),
    tasks: new Map(),
    messages: new Map(),
    broadcasts: new Map(),
    deviceNames: new Map(),
    team: new Map(),
    rollCalls: new Map(),
    sos: new Map(),
    comments: new Map(),
    places: new Map(),
    cloudAcceptedEventIds: new Set(),
  };
  const sorted = [...events].sort(byTimeThenId);

  // Pass 1: things that others refer to.
  for (const e of sorted) {
    const p = e.payload;
    if (e.eventType === 'observation.created') {
      const id = str(p.observationId);
      if (!id || view.observations.has(id)) continue;
      const followsUp = str(p.followsUp);
      view.observations.set(id, {
        observationId: id,
        createdEventId: e.eventId,
        authorDeviceId: e.authorDeviceId,
        occurredAt: e.occurredAt,
        recordedAt: e.recordedAt,
        kind: p.kind === 'photo' ? 'photo' : 'note',
        humanStatement: str(p.humanStatement),
        location: locationOf(p.location),
        privacyClass: p.privacyClass === 'person_related' ? 'person_related' : 'general',
        evidenceHashes: strArr(p.evidenceHashes),
        suggestions: [],
        confirmed: null,
        aiDisagreement: false,
        cloudAccepted: false,
        // A report cannot follow itself up.
        followsUp: followsUp && followsUp !== id ? followsUp : null,
        taskId: str(p.taskId) || null,
        followUpIds: [],
      });
    } else if (e.eventType === 'lead.proposed') {
      const id = str(p.leadId);
      if (!id || view.leads.has(id)) continue;
      view.leads.set(id, {
        leadId: id,
        eventId: e.eventId,
        summary: str(p.summary),
        supportingObservationIds: strArr(p.supportingObservationIds),
        contradictingObservationIds: strArr(p.contradictingObservationIds),
        unknowns: strArr(p.unknowns),
        suggestedTask: str(p.suggestedTask),
        route: p.route === 'ON_DEVICE' ? 'ON_DEVICE' : 'IN_CLOUD',
        model: str(p.model),
        proposedAt: e.occurredAt,
        disposition: 'pending',
        dispositionBy: null,
      });
    } else if (e.eventType === 'task.created') {
      const id = str(p.taskId);
      // A task without a named approver is ignored: AI can never dispatch.
      if (!id || view.tasks.has(id) || !str(p.approvedBy)) continue;
      view.tasks.set(id, {
        taskId: id,
        eventId: e.eventId,
        description: str(p.description),
        leadId: str(p.leadId) || null,
        observationIds: strArr(p.observationIds),
        assigneeDeviceId: str(p.assigneeDeviceId) || null,
        approvedBy: str(p.approvedBy),
        status: 'open',
        createdAt: e.occurredAt,
        kind: (TASK_KINDS as readonly string[]).includes(str(p.kind)) ? (p.kind as TaskKind) : 'check',
        outcome: null,
      });
    } else if (e.eventType === 'sync.cloud_accepted') {
      for (const id of strArr(p.eventIds)) view.cloudAcceptedEventIds.add(id);
    } else if (e.eventType === 'message.posted') {
      const id = str(p.messageId);
      const text = str(p.text).slice(0, 500);
      if (!id || view.messages.has(id) || (!text && !strArr(p.evidenceHashes).length)) continue;
      const loc = p.location as Record<string, unknown> | undefined;
      view.messages.set(id, {
        messageId: id,
        eventId: e.eventId,
        authorDeviceId: e.authorDeviceId,
        authorLabel: str(p.authorLabel).slice(0, 40),
        to: str(p.to) && p.to !== 'all' ? str(p.to) : null,
        text,
        evidenceHashes: strArr(p.evidenceHashes).slice(0, 1),
        replyTo: str(p.replyTo) || null,
        privacyClass: p.privacyClass === 'person_related' ? 'person_related' : 'general',
        location:
          loc && typeof loc.latE7 === 'number' && typeof loc.lonE7 === 'number'
            ? { latE7: loc.latE7, lonE7: loc.lonE7, accuracyM: typeof loc.accuracyM === 'number' ? loc.accuracyM : 0, simulated: loc.simulated === true }
            : null,
        at: e.occurredAt,
      });
    } else if (e.eventType === 'device.named') {
      // A device names only itself: the name is keyed by the event's author. Sorted by time, so
      // the latest name wins; an empty name clears it.
      const name = cleanDeviceName(p.name);
      if (name) view.deviceNames.set(e.authorDeviceId, { name, at: e.occurredAt });
      else view.deviceNames.delete(e.authorDeviceId);
    } else if (e.eventType === 'broadcast.issued') {
      const id = str(p.broadcastId);
      const text = str(p.text).slice(0, 280);
      // Like a task, a broadcast without a named person behind it is ignored.
      if (!id || !text || !str(p.issuedBy) || view.broadcasts.has(id)) continue;
      view.broadcasts.set(id, {
        broadcastId: id,
        eventId: e.eventId,
        authorDeviceId: e.authorDeviceId,
        issuedBy: str(p.issuedBy).slice(0, 60),
        text,
        priority: p.priority === 'urgent' ? 'urgent' : 'info',
        expiresAt: str(p.expiresAt) || new Date(Date.parse(e.occurredAt) + 2 * 3600_000).toISOString(),
        at: e.occurredAt,
      });
    }
  }

  // Pass 2: things that modify them, in time order.
  for (const e of sorted) {
    const p = e.payload;
    if (e.eventType === 'ai.suggestion') {
      const obs = view.observations.get(str(p.observationId));
      const output = p.output as AiObservationOutput | undefined;
      if (!obs || !output || !Array.isArray(output.tags)) continue;
      obs.suggestions.push({
        eventId: e.eventId,
        output,
        route: p.route === 'IN_CLOUD' ? 'IN_CLOUD' : 'ON_DEVICE',
        model: str(p.model),
        promptVersion: str(p.promptVersion),
        purpose: p.purpose === 'second_opinion' ? 'second_opinion' : 'capture_tags',
        inferredByDeviceId: e.authorDeviceId,
        at: e.occurredAt,
      });
    } else if (e.eventType === 'observation.confirmed') {
      const obs = view.observations.get(str(p.observationId));
      const c = p.confirmed as Record<string, unknown> | undefined;
      if (!obs || !c) continue;
      obs.confirmed = {
        eventId: e.eventId,
        category: str(c.category, 'unknown'),
        tags: strArr(c.tags),
        accessState: str(c.accessState, 'unknown'),
        summary: str(c.summary),
        disposition: p.disposition === 'accepted' || p.disposition === 'edited' ? p.disposition : 'manual',
        byDeviceId: e.authorDeviceId,
        at: e.occurredAt,
      };
    } else if (e.eventType === 'lead.disposition') {
      const lead = view.leads.get(str(p.leadId));
      if (!lead) continue;
      if (p.disposition === 'accepted' || p.disposition === 'dismissed') {
        lead.disposition = p.disposition;
        lead.dispositionBy = str(p.by) || e.authorDeviceId;
      }
    } else if (e.eventType === 'task.status') {
      const task = view.tasks.get(str(p.taskId));
      const s = p.status;
      if (task && (s === 'acknowledged' || s === 'in_progress' || s === 'done' || s === 'unable')) {
        task.status = s;
        if ((s === 'done' || s === 'unable') && (TASK_OUTCOMES as readonly string[]).includes(str(p.outcome))) {
          task.outcome = {
            eventId: e.eventId,
            outcome: p.outcome as TaskOutcome,
            note: str(p.note).slice(0, 280),
            reportObservationId: str(p.reportObservationId) || null,
            byDeviceId: e.authorDeviceId,
            at: e.occurredAt,
          };
        } else if (s !== 'done' && s !== 'unable') {
          // Reopening clears a prior report-back; outcome only applies while done/unable.
          task.outcome = null;
        }
      }
    }
  }

  // Team accountability: who has been heard from, and where they last said they were. Roll calls
  // first, so an answer whose author's clock runs behind still counts.
  for (const e of sorted) {
    const p = e.payload;
    if (e.eventType === 'rollcall.requested' && str(p.rollCallId) && str(p.issuedBy) && !view.rollCalls.has(str(p.rollCallId))) {
      view.rollCalls.set(str(p.rollCallId), { rollCallId: str(p.rollCallId), eventId: e.eventId, issuedBy: str(p.issuedBy).slice(0, 60), at: e.occurredAt, answers: new Map() });
    }
  }
  // Comments, place pins and retirements (a retirement needs a named person, or the pin's author).
  const seenComments = new Set<string>();
  for (const e of sorted) {
    const p = e.payload;
    if (e.eventType === 'comment.added') {
      const id = str(p.commentId);
      const t = p.target as Record<string, unknown> | undefined;
      const targetType = str(t?.type) as CommentTargetType;
      const targetId = str(t?.id);
      const text = str(p.text).slice(0, 500);
      if (!id || seenComments.has(id) || !['observation', 'task', 'place', 'sos', 'lead'].includes(targetType) || !targetId) continue;
      if (!text && !strArr(p.evidenceHashes).length) continue;
      seenComments.add(id);
      const key = `${targetType}:${targetId}`;
      const list = view.comments.get(key) ?? [];
      list.push({
        commentId: id,
        eventId: e.eventId,
        targetType,
        targetId,
        authorDeviceId: e.authorDeviceId,
        authorLabel: str(p.authorLabel).slice(0, 40),
        text,
        evidenceHashes: strArr(p.evidenceHashes).slice(0, 1),
        privacyClass: p.privacyClass === 'person_related' ? 'person_related' : 'general',
        at: e.occurredAt,
      });
      view.comments.set(key, list);
    } else if (e.eventType === 'place.pinned') {
      const id = str(p.placeId);
      const loc = locationOf(p.location);
      const title = str(p.title).slice(0, 80);
      if (!id || view.places.has(id) || !loc || !title) continue;
      view.places.set(id, {
        placeId: id,
        eventId: e.eventId,
        authorDeviceId: e.authorDeviceId,
        kind: (PLACE_KINDS as readonly string[]).includes(str(p.kind)) ? (p.kind as PlaceKind) : 'info',
        priority: (PLACE_PRIORITIES as readonly string[]).includes(str(p.priority)) ? (p.priority as PlacePriority) : 'normal',
        title,
        text: str(p.text).slice(0, 280),
        location: loc,
        at: e.occurredAt,
        privacyClass: p.privacyClass === 'person_related' ? 'person_related' : 'general',
        retired: null,
      });
    }
  }
  for (const e of sorted) {
    if (e.eventType !== 'place.retired') continue;
    const place = view.places.get(str(e.payload.placeId));
    const by = str(e.payload.by).replace(/\s+/g, ' ').trim().slice(0, 60);
    if (place && !place.retired && (by || e.authorDeviceId === place.authorDeviceId)) {
      place.retired = { by: by || 'its author', deviceId: e.authorDeviceId, at: e.occurredAt, note: str(e.payload.note).slice(0, 140) };
    }
  }
  // Report-backs: link each follow-up to the report it follows (time, then id for a stable order).
  // Skip self-links and cycles (A follows B follows A) so followUpIds stay a DAG.
  const followUpCreatesCycle = (from: string, to: string): boolean => {
    let cur: string | null = to;
    const seen = new Set<string>();
    while (cur) {
      if (cur === from) return true;
      if (seen.has(cur)) return true;
      seen.add(cur);
      cur = view.observations.get(cur)?.followsUp ?? null;
    }
    return false;
  };
  const invalidFollowUps: ObservationView[] = [];
  for (const o of [...view.observations.values()].sort((a, b) =>
    a.occurredAt < b.occurredAt ? -1 : a.occurredAt > b.occurredAt ? 1 : a.observationId < b.observationId ? -1 : a.observationId > b.observationId ? 1 : 0,
  )) {
    if (!o.followsUp) continue;
    if (followUpCreatesCycle(o.observationId, o.followsUp)) {
      invalidFollowUps.push(o);
    } else {
      view.observations.get(o.followsUp)?.followUpIds.push(o.observationId);
    }
  }
  for (const o of invalidFollowUps) o.followsUp = null;

  // Calls for help. A resolution counts from the caller, or from anyone who names themselves.
  for (const e of sorted) {
    const p = e.payload;
    const id = str(p.sosId);
    if (!id) continue;
    if (e.eventType === 'sos.raised' && !view.sos.has(id)) {
      view.sos.set(id, {
        sosId: id,
        eventId: e.eventId,
        deviceId: e.authorDeviceId,
        at: e.occurredAt,
        location: locationOf(p.location),
        battery: typeof p.battery === 'number' && p.battery >= 0 && p.battery <= 100 ? Math.round(p.battery) : null,
        reasons: strArr(p.reasons).filter((r): r is SosReason => (SOS_REASONS as readonly string[]).includes(r)),
        note: str(p.note).slice(0, 140),
        acks: [],
        resolved: null,
      });
    }
  }
  for (const e of sorted) {
    const p = e.payload;
    const s = view.sos.get(str(p.sosId));
    if (!s) continue;
    const by = str(p.by).replace(/\s+/g, ' ').trim().slice(0, 60);
    if (e.eventType === 'sos.acknowledged' && by && !s.acks.some((a) => a.deviceId === e.authorDeviceId)) {
      s.acks.push({ by, deviceId: e.authorDeviceId, at: e.occurredAt });
    } else if (e.eventType === 'sos.resolved' && !s.resolved && (e.authorDeviceId === s.deviceId || by)) {
      s.resolved = { by: by || 'the caller', deviceId: e.authorDeviceId, at: e.occurredAt, note: str(p.note).slice(0, 140) };
    }
  }

  for (const e of sorted) {
    if (e.authorDeviceId.startsWith('seed-')) continue;
    const p = e.payload;
    let m = view.team.get(e.authorDeviceId);
    if (!m) view.team.set(e.authorDeviceId, (m = { deviceId: e.authorDeviceId, lastEventAt: e.recordedAt, position: null, battery: null, sharing: true }));
    if (e.recordedAt > m.lastEventAt) m.lastEventAt = e.recordedAt;
    const source =
      e.eventType === 'device.checkin' || e.eventType === 'sos.raised'
        ? 'checkin'
        : e.eventType === 'observation.created'
          ? 'report'
          : e.eventType === 'message.posted'
            ? 'message'
            : null;
    if (!source) continue;
    // Person-related reports carry where the person is, not where the responder is.
    if (source === 'report' && p.privacyClass === 'person_related') continue;
    const loc = locationOf(p.location);
    if (e.eventType === 'device.checkin') {
      m.sharing = !!loc;
      if (typeof p.battery === 'number' && p.battery >= 0 && p.battery <= 100) m.battery = Math.round(p.battery);
      const rc = view.rollCalls.get(str(p.rollCallId));
      if (rc && !rc.answers.has(e.authorDeviceId)) rc.answers.set(e.authorDeviceId, e.occurredAt);
    }
    if (loc && (!m.position || e.occurredAt >= m.position.at)) m.position = { location: loc, at: e.occurredAt, source };
  }

  for (const obs of view.observations.values()) {
    obs.cloudAccepted = view.cloudAcceptedEventIds.has(obs.createdEventId);
    const first = obs.suggestions.find((s) => s.purpose === 'capture_tags');
    const second = obs.suggestions.findLast((s) => s.purpose === 'second_opinion');
    obs.aiDisagreement = !!first && !!second && !sameAnswer(first.output, second.output);
  }
  return view;
}

/** Delivery state of one journal entry as seen from this device. */
export function deliveryState(eventId: string, peerAcks: string[], view: IncidentView): DeliveryState {
  if (view.cloudAcceptedEventIds.has(eventId)) return 'CLOUD_ACCEPTED';
  return peerAcks.length > 0 ? 'PEER_RECEIVED' : 'LOCAL_ONLY';
}
