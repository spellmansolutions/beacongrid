import CryptoKit
import Foundation

/// Canonical JSON, byte-for-byte identical to packages/mesh-core/src/canonical.ts:
///  - object keys sorted by UTF-16 code unit, no whitespace
///  - strings escaped exactly as ECMAScript JSON.stringify does
///  - numbers must be safe integers
/// Verified against packages/event-schema/fixtures/canonical-vectors.json.
public enum CanonicalError: Error, Equatable {
  case notAnInteger(Double)
  case unsafeInteger(Int64)
}

private let maxSafe: Int64 = 9_007_199_254_740_991

public func canonicalJSON(_ value: JSONValue) throws -> String {
  var out = ""
  try write(value, into: &out)
  return out
}

private func write(_ value: JSONValue, into out: inout String) throws {
  switch value {
  case .null: out += "null"
  case .bool(let b): out += b ? "true" : "false"
  case .int(let i):
    guard i >= -maxSafe, i <= maxSafe else { throw CanonicalError.unsafeInteger(i) }
    out += String(i)
  case .double(let d): throw CanonicalError.notAnInteger(d)
  case .string(let s): out += jsonString(s)
  case .array(let a):
    out += "["
    for (n, v) in a.enumerated() {
      if n > 0 { out += "," }
      try write(v, into: &out)
    }
    out += "]"
  case .object(let o):
    out += "{"
    let keys = o.keys.sorted { $0.utf16.lexicographicallyPrecedes($1.utf16) }
    for (n, k) in keys.enumerated() {
      if n > 0 { out += "," }
      out += jsonString(k)
      out += ":"
      try write(o[k]!, into: &out)
    }
    out += "}"
  }
}

/// JSON.stringify string escaping: quote, backslash, the five short escapes, other control
/// characters as \u00xx (lowercase hex). Everything else, including non-ASCII, stays literal.
public func jsonString(_ s: String) -> String {
  var out = "\""
  for scalar in s.unicodeScalars {
    switch scalar {
    case "\"": out += "\\\""
    case "\\": out += "\\\\"
    case "\u{08}": out += "\\b"
    case "\u{0C}": out += "\\f"
    case "\n": out += "\\n"
    case "\r": out += "\\r"
    case "\t": out += "\\t"
    default:
      if scalar.value < 0x20 {
        out += String(format: "\\u%04x", scalar.value)
      } else {
        out.unicodeScalars.append(scalar)
      }
    }
  }
  return out + "\""
}

/// "sha256:<hex>" of UTF-8 text or raw bytes.
public func sha256(_ text: String) -> String { sha256(Data(text.utf8)) }

public func sha256(_ data: Data) -> String {
  "sha256:" + SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}
