package org.beacongrid.mesh

import java.io.File
import java.nio.file.Files
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

private fun fixture(name: String): Json =
  Json.parse(File(System.getProperty("beacongrid.fixtures"), name).readText())

class CanonicalTest {
  @Test fun `canonical vectors match TypeScript byte for byte`() {
    val vectors = fixture("canonical-vectors.json")["vectors"]!!.list!!
    assertTrue(vectors.size >= 5)
    for (v in vectors) {
      val name = v["name"]!!.string
      assertEquals(v["canonical"]!!.string, canonicalJson(v["input"]!!), "$name")
      assertEquals(v["sha256"]!!.string, sha256(v["canonical"]!!.string!!), "$name")
    }
  }

  @Test fun `non-integers cannot be canonicalised`() {
    assertFailsWith<CanonicalException> { canonicalJson(Json.obj("lat" to Json.Num(37.7749))) }
  }

  @Test fun `envelopes sealed in TypeScript verify in Kotlin and tampering is caught`() {
    val f = fixture("sealed-events.json")
    val incident = f["incidentId"]!!.string!!
    val events = f["events"]!!.list!!.map { EventEnvelope.fromJson(it)!! }
    assertEquals(4, events.size)
    events.forEach { assertEquals(EnvelopeCheck.Ok, verifyEnvelope(it, incident), it.eventType) }
    val tampered = EventEnvelope.fromJson(f["tampered"]!!)!!
    assertEquals(EnvelopeCheck.Rejected("contentHash mismatch"), verifyEnvelope(tampered, incident))
    assertEquals(EnvelopeCheck.Rejected("wrong incident"), verifyEnvelope(events[0], "other"))
  }

  @Test fun `kotlin sealed envelopes round trip through the wire format`() {
    val e = createEnvelope(
      "demo-quake-001", "android-sim", "observation.created",
      mapOf("observationId" to Json.of("o1"), "humanStatement" to Json.of("Bridge deck cracked — “closed”\n"),
        "location" to Json.obj("latE7" to Json.of(377749000L), "lonE7" to Json.of(-1224194000L))),
    )
    val wire = e.toJson().toJsonString()
    val back = EventEnvelope.fromJson(Json.parse(wire))!!
    assertEquals(e, back)
    assertEquals(EnvelopeCheck.Ok, verifyEnvelope(back, "demo-quake-001"))
    assertTrue(wire.contains("\"signature\":null"))
    assertEquals(24, e.occurredAt.length, "toISOString format")
  }
}

class MeshTest {
  /** One delivery thread: frames arrive in order, after both sides know each other (like RadioSim). */
  private val bus = Executors.newSingleThreadExecutor()

  private fun link(a: MeshNode, b: MeshNode) {
    val wire = { m: WireMessage -> WireMessage.fromJson(Json.parse(m.toJson().toJsonString()))!! }
    bus.submit {
      a.connectPeer(b.deviceId) { m -> val w = wire(m); bus.submit { b.receive(a.deviceId, w) } }
      b.connectPeer(a.deviceId) { m -> val w = wire(m); bus.submit { a.receive(b.deviceId, w) } }
    }
  }

  private fun settle() {
    repeat(20) { bus.submit {}.get(2, TimeUnit.SECONDS); Thread.sleep(10) }
  }

  @Test fun `two nodes converge records and photos and acknowledge`() {
    val a = MeshNode("android-1", "inc", "responder", "none", MemoryStore())
    val b = MeshNode("web-1", "inc", "commander", "image+text", MemoryStore())
    val photo = ByteArray(2048) { 7 }
    val meta = a.addBlob("image/jpeg", photo)
    val e = a.append("observation.created", mapOf("observationId" to Json.of("o1"), "kind" to Json.of("photo"), "evidenceHashes" to Json.strings(listOf(meta.hash))))
    link(a, b)
    settle()
    assertEquals(e, b.store.getEvent(e.eventId))
    assertTrue(photo.contentEquals(b.store.getBlob(meta.hash)!!.second))
    assertEquals(listOf("web-1"), a.store.getAcks(e.eventId))
  }

  @Test fun `store and forward across a line and replay is idempotent`() {
    val a = MeshNode("a", "inc", "responder", "none", MemoryStore())
    val b = MeshNode("b", "inc", "responder", "none", MemoryStore())
    val c = MeshNode("c", "inc", "commander", "none", MemoryStore())
    link(a, b); link(b, c); settle()
    val e = bus.submit<EventEnvelope> { a.append("observation.created", mapOf("observationId" to Json.of("o1"))) }.get()
    settle()
    assertNotNull(c.store.getEvent(e.eventId), "a → b → c")
    repeat(10) { c.importEvents(listOf(e)) }
    assertEquals(1, c.store.allEvents().size)
  }

  @Test fun `hop budget lets a record cross five hops but its photo only three`() {
    val nodes = (0..5).map { MeshNode("n$it", "inc", "responder", "none", MemoryStore()) }
    nodes.zipWithNext().forEach { (x, y) -> link(x, y) }
    settle()
    val e = bus.submit<EventEnvelope> {
      val meta = nodes[0].addBlob("image/jpeg", ByteArray(512) { 3 })
      nodes[0].append("observation.created", mapOf("observationId" to Json.of("o1"), "kind" to Json.of("photo"), "evidenceHashes" to Json.strings(listOf(meta.hash))))
    }.get()
    settle()
    val hash = (e.payload["evidenceHashes"] as Json.Arr).items.first().string!!
    assertTrue(nodes.all { it.store.getEvent(e.eventId) != null }, "record everywhere")
    assertEquals(listOf(true, true, true, true, false, false), nodes.map { it.store.getBlob(hash) != null })
    assertEquals(listOf(0, 1, 2, 3), nodes.take(4).map { it.photoHops(hash) })
    assertEquals(null, nodes[3].store.getBlob(hash)!!.first.hops, "hop count is never stored")
  }

