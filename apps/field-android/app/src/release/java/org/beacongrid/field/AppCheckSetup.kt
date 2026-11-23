package org.beacongrid.field

import com.google.firebase.appcheck.FirebaseAppCheck
import com.google.firebase.appcheck.playintegrity.PlayIntegrityAppCheckProviderFactory

/** Release builds on real devices: Play Integrity. */
object AppCheckSetup {
  fun install(appCheck: FirebaseAppCheck) = appCheck.installAppCheckProviderFactory(PlayIntegrityAppCheckProviderFactory.getInstance())
}
