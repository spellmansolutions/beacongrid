import Foundation

/// Calls for help, a port of the SOS part of packages/mesh-core/src/projection.ts.
///
/// `sos.raised` `{sosId, location?, battery?, reasons, note?}` from the person who needs help;
/// `sos.acknowledged` `{sosId, by}` from a named person on their way (one per device);
/// `sos.resolved` `{sosId, by?, note?}` counts from the caller, or from anyone who names themselves.

public enum SosReason: String, Sendable, CaseIterable, Identifiable {
  case injured, trapped, lost, medical, danger
  public var id: String { rawValue }
}

public struct SosView: Sendable, Equatable, Identifiable {
  public struct Ack: Sendable, Equatable {
    public var by: String
    public var deviceId: String
    public var at: String
  }
  public struct Resolution: Sendable, Equatable {
    public var by: String
    public var deviceId: String
    public var at: String
    public var note: String
  }

  public var id: String { sosId }
  public var sosId: String
  public var eventId: String
  /// The caller's device.
  public var deviceId: String
  public var at: String
  public var location: MessageLocation?
  public var battery: Int?
  public var reasons: [SosReason]
  public var note: String
  public var acks: [Ack]
  /// Set when the caller says they are OK, or a named person says help reached them.
  public var resolved: Resolution?
}

/// `sorted` is in projection order (occurredAt, then eventId).
func projectSos(_ sorted: [EventEnvelope], into v: inout IncidentView) {
  for e in sorted where e.eventType == "sos.raised" {
    let p = e.payload
    guard let id = p["sosId"]?.string, !id.isEmpty, v.sos[id] == nil else { continue }
    let battery: Double? =
      switch p["battery"] {
      case .int(let i): Double(i)
      case .double(let d): d
      default: nil
      }
    v.sos[id] = SosView(
      sosId: id, eventId: e.eventId, deviceId: e.authorDeviceId, at: e.occurredAt, location: MessageLocation(p["location"]),
      battery: battery.flatMap { $0 >= 0 && $0 <= 100 ? Int(($0 + 0.5).rounded(.down)) : nil },
      reasons: (p["reasons"]?.stringArray ?? []).compactMap(SosReason.init(rawValue:)),
      note: String((p["note"]?.string ?? "").prefix(140)), acks: [], resolved: nil)
  }
  for e in sorted where e.eventType == "sos.acknowledged" || e.eventType == "sos.resolved" {
    let p = e.payload
    guard let id = p["sosId"]?.string, var s = v.sos[id] else { continue }
    let by = String((p["by"]?.string ?? "").replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
      .trimmingCharacters(in: .whitespacesAndNewlines).prefix(60))
    if e.eventType == "sos.acknowledged" {
      if !by.isEmpty && !s.acks.contains(where: { $0.deviceId == e.authorDeviceId }) {
        s.acks.append(.init(by: by, deviceId: e.authorDeviceId, at: e.occurredAt))
      }
    } else if s.resolved == nil && (e.authorDeviceId == s.deviceId || !by.isEmpty) {
      s.resolved = .init(by: by.isEmpty ? "the caller" : by, deviceId: e.authorDeviceId, at: e.occurredAt, note: String((p["note"]?.string ?? "").prefix(140)))
    }
    v.sos[id] = s
  }
}

extension IncidentView {
  /// Unresolved calls for help, newest first.
  public var activeSos: [SosView] {
    sos.values.filter { $0.resolved == nil }.sorted { ($0.at, $0.sosId) > ($1.at, $1.sosId) }
  }
}
