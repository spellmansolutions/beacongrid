package org.beacongrid.mesh

import java.time.Instant
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Mirrors the "team roster" test in packages/mesh-core/test/core.test.ts, plus simLocation. */
class TeamTest {
  private fun t(m: Long) = Instant.parse("2026-11-24T10:00:00.000Z").plusSeconds(m * 60)
  private fun mk(type: String, author: String, payload: Map<String, Json>, m: Long) = createEnvelope("inc", author, type, payload, now = t(m))
  private fun loc(n: Long) = MessageLocation(n, n, 10, true).toJson()

  @Test fun `team roster - last heard, last known position, sharing, battery, roll-call answers`() {
    val events = listOf(
      mk("observation.created", "seed-team-a", mapOf("observationId" to Json.of("o0"), "location" to loc(9)), 0),
      mk("device.checkin", "android-1", mapOf("location" to loc(1), "battery" to Json.of(81), "reason" to Json.of("start")), 1),
      mk("observation.created", "android-1", mapOf("observationId" to Json.of("o1"), "privacyClass" to Json.of("general"), "location" to loc(2)), 3),
      mk("observation.created", "android-1", mapOf("observationId" to Json.of("o2"), "privacyClass" to Json.of("person_related"), "location" to loc(3)), 4),
      mk("rollcall.requested", "web-1", mapOf("rollCallId" to Json.of("rc1"), "issuedBy" to Json.of("Sam")), 5),
      mk("device.checkin", "ios-1", mapOf("reason" to Json.of("rollcall"), "rollCallId" to Json.of("rc1")), 4), // clock behind, still counts
      mk("device.checkin", "android-1", mapOf("location" to loc(4), "reason" to Json.of("rollcall"), "rollCallId" to Json.of("rc1"), "battery" to Json.of(140)), 6),
    )
    val view = projectIncident(events.reversed())
    assertEquals(listOf("android-1", "ios-1", "web-1"), view.team.keys.sorted())
    val a = view.team["android-1"]!!
    assertEquals(4L, a.position!!.location.latE7)
    assertEquals("checkin", a.position!!.source)
    assertEquals(81L, a.battery, "out-of-range battery ignored")
    assertEquals(isoTimestamp(t(6)), a.lastEventAt)
    assertFalse(view.team["ios-1"]!!.sharing)
    assertNull(view.team["ios-1"]!!.position)
    assertTrue(a.sharing)
    assertEquals(listOf("android-1", "ios-1"), view.rollCalls["rc1"]!!.answers.keys.sorted())
    assertEquals("Sam", view.rollCalls["rc1"]!!.issuedBy)
  }

  @Test fun `simLocation maps RadioSim metres around the staging post`() {
    val c = simLocation(0.0, 0.0)
    assertEquals(377_749_000L, c.latE7)
    assertEquals(-1_224_194_000L, c.lonE7)
    assertEquals(10L, c.accuracyM)
    assertTrue(c.simulated)
    // 111.32 m down the screen is 0.001° south; east grows the longitude.
    assertEquals(377_739_000L, simLocation(0.0, 111.32).latE7)
    assertTrue(simLocation(100.0, 0.0).lonE7 > c.lonE7)
    assertEquals(100.0, simDistance(0.0 to 0.0, 60.0 to 80.0))
  }

  @Test fun `numbers parse as doubles for positions`() {
    val env = Json.parse("""{"position":{"x":12.5,"y":-40}}""")
    assertEquals(12.5, env["position"]!!["x"]!!.number)
    assertEquals(-40.0, env["position"]!!["y"]!!.number)
  }
}
