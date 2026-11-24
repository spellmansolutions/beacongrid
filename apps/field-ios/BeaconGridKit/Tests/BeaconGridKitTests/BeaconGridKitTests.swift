import Foundation
import Testing

@testable import BeaconGridKit

/// Repository root, found from this file's location (apps/field-ios/BeaconGridKit/Tests/BeaconGridKitTests/).
let repoRoot = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appending(path: "../../../../..").standardized

func fixture(_ name: String) throws -> Data {
  try Data(contentsOf: repoRoot.appending(path: "packages/event-schema/fixtures/\(name)"))
}

struct Vector: Decodable {
  var name: String
  var input: JSONValue
  var canonical: String
  var sha256: String
}

@Test func canonicalVectorsMatchTypeScriptByteForByte() throws {
  struct File: Decodable { var vectors: [Vector] }
  let file = try JSONDecoder().decode(File.self, from: try fixture("canonical-vectors.json"))
  #expect(file.vectors.count >= 5)
  for v in file.vectors {
    #expect(try canonicalJSON(v.input) == v.canonical, "\(v.name)")
    #expect(sha256(v.canonical) == v.sha256, "\(v.name)")
  }
}

@Test func nonIntegersCannotBeCanonicalised() {
  #expect(throws: CanonicalError.self) { try canonicalJSON(.object(["lat": .double(37.7749)])) }
}

