# BeaconGrid: Devpost submission text (draft)

**Tagline:** When the network dies, the nearest device with a model keeps responders working. When it returns, the cloud checks that work.

**Platforms:** Web (Chrome), Android, iOS

**Links**
- Code: https://github.com/spellmansolutions/beacongrid (Apache-2.0)
- Live Command web: https://beacongrid-hybrid.web.app
- Video: https://youtu.be/R7BLr_B4RQg (public, 2:35)

## What it does

BeaconGrid is an offline-first disaster observation system. Field responders file photo
reports and notes on Android and iOS phones. Each report goes into an append-only, signed
journal that spreads phone to phone over a local mesh, so a report reaches the command post
even when a phone has no signal and no model of its own. Command web (Chrome) shows every
report on a map with its evidence, proposes leads when several reports describe the same
problem, and lets a named commander approve tasks that travel back to the field.

AI follows the mesh: whichever nearby device has a model tags the photo, and the suggestion
travels back to the author, who confirms or corrects it. Every AI answer shows which route
produced it (on-device or cloud, and which device).

## How we used Firebase AI Logic

- **Chrome (web):** Firebase AI Logic hybrid inference (`prefer_on_device`) runs Chrome's
  built-in on-device model (Gemini Nano) for photo tagging, offline briefings and pre-send checks, and falls back to cloud
  Gemini when no on-device model is ready. The route badge comes from the response's
  inference source. With Command's uplink cut, Nano in Chrome tagged a photo from an offline
  Android phone that had no model, and the suggestion went back over the mesh.
- **Android:** Firebase AI Logic hybrid model with `OnDeviceConfig` (Gemini Nano status and
  download), routing reported from `inferenceSource`, cloud fallback when Nano is absent.
- **iOS:** Apple Foundation Models structure field notes on device (`@Generable`), and cloud
  Gemini through Firebase AI Logic uses the same session API.
- **Cloud second opinion:** when the uplink returns, cloud Gemini re-checks on-device answers
  and flags disagreements for a person. It also correlates reports into leads and cites the
  evidence for each one.
- **Other Firebase:** App Check enforced (reCAPTCHA Enterprise on web, debug providers on
  emulators), anonymous Auth, Firestore as the cloud copy of the journal (append-only rules,
  commander-only approvals), Remote Config for routing policy, Firebase Hosting.

## Value proposition

In the first hours of a disaster, networks fail just when information matters most. BeaconGrid
keeps the observation loop running with no network at all: capture, AI triage and tasking all
continue on whatever devices are nearby, then reconcile with the cloud without losing or
duplicating anything. Privacy is built in: person-related reports stay on the mesh and never
reach the cloud or cloud AI. AI never changes a report's verification state or dispatches a
task; a named human does.

## Safety boundary

Prototype and decision support only. All incident data is simulated.

## Built with

Firebase AI Logic, Chrome built-in AI (Gemini Nano, Prompt API), Gemini 3.5 Flash-Lite, Apple Foundation
Models, App Check, Firestore, Anonymous Auth, Remote Config, Firebase Hosting, TypeScript,
React, MapLibre, Kotlin / Jetpack Compose, SwiftUI.
