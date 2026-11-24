import FirebaseAppCheck
import FirebaseCore
import SwiftUI

@main
struct BeaconGridFieldApp: App {
  @State private var model = FieldModel()

  init() {
    // App Check first, so every AI Logic request carries a token. The Simulator uses the debug
    // provider (token registered in the Firebase console, passed as FIRAAppCheckDebugToken);
    // a device build uses App Attest.
    #if targetEnvironment(simulator)
      AppCheck.setAppCheckProviderFactory(AppCheckDebugProviderFactory())
    #else
      AppCheck.setAppCheckProviderFactory(AppAttestProviderFactory())
    #endif
    // GoogleService-Info.plist is not in the repository; without it the app works offline and on the mesh, with no cloud AI.
    if Bundle.main.path(forResource: "GoogleService-Info", ofType: "plist") != nil {
      FirebaseApp.configure()
    }
    Ledger.applyBarAppearance()
  }

  var body: some Scene {
    WindowGroup {
      RootView()
        .environment(model)
        .task { await model.start() }
    }
  }
}

/// App Attest provider for real devices.
final class AppAttestProviderFactory: NSObject, AppCheckProviderFactory {
  func createProvider(with app: FirebaseApp) -> (any AppCheckProvider)? { AppAttestProvider(app: app) }
}
