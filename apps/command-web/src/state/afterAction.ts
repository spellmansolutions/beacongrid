import {
  projectIncident,
  type EventEnvelope,
  type Provenance,
} from "@beacongrid/mesh-core";

/**
 * After-action export (stretch S12): one file holding the run's journal exactly as received
 * (every event still carries its content hash and signature, so anyone can re-check it offline
 * with tools/verify-export.ts) plus a GeoJSON layer of the reports for any GIS tool.
 *
 * Person-related reports, and every event about them, are left out and only counted: an export
 * is made to be shared, and those reports never leave the field side.
 */

export const AFTER_ACTION_FORMAT = "beacongrid-after-action/1";

export interface AfterActionMeta {
  incidentId: string;
  exportedByDeviceId: string;
  exportedAt: string;
  provenance: Map<string, { status: Provenance; keyId?: string }>;
}

export function buildAfterAction(
  events: EventEnvelope[],
  meta: AfterActionMeta,
) {
  const view = projectIncident(events);
  const personIds = new Set(
    [...view.observations.values()]
      .filter((o) => o.privacyClass === "person_related")
      .map((o) => o.observationId),
  );
  const shared = events
    .filter(
      (e) =>
        !(
          typeof e.payload.observationId === "string" &&
          personIds.has(e.payload.observationId)
        ),
    )
    .sort((a, b) => (a.eventId < b.eventId ? -1 : 1));

  const tasksByObs = new Map<
    string,
    { taskId: string; status: string; approvedBy: string }[]
  >();
  for (const t of view.tasks.values()) {
    for (const id of t.observationIds)
      tasksByObs.set(id, [
        ...(tasksByObs.get(id) ?? []),
        { taskId: t.taskId, status: t.status, approvedBy: t.approvedBy },
      ]);
  }
  const contentHash = new Map(events.map((e) => [e.eventId, e.contentHash]));

  const features = [...view.observations.values()]
    .filter((o) => o.privacyClass === "general" && o.location)
    .sort((a, b) => (a.occurredAt < b.occurredAt ? -1 : 1))
    .map((o) => {
      const tagger = o.suggestions.find((s) => s.purpose === "capture_tags");
      const final = o.confirmed ?? tagger?.output ?? null;
      const prov = meta.provenance.get(o.createdEventId);
      return {
        type: "Feature" as const,
        geometry: {
          type: "Point" as const,
          coordinates: [o.location!.lonE7 / 1e7, o.location!.latE7 / 1e7],
        },
        properties: {
          observationId: o.observationId,
          responderSaid: o.humanStatement,
          occurredAt: o.occurredAt,
          recordedAt: o.recordedAt,
          author: o.authorDeviceId,
          locationSimulated: o.location!.simulated,
          accuracyM: o.location!.accuracyM,
          category: final?.category ?? null,
          tags: final?.tags ?? [],
          access: final?.accessState ?? null,
          /** "person" when a responder confirmed it; otherwise the AI route that produced it. */
          decidedBy: o.confirmed
            ? "person"
            : tagger
              ? `AI ${tagger.route}, unconfirmed`
              : "untagged",
          aiAnswers: o.suggestions.map((s) => ({
            purpose: s.purpose,
            route: s.route,
            model: s.model,
            by: s.inferredByDeviceId,
            eventId: s.eventId,
          })),
          aiDisagreement: o.aiDisagreement,
          cloudAccepted: o.cloudAccepted,
          signature: prov?.status ?? "unsigned",
          signingKey: prov?.keyId ?? null,
          tasks: tasksByObs.get(o.observationId) ?? [],
          photoHashes: o.evidenceHashes,
          createdEventId: o.createdEventId,
          contentHash: contentHash.get(o.createdEventId) ?? null,
        },
      };
    });

  return {
    format: AFTER_ACTION_FORMAT,
    incidentId: meta.incidentId,
    exportedAt: meta.exportedAt,
    exportedByDeviceId: meta.exportedByDeviceId,
    notice:
      "Prototype for decision support only. Locations in demo runs are simulated. Person-related reports are omitted.",
    counts: {
      events: shared.length,
      observations: features.length,
      personRelatedOmitted: personIds.size,
      leads: view.leads.size,
      tasks: view.tasks.size,
      flaggedAuthorship: shared.filter((e) =>
        ["key-conflict", "stripped"].includes(
          meta.provenance.get(e.eventId)?.status ?? "",
        ),
      ).length,
    },
    geojson: { type: "FeatureCollection" as const, features },
    events: shared,
  };
}

export type AfterAction = ReturnType<typeof buildAfterAction>;
