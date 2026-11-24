package org.beacongrid.field

import android.content.pm.PackageManager
import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.util.Log
import org.beacongrid.mesh.EventSigner
import org.beacongrid.mesh.jcaSigner
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.spec.ECGenParameterSpec

/**
 * This device's event-signing key (S6): ECDSA P-256 in Android Keystore, in StrongBox when the
 * phone has one. The private key never leaves secure hardware; the app only asks it to sign.
 * One key per install, kept across demo runs, so HQ sees one stable key for this device id.
 */
object DeviceKey {
  private const val ALIAS = "beacongrid-event-signing"
  private const val TAG = "BeaconGrid"

  /** "StrongBox", "TEE" or "software", for the status screen. */
  var protection: String = "none"
    private set

  fun signer(context: Context): EventSigner? = try {
    val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    if (!ks.containsAlias(ALIAS)) generate(context)
    val entry = ks.getEntry(ALIAS, null) as KeyStore.PrivateKeyEntry
    protection = describe(entry.privateKey)
    jcaSigner(entry.privateKey, entry.certificate.publicKey)
  } catch (e: Exception) {
    Log.w(TAG, "No signing key; events go out unsigned", e)
    null
  }

  private fun generate(context: Context) {
    fun spec(strongBox: Boolean) = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN)
      .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
      .setDigests(KeyProperties.DIGEST_SHA256)
      .apply { if (strongBox && Build.VERSION.SDK_INT >= 28) setIsStrongBoxBacked(true) }
      .build()
    val g = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
    val hasStrongBox = Build.VERSION.SDK_INT >= 28 && context.packageManager.hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE)
    try {
      g.initialize(spec(hasStrongBox)); g.generateKeyPair()
    } catch (e: StrongBoxUnavailableException) {
      g.initialize(spec(false)); g.generateKeyPair()
    }
  }

  private fun describe(key: PrivateKey): String = try {
    val info = java.security.KeyFactory.getInstance(key.algorithm, "AndroidKeyStore")
      .getKeySpec(key, android.security.keystore.KeyInfo::class.java)
    when {
      Build.VERSION.SDK_INT >= 31 && info.securityLevel == KeyProperties.SECURITY_LEVEL_STRONGBOX -> "StrongBox"
      Build.VERSION.SDK_INT >= 31 && info.securityLevel == KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT -> "TEE"
      Build.VERSION.SDK_INT < 31 && @Suppress("DEPRECATION") info.isInsideSecureHardware -> "secure hardware"
      else -> "software"
    }
  } catch (_: Exception) { "unknown" }
}
