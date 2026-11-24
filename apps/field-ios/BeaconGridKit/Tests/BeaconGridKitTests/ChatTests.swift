import Foundation
import Testing

@testable import BeaconGridKit

/// Port of the last test in packages/mesh-core/test/core.test.ts and of the catch-up tests in
/// apps/command-web/test/chatAi.test.ts.

@Test func messagesAndBroadcastsProjectAndABroadcastWithNoNamedIssuerIsIgnored() throws {
  func mk(_ type: String, _ author: String, _ payload: [String: JSONValue]) throws -> EventEnvelope {
    try createEnvelope(incidentId: "demo-quake-001", authorDeviceId: author, eventType: type, payload: payload)
  }
  let events = [
    try mk(
      "message.posted", "android-1",
      ["messageId": "m1", "text": "Need a chainsaw at the north road", "to": "all", "location": ["latE7": 1, "lonE7": 2, "accuracyM": 10, "simulated": true]]),
    try mk("message.posted", "web-1", ["messageId": "m2", "text": "On its way", "to": "android-1", "replyTo": "m1"]),
    try mk("message.posted", "web-1", ["messageId": "m3", "text": ""]),
    try mk(
      "broadcast.issued", "web-1",
      ["broadcastId": "b1", "text": "Avoid Elm St: mudslide", "priority": "urgent", "issuedBy": "Sam", "expiresAt": "2026-11-24T12:00:00.000Z"]),
    try mk("broadcast.issued", "android-1", ["broadcastId": "b2", "text": "All clear"]),
  ]
  let view = projectIncident(events.reversed())
  #expect(view.messages.keys.sorted() == ["m1", "m2"])
  #expect(view.messages["m1"]!.to == nil)
  #expect(view.messages["m2"]!.to == "android-1")
  #expect(view.messages["m2"]!.replyTo == "m1")
  #expect(view.messages["m1"]!.location == MessageLocation(latE7: 1, lonE7: 2, accuracyM: 10, simulated: true))
  #expect(Array(view.broadcasts.keys) == ["b1"])
  #expect(view.broadcasts["b1"]!.priority == "urgent")
}

@Test func aBroadcastWithoutExpiryLastsTwoHoursAndTheFirstIdWins() throws {
  let t0 = parseTimestamp("2026-11-24T10:00:00.000Z")!
  let a = try createEnvelope(
    incidentId: "i", authorDeviceId: "web-1", eventType: "broadcast.issued", payload: ["broadcastId": "b", "text": "first", "issuedBy": "Sam"], now: t0)
  let b = try createEnvelope(
    incidentId: "i", authorDeviceId: "web-1", eventType: "broadcast.issued", payload: ["broadcastId": "b", "text": "second", "issuedBy": "Sam"],
    now: t0.addingTimeInterval(60))
  let view = projectIncident([b, a])
  #expect(view.broadcasts["b"]!.text == "first")
  #expect(view.broadcasts["b"]!.expiresAt == "2026-11-24T12:00:00.000Z")
  #expect(activeBroadcasts(view, now: t0.addingTimeInterval(3600)).count == 1)
  #expect(activeBroadcasts(view, now: t0.addingTimeInterval(3 * 3600)).isEmpty)
}

private let now = parseTimestamp("2026-11-24T12:00:00.000Z")!
private func at(_ min: Double) -> String { isoTimestamp(now.addingTimeInterval(-min * 60)) }
private func msg(_ id: String, _ min: Double, _ text: String, author: String = "android-1", person: Bool = false) -> FieldMessage {
  FieldMessage(messageId: id, eventId: "e-\(id)", authorDeviceId: author, text: text, privacyClass: person ? "person_related" : "general", at: at(min))
}

