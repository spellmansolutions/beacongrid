import Foundation
import Testing

@testable import BeaconGridKit

/// Port of the "team roster" test in packages/mesh-core/test/core.test.ts, plus simLocation.

@Test func teamRosterLastHeardLastKnownPositionSharingBatteryAndRollCallAnswers() throws {
  let t0 = parseTimestamp("2026-11-24T10:00:00.000Z")!
  func t(_ m: Double) -> Date { t0.addingTimeInterval(m * 60) }
  func mk(_ type: String, _ author: String, _ payload: [String: JSONValue], _ m: Double) throws -> EventEnvelope {
    try createEnvelope(incidentId: "demo-quake-001", authorDeviceId: author, eventType: type, payload: payload, now: t(m))
  }
  func loc(_ n: Int64) -> JSONValue { ["latE7": .int(n), "lonE7": .int(n), "accuracyM": 10, "simulated": true] }
  let events = [
    try mk("observation.created", "seed-team-a", ["observationId": "o0", "location": loc(9)], 0),
    try mk("device.checkin", "android-1", ["location": loc(1), "battery": 81, "reason": "start"], 1),
    try mk("observation.created", "android-1", ["observationId": "o1", "privacyClass": "general", "location": loc(2)], 3),
    try mk("observation.created", "android-1", ["observationId": "o2", "privacyClass": "person_related", "location": loc(3)], 4),
    try mk("rollcall.requested", "web-1", ["rollCallId": "rc1", "issuedBy": "Sam"], 5),
    try mk("device.checkin", "ios-1", ["reason": "rollcall", "rollCallId": "rc1"], 4),  // clock behind, still counts
    try mk("device.checkin", "android-1", ["location": loc(4), "reason": "rollcall", "rollCallId": "rc1", "battery": 140], 6),
  ]
  let view = projectIncident(events.reversed())
  #expect(view.team.keys.sorted() == ["android-1", "ios-1", "web-1"])
  let a = try #require(view.team["android-1"])
  #expect(a.position?.location.latE7 == 4)
  #expect(a.position?.source == .checkin)
  #expect(a.battery == 81, "out-of-range battery ignored")
  #expect(a.lastEventAt == isoTimestamp(t(6)))
  #expect(view.team["ios-1"]?.sharing == false)
  #expect(view.team["ios-1"]?.position == nil)
  #expect(view.rollCalls["rc1"]?.answers.keys.sorted() == ["android-1", "ios-1"])
  #expect(latestRollCall(view)?.issuedBy == "Sam")
}

@Test func simLocationMatchesTheTypeScriptPort() {
  let c = simLocation(0, 0)
  #expect(c == MessageLocation(latE7: 377_749_000, lonE7: -1_224_194_000, accuracyM: 10, simulated: true))
  // 111.32 m south is 0.001° of latitude; east moves longitude only.
  #expect(simLocation(0, 111.32).latE7 == 377_739_000)
  let east = simLocation(300, 0)
  #expect(east.latE7 == c.latE7)
  #expect(east.lonE7 == -1_224_159_905)
  // Values computed with the TypeScript simLocation.
  let sw = simLocation(-250, 420)
  #expect(sw.latE7 == 377_711_271 && sw.lonE7 == -1_224_222_412)
  #expect(SimPosition(x: 0, y: 0).distance(to: SimPosition(x: 60, y: 80)) == 100)
  #expect(checkinIntervalMs == 300_000 && checkinMoveM == 100)
}
