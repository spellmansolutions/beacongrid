# BeaconGrid

Offline-first disaster observation with hybrid on-device and cloud AI, built on Firebase AI Logic
for [#BuildHybridAI 2026](https://firebasehybridaihackathon.devpost.com/).

> **Safety boundary.** Prototype and decision-support only. Not certified for emergency dispatch,
> rescue navigation, medical triage or structural assessment. All incident data here is simulated.
> AI never changes verification state and never dispatches a task; a named human does.

**Demo video (2:35):** https://youtu.be/R7BLr_B4RQg · **Live Command web:** https://beacongrid-hybrid.web.app

When the network dies, the nearest device with a model keeps responders working. When it returns,
the cloud checks that work.

## Status

Submitted to #BuildHybridAI 2026 (30 November 2026). This section lists what exists in the repository and how each part was verified.

| Part | State |
|---|---|
| Design ([docs/design/BeaconGridDesign-v2.html](docs/design/BeaconGridDesign-v2.html)) | Written |
| `packages/event-schema` — envelope schema, AI output schema, taxonomy, canonical hash vectors | Working, tested |
| `packages/mesh-core` — RescueMesh journal, store-and-forward sync, projections | Working, tested |
| `tools/radiosim` — simulated local radio (WebSocket server + in-process model) and topology view at `http://127.0.0.1:8787/` | Working, tested |
| `apps/command-web` — Command web: mesh node, IndexedDB journal, map, queue, evidence inspector, AI Logic hybrid inference with route badges, cloud second opinion with disagreement flag, Firestore gateway, cross-report leads, human-approved tasks | Working against RadioSim and the live Firebase project; cloud route verified; Chrome on-device route verified (Gemini Nano in Chrome tagged a photo from an offline, model-less Android emulator with Command's uplink cut, and the suggestion returned over the mesh) |
| `tools/radiosim/src/field-sim.ts` — simulated field device with no model | Working |
| `fixtures/` — public-domain FEMA photos ([attribution](fixtures/ATTRIBUTION.md)) | 4 photos |
| Firebase project `beacongrid-hybrid` (AI Logic with Gemini Developer API, App Check enforced, anonymous Auth, Firestore, Remote Config) | Live; Firestore rules (8 emulator tests) and Remote Config template deployed from `infra/firebase/` |
| Hosted Command web: https://beacongrid-hybrid.web.app (Firebase Hosting; App Check via reCAPTCHA Enterprise) | Live; cloud sync, leads and AI Logic verified on the public URL. The simulated mesh needs RadioSim running locally |
| `apps/field-ios` — SwiftUI field app: journal-first capture, Apple Foundation Models note structuring (on-device, `@Generable`), cloud Gemini via Firebase AI Logic on the same session API, person-related privacy gate, photo hand-off to the mesh, tasks inbox; `BeaconGridKit` Swift package (35 tests, verifies TypeScript-sealed and -signed envelopes) | Working in the iOS 27 Simulator: on-device structuring verified, joined the mesh, photo tagged by Command web and returned, cloud acceptance and task round trip verified |
| `apps/field-android` — Kotlin/Compose field app: journal-first photo capture, Firebase AI Logic hybrid model (`OnDeviceConfig`, Gemini Nano status/download, route from `inferenceSource`), privacy gate, offline hand-off to the mesh, tasks; `:mesh` module (44 JVM tests, verifies TypeScript-sealed and -signed envelopes) | Working on emulators: cloud fallback verified, two emulators and the iOS Simulator converged; on-device Nano needs a supported phone (stretch S1) |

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
Without it, AI requests are rejected. Hosted builds use reCAPTCHA Enterprise
(`VITE_RECAPTCHA_ENTERPRISE_SITE_KEY`); `.env.production.local` blanks the debug token so it can
never reach a hosted bundle:

```sh
npm run build -w apps/command-web && npx firebase-tools deploy --only hosting
```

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
(`chrome://flags/#prompt-api` and `#prompt-api-multimodal-input`) and a one-time Gemini Nano
download (about 2.7 GB), started with the "Prepare on-device model" button; it only progresses
while the page is open. Leave `#gemma4-for-built-in-ai` at Default: it switches the Prompt API to
a different model whose download stalled in our testing. `chrome://on-device-internals` shows
progress. Without it the same
code path answers from the cloud and the badge says so.

### iOS field app (Simulator on a Mac)

Open `apps/field-ios/BeaconGridField.xcodeproj` in Xcode 27 (iOS 27 SDK; Swift package
dependencies resolve automatically). Put the iOS app's `GoogleService-Info.plist` (from
`npx firebase-tools apps:sdkconfig IOS <appId>`) in `apps/field-ios/BeaconGridField/`; it is
gitignored. Without it the app still captures, structures on-device and syncs over the mesh.

```sh
cd apps/field-ios/BeaconGridKit && swift test     # canonical JSON, envelopes, mesh, projection
# RadioSim must be reachable from the Mac: list a private address it may also listen on
HOST=127.0.0.1,<this machine's LAN or VPN address> scripts/dev-server.sh start
# Launch in the Simulator (App Check debug token registered for the iOS app):
SIMCTL_CHILD_FIRAAppCheckDebugToken=<token> SIMCTL_CHILD_BEACONGRID_RADIOSIM_URL=ws://<address>:8787 \
  xcrun simctl launch "<simulator>" org.beacongrid.field
```

Apple's on-device model runs in the Simulator when the host Mac has Apple Intelligence enabled.
Debug builds accept `BEACONGRID_AUTOREPORT` (and `_PHOTO`, `_PERSON`) and `BEACONGRID_AUTOACK`
launch variables so scripted runs can file a report and acknowledge tasks without tapping.

### Android field app (emulators)

```sh
cd apps/field-android
./gradlew :mesh:test            # canonical JSON, envelopes, mesh, contract, projection
./gradlew :app:assembleDebug    # needs Android SDK platform 37.1
```

`apps/field-android/local.properties` (gitignored) holds `sdk.dir` and the Android app's Firebase
values: `beacongrid.firebase.apiKey`, `beacongrid.firebase.appId`, `beacongrid.firebase.projectId`
and optionally `beacongrid.radiosim.url` (default `ws://10.0.2.2:8787`, the emulator's alias for
the host, so emulators reach a local RadioSim with no network changes). Debug builds use the App
Check debug provider; register the token the app logs (`Firebase App Check debug token:`).
Debug builds accept intent extras for scripted runs:

```sh
adb shell am start -n org.beacongrid.field/.MainActivity --es autoreport "'note text'" \
  --es autoreport_photo files/photo.jpg --ez autoack true
```

Emulators have no Gemini Nano: the app reports "no on-device model", tags in the cloud when it has
an uplink, and hands photos to the mesh when it does not.

### Demo runs

Every take, and every judge on the hosted site, works in its own **demo run**: a fresh incident
(`run-xxxxxxxx`) with its own journals and its own cloud copy. Command web starts one on first
load and again on **New demo run**. A run opens with three earlier human reports from two field
teams (authors `seed-team-a` and `seed-team-b`, photos from `fixtures/photos`). The seed carries
no AI output: the photos are tagged live, by whatever route is available, like any other report.

When RadioSim is running, Command announces the run to it (`POST /api/incident`). RadioSim puts
every device back in its starting layout (positions, uplinks, no cut links) and tells every
device the run id; the Android, iOS and field-sim clients switch to that incident's journal.
Earlier runs stay on each device and in Firestore: the journal is append-only, so nothing is deleted.

### Cloud gateway, leads and tasks

Command web creates the run in Firestore and joins it as its commander in the same write (for an
incident an administrator created, it joins with the commander code, `VITE_INCIDENT_COMMANDER_CODE`)
and acts as a gateway: it uploads every journal event and photo it holds, imports what other
gateways uploaded (re-verifying every content hash), fetches photos it never received over the
mesh, and records `sync.cloud_accepted`, which travels back over the mesh so field devices learn
their reports are safe. Cutting a device's uplink in RadioSim takes its Firestore connection
offline too. Person-related reports, and every AI answer, confirmation or photo about
them, are never uploaded: they travel the mesh between field devices and the staging post only, and
Command shows them as "on the mesh only".

**Team chat and broadcasts** (Chat tab; on the phones too). A message goes to everyone or is
addressed to one device, with an optional photo; a commander's broadcast (info or urgent, shown
until it expires, named commander required) reaches every device and an urgent one shows as a
banner on every screen. Both are journal events (`message.posted`, `broadcast.issued`), so they
travel the mesh like reports: store-and-forward, signed, relayed hop by hop, acknowledged, and
uploaded by a gateway; photos keep the three-hop budget. Addressed is not private: every device that
relays a message can read it, and the app says so. Person-related messages stay off the cloud.
Only a commander can upload a broadcast (Firestore rules). AI around chat: the same on-device
pre-send check as reports (personal details, unusable photo); "File as a report" turns a message
that describes the ground into a report, which the note tagger then structures; "What did I miss"
summarises the chat since the last look, every point citing a message (on-device first; person-
related messages only counted); and "Shorten for a phone screen" rewrites a broadcast to 140
characters, discarded if it adds a number or place name that was not in the original.

