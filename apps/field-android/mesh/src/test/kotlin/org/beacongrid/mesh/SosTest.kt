package org.beacongrid.mesh

import java.time.Instant
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse

/** Mirrors the SOS tests in packages/mesh-core/test/core.test.ts. */
class SosTest {
  private fun t(m: Long) = Instant.parse("2026-11-24T10:00:00.000Z").plusSeconds(m * 60)
  private fun mk(type: String, author: String, payload: Map<String, Json>, m: Long) = createEnvelope("inc", author, type, payload, now = t(m))

  @Test fun `SOS - raised with location, acknowledged by a named person, resolved by the caller`() {
    val loc = MessageLocation(5, 6, 10, true).toJson()
    val events = listOf(
      mk("sos.raised", "ios-1", mapOf("sosId" to Json.of("s1"), "location" to loc, "battery" to Json.of(40), "reasons" to Json.strings(listOf("injured", "bogus")), "note" to Json.of("Leg hurt")), 1),
      mk("sos.acknowledged", "web-1", mapOf("sosId" to Json.of("s1"), "by" to Json.of("Sam")), 2),
      mk("sos.acknowledged", "web-1", mapOf("sosId" to Json.of("s1"), "by" to Json.of("Sam again")), 3),
      mk("sos.resolved", "android-1", mapOf("sosId" to Json.of("s1")), 4), // not the caller, no name: ignored
      mk("sos.resolved", "ios-1", mapOf("sosId" to Json.of("s1"), "note" to Json.of("OK now")), 5),
      mk("device.checkin", "ios-1", mapOf("reason" to Json.of("sharing_off")), 0),
    )
    val view = projectIncident(events.reversed())
    val s = view.sos["s1"]!!
    assertEquals(listOf("injured"), s.reasons)
    assertEquals(40L, s.battery)
    assertEquals(1, s.acks.size)
    assertEquals("Sam", s.acks[0].by)
    assertEquals("ios-1", s.resolved!!.deviceId)
    assertEquals("the caller", s.resolved!!.by)
    assertEquals(5L, view.team["ios-1"]!!.position!!.location.latE7, "an SOS updates the last known position")
    assertFalse(view.team["ios-1"]!!.sharing, "without turning routine sharing on")
  }

  @Test fun `SOS events jump the queue when a link opens`() {
    val a = MeshNode("a", "inc", "responder", "none", MemoryStore())
    repeat(120) { a.append("observation.created", mapOf("observationId" to Json.of("o$it"), "humanStatement" to Json.of("x"))) }
    val sos = a.append("sos.raised", mapOf("sosId" to Json.of("s1"), "reasons" to Json.strings(listOf("trapped"))))
    val batches = mutableListOf<List<String>>()
    a.connectPeer("b") { m -> if (m is WireMessage.Events) batches += m.events.map { it.eventId } }
    a.receive("b", WireMessage.Hello(PROTOCOL_VERSION, "inc", "b", "responder", "none"))
    a.receive("b", WireMessage.Inventory(emptyList(), emptyList()))
    assertEquals(sos.eventId, batches[0][0])
    assertEquals(121, batches.sumOf { it.size }, "nothing dropped")
  }

  @Test fun `distance and direction for alerts`() {
    val here = simLocation(0.0, 0.0)
    assertEquals("120 m N", distanceAndDirection(here, simLocation(0.0, -120.0)))
    assertEquals("141 m SE", distanceAndDirection(here, simLocation(100.0, 100.0)))
    assertEquals("here", distanceAndDirection(here, simLocation(5.0, 5.0)))
    assertEquals("2.0 km W", distanceAndDirection(here, simLocation(-2000.0, 0.0)))
  }
}
