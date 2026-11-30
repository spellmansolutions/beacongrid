import Foundation

/// Comments, task kinds and report-backs, and place notes: a port of the matching parts of
/// packages/mesh-core/src/projection.ts and packages/mesh-core/src/places.ts.
///
/// `comment.added` `{commentId, target: {type, id}, text?, evidenceHashes?, privacyClass?, authorLabel?}`
/// on a report, task, place note, SOS call or lead; text up to 500 characters, or a photo.
/// `place.pinned` `{placeId, kind, priority?, title, text?, location}`; `place.retired`
/// `{placeId, by?, note?}` counts from a named person, or from the pin's author.

// MARK: task kinds and report-backs

public enum TaskKind: String, Sendable, CaseIterable, Identifiable {
  case check, clear_route, deliver, cordon, search, escort, other
  public var id: String { rawValue }
  public var label: String { rawValue.replacingOccurrences(of: "_", with: " ") }
}

/// What a responder found when they did the task.
public enum TaskOutcome: String, Sendable, CaseIterable, Identifiable {
  case confirmed, cleared, worse, not_found, unreachable, done
  public var id: String { rawValue }
  public var label: String { rawValue.replacingOccurrences(of: "_", with: " ") }
  /// The task status a report-back with this outcome sets: only "unreachable" means it could not be done.
  public var taskStatus: String { self == .unreachable ? "unable" : "done" }
}

/// The report-back on a task that is done or could not be done.
public struct TaskReportBack: Sendable, Equatable {
  public var outcome: TaskOutcome
  public var note: String
  public var reportObservationId: String?
  public var byDeviceId: String
  public var at: String
}

// MARK: comments

public enum CommentTargetType: String, Sendable, CaseIterable {
  case observation, task, place, sos, lead
}

public struct CommentView: Sendable, Equatable, Identifiable {
  public var id: String { commentId }
  public var commentId: String
  public var eventId: String
  public var targetType: CommentTargetType
  public var targetId: String
  public var authorDeviceId: String
  public var authorLabel: String
  public var text: String
  public var evidenceHashes: [String]
  /// "general" | "person_related"
  public var privacyClass: String
  public var at: String
}

/// The key a thread is stored under: "<targetType>:<targetId>".
public func commentKey(_ type: CommentTargetType, _ id: String) -> String { "\(type.rawValue):\(id)" }

extension IncidentView {
  /// A thread, oldest first (empty if none).
  public func thread(_ type: CommentTargetType, _ id: String) -> [CommentView] { comments[commentKey(type, id)] ?? [] }
}

// MARK: place notes

public enum PlaceKind: String, Sendable, CaseIterable, Identifiable {
  case hazard, closed, resource, meeting_point, landing_zone, info
  public var id: String { rawValue }
  public var label: String { rawValue.replacingOccurrences(of: "_", with: " ") }
}

public enum PlacePriority: String, Sendable, CaseIterable, Identifiable {
  case urgent, high, normal
  public var id: String { rawValue }
  var rank: Int {
    switch self {
    case .urgent: 0
    case .high: 1
    case .normal: 2
    }
  }
}

/// A note pinned to a place by anyone: a hazard, a closed area, a water point, a meeting point.
public struct PlaceView: Sendable, Equatable, Identifiable {
  public struct Retired: Sendable, Equatable {
    public var by: String
    public var deviceId: String
    public var at: String
    public var note: String
  }

  public var id: String { placeId }
  public var placeId: String
  public var eventId: String
  public var authorDeviceId: String
  public var kind: PlaceKind
  public var priority: PlacePriority
  public var title: String
  public var text: String
  public var location: MessageLocation
  public var at: String
  /// "general" | "person_related"
  public var privacyClass: String
  public var retired: Retired?
}

func nonEmpty(_ s: String?) -> String? {
  guard let s, !s.isEmpty else { return nil }
  return s
}

