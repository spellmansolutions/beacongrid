# BeaconGrid

Offline-first disaster observation with hybrid on-device and cloud AI, built on Firebase AI Logic
for [#BuildHybridAI 2026](https://firebasehybridaihackathon.devpost.com/).

> **Safety boundary.** Prototype and decision-support only. Not certified for emergency dispatch,
> rescue navigation, medical triage or structural assessment. All incident data here is simulated.
> AI never changes verification state and never dispatches a task; a named human does.

When the network dies, the nearest device with a model keeps responders working. When it returns,
the cloud checks that work.

## Status

Work in progress. This section lists what exists in the repository today.

| Part | State |
|---|---|
| Design ([docs/design/BeaconGridDesign-v2.html](docs/design/BeaconGridDesign-v2.html)) | Written |
| `packages/event-schema` — envelope schema, AI output schema, taxonomy, canonical hash vectors | Working, tested |
| `packages/mesh-core` — RescueMesh journal, store-and-forward sync, projections | Working, tested |
| `tools/radiosim` — simulated local radio (WebSocket server + in-process model) | Working, tested; topology view not built yet |
| `apps/command-web` — Command web: mesh node, IndexedDB journal, map, queue, evidence inspector, AI Logic hybrid inference with route badges, cloud second opinion with disagreement flag | Working against RadioSim; cloud route verified; Chrome on-device route coded, waiting on the model download |
| `tools/radiosim/src/field-sim.ts` — simulated field device with no model | Working |
| `fixtures/` — public-domain FEMA photos ([attribution](fixtures/ATTRIBUTION.md)) | 4 photos |
| Firebase project `beacongrid-hybrid` (AI Logic with Gemini Developer API, App Check enforced, anonymous Auth, Firestore, Remote Config) | Created; rules and Remote Config template not deployed yet |
| `apps/field-ios`, `apps/field-android` | Not started |

## Run what exists

Requires Node 22.18 or newer (TypeScript runs directly, no build step).

```sh
npm install
npm test                      # schema, canonical hashing, mesh convergence, RadioSim
scripts/dev-server.sh start   # RadioSim on http://127.0.0.1:8787 (needs tmux and socat)
scripts/dev-server.sh status
scripts/dev-server.sh stop
```

### Command web

```sh
cp apps/command-web/.env.example apps/command-web/.env.local   # fill in the web app config
scripts/dev-server.sh start        # RadioSim
scripts/dev-server.sh web-start    # Command web on http://127.0.0.1:5173 (Chrome)
```

AI Logic enforces App Check. On localhost, set `VITE_APPCHECK_DEBUG_TOKEN` in `.env.local` to a
debug token registered for the web app (Firebase console → App Check → Manage debug tokens).
Without it, AI requests are rejected. Never put a debug token in a hosted build.

Try "inference follows the mesh" without any phone: a simulated field device with no model sends
a photo over RadioSim; Command web tags it (on-device in Chrome when the model is ready, otherwise
cloud) and the suggestion travels back to the device, which confirms it.

```sh
node tools/radiosim/src/field-sim.ts --photo fixtures/photos/street-flooded.jpg \
  --note "Water across the whole street" --confirm
# Cut Command web's simulated uplink, then restore it:
curl -X POST localhost:8787/api/internet -H 'content-type: application/json' -d '{"id":"<web device id>","on":false}'
```

On-device inference in Chrome needs desktop Chrome with the Prompt API flags
(`chrome://flags/#prompt-api`, `#prompt-api-multimodal-input`, `#gemma4-for-built-in-ai`) and a
one-time model download, started with the "Prepare on-device model" button. Without it the same
code path answers from the cloud and the badge says so.

## RescueMesh in one paragraph

Every device keeps an append-only journal of immutable events, each sealed with a SHA-256 hash of
its canonical JSON. Devices that can reach each other exchange inventories, send records first and
photo bytes afterwards, and acknowledge what they hold. Because the journal is a grow-only set,
sync is idempotent and order-free: replays are harmless and any two devices converge, directly or
through intermediaries. RadioSim stands in for the radio on emulators and simulators; it decides
who is in range and drops everything else.

## Licence

Apache-2.0. See [LICENSE](LICENSE).
