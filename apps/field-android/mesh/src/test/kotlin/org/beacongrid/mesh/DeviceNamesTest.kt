package org.beacongrid.mesh

import java.time.Instant
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse

/** Mirrors the device-name test in packages/mesh-core/test/core.test.ts. */
class DeviceNamesTest {
  private fun mk(author: String, name: String, minute: Long) =
    createEnvelope("inc", author, "device.named", mapOf("name" to Json.of(name)), Instant.parse("2026-11-24T10:00:00.000Z").plusSeconds(minute * 60))

  @Test fun `devices name themselves, the latest name wins and an empty name clears it`() {
    val events = listOf(
      mk("android-1", "  Sam ·\nteam B  ", 1), mk("android-1", "Sam, team B", 2),
      mk("ios-1", "Ana", 1), mk("ios-1", "", 3), mk("web-1", "x".repeat(60), 1),
    )
    val view = projectIncident(events.reversed())
    assertEquals("Sam, team B", view.deviceNames["android-1"]!!.name)
    assertFalse("ios-1" in view.deviceNames)
    assertEquals(40, view.deviceNames["web-1"]!!.name.length)
    assertEquals("Sam, team B (android-1)", deviceLabel(view, "android-1"))
    assertEquals("nobody", deviceLabel(view, "nobody"))
  }

  @Test fun `cleanDeviceName collapses control characters and whitespace`() {
    assertEquals("Sam · team B", cleanDeviceName("  Sam ·\n\tteam\u0007 B  "))
    assertEquals("", cleanDeviceName("\n\t "))
    assertEquals("", cleanDeviceName(null))
  }
}
