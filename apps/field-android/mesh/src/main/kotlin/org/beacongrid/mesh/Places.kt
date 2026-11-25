package org.beacongrid.mesh

import kotlin.math.cos
import kotlin.math.hypot

/**
 * Place notes, ported from packages/mesh-core/src/projection.ts (PlaceView) and places.ts
 * (filterPlaces, DISTANCE_STEPS_M).
 *
 * place.pinned  { placeId, kind, priority?, title, text?, location, by? }   title and location required
 * place.retired { placeId, by?, note? }   needs a named person, or comes from the pin's author
 */
val PLACE_KINDS = listOf("hazard", "closed", "resource", "meeting_point", "landing_zone", "info")
val PLACE_PRIORITIES = listOf("urgent", "high", "normal")

/** The distance filter's steps in metres; null = any distance. */
val DISTANCE_STEPS_M: List<Int?> = listOf(100, 500, 1000, null)

const val MAX_PLACE_TITLE = 80
const val MAX_PLACE_TEXT = 280

data class PlaceRetired(val by: String, val deviceId: String, val at: String, val note: String)

/** A note pinned to a place by anyone: a hazard, a closed area, a water point, a meeting point. */
data class PlaceView(
  val placeId: String,
  val eventId: String,
  val authorDeviceId: String,
  val kind: String,
  val priority: String,
  val title: String,
  val text: String,
  val location: MessageLocation,
  val at: String,
  val privacyClass: String = "general",
  val retired: PlaceRetired? = null,
)

/** Place notes by id. [sorted] must be ordered by time, then event id. */
internal fun projectPlaces(sorted: List<EventEnvelope>): Map<String, PlaceView> {
  val places = LinkedHashMap<String, PlaceView>()
  for (e in sorted) {
    if (e.eventType != "place.pinned") continue
    val p = e.payload
    val id = p["placeId"]?.string?.takeIf { it.isNotEmpty() } ?: continue
    val loc = locationOf(p["location"]) ?: continue
    val title = (p["title"]?.string ?: "").take(MAX_PLACE_TITLE)
    if (title.isEmpty() || id in places) continue
    places[id] = PlaceView(
      id, e.eventId, e.authorDeviceId,
      p["kind"]?.string?.takeIf { it in PLACE_KINDS } ?: "info",
      p["priority"]?.string?.takeIf { it in PLACE_PRIORITIES } ?: "normal",
      title, (p["text"]?.string ?: "").take(MAX_PLACE_TEXT), loc, e.occurredAt,
      if (p["privacyClass"]?.string == "person_related") "person_related" else "general",
      null,
    )
  }
  for (e in sorted) {
    if (e.eventType != "place.retired") continue
    val place = places[e.payload["placeId"]?.string ?: continue] ?: continue
    val by = (e.payload["by"]?.string ?: "").replace(Regex("\\s+"), " ").trim().take(60)
    if (place.retired == null && (by.isNotEmpty() || e.authorDeviceId == place.authorDeviceId)) {
      places[place.placeId] = place.copy(
        retired = PlaceRetired(by.ifEmpty { "its author" }, e.authorDeviceId, e.occurredAt, (e.payload["note"]?.string ?: "").take(140)),
      )
    }
  }
  return places
}

/** The place-notes filter every app uses. Empty [priorities] or [kinds] = all. [maxDistanceM] is ignored without [from]. */
data class PlaceFilter(
  val priorities: Set<String> = emptySet(),
  val kinds: Set<String> = emptySet(),
  val maxDistanceM: Int? = null,
  val from: MessageLocation? = null,
  val includeRetired: Boolean = false,
)

data class PlaceHit(val place: PlaceView, val distanceM: Long?)

fun placeDistanceM(a: MessageLocation, b: MessageLocation): Double {
  val lat1 = a.latE7 / 1e7
  val north = (b.latE7 / 1e7 - lat1) * 111_320
  val east = ((b.lonE7 - a.lonE7) / 1e7) * 111_320 * cos(Math.toRadians(lat1))
  return hypot(north, east)
}

private val RANK = mapOf("urgent" to 0, "high" to 1, "normal" to 2)

/** Filtered, then sorted: retired last, then urgent > high > normal, then nearest, then newest. */
fun filterPlaces(places: Collection<PlaceView>, f: PlaceFilter = PlaceFilter()): List<PlaceHit> {
  val from = f.from
  return places.mapNotNull { place ->
    if (place.retired != null && !f.includeRetired) return@mapNotNull null
    if (f.priorities.isNotEmpty() && place.priority !in f.priorities) return@mapNotNull null
    if (f.kinds.isNotEmpty() && place.kind !in f.kinds) return@mapNotNull null
    val d = from?.let { Math.round(placeDistanceM(it, place.location)) }
    if (f.maxDistanceM != null && d != null && d > f.maxDistanceM) return@mapNotNull null
    PlaceHit(place, d)
  }.sortedWith(
    compareBy<PlaceHit>({ it.place.retired != null }, { RANK[it.place.priority] ?: 2 }, { it.distanceM ?: Long.MAX_VALUE })
      .thenByDescending { it.place.at }
      .thenBy { it.place.placeId },
  )
}
