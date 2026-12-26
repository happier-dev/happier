import Foundation
import Security

struct HomeCertificateStoredBinding: Codable {
  let id: String
  let fingerprint: String
  let label: String
  let issuer: String?
  let expiresAt: Date

  init(_ identity: HomeCertificateIdentity) {
    id = UUID().uuidString
    fingerprint = identity.fingerprint
    label = identity.label
    issuer = identity.issuer
    expiresAt = identity.expiresAt
  }

  func display(_ status: String, managed: Bool = false, locked: Bool = false) -> [String: Any] {
    [
      "status": status, "label": label, "issuer": issuer.map { $0 as Any } ?? NSNull(),
      "expiresAt": expiresAt.timeIntervalSince1970 * 1000, "managed": managed, "locked": locked,
    ]
  }
}

// A device-local origin association is independent of Keychain items that can survive reinstall.
struct HomeCertificateStore {
  private let prefix = "dev.happier.home-client-certificate."

  func bindings() throws -> [String: HomeCertificateStoredBinding] {
    do {
      return try JSONDecoder().decode([String: HomeCertificateStoredBinding].self, from: Data(contentsOf: url()))
    } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
      return [:]
    }
  }

  func save(_ bindings: [String: HomeCertificateStoredBinding]) throws {
    try JSONEncoder().encode(bindings).write(to: url(), options: [.atomic, .completeFileProtection])
  }

  func identity(_ binding: HomeCertificateStoredBinding) -> SecIdentity? {
    var result: CFTypeRef?
    let query = selector(binding.fingerprint).merging([kSecReturnRef as String: true]) { _, value in value }
    guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let result,
          CFGetTypeID(result) == SecIdentityGetTypeID() else { return nil }
    return (result as! SecIdentity)
  }

  func chain(_ binding: HomeCertificateStoredBinding) throws -> [Data] {
    var result: CFTypeRef?
    let query = chainSelector(binding.fingerprint).merging([kSecReturnData as String: true]) { _, value in value }
    guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let encoded = result as? Data
    else { throw HomeCertificateFailure.unavailable }
    return try JSONDecoder().decode([Data].self, from: encoded)
  }

  func updateChain(_ chain: [Data], for binding: HomeCertificateStoredBinding) throws {
    let attributes = [kSecValueData as String: try JSONEncoder().encode(chain)]
    guard SecItemUpdate(chainSelector(binding.fingerprint) as CFDictionary, attributes as CFDictionary) == errSecSuccess
    else { throw HomeCertificateFailure.unavailable }
  }

  func store(_ candidate: HomeCertificateIdentity, binding: HomeCertificateStoredBinding) throws -> Bool {
    let identityQuery: [String: Any] = [
      kSecValueRef as String: candidate.identity,
      kSecAttrLabel as String: prefix + binding.fingerprint,
      kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
    ]
    let status = SecItemAdd(identityQuery as CFDictionary, nil)
    if status == errSecDuplicateItem, identity(binding) != nil { return false }
    guard status == errSecSuccess else { throw HomeCertificateFailure.unavailable }

    do {
      let chain = try JSONEncoder().encode(candidate.chain)
      let chainQuery = chainSelector(binding.fingerprint).merging([
        kSecValueData as String: chain,
        kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
      ]) { _, value in value }
      guard SecItemAdd(chainQuery as CFDictionary, nil) == errSecSuccess else {
        throw HomeCertificateFailure.unavailable
      }
      return true
    } catch {
      SecItemDelete(selector(binding.fingerprint) as CFDictionary)
      throw error
    }
  }

  func remove(_ binding: HomeCertificateStoredBinding) throws {
    for query in [selector(binding.fingerprint), chainSelector(binding.fingerprint)] {
      let status = SecItemDelete(query as CFDictionary)
      if status != errSecSuccess && status != errSecItemNotFound { throw HomeCertificateFailure.unavailable }
    }
  }

  private func selector(_ fingerprint: String) -> [String: Any] {
    [kSecClass as String: kSecClassIdentity, kSecAttrLabel as String: prefix + fingerprint]
  }

  private func chainSelector(_ fingerprint: String) -> [String: Any] {
    [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: prefix + "chain", kSecAttrAccount as String: fingerprint]
  }

  private func url() throws -> URL {
    var directory = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
      .appendingPathComponent("HomeClientCertificate", isDirectory: true)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try directory.setResourceValues(values)
    return directory.appendingPathComponent("bindings.json")
  }
}
