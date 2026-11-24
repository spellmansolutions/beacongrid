package org.beacongrid.mesh

import kotlin.math.cos
import kotlin.math.hypot

/**
 * Team accountability helpers, ported from packages/mesh-core/src/team.ts.
 *
 * RadioSim places devices in metres around the staging post; the field app turns that position
 * into simulated GPS with [simLocation], so dragging a device in RadioSim moves that person on the
 * commander's map. Real phones would use their own GPS (marked simulated: false).
 */
object Team {
  /** The demo incident's staging post (simulated). Matches Command web's INCIDENT_CENTRE. */
  const val SIM_CENTRE_LAT = 37.7749
  const val SIM_CENTRE_LON = -122.4194

  /** How often a sharing phone checks in, and how far it must move to check in early. */
  const val CHECKIN_INTERVAL_MS = 5L * 60_000
  const val CHECKIN_MOVE_M = 100.0
}

/** RadioSim x (east) and y (down the screen, so south) in metres → simulated location. */
fun simLocation(x: Double, y: Double, accuracyM: Long = 10): MessageLocation {
  val lat = Team.SIM_CENTRE_LAT - y / 111_320
  val lon = Team.SIM_CENTRE_LON + x / (111_320 * cos(Math.toRadians(Team.SIM_CENTRE_LAT)))
  return MessageLocation(Math.round(lat * 1e7), Math.round(lon * 1e7), accuracyM, true)
}

/** Straight-line distance between two RadioSim positions, in metres. */
fun simDistance(a: Pair<Double, Double>, b: Pair<Double, Double>): Double = hypot(a.first - b.first, a.second - b.second)

/** The location object carried by device.checkin, observation.created and message.posted. */
fun MessageLocation.toJson(): Json = Json.obj(
  "latE7" to Json.of(latE7), "lonE7" to Json.of(lonE7), "accuracyM" to Json.of(accuracyM), "simulated" to Json.of(simulated),
)

/** A location from a payload, or null without numeric latE7 and lonE7. */
fun locationOf(j: Json?): MessageLocation? {
  val lat = j?.get("latE7")?.long ?: return null
  val lon = j["lonE7"]?.long ?: return null
  return MessageLocation(lat, lon, j["accuracyM"]?.number?.toLong() ?: 0L, j["simulated"]?.bool == true)
}

/** Where a team member last said they were: from a check-in, a report or a message. */
data class TeamPosition(val location: MessageLocation, val at: String, val source: String)

data class TeamMemberView(
  val deviceId: String,
  /** Latest recordedAt of anything this device authored (its own clock). */
  val lastEventAt: String,
  /** Latest location it reported, from a check-in, report or message. */
  val position: TeamPosition?,
  val battery: Long?,
  /** False once its latest check-in came without a location (sharing switched off). */
  val sharing: Boolean,
)

data class RollCallView(
  val rollCallId: String,
  val eventId: String,
  val issuedBy: String,
  val at: String,
  /** deviceId → when it answered (its clock). */
  val answers: Map<String, String>,
)

private class MemberBuilder(val deviceId: String, var lastEventAt: String) {
  var position: TeamPosition? = null
  var battery: Long? = null
  var sharing = true
}

/**
 * Who has been heard from, and where they last said they were. Roll calls first, so an answer
 * whose author's clock runs behind still counts. [sorted] must be ordered by time, then event id.
 */
internal fun projectTeam(sorted: List<EventEnvelope>): Pair<Map<String, TeamMemberView>, Map<String, RollCallView>> {
  val rollCalls = LinkedHashMap<String, Pair<RollCallView, LinkedHashMap<String, String>>>()
  for (e in sorted) {
    if (e.eventType != "rollcall.requested") continue
    val id = e.payload["rollCallId"]?.string?.takeIf { it.isNotEmpty() } ?: continue
    val by = e.payload["issuedBy"]?.string?.takeIf { it.isNotEmpty() } ?: continue
    if (id in rollCalls) continue
    rollCalls[id] = RollCallView(id, e.eventId, by.take(60), e.occurredAt, emptyMap()) to LinkedHashMap()
  }
  val team = LinkedHashMap<String, MemberBuilder>()
  for (e in sorted) {
    if (e.authorDeviceId.startsWith("seed-")) continue
    val p = e.payload
    val m = team.getOrPut(e.authorDeviceId) { MemberBuilder(e.authorDeviceId, e.recordedAt) }
    if (e.recordedAt > m.lastEventAt) m.lastEventAt = e.recordedAt
    val source = when (e.eventType) {
      // A call for help carries the caller's position like a check-in.
      "device.checkin", "sos.raised" -> "checkin"
      "observation.created" -> "report"
      "message.posted" -> "message"
      else -> continue
    }
    // Person-related reports carry where the person is, not where the responder is.
    if (source == "report" && p["privacyClass"]?.string == "person_related") continue
    val loc = locationOf(p["location"])
    // Only a routine check-in changes the sharing flag: pressing SOS is not opting in.
    if (e.eventType == "device.checkin") {
      m.sharing = loc != null
      val b = p["battery"]?.number
      if (b != null && b >= 0 && b <= 100) m.battery = Math.round(b)
      val rc = rollCalls[p["rollCallId"]?.string ?: ""]
      if (rc != null && e.authorDeviceId !in rc.second) rc.second[e.authorDeviceId] = e.occurredAt
    }
    val pos = m.position
    if (loc != null && (pos == null || e.occurredAt >= pos.at)) m.position = TeamPosition(loc, e.occurredAt, source)
  }
  return team.mapValues { (_, m) -> TeamMemberView(m.deviceId, m.lastEventAt, m.position, m.battery, m.sharing) } to
    rollCalls.mapValues { (_, v) -> v.first.copy(answers = v.second.toMap()) }
}
