package org.beacongrid.mesh

/**
 * Deterministic read model for the field app, a subset of packages/mesh-core/src/projection.ts
 * (reports, tasks, chat messages, broadcasts, device names, team roster and roll calls).
 * Every device derives the same view from the same set of events, whatever their order.
 */
data class AiOutput(
  val category: String,
  val tags: List<String>,
  val accessState: String,
  val summary: String,
  val mentionsPerson: Boolean,
  val needsHumanReview: Boolean,
) {
  fun toJson(): Json = Json.obj(
    "category" to Json.of(category), "tags" to Json.strings(tags), "accessState" to Json.of(accessState),
    "summary" to Json.of(summary), "mentionsPerson" to Json.of(mentionsPerson), "needsHumanReview" to Json.of(needsHumanReview),
  )

  companion object {
    fun fromJson(j: Json?): AiOutput? {
      val o = j?.obj ?: return null
      return AiOutput(
        o["category"]?.string ?: return null, o["tags"]?.stringList ?: emptyList(), o["accessState"]?.string ?: "unknown",
        o["summary"]?.string ?: "", o["mentionsPerson"]?.bool ?: false, o["needsHumanReview"]?.bool ?: false,
      )
    }
  }
}

data class Suggestion(
  val eventId: String,
  val output: AiOutput,
  val route: String,
  val model: String,
  val purpose: String,
  val inferredByDeviceId: String,
  val at: String,
)

data class Confirmed(val category: String, val tags: List<String>, val accessState: String, val summary: String, val disposition: String, val byDeviceId: String)

data class FieldObservation(
  val observationId: String,
  val createdEventId: String,
  val authorDeviceId: String,
  val occurredAt: String,
  val kind: String,
  val humanStatement: String,
  val privacyClass: String,
  val evidenceHashes: List<String>,
  val suggestions: List<Suggestion> = emptyList(),
  val confirmed: Confirmed? = null,
  val cloudAccepted: Boolean = false,
  /** Where it was reported (simulated in the demo); null if the report has none. */
  val location: GeoPoint? = null,
)

data class GeoPoint(val latE7: Long, val lonE7: Long)

data class FieldTask(
  val taskId: String,
  val eventId: String,
  val description: String,
  val assigneeDeviceId: String?,
  val approvedBy: String,
  val status: String,
  val createdAt: String,
  /** Reports the commander cited when approving the task. */
  val observationIds: List<String> = emptyList(),
)

/** Where a message was sent from; [simulated] in the demo. */
data class MessageLocation(val latE7: Long, val lonE7: Long, val accuracyM: Long, val simulated: Boolean)

/** A chat message. [to] null = everyone on the incident. Every device relays and can read it: addressed, not private. */
data class MessageView(
  val messageId: String,
  val eventId: String,
  val authorDeviceId: String,
  /** Optional sender name ("Sam, team B"). */
  val authorLabel: String,
  val to: String?,
  val text: String,
  val evidenceHashes: List<String>,
  val replyTo: String?,
  val privacyClass: String,
  val location: MessageLocation?,
  val at: String,
)

/** A commander's broadcast to every device. Relayed like any event; shown until it expires. */
data class BroadcastView(
  val broadcastId: String,
  val eventId: String,
  val authorDeviceId: String,
  val issuedBy: String,
  val text: String,
  /** "info" or "urgent". */
  val priority: String,
  val expiresAt: String,
  val at: String,
)

data class IncidentView(
  val observations: Map<String, FieldObservation> = emptyMap(),
  val tasks: Map<String, FieldTask> = emptyMap(),
  val cloudAccepted: Set<String> = emptySet(),
  val messages: Map<String, MessageView> = emptyMap(),
  val broadcasts: Map<String, BroadcastView> = emptyMap(),
  /** Human-readable names devices gave themselves (device.named); the latest wins. */
  val deviceNames: Map<String, DeviceName> = emptyMap(),
  /** Every device heard from (seed authors excluded): last event, last known position. */
  val team: Map<String, TeamMemberView> = emptyMap(),
  val rollCalls: Map<String, RollCallView> = emptyMap(),
  /** Calls for help, active and resolved. */
  val sos: Map<String, SosView> = emptyMap(),
)

