import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  authorKeys,
  createEnvelope,
  signEnvelope,
  webCryptoSigner,
  type EventEnvelope,
  type EventType,
} from "@beacongrid/mesh-core";
import { buildAfterAction } from "../src/state/afterAction.ts";

const INC = "run-testtest";
const loc = {
  latE7: 377_749_000,
  lonE7: -1_224_194_000,
  accuracyM: 10,
  simulated: true,
};

async function journal() {
  const phone = await webCryptoSigner();
  const mk = async (
    eventType: EventType,
    payload: Record<string, unknown>,
    author = "android-1",
  ) =>
    signEnvelope(
      await createEnvelope({
        incidentId: INC,
        authorDeviceId: author,
        eventType,
        payload,
      }),
      phone,
    );
  return [
    await mk("observation.created", {
      observationId: "obs-road",
      kind: "photo",
      humanStatement: "Road blocked",
      privacyClass: "general",
      location: loc,
      evidenceHashes: [],
    }),
    await mk("observation.created", {
      observationId: "obs-person",
      kind: "note",
      humanStatement: "Neighbour at no. 4 not seen",
      privacyClass: "person_related",
      location: loc,
      evidenceHashes: [],
    }),
    await mk("observation.confirmed", {
      observationId: "obs-person",
      disposition: "manual",
      confirmed: {
        category: "person_last_seen",
        tags: [],
        accessState: "unknown",
        summary: "x",
      },
    }),
    await mk("observation.confirmed", {
      observationId: "obs-road",
      disposition: "accepted",
      confirmed: {
        category: "access_obstruction",
        tags: ["debris"],
        accessState: "blocked",
        summary: "Debris",
      },
    }),
  ];
}

async function exportOf(events: EventEnvelope[]) {
  return buildAfterAction(events, {
    incidentId: INC,
    exportedByDeviceId: "web-1",
    exportedAt: "2026-11-24T12:00:00.000Z",
    provenance: (await authorKeys(events)).provenance,
  });
}

test("the export maps general reports with their provenance and leaves person-related ones out", async () => {
  const doc = await exportOf(await journal());
  assert.equal(doc.counts.personRelatedOmitted, 1);
  assert.equal(
    doc.events.length,
    2,
    "both events about the person are omitted",
  );
  assert.ok(
    !JSON.stringify(doc).includes("Neighbour"),
    "no trace of the person-related text",
  );
  assert.equal(doc.geojson.features.length, 1);
  const f = doc.geojson.features[0];
  assert.deepEqual(f.geometry.coordinates, [-122.4194, 37.7749]);
  assert.equal(f.properties.access, "blocked");
  assert.equal(f.properties.decidedBy, "person");
  assert.equal(f.properties.signature, "signed");
});

test("verify-export passes an honest export and fails a doctored one", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bg-export-"));
  const doc = await exportOf(await journal());
  const good = join(dir, "good.json");
  writeFileSync(good, JSON.stringify(doc));
  const out = execFileSync(process.execPath, ["tools/verify-export.ts", good], {
    encoding: "utf8",
  });
  assert.match(out, /2 of 2 events verify; 1 of 1 map features match/);

  const doctored = structuredClone(doc);
  (doctored.events[0].payload as { humanStatement: string }).humanStatement =
    "Road open";
  const bad = join(dir, "bad.json");
  writeFileSync(bad, JSON.stringify(doctored));
  assert.throws(
    () =>
      execFileSync(process.execPath, ["tools/verify-export.ts", bad], {
        encoding: "utf8",
        stdio: "pipe",
      }),
    (err: { status: number; stdout: string }) =>
      err.status === 1 && /contentHash mismatch/.test(err.stdout),
  );
});


test("shared exports omit dependent records and their derived map properties", async () => {
  const events = await journal();
  const mk = (eventType: EventType, payload: Record<string, unknown>) =>
    createEnvelope({ incidentId: INC, authorDeviceId: "android-1", eventType, payload });
  const privateTask = await mk("task.created", {
    taskId: "mesh-only-task", approvedBy: "S", observationIds: ["obs-road", "obs-person"],
  });
  const followUp = await mk("observation.created", {
    observationId: "mesh-only-report", followsUp: "obs-person", humanStatement: "Sensitive follow-up", location: loc,
  });
  const confirmation = await mk("observation.confirmed", {
    observationId: "obs-road", sourceObservationId: "mesh-only-report",
    confirmed: { category: "access_obstruction", tags: ["sensitive-tag"], accessState: "open" },
  });
  const doc = await exportOf([...events, privateTask, followUp, confirmation]);
  assert.equal(doc.counts.personRelatedOmitted, 2);
  assert.equal(doc.counts.tasks, 0);
  assert.equal(doc.geojson.features.length, 1);
  assert.deepEqual(doc.geojson.features[0].properties.tasks, []);
  assert.equal(doc.geojson.features[0].properties.access, "blocked");
  assert.doesNotMatch(JSON.stringify(doc), /mesh-only-task|mesh-only-report|sensitive-tag|Sensitive follow-up/);
});
