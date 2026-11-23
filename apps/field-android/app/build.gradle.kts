import java.util.Properties

plugins {
  id("com.android.application")
  id("org.jetbrains.kotlin.plugin.compose")
}

// Firebase web-style config comes from local.properties (gitignored), never from the repository:
//   beacongrid.firebase.apiKey=...  beacongrid.firebase.appId=...  beacongrid.firebase.projectId=...
//   beacongrid.radiosim.url=ws://10.0.2.2:8787   (the emulator's alias for the host machine)
val local = Properties().apply {
  val f = rootProject.file("local.properties")
  if (f.exists()) f.inputStream().use { load(it) }
}
fun prop(key: String, default: String = "") = (local.getProperty(key) ?: default).replace("\"", "")

android {
  namespace = "org.beacongrid.field"
  compileSdk { version = release(37) { minorApiLevel = 1 } }

  defaultConfig {
    applicationId = "org.beacongrid.field"
    minSdk = 26
    targetSdk = 36
    versionCode = 1
    versionName = "0.1"
    buildConfigField("String", "FIREBASE_API_KEY", "\"${prop("beacongrid.firebase.apiKey")}\"")
    buildConfigField("String", "FIREBASE_APP_ID", "\"${prop("beacongrid.firebase.appId")}\"")
    buildConfigField("String", "FIREBASE_PROJECT_ID", "\"${prop("beacongrid.firebase.projectId")}\"")
    buildConfigField("String", "RADIOSIM_URL", "\"${prop("beacongrid.radiosim.url", "ws://10.0.2.2:8787")}\"")
  }

  buildTypes {
    release {
      isMinifyEnabled = false
    }
  }
  buildFeatures {
    compose = true
    buildConfig = true
  }
  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }
}

kotlin { jvmToolchain(17) }

dependencies {
  implementation(project(":mesh"))

  implementation(platform("androidx.compose:compose-bom:2026.11.01"))
  implementation("androidx.compose.ui:ui")
  implementation("androidx.compose.material3:material3")
  implementation("androidx.compose.material:material-icons-extended")
  implementation("androidx.activity:activity-compose:1.13.0")
  implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.11.1")
  implementation("androidx.lifecycle:lifecycle-runtime-compose:2.11.1")

  // Firebase AI Logic with hybrid inference (Gemini Nano on device, Gemini in the cloud).
  implementation(platform("com.google.firebase:firebase-bom:35.2.0"))
  implementation("com.google.firebase:firebase-ai")
  implementation("com.google.firebase:firebase-ai-ondevice:16.0.0-beta08")
  implementation("com.google.firebase:firebase-appcheck-playintegrity")
  debugImplementation("com.google.firebase:firebase-appcheck-debug")

  implementation("com.squareup.okhttp3:okhttp:5.5.1")
  implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.11.0")
}
