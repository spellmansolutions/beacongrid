package org.beacongrid.mesh

/**
 * Deterministic read model for the field app, a subset of packages/mesh-core/src/projection.ts.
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

data class IncidentView(
  val observations: Map<String, FieldObservation> = emptyMap(),
  val tasks: Map<String, FieldTask> = emptyMap(),
  val cloudAccepted: Set<String> = emptySet(),
)

fun projectIncident(events: List<EventEnvelope>): IncidentView {
  val sorted = events.sortedWith(compareBy({ it.occurredAt }, { it.eventId }))
  val obs = LinkedHashMap<String, FieldObservation>()
  val tasks = LinkedHashMap<String, FieldTask>()
  val accepted = HashSet<String>()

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
  return IncidentView(obs.mapValues { (_, o) -> o.copy(cloudAccepted = o.createdEventId in accepted) }, tasks, accepted)
}

enum class DeliveryState(val label: String) { LOCAL_ONLY("Only on this phone"), PEER_RECEIVED("Reached a peer"), CLOUD_ACCEPTED("Safe in the cloud") }

fun deliveryState(eventId: String, acks: List<String>, view: IncidentView): DeliveryState = when {
  eventId in view.cloudAccepted -> DeliveryState.CLOUD_ACCEPTED
  acks.isNotEmpty() -> DeliveryState.PEER_RECEIVED
  else -> DeliveryState.LOCAL_ONLY
}
