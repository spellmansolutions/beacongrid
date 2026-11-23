plugins { id("org.jetbrains.kotlin.jvm") }

// Platform-neutral RescueMesh core for Android: JSON, canonical hashing, sealed envelopes,
// the journal, the mesh node and the read model. Tested on the JVM against the shared fixtures.
kotlin { jvmToolchain(17) }

dependencies {
  testImplementation(kotlin("test"))
}

tasks.test {
  useJUnitPlatform()
  systemProperty("beacongrid.fixtures", rootProject.projectDir.resolve("../../packages/event-schema/fixtures").absolutePath)
}