@Test func catchUpCoversOthersGeneralMessagesAndBroadcastsSinceTheLastLookNewestFirst() {
  let input = catchUpInput(
    messages: [
      msg("old", 90, "old news"),
      msg("a", 20, "Need a chainsaw at the north road"),
      msg("mine", 10, "from this station", author: "web-1"),
      msg("p", 5, "Mrs X needs insulin", person: true),
    ],
    broadcasts: [
      FieldBroadcast(broadcastId: "b", eventId: "e-b", authorDeviceId: "web-2", issuedBy: "Sam", text: "Avoid Elm St: mudslide", priority: "urgent", expiresAt: at(-60), at: at(15))
    ],
    since: at(60), stationId: "web-1", now: now)
  #expect(input.ids == ["b", "a"])
  #expect(input.items.map { "\($0.n) \($0.kind) \($0.minutesAgo)" } == ["1 broadcast 15", "2 message 20"])
  #expect(input.personRelated == 1)
  let prompt = catchUpPrompt(input)
  #expect(!prompt.contains("insulin"))
  #expect(prompt.contains("1 person-related messages"))
  #expect(prompt.contains(#"{"n":1,"kind":"broadcast","from":"Sam","minutesAgo":15,"text":"Avoid Elm St: mudslide"}"#))
  #expect(prompt.hasSuffix("Answer with JSON only."))
  #expect(!catchUpPrompt(input, guided: true).contains("Answer with JSON only."))
}

@Test func catchUpKeepsOnlyPointsCitingARealItem() {
  let raw = #"{"points":[{"text":"Chainsaw needed on the north road","item":2},{"text":"x","item":9}],"needsReply":"Chainsaw request"}"#
  #expect(
    validateCatchUp(raw: raw, itemCount: 2)
      == CatchUpAnswer(points: [CatchUpPoint(text: "Chainsaw needed on the north road", item: 2)], needsReply: "Chainsaw request"))
  #expect(validateCatchUp(raw: "nope", itemCount: 2) == nil)
  // Typed answers (guided generation) get the same rules, including the forbidden patterns.
  let typed = CatchUpAnswer(
    points: [CatchUpPoint(text: "3 people trapped", item: 1), CatchUpPoint(text: "  Elm St   closed ", item: 1)], needsReply: "Call 415 555 0134")
  #expect(validateCatchUp(typed, itemCount: 1) == CatchUpAnswer(points: [CatchUpPoint(text: "Elm St closed", item: 1)], needsReply: ""))
}

@Test func unreadCountsOthersMessagesAfterTheReadMarkAndTheTimelineRunsOldestFirst() {
  var view = IncidentView()
  for m in [msg("a", 30, "one"), msg("b", 10, "two"), msg("c", 5, "mine", author: "ios-1")] { view.messages[m.messageId] = m }
  #expect(unreadMessages(view, deviceId: "ios-1", readAt: at(20)) == 1)
  #expect(unreadMessages(view, deviceId: "ios-1", readAt: "") == 2)
  #expect(chatTimeline(view).map(\.messageId) == ["a", "b", "c"])
  #expect(chatTimeline(view, limit: 2).map(\.messageId) == ["b", "c"])
}

/// Port of the device-names test in packages/mesh-core/test/core.test.ts.
@Test func aDeviceNamesOnlyItselfTheLatestNameWinsAndAnEmptyNameClearsIt() throws {
  func mk(_ author: String, _ name: String, _ minute: Int) throws -> EventEnvelope {
    try createEnvelope(
      incidentId: "demo-quake-001", authorDeviceId: author, eventType: "device.named", payload: ["name": .string(name)],
      now: parseTimestamp(String(format: "2026-11-24T10:%02d:00.000Z", minute))!)
  }
  let events = [
    try mk("android-1", "  Sam ·\nteam B  ", 1), try mk("android-1", "Sam, team B", 2), try mk("ios-1", "Ana", 1), try mk("ios-1", "", 3),
    try mk("web-1", String(repeating: "x", count: 60), 1),
  ]
  let view = projectIncident(events.reversed())
  #expect(view.deviceNames["android-1"]!.name == "Sam, team B")
  #expect(view.deviceNames["ios-1"] == nil)
  #expect(view.deviceNames["web-1"]!.name.count == 40)
  #expect(deviceLabel(view, "android-1") == "Sam, team B (android-1)")
  #expect(deviceLabel(view, "nobody") == "nobody")
  #expect(cleanDeviceName("  Sam ·\nteam B  ") == "Sam · team B")
  #expect(cleanDeviceName("a\u{7}b") == "a b")
}
