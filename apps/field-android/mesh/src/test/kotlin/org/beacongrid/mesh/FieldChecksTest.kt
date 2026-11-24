package org.beacongrid.mesh

import java.time.Instant
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.beacongrid.mesh.FieldChecks.BriefPoint
import org.beacongrid.mesh.FieldChecks.Personal
import org.beacongrid.mesh.FieldChecks.TaskBrief

/** Port of apps/command-web/test/fieldChecks.test.ts, plus the task-brief input builder. */
class FieldChecksTest {
  private val now = Instant.parse("2026-11-24T12:00:00.000Z")
  private val base = GeoPoint(377_749_000, -1_224_194_000)

  private fun obs(id: String, dNorth: Double, minutesAgo: Long, note: String, person: Boolean = false, located: Boolean = true) = FieldObservation(
    observationId = id, createdEventId = "ev-$id", authorDeviceId = "android-1",
    occurredAt = now.minusSeconds(minutesAgo * 60).toString(), kind = "note", humanStatement = note,
    privacyClass = if (person) "person_related" else "general", evidenceHashes = emptyList(),
    location = if (located) GeoPoint(base.latE7 + Math.round(dNorth / 111_320 * 1e7), base.lonE7) else null,
  )

  private fun json(vararg pairs: Pair<String, Json>) = Json.obj(*pairs).toJsonString()
  private fun answer(personal: Boolean, kinds: List<String>, redacted: String, photo: String, same: Int) = json(
    "personalDetails" to Json.of(personal), "personalKinds" to Json.strings(kinds), "redactedNote" to Json.of(redacted),
    "photoProblem" to Json.of(photo), "sameAsReport" to Json.of(same),
  )

  @Test fun `rules mask phones, emails and titled names, and leave places and damage alone`() {
    val r = FieldChecks.ruleCheck("Mrs Alvarez at 12 Elm Street needs insulin, call 415 555 0134 or a.b@example.org")
    assertEquals(listOf("email", "name", "phone"), r.kinds.sorted())
    assertEquals("[name] at 12 Elm Street needs insulin, call [phone] or [email]", r.redacted)
    assertEquals(emptyList(), FieldChecks.ruleCheck("Bridge on North Road: deck cracked near the east end").kinds)
    assertNull(FieldChecks.rulesOnlyPreSend("Trees down on 5th").personal)
  }

  @Test fun `nearby reports - general, recent and close only, nearest first, numbered`() {
    val list = listOf(obs("a", 250.0, 30, "Mud on the road"), obs("b", 50.0, 10, "Rocks across both lanes"), obs("c", 900.0, 5, "far"), obs("d", 20.0, 400, "old"), obs("e", 10.0, 5, "person", true))
    val near = FieldChecks.nearbyReports(list, base, now)
    assertEquals(listOf(listOf<Any>(1, "b", 50L, 10L), listOf<Any>(2, "a", 250L, 30L)), near.map { listOf(it.n, it.observationId, it.metres, it.minutesAgo) })
    val prompt = FieldChecks.preSendPrompt("x", false, near)
    assertFalse(Regex("obs-|observationId").containsMatchIn(prompt))
    assertTrue("""{"n":1,"minutesAgo":10,"metres":50,"category":"untagged","access":"unknown","note":"Rocks across both lanes"}""" in prompt)
    assertTrue(FieldChecks.nearbyReports(list, null, now).isEmpty())
  }

  @Test fun `the model can add personal findings but never clear what the rules found`() {
    val note = "Dr Patel says the clinic roof is leaking"
    val r = FieldChecks.validatePreSend(answer(false, emptyList(), "", "none", 0), note, false, emptyList())
    assertEquals(Personal(listOf("name"), "[name] says the clinic roof is leaking"), r.personal)

    val note2 = "Old Tom from the corner house is diabetic and alone"
    val r2 = FieldChecks.validatePreSend(answer(true, listOf("name", "health", "bogus"), "[name] from the corner house is [health] and alone", "none", 0), note2, false, emptyList())
    assertEquals(Personal(listOf("name", "health"), "[name] from the corner house is [health] and alone"), r2.personal)
  }

  @Test fun `a redaction that leaks or balloons is replaced by the rule mask, bad numbers and photo answers are ignored`() {
    val note = "Call Mr Jones on 415 555 0134 about the fallen tree"
    val leaky = FieldChecks.validatePreSend(answer(true, listOf("phone"), "Call [name] on 415 555 0134 about the fallen tree", "blurry", 5), note, false, emptyList())
    assertEquals("Call [name] on [phone] about the fallen tree", leaky.personal!!.redacted)
    assertEquals("none", leaky.photoProblem, "no photo attached")
    assertNull(leaky.sameAs, "no report 5")
    assertEquals("rules", FieldChecks.validatePreSend("not json", note, true, emptyList()).checkedBy)

    val balloon = FieldChecks.validatePreSend(answer(true, listOf("name"), "[name] " + "x".repeat(200), "none", 0), note, false, emptyList())
    assertEquals("Call [name] on [phone] about the fallen tree", balloon.personal!!.redacted)
  }