**Team accountability** (Team tab). Store-and-forward means Command cannot know who is "online",
so it shows what it can know: who is in direct radio range now, when each device was last heard
from (directly or relayed, and through whom), and how old its last position is. Anyone silent past
a threshold you set (2–30 min, default 15) is flagged overdue: a fixed rule, never AI, shown in red
on the roster and the map. Phones share their position only if the responder turns sharing on;
they then check in (`device.checkin`, about 250 bytes signed) at start, every 5 minutes and after
moving 100 m, and reports and messages count as check-ins too. Check-ins stay on the mesh and
never reach the cloud. Roll call (`rollcall.requested`, commander only) asks every device to answer;
phones answer automatically and the roster shows who has not. Responders appear on the map as
labelled squares that fade with age. In demo runs a phone's position comes from where it sits in
RadioSim, so dragging a device moves that person on Command's map, and dragging it out of range
makes it go overdue. The briefing leads with overdue responders: the model gets minutes silent and
last position in metres (no names), and a fixed line above it names exactly who. Try it without
phones: `node tools/radiosim/src/field-sim.ts --id fs-1 --photo fixtures/photos/street-flooded.jpg
--checkin --stay 1800`.

**Need help (SOS).** Holding the phones' NEED HELP button for 2 seconds (so it is not pressed by
accident) raises `sos.raised` with the phone's position and battery, even if routine location
sharing is off: pressing it is consent. SOS events jump the queue on every link, ahead of any
backlog, and unlike check-ins they also go to the cloud, so every route is used. Every other phone
shows a red alert with the distance and direction to the caller and vibrates; Command shows a red
alert on every tab, a large SOS marker on the map and an SOS badge on the roster. A named person
acknowledges it ("I'm on it", which travels back so the caller sees who is coming) and the caller
("I'm OK now") or a named responder ("help reached them") resolves it. The briefing leads with
active calls for help, ahead of overdue responders. Test without phones:
`node tools/radiosim/src/field-sim.ts --id fs-2 --photo fixtures/photos/street-flooded.jpg --sos injured --stay 600`.

