import type { EventEnvelope } from "@beacongrid/mesh-core";

/**
 * Person-related reports and chat messages, and responders' location check-ins, never reach the cloud: not the report, not any AI answer or
 * confirmation about it, not its photo. They still travel the mesh between field devices and the
 * staging post. Returns the event ids and photo hashes the gateway must hold back.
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
  for (const e of events)
    if (e.eventType === "device.checkin") eventIds.add(e.eventId);
  for (const e of events) {
    if (
      typeof e.payload.observationId === "string" &&
      personObs.has(e.payload.observationId)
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
  }
  return { eventIds, blobHashes };
}