data class DeviceName(val name: String, val at: String)

/** A device's display name with its id, or the id alone: "Sam · team B (android-38c6)". */
fun deviceLabel(view: IncidentView, deviceId: String): String {
  val n = view.deviceNames[deviceId]?.name
  return if (!n.isNullOrEmpty()) "$n ($deviceId)" else deviceId
}

const val MAX_DEVICE_NAME = 40
private val CONTROL_CHARS = Regex("[\\u0000-\\u001f\\u007f]")
private val WHITESPACE = Regex("(?U)\\s+")

/** Names are short, single-line and trimmed; anything else is ignored. */
fun cleanDeviceName(v: String?): String =
  v?.replace(CONTROL_CHARS, " ")?.replace(WHITESPACE, " ")?.trim()?.take(MAX_DEVICE_NAME) ?: ""

private const val BROADCAST_DEFAULT_MS = 2L * 3600_000

private fun nonEmpty(j: Json?): String? = j?.string?.takeIf { it.isNotEmpty() }

fun projectIncident(events: List<EventEnvelope>): IncidentView {
  val sorted = events.sortedWith(compareBy({ it.occurredAt }, { it.eventId }))
  val obs = LinkedHashMap<String, FieldObservation>()
  val tasks = LinkedHashMap<String, FieldTask>()
  val accepted = HashSet<String>()
  val messages = LinkedHashMap<String, MessageView>()
  val broadcasts = LinkedHashMap<String, BroadcastView>()
  val names = LinkedHashMap<String, DeviceName>()

  for (e in sorted) {
    val p = e.payload
    when (e.eventType) {
      "observation.created" -> {
        val id = p["observationId"]?.string ?: continue
        if (id in obs) continue
        obs[id] = FieldObservation(
          id, e.eventId, e.authorDeviceId, e.occurredAt, if (p["kind"]?.string == "photo") "photo" else "note",
          p["humanStatement"]?.string ?: "", if (p["privacyClass"]?.string == "person_related") "person_related" else "general",
          p["evidenceHashes"]?.stringList ?: emptyList(),
          location = p["location"]?.let { l -> l["latE7"]?.long?.let { lat -> l["lonE7"]?.long?.let { lon -> GeoPoint(lat, lon) } } },
        )
      }
      "task.created" -> {
        // A task without a named approver is ignored: AI can never dispatch.
        val id = p["taskId"]?.string ?: continue
        val by = p["approvedBy"]?.string?.takeIf { it.isNotEmpty() } ?: continue
        if (id in tasks) continue
        tasks[id] = FieldTask(id, e.eventId, p["description"]?.string ?: "", p["assigneeDeviceId"]?.string, by, "open", e.occurredAt, p["observationIds"]?.stringList ?: emptyList())
      }
      "sync.cloud_accepted" -> accepted += p["eventIds"]?.stringList ?: emptyList()
      "message.posted" -> {
        // Needs an id and text or a photo; the first event with an id wins.
        val id = nonEmpty(p["messageId"]) ?: continue
        val text = (p["text"]?.string ?: "").take(500)
        val evidence = p["evidenceHashes"]?.stringList ?: emptyList()
        if (id in messages || (text.isEmpty() && evidence.isEmpty())) continue
        val l = p["location"]
        val lat = l?.get("latE7")?.long
        val lon = l?.get("lonE7")?.long
        val to = nonEmpty(p["to"])
        messages[id] = MessageView(
          id, e.eventId, e.authorDeviceId, (p["authorLabel"]?.string ?: "").take(40),
          if (to != null && to != "all") to else null,
          text, evidence.take(1), nonEmpty(p["replyTo"]),
          if (p["privacyClass"]?.string == "person_related") "person_related" else "general",
          if (lat != null && lon != null) MessageLocation(lat, lon, l?.get("accuracyM")?.long ?: 0L, l?.get("simulated")?.bool == true) else null,
          e.occurredAt,
        )
      }
      "device.named" -> {
        // A device names only itself: the name is keyed by the event's author. Sorted by time, so
        // the latest name wins; an empty name clears it.
        val name = cleanDeviceName(p["name"]?.string)
        if (name.isNotEmpty()) names[e.authorDeviceId] = DeviceName(name, e.occurredAt) else names.remove(e.authorDeviceId)
      }
      "broadcast.issued" -> {
        // Like a task, a broadcast without a named person behind it is ignored.
        val id = nonEmpty(p["broadcastId"]) ?: continue
        val text = (p["text"]?.string ?: "").take(280)
        val by = nonEmpty(p["issuedBy"]) ?: continue
        if (text.isEmpty() || id in broadcasts) continue
        val expires = nonEmpty(p["expiresAt"])
          ?: runCatching { isoTimestamp(java.time.Instant.parse(e.occurredAt).plusMillis(BROADCAST_DEFAULT_MS)) }.getOrDefault("")
        broadcasts[id] = BroadcastView(
          id, e.eventId, e.authorDeviceId, by.take(60), text,
          if (p["priority"]?.string == "urgent") "urgent" else "info", expires, e.occurredAt,
        )
      }
    }
  }
  for (e in sorted) {
    val p = e.payload
    when (e.eventType) {
      "ai.suggestion" -> {
        val id = p["observationId"]?.string ?: continue
        val o = obs[id] ?: continue
        val out = AiOutput.fromJson(p["output"]) ?: continue
        obs[id] = o.copy(suggestions = o.suggestions + Suggestion(
          e.eventId, out, if (p["route"]?.string == "IN_CLOUD") "IN_CLOUD" else "ON_DEVICE", p["model"]?.string ?: "",
          if (p["purpose"]?.string == "second_opinion") "second_opinion" else "capture_tags", e.authorDeviceId, e.occurredAt,
        ))
      }
      "observation.confirmed" -> {
        val id = p["observationId"]?.string ?: continue
        val o = obs[id] ?: continue
        val c = p["confirmed"]?.obj ?: continue
        val d = p["disposition"]?.string
        obs[id] = o.copy(confirmed = Confirmed(
          c["category"]?.string ?: "unknown", c["tags"]?.stringList ?: emptyList(), c["accessState"]?.string ?: "unknown",
          c["summary"]?.string ?: "", if (d == "accepted" || d == "edited") d else "manual", e.authorDeviceId,
        ))
      }
      "task.status" -> {
        val id = p["taskId"]?.string ?: continue
        val s = p["status"]?.string ?: continue
        val t = tasks[id] ?: continue
        if (s in setOf("acknowledged", "in_progress", "done", "unable")) tasks[id] = t.copy(status = s)
      }
    }
  }
  val (team, rollCalls) = projectTeam(sorted)
  return IncidentView(obs.mapValues { (_, o) -> o.copy(cloudAccepted = o.createdEventId in accepted) }, tasks, accepted, messages, broadcasts, names, team, rollCalls, projectSos(sorted))
}

enum class DeliveryState(val label: String) { LOCAL_ONLY("Only on this phone"), PEER_RECEIVED("Reached a peer"), CLOUD_ACCEPTED("Safe in the cloud") }

fun deliveryState(eventId: String, acks: List<String>, view: IncidentView): DeliveryState = when {
  eventId in view.cloudAccepted -> DeliveryState.CLOUD_ACCEPTED
  acks.isNotEmpty() -> DeliveryState.PEER_RECEIVED
  else -> DeliveryState.LOCAL_ONLY
}