**Comments, report-backs and place notes.** Anyone (Command, HQ or the rescuer standing there)
can comment on a report, task, place note, lead or call for help, with an optional photo
(`comment.added`; same on-device pre-send check; person-related comments stay off the cloud).
"Summarise this thread" gives the current state first, every point citing a comment. Tasks have a
kind (check, clear route, deliver, cordon, search, escort, other), and finishing one is a
**report-back**: an outcome (confirmed, cleared, worse, not found, unreachable, done), a note and a
photo, filed as a follow-up report linked to the original; Command can apply it to the original
with one press ("Apply to this report"), which also settles an open-or-blocked conflict, and the
briefing includes what changed on the ground. **Place notes** (`place.pinned`) mark a hazard, a
closed area, a resource, a meeting point, a landing zone or information, with a priority (urgent,
high, normal); a named person or the author marks one "no longer valid". Every app filters them
the same way (`filterPlaces`): by priority, kind, distance (100 m, 500 m, 1 km, any) and
no-longer-valid, most important first, then nearest. Command pins by clicking the map, and its
filters drive both the list and the map; the phones list notes nearest first with distance and
direction, and pin a note where they stand.

**Look.** All three apps use the Field Ledger theme ([spec](docs/design/ledger-theme.md)): ruled
lines, square corners, monospace data and one orange accent, in light and dark (following the
system; Command web also has a header toggle). IBM Plex is bundled with Command web; the phones use
the system fonts.

