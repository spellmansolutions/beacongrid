import BeaconGridKit
import Foundation
import Network
import Observation
import UIKit

/// The field device: journal, mesh node, RadioSim radio and read model. Capture never waits
/// for a model or a network: a report is journaled first, then structured, then shared.
@MainActor
@Observable
final class FieldModel {
  /// Used until RadioSim announces the demo run Command started.
  static let defaultIncidentId = "demo-quake-001"

  struct LogLine: Identifiable {
    let id = UUID()
    let at = Date()
    let text: String
  }

  enum AIState: Equatable {
    case working
    case waiting(String)
    case failed(String)
  }

  let deviceId: String
  let label: String
  private(set) var incidentId: String
  private(set) var radio: RadioSimTransport.Status = .closed
  private(set) var peers: [PeerInfo] = []
  private(set) var simUplink = false
  private(set) var networkUp = true
  private(set) var modelAvailability: ModelAvailability = FieldAI.availability()
  private(set) var view = IncidentView()
  private(set) var acks: [String: [String]] = [:]
  private(set) var blobs: Set<String> = []
  private(set) var aiState: [String: AIState] = [:]
  private(set) var log: [LogLine] = []
  /// Other devices seen in the journal or in radio range: the "To" choices for a message.
  private(set) var knownDevices: [String] = []
  /// Ticks every 10 s so broadcasts drop off when they expire.
  private(set) var clock = Date()
  /// "Read up to" for this incident's chat (UserDefaults, per incident). Empty: nothing read yet.
  private(set) var chatReadAt = ""

  /// The name this phone gives itself (device.named), saved across launches and demo runs.
  private(set) var deviceName: String

  /// Opt-in location sharing (UserDefaults, off by default). While on, the phone checks in with
  /// its position over the mesh: at start, every few minutes and after moving.
  private(set) var sharingLocation: Bool
  /// Where RadioSim has placed this device (metres), once it has said.
  private(set) var simPosition: SimPosition?
  /// When this phone last checked in while sharing, and where it was then.
  private(set) var lastCheckin: (at: Date, position: SimPosition?)?
  /// The phone's (simulated) location from its RadioSim position, when known.
  var currentLocation: MessageLocation? { simPosition.map { simLocation($0.x, $0.y) } }

  var radioSimURL: String {
    didSet { UserDefaults.standard.set(radioSimURL, forKey: "radioSimURL") }
  }

  /// RadioSim's simulated uplink when connected to it; the real network otherwise.
  var uplink: Bool { radio == .open ? simUplink && networkUp : networkUp }

  private var store: FileStore!
  private var node: MeshNode!
  private let signer = DeviceKey.signer()
  /// Where this device's event-signing key lives, or "none" if events go out unsigned.
  var keyProtection: String { signer == nil ? "none" : DeviceKey.protection }
  private var transport: RadioSimTransport?
  private let pathMonitor = NWPathMonitor()
  private var refreshQueued = false
  private var monitoring = false
  private var autoReported = false
  private var autoMessaged = false
  /** Set once RadioSim has said which demo run is live, so a scripted report lands in it. */
  private var runKnown = false
  /// True while moving to another demo run's journal: check-ins wait for the new one.
  private var switching = false
  /// Roll calls being answered right now, so one is never answered twice.
  private var answeringRollCalls: Set<String> = []
  /// Other devices' calls for help this phone has already buzzed for.
  private var alertedSos: Set<String> = []
  /// True while an SOS is being journaled, so a second press cannot raise a second one.
  private var raisingSos = false
  /// Open after this phone raises an SOS: optional reasons and a short note for the team.
  var sosDetailsOpen = false

  init() {
    let defaults = UserDefaults.standard
    if let id = defaults.string(forKey: "deviceId") {
      deviceId = id
    } else {
      deviceId = "ios-" + String(UUID().uuidString.prefix(4)).lowercased()
      defaults.set(deviceId, forKey: "deviceId")
    }
    label = "iPhone field (\(deviceId))"
    incidentId = defaults.string(forKey: "incidentId") ?? Self.defaultIncidentId
    radioSimURL =
      ProcessInfo.processInfo.environment["BEACONGRID_RADIOSIM_URL"] ?? defaults.string(forKey: "radioSimURL") ?? "ws://127.0.0.1:8787"
    deviceName = defaults.string(forKey: "deviceName") ?? ""
    sharingLocation = defaults.bool(forKey: "shareLocation")
    UIDevice.current.isBatteryMonitoringEnabled = true
    #if DEBUG
      // Test hook for scripted Simulator runs: turn location sharing on at launch (it persists).
      if ProcessInfo.processInfo.environment["BEACONGRID_SHARE"] == "1" {
        sharingLocation = true
        defaults.set(true, forKey: "shareLocation")
      }
      // Test hook for scripted Simulator runs: name this phone at launch (published once the node is up).
      if let name = ProcessInfo.processInfo.environment["BEACONGRID_DEVICENAME"] {
        deviceName = cleanDeviceName(name)
        defaults.set(deviceName, forKey: "deviceName")
      }
    #endif
  }

  /// One journal per incident: a new demo run starts empty, earlier runs stay on the phone.
  var journalDirectory: URL {
    URL.applicationSupportDirectory.appending(path: "journal/\(incidentId)")
  }