@Test func envelopesSealedInTypeScriptVerifyInSwiftAndTamperingIsCaught() throws {
  struct File: Decodable {
    var incidentId: String
    var events: [EventEnvelope]
    var tampered: EventEnvelope
  }
  let file = try JSONDecoder().decode(File.self, from: try fixture("sealed-events.json"))
  #expect(file.events.count == 4)
  for e in file.events { #expect(verifyEnvelope(e, incidentId: file.incidentId) == .ok, "\(e.eventType)") }
  #expect(verifyEnvelope(file.tampered, incidentId: file.incidentId) == .rejected("contentHash mismatch"))
  #expect(verifyEnvelope(file.events[0], incidentId: "other") == .rejected("wrong incident"))
}

@Test func swiftSealedEnvelopesRoundTripThroughJSON() throws {
  let e = try createEnvelope(
    incidentId: "demo-quake-001", authorDeviceId: "ios-sim",
    eventType: "observation.created",
    payload: ["observationId": "obs-1", "humanStatement": "Bridge deck cracked — “closed”\n", "location": ["latE7": 377749000, "lonE7": -1224194000]])
  let data = try JSONEncoder().encode(e)
  let back = try JSONDecoder().decode(EventEnvelope.self, from: data)
  #expect(back == e)
  #expect(verifyEnvelope(back, incidentId: "demo-quake-001") == .ok)
  #expect(String(data: data, encoding: .utf8)!.contains("\"signature\":null"))
  #expect(e.occurredAt.hasSuffix("Z") && e.occurredAt.count == 24, "toISOString format")
}

// MARK: mesh

/// Links two nodes through ordered, JSON-round-tripped queues, like the real transport:
/// both sides learn of each other first (peer_up), then frames flow in order.
func link(_ a: MeshNode, _ b: MeshNode) async {
  let (toB, toBIn) = AsyncStream<WireMessage>.makeStream()
  let (toA, toAIn) = AsyncStream<WireMessage>.makeStream()
  let wire: @Sendable (WireMessage) -> WireMessage = { try! JSONDecoder().decode(WireMessage.self, from: JSONEncoder().encode($0)) }
  await a.connectPeer(b.deviceId, link: PeerLink { toBIn.yield(wire($0)) })
  await b.connectPeer(a.deviceId, link: PeerLink { toAIn.yield(wire($0)) })
  Task { for await m in toB { await b.receive(from: a.deviceId, m) } }
  Task { for await m in toA { await a.receive(from: b.deviceId, m) } }
}

func settle() async { try? await Task.sleep(for: .milliseconds(300)) }

@Test func twoNodesConvergeRecordsAndPhotosAndAcknowledge() async throws {
  let a = MeshNode(deviceId: "ios-1", incidentId: "inc", role: .responder, caps: .text, store: MemoryStore())
  let b = MeshNode(deviceId: "web-1", incidentId: "inc", role: .commander, caps: .imageText, store: MemoryStore())
  let photo = Data(repeating: 7, count: 2048)
  let meta = try await a.addBlob(mime: "image/jpeg", data: photo)
  let e = try await a.append("observation.created", ["observationId": "o1", "kind": "photo", "evidenceHashes": [.string(meta.hash)]])
  await link(a, b)
  await settle()
  #expect(await b.store.getEvent(e.eventId) == e)
  #expect(await b.store.getBlob(meta.hash)?.data == photo)
  #expect(await a.store.getAcks(e.eventId) == ["web-1"])
}

@Test func storeAndForwardAcrossALineAndReplayIsIdempotent() async throws {
  let a = MeshNode(deviceId: "a", incidentId: "inc", role: .responder, caps: .none, store: MemoryStore())
  let b = MeshNode(deviceId: "b", incidentId: "inc", role: .responder, caps: .none, store: MemoryStore())
  let c = MeshNode(deviceId: "c", incidentId: "inc", role: .commander, caps: .none, store: MemoryStore())
  await link(a, b)
  await link(b, c)
  await settle()
  let e = try await a.append("observation.created", ["observationId": "o1", "kind": "note"])
  await settle()
  #expect(await c.store.getEvent(e.eventId) != nil, "a → b → c")
  for _ in 0..<10 { await c.importEvents([e]) }
  #expect(await c.store.allEvents().count == 1)
}

@Test func hopBudgetLetsARecordCrossFiveHopsButItsPhotoOnlyThree() async throws {
  let nodes = (0...5).map { MeshNode(deviceId: "n\($0)", incidentId: "inc", role: .responder, caps: .none, store: MemoryStore()) }
  for i in 0..<5 { await link(nodes[i], nodes[i + 1]) }
  await settle()
  let meta = try await nodes[0].addBlob(mime: "image/jpeg", data: Data(repeating: 3, count: 512))
  let e = try await nodes[0].append("observation.created", ["observationId": "o1", "kind": "photo", "evidenceHashes": .array([.string(meta.hash)])])
  await settle()
  for n in nodes { #expect(await n.store.getEvent(e.eventId) != nil) }
  var has: [Bool] = []
  for n in nodes { has.append(await n.store.getBlob(meta.hash) != nil) }
  #expect(has == [true, true, true, true, false, false])
  var hops: [Int] = []
  for n in nodes.prefix(4) { hops.append(await n.photoHops(meta.hash)) }
  #expect(hops == [0, 1, 2, 3])
  #expect(await nodes[3].store.getBlob(meta.hash)?.meta.hops == nil, "hop count is never stored")
}

@Test func tamperedAndForeignEventsAreRejected() async throws {
  let a = MeshNode(deviceId: "a", incidentId: "inc", role: .responder, caps: .none, store: MemoryStore())
  var bad = try createEnvelope(incidentId: "inc", authorDeviceId: "x", eventType: "task.created", payload: ["taskId": "t", "approvedBy": "me"])
  bad.payload["approvedBy"] = "attacker"
  let foreign = try createEnvelope(incidentId: "other", authorDeviceId: "x", eventType: "observation.created", payload: [:])
  #expect(await a.importEvents([bad, foreign]) == 0)
}

@Test func projectionMatchesTheTypeScriptRules() throws {
  struct File: Decodable { var events: [EventEnvelope] }
  let file = try JSONDecoder().decode(File.self, from: try fixture("sealed-events.json"))
  let v = projectIncident(file.events.reversed())
  let obs = try #require(v.observations["obs-001"])
  #expect(obs.suggestions.first?.route == "ON_DEVICE")
  #expect(obs.suggestions.first?.inferredByDeviceId == "laptop-01", "inference followed the mesh")
  #expect(obs.confirmed?.disposition == "edited")
  #expect(v.tasks["task-001"]?.approvedBy == "demo-commander")
  let unapproved = try createEnvelope(incidentId: "demo-quake-001", authorDeviceId: "ai", eventType: "task.created", payload: ["taskId": "t2", "description": "x"])
  #expect(projectIncident([unapproved]).tasks.isEmpty, "AI can never dispatch")
}

// MARK: signing (S6)

@Test func signaturesMadeInTypeScriptVerifyInSwiftAndARehashedForgeryIsRejected() throws {
  struct File: Decodable {
    var incidentId: String
    var events: [EventEnvelope]
    var forged: EventEnvelope
  }
  let file = try JSONDecoder().decode(File.self, from: try fixture("signed-events.json"))
  #expect(file.events.count == 4)
  for e in file.events {
    #expect(verifySignature(e), "\(e.eventType)")
    #expect(verifyEnvelope(e, incidentId: file.incidentId) == .ok)
  }
  #expect(try file.forged.computeContentHash() == file.forged.contentHash, "the forger fixed up the hash")
  #expect(verifyEnvelope(file.forged, incidentId: file.incidentId) == .rejected("bad signature"))
}

@Test func swiftSignsInTheSharedWireFormatAndItsNodeSignsWhatItAuthors() async throws {
  let node = MeshNode(deviceId: "ios-sig", incidentId: "demo-quake-001", role: .responder, caps: .none, store: MemoryStore(), signer: SoftwareSigner())
  let e = try await node.append("observation.created", ["observationId": "o1", "humanStatement": "Bridge out"])
  let sig = try #require(e.signature)
  #expect(sig.range(of: "^es256:[A-Za-z0-9_-]{87}\\.[A-Za-z0-9_-]{86}$", options: .regularExpression) != nil)
  let back = try JSONDecoder().decode(EventEnvelope.self, from: try JSONEncoder().encode(e))
  #expect(verifyEnvelope(back, incidentId: "demo-quake-001") == .ok)
  var altered = back
  altered.payload["humanStatement"] = "Bridge fine"
  altered.contentHash = try altered.computeContentHash()
  #expect(verifyEnvelope(altered, incidentId: "demo-quake-001") == .rejected("bad signature"))
  var garbage = back
  garbage.signature = "es256:abc.def"
  #expect(verifyEnvelope(garbage, incidentId: "demo-quake-001") == .rejected("bad signature"))
}