**Local AI at capture.** Every report entered on a phone or at Command gets one pre-send check
before it is sealed, on-device only (checking a note for personal details by sending it away would
defeat the point): personal details with a suggested redaction, an unusable photo (too dark,
blurred, a recognisable face; Chrome and Android only, since Apple's on-device model is text only),
and whether a report within 300 m in the last 3 hours already says the same thing, in which case
the note can go without its photo. Rules for phone numbers, emails and titled names always run, so a
device with no model still gets those. The model can add a personal-detail finding only by showing a
redaction that replaces spans of the note and nothing else; on Chrome's CPU model it otherwise
flagged clean notes. The person decides: send redacted, keep the wording, mark as about a person
(stays on the phone), or edit. Measured in Chrome with Gemini Nano on the CPU: 9.6 to 12.4 s per
check, one call per report.

**Notes follow the mesh** like photos: a typed note from a device that could not structure it is
structured at the first station with a model (Chrome on-device first), so it can take part in
contradiction checks, briefings and leads.

**Task briefing on the phone.** A task's "Brief me" button summarises the phone's own reports about
that area (the task's cited reports, then others within 400 m): up to three points, each citing a
report, and one caution. On-device first; the cloud only with an uplink. Shown only, never sent.

**Briefing** (Briefing tab) gives the team lead a 30-second summary of the reports this station
holds. It runs on-device first, so it works with the uplink down; with no local model it goes to
the cloud. Every point must cite real reports, person-related reports are only counted, and the
briefing is shown on the station only, never journaled or sent. **Shift handover** writes the same
briefing over only the reports that are new, newly tagged or newly confirmed since a chosen time.

**Replay the run** (top of the map) steps through every event in the order it was recorded on its
device; the queue, map and leads show the incident as it stood after that event, and Play runs it
forward. Because the journal is append-only, this is just the projection of the first N events.
Each report's **Timeline** (in the evidence panel) lists when it happened, was recorded, reached
this station (this session only), was tagged and by which route, was confirmed, was accepted by the
cloud, and which tasks cite it, each with the device whose clock gave the time, since field clocks
are not synchronised. Signature flags during a replay reflect the whole journal.

**After-action record** (bottom of the Briefing tab) exports the run for the debrief: every event
this station holds, still sealed and signed, plus a GeoJSON layer of the reports with who decided
each one (a person, or which AI route) and its signature status. `Map layer only` saves just the
GeoJSON for a GIS tool. Person-related reports and every event about them are left out and only
counted. Anyone can re-check a record offline, trusting nobody: `node tools/verify-export.ts
<run>-after-action.json` re-verifies every hash and signature, checks each map feature against its
event, and lists any device id seen under more than one key. It exits 1 if anything was altered.

**Leads** come from one cloud-only AI Logic call over every general report (person-related reports
are never sent; positions go as metres from the incident centre, not coordinates). A lead must cite
at least two real reports; invented citations are dropped. A named commander accepts or dismisses
each lead and approves any task; tasks travel to the assigned field device over the mesh, and its
acknowledgement comes back the same way.

**Reports that disagree** (top of the Leads tab) come from a fixed rule, not AI, so they appear with
no network: two reports within 150 m where one says the way is open and the other blocked (a
person's confirmation counts first, else the photo tagger's suggestion; untagged notes and
person-related reports never take part). Neither side is assumed right. The card says which came
later only when the gap is at least 10 minutes ("may have been cleared since"), and offers a
verification task that the commander approves. To stage one:

```sh
node tools/radiosim/src/field-sim.ts --id fs-a --photo fixtures/photos/road-blocked-mudslide.jpg \
  --note "Mudslide across Elm" --lat 37.7790 --lon=-122.4170 --access blocked
node tools/radiosim/src/field-sim.ts --id fs-b --photo fixtures/photos/street-flooded.jpg \
  --note "Elm: cars getting through" --lat 37.77945 --lon=-122.4170 --access open
```

```sh
node tools/radiosim/src/field-sim.ts --id field-sim-8 --photo fixtures/photos/street-flooded.jpg \
  --note "Water still rising near the bridge" --confirm --stay 300   # stays on air to receive tasks
```

### Firebase rules and configuration

```sh
npm run test:rules -w infra/firebase     # Firestore rules against the emulator (needs Java)
npx firebase-tools deploy --only firestore:rules,firestore:indexes,remoteconfig
```

Rules in `infra/firebase/firestore.rules`: membership by join code (responder or commander, no role
changes), append-only events and content-addressed photos, envelopes checked for shape and filed
under their own id and incident, and only commanders may approve tasks or decide on leads. Any
signed-in user may create a demo run (`run-` plus 8 characters) and becomes its only commander;
nobody else can join, read or take it over. Other incidents and their join codes are seeded by an
administrator; the codes live in gitignored `.env.local` files, never in the repository.

### Recording the demo

`scripts/demo-take.sh` runs the field side of every beat of the three-minute video the same way
each take: it lines the devices up so the Android phone reaches Command only through the iPhone,
cuts and restores Command's uplink, and files the iPhone note and the Android photo at fixed
positions on the north road (next to the seed report about it), so the cloud correlation has a
real cluster to find. A person drives Command web and talks; Enter advances each beat
(`AUTO=45` runs unattended for rehearsals).

```sh
RADIOSIM_FROM_IOS=ws://<LAN address>:8787 scripts/demo-take.sh
```

On-device photo tagging on the workstation's CPU model took between 10 s and a minute across
rehearsals, so leave room for it in the take, and keep Command web's tab in front. Sourced figures
for the opening are
in [`docs/impact-sources.md`](docs/impact-sources.md).

### Topology view

`http://127.0.0.1:8787/` shows who can hear whom: drag devices in and out of range, click a link to
cut it, isolate a device or cut its uplink, and watch records (orange) and photo bytes (blue) cross
each link.

## RescueMesh in one paragraph

Every device keeps an append-only journal of immutable events, each sealed with a SHA-256 hash of
its canonical JSON. Devices that can reach each other exchange inventories, send records first and
photo bytes afterwards, and acknowledge what they hold. Because the journal is a grow-only set,
sync is idempotent and order-free: replays are harmless and any two devices converge, directly or
through intermediaries. Records relay any number of hops; a photo relays at most three radio hops
from its author (each announcement carries its hop count), so one 4 MB photo cannot flood a large
mesh, and a photo that stops short reaches Command through the cloud instead. RadioSim stands in for
the radio on emulators and simulators; it decides who is in range and drops everything else.

### Signed events

Each device signs the events it authors: ECDSA P-256 over the event's content hash, which already
covers every other field. The key never leaves the device's key store: Android Keystore (StrongBox
or the TEE on a phone; the emulator's keystore is software), the Secure Enclave on an iPhone (a
Keychain software key in the Simulator), and a non-extractable WebCrypto key in Chrome. The
signature carries its public key, so every hop verifies it without a key directory. A relay that
alters an event and recomputes its hash is caught by the next honest device, which drops the event.

A valid signature proves the event was not changed after signing. It does not prove who wrote it.
Command binds keys to device ids on first use, across the whole journal, and flags two cases for a
person to check, never resolving them itself: **Author key conflict** (one device id has used more
than one key, so someone may be posing as that device) and **Signature missing** (an unsigned event
from a device that signs its others). Unsigned events from older clients are still accepted and
labelled as unsigned. To see a conflict, run a simulated device under a real device's id:
`node tools/radiosim/src/field-sim.ts --id <android device id> --photo fixtures/photos/<file> --note "..."`.
Firestore rules accept only the `es256:` signature form or none. P-256 replaces the Ed25519 the
design first named, because it is the curve all three platforms keep in secure hardware.

## Licence

Apache-2.0. See [LICENSE](LICENSE).
