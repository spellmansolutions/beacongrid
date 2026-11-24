package org.beacongrid.mesh

import java.math.BigInteger
import java.security.KeyFactory
import java.security.PrivateKey
import java.security.PublicKey
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.X509EncodedKeySpec
import java.util.Base64

/**
 * Signed event envelopes (stretch S6), a port of packages/mesh-core/src/signing.ts.
 * ECDSA P-256 / SHA-256 over the UTF-8 contentHash. Wire form:
 *   "es256:" + base64url(65-byte uncompressed public key) + "." + base64url(64-byte r||s)
 * Pure JCA so the JVM tests and the app share it; the app keeps its key in Android Keystore.
 */
const val SIGNATURE_PREFIX = "es256:"

fun interface EventSigner {
  /** Returns the full wire signature for a contentHash. */
  fun sign(contentHash: String): String
}

private val b64url = Base64.getUrlEncoder().withoutPadding()
private val b64urlDecoder = Base64.getUrlDecoder()

/** DER SubjectPublicKeyInfo prefix for an uncompressed P-256 point; the 65-byte point follows. */
private val P256_SPKI_PREFIX = byteArrayOf(
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86.toByte(), 0x48, 0xce.toByte(), 0x3d, 0x02, 0x01,
  0x06, 0x08, 0x2a, 0x86.toByte(), 0x48, 0xce.toByte(), 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
)

/** 65-byte uncompressed point from a JCA/Keystore P-256 public key. */
fun rawPublicKey(key: PublicKey): ByteArray {
  val ec = key as ECPublicKey
  fun fixed(n: BigInteger): ByteArray {
    val b = n.toByteArray().dropWhile { it == 0.toByte() }.toByteArray()
    require(b.size <= 32) { "not a P-256 key" }
    return ByteArray(32 - b.size) + b
  }
  return byteArrayOf(0x04) + fixed(ec.w.affineX) + fixed(ec.w.affineY)
}

/** JCA SHA256withECDSA emits DER; the wire uses fixed 64-byte r||s like WebCrypto and CryptoKit. */
internal fun derToRaw(der: ByteArray): ByteArray {
  var i = 2
  if (der[1].toInt() and 0x80 != 0) i += der[1].toInt() and 0x7f
  fun int(): ByteArray {
    require(der[i] == 0x02.toByte()); val len = der[i + 1].toInt(); val v = der.copyOfRange(i + 2, i + 2 + len); i += 2 + len
    val t = v.dropWhile { it == 0.toByte() }.toByteArray(); require(t.size <= 32)
    return ByteArray(32 - t.size) + t
  }
  return int() + int()
}

internal fun rawToDer(raw: ByteArray): ByteArray {
  fun int(b: ByteArray): ByteArray {
    var t = b.dropWhile { it == 0.toByte() }.toByteArray()
    if (t.isEmpty()) t = byteArrayOf(0)
    if (t[0].toInt() and 0x80 != 0) t = byteArrayOf(0) + t
    return byteArrayOf(0x02, t.size.toByte()) + t
  }
  val body = int(raw.copyOfRange(0, 32)) + int(raw.copyOfRange(32, 64))
  return byteArrayOf(0x30, body.size.toByte()) + body
}

/** A signer over any JCA P-256 private key (a Keystore key on Android, a software key in tests). */
fun jcaSigner(privateKey: PrivateKey, publicKey: PublicKey): EventSigner {
  val pub = b64url.encodeToString(rawPublicKey(publicKey))
  return EventSigner { hash ->
    val s = Signature.getInstance("SHA256withECDSA")
    s.initSign(privateKey)
    s.update(hash.toByteArray(Charsets.UTF_8))
    "$SIGNATURE_PREFIX$pub.${b64url.encodeToString(derToRaw(s.sign()))}"
  }
}

fun EventEnvelope.signedWith(signer: EventSigner): EventEnvelope = copy(signature = signer.sign(contentHash))

/** True if the signature is well formed and valid for this envelope's contentHash. */
fun verifySignature(e: EventEnvelope): Boolean {
  val sig = e.signature ?: return false
  if (!sig.startsWith(SIGNATURE_PREFIX)) return false
  val parts = sig.removePrefix(SIGNATURE_PREFIX).split('.')
  if (parts.size != 2) return false
  return try {
    val point = b64urlDecoder.decode(parts[0])
    val raw = b64urlDecoder.decode(parts[1])
    if (point.size != 65 || point[0] != 0x04.toByte() || raw.size != 64) return false
    val key = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(P256_SPKI_PREFIX + point))
    val v = Signature.getInstance("SHA256withECDSA")
    v.initVerify(key)
    v.update(e.contentHash.toByteArray(Charsets.UTF_8))
    v.verify(rawToDer(raw))
  } catch (_: Exception) {
    false
  }
}
