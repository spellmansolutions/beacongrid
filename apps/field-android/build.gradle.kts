plugins {
  id("com.android.application") version "9.2.1" apply false
  // Kotlin Gradle plugin on the classpath: AGP 9's built-in Kotlin uses it, and :mesh is plain JVM Kotlin.
  id("org.jetbrains.kotlin.jvm") version "2.4.21" apply false
  id("org.jetbrains.kotlin.plugin.compose") version "2.4.21" apply false
}
