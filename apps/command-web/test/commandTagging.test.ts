import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "vite";
import { createEnvelope, projectIncident, type EventType } from "@beacongrid/mesh-core";

test("manual retag can replace an existing suggestion and yields to a new peer suggestion", async () => {
  const server = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false },
    plugins: [{
      name: "mock-inference",
      load(id) {
        if (!id.endsWith("/src/ai/router.ts")) return;
        return `
          export let tagPhoto;
          export function setTagPhoto(call) { tagPhoto = call; }
          export class NoRouteError extends Error {}
          export const brief = null, correlate = null, onDeviceModelState = null,
            prepareOnDeviceModel = null, preSendCheck = null, catchUp = null,
            shortenBroadcast = null, summarizeThread = null;
        `;
      },
    }],
  });

  try {
    const { CommandNode } = await server.ssrLoadModule("/apps/command-web/src/state/commandNode.ts");
    const { setTagPhoto } = await server.ssrLoadModule("/apps/command-web/src/ai/router.ts");
    const mk = (eventType: EventType, payload: Record<string, unknown>) =>
      createEnvelope({ incidentId: "run-review", authorDeviceId: "peer", eventType, payload });
    const root = await mk("observation.created", { observationId: "root", privacyClass: "person_related" });
    const report = await mk("observation.created", {
      observationId: "o", followsUp: "root", humanStatement: "Test note", evidenceHashes: ["sha256:photo"],
    });
    const output = { category: "access_obstruction", tags: ["debris"] };
    const suggestion = () => mk("ai.suggestion", { observationId: "o", purpose: "capture_tags", output });
    const journal = [root, report, await suggestion()];
    const appended: unknown[][] = [];
    const command = Object.assign(new CommandNode(), {
      store: {
        allEvents: async () => [...journal],
        getBlob: async () => ({ data: new Uint8Array([1]), meta: { mime: "image/jpeg" } }),
      },
      node: { append: async (...args: unknown[]) => appended.push(args) },
    });
    const view = projectIncident(journal);
    command.set({ view });
    const observation = view.observations.get("o")!;
    const response = { route: "ON_DEVICE", model: "fake", promptVersion: "fake", latencyMs: 1, output, repairs: [] };
    const privacyClasses: string[] = [];
    setTagPhoto(async (request: { privacyClass: string }) => {
      privacyClasses.push(request.privacyClass);
      return response;
    });
    await command.retag(observation);
    assert.equal(appended.length, 1, "an existing suggestion must allow a manual retag");
    assert.deepEqual(privacyClasses, ["person_related"]);

    const started = Promise.withResolvers<void>();
    const inference = Promise.withResolvers<typeof response>();
    let calls = 0;
    setTagPhoto(() => {
      calls++;
      started.resolve();
      return inference.promise;
    });
    const pending = command.retag(observation);
    const overlapping = command.retag(observation);
    await Promise.race([started.promise, pending]);
    journal.push(await suggestion());
    inference.resolve(response);
    await Promise.all([pending, overlapping]);
    assert.equal(calls, 1);
    assert.equal(appended.length, 1);
  } finally {
    await server.close();
  }
});
