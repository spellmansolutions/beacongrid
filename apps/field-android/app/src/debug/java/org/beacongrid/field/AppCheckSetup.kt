package org.beacongrid.field

import com.google.firebase.appcheck.FirebaseAppCheck
import com.google.firebase.appcheck.debug.DebugAppCheckProviderFactory

/** Debug builds (emulators): the debug provider. Its token is logged once and registered in the console. */
object AppCheckSetup {
  fun install(appCheck: FirebaseAppCheck) = appCheck.installAppCheckProviderFactory(DebugAppCheckProviderFactory.getInstance())
}
