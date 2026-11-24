package org.beacongrid.mesh

import java.security.MessageDigest

/**
 * A JSON value that keeps integers and doubles apart, so canonical hashing can refuse
 * non-integers exactly as the TypeScript implementation does. Includes a small strict parser
 * and two writers: plain (for the wire) and canonical (for hashing).
 */
sealed interface Json {
  data object Null : Json
  data class Bool(val value: Boolean) : Json
  data class Int(val value: Long) : Json
  data class Num(val value: Double) : Json
  data class Str(val value: String) : Json
  data class Arr(val items: List<Json>) : Json
  data class Obj(val fields: Map<String, Json>) : Json

  operator fun get(key: String): Json? = (this as? Obj)?.fields?.get(key)
  val string: String? get() = (this as? Str)?.value
  val bool: Boolean? get() = (this as? Bool)?.value
  val long: Long? get() = (this as? Int)?.value
  /** Any JSON number (integer or not) as a double. */
  val number: Double? get() = (this as? Int)?.value?.toDouble() ?: (this as? Num)?.value
  val list: List<Json>? get() = (this as? Arr)?.items
  val obj: Map<String, Json>? get() = (this as? Obj)?.fields
  val stringList: List<String> get() = list?.mapNotNull { it.string } ?: emptyList()

  companion object {
    fun parse(text: String): Json = Parser(text).parseDocument()
    fun of(s: String) = Str(s)
    fun of(b: Boolean) = Bool(b)
    fun of(n: Long) = Int(n)
    fun of(n: kotlin.Int) = Int(n.toLong())
    fun arr(vararg items: Json) = Arr(items.toList())
    fun strings(items: List<String>) = Arr(items.map { Str(it) })
    fun obj(vararg pairs: Pair<String, Json>) = Obj(linkedMapOf(*pairs))
  }
}

class JsonParseException(message: String) : Exception(message)
class CanonicalException(message: String) : Exception(message)

private const val MAX_SAFE = 9_007_199_254_740_991L

/** Plain JSON for the wire (insertion order, no whitespace). Doubles allowed. */
fun Json.toJsonString(): String = StringBuilder().also { write(this, it, canonical = false) }.toString()

/**
 * Canonical JSON, byte-for-byte identical to packages/mesh-core/src/canonical.ts: keys sorted by
 * UTF-16 code unit, JSON.stringify string escaping, safe integers only.
 */
fun canonicalJson(value: Json): String = StringBuilder().also { write(value, it, canonical = true) }.toString()

private fun write(v: Json, out: StringBuilder, canonical: Boolean) {
  when (v) {
    Json.Null -> out.append("null")
    is Json.Bool -> out.append(if (v.value) "true" else "false")
    is Json.Int -> {
      if (canonical && (v.value > MAX_SAFE || v.value < -MAX_SAFE)) throw CanonicalException("unsafe integer ${v.value}")
      out.append(v.value)
    }
    is Json.Num -> {
      if (canonical) throw CanonicalException("only safe integers are allowed, got ${v.value}")
      out.append(v.value)
    }
    is Json.Str -> writeString(v.value, out)
    is Json.Arr -> {
      out.append('[')
      v.items.forEachIndexed { i, item -> if (i > 0) out.append(','); write(item, out, canonical) }
      out.append(']')
    }
    is Json.Obj -> {
      out.append('{')
      // Kotlin String.compareTo compares UTF-16 code units, like JavaScript's default sort.
      val keys = if (canonical) v.fields.keys.sorted() else v.fields.keys.toList()
      keys.forEachIndexed { i, k ->
        if (i > 0) out.append(',')
        writeString(k, out)
        out.append(':')
        write(v.fields.getValue(k), out, canonical)
      }
      out.append('}')
    }
  }
}

/** JSON.stringify escaping: quote, backslash, five short escapes, other controls as \u00xx. */
private fun writeString(s: String, out: StringBuilder) {
  out.append('"')
  for (c in s) {
    when (c) {
      '"' -> out.append("\\\"")
      '\\' -> out.append("\\\\")
      '\b' -> out.append("\\b")
      '\u000C' -> out.append("\\f")
      '\n' -> out.append("\\n")
      '\r' -> out.append("\\r")
      '\t' -> out.append("\\t")
      else -> if (c.code < 0x20) out.append("\\u%04x".format(c.code)) else out.append(c)
    }
  }
  out.append('"')
}

