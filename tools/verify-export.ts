/**
 * Re-checks an after-action export from Command web, offline, with no trust in whoever made it:
 * every event's content hash and signature, which authors signed with which keys, and that each
 * GeoJSON feature points at an event that is really in the file with the same hash.
 *
 *   node tools/verify-export.ts run-abcd1234-after-action.json
 *
 * Exits 1 if anything fails to verify.
 */
import { readFileSync } from "node:fs";
import {
  authorKeys,
  verifyEnvelope,
  type EventEnvelope,
} from "@beacongrid/mesh-core";

const file = process.argv[2];
if (!file) {
  console.error("usage: node tools/verify-export.ts <after-action.json>");
  process.exit(2);
}
const doc = JSON.parse(readFileSync(file, "utf8"));
if (doc.format !== "beacongrid-after-action/1") {
  console.error(`not an after-action export (format ${doc.format})`);
  process.exit(2);
}

const events: EventEnvelope[] = doc.events;
let badEvents = 0;
let badFeatures = 0;
for (const e of events) {
  const r = await verifyEnvelope(e, doc.incidentId);
  if (!r.ok) {
    badEvents++;
    console.log(`FAIL ${e.eventId} ${e.eventType}: ${r.reason}`);
  }
}
const byId = new Map(events.map((e) => [e.eventId, e]));
for (const f of doc.geojson.features) {
  const e = byId.get(f.properties.createdEventId);
  if (
    !e ||
    e.contentHash !== f.properties.contentHash ||
    e.payload.observationId !== f.properties.observationId
  ) {
    badFeatures++;
    console.log(
      `FAIL feature ${f.properties.observationId}: does not match an event in the file`,
    );
  }
}

const { provenance, keys } = await authorKeys(events);
const tally = new Map<string, number>();
for (const p of provenance.values())
  tally.set(p.status, (tally.get(p.status) ?? 0) + 1);
console.log(
  `${doc.incidentId}: ${events.length} events, ${doc.geojson.features.length} mapped reports, ${doc.counts.personRelatedOmitted} person-related omitted`,
);
console.log(
  `hashes and signatures: ${events.length - badEvents} of ${events.length} events verify; ${doc.geojson.features.length - badFeatures} of ${doc.geojson.features.length} map features match their events`,
);
console.log(
  `authorship: ${[...tally].map(([k, v]) => `${v} ${k}`).join(", ")}`,
);
for (const [author, ks] of keys)
  if (ks.length > 1)
    console.log(
      `  ${author} used ${ks.length} keys (${ks.join(", ")}): check who sent what`,
    );
process.exit(badEvents || badFeatures ? 1 : 0);
