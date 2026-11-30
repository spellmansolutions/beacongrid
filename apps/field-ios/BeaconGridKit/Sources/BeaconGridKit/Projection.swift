import Foundation

/// Deterministic read model for the field app, a subset of packages/mesh-core/src/projection.ts.
/// Every device derives the same view from the same set of events, whatever their order.

public struct AIOutput: Sendable, Equatable, Codable {
  public var category: String
  public var tags: [String]
  public var accessState: String
  public var summary: String
  public var mentionsPerson: Bool
  public var needsHumanReview: Bool

  public init(category: String, tags: [String], accessState: String, summary: String, mentionsPerson: Bool, needsHumanReview: Bool) {
    self.category = category
    self.tags = tags
    self.accessState = accessState
    self.summary = summary
    self.mentionsPerson = mentionsPerson
    self.needsHumanReview = needsHumanReview
  }

  public var json: JSONValue {
    .object([
      "category": .string(category), "tags": .array(tags.map(JSONValue.string)), "accessState": .string(accessState),
      "summary": .string(summary), "mentionsPerson": .bool(mentionsPerson), "needsHumanReview": .bool(needsHumanReview),
    ])
  }

  init?(_ v: JSONValue?) {
    guard let o = v?.object, let c = o["category"]?.string,
      // Match mesh-core: suggestions without a tags array are ignored.
      let tagsArr = o["tags"]?.array
    else { return nil }
    category = c
    tags = tagsArr.compactMap(\.string)
    accessState = o["accessState"]?.string ?? "unknown"
    summary = o["summary"]?.string ?? ""
    mentionsPerson = o["mentionsPerson"]?.bool ?? false
    needsHumanReview = o["needsHumanReview"]?.bool ?? false
  }
}

public struct Suggestion: Sendable, Identifiable, Equatable {
  public var id: String { eventId }
  public var eventId: String
  public var output: AIOutput
  public var route: String
  public var model: String
  public var promptVersion: String
  public var purpose: String
  public var inferredByDeviceId: String
  public var at: String
}

public struct Confirmed: Sendable, Equatable {
  public var category: String
  public var tags: [String]
  public var accessState: String
  public var summary: String
  public var disposition: String
  public var byDeviceId: String
}

/// A point in E7 degrees, as in observation.created's `location`.
public struct GeoPoint: Sendable, Equatable {
  public var latE7: Int64
  public var lonE7: Int64
  public init(latE7: Int64, lonE7: Int64) {
    self.latE7 = latE7
    self.lonE7 = lonE7
  }

  init?(_ v: JSONValue?) {
    guard let o = v?.object, let lat = Self.number(o["latE7"]), let lon = Self.number(o["lonE7"]) else { return nil }
    latE7 = lat
    lonE7 = lon
  }

  private static func number(_ v: JSONValue?) -> Int64? {
    switch v {
    case .int(let i): i
    case .double(let d) where d.isFinite: Int64(d.rounded())
    default: nil
    }
  }
}

public struct FieldObservation: Sendable, Identifiable, Equatable {
  public var id: String { observationId }
  public var observationId: String
  public var createdEventId: String
  public var authorDeviceId: String
  public var occurredAt: String
  public var kind: String
  public var humanStatement: String
  public var privacyClass: String
  public var evidenceHashes: [String]
  public var suggestions: [Suggestion] = []
  public var confirmed: Confirmed?
  public var cloudAccepted = false
  public var location: GeoPoint? = nil
  /// Set on a report filed as a task's report-back: the report it follows up, and the task.
  public var followsUp: String? = nil
  public var taskId: String? = nil
  /// Report-backs that follow this report up, oldest first.
  public var followUpIds: [String] = []
  public var cloudRestricted = false
}

public struct FieldTask: Sendable, Identifiable, Equatable {
  public var id: String { taskId }
  public var taskId: String
  public var eventId: String
  public var description: String
  public var assigneeDeviceId: String?
  public var approvedBy: String
  public var status: String
  public var createdAt: String
  /// Reports the commander cited when approving the task.
  public var observationIds: [String] = []
  public var kind: TaskKind = .check
  /// The report-back, when the task is done or could not be done.
  public var outcome: TaskReportBack? = nil
  public var cloudRestricted = false
}

/// Where a message was sent from (as in observation.created's `location`).
public struct MessageLocation: Sendable, Equatable {
  public var latE7: Int64
  public var lonE7: Int64
  public var accuracyM: Double
  public var simulated: Bool
  public init(latE7: Int64, lonE7: Int64, accuracyM: Double, simulated: Bool) {
    self.latE7 = latE7
    self.lonE7 = lonE7
    self.accuracyM = accuracyM
    self.simulated = simulated
  }

