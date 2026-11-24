import CryptoKit
import Foundation

/// Signed event envelopes (stretch S6), a port of packages/mesh-core/src/signing.ts.
/// ECDSA P-256 / SHA-256 over the UTF-8 contentHash. Wire form:
///   "es256:" + base64url(65-byte uncompressed public key) + "." + base64url(64-byte r||s)
/// On a phone the key lives in the Secure Enclave; the Simulator has none and uses a software key.
public let signaturePrefix = "es256:"

public protocol EventSigner: Sendable {
  /// Returns the full wire signature for a contentHash.
  func sign(_ contentHash: String) throws -> String
}

func base64url(_ d: Data) -> String {
  d.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
    .replacingOccurrences(of: "=", with: "")
}

func fromBase64url(_ s: String) -> Data? {
  guard s.range(of: "^[A-Za-z0-9_-]*$", options: .regularExpression) != nil else { return nil }
  var t = s.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
  t += String(repeating: "=", count: (4 - t.count % 4) % 4)
  return Data(base64Encoded: t)
}

/// A software P-256 key (tests, the Simulator).
public struct SoftwareSigner: EventSigner, @unchecked Sendable {
  public let key: P256.Signing.PrivateKey
  public init(key: P256.Signing.PrivateKey = .init()) { self.key = key }
  public func sign(_ contentHash: String) throws -> String {
    let sig = try key.signature(for: Data(contentHash.utf8))
    return signaturePrefix + base64url(key.publicKey.x963Representation) + "." + base64url(sig.rawRepresentation)
  }
}

/// A Secure Enclave P-256 key: the private key never leaves the enclave.
public struct SecureEnclaveSigner: EventSigner, @unchecked Sendable {
  public let key: SecureEnclave.P256.Signing.PrivateKey
  public init(key: SecureEnclave.P256.Signing.PrivateKey) { self.key = key }
  public func sign(_ contentHash: String) throws -> String {
    let sig = try key.signature(for: Data(contentHash.utf8))
    return signaturePrefix + base64url(key.publicKey.x963Representation) + "." + base64url(sig.rawRepresentation)
  }
}

extension EventEnvelope {
  public func signed(with signer: any EventSigner) throws -> EventEnvelope {
    var e = self
    e.signature = try signer.sign(contentHash)
    return e
  }
}

/// True if the signature is well formed and valid for this envelope's contentHash.
public func verifySignature(_ e: EventEnvelope) -> Bool {
  guard let sig = e.signature, sig.hasPrefix(signaturePrefix) else { return false }
  let parts = sig.dropFirst(signaturePrefix.count).split(separator: ".", omittingEmptySubsequences: false)
  guard parts.count == 2, let point = fromBase64url(String(parts[0])), let raw = fromBase64url(String(parts[1])),
    point.count == 65, point.first == 4, raw.count == 64,
    let key = try? P256.Signing.PublicKey(x963Representation: point),
    let s = try? P256.Signing.ECDSASignature(rawRepresentation: raw)
  else { return false }
  return key.isValidSignature(s, for: Data(e.contentHash.utf8))
}
