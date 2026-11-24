package org.beacongrid.mesh

import java.security.SecureRandom
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

const val SCHEMA_VERSION = 2
const val PROTOCOL_VERSION = 1

/** The sealed, immutable event (packages/event-schema/schema/envelope.schema.json). */
data class EventEnvelope(
  val schemaVersion: Int,
  val eventId: String,
  val incidentId: String,
  val eventType: String,
  val authorDeviceId: String,
  val occurredAt: String,
  val recordedAt: String,
  val payload: Map<String, Json>,
  val contentHash: String,
  val signature: String?,
) {
  /** Everything except contentHash and signature: what the hash covers. */
  fun unsealed(): Json = Json.obj(
    "schemaVersion" to Json.of(schemaVersion),
    "eventId" to Json.of(eventId),
    "incidentId" to Json.of(incidentId),
    "eventType" to Json.of(eventType),
    "authorDeviceId" to Json.of(authorDeviceId),
    "occurredAt" to Json.of(occurredAt),
    "recordedAt" to Json.of(recordedAt),
    "payload" to Json.Obj(payload),
  )

  fun computeContentHash(): String = sha256(canonicalJson(unsealed()))

  fun toJson(): Json {
    val m = LinkedHashMap((unsealed() as Json.Obj).fields)
    m["contentHash"] = Json.of(contentHash)
    m["signature"] = signature?.let { Json.of(it) } ?: Json.Null
    return Json.Obj(m)
  }

  companion object {
    /** Returns null if a required field is missing or of the wrong type. */
    fun fromJson(j: Json): EventEnvelope? {
      val o = j.obj ?: return null
      return EventEnvelope(
        schemaVersion = o["schemaVersion"]?.long?.toInt() ?: return null,
        eventId = o["eventId"]?.string ?: return null,
        incidentId = o["incidentId"]?.string ?: return null,
        eventType = o["eventType"]?.string ?: return null,
        authorDeviceId = o["authorDeviceId"]?.string ?: return null,
        occurredAt = o["occurredAt"]?.string ?: return null,
        recordedAt = o["recordedAt"]?.string ?: return null,
        payload = o["payload"]?.obj ?: return null,
        contentHash = o["contentHash"]?.string ?: return null,
        signature = o["signature"]?.string,
      )
    }
  }
}

private val ISO = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)

/** Same format as Date.toISOString(): UTC, milliseconds, trailing Z. */
fun isoTimestamp(instant: Instant): String = ISO.format(instant)

fun createEnvelope(
  incidentId: String,
  authorDeviceId: String,
  eventType: String,
  payload: Map<String, Json>,
  occurredAt: Instant? = null,
  now: Instant = Instant.now(),
): EventEnvelope {
  val e = EventEnvelope(
    SCHEMA_VERSION, ulid(now.toEpochMilli()), incidentId, eventType, authorDeviceId,
    isoTimestamp(occurredAt ?: now), isoTimestamp(now), payload, "", null,
  )
  return e.copy(contentHash = e.computeContentHash())
}

sealed interface EnvelopeCheck {
  data object Ok : EnvelopeCheck
  data class Rejected(val reason: String) : EnvelopeCheck
}

private val ULID_RE = Regex("^[0-9A-HJKMNP-TV-Z]{26}$")

/** Structural and integrity checks applied to every event received from a peer or the cloud. */
fun verifyEnvelope(e: EventEnvelope, incidentId: String): EnvelopeCheck {
  if (e.schemaVersion != SCHEMA_VERSION) return EnvelopeCheck.Rejected("unsupported schemaVersion")
  if (!ULID_RE.matches(e.eventId)) return EnvelopeCheck.Rejected("bad eventId")
  if (e.incidentId != incidentId) return EnvelopeCheck.Rejected("wrong incident")
  if (e.authorDeviceId.isEmpty()) return EnvelopeCheck.Rejected("missing author")
  val expected = try { e.computeContentHash() } catch (_: CanonicalException) { return EnvelopeCheck.Rejected("not canonicalisable") }
  if (expected != e.contentHash) return EnvelopeCheck.Rejected("contentHash mismatch")
  // Unsigned is accepted (older clients, seed data) and flagged at HQ; a present signature must be valid.
  if (e.signature != null && !verifySignature(e)) return EnvelopeCheck.Rejected("bad signature")
  return EnvelopeCheck.Ok
}

private const val CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
private val random = SecureRandom()

/** 48-bit millisecond time + 80 random bits, Crockford base32, sortable by time. */
fun ulid(nowMs: Long = System.currentTimeMillis()): String {
  val sb = StringBuilder()
  var t = nowMs
  val time = CharArray(10)
  for (i in 9 downTo 0) { time[i] = CROCKFORD[(t % 32).toInt()]; t /= 32 }
  sb.append(time)
  repeat(16) { sb.append(CROCKFORD[random.nextInt(32)]) }
  return sb.toString()
}
