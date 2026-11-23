package org.beacongrid.field

import android.app.Application
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.appcheck.FirebaseAppCheck

class FieldApp : Application() {
  override fun onCreate() {
    super.onCreate()
    // Without a Firebase config the app still captures, structures on-device and syncs over the mesh.
    if (BuildConfig.FIREBASE_API_KEY.isNotEmpty() && BuildConfig.FIREBASE_APP_ID.isNotEmpty()) {
      val options = FirebaseOptions.Builder()
        .setApiKey(BuildConfig.FIREBASE_API_KEY)
        .setApplicationId(BuildConfig.FIREBASE_APP_ID)
        .setProjectId(BuildConfig.FIREBASE_PROJECT_ID)
        .build()
      FirebaseApp.initializeApp(this, options)
      // App Check before any AI Logic call, so every request carries a token.
      AppCheckSetup.install(FirebaseAppCheck.getInstance())
    }
  }

  companion object {
    val firebaseReady: Boolean get() = FirebaseApp.getApps(appContext ?: return false).isNotEmpty()
    var appContext: Application? = null
  }

  init { appContext = this }
}
