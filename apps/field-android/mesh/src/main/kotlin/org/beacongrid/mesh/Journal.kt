package org.beacongrid.mesh

import java.io.File

/**
 * The durable local journal: the source of truth for capture and mesh forwarding.
 * Events are immutable and keyed by eventId; blobs are content-addressed; acks are a set.
 */
interface JournalStore {
  /** Returns true if the event was new. Never overwrites an existing eventId. */
  fun putEvent(e: EventEnvelope): Boolean
  fun getEvent(id: String): EventEnvelope?
  fun listEventIds(): List<String>
  fun allEvents(): List<EventEnvelope>
  fun putBlob(meta: BlobMeta, data: ByteArray): Boolean
  fun getBlob(hash: String): Pair<BlobMeta, ByteArray>?
  fun listBlobs(): List<BlobMeta>
  fun addAck(eventId: String, peer: String)
  fun getAcks(eventId: String): List<String>
}

class MemoryStore : JournalStore {
  private val events = LinkedHashMap<String, EventEnvelope>()
  private val blobs = LinkedHashMap<String, Pair<BlobMeta, ByteArray>>()
  private val acks = HashMap<String, MutableSet<String>>()
  @Synchronized override fun putEvent(e: EventEnvelope) = events.putIfAbsent(e.eventId, e) == null
  @Synchronized override fun getEvent(id: String) = events[id]
  @Synchronized override fun listEventIds() = events.keys.toList()
  @Synchronized override fun allEvents() = events.values.toList()
  @Synchronized override fun putBlob(meta: BlobMeta, data: ByteArray) = blobs.putIfAbsent(meta.hash, meta to data) == null
  @Synchronized override fun getBlob(hash: String) = blobs[hash]
  @Synchronized override fun listBlobs() = blobs.values.map { it.first }
  @Synchronized override fun addAck(eventId: String, peer: String) { acks.getOrPut(eventId) { mutableSetOf() } += peer }
  @Synchronized override fun getAcks(eventId: String) = acks[eventId]?.toList() ?: emptyList()
}

/**
 * File-backed journal: one JSON file per event, one file per blob, written atomically
 * (temp file then rename). A force-stopped app never loses a saved report.
 */
class FileStore(private val root: File) : JournalStore {
  private val eventsDir = File(root, "events").apply { mkdirs() }
  private val blobsDir = File(root, "blobs").apply { mkdirs() }
  private val acksFile = File(root, "acks.json")
  private val events = LinkedHashMap<String, EventEnvelope>()
  private val blobMetas = LinkedHashMap<String, BlobMeta>()
  private val acks = HashMap<String, MutableSet<String>>()

  init {
    eventsDir.listFiles { f -> f.extension == "json" }?.sortedBy { it.name }?.forEach { f ->
      runCatching { EventEnvelope.fromJson(Json.parse(f.readText())) }.getOrNull()?.let { events[it.eventId] = it }
    }
    blobsDir.listFiles { f -> f.extension == "json" }?.forEach { f ->
      runCatching { BlobMeta.fromJson(Json.parse(f.readText())) }.getOrNull()?.let { blobMetas[it.hash] = it }
    }
    runCatching { Json.parse(acksFile.readText()).obj }.getOrNull()?.forEach { (k, v) -> acks[k] = v.stringList.toMutableSet() }
  }

  private fun hex(hash: String) = hash.removePrefix("sha256:")

  private fun atomicWrite(file: File, bytes: ByteArray) {
    val tmp = File(file.parentFile, file.name + ".tmp")
    tmp.writeBytes(bytes)
    if (!tmp.renameTo(file)) { file.delete(); tmp.renameTo(file) }
  }

  @Synchronized override fun putEvent(e: EventEnvelope): Boolean {
    if (events.containsKey(e.eventId)) return false
    atomicWrite(File(eventsDir, "${e.eventId}.json"), e.toJson().toJsonString().toByteArray())
    events[e.eventId] = e
    return true
  }
  @Synchronized override fun getEvent(id: String) = events[id]
  @Synchronized override fun listEventIds() = events.keys.toList()
  @Synchronized override fun allEvents() = events.values.toList()

  @Synchronized override fun putBlob(meta: BlobMeta, data: ByteArray): Boolean {
    if (blobMetas.containsKey(meta.hash)) return false
    atomicWrite(File(blobsDir, "${hex(meta.hash)}.bin"), data)
    atomicWrite(File(blobsDir, "${hex(meta.hash)}.json"), meta.toJson().toJsonString().toByteArray())
    blobMetas[meta.hash] = meta
    return true
  }
  @Synchronized override fun getBlob(hash: String): Pair<BlobMeta, ByteArray>? {
    val m = blobMetas[hash] ?: return null
    val f = File(blobsDir, "${hex(hash)}.bin")
    return if (f.exists()) m to f.readBytes() else null
  }
  @Synchronized override fun listBlobs() = blobMetas.values.toList()

  @Synchronized override fun addAck(eventId: String, peer: String) {
    if (!acks.getOrPut(eventId) { mutableSetOf() }.add(peer)) return
    atomicWrite(acksFile, Json.Obj(acks.mapValues { Json.strings(it.value.toList()) }).toJsonString().toByteArray())
  }
  @Synchronized override fun getAcks(eventId: String) = acks[eventId]?.toList() ?: emptyList()

  companion object {
    fun wipe(root: File) { root.deleteRecursively() }
  }
}
