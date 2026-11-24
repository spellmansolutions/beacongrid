import Foundation
import Testing

@testable import BeaconGridKit

/// Ports of the SOS tests in packages/mesh-core/test/core.test.ts.

@Test func sosRaisedWithLocationAcknowledgedByANamedPersonResolvedByTheCaller() throws {
  let t0 = parseTimestamp("2026-11-24T10:00:00.000Z")!
  func mk(_ type: String, _ author: String, _ payload: [String: JSONValue], _ m: Double) throws -> EventEnvelope {
    try createEnvelope(incidentId: "demo-quake-001", authorDeviceId: author, eventType: type, payload: payload, now: t0.addingTimeInterval(m * 60))
  }
  let loc: JSONValue = ["latE7": 5, "lonE7": 6, "accuracyM": 10, "simulated": true]
  let events = [
    try mk("sos.raised", "ios-1", ["sosId": "s1", "location": loc, "battery": 40, "reasons": ["injured", "bogus"], "note": "Leg hurt"], 1),
    try mk("sos.acknowledged", "web-1", ["sosId": "s1", "by": "Sam"], 2),
    try mk("sos.acknowledged", "web-1", ["sosId": "s1", "by": "Sam again"], 3),
    try mk("sos.resolved", "android-1", ["sosId": "s1"], 4),  // not the caller, no name: ignored
    try mk("sos.resolved", "ios-1", ["sosId": "s1", "note": "OK now"], 5),
    try mk("device.checkin", "ios-1", ["reason": "sharing_off"], 0),
  ]
  let view = projectIncident(events.reversed())
  let s = try #require(view.sos["s1"])
  #expect(s.reasons == [.injured])
  #expect(s.battery == 40)
  #expect(s.note == "Leg hurt")
  #expect(s.acks.count == 1)
  #expect(s.acks.first?.by == "Sam")
  #expect(s.resolved?.deviceId == "ios-1")
  #expect(s.resolved?.by == "the caller")
  #expect(view.activeSos.isEmpty)
  #expect(view.team["ios-1"]?.position?.location.latE7 == 5, "an SOS updates the last known position")
  #expect(view.team["ios-1"]?.sharing == false, "without turning routine sharing on")
}

@Test func sosEventsJumpTheQueueWhenALinkOpens() async throws {
  let a = MeshNode(deviceId: "a", incidentId: "inc", role: .responder, caps: .none, store: MemoryStore())
  for i in 0..<120 { try await a.append("observation.created", ["observationId": .string("o\(i)"), "humanStatement": "x"]) }
  let sos = try await a.append("sos.raised", ["sosId": "s1", "reasons": ["trapped"]])
  let batches = Batches()
  await a.connectPeer("b", link: PeerLink { m in if case let .events(es) = m { batches.add(es.map(\.eventId)) } })
  await a.receive(from: "b", .hello(v: protocolVersion, incidentId: "inc", deviceId: "b", role: .responder, caps: .none))
  await a.receive(from: "b", .inventory(eventIds: [], blobs: []))
  let first = try #require(batches.all.first)
  #expect(first.first == sos.eventId)
  #expect(batches.all.count == 3, "121 events in batches of 50")
}

private final class Batches: @unchecked Sendable {
  private let lock = NSLock()
  private var items: [[String]] = []
  func add(_ ids: [String]) { lock.withLock { items.append(ids) } }
  var all: [[String]] { lock.withLock { items } }
}

@Test func distanceAndDirectionForAlerts() {
  let here = simLocation(0, 0)
  #expect(distanceAndDirection(from: here, to: simLocation(0, -120)) == "120 m N")
  #expect(distanceAndDirection(from: here, to: simLocation(100, 100)) == "141 m SE")
  #expect(distanceAndDirection(from: here, to: simLocation(5, 5)) == "here")
  #expect(distanceAndDirection(from: here, to: simLocation(-2000, 0)) == "2.0 km W")
}
