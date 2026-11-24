import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createEnvelope,
  projectIncident,
  type EventType,
} from "@beacongrid/mesh-core";
import {
  observationTimeline,
  replayOrder,
  replayView,
} from "../src/state/replay.ts";

const INC = "run-replay01";
const t = (m: number) =>
  new Date(Date.parse("2026-11-24T10:00:00.000Z") + m * 60_000);
const ev = (
  eventType: EventType,
  payload: Record<string, unknown>,
  minute: number,
  author = "android-1",
  occurredMinute = minute,
) =>
  createEnvelope({
    incidentId: INC,
    authorDeviceId: author,
    eventType,
    payload,
    now: t(minute),
    occurredAt: t(occurredMinute),
  });

async function journal() {
  const created = await ev(
    "observation.created",
    {
      observationId: "obs-1",
      kind: "note",
      humanStatement: "Road blocked",
      privacyClass: "general",
      evidenceHashes: [],
    },
    2,
    "android-1",
    1,
  );
  return [
    created,
    await ev(
      "observation.created",
      {
        observationId: "obs-2",
        kind: "note",
        humanStatement: "Bridge cracked",
        privacyClass: "general",
        evidenceHashes: [],
      },
      5,
      "ios-1",
    ),
    await ev(
      "observation.confirmed",
      {
        observationId: "obs-1",
        disposition: "edited",
        confirmed: {
          category: "access_obstruction",
          tags: [],
          accessState: "blocked",
          summary: "s",
        },
      },
      6,
    ),
    await ev(
      "sync.cloud_accepted",
      { eventIds: [created.eventId] },
      8,
      "web-1",
    ),
    await ev(
      "task.created",
      {
        taskId: "task-1",
        description: "Check",
        observationIds: ["obs-1"],
        approvedBy: "Sam",
      },
      9,
      "web-1",
    ),
  ];
}

test("replay at each step shows only what had been recorded by then, and the last step is the live view", async () => {
  const events = await journal();
  const ordered = replayOrder([...events].reverse());
  assert.deepEqual(
    ordered.map((e) => e.eventType),
    [
      "observation.created",
      "observation.created",
      "observation.confirmed",
      "sync.cloud_accepted",
      "task.created",
    ],
  );
  assert.equal(replayView(ordered, 0).observations.size, 0);
  assert.equal(replayView(ordered, 1).observations.size, 1);
  assert.equal(
    replayView(ordered, 2).observations.get("obs-1")!.confirmed,
    null,
  );
  assert.equal(
    replayView(ordered, 3).observations.get("obs-1")!.confirmed!.accessState,
    "blocked",
  );
  assert.equal(
    replayView(ordered, 3).observations.get("obs-1")!.cloudAccepted,
    false,
  );
  assert.equal(
    replayView(ordered, 4).observations.get("obs-1")!.cloudAccepted,
    true,
  );
  assert.equal(replayView(ordered, 4).tasks.size, 0);
  assert.deepEqual(replayView(ordered, 5), projectIncident(events));
  assert.deepEqual(replayView(ordered, 99), projectIncident(events), "clamped");
});

test("a report's timeline lists every moment, oldest first, with whose clock it came from", async () => {
  const events = await journal();
  const obs = projectIncident(events).observations.get("obs-1")!;
  const received = new Map([[obs.createdEventId, t(3)]]);
  const tl = observationTimeline(obs, events, received, "web-1");
  assert.deepEqual(
    tl.map((x) => [x.label, x.clock]),
    [
      ["Happened", "android-1"],
      ["Recorded on the device", "android-1"],
      ["Reached this station", "web-1"],
      ["Confirmed by a person (edited)", "android-1"],
      ["Accepted by the cloud", "web-1"],
      ["Task approved by Sam", "web-1"],
    ],
  );
});
