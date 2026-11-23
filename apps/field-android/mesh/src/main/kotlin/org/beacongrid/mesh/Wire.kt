package org.beacongrid.mesh

import java.util.Base64

data class BlobMeta(val hash: String, val mime: String, val size: Int) {
  fun toJson(): Json = Json.obj("hash" to Json.of(hash), "mime" to Json.of(mime), "size" to Json.of(size))

  companion object {
    fun fromJson(j: Json): BlobMeta? =
      BlobMeta(j["hash"]?.string ?: return null, j["mime"]?.string ?: return null, j["size"]?.long?.toInt() ?: return null)
  }
}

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