  init?(_ v: JSONValue?) {
    guard let o = v?.object, let p = GeoPoint(v) else { return nil }
    latE7 = p.latE7
    lonE7 = p.lonE7
    switch o["accuracyM"] {
    case .int(let i): accuracyM = Double(i)
    case .double(let d): accuracyM = d
    default: accuracyM = 0
    }
    simulated = o["simulated"]?.bool == true
  }
}

/// A chat message. `to` nil = everyone on the incident. Every device relays and can read it:
/// addressed, not private.
public struct FieldMessage: Sendable, Identifiable, Equatable {
  public var id: String { messageId }
  public var messageId: String
  public var eventId: String
  public var authorDeviceId: String
  /// Optional sender name ("Sam, team B").
  public var authorLabel: String
  public var to: String?
  public var text: String
  public var evidenceHashes: [String]
  public var replyTo: String?
  public var privacyClass: String
  public var location: MessageLocation?
  public var at: String

  public init(
    messageId: String, eventId: String, authorDeviceId: String, authorLabel: String = "", to: String? = nil, text: String,
    evidenceHashes: [String] = [], replyTo: String? = nil, privacyClass: String = "general", location: MessageLocation? = nil, at: String
  ) {
    self.messageId = messageId
    self.eventId = eventId
    self.authorDeviceId = authorDeviceId
    self.authorLabel = authorLabel
    self.to = to
    self.text = text
    self.evidenceHashes = evidenceHashes
    self.replyTo = replyTo
    self.privacyClass = privacyClass
    self.location = location
    self.at = at
  }
}

/// A commander's broadcast to every device. Relayed like any event; shown until it expires.
public struct FieldBroadcast: Sendable, Identifiable, Equatable {
  public var id: String { broadcastId }
  public var broadcastId: String
  public var eventId: String
  public var authorDeviceId: String
  public var issuedBy: String
  public var text: String
  /// "info" | "urgent"
  public var priority: String
  public var expiresAt: String
  public var at: String

  public init(broadcastId: String, eventId: String, authorDeviceId: String, issuedBy: String, text: String, priority: String, expiresAt: String, at: String) {
    self.broadcastId = broadcastId
    self.eventId = eventId
    self.authorDeviceId = authorDeviceId
    self.issuedBy = issuedBy
    self.text = text
    self.priority = priority
    self.expiresAt = expiresAt
    self.at = at
  }
}

public struct IncidentView: Sendable, Equatable {
  public var observations: [String: FieldObservation] = [:]
  public var tasks: [String: FieldTask] = [:]
  public var messages: [String: FieldMessage] = [:]
  public var broadcasts: [String: FieldBroadcast] = [:]
  /// Human-readable names devices gave themselves (device.named); the latest wins.
  public var deviceNames: [String: DeviceName] = [:]
  /// Every device heard from (seed authors excluded): last event, last known position.
  public var team: [String: TeamMember] = [:]
  public var rollCalls: [String: RollCall] = [:]
  /// Calls for help, active and resolved.
  public var sos: [String: SosView] = [:]
  /// Comment threads, keyed "<targetType>:<targetId>", oldest first.
  public var comments: [String: [CommentView]] = [:]
  public var places: [String: PlaceView] = [:]
  public var cloudAccepted: Set<String> = []
  public init() {}
}

public struct DeviceName: Sendable, Equatable {
  public var name: String
  public var at: String
}

/// A device's display name with its id, or the id alone: "Sam · team B (android-38c6)".
public func deviceLabel(_ view: IncidentView, _ deviceId: String) -> String {
  guard let n = view.deviceNames[deviceId]?.name, !n.isEmpty else { return deviceId }
  return "\(n) (\(deviceId))"
}

/// Names are short, single-line and trimmed: control characters become spaces, runs of
/// whitespace collapse, and the result is capped at 40 characters.
public func cleanDeviceName(_ v: String?) -> String {
  guard let v else { return "" }
  var out = ""
  var pendingSpace = false
  for scalar in v.unicodeScalars {
    let isControl = scalar.value < 0x20 || scalar.value == 0x7f
    if isControl || CharacterSet.whitespacesAndNewlines.contains(scalar) {
      pendingSpace = true
      continue
    }
    if pendingSpace && !out.isEmpty { out.unicodeScalars.append(" ") }
    pendingSpace = false
    out.unicodeScalars.append(scalar)
  }
  return String(out.prefix(40))
}