  @Test fun `a duplicate points at a real nearby report and a photo problem is kept when there is a photo`() {
    val near = FieldChecks.nearbyReports(listOf(obs("b", 50.0, 10, "Rocks across both lanes")), base, now)
    val r = FieldChecks.validatePreSend("```json\n" + answer(false, emptyList(), "", "too_dark", 1) + "\n```", "Rocks on the road", true, near)
    assertEquals("b", r.sameAs!!.observationId)
    assertEquals("too_dark", r.photoProblem)
    assertNull(r.personal)
    assertEquals("model", r.checkedBy)
    assertFalse(r.clean)
    assertTrue(FieldChecks.validatePreSend(answer(false, emptyList(), "", "none", 0), "Rocks on the road", true, near).clean)
  }

  @Test fun `task briefs keep only points citing a real report, with no unsafe text`() {
    val raw = json(
      "points" to Json.arr(
        Json.obj("text" to Json.of("Mudslide blocks both lanes"), "report" to Json.of(1)),
        Json.obj("text" to Json.of("Invented"), "report" to Json.of(7)),
        Json.obj("text" to Json.of("3 injured near the bridge"), "report" to Json.of(2)),
      ),
      "caution" to Json.of("Unknown whether the bridge holds"),
    )
    assertEquals(TaskBrief(listOf(BriefPoint("Mudslide blocks both lanes", 1)), "Unknown whether the bridge holds"), FieldChecks.validateTaskBrief(raw, 2))
    assertNull(FieldChecks.validateTaskBrief(json("points" to Json.arr(Json.obj("text" to Json.of("x"), "report" to Json.of(9))), "caution" to Json.of("")), 2))
    assertTrue(Regex("2 person-related reports").containsMatchIn(FieldChecks.taskBriefPrompt("Check the bridge", emptyList(), 2)))
    assertFalse("person-related" in FieldChecks.taskBriefPrompt("Check the bridge", emptyList(), 0))
  }

  @Test fun `a model redaction must only replace spans of the note - added words or stray placeholders are refused`() {
    val note = "Power lines down outside Mrs Alvarez house, she needs insulin, call her son on 415 555 0134"
    assertTrue(FieldChecks.onlyReplaces("Power lines down outside [name] house, she needs [health], call her son on [phone]", note))
    assertFalse(FieldChecks.onlyReplaces("Power lines down outside [name] house, she needs insulin, call [phone] [email], [address] [health]", note))
    assertFalse(FieldChecks.onlyReplaces("Power lines down near [name], everyone safe", note))
    assertFalse(FieldChecks.onlyReplaces(note, note), "no placeholder")
    assertTrue(FieldChecks.onlyReplaces("power  LINES down outside [name] house, she needs insulin, call her son on [phone]", note), "case and whitespace ignored")
    val r = FieldChecks.validatePreSend(
      answer(true, listOf("name", "phone", "health"), "Power lines down outside [name] house, she needs insulin, call [phone] [email], [address] [health]", "none", 0),
      note, false, emptyList(),
    )
    assertEquals("Power lines down outside [name] house, she needs insulin, call her son on [phone]", r.personal!!.redacted)
  }

  @Test fun `task brief input - cited first, then general reports within 400 m, person-related only counted`() {
    val all = listOf(
      obs("cited-unlocated", 0.0, 20, "Cited, no location", located = false),
      obs("cited", 100.0, 15, "Cited bridge crack"),
      obs("near", 120.0, 5, "Water over the road"),
      obs("mid", 450.0, 50, "Fallen pole"),
      obs("far", 700.0, 5, "Too far"),
      obs("person", 110.0, 5, "Someone trapped", person = true),
    ).associateBy { it.observationId }
    val task = FieldTask("t1", "ev-t1", "Check the bridge", null, "Cmdr", "open", now.toString(), listOf("cited-unlocated", "cited", "missing"))
    val input = FieldChecks.taskBriefInput(task, all, now)
    assertEquals(listOf("cited-unlocated", "cited", "near", "mid"), input.reports.map { it.observationId })
    assertEquals(listOf(1, 2, 3, 4), input.reports.map { it.n })
    assertEquals(listOf(null, 0L, 20L, 350L), input.reports.map { it.metres })
    assertEquals(listOf(20L, 15L, 5L, 50L), input.reports.map { it.minutesAgo })
    assertEquals(1, input.personRelatedNearby)
    val prompt = FieldChecks.taskBriefPrompt(task.description, input.reports, input.personRelatedNearby)
    assertFalse("Someone trapped" in prompt)
    assertTrue(""""metres":null""" in prompt)

    val many = (1..12).map { obs("o$it", it * 10.0, 5, "r$it") }.associateBy { it.observationId }
    val capped = FieldChecks.taskBriefInput(task.copy(observationIds = listOf("o1")), many, now)
    assertEquals(FieldChecks.TASK_BRIEF_MAX_REPORTS, capped.reports.size)
    assertNotNull(capped.reports.first().metres)
  }

  @Test fun `the model must show a redaction for its personal-detail finding to count`() {
    val clean = "Power lines down across the road, wires on the ground"
    fun ans(red: String, photo: String) = """{"personalDetails":true,"personalKinds":["name"],"redactedNote":"$red","photoProblem":"$photo","sameAsReport":0}"""
    assertNull(FieldChecks.validatePreSend(ans(clean, "none"), clean, true, emptyList()).personal)
    val r = FieldChecks.validatePreSend(ans("", "hazard_not_visible"), clean, true, emptyList())
    assertNull(r.personal)
    assertEquals("none", r.photoProblem)
  }
}
