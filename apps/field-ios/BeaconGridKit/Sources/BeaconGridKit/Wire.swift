import Foundation

/// What kind of local model a device can run. Drives "inference follows the mesh".
public enum ModelCaps: String, Codable, Sendable { case none, text, imageText = "image+text" }
public enum Role: String, Codable, Sendable { case responder, lead, commander }

public struct BlobMeta: Codable, Sendable, Hashable {
  /// "sha256:<hex>" of the bytes.
  public var hash: String
  public var mime: String
  public var size: Int
  /// Wire only: radio hops from the device that took the photo (nil means 0, so older clients
  /// interoperate). Never stored, never hashed.
  public var hops: Int?
  public init(hash: String, mime: String, size: Int, hops: Int? = nil) {
    self.hash = hash
    self.mime = mime
    self.size = size
    self.hops = hops
  }

  public var withoutHops: BlobMeta { BlobMeta(hash: hash, mime: mime, size: size) }
}

/// Records travel any distance; a photo is relayed at most this many radio hops from its author.
public let photoHopBudget = 3

/// RescueMesh wire protocol (same messages as packages/mesh-core/src/types.ts).
public enum WireMessage: Sendable, Equatable {
  case hello(v: Int, incidentId: String, deviceId: String, role: Role, caps: ModelCaps)
  case inventory(eventIds: [String], blobs: [BlobMeta])
  case want(eventIds: [String], blobHashes: [String])
  case events([EventEnvelope])
  case blob(meta: BlobMeta, dataB64: String)
  case ack(eventIds: [String], blobHashes: [String])
}

extension WireMessage: Codable {
  enum K: String, CodingKey { case t, v, incidentId, deviceId, role, caps, eventIds, blobs, blobHashes, events, meta, dataB64 }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: K.self)
    switch try c.decode(String.self, forKey: .t) {
    case "hello":
      self = .hello(
        v: try c.decode(Int.self, forKey: .v),
        incidentId: try c.decode(String.self, forKey: .incidentId),
        deviceId: try c.decode(String.self, forKey: .deviceId),
        role: (try? c.decode(Role.self, forKey: .role)) ?? .responder,
        caps: (try? c.decode(ModelCaps.self, forKey: .caps)) ?? .none)
    case "inventory":
      self = .inventory(eventIds: try c.decode([String].self, forKey: .eventIds), blobs: try c.decode([BlobMeta].self, forKey: .blobs))
    case "want":
      self = .want(eventIds: try c.decode([String].self, forKey: .eventIds), blobHashes: try c.decode([String].self, forKey: .blobHashes))
    case "events":
      // Decode one by one so a single malformed event cannot drop the batch.
      let raw = try c.decode([JSONValue].self, forKey: .events)
      let data = raw.compactMap { try? JSONEncoder().encode($0) }
      self = .events(data.compactMap { try? JSONDecoder().decode(EventEnvelope.self, from: $0) })
    case "blob":
      self = .blob(meta: try c.decode(BlobMeta.self, forKey: .meta), dataB64: try c.decode(String.self, forKey: .dataB64))
    case "ack":
      self = .ack(eventIds: try c.decode([String].self, forKey: .eventIds), blobHashes: try c.decode([String].self, forKey: .blobHashes))
    case let t:
      throw DecodingError.dataCorruptedError(forKey: .t, in: c, debugDescription: "unknown message \(t)")
    }
  }

  public func encode(to encoder: any Encoder) throws {
    var c = encoder.container(keyedBy: K.self)
    switch self {
    case let .hello(v, incidentId, deviceId, role, caps):
      try c.encode("hello", forKey: .t)
      try c.encode(v, forKey: .v)
      try c.encode(incidentId, forKey: .incidentId)
      try c.encode(deviceId, forKey: .deviceId)
      try c.encode(role, forKey: .role)
      try c.encode(caps, forKey: .caps)
    case let .inventory(eventIds, blobs):
      try c.encode("inventory", forKey: .t)
      try c.encode(eventIds, forKey: .eventIds)
      try c.encode(blobs, forKey: .blobs)
    case let .want(eventIds, blobHashes):
      try c.encode("want", forKey: .t)
      try c.encode(eventIds, forKey: .eventIds)
      try c.encode(blobHashes, forKey: .blobHashes)
    case let .events(events):
      try c.encode("events", forKey: .t)
      try c.encode(events, forKey: .events)
    case let .blob(meta, dataB64):
      try c.encode("blob", forKey: .t)
      try c.encode(meta, forKey: .meta)
      try c.encode(dataB64, forKey: .dataB64)
    case let .ack(eventIds, blobHashes):
      try c.encode("ack", forKey: .t)
      try c.encode(eventIds, forKey: .eventIds)
      try c.encode(blobHashes, forKey: .blobHashes)
    }
  }
}