fun sha256(text: String): String = sha256(text.toByteArray(Charsets.UTF_8))

fun sha256(bytes: ByteArray): String =
  "sha256:" + MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

private class Parser(private val s: String) {
  private var i = 0

  fun parseDocument(): Json {
    val v = value()
    ws()
    if (i != s.length) fail("trailing characters")
    return v
  }

  private fun fail(msg: String): Nothing = throw JsonParseException("$msg at $i")

  private fun ws() {
    while (i < s.length && s[i] in " \t\r\n") i++
  }

  private fun value(): Json {
    ws()
    if (i >= s.length) fail("unexpected end")
    return when (s[i]) {
      '{' -> obj()
      '[' -> arr()
      '"' -> Json.Str(str())
      't' -> lit("true", Json.Bool(true))
      'f' -> lit("false", Json.Bool(false))
      'n' -> lit("null", Json.Null)
      else -> num()
    }
  }

  private fun lit(word: String, v: Json): Json {
    if (!s.startsWith(word, i)) fail("bad literal")
    i += word.length
    return v
  }

  private fun obj(): Json {
    i++
    val m = linkedMapOf<String, Json>()
    ws()
    if (i < s.length && s[i] == '}') { i++; return Json.Obj(m) }
    while (true) {
      ws()
      if (i >= s.length || s[i] != '"') fail("expected key")
      val k = str()
      ws()
      if (i >= s.length || s[i] != ':') fail("expected :")
      i++
      m[k] = value()
      ws()
      when (s.getOrNull(i)) {
        ',' -> i++
        '}' -> { i++; return Json.Obj(m) }
        else -> fail("expected , or }")
      }
    }
  }

  private fun arr(): Json {
    i++
    val l = mutableListOf<Json>()
    ws()
    if (i < s.length && s[i] == ']') { i++; return Json.Arr(l) }
    while (true) {
      l += value()
      ws()
      when (s.getOrNull(i)) {
        ',' -> i++
        ']' -> { i++; return Json.Arr(l) }
        else -> fail("expected , or ]")
      }
    }
  }

  private fun str(): String {
    i++
    val b = StringBuilder()
    while (true) {
      if (i >= s.length) fail("unterminated string")
      val c = s[i++]
      when (c) {
        '"' -> return b.toString()
        '\\' -> {
          val e = s.getOrNull(i++) ?: fail("bad escape")
          when (e) {
            '"' -> b.append('"'); '\\' -> b.append('\\'); '/' -> b.append('/')
            'b' -> b.append('\b'); 'f' -> b.append('\u000C'); 'n' -> b.append('\n')
            'r' -> b.append('\r'); 't' -> b.append('\t')
            'u' -> {
              if (i + 4 > s.length) fail("bad unicode escape")
              b.append(s.substring(i, i + 4).toInt(16).toChar())
              i += 4
            }
            else -> fail("bad escape")
          }
        }
        else -> b.append(c)
      }
    }
  }

  private fun num(): Json {
    val start = i
    if (s.getOrNull(i) == '-') i++
    while (i < s.length && s[i].isDigit()) i++
    var isInt = true
    if (s.getOrNull(i) == '.') { isInt = false; i++; while (i < s.length && s[i].isDigit()) i++ }
    if (s.getOrNull(i) == 'e' || s.getOrNull(i) == 'E') {
      isInt = false
      i++
      if (s.getOrNull(i) == '+' || s.getOrNull(i) == '-') i++
      while (i < s.length && s[i].isDigit()) i++
    }
    val t = s.substring(start, i)
    if (t.isEmpty() || t == "-") fail("bad number")
    if (isInt) t.toLongOrNull()?.let { return Json.Int(it) }
    val d = t.toDouble()
    // Whole numbers written as 1.0 are integers (JSON has one number type).
    return if (d % 1.0 == 0.0 && kotlin.math.abs(d) <= MAX_SAFE) Json.Int(d.toLong()) else Json.Num(d)
  }
}
