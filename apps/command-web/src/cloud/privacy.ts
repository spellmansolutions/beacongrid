import type { EventEnvelope } from "@beacongrid/mesh-core";

/**
 * Person-related reports, chat, place notes, and responders' locations (check-ins and SOS), never
 * reach the cloud: not the record, not any AI answer or confirmation about it, not its photo.
 * They still travel the mesh between field devices and the staging post. Returns the event ids
 * and photo hashes the gateway must hold back.
 */
export function heldFromCloud(events: EventEnvelope[]): {
  eventIds: Set<string>;
  blobHashes: Set<string>;
} {
  const personObs = new Set<string>();
  const blobHashes = new Set<string>();
  for (const e of events) {
    if (
      e.eventType === "observation.created" &&
      e.payload.privacyClass === "person_related" &&
      typeof e.payload.observationId === "string"
    ) {
      personObs.add(e.payload.observationId);
      for (const h of Array.isArray(e.payload.evidenceHashes)
        ? (e.payload.evidenceHashes as string[])
        : [])
        blobHashes.add(h);
    }
  }
  // Follow-ups of a person-related report stay off the cloud even if marked general.
  for (const e of events) {
    if (
      e.eventType === "observation.created" &&
      typeof e.payload.observationId === "string" &&
      typeof e.payload.followsUp === "string" &&
      personObs.has(e.payload.followsUp)
    ) {
      personObs.add(e.payload.observationId);
      for (const h of Array.isArray(e.payload.evidenceHashes)
        ? (e.payload.evidenceHashes as string[])
        : [])
        blobHashes.add(h);
    }
  }
  const personTasks = new Set<string>();
  for (const e of events) {
    if (e.eventType !== "task.created" || typeof e.payload.taskId !== "string")
      continue;
    const ids = Array.isArray(e.payload.observationIds)
      ? (e.payload.observationIds as unknown[])
      : [];
    if (ids.some((id) => typeof id === "string" && personObs.has(id)))
      personTasks.add(e.payload.taskId);
  }
  const personMessages = events.filter(
    (e) =>
      e.eventType === "message.posted" &&
      e.payload.privacyClass === "person_related",
  );
  for (const e of personMessages)
    for (const h of Array.isArray(e.payload.evidenceHashes)
      ? (e.payload.evidenceHashes as string[])
      : [])
      blobHashes.add(h);
  const eventIds = new Set(personMessages.map((e) => e.eventId));
  // Where each volunteer is stays on the mesh (the team and the staging post), never the cloud.
  // SOS carries the same location class as a check-in.
  for (const e of events) {
    if (
      e.eventType === "device.checkin" ||
      e.eventType === "sos.raised" ||
      e.eventType === "sos.acknowledged" ||
      e.eventType === "sos.resolved"
    )
      eventIds.add(e.eventId);
  }
  for (const e of events) {
    if (
      typeof e.payload.observationId === "string" &&
      personObs.has(e.payload.observationId)
    )
      eventIds.add(e.eventId);
    // A task that cites a person-related report (and its status updates) stay off the cloud.
    if (
      e.eventType === "task.created" &&
      typeof e.payload.taskId === "string" &&
      personTasks.has(e.payload.taskId)
    )
      eventIds.add(e.eventId);
    if (
      e.eventType === "task.status" &&
      typeof e.payload.taskId === "string" &&
      personTasks.has(e.payload.taskId)
    )
      eventIds.add(e.eventId);
    // Comments marked person-related, or on a person-related report, stay off the cloud too.
    if (e.eventType === "comment.added") {
      const t = e.payload.target as { type?: string; id?: string } | undefined;
      if (
        e.payload.privacyClass === "person_related" ||
        (t?.type === "observation" && personObs.has(String(t.id)))
      ) {
        eventIds.add(e.eventId);
        for (const h of Array.isArray(e.payload.evidenceHashes)
          ? (e.payload.evidenceHashes as string[])
          : [])
          blobHashes.add(h);
      }
    }
    // Place notes marked person-related stay on the mesh.
    if (
      e.eventType === "place.pinned" &&
      e.payload.privacyClass === "person_related"
    )
      eventIds.add(e.eventId);
  }
  return { eventIds, blobHashes };
}
