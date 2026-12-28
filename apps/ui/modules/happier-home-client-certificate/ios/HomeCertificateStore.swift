import Foundation
import LocalAuthentication
import OSLog
import Security

struct HomeCertificateStoredBinding: Codable {
  let id: String
  let fingerprint: String
  let label: String
  let issuer: String?
  let expiresAt: Date
  // The chain verified at this origin. Bindings of earlier builds read theirs from the Keychain.
  let chain: [Data]?

  init(_ identity: HomeCertificateIdentity, id: String = UUID().uuidString) {
    self.id = id
    fingerprint = identity.fingerprint
    label = identity.label
    issuer = identity.issuer
    expiresAt = identity.expiresAt
    chain = identity.chain
  }

  func display(_ status: String, managed: Bool = false, locked: Bool = false) -> [String: Any] {
    [
      "status": status, "label": label, "issuer": issuer.map { $0 as Any } ?? NSNull(),
      "expiresAt": expiresAt.timeIntervalSince1970 * 1000, "managed": managed, "locked": locked,
    ]
  }
}

// A device-local origin association is independent of Keychain items that can survive reinstall.
final class HomeCertificateStore {
  private let prefix = "dev.happier.home-client-certificate."
  private let log = Logger(subsystem: "dev.happier.home-client-certificate", category: "store")
  // The module calls the store on its serial worker.
  private var needsOrphanCleanup = true

  func bindings() throws -> [String: HomeCertificateStoredBinding] {
    let entries: [String: HomeCertificateStoredBinding]
    do {
      entries = try JSONDecoder().decode([String: HomeCertificateStoredBinding].self, from: Data(contentsOf: url()))
    } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
      entries = [:]
    }
    if needsOrphanCleanup {
      needsOrphanCleanup = false
      removeUnusedImports(retaining: Set(entries.values.map(\.fingerprint)))
    }
    return entries
  }

  private func removeUnusedImports(retaining fingerprints: Set<String>) {
    let authentication = LAContext()
    authentication.interactionNotAllowed = true
    let query: [String: Any] = [
      kSecClass as String: kSecClassIdentity,
      kSecMatchLimit as String: kSecMatchLimitAll,
      kSecReturnAttributes as String: true,
      kSecReturnRef as String: true,
      kSecUseAuthenticationContext as String: authentication,
    ]
    var result: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &result)
    if status == errSecItemNotFound { return }
    guard status == errSecSuccess, let imports = result as? [[String: Any]] else {
      log.error("Could not inspect unused certificate imports")
      return
    }

    for item in imports {
      guard let group = personalAccessGroup(of: item),
            let label = item[kSecAttrLabel as String] as? String, label.hasPrefix(prefix),
            let value = item[kSecValueRef as String],
            CFGetTypeID(value as CFTypeRef) == SecIdentityGetTypeID() else { continue }
      let identity = value as! SecIdentity
      var leaf: SecCertificate?
      guard SecIdentityCopyCertificate(identity, &leaf) == errSecSuccess, let leaf else { continue }
      let fingerprint = HomeCertificateIdentity.fingerprint(of: SecCertificateCopyData(leaf) as Data)
      guard label == prefix + fingerprint, !fingerprints.contains(fingerprint) else { continue }

      let ownedIdentity = selector(fingerprint, accessGroup: group)
      let removed = SecItemDelete(ownedIdentity as CFDictionary)
      guard removed == errSecSuccess else {
        if removed != errSecItemNotFound { log.error("Could not remove an unused certificate import") }
        continue
      }
      var ownedChain = chainSelector(fingerprint)
      ownedChain[kSecAttrAccessGroup as String] = group
      let chainStatus = SecItemDelete(ownedChain as CFDictionary)
      if chainStatus != errSecSuccess && chainStatus != errSecItemNotFound {
        log.error("Could not remove an unused certificate chain")
      }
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
    if let chain = binding.chain { return chain }
    var result: CFTypeRef?
    let query = chainSelector(binding.fingerprint).merging([kSecReturnData as String: true]) { _, value in value }
    guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let encoded = result as? Data
    else { throw HomeCertificateFailure.unavailable }
    return try JSONDecoder().decode([Data].self, from: encoded)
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
    guard identity(binding) != nil else {
      removeUnreadableImport(binding.fingerprint)
      throw HomeCertificateFailure.unavailable
    }
    return true
  }

  func remove(_ binding: HomeCertificateStoredBinding) throws {
    for query in [selector(binding.fingerprint), chainSelector(binding.fingerprint)] {
      let status = SecItemDelete(query as CFDictionary)
      if status != errSecSuccess && status != errSecItemNotFound { throw HomeCertificateFailure.unavailable }
    }
  }

  private func removeUnreadableImport(_ fingerprint: String) {
    // Look up the leaf independently when the identity lookup cannot reopen the import.
    let query: [String: Any] = [
      kSecClass as String: kSecClassCertificate,
      kSecAttrLabel as String: prefix + fingerprint,
      kSecMatchLimit as String: kSecMatchLimitAll,
      kSecReturnAttributes as String: true,
      kSecReturnRef as String: true,
    ]
    var result: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &result)
    guard status == errSecSuccess, let leaves = result as? [[String: Any]] else {
      log.error("Could not locate the unreadable certificate import for rollback")
      return
    }
    for item in leaves {
      guard let group = personalAccessGroup(of: item),
            let value = item[kSecValueRef as String],
            CFGetTypeID(value as CFTypeRef) == SecCertificateGetTypeID() else { continue }
      let leaf = value as! SecCertificate
      guard HomeCertificateIdentity.fingerprint(of: SecCertificateCopyData(leaf) as Data) == fingerprint else { continue }

      let addedItem = selector(fingerprint, accessGroup: group)
      let removed = SecItemDelete(addedItem as CFDictionary)
      if removed != errSecSuccess && removed != errSecItemNotFound {
        log.error("Could not roll back an unreadable certificate import")
      }
      return
    }
    log.error("Could not establish ownership of an unreadable certificate import")
  }

  private func personalAccessGroup(of item: [String: Any]) -> String? {
    guard let bundleID = Bundle.main.bundleIdentifier,
          let group = item[kSecAttrAccessGroup as String] as? String,
          // The app-private access group is the App ID: TeamPrefix.bundleID.
          group.split(separator: ".", maxSplits: 1).dropFirst().first == Substring(bundleID) else { return nil }
    return group
  }

  private func selector(_ fingerprint: String, accessGroup: String? = nil) -> [String: Any] {
    var query: [String: Any] = [kSecClass as String: kSecClassIdentity, kSecAttrLabel as String: prefix + fingerprint]
    query[kSecAttrAccessGroup as String] = accessGroup
    return query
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
