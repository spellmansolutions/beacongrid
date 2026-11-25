package org.beacongrid.mesh

import java.util.Locale
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.roundToLong

/**
 * Calls for help, ported from packages/mesh-core/src/projection.ts (SOS_REASONS, SosView) and
 * team.ts (distanceAndDirection).
 *
 * sos.raised    { sosId, location?, battery?, reasons, note? }
 * sos.acknowledged { sosId, by }   a named person, at most one per device
 * sos.resolved  { sosId, by?, note? }   from the caller, or from anyone who names themselves
 */
val SOS_REASONS = listOf("injured", "trapped", "lost", "medical", "danger")

/** A mesh event that must jump the queue: every sos.* event. */
fun isUrgent(e: EventEnvelope) = e.eventType.startsWith("sos.")

data class SosAck(val by: String, val deviceId: String, val at: String)
data class SosResolution(val by: String, val deviceId: String, val at: String, val note: String)

data class SosView(
  val sosId: String,
  val eventId: String,
  val deviceId: String,
  val at: String,
  val location: MessageLocation?,
  val battery: Long?,
  val reasons: List<String>,
  val note: String,
  val acks: List<SosAck>,
  /** Set when the caller says they are OK, or a named person says help reached them. */
  val resolved: SosResolution?,
)

/** Calls for help, active and resolved. [sorted] must be ordered by time, then event id. */
internal fun projectSos(sorted: List<EventEnvelope>): Map<String, SosView> {
  val sos = LinkedHashMap<String, SosView>()
  for (e in sorted) {
    if (e.eventType != "sos.raised") continue
    val p = e.payload
    val id = p["sosId"]?.string?.takeIf { it.isNotEmpty() } ?: continue
    if (id in sos) continue
    val b = p["battery"]?.number
    sos[id] = SosView(
      id, e.eventId, e.authorDeviceId, e.occurredAt, locationOf(p["location"]),
      if (b != null && b >= 0 && b <= 100) Math.round(b) else null,
      (p["reasons"]?.list ?: emptyList()).mapNotNull { it.string }.filter { it in SOS_REASONS },
      (p["note"]?.string ?: "").take(140), emptyList(), null,
    )
  }
  for (e in sorted) {
    val p = e.payload
    val id = p["sosId"]?.string ?: continue
    val s = sos[id] ?: continue
    val by = (p["by"]?.string ?: "").replace(Regex("\\s+"), " ").trim().take(60)
    if (e.eventType == "sos.acknowledged" && by.isNotEmpty() && s.acks.none { it.deviceId == e.authorDeviceId }) {
      sos[id] = s.copy(acks = s.acks + SosAck(by, e.authorDeviceId, e.occurredAt))
    } else if (e.eventType == "sos.resolved" && s.resolved == null && (e.authorDeviceId == s.deviceId || by.isNotEmpty())) {
      sos[id] = s.copy(resolved = SosResolution(by.ifEmpty { "the caller" }, e.authorDeviceId, e.occurredAt, (p["note"]?.string ?: "").take(140)))
    }
  }
  return sos
}

/** "120 m NE" from one position to another; "here" under 15 m, km from 1000 m. */
fun distanceAndDirection(from: MessageLocation, to: MessageLocation): String {
  val lat1 = from.latE7 / 1e7
  val north = (to.latE7 / 1e7 - lat1) * 111_320
  val east = ((to.lonE7 - from.lonE7) / 1e7) * 111_320 * cos(Math.toRadians(lat1))
  val d = hypot(north, east).roundToLong()
  if (d < 15) return "here"
  val dirs = listOf("N", "NE", "E", "SE", "S", "SW", "W", "NW")
  val dir = dirs[(Math.round((Math.toDegrees(atan2(east, north)) + 360) / 45) % 8).toInt()]
  return (if (d >= 1000) String.format(Locale.ROOT, "%.1f km", d / 1000.0) else "$d m") + " " + dir
}
