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
| `apps/command-web` — Command web with Chrome on-device inference | Not started |
| `apps/field-ios` — iOS field app with Apple Foundation Models | Not started |
| `apps/field-android` — Android field app | Not started |
| Firebase project (Auth, Firestore, App Check, Remote Config, AI Logic) | Not created yet |

## Run what exists

Requires Node 22.18 or newer (TypeScript runs directly, no build step).

```sh
npm install
npm test                      # schema, canonical hashing, mesh convergence, RadioSim
scripts/dev-server.sh start   # RadioSim on http://127.0.0.1:8787 (needs tmux and socat)
scripts/dev-server.sh status
scripts/dev-server.sh stop
```

## RescueMesh in one paragraph

Every device keeps an append-only journal of immutable events, each sealed with a SHA-256 hash of
its canonical JSON. Devices that can reach each other exchange inventories, send records first and
photo bytes afterwards, and acknowledge what they hold. Because the journal is a grow-only set,
sync is idempotent and order-free: replays are harmless and any two devices converge, directly or
through intermediaries. RadioSim stands in for the radio on emulators and simulators; it decides
who is in range and drops everything else.

## Licence

Apache-2.0. See [LICENSE](LICENSE).
