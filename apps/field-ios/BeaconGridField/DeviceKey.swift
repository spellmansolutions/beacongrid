import BeaconGridKit
import CryptoKit
import Foundation
import Security

/// This device's event-signing key (S6). On a phone: a Secure Enclave P-256 key, whose private
/// half never leaves the enclave; the Keychain holds only the enclave's wrapped handle. The
/// Simulator has no enclave, so it uses a software key kept in the Keychain. One key per
/// install, kept across demo runs, so HQ sees one stable key for this device id.
@MainActor
enum DeviceKey {
  private static let account = "beacongrid-event-signing"

  /// Where the key lives, for the status screen.
  static private(set) var protection = "none"

  static func signer() -> (any EventSigner)? {
    do {
      if SecureEnclave.isAvailable {
        let key: SecureEnclave.P256.Signing.PrivateKey
        if let blob = read() {
          key = try .init(dataRepresentation: blob)
        } else {
          key = try .init()
          try save(key.dataRepresentation)
        }
        protection = "Secure Enclave"
        return SecureEnclaveSigner(key: key)
      }
      let key: P256.Signing.PrivateKey
      if let raw = read() {
        key = try .init(rawRepresentation: raw)
      } else {
        key = .init()
        try save(key.rawRepresentation)
      }
      protection = "software (Simulator)"
      return SoftwareSigner(key: key)
    } catch {
      return nil
    }
  }

  private static func query() -> [String: Any] {
    [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "org.beacongrid.field", kSecAttrAccount as String: account]
  }

  private static func read() -> Data? {
    var q = query()
    q[kSecReturnData as String] = true
    var out: CFTypeRef?
    return SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess ? out as? Data : nil
  }

  private static func save(_ data: Data) throws {
    var q = query()
    q[kSecValueData as String] = data
    q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    let status = SecItemAdd(q as CFDictionary, nil)
    guard status == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
  }
}
