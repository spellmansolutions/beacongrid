import Foundation

/// A one-way pipe to a peer. Transports (RadioSim, Nearby) provide it.
public struct PeerLink: Sendable {
  public let send: @Sendable (WireMessage) -> Void
  public init(send: @escaping @Sendable (WireMessage) -> Void) { self.send = send }
}

public struct PeerInfo: Sendable, Equatable, Hashable {
  public var deviceId: String
  public var role: Role
  public var caps: ModelCaps
  public var compatible: Bool
}

public enum MeshEvent: Sendable {
  /// A new event entered the journal. `from` is nil for locally authored events.
  case event(EventEnvelope, from: String?)
  case blob(BlobMeta, from: String?)
  case ack(eventId: String, peer: String)
  case peers([PeerInfo])
  case rejected(reason: String, from: String)
}

/// Events that travel ahead of everything else when a link opens.
public func isUrgent(_ e: EventEnvelope) -> Bool { e.eventType.hasPrefix("sos.") }

/// One device's view of RescueMesh, a port of packages/mesh-core/src/node.ts: an append-only
/// journal of immutable events plus store-and-forward sync with whichever peers are reachable.
/// The journal is a grow-only set keyed by eventId, so sync is idempotent and order-free.
/// Being an actor, messages are handled one at a time in arrival order.
public actor MeshNode {
  public nonisolated let deviceId: String
  public nonisolated let incidentId: String
  public nonisolated let role: Role
  public nonisolated let caps: ModelCaps
  public nonisolated let store: any JournalStore
  private let wantBlobs: Bool
  private let hopBudget: Int
  /// Signs every event this node authors (S6). Without one, events go out unsigned.
  private let signer: (any EventSigner)?
  /// Hops from the author for photos received this session; photos already on disk count as 0.
  private var blobHops: [String: Int] = [:]

  private struct PeerState {
    var link: PeerLink
    var info: PeerInfo?
    var knownEvents: Set<String> = []
    var knownBlobs: Set<String> = []
  }

  private var peers: [String: PeerState] = [:]
  private var listeners: [UUID: @Sendable (MeshEvent) -> Void] = [:]
  private let batchSize = 50

  public init(deviceId: String, incidentId: String, role: Role, caps: ModelCaps, store: any JournalStore, wantBlobs: Bool = true, hopBudget: Int = photoHopBudget, signer: (any EventSigner)? = nil) {
    self.deviceId = deviceId
    self.incidentId = incidentId
    self.role = role
    self.caps = caps
    self.store = store
    self.wantBlobs = wantBlobs
    self.hopBudget = hopBudget
    self.signer = signer
  }

  @discardableResult
  public func on(_ fn: @escaping @Sendable (MeshEvent) -> Void) -> UUID {
    let id = UUID()
    listeners[id] = fn
    return id
  }

  private func emit(_ e: MeshEvent) { for fn in listeners.values { fn(e) } }

  public func connectedPeers() -> [PeerInfo] { peers.values.compactMap(\.info) }

  // MARK: public API

  /// Author a new event: journal it durably, then offer it to every reachable peer.
  @discardableResult
  public func append(_ eventType: String, _ payload: [String: JSONValue], occurredAt: Date? = nil) async throws -> EventEnvelope {
    let unsigned = try createEnvelope(incidentId: incidentId, authorDeviceId: deviceId, eventType: eventType, payload: payload, occurredAt: occurredAt)
    let e = try signer.map { try unsigned.signed(with: $0) } ?? unsigned
    _ = try await store.putEvent(e)
    emit(.event(e, from: nil))
    forward([e], except: nil)
    return e
  }

  @discardableResult
  public func addBlob(mime: String, data: Data) async throws -> BlobMeta {
    let meta = BlobMeta(hash: sha256(data), mime: mime, size: data.count)
    if try await store.putBlob(meta, data) {
      emit(.blob(meta, from: nil))
      announce(meta, except: nil)
    }
    return meta
  }

  public func connectPeer(_ peerId: String, link: PeerLink) async {
    peers[peerId] = PeerState(link: link)
    link.send(.hello(v: protocolVersion, incidentId: incidentId, deviceId: deviceId, role: role, caps: caps))
    link.send(.inventory(eventIds: await store.listEventIds(), blobs: relayable(await store.listBlobs())))
  }

  public func disconnectPeer(_ peerId: String) {
    if peers.removeValue(forKey: peerId) != nil { emit(.peers(connectedPeers())) }
  }

  public func disconnectAll() {
    peers.removeAll()
    emit(.peers([]))
  }

  /// Called by a transport for every message from a peer.
  public func receive(from peerId: String, _ msg: WireMessage) async {
    guard peers[peerId] != nil else { return }
    if case let .hello(v, incident, device, role, caps) = msg {
      peers[peerId]?.info = PeerInfo(deviceId: device, role: role, caps: caps, compatible: v == protocolVersion && incident == incidentId)
      emit(.peers(connectedPeers()))
      return
    }
    // Nothing is exchanged with a peer from another incident or protocol version.
    guard peers[peerId]?.info?.compatible == true else { return }
    switch msg {
    case let .inventory(ids, blobs): await onInventory(peerId, ids, blobs)
    case let .want(ids, hashes): await onWant(peerId, ids, hashes)
    case let .events(events): await onEvents(peerId, events)
    case let .blob(meta, b64): await onBlob(peerId, meta, b64)
    case let .ack(ids, hashes): await onAck(peerId, ids, hashes)
    case .hello: break
    }
  }

  // MARK: protocol

  private func onInventory(_ peerId: String, _ eventIds: [String], _ blobs: [BlobMeta]) async {
    peers[peerId]?.knownEvents.formUnion(eventIds)
    peers[peerId]?.knownBlobs.formUnion(blobs.map(\.hash))
    let ours = await store.listEventIds()
    let oursSet = Set(ours)
    let wantEvents = eventIds.filter { !oursSet.contains($0) }
    var wantBlobHashes: [String] = []
    if wantBlobs {
      for b in blobs where (b.hops ?? 0) < hopBudget {
        if await store.getBlob(b.hash) == nil { wantBlobHashes.append(b.hash) }
      }
    }
    guard let link = peers[peerId]?.link else { return }
    if !wantEvents.isEmpty || !wantBlobHashes.isEmpty { link.send(.want(eventIds: wantEvents, blobHashes: wantBlobHashes)) }

    // Records first: push everything this peer is not known to hold.
    var toPush: [EventEnvelope] = []
    for id in ours where peers[peerId]?.knownEvents.contains(id) == false {
      if let e = await store.getEvent(id) { toPush.append(e) }
    }
    sendEvents(peerId, toPush)

    let unseen = relayable(await store.listBlobs()).filter { peers[peerId]?.knownBlobs.contains($0.hash) == false }
    if !unseen.isEmpty {
      peers[peerId]?.knownBlobs.formUnion(unseen.map(\.hash))
      peers[peerId]?.link.send(.inventory(eventIds: [], blobs: unseen))
    }
  }

  private func onWant(_ peerId: String, _ ids: [String], _ hashes: [String]) async {
    var events: [EventEnvelope] = []
    for id in ids { if let e = await store.getEvent(id) { events.append(e) } }
    sendEvents(peerId, events)
    for h in hashes {
      if let b = await store.getBlob(h) { peers[peerId]?.link.send(.blob(meta: withHops(b.meta), dataB64: b.data.base64EncodedString())) }
    }
  }

  private func onEvents(_ peerId: String, _ events: [EventEnvelope]) async {
    let fresh = await accept(events, from: peerId)
    var held: [String] = []
    for e in events where await store.getEvent(e.eventId) != nil {
      held.append(e.eventId)
      peers[peerId]?.knownEvents.insert(e.eventId)
    }
    if !held.isEmpty { peers[peerId]?.link.send(.ack(eventIds: held, blobHashes: [])) }
    forward(fresh, except: peerId)
  }

  /// Bring in events obtained outside the mesh. Verified like any other.
  @discardableResult
  public func importEvents(_ events: [EventEnvelope]) async -> Int {
    let fresh = await accept(events, from: nil)
    forward(fresh, except: nil)
    return fresh.count
  }

  private func accept(_ events: [EventEnvelope], from: String?) async -> [EventEnvelope] {
    var fresh: [EventEnvelope] = []
    for e in events {
      if case let .rejected(reason) = verifyEnvelope(e, incidentId: incidentId) {
        emit(.rejected(reason: reason, from: from ?? "import"))
        continue
      }
      if let existing = await store.getEvent(e.eventId) {
        if existing.contentHash != e.contentHash { emit(.rejected(reason: "eventId reused with different content", from: from ?? "import")) }
        continue
      }
      guard (try? await store.putEvent(e)) == true else { continue }
      fresh.append(e)
      emit(.event(e, from: from))
    }
    return fresh
  }

  private func onBlob(_ peerId: String, _ wire: BlobMeta, _ b64: String) async {
    let meta = wire.withoutHops
    let hops = max(wire.hops ?? 0, 0) + 1
    guard let data = Data(base64Encoded: b64) else { return emit(.rejected(reason: "blob not base64", from: peerId)) }
    guard sha256(data) == meta.hash, data.count == meta.size else { return emit(.rejected(reason: "blob hash mismatch", from: peerId)) }
    peers[peerId]?.knownBlobs.insert(meta.hash)
    let inserted = (try? await store.putBlob(meta, data)) ?? false
    if inserted || hops < (blobHops[meta.hash] ?? .max) { blobHops[meta.hash] = hops }
    peers[peerId]?.link.send(.ack(eventIds: [], blobHashes: [meta.hash]))
    if inserted {
      emit(.blob(meta, from: peerId))
      announce(meta, except: peerId)
    }
  }

  private func onAck(_ peerId: String, _ ids: [String], _ hashes: [String]) async {
    peers[peerId]?.knownBlobs.formUnion(hashes)
    for id in ids {
      peers[peerId]?.knownEvents.insert(id)
      if await store.getEvent(id) != nil {
        try? await store.addAck(id, peer: peerId)
        emit(.ack(eventId: id, peer: peerId))
      }
    }
  }

  private func sendEvents(_ peerId: String, _ events: [EventEnvelope]) {
    guard !events.isEmpty, let link = peers[peerId]?.link else { return }
    // A call for help jumps the queue: SOS events go in the first batch, whatever the backlog
    // (a stable partition, so everything else keeps its order).
    let events = events.filter(isUrgent) + events.filter { !isUrgent($0) }
    for start in stride(from: 0, to: events.count, by: batchSize) {
      let batch = Array(events[start..<min(start + batchSize, events.count)])
      peers[peerId]?.knownEvents.formUnion(batch.map(\.eventId))
      link.send(.events(batch))
    }
  }

  /// Store-and-forward: pass new events to every other compatible peer that lacks them.
  private func forward(_ events: [EventEnvelope], except: String?) {
    guard !events.isEmpty else { return }
    for (id, p) in peers where id != except && p.info?.compatible == true {
      sendEvents(id, events.filter { !p.knownEvents.contains($0.eventId) })
    }
  }

  /// Radio hops between this device and the author of a photo it holds (0 for its own).
  public func photoHops(_ hash: String) -> Int { blobHops[hash] ?? 0 }

  private func withHops(_ meta: BlobMeta) -> BlobMeta {
    BlobMeta(hash: meta.hash, mime: meta.mime, size: meta.size, hops: blobHops[meta.hash] ?? 0)
  }

  /// Photos at the end of their hop budget are not offered: their record is enough.
  private func relayable(_ blobs: [BlobMeta]) -> [BlobMeta] {
    blobs.map(withHops).filter { ($0.hops ?? 0) < hopBudget }
  }

  private func announce(_ meta: BlobMeta, except: String?) {
    let wire = withHops(meta)
    guard (wire.hops ?? 0) < hopBudget else { return }
    for (id, p) in peers where id != except && p.info?.compatible == true && !p.knownBlobs.contains(meta.hash) {
      peers[id]?.knownBlobs.insert(meta.hash)
      p.link.send(.inventory(eventIds: [], blobs: [wire]))
    }
  }
}
