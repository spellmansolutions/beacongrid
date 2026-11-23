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
}

export interface IncidentView {
  observations: Map<string, ObservationView>;
  leads: Map<string, LeadView>;
  tasks: Map<string, TaskView>;
  cloudAcceptedEventIds: Set<string>;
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
    cloudAcceptedEventIds: new Set(),
  };
  const sorted = [...events].sort(byTimeThenId);

  // Pass 1: things that others refer to.
  for (const e of sorted) {
    const p = e.payload;
    if (e.eventType === 'observation.created') {
      const id = str(p.observationId);
      if (!id || view.observations.has(id)) continue;
      const loc = p.location as ObservationView['location'] | undefined;
      view.observations.set(id, {
        observationId: id,
        createdEventId: e.eventId,
        authorDeviceId: e.authorDeviceId,
        occurredAt: e.occurredAt,
        recordedAt: e.recordedAt,
        kind: p.kind === 'photo' ? 'photo' : 'note',
        humanStatement: str(p.humanStatement),
        location: loc && typeof loc.latE7 === 'number' ? loc : null,
        privacyClass: p.privacyClass === 'person_related' ? 'person_related' : 'general',
        evidenceHashes: strArr(p.evidenceHashes),
        suggestions: [],
        confirmed: null,
        aiDisagreement: false,
        cloudAccepted: false,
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
      });
    } else if (e.eventType === 'sync.cloud_accepted') {
      for (const id of strArr(p.eventIds)) view.cloudAcceptedEventIds.add(id);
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
      if (task && (s === 'acknowledged' || s === 'in_progress' || s === 'done' || s === 'unable')) task.status = s;
    }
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
