import Foundation

/// The durable local journal: the source of truth for capture and mesh forwarding.
/// Events are immutable and keyed by eventId; blobs are content-addressed; acks are a set.
public protocol JournalStore: Sendable {
  /// Returns true if the event was new. Never overwrites an existing eventId.
  func putEvent(_ e: EventEnvelope) async throws -> Bool
  func getEvent(_ id: String) async -> EventEnvelope?
  func listEventIds() async -> [String]
  func allEvents() async -> [EventEnvelope]
  func putBlob(_ meta: BlobMeta, _ data: Data) async throws -> Bool
  func getBlob(_ hash: String) async -> (meta: BlobMeta, data: Data)?
  func listBlobs() async -> [BlobMeta]
  func addAck(_ eventId: String, peer: String) async throws
  func getAcks(_ eventId: String) async -> [String]
}

public actor MemoryStore: JournalStore {
  private var events: [String: EventEnvelope] = [:]
  private var blobs: [String: (BlobMeta, Data)] = [:]
  private var acks: [String: Set<String>] = [:]
  public init() {}
  public func putEvent(_ e: EventEnvelope) -> Bool {
    if events[e.eventId] != nil { return false }
    events[e.eventId] = e
    return true
  }
  public func getEvent(_ id: String) -> EventEnvelope? { events[id] }
  public func listEventIds() -> [String] { Array(events.keys) }
  public func allEvents() -> [EventEnvelope] { Array(events.values) }
  public func putBlob(_ meta: BlobMeta, _ data: Data) -> Bool {
    if blobs[meta.hash] != nil { return false }
    blobs[meta.hash] = (meta, data)
    return true
  }
  public func getBlob(_ hash: String) -> (meta: BlobMeta, data: Data)? { blobs[hash].map { ($0.0, $0.1) } }
  public func listBlobs() -> [BlobMeta] { blobs.values.map(\.0) }
  public func addAck(_ eventId: String, peer: String) { acks[eventId, default: []].insert(peer) }
  public func getAcks(_ eventId: String) -> [String] { Array(acks[eventId] ?? []) }
}

/// File-backed journal: one JSON file per event, one file per blob, written atomically.
/// Survives app termination; a force-quit never loses a saved report.
public actor FileStore: JournalStore {
  private let root: URL
  private var events: [String: EventEnvelope] = [:]
  private var blobMetas: [String: BlobMeta] = [:]
  private var acks: [String: Set<String>] = [:]

  public init(directory: URL) throws {
    root = directory
    let fm = FileManager.default
    for sub in ["events", "blobs"] {
      try fm.createDirectory(at: directory.appending(path: sub), withIntermediateDirectories: true)
    }
    let dec = JSONDecoder()
    for url in (try? fm.contentsOfDirectory(at: directory.appending(path: "events"), includingPropertiesForKeys: nil)) ?? [] {
      if let d = try? Data(contentsOf: url), let e = try? dec.decode(EventEnvelope.self, from: d) { events[e.eventId] = e }
    }
    for url in (try? fm.contentsOfDirectory(at: directory.appending(path: "blobs"), includingPropertiesForKeys: nil)) ?? []
    where url.pathExtension == "json" {
      if let d = try? Data(contentsOf: url), let m = try? dec.decode(BlobMeta.self, from: d) { blobMetas[m.hash] = m }
    }
    if let d = try? Data(contentsOf: directory.appending(path: "acks.json")),
      let a = try? dec.decode([String: [String]].self, from: d)
    {
      acks = a.mapValues(Set.init)
    }
  }

  private func hex(_ hash: String) -> String { String(hash.dropFirst("sha256:".count)) }

  public func putEvent(_ e: EventEnvelope) throws -> Bool {
    if events[e.eventId] != nil { return false }
    try JSONEncoder().encode(e).write(to: root.appending(path: "events/\(e.eventId).json"), options: .atomic)
    events[e.eventId] = e
    return true
  }
  public func getEvent(_ id: String) -> EventEnvelope? { events[id] }
  public func listEventIds() -> [String] { Array(events.keys) }
  public func allEvents() -> [EventEnvelope] { Array(events.values) }

  public func putBlob(_ meta: BlobMeta, _ data: Data) throws -> Bool {
    if blobMetas[meta.hash] != nil { return false }
    try data.write(to: root.appending(path: "blobs/\(hex(meta.hash)).bin"), options: .atomic)
    try JSONEncoder().encode(meta).write(to: root.appending(path: "blobs/\(hex(meta.hash)).json"), options: .atomic)
    blobMetas[meta.hash] = meta
    return true
  }
  public func getBlob(_ hash: String) -> (meta: BlobMeta, data: Data)? {
    guard let m = blobMetas[hash], let d = try? Data(contentsOf: root.appending(path: "blobs/\(hex(hash)).bin")) else { return nil }
    return (m, d)
  }
  public func listBlobs() -> [BlobMeta] { Array(blobMetas.values) }

  public func addAck(_ eventId: String, peer: String) throws {
    guard acks[eventId, default: []].insert(peer).inserted else { return }
    try JSONEncoder().encode(acks.mapValues(Array.init)).write(to: root.appending(path: "acks.json"), options: .atomic)
  }
  public func getAcks(_ eventId: String) -> [String] { Array(acks[eventId] ?? []) }

  /// Delete everything (demo reset).
  public static func wipe(directory: URL) throws {
    if FileManager.default.fileExists(atPath: directory.path) { try FileManager.default.removeItem(at: directory) }
  }
}
