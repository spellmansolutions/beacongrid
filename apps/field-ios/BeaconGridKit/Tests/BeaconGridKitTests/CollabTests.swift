import Foundation
import Testing

@testable import BeaconGridKit

/// Ports of the comments/report-back and place-notes tests in packages/mesh-core/test/core.test.ts.

private let t0 = parseTimestamp("2026-11-24T10:00:00.000Z")!

private func mk(_ type: String, _ author: String, _ payload: [String: JSONValue], _ m: Double) throws -> EventEnvelope {
  try createEnvelope(incidentId: "demo-quake-001", authorDeviceId: author, eventType: type, payload: payload, now: t0.addingTimeInterval(m * 60))
}

@Test func commentsTaskKindsAndReportBacksFollowUpLinks() throws {
  let events = [
    try mk("observation.created", "a", ["observationId": "o1", "humanStatement": "Road blocked"], 1),
    try mk("task.created", "web", ["taskId": "t1", "description": "Clear it", "observationIds": ["o1"], "approvedBy": "Sam", "kind": "clear_route"], 2),
    try mk("task.created", "web", ["taskId": "t2", "description": "x", "observationIds": [], "approvedBy": "Sam", "kind": "nonsense"], 2),
    try mk("comment.added", "b", ["commentId": "c1", "target": ["type": "observation", "id": "o1"], "text": "Still blocked at 10:05"], 5),
    try mk("comment.added", "b", ["commentId": "c2", "target": ["type": "bogus", "id": "o1"], "text": "x"], 6),
    try mk("observation.created", "b", ["observationId": "o2", "humanStatement": "Cleared, one lane open", "followsUp": "o1", "taskId": "t1"], 30),
    try mk("task.status", "b", ["taskId": "t1", "status": "done", "outcome": "cleared", "note": "Moved the tree", "reportObservationId": "o2"], 31),
  ]
  let view = projectIncident(events.reversed())
  #expect(view.tasks["t1"]?.kind == .clear_route)
  #expect(view.tasks["t2"]?.kind == .check)
  #expect(view.tasks["t1"]?.outcome?.outcome == .cleared)
  #expect(view.tasks["t1"]?.outcome?.reportObservationId == "o2")
  #expect(view.observations["o1"]?.followUpIds == ["o2"])
  #expect(view.observations["o2"]?.followsUp == "o1")
  #expect(view.comments["observation:o1"]?.map(\.commentId) == ["c1"])
}

@Test func privateAndMissingReportSourcesCloseCloudAIRoutes() throws {
  let privateReport = try mk("observation.created", "a", ["observationId": "private", "privacyClass": "person_related"], 1)
  let publicReport = try mk("observation.created", "a", ["observationId": "public"], 1)
  let task = try mk("task.created", "web", ["taskId": "t", "observationIds": ["public", "private"], "approvedBy": "Sam"], 2)
  let child = try mk("observation.created", "b", ["observationId": "child", "taskId": "t"], 3)
  for events in [[child, task, publicReport, privateReport], [child, task, publicReport]] {
    let view = projectIncident(events)
    let projectedTask = try #require(view.tasks["t"])
    #expect(projectedTask.cloudRestricted)
    #expect(view.observations["child"]?.cloudRestricted == true)
    #expect(view.observations["public"]?.cloudRestricted == false)
    #expect(taskBriefInput(task: projectedTask, observations: view.observations, now: t0).reports.map(\.observationId) == ["public"])
  }
}

@Test func placeNotesRetiredOnlyByANamedPersonOrTheAuthorFilteredByPriorityDistanceAndKind() throws {
  let events = [
    try mk("place.pinned", "a", ["placeId": "p1", "kind": "hazard", "priority": "urgent", "title": "Gas leak", "location": simLocation(0, -400).json], 1),
    try mk("place.pinned", "a", ["placeId": "p2", "kind": "resource", "priority": "normal", "title": "Water point", "location": simLocation(50, 0).json], 2),
    try mk("place.pinned", "b", ["placeId": "p3", "kind": "closed", "priority": "high", "title": "Bridge closed", "location": simLocation(0, 80).json], 3),
    try mk("place.pinned", "b", ["placeId": "p4", "kind": "info", "title": "no location"], 3),
    try mk("place.retired", "c", ["placeId": "p3"], 4),  // no name, not the author: ignored
    try mk("place.retired", "c", ["placeId": "p2", "by": "Sam", "note": "dry"], 5),
  ]
  let view = projectIncident(events)
  #expect(view.places["p4"] == nil)
  #expect(view.places["p3"]?.retired == nil)
  #expect(view.places["p2"]?.retired?.by == "Sam")
  let here = simLocation(0, 0)
  let near = filterPlaces(view.places.values, PlaceFilter(from: here))
  #expect(near.map(\.place.placeId) == ["p1", "p3"])
  #expect(near.map(\.distanceM) == [400, 80])
  #expect(filterPlaces(view.places.values, PlaceFilter(maxDistanceM: 100, from: here)).map(\.place.placeId) == ["p3"])
  #expect(
    filterPlaces(view.places.values, PlaceFilter(priorities: [.high, .normal], includeRetired: true)).map(\.place.placeId) == ["p3", "p2"])
  #expect(filterPlaces(view.places.values, PlaceFilter(kinds: [.hazard])).map(\.place.placeId) == ["p1"])
}

@Test func aRetirementByThePinsAuthorNeedsNoName() throws {
  let events = [
    try mk("place.pinned", "a", ["placeId": "p1", "title": "Meet here", "kind": "meeting_point", "location": simLocation(0, 0).json], 1),
    try mk("place.retired", "a", ["placeId": "p1"], 2),
  ]
  let view = projectIncident(events)
  #expect(view.places["p1"]?.retired?.by == "its author")
  #expect(TaskOutcome.unreachable.taskStatus == "unable")
  #expect(TaskOutcome.not_found.taskStatus == "done")
}
