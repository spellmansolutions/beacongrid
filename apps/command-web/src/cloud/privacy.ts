import type { EventEnvelope } from "@beacongrid/mesh-core";

/**
 * Person-related reports never reach the cloud: not the report, not any AI answer or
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
  const eventIds = new Set(
    events
      .filter(
        (e) =>
          typeof e.payload.observationId === "string" &&
          personObs.has(e.payload.observationId),
      )
      .map((e) => e.eventId),
  );
  return { eventIds, blobHashes };
}
