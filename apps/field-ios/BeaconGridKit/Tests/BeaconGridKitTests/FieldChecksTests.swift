import Foundation
import Testing

@testable import BeaconGridKit

/// Port of apps/command-web/test/fieldChecks.test.ts (the reference contract), plus the iOS task-brief input.

private let now = parseTimestamp("2026-11-24T12:00:00.000Z")!
private let base = GeoPoint(latE7: 377_749_000, lonE7: -1_224_194_000)

private func obs(_ id: String, _ dNorth: Double, _ minutesAgo: Double, _ note: String, person: Bool = false) -> FieldObservation {
  let at = isoTimestamp(now.addingTimeInterval(-minutesAgo * 60))
  return FieldObservation(
    observationId: id, createdEventId: "ev-\(id)", authorDeviceId: "android-1", occurredAt: at, kind: "note", humanStatement: note,
    privacyClass: person ? "person_related" : "general", evidenceHashes: [],
    location: GeoPoint(latE7: base.latE7 + Int64((dNorth / 111_320 * 1e7).rounded()), lonE7: base.lonE7))
}

@Test func rulesMaskPhonesEmailsAndTitledNamesAndLeavePlacesAlone() {
  let r = ruleCheck("Mrs Alvarez at 12 Elm Street needs insulin, call 415 555 0134 or a.b@example.org")
  #expect(r.kinds.map(\.rawValue).sorted() == ["email", "name", "phone"])
  #expect(r.redacted == "[name] at 12 Elm Street needs insulin, call [phone] or [email]")
  #expect(ruleCheck("Bridge on North Road: deck cracked near the east end").kinds.isEmpty)
  #expect(rulesOnlyPreSend("Trees down on 5th").personal == nil)
}

@Test func nearbyReportsAreGeneralRecentAndCloseNearestFirstAndNumbered() {
  let list = [
    obs("a", 250, 30, "Mud on the road"), obs("b", 50, 10, "Rocks across both lanes"), obs("c", 900, 5, "far"), obs("d", 20, 400, "old"),
    obs("e", 10, 5, "person", person: true),
  ]
  let near = nearbyReports(list, at: base, now: now)
  #expect(near.map { "\($0.n) \($0.observationId) \($0.metres) \($0.minutesAgo)" } == ["1 b 50 10", "2 a 250 30"])
  let prompt = preSendPrompt(note: "x", hasPhoto: false, nearby: near, guided: true)
  #expect(!prompt.contains("obs-") && !prompt.contains("observationId"))
  #expect(prompt.contains(#"{"n":1,"minutesAgo":10,"metres":50,"category":"untagged","access":"unknown","note":"Rocks across both lanes"}"#))
  #expect(nearbyReports(list, at: nil, now: now).isEmpty)
}

@Test func theModelCanAddPersonalFindingsButNeverClearWhatTheRulesFound() {
  let note = "Dr Patel says the clinic roof is leaking"
  let r = validatePreSend(PreSendAnswer(personalDetails: false, personalKinds: [], redactedNote: "", sameAsReport: 0), note: note, hasPhoto: false, nearby: [])
  #expect(r.personal == RuleCheck(kinds: [.name], redacted: "[name] says the clinic roof is leaking"))

  let note2 = "Old Tom from the corner house is diabetic and alone"
  let r2 = validatePreSend(
    PreSendAnswer(
      personalDetails: true, personalKinds: ["name", "health", "bogus"], redactedNote: "[name] from the corner house is [health] and alone",
      sameAsReport: 0),
    note: note2, hasPhoto: false, nearby: [])
  #expect(r2.personal == RuleCheck(kinds: [.name, .health], redacted: "[name] from the corner house is [health] and alone"))
}

@Test func aRedactionThatLeaksOrBalloonsIsReplacedByTheRuleMask() {
  let note = "Call Mr Jones on 415 555 0134 about the fallen tree"
  let leaky = validatePreSend(
    PreSendAnswer(
      personalDetails: true, personalKinds: ["phone"], redactedNote: "Call [name] on 415 555 0134 about the fallen tree", photoProblem: "blurry",
      sameAsReport: 5),
    note: note, hasPhoto: false, nearby: [])
  #expect(leaky.personal?.redacted == "Call [name] on [phone] about the fallen tree")
  #expect(leaky.photoProblem == "none", "no photo attached")
  #expect(leaky.sameAs == nil, "no report 5")
  #expect(validatePreSend(nil, note: note, hasPhoto: true, nearby: []).checkedBy == .rules)

  let balloon = validatePreSend(
    PreSendAnswer(personalDetails: true, personalKinds: ["name"], redactedNote: String(repeating: "[name] ", count: 20), sameAsReport: 0),
    note: note, hasPhoto: false, nearby: [])
  #expect(balloon.personal?.redacted == "Call [name] on [phone] about the fallen tree")
  let unchanged = validatePreSend(
    PreSendAnswer(personalDetails: true, personalKinds: ["health"], redactedNote: "Old Tom is diabetic", sameAsReport: 0),
    note: "Old Tom is diabetic", hasPhoto: false, nearby: [])
  #expect(unchanged.personal == nil, "a finding the model does not show as a redaction does not count")
}