  @Test fun `tampered and foreign events are rejected`() {
    val a = MeshNode("a", "inc", "responder", "none", MemoryStore())
    val bad = createEnvelope("inc", "x", "task.created", mapOf("taskId" to Json.of("t"), "approvedBy" to Json.of("me")))
      .let { it.copy(payload = it.payload + ("approvedBy" to Json.of("attacker"))) }
    val foreign = createEnvelope("other", "x", "observation.created", emptyMap())
    assertEquals(0, a.importEvents(listOf(bad, foreign)))
  }

  @Test fun `file journal survives a restart`() {
    val dir = Files.createTempDirectory("journal").toFile()
    val s1 = FileStore(dir)
    val e = createEnvelope("inc", "a", "observation.created", mapOf("observationId" to Json.of("o1")))
    s1.putEvent(e); s1.putBlob(BlobMeta(sha256(byteArrayOf(1, 2)), "image/jpeg", 2), byteArrayOf(1, 2)); s1.addAck(e.eventId, "peer")
    val s2 = FileStore(dir)
    assertEquals(e, s2.getEvent(e.eventId))
    assertEquals(listOf("peer"), s2.getAcks(e.eventId))
    assertEquals(1, s2.listBlobs().size)
    dir.deleteRecursively()
  }

  @Test fun `projection matches the TypeScript rules`() {
    val events = fixture("sealed-events.json")["events"]!!.list!!.map { EventEnvelope.fromJson(it)!! }
    val v = projectIncident(events.reversed())
    val o = v.observations["obs-001"]!!
    assertEquals("ON_DEVICE", o.suggestions.first().route)
    assertEquals("laptop-01", o.suggestions.first().inferredByDeviceId, "inference followed the mesh")
    assertEquals("edited", o.confirmed?.disposition)
    assertEquals("demo-commander", v.tasks["task-001"]?.approvedBy)
    val unapproved = createEnvelope("demo-quake-001", "ai", "task.created", mapOf("taskId" to Json.of("t2")))
    assertNull(projectIncident(listOf(unapproved)).tasks["t2"], "AI can never dispatch")
  }
}

class SigningTest {
  private fun softwareSigner(): EventSigner {
    val g = java.security.KeyPairGenerator.getInstance("EC")
    g.initialize(java.security.spec.ECGenParameterSpec("secp256r1"))
    val kp = g.generateKeyPair()
    return jcaSigner(kp.private, kp.public)
  }

  @Test fun `signatures made in TypeScript verify in Kotlin and a re-hashed forgery is rejected`() {
    val f = fixture("signed-events.json")
    val incident = f["incidentId"]!!.string!!
    val events = f["events"]!!.list!!.map { EventEnvelope.fromJson(it)!! }
    assertEquals(4, events.size)
    events.forEach {
      assertTrue(verifySignature(it), it.eventType)
      assertEquals(EnvelopeCheck.Ok, verifyEnvelope(it, incident))
    }
    val forged = EventEnvelope.fromJson(f["forged"]!!)!!
    assertEquals(forged.computeContentHash(), forged.contentHash, "the forger fixed up the hash")
    assertEquals(EnvelopeCheck.Rejected("bad signature"), verifyEnvelope(forged, incident))
  }

  @Test fun `kotlin signs in the shared wire format and its node signs what it authors`() {
    val signer = softwareSigner()
    val node = MeshNode("android-sig", "demo-quake-001", "responder", "none", MemoryStore(), signer = signer)
    val e = node.append("observation.created", mapOf("observationId" to Json.of("o1"), "humanStatement" to Json.of("Bridge out")))
    assertTrue(Regex("^es256:[A-Za-z0-9_-]{87}\\.[A-Za-z0-9_-]{86}$").matches(e.signature!!))
    assertTrue(verifySignature(e))
    val back = EventEnvelope.fromJson(Json.parse(e.toJson().toJsonString()))!!
    assertEquals(EnvelopeCheck.Ok, verifyEnvelope(back, "demo-quake-001"))
    val altered = back.copy(payload = back.payload + ("humanStatement" to Json.of("Bridge fine"))).let { it.copy(contentHash = it.computeContentHash()) }
    assertEquals(EnvelopeCheck.Rejected("bad signature"), verifyEnvelope(altered, "demo-quake-001"))
    assertEquals(EnvelopeCheck.Rejected("bad signature"), verifyEnvelope(back.copy(signature = "es256:abc.def"), "demo-quake-001"))
  }

  @Test fun `DER and raw signature encodings round trip, including high-bit and short integers`() {
    repeat(200) {
      val raw = ByteArray(64).also { java.security.SecureRandom().nextBytes(it) }
      if (it % 3 == 0) { raw[0] = 0; raw[1] = 0 }
      if (it % 5 == 0) raw[32] = 0x80.toByte()
      assertTrue(raw.contentEquals(derToRaw(rawToDer(raw))))
    }
  }
}
