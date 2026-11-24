package org.beacongrid.mesh

import java.time.Instant

/** A one-way pipe to a peer. Transports (RadioSim, Nearby) provide it. */
fun interface PeerLink {
  fun send(msg: WireMessage)
}

data class PeerInfo(val deviceId: String, val role: String, val caps: String, val compatible: Boolean)

sealed interface MeshEvent {
  /** A new event entered the journal. `from` is null for locally authored events. */
  data class Event(val event: EventEnvelope, val from: String?) : MeshEvent
  data class Blob(val meta: BlobMeta, val from: String?) : MeshEvent
  data class Ack(val eventId: String, val peer: String) : MeshEvent
  data class Peers(val peers: List<PeerInfo>) : MeshEvent
  data class Rejected(val reason: String, val from: String) : MeshEvent
}

/**
 * One device's view of RescueMesh, a port of packages/mesh-core/src/node.ts: an append-only
 * journal of immutable events plus store-and-forward sync with whichever peers are reachable.
 * The journal is a grow-only set keyed by eventId, so sync is idempotent and order-free.
 * All entry points are synchronized: messages are handled one at a time, in arrival order.
 */
class MeshNode(
  val deviceId: String,
  val incidentId: String,
  val role: String,
  val caps: String,
  val store: JournalStore,
  private val wantBlobs: Boolean = true,
  private val photoHopBudget: Int = PHOTO_HOP_BUDGET,
  /** Signs every event this node authors (S6). Without one, events go out unsigned. */
  private val signer: EventSigner? = null,
) {
  private class PeerState(val link: PeerLink) {
    var info: PeerInfo? = null
    val knownEvents = HashSet<String>()
    val knownBlobs = HashSet<String>()
  }

  private val peers = LinkedHashMap<String, PeerState>()
  private val listeners = mutableListOf<(MeshEvent) -> Unit>()
  private val batchSize = 50
  /** Hops from the author for photos received this session; photos already on disk count as 0. */
  private val blobHops = HashMap<String, Int>()

  /** Radio hops between this device and the author of a photo it holds (0 for its own). */
  @Synchronized fun photoHops(hash: String): Int = blobHops[hash] ?: 0

  private fun withHops(meta: BlobMeta) = meta.copy(hops = blobHops[meta.hash] ?: 0)

  /** Photos at the end of their hop budget are not offered: their record is enough. */
  private fun relayable(blobs: List<BlobMeta>) = blobs.map(::withHops).filter { it.hops!! < photoHopBudget }

  @Synchronized fun on(fn: (MeshEvent) -> Unit) { listeners += fn }

  private fun emit(e: MeshEvent) = listeners.toList().forEach { runCatching { it(e) } }

  @Synchronized fun connectedPeers(): List<PeerInfo> = peers.values.mapNotNull { it.info }

  /** Author a new event: journal it durably, then offer it to every reachable peer. */
  @Synchronized
  fun append(eventType: String, payload: Map<String, Json>, occurredAt: Instant? = null): EventEnvelope {
    val unsigned = createEnvelope(incidentId, deviceId, eventType, payload, occurredAt)
    val e = signer?.let { unsigned.signedWith(it) } ?: unsigned
    store.putEvent(e)
    emit(MeshEvent.Event(e, null))
    forward(listOf(e), except = null)
    return e
  }

  /** Store photo bytes content-addressed and announce them. Peers pull blobs after records. */
  @Synchronized
  fun addBlob(mime: String, data: ByteArray): BlobMeta {
    val meta = BlobMeta(sha256(data), mime, data.size)
    if (store.putBlob(meta, data)) {
      emit(MeshEvent.Blob(meta, null))
      announce(meta, except = null)
    }
    return meta
  }

  @Synchronized
  fun connectPeer(peerId: String, link: PeerLink) {
    peers[peerId] = PeerState(link)
    link.send(WireMessage.Hello(PROTOCOL_VERSION, incidentId, deviceId, role, caps))
    link.send(WireMessage.Inventory(store.listEventIds(), relayable(store.listBlobs())))
  }

  @Synchronized
  fun disconnectPeer(peerId: String) {
    if (peers.remove(peerId) != null) emit(MeshEvent.Peers(connectedPeers()))
  }

  @Synchronized
  fun disconnectAll() {
    peers.clear()
    emit(MeshEvent.Peers(emptyList()))
  }

  /** Called by a transport for every message from a peer. */
  @Synchronized
  fun receive(peerId: String, msg: WireMessage) {
    val peer = peers[peerId] ?: return
    if (msg is WireMessage.Hello) {
      peer.info = PeerInfo(msg.deviceId, msg.role, msg.caps, msg.v == PROTOCOL_VERSION && msg.incidentId == incidentId)
      emit(MeshEvent.Peers(connectedPeers()))
      return
    }
    // Nothing is exchanged with a peer from another incident or protocol version.
    if (peer.info?.compatible != true) return
    when (msg) {
      is WireMessage.Inventory -> onInventory(peer, msg.eventIds, msg.blobs)
      is WireMessage.Want -> onWant(peer, msg.eventIds, msg.blobHashes)
      is WireMessage.Events -> onEvents(peerId, peer, msg.events)
      is WireMessage.Blob -> onBlob(peerId, peer, msg.meta, msg.dataB64)
      is WireMessage.Ack -> onAck(peerId, peer, msg.eventIds, msg.blobHashes)
      is WireMessage.Hello -> Unit
    }
  }

  /** Bring in events obtained outside the mesh. Verified like any other. */
  @Synchronized
  fun importEvents(events: List<EventEnvelope>): Int {
    val fresh = accept(events, from = null)
    forward(fresh, except = null)
    return fresh.size
  }

  private fun onInventory(peer: PeerState, eventIds: List<String>, blobs: List<BlobMeta>) {
    peer.knownEvents += eventIds
    peer.knownBlobs += blobs.map { it.hash }
    val ours = store.listEventIds()
    val oursSet = ours.toHashSet()
    val wantEvents = eventIds.filter { it !in oursSet }
    val wantBlobHashes = if (wantBlobs) {
      blobs.filter { (it.hops ?: 0) < photoHopBudget && store.getBlob(it.hash) == null }.map { it.hash }
    } else emptyList()
    if (wantEvents.isNotEmpty() || wantBlobHashes.isNotEmpty()) peer.link.send(WireMessage.Want(wantEvents, wantBlobHashes))
    // Records first: push everything this peer is not known to hold.
    sendEvents(peer, ours.filter { it !in peer.knownEvents }.mapNotNull { store.getEvent(it) })
    val unseen = relayable(store.listBlobs()).filter { it.hash !in peer.knownBlobs }
    if (unseen.isNotEmpty()) {
      peer.knownBlobs += unseen.map { it.hash }
      peer.link.send(WireMessage.Inventory(emptyList(), unseen))
    }
  }

  private fun onWant(peer: PeerState, ids: List<String>, hashes: List<String>) {
    sendEvents(peer, ids.mapNotNull { store.getEvent(it) })
    for (h in hashes) store.getBlob(h)?.let { (meta, data) -> peer.link.send(WireMessage.Blob(withHops(meta), data.toBase64())) }
  }

  private fun onEvents(peerId: String, peer: PeerState, events: List<EventEnvelope>) {
    val fresh = accept(events, peerId)
    // Acknowledge every valid event we now hold, including duplicates, so the sender can mark delivery.
    val held = events.map { it.eventId }.distinct().filter { store.getEvent(it) != null }
    peer.knownEvents += held
    if (held.isNotEmpty()) peer.link.send(WireMessage.Ack(held, emptyList()))
    forward(fresh, except = peerId)
  }

  private fun accept(events: List<EventEnvelope>, from: String?): List<EventEnvelope> {
    val fresh = mutableListOf<EventEnvelope>()
    for (e in events) {
      val check = verifyEnvelope(e, incidentId)
      if (check is EnvelopeCheck.Rejected) { emit(MeshEvent.Rejected(check.reason, from ?: "import")); continue }
      val existing = store.getEvent(e.eventId)
      if (existing != null) {
        if (existing.contentHash != e.contentHash) emit(MeshEvent.Rejected("eventId reused with different content", from ?: "import"))
        continue
      }
      if (store.putEvent(e)) { fresh += e; emit(MeshEvent.Event(e, from)) }
    }
    return fresh
  }

  private fun onBlob(peerId: String, peer: PeerState, wire: BlobMeta, b64: String) {
    val meta = wire.withoutHops()
    val hops = (wire.hops ?: 0) + 1
    val data = b64.fromBase64() ?: return emit(MeshEvent.Rejected("blob not base64", peerId))
    if (sha256(data) != meta.hash || data.size != meta.size) return emit(MeshEvent.Rejected("blob hash mismatch", peerId))
    peer.knownBlobs += meta.hash
    val inserted = store.putBlob(meta, data)
    if (inserted || hops < (blobHops[meta.hash] ?: Int.MAX_VALUE)) blobHops[meta.hash] = hops
    peer.link.send(WireMessage.Ack(emptyList(), listOf(meta.hash)))
    if (inserted) { emit(MeshEvent.Blob(meta, peerId)); announce(meta, except = peerId) }
  }

  private fun onAck(peerId: String, peer: PeerState, ids: List<String>, hashes: List<String>) {
    peer.knownBlobs += hashes
    for (id in ids) {
      peer.knownEvents += id
      if (store.getEvent(id) != null) { store.addAck(id, peerId); emit(MeshEvent.Ack(id, peerId)) }
    }
  }

  private fun sendEvents(peer: PeerState, events: List<EventEnvelope>) {
    // A call for help jumps the queue: SOS events go in the first batch, whatever the backlog.
    events.sortedByDescending { isUrgent(it) }.chunked(batchSize).forEach { batch ->
      peer.knownEvents += batch.map { it.eventId }
      peer.link.send(WireMessage.Events(batch))
    }
  }

  /** Store-and-forward: pass new events to every other compatible peer that lacks them. */
  private fun forward(events: List<EventEnvelope>, except: String?) {
    if (events.isEmpty()) return
    for ((id, p) in peers) {
      if (id == except || p.info?.compatible != true) continue
      sendEvents(p, events.filter { it.eventId !in p.knownEvents })
    }
  }

  private fun announce(meta: BlobMeta, except: String?) {
    val wire = withHops(meta)
    if (wire.hops!! >= photoHopBudget) return
    for ((id, p) in peers) {
      if (id == except || p.info?.compatible != true || meta.hash in p.knownBlobs) continue
      p.knownBlobs += meta.hash
      p.link.send(WireMessage.Inventory(emptyList(), listOf(wire)))
    }
  }
}
