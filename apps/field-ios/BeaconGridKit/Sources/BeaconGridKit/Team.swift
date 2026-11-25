import Foundation

/// Team accountability helpers, a port of packages/mesh-core/src/team.ts.
///
/// RadioSim places devices in metres around the staging post; the field app turns that position
/// into simulated GPS with `simLocation`, so dragging a device in RadioSim moves that person on the
/// commander's map. Real phones would use their own GPS (marked simulated: false).

/// The demo incident's staging post (simulated). Matches Command web's INCIDENT_CENTRE.
public let simCentre = (lat: 37.7749, lon: -122.4194)

/// How often a sharing phone checks in, and how far it must move to check in early.
public let checkinIntervalMs: Double = 5 * 60_000
public let checkinMoveM: Double = 100

/// A RadioSim position in metres: x east, y down the screen (south).
public struct SimPosition: Sendable, Equatable {
  public var x: Double
  public var y: Double
  public init(x: Double, y: Double) {
    self.x = x
    self.y = y
  }

  public func distance(to o: SimPosition) -> Double { hypot(x - o.x, y - o.y) }
}

/// Math.round: halves round up (towards +infinity), as in JavaScript.
private func jsRound(_ v: Double) -> Int64 { Int64((v + 0.5).rounded(.down)) }

/// RadioSim x (east) and y (down the screen, so south) in metres → simulated location.
public func simLocation(_ x: Double, _ y: Double, accuracyM: Double = 10) -> MessageLocation {
  let lat = simCentre.lat - y / 111_320
  let lon = simCentre.lon + x / (111_320 * cos(simCentre.lat * .pi / 180))
  return MessageLocation(latE7: jsRound(lat * 1e7), lonE7: jsRound(lon * 1e7), accuracyM: accuracyM, simulated: true)
}

extension MessageLocation {
  /// As carried in event payloads: `{latE7, lonE7, accuracyM, simulated}`.
  public var json: JSONValue {
    // accuracyM must be an integer: canonical JSON (and createEnvelope) rejects non-integers.
    [
      "latE7": .int(latE7), "lonE7": .int(lonE7),
      "accuracyM": .int(Int64(accuracyM.rounded())),
      "simulated": .bool(simulated),
    ]
  }

  public var lat: Double { Double(latE7) / 1e7 }
  public var lon: Double { Double(lonE7) / 1e7 }
}

/// Every device heard from (seed authors excluded): last event, last known position.
public struct TeamMember: Sendable, Equatable {
  public enum Source: String, Sendable { case checkin, report, message }
  public struct Position: Sendable, Equatable {
    public var location: MessageLocation
    public var at: String
    public var source: Source
  }

  public var deviceId: String
  /// Latest recordedAt of anything this device authored (its own clock).
  public var lastEventAt: String
  /// Latest location it reported, from a check-in, report or message.
  public var position: Position?
  public var battery: Int?
  /// False once its latest check-in came without a location (sharing switched off).
  public var sharing: Bool
}

public struct RollCall: Sendable, Equatable {
  public var rollCallId: String
  public var eventId: String
  public var issuedBy: String
  public var at: String
  /// deviceId → when it answered (its clock).
  public var answers: [String: String]
}

/// Team accountability: who has been heard from, and where they last said they were. Roll calls
/// first, so an answer whose author's clock runs behind still counts. `sorted` is in projection order.
func projectTeam(_ sorted: [EventEnvelope], into v: inout IncidentView) {
  for e in sorted where e.eventType == "rollcall.requested" {
    guard let id = e.payload["rollCallId"]?.string, !id.isEmpty, let by = e.payload["issuedBy"]?.string, !by.isEmpty,
      v.rollCalls[id] == nil
    else { continue }
    v.rollCalls[id] = RollCall(rollCallId: id, eventId: e.eventId, issuedBy: String(by.prefix(60)), at: e.occurredAt, answers: [:])
  }
  for e in sorted {
    if e.authorDeviceId.hasPrefix("seed-") { continue }
    let p = e.payload
    var m =
      v.team[e.authorDeviceId] ?? TeamMember(deviceId: e.authorDeviceId, lastEventAt: e.recordedAt, position: nil, battery: nil, sharing: true)
    if e.recordedAt > m.lastEventAt { m.lastEventAt = e.recordedAt }
    defer { v.team[e.authorDeviceId] = m }
    let source: TeamMember.Source? =
      switch e.eventType {
      case "device.checkin", "sos.raised": .checkin
      case "observation.created": .report
      case "message.posted": .message
      default: nil
      }
    guard let source else { continue }
    // Person-related reports carry where the person is, not where the responder is.
    if source == .report && p["privacyClass"]?.string == "person_related" { continue }
    let loc = MessageLocation(p["location"])
    if e.eventType == "device.checkin" {
      m.sharing = loc != nil
      let battery: Double? =
        switch p["battery"] {
        case .int(let i): Double(i)
        case .double(let d): d
        default: nil
        }
      if let battery, battery >= 0, battery <= 100 { m.battery = Int(jsRound(battery)) }
      if let id = p["rollCallId"]?.string, v.rollCalls[id] != nil, v.rollCalls[id]!.answers[e.authorDeviceId] == nil {
        v.rollCalls[id]!.answers[e.authorDeviceId] = e.occurredAt
      }
    }
    if let loc, m.position == nil || e.occurredAt >= m.position!.at { m.position = .init(location: loc, at: e.occurredAt, source: source) }
  }
}

/// The most recent roll call (by time, then id), if any.
public func latestRollCall(_ view: IncidentView) -> RollCall? {
  view.rollCalls.values.max { ($0.at, $0.rollCallId) < ($1.at, $1.rollCallId) }
}

/// "120 m NE" from one point to another; "here" under 15 m, kilometres from 1000 m.
/// Flat-earth approximation, fine at incident scale.
public func distanceAndDirection(from: MessageLocation, to: MessageLocation) -> String {
  let lat1 = Double(from.latE7) / 1e7
  let north = (Double(to.latE7) / 1e7 - lat1) * 111_320
  let east = (Double(to.lonE7 - from.lonE7) / 1e7) * 111_320 * cos(lat1 * .pi / 180)
  let d = jsRound(hypot(north, east))
  if d < 15 { return "here" }
  let dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"]
  let dir = dirs[Int(jsRound((atan2(east, north) * 180 / .pi + 360) / 45)) % 8]
  return d >= 1000 ? "\(String(format: "%.1f", Double(d) / 1000)) km \(dir)" : "\(d) m \(dir)"
}
