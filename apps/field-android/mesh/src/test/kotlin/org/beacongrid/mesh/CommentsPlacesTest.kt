package org.beacongrid.mesh

import java.time.Instant
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull

/** Mirrors the last two tests in packages/mesh-core/test/core.test.ts (comments, report-backs, place notes). */
class CommentsPlacesTest {
  private fun t(m: Long) = Instant.parse("2026-11-24T10:00:00.000Z").plusSeconds(m * 60)
  private fun mk(type: String, author: String, payload: Map<String, Json>, m: Long) = createEnvelope("inc", author, type, payload, now = t(m))
  private fun s(v: String) = Json.of(v)

  @Test fun `comments, task kinds and report-backs, follow-up links`() {
    val events = listOf(
      mk("observation.created", "a", mapOf("observationId" to s("o1"), "humanStatement" to s("Road blocked")), 1),
      mk("task.created", "web", mapOf("taskId" to s("t1"), "description" to s("Clear it"), "observationIds" to Json.strings(listOf("o1")), "approvedBy" to s("Sam"), "kind" to s("clear_route")), 2),
      mk("task.created", "web", mapOf("taskId" to s("t2"), "description" to s("x"), "observationIds" to Json.strings(emptyList()), "approvedBy" to s("Sam"), "kind" to s("nonsense")), 2),
      mk("comment.added", "b", mapOf("commentId" to s("c1"), "target" to Json.obj("type" to s("observation"), "id" to s("o1")), "text" to s("Still blocked at 10:05")), 5),
      mk("comment.added", "b", mapOf("commentId" to s("c2"), "target" to Json.obj("type" to s("bogus"), "id" to s("o1")), "text" to s("x")), 6),
      mk("observation.created", "b", mapOf("observationId" to s("o2"), "humanStatement" to s("Cleared, one lane open"), "followsUp" to s("o1"), "taskId" to s("t1")), 30),
      mk("task.status", "b", mapOf("taskId" to s("t1"), "status" to s("done"), "outcome" to s("cleared"), "note" to s("Moved the tree"), "reportObservationId" to s("o2")), 31),
    )
    val view = projectIncident(events.reversed())
    assertEquals("clear_route", view.tasks["t1"]!!.kind)
    assertEquals("check", view.tasks["t2"]!!.kind)
    assertEquals("cleared", view.tasks["t1"]!!.outcome!!.outcome)
    assertEquals("o2", view.tasks["t1"]!!.outcome!!.reportObservationId)
    assertEquals(listOf("o2"), view.observations["o1"]!!.followUpIds)
    assertEquals("o1", view.observations["o2"]!!.followsUp)
    assertEquals(listOf("c1"), view.comments["observation:o1"]!!.map { it.commentId })
  }

  @Test fun `private and missing report sources close cloud AI routes`() {
    val privateReport = mk("observation.created", "a", mapOf("observationId" to s("private"), "privacyClass" to s("person_related")), 1)
    val publicReport = mk("observation.created", "a", mapOf("observationId" to s("public")), 1)
    val task = mk("task.created", "web", mapOf("taskId" to s("t"), "observationIds" to Json.strings(listOf("public", "private")), "approvedBy" to s("Sam")), 2)
    val child = mk("observation.created", "b", mapOf("observationId" to s("child"), "taskId" to s("t")), 3)
    for (events in listOf(listOf(child, task, publicReport, privateReport), listOf(child, task, publicReport))) {
      val view = projectIncident(events)
      assertEquals(true, view.tasks["t"]?.cloudRestricted)
      assertEquals(true, view.observations["child"]?.cloudRestricted)
      assertEquals(false, view.observations["public"]?.cloudRestricted)
      assertEquals(listOf("public"), FieldChecks.taskBriefInput(view.tasks.getValue("t"), view.observations, t(4)).reports.map { it.observationId })
    }
  }

  @Test fun `place notes - pinned, retired only by a named person or the author, filtered by priority, distance and kind`() {
    val events = listOf(
      mk("place.pinned", "a", mapOf("placeId" to s("p1"), "kind" to s("hazard"), "priority" to s("urgent"), "title" to s("Gas leak"), "location" to simLocation(0.0, -400.0).toJson()), 1),
      mk("place.pinned", "a", mapOf("placeId" to s("p2"), "kind" to s("resource"), "priority" to s("normal"), "title" to s("Water point"), "location" to simLocation(50.0, 0.0).toJson()), 2),
      mk("place.pinned", "b", mapOf("placeId" to s("p3"), "kind" to s("closed"), "priority" to s("high"), "title" to s("Bridge closed"), "location" to simLocation(0.0, 80.0).toJson()), 3),
      mk("place.pinned", "b", mapOf("placeId" to s("p4"), "kind" to s("info"), "title" to s("no location")), 3),
      mk("place.retired", "c", mapOf("placeId" to s("p3")), 4), // no name, not the author: ignored
      mk("place.retired", "c", mapOf("placeId" to s("p2"), "by" to s("Sam"), "note" to s("dry")), 5),
    )
    val view = projectIncident(events)
    assertFalse("p4" in view.places)
    assertNull(view.places["p3"]!!.retired)
    assertEquals("Sam", view.places["p2"]!!.retired!!.by)
    val here = simLocation(0.0, 0.0)
    val places = view.places.values
    assertEquals(listOf("p1" to 400L, "p3" to 80L), filterPlaces(places, PlaceFilter(from = here)).map { it.place.placeId to it.distanceM })
    assertEquals(listOf("p3"), filterPlaces(places, PlaceFilter(from = here, maxDistanceM = 100)).map { it.place.placeId })
    assertEquals(listOf("p3", "p2"), filterPlaces(places, PlaceFilter(priorities = setOf("high", "normal"), includeRetired = true)).map { it.place.placeId })
    assertEquals(listOf("p1"), filterPlaces(places, PlaceFilter(kinds = setOf("hazard"))).map { it.place.placeId })
  }

  @Test fun `a retirement by the pin's author needs no name`() {
    val events = listOf(
      mk("place.pinned", "a", mapOf("placeId" to s("p1"), "title" to s("Meet here"), "location" to simLocation(0.0, 0.0).toJson()), 1),
      mk("place.retired", "a", mapOf("placeId" to s("p1")), 2),
    )
    val p = projectIncident(events).places["p1"]!!
    assertEquals("info", p.kind)
    assertEquals("normal", p.priority)
    assertEquals("its author", p.retired!!.by)
  }
}
