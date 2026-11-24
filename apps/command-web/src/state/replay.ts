import {
  projectIncident,
  type EventEnvelope,
  type IncidentView,
  type ObservationView,
} from "@beacongrid/mesh-core";

/**
 * Timeline replay (stretch S9). The journal is append-only, so the incident at any earlier
 * moment is just the projection of the events recorded by then. Replay steps one event at a
 * time in recordedAt order (when each event entered its author's journal), which is how the
 * incident unfolded on the ground; this station may have learned of an event later, and the
 * per-report timeline shows that separately.
 */

export function replayOrder(events: EventEnvelope[]): EventEnvelope[] {
  return [...events].sort((a, b) =>
    a.recordedAt < b.recordedAt
      ? -1
      : a.recordedAt > b.recordedAt
        ? 1
        : a.eventId < b.eventId
          ? -1
          : 1,
  );
}

/** The incident as it stood once the first `count` events (in replay order) had been recorded. */
export function replayView(
  ordered: EventEnvelope[],
  count: number,
): IncidentView {
  return projectIncident(
    ordered.slice(0, Math.max(0, Math.min(count, ordered.length))),
  );
}

export interface TimelineEntry {
  label: string;
  at: string;
  /** The device whose clock gave this time (clocks in the field are not synchronised). */
  clock: string;
}

/** Every recorded moment in one report's life, oldest first. */
export function observationTimeline(
  obs: ObservationView,
  events: EventEnvelope[],
  receivedAt: Map<string, Date>,
  stationId: string,
): TimelineEntry[] {
  const out: TimelineEntry[] = [
    { label: "Happened", at: obs.occurredAt, clock: obs.authorDeviceId },
    {
      label: "Recorded on the device",
      at: obs.recordedAt,
      clock: obs.authorDeviceId,
    },
  ];
  const got = receivedAt.get(obs.createdEventId);
  if (got)
    out.push({
      label: "Reached this station",
      at: got.toISOString(),
      clock: stationId,
    });
  for (const s of obs.suggestions) {
    out.push({
      label: `${s.purpose === "second_opinion" ? "Cloud second opinion" : "AI tags"}, ${s.route === "ON_DEVICE" ? "on-device" : "cloud"}`,
      at: s.at,
      clock: s.inferredByDeviceId,
    });
  }
  if (obs.confirmed)
    out.push({
      label: `Confirmed by a person (${obs.confirmed.disposition})`,
      at: obs.confirmed.at,
      clock: obs.confirmed.byDeviceId,
    });
  const accepted = events.find(
    (e) =>
      e.eventType === "sync.cloud_accepted" &&
      Array.isArray(e.payload.eventIds) &&
      (e.payload.eventIds as string[]).includes(obs.createdEventId),
  );
  if (accepted)
    out.push({
      label: "Accepted by the cloud",
      at: accepted.recordedAt,
      clock: accepted.authorDeviceId,
    });
  for (const e of events) {
    if (
      e.eventType === "task.created" &&
      Array.isArray(e.payload.observationIds) &&
      (e.payload.observationIds as string[]).includes(obs.observationId)
    ) {
      out.push({
        label: `Task approved by ${String(e.payload.approvedBy ?? "commander")}`,
        at: e.recordedAt,
        clock: e.authorDeviceId,
      });
    }
  }
  return out.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}