/// Comments, place pins and retirements, and report-back links. `sorted` is in projection order.
func projectCommentsAndPlaces(_ sorted: [EventEnvelope], into v: inout IncidentView) {
  var seenComments: Set<String> = []
  for e in sorted {
    let p = e.payload
    if e.eventType == "comment.added" {
      let id = p["commentId"]?.string ?? ""
      let t = p["target"]?.object
      let targetId = t?["id"]?.string ?? ""
      let text = String((p["text"]?.string ?? "").prefix(500))
      let evidence = p["evidenceHashes"]?.stringArray ?? []
      guard !id.isEmpty, !seenComments.contains(id), let type = CommentTargetType(rawValue: t?["type"]?.string ?? ""), !targetId.isEmpty,
        !text.isEmpty || !evidence.isEmpty
      else { continue }
      seenComments.insert(id)
      v.comments[commentKey(type, targetId), default: []].append(
        CommentView(
          commentId: id, eventId: e.eventId, targetType: type, targetId: targetId, authorDeviceId: e.authorDeviceId,
          authorLabel: String((p["authorLabel"]?.string ?? "").prefix(40)), text: text, evidenceHashes: Array(evidence.prefix(1)),
          privacyClass: p["privacyClass"]?.string == "person_related" ? "person_related" : "general", at: e.occurredAt))
    } else if e.eventType == "place.pinned" {
      let id = p["placeId"]?.string ?? ""
      let title = String((p["title"]?.string ?? "").prefix(80))
      guard !id.isEmpty, v.places[id] == nil, let loc = MessageLocation(p["location"]), !title.isEmpty else { continue }
      v.places[id] = PlaceView(
        placeId: id, eventId: e.eventId, authorDeviceId: e.authorDeviceId, kind: PlaceKind(rawValue: p["kind"]?.string ?? "") ?? .info,
        priority: PlacePriority(rawValue: p["priority"]?.string ?? "") ?? .normal, title: title,
        text: String((p["text"]?.string ?? "").prefix(280)), location: loc, at: e.occurredAt,
        privacyClass: p["privacyClass"]?.string == "person_related" ? "person_related" : "general", retired: nil)
    }
  }
  // A retirement needs a named person, or the pin's author.
  for e in sorted where e.eventType == "place.retired" {
    guard let id = e.payload["placeId"]?.string, let place = v.places[id], place.retired == nil else { continue }
    let by = String((e.payload["by"]?.string ?? "").replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
      .trimmingCharacters(in: .whitespacesAndNewlines).prefix(60))
    guard !by.isEmpty || e.authorDeviceId == place.authorDeviceId else { continue }
    v.places[id]!.retired = .init(
      by: by.isEmpty ? "its author" : by, deviceId: e.authorDeviceId, at: e.occurredAt, note: String((e.payload["note"]?.string ?? "").prefix(140)))
  }
  // Report-backs: link each follow-up to the report it follows. Skip self-links and cycles.
  func createsCycle(from: String, to: String) -> Bool {
    var cur: String? = to
    var seen = Set<String>()
    while let id = cur {
      if id == from || seen.contains(id) { return true }
      seen.insert(id)
      cur = v.observations[id]?.followsUp
    }
    return false
  }
  var invalidFollowUps: [String] = []
  for o in v.observations.values.sorted(by: { ($0.occurredAt, $0.observationId) < ($1.occurredAt, $1.observationId) }) {
    guard let f = o.followsUp else { continue }
    if createsCycle(from: o.observationId, to: f) {
      invalidFollowUps.append(o.observationId)
    } else {
      v.observations[f]?.followUpIds.append(o.observationId)
    }
  }
  for id in invalidFollowUps { v.observations[id]?.followsUp = nil }
}

// MARK: filterPlaces

/// Distance filter steps in metres; nil = any distance.
public let placeDistanceStepsM: [Int?] = [100, 500, 1000, nil]

/// The one place-notes filter every app uses: by priority, distance from a point, kind and
/// whether retired notes show. Empty `priorities`/`kinds` mean all.
public struct PlaceFilter: Sendable, Equatable {
  public var priorities: [PlacePriority]
  public var kinds: [PlaceKind]
  /// Only notes within this many metres of `from`; ignored when `from` is unknown.
  public var maxDistanceM: Int?
  public var from: MessageLocation?
  public var includeRetired: Bool

  public init(
    priorities: [PlacePriority] = [], kinds: [PlaceKind] = [], maxDistanceM: Int? = nil, from: MessageLocation? = nil, includeRetired: Bool = false
  ) {
    self.priorities = priorities
    self.kinds = kinds
    self.maxDistanceM = maxDistanceM
    self.from = from
    self.includeRetired = includeRetired
  }
}

/// Flat-earth distance in metres, as in places.ts.
public func placeDistanceM(_ a: MessageLocation, _ b: MessageLocation) -> Double {
  let lat1 = Double(a.latE7) / 1e7
  let north = (Double(b.latE7) / 1e7 - lat1) * 111_320
  let east = (Double(b.lonE7 - a.lonE7) / 1e7) * 111_320 * cos(lat1 * .pi / 180)
  return hypot(north, east)
}

/// Retired last, then most important first, then nearest, then newest.
public func filterPlaces<S: Sequence>(_ places: S, _ f: PlaceFilter = PlaceFilter()) -> [(place: PlaceView, distanceM: Int?)]
where S.Element == PlaceView {
  var out: [(place: PlaceView, distanceM: Int?)] = []
  for place in places {
    if place.retired != nil && !f.includeRetired { continue }
    if !f.priorities.isEmpty && !f.priorities.contains(place.priority) { continue }
    if !f.kinds.isEmpty && !f.kinds.contains(place.kind) { continue }
    // Math.round: halves round up.
    let d = f.from.map { Int((placeDistanceM($0, place.location) + 0.5).rounded(.down)) }
    if let max = f.maxDistanceM, let d, d > max { continue }
    out.append((place, d))
  }
  return out.sorted { a, b in
    let ra = a.place.retired != nil ? 1 : 0
    let rb = b.place.retired != nil ? 1 : 0
    if ra != rb { return ra < rb }
    if a.place.priority.rank != b.place.priority.rank { return a.place.priority.rank < b.place.priority.rank }
    let da = a.distanceM ?? .max
    let db = b.distanceM ?? .max
    if da != db { return da < db }
    if a.place.at != b.place.at { return a.place.at > b.place.at }
    return a.place.placeId < b.place.placeId
  }
}