  func start() async {
    do {
      store = try FileStore(directory: journalDirectory)
    } catch {
      say("Journal could not be opened: \(error.localizedDescription)")
      return
    }
    makeNode()
    loadChatReadAt()
    await refresh()
    if !monitoring {
      monitoring = true
      pathMonitor.pathUpdateHandler = { [weak self] path in
        Task { @MainActor in self?.networkUp = path.status == .satisfied }
      }
      pathMonitor.start(queue: .main)
      Task { await self.retryLoop() }
    }
    connectRadio()
    say("Journal opened: \(view.observations.count) reports on this phone")
    await publishSavedName()
    say(modelAvailability.text)
    FieldAI.prewarm()
    lastCheckin = nil
    Task { await startCheckIn() }
    #if DEBUG
      // Test hook for scripted Simulator runs (simctl cannot tap): file one report at launch.
      let env = ProcessInfo.processInfo.environment
      if let note = env["BEACONGRID_AUTOREPORT"], !autoReported {
        autoReported = true
        // File it in the run RadioSim is on, not the one this phone last used (up to 10 s).
        for _ in 0..<40 where !runKnown { try? await Task.sleep(for: .milliseconds(250)) }
        let photo = env["BEACONGRID_AUTOREPORT_PHOTO"].flatMap { try? Data(contentsOf: URL(fileURLWithPath: $0)) }
        let at = env["BEACONGRID_AUTOREPORT_LAT"].flatMap(Double.init).flatMap { lat in env["BEACONGRID_AUTOREPORT_LON"].flatMap(Double.init).map { (lat: lat, lon: $0) } }
        // No taps in a scripted run: check, log, apply a redaction if personal details were found.
        let place = at ?? newReportLocation()
        let check = await preSendCheck(note: note, at: place)
        var send = note
        if let p = check.personal {
          send = p.redacted
          say("Scripted run: sending the redacted note")
        }
        await saveReport(note: send, personRelated: env["BEACONGRID_AUTOREPORT_PERSON"] == "1", photo: photo, at: place)
      }
      // Same for one chat message to everyone, after the run is known.
      if let text = env["BEACONGRID_AUTOMESSAGE"], !autoMessaged {
        autoMessaged = true
        for _ in 0..<40 where !runKnown { try? await Task.sleep(for: .milliseconds(250)) }
        let check = await checkMessage(text)
        var send = text
        if let p = check.personal {
          send = p.redacted
          say("Scripted run: sending the redacted message")
        }
        await postMessage(text: send, to: nil, photo: nil, personRelated: false, replyTo: nil)
      }
      autoAcknowledge = env["BEACONGRID_AUTOACK"] == "1"
      // Scripted runs: call for help once the run and this phone's position are known.
      if let list = env["BEACONGRID_SOS"], !autoSosRaised {
        autoSosRaised = true
        for _ in 0..<40 where !runKnown { try? await Task.sleep(for: .milliseconds(250)) }
        for _ in 0..<40 where simPosition == nil { try? await Task.sleep(for: .milliseconds(250)) }
        let reasons = list.split(separator: ",").compactMap { SosReason(rawValue: $0.trimmingCharacters(in: .whitespaces).lowercased()) }
        await raiseSos(reasons: reasons, openDetails: false)
      }
      // Scripted runs: brief the first task once one arrives, and write the result where a
      // script can read it (Documents/autobrief.txt in the app container).
      if env["BEACONGRID_AUTOBRIEF"] == "1" {
        Task {
          for _ in 0..<60 where myTasks.isEmpty { try? await Task.sleep(for: .milliseconds(500)) }
          guard let task = myTasks.first else { return }
          var out = "task: \(task.description)\n"
          do {
            let r = try await briefTask(task)
            out += "route: \(r.result.route)\n"
            for p in r.result.brief.points { out += "- \(p.text) [report \(p.report)]\n" }
            out += "caution: \(r.result.brief.caution)\n"
          } catch {
            out += "error: \(error.localizedDescription)\n"
          }
          say("Scripted brief: \(out.replacingOccurrences(of: "\n", with: " | "))")
          try? out.write(to: URL.documentsDirectory.appending(path: "autobrief.txt"), atomically: true, encoding: .utf8)
        }
      }
    #endif
  }

  #if DEBUG
    /// Scripted runs: acknowledge tasks for this device as they arrive.
    private var autoAcknowledge = false
    private var autoSosRaised = false
  #endif

  private func autoAckIfScripted() async {
    #if DEBUG
      guard autoAcknowledge else { return }
      for t in myTasks where t.status == "open" { await setTask(t, status: "acknowledged") }
    #endif
  }

  private func makeNode() {
    node = MeshNode(
      deviceId: deviceId, incidentId: incidentId, role: .responder,
      caps: modelAvailability.isAvailable ? .text : .none, store: store, signer: signer)
    Task {
      await node.on { [weak self] e in
        Task { @MainActor in self?.handle(e) }
      }
    }
  }

  func connectRadio() {
    transport?.close()
    guard let url = URL(string: radioSimURL) else { return }
    let t = RadioSimTransport(
      node: node, url: url, label: label, platform: "ios", startOnline: false,
      onStatus: { [weak self] s in Task { @MainActor in self?.radioStatus(s) } },
      onEnv: { [weak self] on, run in Task { @MainActor in self?.env(on, run: run) } },
      onPosition: { [weak self] p in Task { @MainActor in self?.moved(to: p) } })
    transport = t
    t.start()
  }

