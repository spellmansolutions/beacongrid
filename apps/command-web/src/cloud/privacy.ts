import type { CommentTargetType, EventEnvelope } from "@beacongrid/mesh-core";

type RecordType = CommentTargetType | "message";
type RecordKey = `${RecordType}:${string}`;

function key(type: unknown, id: unknown): RecordKey | undefined {
  if (typeof id !== "string" || !id) return;
  switch (type) {
    case "observation":
    case "task":
    case "place":
    case "sos":
    case "lead":
    case "message":
      return `${type}:${id}`;
  }
}

function references(event: EventEnvelope): {
  record?: RecordKey;
  parents: (RecordKey | undefined)[];
  hold?: boolean;
} {
  const p = event.payload;
  switch (event.eventType) {
    case "observation.created":
      return {
        record: key("observation", p.observationId),
        parents: [
          key("observation", p.followsUp),
          key("task", p.taskId),
          key("message", p.fromMessageId),
        ],
      };
    case "observation.confirmed":
    case "ai.suggestion":
      return {
        parents: [
          key("observation", p.observationId),
          key("observation", p.sourceObservationId),
        ],
      };
    case "task.created":
    case "lead.proposed": {
      const task = event.eventType === "task.created";
      return {
        record: task ? key("task", p.taskId) : key("lead", p.leadId),
        parents: [
          ...(task ? [key("lead", p.leadId)] : []),
          ...(Array.isArray(p.observationIds)
            ? p.observationIds.map((id) => key("observation", id))
            : []),
        ],
      };
    }
    case "task.status":
      return {
        parents: [key("task", p.taskId), key("observation", p.reportObservationId)],
      };
    case "lead.disposition":
      return { parents: [key("lead", p.leadId)] };
    case "place.pinned":
      return { record: key("place", p.placeId), parents: [] };
    case "place.retired":
      return { parents: [key("place", p.placeId)] };
    case "message.posted":
      return {
        record: key("message", p.messageId),
        parents: [key("message", p.replyTo)],
        // Older mobile releases wrote SOS details as ordinary chat messages.
        hold:
          typeof p.text === "string" &&
          (p.text.startsWith("SOS update (") || p.text.startsWith("SOS: I need help. ")),
      };
    case "sos.raised":
      return { record: key("sos", p.sosId), parents: [], hold: true };
    case "sos.acknowledged":
    case "sos.resolved":
    case "device.checkin":
      return { parents: [], hold: true };
    case "comment.added": {
      const target = p.target as { type?: unknown; id?: unknown } | undefined;
      return { parents: [key(target?.type, target?.id)] };
    }
    default:
      return { parents: [] };
  }
}

/** Mesh-only events and photos, including dependants whose parent has not arrived yet. */
export function heldFromCloud(events: readonly EventEnvelope[]): {
  eventIds: Set<string>;
  blobHashes: Set<string>;
} {
  const known = new Set<RecordKey>();
  const held = new Set<RecordKey>();
  const dependants = new Map<RecordKey, RecordKey[]>();
  const records = events.map((event) => {
    const { record, parents, hold } = references(event);
    const dependencies = parents.filter((parent): parent is RecordKey => !!parent);
    const privateEvent = hold || event.payload.privacyClass === "person_related";
    if (record) {
      known.add(record);
      if (privateEvent) held.add(record);
      for (const parent of dependencies) {
        const children = dependants.get(parent) ?? [];
        children.push(record);
        dependants.set(parent, children);
      }
    }
    return { event, record, dependencies, privateEvent };
  });

  for (const { dependencies } of records) {
    for (const parent of dependencies) if (!known.has(parent)) held.add(parent);
  }
  // Set iteration visits new entries, so privacy propagates through any depth and terminates
  // even when records cite each other, as a task and its report-back can.
  for (const parent of held) {
    for (const child of dependants.get(parent) ?? []) held.add(child);
  }

  const eventIds = new Set<string>();
  const blobHashes = new Set<string>();
  for (const { event, record, dependencies, privateEvent } of records) {
    if (!privateEvent && !(record && held.has(record)) && !dependencies.some((parent) => held.has(parent))) continue;
    eventIds.add(event.eventId);
    if (!Array.isArray(event.payload.evidenceHashes)) continue;
    for (const hash of event.payload.evidenceHashes) {
      if (typeof hash === "string") blobHashes.add(hash);
    }
  }
  for (const event of events) {
    if (event.eventType === "sync.cloud_accepted" &&
        Array.isArray(event.payload.eventIds) &&
        event.payload.eventIds.some((id) => typeof id === "string" && eventIds.has(id))) {
      eventIds.add(event.eventId);
    }
  }
  return { eventIds, blobHashes };
}
