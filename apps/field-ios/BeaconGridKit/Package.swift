// swift-tools-version: 6.0
import PackageDescription

/// Platform-neutral RescueMesh core for the iOS field app: canonical JSON, sealed envelopes,
/// the file journal, the mesh node, the RadioSim transport and the read model. Kept free of UI
/// and Firebase so it is unit-tested with `swift test` against the shared JSON test vectors.
let package = Package(
  name: "BeaconGridKit",
  platforms: [.iOS(.v18), .macOS(.v15)],
  products: [.library(name: "BeaconGridKit", targets: ["BeaconGridKit"])],
  targets: [
    .target(name: "BeaconGridKit"),
    .testTarget(name: "BeaconGridKitTests", dependencies: ["BeaconGridKit"]),
  ]
)
