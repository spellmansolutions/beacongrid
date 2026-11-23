package org.beacongrid.mesh

import java.util.Base64

/**
 * A photo's metadata. [hops] is only set on the wire: radio hops from the device that took it
 * (missing means 0, so older clients interoperate). It is never stored and never hashed.
 */
data class BlobMeta(val hash: String, val mime: String, val size: Int, val hops: Int? = null) {
  fun toJson(): Json = if (hops == null) {
    Json.obj("hash" to Json.of(hash), "mime" to Json.of(mime), "size" to Json.of(size))
  } else {
    Json.obj("hash" to Json.of(hash), "mime" to Json.of(mime), "size" to Json.of(size), "hops" to Json.of(hops))
  }

  fun withoutHops() = copy(hops = null)

  companion object {
    fun fromJson(j: Json): BlobMeta? =
      BlobMeta(
        j["hash"]?.string ?: return null, j["mime"]?.string ?: return null, j["size"]?.long?.toInt() ?: return null,
        j["hops"]?.long?.toInt()?.takeIf { it >= 0 },
      )
  }
}

/** Records travel any distance; a photo is relayed at most this many radio hops from its author. */
const val PHOTO_HOP_BUDGET = 3

/** RescueMesh wire protocol (same messages as packages/mesh-core/src/types.ts). */
sealed interface WireMessage {
  data class Hello(val v: Int, val incidentId: String, val deviceId: String, val role: String, val caps: String) : WireMessage
  data class Inventory(val eventIds: List<String>, val blobs: List<BlobMeta>) : WireMessage
  data class Want(val eventIds: List<String>, val blobHashes: List<String>) : WireMessage
  data class Events(val events: List<EventEnvelope>) : WireMessage
  data class Blob(val meta: BlobMeta, val dataB64: String) : WireMessage
  data class Ack(val eventIds: List<String>, val blobHashes: List<String>) : WireMessage

  fun toJson(): Json = when (this) {
    is Hello -> Json.obj(
      "t" to Json.of("hello"), "v" to Json.of(v), "incidentId" to Json.of(incidentId),
      "deviceId" to Json.of(deviceId), "role" to Json.of(role), "caps" to Json.of(caps),
    )
    is Inventory -> Json.obj("t" to Json.of("inventory"), "eventIds" to Json.strings(eventIds), "blobs" to Json.Arr(blobs.map { it.toJson() }))
    is Want -> Json.obj("t" to Json.of("want"), "eventIds" to Json.strings(eventIds), "blobHashes" to Json.strings(blobHashes))
    is Events -> Json.obj("t" to Json.of("events"), "events" to Json.Arr(events.map { it.toJson() }))
    is Blob -> Json.obj("t" to Json.of("blob"), "meta" to meta.toJson(), "dataB64" to Json.of(dataB64))
    is Ack -> Json.obj("t" to Json.of("ack"), "eventIds" to Json.strings(eventIds), "blobHashes" to Json.strings(blobHashes))
  }

  companion object {
    fun fromJson(j: Json): WireMessage? = when (j["t"]?.string) {
      "hello" -> Hello(
        j["v"]?.long?.toInt() ?: return null, j["incidentId"]?.string ?: return null, j["deviceId"]?.string ?: return null,
        j["role"]?.string ?: "responder", j["caps"]?.string ?: "none",
      )
      "inventory" -> Inventory(j["eventIds"]?.stringList ?: emptyList(), j["blobs"]?.list?.mapNotNull { BlobMeta.fromJson(it) } ?: emptyList())
      "want" -> Want(j["eventIds"]?.stringList ?: emptyList(), j["blobHashes"]?.stringList ?: emptyList())
      // One malformed event cannot drop the batch.
      "events" -> Events(j["events"]?.list?.mapNotNull { EventEnvelope.fromJson(it) } ?: emptyList())
      "blob" -> Blob(BlobMeta.fromJson(j["meta"] ?: return null) ?: return null, j["dataB64"]?.string ?: return null)
      "ack" -> Ack(j["eventIds"]?.stringList ?: emptyList(), j["blobHashes"]?.stringList ?: emptyList())
      else -> null
    }
  }
}

fun ByteArray.toBase64(): String = Base64.getEncoder().encodeToString(this)
fun String.fromBase64(): ByteArray? = try { Base64.getDecoder().decode(this) } catch (_: IllegalArgumentException) { null }