  private func radioStatus(_ s: RadioSimTransport.Status) {
    if s != radio, s != .connecting { say(s == .open ? "Mesh radio on (RadioSim)" : "Mesh radio off") }
    radio = s
    if s != .open { peers = [] }
  }

  private func env(_ on: Bool, run: String?) {
    if let run, run != incidentId {
      switching = true
      Task {
        await switchIncident(run)
        runKnown = true
      }
    } else {
      runKnown = true
    }
    if on != simUplink { say(on ? "Uplink restored (RadioSim)" : "Uplink cut (RadioSim)") }
    simUplink = on
    if on { Task { await retryUntagged() } }
  }

  private func handle(_ e: MeshEvent) {
    switch e {
    case .event(let env, let from):
      if let from {
        say("Received \(env.eventType) from \(from)")
        if env.eventType == "ai.suggestion", env.payload["inferredForDeviceId"]?.string == deviceId {
          say("A peer (\(label(env.authorDeviceId))) tagged your photo: \(env.payload["route"]?.string ?? "")")
        }
        if env.eventType == "task.created" { say("New task approved by \(env.payload["approvedBy"]?.string ?? "?")") }
        if env.eventType == "rollcall.requested", env.authorDeviceId != deviceId, let id = env.payload["rollCallId"]?.string {
          Task { await answerRollCall(id) }
        }
        if env.eventType == "sos.raised", env.authorDeviceId != deviceId {
          say("SOS: \(label(env.authorDeviceId)) needs help")
        }
        if env.eventType == "broadcast.issued" {
          say("\(env.payload["priority"]?.string == "urgent" ? "Urgent broadcast" : "Broadcast") from \(env.payload["issuedBy"]?.string ?? "?")")
        }
      }
      queueRefresh()
    case .blob, .ack: queueRefresh()
    case .peers(let p):
      peers = p.filter(\.compatible)
      queueRefresh()
    case .rejected(let reason, let from): say("Rejected data from \(from): \(reason)")
    }
  }

  private func queueRefresh() {
    guard !refreshQueued else { return }
    refreshQueued = true
    Task {
      try? await Task.sleep(for: .milliseconds(80))
      refreshQueued = false
      await refresh()
    }
  }

  private func refresh() async {
    let events = await store.allEvents()
    var a: [String: [String]] = [:]
    for e in events { a[e.eventId] = await store.getAcks(e.eventId) }
    view = projectIncident(events)
    acks = a
    let seen = Set(events.map(\.authorDeviceId) + peers.map(\.deviceId))
    knownDevices = seen.filter { $0 != deviceId && !$0.hasPrefix("seed-") }.sorted()
    blobs = Set(await store.listBlobs().map(\.hash))
    alertNewSos()
    await autoAckIfScripted()
  }

  func say(_ text: String) {
    #if DEBUG
      print("[activity] \(text)")  // scripted Simulator runs read this with `simctl launch --stdout`
    #endif
    log.insert(LogLine(text: text), at: 0)
    if log.count > 100 { log.removeLast() }
  }

  // MARK: capture

  /// Where a new report is (demo: a random spot near the simulated incident centre, flagged as
  /// simulated everywhere). Chosen before the pre-send check so nearby reports are relative to it.
  func newReportLocation() -> (lat: Double, lon: Double) {
    // The RadioSim position when RadioSim has given one.
    if let loc = currentLocation { return (loc.lat, loc.lon) }
    return (37.7749 + Double.random(in: -0.004...0.004), -122.4194 + Double.random(in: -0.004...0.004))
  }

  private func geoPoint(_ at: (lat: Double, lon: Double)) -> GeoPoint {
    GeoPoint(latE7: Int64(at.lat * 1e7), lonE7: Int64(at.lon * 1e7))
  }

