import Foundation

public let schemaVersion = 2
public let protocolVersion = 1

/// The sealed, immutable event that travels over RescueMesh and to Firestore.
/// Mirrors packages/event-schema/schema/envelope.schema.json.
public struct EventEnvelope: Sendable, Equatable, Hashable {
  public var schemaVersion: Int
  public var eventId: String
  public var incidentId: String
  public var eventType: String
  public var authorDeviceId: String
  public var occurredAt: String
  public var recordedAt: String
  public var payload: [String: JSONValue]
  public var contentHash: String
  public var signature: String?

  /// Everything except contentHash and signature: what the hash covers.
  public var unsealed: JSONValue {
    .object([
      "schemaVersion": .int(Int64(schemaVersion)),
      "eventId": .string(eventId),
      "incidentId": .string(incidentId),
      "eventType": .string(eventType),
      "authorDeviceId": .string(authorDeviceId),
      "occurredAt": .string(occurredAt),
      "recordedAt": .string(recordedAt),
      "payload": .object(payload),
    ])
  }

  public func computeContentHash() throws -> String { sha256(try canonicalJSON(unsealed)) }
}

extension EventEnvelope: Codable {
  enum CodingKeys: String, CodingKey {
    case schemaVersion, eventId, incidentId, eventType, authorDeviceId, occurredAt, recordedAt, payload, contentHash, signature
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    schemaVersion = try c.decode(Int.self, forKey: .schemaVersion)
    eventId = try c.decode(String.self, forKey: .eventId)
    incidentId = try c.decode(String.self, forKey: .incidentId)
    eventType = try c.decode(String.self, forKey: .eventType)
    authorDeviceId = try c.decode(String.self, forKey: .authorDeviceId)
    occurredAt = try c.decode(String.self, forKey: .occurredAt)
    recordedAt = try c.decode(String.self, forKey: .recordedAt)
    payload = try c.decode([String: JSONValue].self, forKey: .payload)
    contentHash = try c.decode(String.self, forKey: .contentHash)
    signature = try c.decodeIfPresent(String.self, forKey: .signature)
  }

  public func encode(to encoder: any Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    try c.encode(schemaVersion, forKey: .schemaVersion)
    try c.encode(eventId, forKey: .eventId)
    try c.encode(incidentId, forKey: .incidentId)
    try c.encode(eventType, forKey: .eventType)
    try c.encode(authorDeviceId, forKey: .authorDeviceId)
    try c.encode(occurredAt, forKey: .occurredAt)
    try c.encode(recordedAt, forKey: .recordedAt)
    try c.encode(payload, forKey: .payload)
    try c.encode(contentHash, forKey: .contentHash)
    // The schema requires the key, with null until signing (stretch S6) exists.
    if let signature { try c.encode(signature, forKey: .signature) } else { try c.encodeNil(forKey: .signature) }
  }
}

/// Same format as Date.toISOString(): UTC, milliseconds, trailing Z.
public func isoTimestamp(_ date: Date) -> String {
  let f = ISO8601DateFormatter()
  f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
  f.timeZone = TimeZone(identifier: "UTC")
  return f.string(from: date)
}

public func parseTimestamp(_ s: String) -> Date? {
  let f = ISO8601DateFormatter()
  f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
  return f.date(from: s) ?? ISO8601DateFormatter().date(from: s)
}

public func createEnvelope(
  incidentId: String,
  authorDeviceId: String,
  eventType: String,
  payload: [String: JSONValue],
  occurredAt: Date? = nil,
  now: Date = Date()
) throws -> EventEnvelope {
  var e = EventEnvelope(
    schemaVersion: schemaVersion,
    eventId: ulid(now: now),
    incidentId: incidentId,
    eventType: eventType,
    authorDeviceId: authorDeviceId,
    occurredAt: isoTimestamp(occurredAt ?? now),
    recordedAt: isoTimestamp(now),
    payload: payload,
    contentHash: "",
    signature: nil
  )
  e.contentHash = try e.computeContentHash()
  return e
}

public enum EnvelopeCheck: Equatable, Sendable {
  case ok
  case rejected(String)
}

private let ulidPattern = try! NSRegularExpression(pattern: "^[0-9A-HJKMNP-TV-Z]{26}$")

/// Structural and integrity checks applied to every event received from a peer or the cloud.
public func verifyEnvelope(_ e: EventEnvelope, incidentId: String) -> EnvelopeCheck {
  guard e.schemaVersion == schemaVersion else { return .rejected("unsupported schemaVersion") }
  let r = NSRange(e.eventId.startIndex..., in: e.eventId)
  guard ulidPattern.firstMatch(in: e.eventId, range: r) != nil else { return .rejected("bad eventId") }
  guard e.incidentId == incidentId else { return .rejected("wrong incident") }
  guard !e.authorDeviceId.isEmpty else { return .rejected("missing author") }
  guard let expected = try? e.computeContentHash() else { return .rejected("not canonicalisable") }
  guard expected == e.contentHash else { return .rejected("contentHash mismatch") }
  // Unsigned is accepted (older clients, seed data) and flagged at HQ; a present signature must be valid.
  if e.signature != nil, !verifySignature(e) { return .rejected("bad signature") }
  return .ok
}

private let crockford = Array("0123456789ABCDEFGHJKMNPQRSTVWXYZ")

/// 48-bit millisecond time + 80 random bits, Crockford base32, sortable by time.
public func ulid(now: Date = Date()) -> String {
  var t = UInt64(max(0, now.timeIntervalSince1970 * 1000))
  var time = [Character](repeating: "0", count: 10)
  for i in (0..<10).reversed() {
    time[i] = crockford[Int(t % 32)]
    t /= 32
  }
  var rng = SystemRandomNumberGenerator()
  let random = (0..<16).map { _ in crockford[Int(rng.next(upperBound: UInt8(32)))] }
  return String(time) + String(random)
}