@Test func aDuplicatePointsAtARealNearbyReportAndAPhotoProblemIsKeptWithAPhoto() {
  let near = nearbyReports([obs("b", 50, 10, "Rocks across both lanes")], at: base, now: now)
  let r = validatePreSend(
    PreSendAnswer(personalDetails: false, personalKinds: [], redactedNote: "", photoProblem: "too_dark", sameAsReport: 1),
    note: "Rocks on the road", hasPhoto: true, nearby: near)
  #expect(r.sameAs?.observationId == "b")
  #expect(r.photoProblem == "too_dark")
  #expect(r.personal == nil)
  #expect(r.checkedBy == .model)
}

@Test func taskBriefsKeepOnlyPointsCitingARealReportWithNoUnsafeText() {
  let ok = validateTaskBrief(
    TaskBriefAnswer(
      points: [
        BriefPoint(text: "Mudslide blocks both lanes", report: 1), BriefPoint(text: "Invented", report: 7),
        BriefPoint(text: "3 injured near the bridge", report: 2),
      ],
      caution: "Unknown whether the bridge holds"),
    reportCount: 2)
  #expect(ok == TaskBriefAnswer(points: [BriefPoint(text: "Mudslide blocks both lanes", report: 1)], caution: "Unknown whether the bridge holds"))
  #expect(validateTaskBrief(TaskBriefAnswer(points: [BriefPoint(text: "x", report: 9)], caution: ""), reportCount: 2) == nil)
  #expect(taskBriefPrompt(task: "Check the bridge", reports: [], personRelatedNearby: 2).contains("2 person-related reports"))
  let capped = validateTaskBrief(
    TaskBriefAnswer(points: (1...5).map { BriefPoint(text: "  point\n \($0) ", report: 1) }, caution: "Call 415 555 0134"), reportCount: 1)
  #expect(capped?.points.map(\.text) == ["point 1", "point 2", "point 3"])
  #expect(capped?.caution == "")
}

@Test func aModelRedactionMustOnlyReplaceSpansOfTheNote() {
  let note = "Power lines down outside Mrs Alvarez house, she needs insulin, call her son on 415 555 0134"
  #expect(onlyReplaces("Power lines down outside [name] house, she needs [health], call her son on [phone]", note))
  #expect(!onlyReplaces("Power lines down outside [name] house, she needs insulin, call [phone] [email], [address] [health]", note))
  #expect(!onlyReplaces("Power lines down near [name], everyone safe", note))
  #expect(!onlyReplaces(note, note), "no placeholder")
  let r = validatePreSend(
    PreSendAnswer(
      personalDetails: true, personalKinds: ["name", "phone", "health"],
      redactedNote: "Power lines down outside [name] house, she needs insulin, call [phone] [email], [address] [health]", sameAsReport: 0),
    note: note, hasPhoto: false, nearby: [])
  #expect(r.personal?.redacted == "Power lines down outside [name] house, she needs insulin, call her son on [phone]")
}

@Test func theModelMustShowARedactionForItsPersonalFindingToCount() {
  let clean = "Power lines down across the road, wires on the ground"
  let r = validatePreSend(
    PreSendAnswer(personalDetails: true, personalKinds: ["name", "phone"], redactedNote: clean, sameAsReport: 0), note: clean, hasPhoto: true, nearby: [])
  #expect(r.personal == nil)
  let r2 = validatePreSend(
    PreSendAnswer(personalDetails: true, personalKinds: ["name"], redactedNote: "", photoProblem: "hazard_not_visible", sameAsReport: 0),
    note: clean, hasPhoto: true, nearby: [])
  #expect(r2.personal == nil)
  #expect(r2.photoProblem == "none", "hazard_not_visible is no longer a photo problem")
}

@Test func taskBriefInputPutsCitedReportsFirstThenNearbyGeneralOnesAndOnlyCountsPersonRelated() {
  var all: [String: FieldObservation] = [:]
  for o in [
    obs("cited", 0, 20, "Bridge deck cracked"), obs("near", 100, 5, "Water over the road"), obs("far", 900, 5, "far away"),
    obs("person", 50, 5, "someone trapped", person: true), obs("near2", 300, 50, "Power line down"),
  ] { all[o.observationId] = o }
  let task = FieldTask(
    taskId: "t1", eventId: "e1", description: "Check the bridge", assigneeDeviceId: nil, approvedBy: "Lee", status: "open", createdAt: "",
    observationIds: ["missing", "cited"])
  let input = taskBriefInput(task: task, observations: all, now: now)
  #expect(input.reports.map { "\($0.n) \($0.observationId) \($0.metres.map(String.init) ?? "-") \($0.minutesAgo)" } == [
    "1 cited 0 20", "2 near 100 5", "3 near2 300 50",
  ])
  #expect(input.personRelatedNearby == 1)
  let prompt = taskBriefPrompt(task: task.description, reports: input.reports, personRelatedNearby: input.personRelatedNearby, guided: true)
  #expect(!prompt.contains("observationId") && !prompt.contains("someone trapped") && !prompt.contains("JSON only"))
}