public func projectIncident(_ events: [EventEnvelope]) -> IncidentView {
  var v = IncidentView()
  let sorted = events.sorted { ($0.occurredAt, $0.eventId) < ($1.occurredAt, $1.eventId) }

  for e in sorted {
    let p = e.payload
    switch e.eventType {
    case "observation.created":
      guard let id = p["observationId"]?.string, v.observations[id] == nil else { continue }
      let follows = nonEmpty(p["followsUp"]?.string)
      v.observations[id] = FieldObservation(
        observationId: id, createdEventId: e.eventId, authorDeviceId: e.authorDeviceId, occurredAt: e.occurredAt,
        kind: p["kind"]?.string == "photo" ? "photo" : "note", humanStatement: p["humanStatement"]?.string ?? "",
        privacyClass: p["privacyClass"]?.string == "person_related" ? "person_related" : "general",
        evidenceHashes: p["evidenceHashes"]?.stringArray ?? [], location: GeoPoint(p["location"]),
        // A report cannot follow itself up.
        followsUp: follows == id ? nil : follows, taskId: nonEmpty(p["taskId"]?.string))
    case "task.created":
      // A task without a named approver is ignored: AI can never dispatch.
      guard let id = p["taskId"]?.string, v.tasks[id] == nil, let by = p["approvedBy"]?.string, !by.isEmpty else { continue }
      v.tasks[id] = FieldTask(
        taskId: id, eventId: e.eventId, description: p["description"]?.string ?? "", assigneeDeviceId: p["assigneeDeviceId"]?.string,
        approvedBy: by, status: "open", createdAt: e.occurredAt, observationIds: p["observationIds"]?.stringArray ?? [],
        kind: TaskKind(rawValue: p["kind"]?.string ?? "") ?? .check)
    case "sync.cloud_accepted":
      v.cloudAccepted.formUnion(p["eventIds"]?.stringArray ?? [])
    case "message.posted":
      let text = String((p["text"]?.string ?? "").prefix(500))
      let evidence = p["evidenceHashes"]?.stringArray ?? []
      guard let id = p["messageId"]?.string, !id.isEmpty, v.messages[id] == nil, !text.isEmpty || !evidence.isEmpty else { continue }
      let to = p["to"]?.string ?? ""
      let replyTo = p["replyTo"]?.string ?? ""
      v.messages[id] = FieldMessage(
        messageId: id, eventId: e.eventId, authorDeviceId: e.authorDeviceId, authorLabel: String((p["authorLabel"]?.string ?? "").prefix(40)),
        to: to.isEmpty || to == "all" ? nil : to, text: text, evidenceHashes: Array(evidence.prefix(1)),
        replyTo: replyTo.isEmpty ? nil : replyTo,
        privacyClass: p["privacyClass"]?.string == "person_related" ? "person_related" : "general",
        location: MessageLocation(p["location"]), at: e.occurredAt)
    case "broadcast.issued":
      let text = String((p["text"]?.string ?? "").prefix(280))
      // Like a task, a broadcast without a named person behind it is ignored.
      guard let id = p["broadcastId"]?.string, !id.isEmpty, !text.isEmpty, let by = p["issuedBy"]?.string, !by.isEmpty,
        v.broadcasts[id] == nil
      else { continue }
      let expires = p["expiresAt"]?.string ?? ""
      v.broadcasts[id] = FieldBroadcast(
        broadcastId: id, eventId: e.eventId, authorDeviceId: e.authorDeviceId, issuedBy: String(by.prefix(60)), text: text,
        priority: p["priority"]?.string == "urgent" ? "urgent" : "info",
        expiresAt: expires.isEmpty ? (parseTimestamp(e.occurredAt).map { isoTimestamp($0.addingTimeInterval(2 * 3600)) } ?? "") : expires,
        at: e.occurredAt)
    case "device.named":
      // A device names only itself: the name is keyed by the event's author. Sorted by time, so
      // the latest name wins; an empty name clears it.
      let name = cleanDeviceName(p["name"]?.string)
      if name.isEmpty { v.deviceNames[e.authorDeviceId] = nil } else { v.deviceNames[e.authorDeviceId] = DeviceName(name: name, at: e.occurredAt) }
    default: break
    }
  }

  for e in sorted {
    let p = e.payload
    switch e.eventType {
    case "ai.suggestion":
      guard let id = p["observationId"]?.string, v.observations[id] != nil, let out = AIOutput(p["output"]) else { continue }
      v.observations[id]!.suggestions.append(Suggestion(
        eventId: e.eventId, output: out, route: p["route"]?.string == "IN_CLOUD" ? "IN_CLOUD" : "ON_DEVICE",
        model: p["model"]?.string ?? "", promptVersion: p["promptVersion"]?.string ?? "",
        purpose: p["purpose"]?.string == "second_opinion" ? "second_opinion" : "capture_tags",
        inferredByDeviceId: e.authorDeviceId, at: e.occurredAt))
    case "observation.confirmed":
      guard let id = p["observationId"]?.string, v.observations[id] != nil, let c = p["confirmed"]?.object else { continue }
      let d = p["disposition"]?.string
      v.observations[id]!.confirmed = Confirmed(
        category: c["category"]?.string ?? "unknown", tags: c["tags"]?.stringArray ?? [], accessState: c["accessState"]?.string ?? "unknown",
        summary: c["summary"]?.string ?? "", disposition: d == "accepted" || d == "edited" ? d! : "manual", byDeviceId: e.authorDeviceId)
    case "task.status":
      let allowed: Set<String> = ["acknowledged", "in_progress", "done", "unable"]
      guard let id = p["taskId"]?.string, let s = p["status"]?.string, allowed.contains(s), v.tasks[id] != nil else { continue }
      v.tasks[id]!.status = s
      if s == "done" || s == "unable", let outcome = TaskOutcome(rawValue: p["outcome"]?.string ?? "") {
        v.tasks[id]!.outcome = TaskReportBack(
          outcome: outcome, note: String((p["note"]?.string ?? "").prefix(280)),
          reportObservationId: nonEmpty(p["reportObservationId"]?.string), byDeviceId: e.authorDeviceId, at: e.occurredAt)
      } else if s != "done", s != "unable" {
        // Reopening clears a prior report-back; outcome only applies while done/unable.
        v.tasks[id]!.outcome = nil
      }
    default: break
    }
  }
  restrictCloudReports(sorted, in: &v)
  projectCommentsAndPlaces(sorted, into: &v)
  projectSos(sorted, into: &v)
  projectTeam(sorted, into: &v)
  for id in v.observations.keys { v.observations[id]!.cloudAccepted = v.cloudAccepted.contains(v.observations[id]!.createdEventId) }
  return v
}

