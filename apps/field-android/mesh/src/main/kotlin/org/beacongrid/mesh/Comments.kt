package org.beacongrid.mesh

/**
 * Comment threads, ported from packages/mesh-core/src/projection.ts (CommentView).
 *
 * comment.added { commentId, target: { type, id }, text?, evidenceHashes?, authorLabel?, privacyClass? }
 *
 * Anyone can comment on a report, a task, a place note, a call for help or a lead. A comment needs
 * text (up to 500 characters) or a photo; the first event with a comment id wins.
 */
val COMMENT_TARGET_TYPES = listOf("observation", "task", "place", "sos", "lead")

const val MAX_COMMENT = 500

data class CommentView(
  val commentId: String,
  val eventId: String,
  val targetType: String,
  val targetId: String,
  val authorDeviceId: String,
  val authorLabel: String,
  val text: String,
  val evidenceHashes: List<String>,
  val privacyClass: String,
  val at: String,
)

/** The key a thread is stored under in [IncidentView.comments]. */
fun commentKey(targetType: String, targetId: String) = "$targetType:$targetId"

/** Comment threads keyed "<targetType>:<targetId>", oldest first. [sorted] must be ordered by time, then event id. */
internal fun projectComments(sorted: List<EventEnvelope>): Map<String, List<CommentView>> {
  val seen = HashSet<String>()
  val threads = LinkedHashMap<String, MutableList<CommentView>>()
  for (e in sorted) {
    if (e.eventType != "comment.added") continue
    val p = e.payload
    val id = p["commentId"]?.string?.takeIf { it.isNotEmpty() } ?: continue
    val type = p["target"]?.get("type")?.string ?: continue
    val targetId = p["target"]?.get("id")?.string?.takeIf { it.isNotEmpty() } ?: continue
    if (id in seen || type !in COMMENT_TARGET_TYPES) continue
    val text = (p["text"]?.string ?: "").take(MAX_COMMENT)
    val evidence = p["evidenceHashes"]?.stringList ?: emptyList()
    if (text.isEmpty() && evidence.isEmpty()) continue
    seen += id
    threads.getOrPut(commentKey(type, targetId)) { mutableListOf() } += CommentView(
      id, e.eventId, type, targetId, e.authorDeviceId, (p["authorLabel"]?.string ?: "").take(40), text, evidence.take(1),
      if (p["privacyClass"]?.string == "person_related") "person_related" else "general", e.occurredAt,
    )
  }
  return threads
}