  /// Pre-send check before a report is sealed: on this phone's model or by rules, never the cloud.
  func preSendCheck(note: String, at: (lat: Double, lon: Double)) async -> PreSendResult {
    let trimmed = note.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return rulesOnlyPreSend("") }
    let nearby = nearbyReports(Array(view.observations.values), at: geoPoint(at), now: Date())
    let started = Date()
    let (r, modelError) = await FieldAI.preSendCheck(note: trimmed, nearby: nearby)
    if let modelError { say("Pre-send check: on-device model failed (\(modelError)); rules only") }
    let by = r.checkedBy == .model ? "on this iPhone (Apple on-device model)" : "by rules only"
    var found: [String] = []
    if let p = r.personal { found.append("personal details (\(p.kinds.map { $0.rawValue.replacingOccurrences(of: "_", with: " ") }.joined(separator: ", ")))") }
    if let d = r.sameAs { found.append("same as nearby report \(d.n) (\(d.metres) m, \(d.minutesAgo) min ago)") }
    let ms = Int(Date().timeIntervalSince(started) * 1000)
    say("Pre-send check \(by) in \(ms) ms: " + (found.isEmpty ? "nothing found" : found.joined(separator: "; ")))
    return r
  }

  /// A short brief for a task from this phone's journal. Shown only: never journaled or sent.
  func briefTask(_ task: FieldTask) async throws -> (result: TaskBriefResult, reports: [TaskBriefReport]) {
    let input = taskBriefInput(task: task, observations: view.observations, now: Date())
    let allowCloud = view.tasks[task.taskId]?.cloudRestricted == false
    let r = try await FieldAI.taskBrief(task: task.description, input: input, uplink: uplink && allowCloud)
    say("Task brief made \(r.route == "ON_DEVICE" ? "on this phone" : "in the cloud") from \(input.reports.count) reports")
    return (r, input.reports)
  }

  /// Journal first, then try to structure. A saved report is never lost to a model or network failure.
  /// `at` pins the simulated location (scripted takes); otherwise a random spot near the incident centre.
  func saveReport(note: String, personRelated: Bool, photo: Data?, at: (lat: Double, lon: Double)? = nil) async {
    guard let id = await journalReport(note: note, personRelated: personRelated, photo: photo, at: at) else { return }
    if !note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { await structure(id) }
  }

  /// Seal an observation.created in the journal; returns its id. A report-back carries the report it
  /// follows up (`followsUp`) and the task (`taskId`).
  private func journalReport(
    note: String, personRelated: Bool, photo: Data?, at: (lat: Double, lon: Double)?, followsUp: String? = nil, taskId: String? = nil
  ) async -> String? {
    let trimmed = note.trimmingCharacters(in: .whitespacesAndNewlines)
    var evidence: [JSONValue] = []
    do {
      if let photo {
        let meta = try await node.addBlob(mime: "image/jpeg", data: photo)
        evidence.append(.string(meta.hash))
      }
      let observationId = "obs-" + String(ulid().suffix(10)).lowercased()
      // Demo location near the simulated incident centre; flagged as simulated everywhere.
      let (lat, lon) = at ?? newReportLocation()
      var payload: [String: JSONValue] = [
        "observationId": .string(observationId),
        "kind": .string(photo == nil ? "note" : "photo"),
        "humanStatement": .string(String(trimmed.prefix(280))),
        "privacyClass": .string(personRelated ? "person_related" : "general"),
        "location": ["latE7": .int(Int64(lat * 1e7)), "lonE7": .int(Int64(lon * 1e7)), "accuracyM": 15, "simulated": true],
        "evidenceHashes": .array(evidence),
      ]
      if let followsUp { payload["followsUp"] = .string(followsUp) }
      if let taskId { payload["taskId"] = .string(taskId) }
      try await node.append("observation.created", payload)
      say(photo == nil ? "Note saved to the journal" : "Photo report saved; a peer with an image model can tag the photo")
      await refresh()
      return observationId
    } catch {
      say("Could not save: \(error.localizedDescription)")
      return nil
    }
  }

  /// Report back on a task: a follow-up report linked to the task's first cited report, then
  /// task.status done (or unable, when unreachable) with the outcome and the report's id.
  func reportBack(
    _ task: FieldTask, outcome: TaskOutcome, note: String, photo: Data?, personRelated: Bool, at: (lat: Double, lon: Double)
  ) async {
    let trimmed = String(note.trimmingCharacters(in: .whitespacesAndNewlines).prefix(280))
    let statement = "Report-back (\(outcome.label))" + (trimmed.isEmpty ? "" : ": \(trimmed)")
    guard
      let obsId = await journalReport(
        note: statement, personRelated: personRelated, photo: photo, at: at, followsUp: task.observationIds.first, taskId: task.taskId)
    else { return }
    do {
      try await node.append(
        "task.status",
        [
          "taskId": .string(task.taskId), "status": .string(outcome.taskStatus), "outcome": .string(outcome.rawValue),
          "note": .string(trimmed), "reportObservationId": .string(obsId),
        ])
      say("Reported back on the task: \(outcome.label)")
    } catch {
      say("Could not update the task: \(error.localizedDescription)")
    }
    await refresh()
    await structure(obsId)
  }

  func structure(_ observationId: String) async {
    guard let obs = view.observations[observationId], obs.confirmed == nil else { return }
    aiState[observationId] = .working
    do {
      let r = try await FieldAI.structure(note: obs.humanStatement, personRelated: obs.privacyClass == "person_related" || obs.cloudRestricted, uplink: uplink)
      var payload: [String: JSONValue] = [
        "observationId": .string(observationId), "purpose": "capture_tags", "route": .string(r.route), "model": .string(r.model),
        "promptVersion": .string(r.promptVersion), "latencyMs": .int(Int64(r.latencyMs)), "inferredForDeviceId": .string(obs.authorDeviceId),
        "output": r.output.json,
      ]
      if !r.repairs.isEmpty { payload["repairs"] = .array(r.repairs.map(JSONValue.string)) }
      try await node.append("ai.suggestion", payload)
      aiState[observationId] = nil
      say("Structured \(r.route == "ON_DEVICE" ? "on this phone" : "in the cloud") in \(r.latencyMs) ms")
    } catch let e as NoRoute {
      aiState[observationId] = .waiting(e.localizedDescription)
    } catch {
      aiState[observationId] = .failed(error.localizedDescription)
      say("AI failed: \(error.localizedDescription)")
    }
    await refresh()
  }

  /// Notes that waited for an uplink or a model are retried when either arrives.
  private func retryUntagged() async {
    for obs in view.observations.values where obs.authorDeviceId == deviceId && obs.confirmed == nil && obs.suggestions.isEmpty {
      if case .waiting = aiState[obs.observationId] ?? .waiting("") { await structure(obs.observationId) }
    }
  }

  private func retryLoop() async {
    while true {
      try? await Task.sleep(for: .seconds(10))
      clock = Date()
      if sharingLocation, !switching, let last = lastCheckin, Date().timeIntervalSince(last.at) * 1000 >= checkinIntervalMs {
        await checkIn("interval")
      }
      let now = FieldAI.availability()
      if now != modelAvailability {
        modelAvailability = now
        say(now.text)
        await retryUntagged()
      }
    }
  }

  func confirm(_ obs: FieldObservation, output: AIOutput, disposition: String) async {
    _ = try? await node.append(
      "observation.confirmed",
      [
        "observationId": .string(obs.observationId), "disposition": .string(disposition),
        "confirmed": [
          "category": .string(output.category), "tags": .array(output.tags.map(JSONValue.string)),
          "accessState": .string(output.accessState), "summary": .string(output.summary),
        ],
      ])
    say("Report confirmed (\(disposition))")
    await refresh()
  }

  func setTask(_ task: FieldTask, status: String) async {
    _ = try? await node.append("task.status", ["taskId": .string(task.taskId), "status": .string(status)])
    say("Task marked \(status.replacingOccurrences(of: "_", with: " "))")
    await refresh()
  }

  /// Command started a new demo run (announced by RadioSim): move to that incident's journal.
  private func switchIncident(_ run: String) async {
    defer { switching = false }
    guard run != incidentId, run.range(of: "^[a-z0-9-]{3,40}$", options: .regularExpression) != nil else { return }
    transport?.close()
    incidentId = run
    UserDefaults.standard.set(run, forKey: "incidentId")
    do {
      store = try FileStore(directory: journalDirectory)
    } catch {
      say("Journal could not be opened: \(error.localizedDescription)")
      return
    }
    aiState = [:]
    makeNode()
    loadChatReadAt()
    await refresh()
    connectRadio()
    say("Joined demo run \(run)")
    // A new run's journal starts empty: tell the team this phone's name again.
    await publishSavedName()
    lastCheckin = nil
    if sharingLocation { await checkIn("start") }
  }

  func reset() async {
    transport?.close()
    try? FileStore.wipe(directory: journalDirectory)
    aiState = [:]
    await start()
  }

  // MARK: device name

  /// "Sam · team B (android-38c6)" if that device has named itself, else the id alone.
  func label(_ id: String) -> String { deviceLabel(view, id) }

  /// The name this incident's journal holds for this phone (empty if none).
  var publishedName: String { view.deviceNames[deviceId]?.name ?? "" }

  /// For the header: "name · id" once named, else the id.
  var headerId: String {
    let n = publishedName.isEmpty ? deviceName : publishedName
    return n.isEmpty ? deviceId : "\(n) · \(deviceId)"
  }

  /// Save the name on this phone and journal device.named when it differs from the journal's.
  func saveDeviceName(_ raw: String) async {
    deviceName = cleanDeviceName(raw)
    UserDefaults.standard.set(deviceName, forKey: "deviceName")
    await publishSavedName()
  }

  private func publishSavedName() async {
    guard node != nil, store != nil else { return }
    await refresh()
    guard deviceName != publishedName else { return }
    do {
      try await node.append("device.named", ["name": .string(deviceName)])
      say(deviceName.isEmpty ? "Name cleared" : "Name shown to the team: \(deviceName)")
      await refresh()
    } catch {
      say("Could not save the name: \(error.localizedDescription)")
    }
  }

  // MARK: location sharing and check-ins

  /// Turn sharing on (checks in with the position) or off (one last check-in without one).
  func setSharing(_ on: Bool) async {
    guard on != sharingLocation else { return }
    sharingLocation = on
    UserDefaults.standard.set(on, forKey: "shareLocation")
    if on {
      say("Location sharing on: your position goes to the team over the mesh")
      await checkIn("start")
    } else {
      await checkIn("sharing_off")
      lastCheckin = nil
      say("Location sharing off")
    }
  }

  /// The launch check-in: once RadioSim has said which run is live (up to 10 s) and, briefly,
  /// where this device is, so it lands in the right journal with a position.
  private func startCheckIn() async {
    for _ in 0..<40 where !runKnown { try? await Task.sleep(for: .milliseconds(250)) }
    for _ in 0..<12 where simPosition == nil { try? await Task.sleep(for: .milliseconds(250)) }
    // A run switch may have checked in already.
    guard sharingLocation, lastCheckin == nil, !switching else { return }
    await checkIn("start")
  }

  /// RadioSim moved this device (or said where it is): check in after moving CHECKIN_MOVE_M.
  private func moved(to p: SimPosition) {
    simPosition = p
    guard sharingLocation, runKnown, !switching, let last = lastCheckin else { return }
    if let from = last.position, from.distance(to: p) < checkinMoveM { return }
    Task { await checkIn("moved") }
  }

  /// Battery percent from UIDevice; nil when unknown (the Simulator reports -1).
  private var batteryPercent: Int? {
    let level = UIDevice.current.batteryLevel
    return level < 0 ? nil : min(100, max(0, Int((level * 100).rounded())))
  }

  /// Journal a device.checkin. It carries the position only while sharing; one without a
  /// location tells the team sharing is off.
  func checkIn(_ reason: String, rollCallId: String? = nil) async {
    guard node != nil else { return }
    var payload: [String: JSONValue] = ["reason": .string(reason)]
    let loc = sharingLocation ? currentLocation : nil
    if let loc { payload["location"] = loc.json }
    if let b = batteryPercent { payload["battery"] = .int(Int64(b)) }
    if let rollCallId { payload["rollCallId"] = .string(rollCallId) }
    // Recorded before the append so a burst of moves checks in once.
    if sharingLocation { lastCheckin = (Date(), simPosition) }
    do {
      try await node.append("device.checkin", payload)
      say("Checked in (\(reason.replacingOccurrences(of: "_", with: " ")))" + (loc.map { _ in " with your position" } ?? " without a position"))
      await refresh()
    } catch {
      say("Could not check in: \(error.localizedDescription)")
    }
  }

  /// Answer a roll call from another device once per journal; the position goes only if sharing.
  private func answerRollCall(_ id: String) async {
    guard !answeringRollCalls.contains(id) else { return }
    answeringRollCalls.insert(id)
    defer { answeringRollCalls.remove(id) }
    await refresh()
    guard let rc = view.rollCalls[id], rc.answers[deviceId] == nil else { return }
    await checkIn("rollcall", rollCallId: id)
    say("Answered roll call from \(rc.issuedBy)")
  }

  var latestRollCallView: RollCall? { latestRollCall(view) }

  // MARK: calls for help (SOS)

  /// This phone's unresolved call for help, if any.
  var mySos: SosView? { view.activeSos.first { $0.deviceId == deviceId } }

  /// Other devices' unresolved calls for help, newest first.
  var othersSos: [SosView] { view.activeSos.filter { $0.deviceId != deviceId } }

  /// The name a helper signs with: the saved name, else this phone's id.
  var signingName: String { deviceName.isEmpty ? deviceId : deviceName }

  /// Call for help. Pressing the button is consent: the SOS carries this phone's RadioSim position
  /// even while routine sharing is off (without turning sharing on). Never raises a second one.
  func raiseSos(reasons: [SosReason] = [], openDetails: Bool = true) async {
    guard node != nil, mySos == nil, !raisingSos else {
      if openDetails { sosDetailsOpen = true }
      return
    }
    raisingSos = true
    defer { raisingSos = false }
    var payload: [String: JSONValue] = [
      "sosId": .string("sos-" + String(ulid().suffix(10)).lowercased()),
      "reasons": .array(reasons.map { .string($0.rawValue) }),
    ]
    if let loc = currentLocation { payload["location"] = loc.json }
    if let b = batteryPercent { payload["battery"] = .int(Int64(b)) }
    do {
      try await node.append("sos.raised", payload)
      UINotificationFeedbackGenerator().notificationOccurred(.success)
      say("SOS raised: your call for help goes ahead of everything else on the mesh" + (currentLocation == nil ? " (position unknown)" : " with your position"))
      await refresh()
      if openDetails { sosDetailsOpen = true }
    } catch {
      say("Could not raise the SOS: \(error.localizedDescription)")
    }
  }

  /// Optional details after the SOS: a message to everyone that mentions it (not a second SOS).
  func sendSosDetails(reasons: [SosReason], note: String) async {
    let trimmed = String(note.trimmingCharacters(in: .whitespacesAndNewlines).prefix(140))
    guard !reasons.isEmpty || !trimmed.isEmpty else { return }
    var parts: [String] = []
    if !reasons.isEmpty { parts.append(reasons.map(\.rawValue).joined(separator: ", ")) }
    if !trimmed.isEmpty { parts.append(trimmed) }
    await postMessage(text: "SOS: I need help. " + parts.joined(separator: ". "), to: nil, photo: nil, personRelated: true, replyTo: nil)
  }

  /// "I'm on my way": at most one per device, signed with this phone's name.
  func acknowledgeSos(_ s: SosView) async {
    guard !hasAcknowledged(s) else { return }
    do {
      try await node.append("sos.acknowledged", ["sosId": .string(s.sosId), "by": .string(signingName)])
      say("Told \(label(s.deviceId)) you are on your way")
      await refresh()
    } catch {
      say("Could not acknowledge the SOS: \(error.localizedDescription)")
    }
  }

  func hasAcknowledged(_ s: SosView) -> Bool { s.acks.contains { $0.deviceId == deviceId } }

  /// The caller's "I'm OK now", or a named helper's "Help reached them".
  func resolveSos(_ s: SosView) async {
    var payload: [String: JSONValue] = ["sosId": .string(s.sosId)]
    if s.deviceId != deviceId { payload["by"] = .string(signingName) }
    do {
      try await node.append("sos.resolved", payload)
      say(s.deviceId == deviceId ? "SOS closed: you are OK" : "SOS closed: help reached \(label(s.deviceId))")
      await refresh()
    } catch {
      say("Could not close the SOS: \(error.localizedDescription)")
    }
  }

  /// Where this phone's SOS has got to: THIS PHONE ONLY, HELD BY N PEERS or IN THE CLOUD.
  func sosDelivery(_ s: SosView) -> String {
    if view.cloudAccepted.contains(s.eventId) { return "IN THE CLOUD" }
    let n = acks[s.eventId]?.count ?? 0
    return n > 0 ? "HELD BY \(n) PEER\(n > 1 ? "S" : "")" : "THIS PHONE ONLY"
  }

  /// "120 m NE" from this phone to the caller, or "position unknown".
  func sosDirection(_ s: SosView) -> String {
    guard let here = currentLocation, let there = s.location else { return "position unknown" }
    return distanceAndDirection(from: here, to: there)
  }

  /// Whole minutes since the SOS (on this phone's clock, ticking every 10 s).
  func sosMinutesAgo(_ s: SosView) -> Int {
    guard let at = parseTimestamp(s.at) else { return 0 }
    return max(0, Int(clock.timeIntervalSince(at) / 60))
  }

  /// A haptic (and a VoiceOver announcement) the first time another device's call for help shows.
  private func alertNewSos() {
    let fresh = othersSos.filter { !alertedSos.contains($0.sosId) }
    guard !fresh.isEmpty else { return }
    alertedSos.formUnion(fresh.map(\.sosId))
    UINotificationFeedbackGenerator().notificationOccurred(.error)
    UIAccessibility.post(notification: .announcement, argument: "SOS. \(label(fresh[0].deviceId)) needs help, \(sosDirection(fresh[0]))")
  }

  // MARK: chat

  /// Pre-send check for a chat message: the same on-device check as reports (Apple's on-device
  /// model when available, else rules only; never the cloud), with no nearby reports.
  func checkMessage(_ text: String) async -> PreSendResult {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return rulesOnlyPreSend("") }
    let started = Date()
    let (r, modelError) = await FieldAI.preSendCheck(note: trimmed, nearby: [])
    if let modelError { say("Message check: on-device model failed (\(modelError)); rules only") }
    let by = r.checkedBy == .model ? "on this iPhone (Apple on-device model)" : "by rules only"
    let ms = Int(Date().timeIntervalSince(started) * 1000)
    let found = r.personal.map { p in "personal details (\(p.kinds.map { $0.rawValue.replacingOccurrences(of: "_", with: " ") }.joined(separator: ", ")))" }
    say("Message check \(by) in \(ms) ms: \(found ?? "nothing found")")
    return r
  }

  /// Journal a chat message. It travels the mesh like a report: signed, relayed hop by hop and
  /// uploaded by a gateway (person-related ones stay off the cloud). `to` nil = everyone.
  /// Addressed, not private: every device that relays it can read it.
  func postMessage(text: String, to: String?, photo: Data?, personRelated: Bool, replyTo: String?) async {
    let trimmed = String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(500))
    guard !trimmed.isEmpty || photo != nil else { return }
    do {
      var evidence: [JSONValue] = []
      if let photo {
        let meta = try await node.addBlob(mime: "image/jpeg", data: photo)
        evidence.append(.string(meta.hash))
      }
      // The phone's (simulated) location, as for reports.
      let (lat, lon) = newReportLocation()
      var payload: [String: JSONValue] = [
        "messageId": .string("msg-" + String(ulid().suffix(10)).lowercased()),
        "to": .string(to ?? "all"),
        "text": .string(trimmed),
        "privacyClass": .string(personRelated ? "person_related" : "general"),
        "location": ["latE7": .int(Int64(lat * 1e7)), "lonE7": .int(Int64(lon * 1e7)), "accuracyM": 15, "simulated": true],
        "evidenceHashes": .array(evidence),
      ]
      if let replyTo { payload["replyTo"] = .string(replyTo) }
      if !deviceName.isEmpty { payload["authorLabel"] = .string(String(deviceName.prefix(40))) }
      try await node.append("message.posted", payload)
      say("Message to \(to.map(label) ?? "everyone") saved; it travels the mesh like a report")
      await refresh()
    } catch {
      say("Could not send the message: \(error.localizedDescription)")
    }
  }

  private var chatReadKey: String { "chatReadAt.\(incidentId)" }

  private func loadChatReadAt() {
    chatReadAt = UserDefaults.standard.string(forKey: chatReadKey) ?? ""
  }

  func markChatRead() {
    chatReadAt = isoTimestamp(Date())
    UserDefaults.standard.set(chatReadAt, forKey: chatReadKey)
  }

  var unreadCount: Int { unreadMessages(view, deviceId: deviceId, readAt: chatReadAt) }

  var activeBroadcastList: [FieldBroadcast] { activeBroadcasts(view, now: clock) }

  /// "What did I miss" since the last look (or the last hour): shown only, never journaled.
  /// Marks the chat read when it succeeds.
  func catchUp() async throws -> CatchUpResult {
    let since = chatReadAt.isEmpty ? isoTimestamp(Date().addingTimeInterval(-3600)) : chatReadAt
    let input = catchUpInput(
      messages: Array(view.messages.values), broadcasts: Array(view.broadcasts.values), since: since, stationId: deviceId, now: Date())
    let r = try await FieldAI.catchUp(input, uplink: uplink)
    say("Chat catch-up over \(r.items.count) items \(r.route == "ON_DEVICE" ? "on this phone" : "in the cloud") in \(r.latencyMs) ms")
    markChatRead()
    return r
  }

  func messageDelivery(_ m: FieldMessage) -> String {
    if view.cloudAccepted.contains(m.eventId) { return "IN THE CLOUD" }
    guard m.authorDeviceId == deviceId else { return "RECEIVED OVER THE MESH" }
    let n = acks[m.eventId]?.count ?? 0
    return n > 0 ? "HELD BY \(n) PEER\(n > 1 ? "S" : "")" : "THIS PHONE ONLY"
  }

  // MARK: comments

  /// Journal a comment on a report, task, place note or SOS call. It travels the mesh like a
  /// message; person-related ones stay off the cloud.
  func addComment(_ type: CommentTargetType, _ targetId: String, text: String, photo: Data?, personRelated: Bool) async {
    let trimmed = String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(500))
    guard !trimmed.isEmpty || photo != nil else { return }
    do {
      var evidence: [JSONValue] = []
      if let photo {
        let meta = try await node.addBlob(mime: "image/jpeg", data: photo)
        evidence.append(.string(meta.hash))
      }
      var payload: [String: JSONValue] = [
        "commentId": .string("cmt-" + String(ulid().suffix(10)).lowercased()),
        "target": ["type": .string(type.rawValue), "id": .string(targetId)],
        "text": .string(trimmed),
        "privacyClass": .string(personRelated ? "person_related" : "general"),
        "evidenceHashes": .array(evidence),
      ]
      if !deviceName.isEmpty { payload["authorLabel"] = .string(String(deviceName.prefix(40))) }
      try await node.append("comment.added", payload)
      say("Comment saved; it travels the mesh like a message")
      await refresh()
    } catch {
      say("Could not save the comment: \(error.localizedDescription)")
    }
  }

  func comments(_ type: CommentTargetType, _ id: String) -> [CommentView] { view.thread(type, id) }

  // MARK: place notes

  /// Place-note filters, saved on this phone (UserDefaults).
  var placePriorities: Set<PlacePriority> = Set(
    (UserDefaults.standard.stringArray(forKey: "places.priorities") ?? []).compactMap(PlacePriority.init(rawValue:)))
  {
    didSet { UserDefaults.standard.set(placePriorities.map(\.rawValue).sorted(), forKey: "places.priorities") }
  }
  var placeKinds: Set<PlaceKind> = Set((UserDefaults.standard.stringArray(forKey: "places.kinds") ?? []).compactMap(PlaceKind.init(rawValue:))) {
    didSet { UserDefaults.standard.set(placeKinds.map(\.rawValue).sorted(), forKey: "places.kinds") }
  }
  /// Metres; 0 = any distance.
  var placeMaxDistance: Int = UserDefaults.standard.integer(forKey: "places.maxDistanceM") {
    didSet { UserDefaults.standard.set(placeMaxDistance, forKey: "places.maxDistanceM") }
  }
  var placeShowRetired: Bool = UserDefaults.standard.bool(forKey: "places.showRetired") {
    didSet { UserDefaults.standard.set(placeShowRetired, forKey: "places.showRetired") }
  }

  /// Place notes through the shared filter, from this phone's RadioSim position.
  var nearbyPlaces: [(place: PlaceView, distanceM: Int?)] {
    filterPlaces(
      view.places.values,
      PlaceFilter(
        priorities: PlacePriority.allCases.filter(placePriorities.contains), kinds: PlaceKind.allCases.filter(placeKinds.contains),
        maxDistanceM: placeMaxDistance > 0 ? placeMaxDistance : nil, from: currentLocation, includeRetired: placeShowRetired))
  }

  /// Urgent notes still valid within 500 m of this phone (they add to the Tasks badge).
  var urgentPlacesNearby: Int {
    guard let here = currentLocation else { return 0 }
    return filterPlaces(view.places.values, PlaceFilter(priorities: [.urgent], maxDistanceM: 500, from: here)).count
  }

  /// Pin a note at this phone's position. False when the position is not known.
  @discardableResult
  func pinPlace(kind: PlaceKind, priority: PlacePriority, title: String, text: String, personRelated: Bool = false) async -> Bool {
    let t = String(title.trimmingCharacters(in: .whitespacesAndNewlines).prefix(80))
    guard let loc = currentLocation, !t.isEmpty, node != nil else { return false }
    do {
      try await node.append(
        "place.pinned",
        [
          "placeId": .string("plc-" + String(ulid().suffix(10)).lowercased()), "kind": .string(kind.rawValue),
          "priority": .string(priority.rawValue), "title": .string(t),
          "text": .string(String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(280))),
          "privacyClass": .string(personRelated ? "person_related" : "general"), "location": loc.json,
        ])
      say("Note pinned here: \(t)")
      await refresh()
      return true
    } catch {
      say("Could not pin the note: \(error.localizedDescription)")
      return false
    }
  }

  /// "No longer valid", signed with this phone's name (or id).
  func retirePlace(_ p: PlaceView) async {
    do {
      try await node.append("place.retired", ["placeId": .string(p.placeId), "by": .string(signingName)])
      say("Marked no longer valid: \(p.title)")
      await refresh()
    } catch {
      say("Could not update the note: \(error.localizedDescription)")
    }
  }

  /// "12 min ago" on this phone's clock.
  func ago(_ iso: String) -> String {
    guard let at = parseTimestamp(iso) else { return "" }
    let m = max(0, Int(clock.timeIntervalSince(at) / 60))
    if m < 1 { return "just now" }
    if m < 60 { return "\(m) min ago" }
    let h = m / 60
    return h < 48 ? "\(h) h ago" : "\(h / 24) d ago"
  }

  // MARK: read helpers

  func delivery(_ obs: FieldObservation) -> DeliveryState {
    deliveryState(eventId: obs.createdEventId, acks: acks[obs.createdEventId] ?? [], view: view)
  }

  var myReports: [FieldObservation] {
    view.observations.values.filter { $0.authorDeviceId == deviceId }.sorted { $0.occurredAt > $1.occurredAt }
  }

  var myTasks: [FieldTask] {
    view.tasks.values.filter { $0.assigneeDeviceId == nil || $0.assigneeDeviceId == deviceId }.sorted { $0.createdAt > $1.createdAt }
  }

  func photo(_ hash: String) async -> Data? { await store.getBlob(hash)?.data }
}
