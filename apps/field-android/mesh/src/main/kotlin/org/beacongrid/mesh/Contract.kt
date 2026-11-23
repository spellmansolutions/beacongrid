package org.beacongrid.mesh

/**
 * The AI output contract (packages/event-schema/taxonomy.json and ai-observation.schema.json).
 * The schema constrains the model where the runtime supports it; normalizeOutput enforces the
 * same rules again on whatever comes back, because model output is data, never trusted.
 */
object Taxonomy {
  val categories = listOf(
    "access_obstruction", "structural_damage_observed", "flooding", "fire_or_smoke", "utility_hazard", "roadway_status",
    "supply_request", "communication_failure", "assistance_requested", "person_last_seen", "general_observation", "unknown",
  )
  val humanOnly = setOf("assistance_requested", "person_last_seen")
  val aiCategories = categories.filter { it !in humanOnly }
  val tags = listOf(
    "debris", "roadway_obstruction", "structural_damage_observed", "water", "smoke_visible", "fire_visible",
    "utility_line_visible", "vehicle", "signage", "equipment", "unknown",
  )
  val accessStates = listOf("open", "partial", "blocked", "unknown")
  const val MAX_TAGS = 4
  const val MAX_SUMMARY = 120

  fun label(key: String) = key.replace('_', ' ')
}

class ContractViolation(message: String) : Exception(message)

private val FORBIDDEN = listOf(
  Regex("""-?\d{1,3}\.\d{3,}\s*,\s*-?\d{1,3}\.\d{3,}"""), // lat,lon
  Regex("""\+?\d[\d\s().-]{7,}\d"""), // phone-like
  Regex("""\b\d+\s+(people|persons|victims|casualties|bodies|injured|dead)\b""", RegexOption.IGNORE_CASE),
)

/** Parse and clamp model output to the contract. Returns the output and the repairs made. */
fun normalizeOutput(raw: String): Pair<AiOutput, List<String>> {
  val text = raw.trim().removePrefix("```json").removePrefix("```").removeSuffix("```").trim()
  val o = try { Json.parse(text).obj } catch (_: JsonParseException) { null } ?: throw ContractViolation("model output is not a JSON object")
  val repairs = mutableListOf<String>()

  var category = o["category"]?.string ?: ""
  if (category in Taxonomy.humanOnly) { repairs += "category $category is human-only"; category = "unknown" }
  if (category !in Taxonomy.aiCategories) throw ContractViolation("invalid category \"$category\"")

  val rawTags = o["tags"]?.list ?: emptyList()
  var tags = rawTags.mapNotNull { it.string }.filter { it in Taxonomy.tags }.distinct()
  if (tags.size != rawTags.size) repairs += "dropped unknown or duplicate tags"
  if (tags.size > Taxonomy.MAX_TAGS) { tags = tags.take(Taxonomy.MAX_TAGS); repairs += "trimmed tags" }

  var access = o["accessState"]?.string ?: ""
  if (access !in Taxonomy.accessStates) { repairs += "invalid accessState"; access = "unknown" }

  var summary = o["summary"]?.string?.trim() ?: ""
  var review = o["needsHumanReview"]?.bool == true
  if (FORBIDDEN.any { it.containsMatchIn(summary) }) {
    repairs += "summary contained coordinates, a phone number or a casualty count"
    summary = ""
    review = true
  }
  if (summary.length > Taxonomy.MAX_SUMMARY) { summary = summary.take(Taxonomy.MAX_SUMMARY - 1).trimEnd() + "…"; repairs += "trimmed summary" }
  if (repairs.isNotEmpty()) review = true
  return AiOutput(category, tags, access, summary, o["mentionsPerson"]?.bool == true, review) to repairs
}