/// Include report-backs and tasks whose sources are mesh-only or still arriving.
private func restrictCloudReports(_ events: [EventEnvelope], in view: inout IncidentView) {
  var confirmationSources: [String: [String]] = [:]
  for e in events where e.eventType == "observation.confirmed" {
    if let id = e.payload["observationId"]?.string, let source = e.payload["sourceObservationId"]?.string {
      confirmationSources[id, default: []].append(source)
    }
  }
  var reports = Set(view.observations.values.filter { $0.privacyClass == "person_related" }.map(\.observationId))
  let restrictedMessages = restrictedMessageIds(Array(view.messages.values))
  for e in events where e.eventType == "observation.created" {
    if let id = e.payload["observationId"]?.string,
      let source = e.payload["fromMessageId"]?.string,
      view.messages[source] == nil || restrictedMessages.contains(source)
    {
      reports.insert(id)
    }
  }
  var tasks = Set<String>()
  var changed = false
  repeat {
    changed = false
    for t in view.tasks.values where t.observationIds.contains(where: { view.observations[$0] == nil || reports.contains($0) }) {
      if tasks.insert(t.taskId).inserted { changed = true }
    }
    for o in view.observations.values {
      let sources = [o.followsUp].compactMap { $0 } + confirmationSources[o.observationId, default: []]
      if sources.contains(where: { view.observations[$0] == nil || reports.contains($0) })
        || o.taskId.map({ view.tasks[$0] == nil || tasks.contains($0) }) == true
      {
        if reports.insert(o.observationId).inserted { changed = true }
      }
    }
  } while changed
  for id in reports { view.observations[id]?.cloudRestricted = true }
  for id in tasks { view.tasks[id]?.cloudRestricted = true }
}

public enum DeliveryState: String, Sendable { case localOnly = "Only on this phone", peerReceived = "Reached a peer", cloudAccepted = "Safe in the cloud" }

public func deliveryState(eventId: String, acks: [String], view: IncidentView) -> DeliveryState {
  if view.cloudAccepted.contains(eventId) { return .cloudAccepted }
  return acks.isEmpty ? .localOnly : .peerReceived
}
