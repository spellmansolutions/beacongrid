package org.beacongrid.mesh

import java.time.Instant
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Mirrors the last test of packages/mesh-core/test/core.test.ts and apps/command-web/test/chatAi.test.ts. */
class ChatProjectionTest {
  private fun mk(type: String, author: String, vararg payload: Pair<String, Json>, at: Instant? = null) =
    createEnvelope("inc", author, type, mapOf(*payload), at)

  @Test fun `messages and broadcasts project and a broadcast with no named issuer is ignored`() {
    val events = listOf(
      mk("message.posted", "android-1", "messageId" to Json.of("m1"), "text" to Json.of("Need a chainsaw at the north road"), "to" to Json.of("all"),
        "location" to Json.obj("latE7" to Json.of(1), "lonE7" to Json.of(2), "accuracyM" to Json.of(10), "simulated" to Json.of(true))),
      mk("message.posted", "web-1", "messageId" to Json.of("m2"), "text" to Json.of("On its way"), "to" to Json.of("android-1"), "replyTo" to Json.of("m1")),
      mk("message.posted", "web-1", "messageId" to Json.of("m3"), "text" to Json.of("")),
      mk("broadcast.issued", "web-1", "broadcastId" to Json.of("b1"), "text" to Json.of("Avoid Elm St: mudslide"), "priority" to Json.of("urgent"),
        "issuedBy" to Json.of("Sam"), "expiresAt" to Json.of("2026-11-24T12:00:00.000Z")),
      mk("broadcast.issued", "android-1", "broadcastId" to Json.of("b2"), "text" to Json.of("All clear")),
    )
    val view = projectIncident(events.reversed())
    assertEquals(listOf("m1", "m2"), view.messages.keys.sorted())
    assertNull(view.messages["m1"]!!.to)
    assertEquals("android-1", view.messages["m2"]!!.to)
    assertEquals("m1", view.messages["m2"]!!.replyTo)
    assertEquals(MessageLocation(1, 2, 10, true), view.messages["m1"]!!.location)
    assertEquals(listOf("b1"), view.broadcasts.keys.toList())
    assertEquals("urgent", view.broadcasts["b1"]!!.priority)
    assertEquals("2026-11-24T12:00:00.000Z", view.broadcasts["b1"]!!.expiresAt)
  }

  @Test fun `message limits, a photo-only message, first id wins and the default expiry`() {
    val t0 = Instant.parse("2026-11-24T10:00:00.000Z")
    val view = projectIncident(listOf(
      mk("message.posted", "a", "messageId" to Json.of("m1"), "text" to Json.of("x".repeat(600)), "authorLabel" to Json.of("L".repeat(50)),
        "evidenceHashes" to Json.strings(listOf("sha256:1", "sha256:2")), "privacyClass" to Json.of("person_related"), at = t0),
      mk("message.posted", "b", "messageId" to Json.of("m1"), "text" to Json.of("later copy"), at = t0.plusSeconds(5)),
      mk("message.posted", "b", "messageId" to Json.of("m2"), "evidenceHashes" to Json.strings(listOf("sha256:3")), at = t0),
      mk("broadcast.issued", "web-1", "broadcastId" to Json.of("b1"), "text" to Json.of("Heads up"), "issuedBy" to Json.of("Sam"), "priority" to Json.of("loud"), at = t0),
      mk("broadcast.issued", "web-1", "broadcastId" to Json.of("b2"), "text" to Json.of(""), "issuedBy" to Json.of("Sam"), at = t0),
    ))
    val m1 = view.messages["m1"]!!
    assertEquals(500, m1.text.length)
    assertEquals(40, m1.authorLabel.length)
    assertEquals(listOf("sha256:1"), m1.evidenceHashes)
    assertEquals("person_related", m1.privacyClass)
    assertEquals("a", m1.authorDeviceId)
    assertEquals("", view.messages["m2"]!!.text)
    assertEquals("info", view.broadcasts["b1"]!!.priority)
    assertEquals("2026-11-24T12:00:00.000Z", view.broadcasts["b1"]!!.expiresAt)
    assertFalse("b2" in view.broadcasts)
  }
}

class CatchUpTest {
  private val now = Instant.parse("2026-11-24T12:00:00.000Z")
  private fun at(min: Long) = isoTimestamp(now.minusSeconds(min * 60))
  private fun msg(id: String, min: Long, text: String, author: String = "android-1", privacy: String = "general") =
    MessageView(id, "e-$id", author, "", null, text, emptyList(), null, privacy, null, at(min))
  private fun bc(id: String, min: Long, text: String) = BroadcastView(id, "e-$id", "web-2", "Sam", text, "urgent", at(-60), at(min))

  @Test fun `catch-up covers others general messages and broadcasts since the last look, newest first, person-related only counted`() {
    val input = ChatAi.catchUpInput(
      listOf(
        msg("old", 90, "old news"),
        msg("a", 20, "Need a chainsaw at the north road"),
        msg("mine", 10, "from this station", author = "web-1"),
        msg("p", 5, "Mrs X needs insulin", privacy = "person_related"),
      ),
      listOf(bc("b", 15, "Avoid Elm St: mudslide")),
      at(60), "web-1", now,
    )
    assertEquals(listOf("b", "a"), input.ids)
    assertEquals(listOf(Triple(1, "broadcast", 15L), Triple(2, "message", 20L)), input.items.map { Triple(it.n, it.kind, it.minutesAgo) })
    assertEquals(1, input.personRelated)
    val prompt = ChatAi.catchUpPrompt(input)
    assertFalse(prompt.contains("insulin"))
    assertTrue(prompt.contains("1 person-related messages"))
    assertTrue(prompt.contains("""{"n":1,"kind":"broadcast","from":"Sam","minutesAgo":15,"text":"Avoid Elm St: mudslide"}"""))
  }

  @Test fun `a photo-only message is listed as (photo) and the sender label is preferred`() {
    val m = msg("x", 3, "").copy(authorLabel = "Sam, team B", evidenceHashes = listOf("sha256:1"))
    val input = ChatAi.catchUpInput(listOf(m), emptyList(), at(60), "android-9", now)
    assertEquals("(photo)", input.items.single().text)
    assertEquals("Sam, team B", input.items.single().from)
  }

  @Test fun `catch-up keeps only points citing a real item`() {
    val raw = """{"points":[{"text":"Chainsaw needed on the north road","item":2},{"text":"x","item":9}],"needsReply":"Chainsaw request"}"""
    assertEquals(ChatAi.CatchUp(listOf(ChatAi.CatchUpPoint("Chainsaw needed on the north road", 2)), "Chainsaw request"), ChatAi.validateCatchUp(raw, 2))
    assertNull(ChatAi.validateCatchUp("nope", 2))
  }

  @Test fun `catch-up drops points with coordinates, phone numbers or counts of people`() {
    val raw = """{"points":[{"text":"Call +1 415 555 0100","item":1},{"text":"3 people trapped","item":1},{"text":"Road blocked","item":1}],"needsReply":"At 37.7749, -122.4194"}"""
    assertEquals(ChatAi.CatchUp(listOf(ChatAi.CatchUpPoint("Road blocked", 1)), ""), ChatAi.validateCatchUp("```json\n$raw\n```", 1))
  }
}
