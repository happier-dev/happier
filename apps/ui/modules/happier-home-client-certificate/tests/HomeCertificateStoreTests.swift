import Foundation
import Security
import UIKit

private let importPrefix = "dev.happier.home-client-certificate."
private let sharedGroup = "TESTTEAM01.dev.happier.certificate-store-shared"
private var refusedLabel: String?

// Only the failing readback uses a substitute. Every other operation uses the simulator's Security framework.
func SecItemCopyMatching(_ query: CFDictionary, _ result: UnsafeMutablePointer<CFTypeRef?>?) -> OSStatus {
  let attributes = query as NSDictionary
  if let refusedLabel, attributes[kSecClass] as? String == kSecClassIdentity as String,
     attributes[kSecAttrLabel] as? String == refusedLabel,
     attributes[kSecReturnRef] as? Bool == true {
    return errSecItemNotFound
  }
  return Security.SecItemCopyMatching(query, result)
}

private struct CheckFailure: Error {
  let message: String
}

private func require(_ condition: Bool, _ message: String) throws {
  if !condition { throw CheckFailure(message: message) }
}

private func fixture(_ name: String) throws -> HomeCertificateIdentity {
  let url = Bundle.main.bundleURL.appendingPathComponent(name + ".p12")
  return try HomeCertificateIdentity.read(data: Data(contentsOf: url), password: "fixture")
}

private func firstReadCleansOnlyUnusedImports() throws {
  let original = HomeCertificateStore()
  let saved = try fixture("saved")
  let orphan = try fixture("orphan")
  let external = try fixture("external")
  let savedBinding = HomeCertificateStoredBinding(saved)
  let orphanBinding = HomeCertificateStoredBinding(orphan)
  let externalLabel = importPrefix + external.fingerprint
  let externalStatus = SecItemAdd([
    kSecValueRef as String: external.identity,
    kSecAttrLabel as String: externalLabel,
    kSecAttrAccessGroup as String: sharedGroup,
    kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
  ] as CFDictionary, nil)
  try require(externalStatus == errSecSuccess, "could not install shared-group fixture")
  let savedAdded = try original.store(saved, binding: savedBinding)
  let orphanAdded = try original.store(orphan, binding: orphanBinding)
  try require(savedAdded && orphanAdded, "could not install personal fixtures")
  try original.save(["https://other.example.test": savedBinding])
  try require(original.identity(orphanBinding) != nil, "orphan fixture is missing before first read")

  let firstUse = HomeCertificateStore()
  let bindings = try firstUse.bindings()
  try require(bindings["https://other.example.test"]?.id == savedBinding.id, "another Home lost its binding")
  try require(firstUse.identity(savedBinding) != nil, "another Home lost the identity that shares this key")
  let externalQuery: [String: Any] = [
    kSecClass as String: kSecClassIdentity, kSecAttrAccessGroup as String: sharedGroup,
    kSecAttrLabel as String: externalLabel,
  ]
  try require(Security.SecItemCopyMatching(externalQuery as CFDictionary, nil) == errSecSuccess,
              "an identity in another access group was removed")
  try require(firstUse.identity(orphanBinding) == nil, "the unused personal import survived the first read")
}

private func failedReadbackLeavesEarlierBinding() throws {
  let store = HomeCertificateStore()
  let saved = try fixture("saved")
  let previous = HomeCertificateStoredBinding(saved)
  let candidate = try fixture("replacement")
  let replacement = HomeCertificateStoredBinding(candidate)
  let entries = try store.bindings()
  try require(entries["https://other.example.test"] != nil, "expected a previous binding")
  refusedLabel = importPrefix + replacement.fingerprint
  var failed = false
  do {
    _ = try store.store(candidate, binding: replacement)
  } catch HomeCertificateFailure.unavailable {
    failed = true
  }
  refusedLabel = nil
  let after = try store.bindings()
  try require(after["https://other.example.test"]?.fingerprint == previous.fingerprint, "the earlier binding changed")
  try require(store.identity(previous) != nil, "the earlier identity stopped working")
  try require(failed, "the fresh import returned success without being readable")
  try require(store.identity(replacement) == nil, "the failed addition was left in Keychain")
}

private func unreadableBindingFileKeepsImports() throws {
  let store = HomeCertificateStore()
  let saved = try fixture("saved")
  let orphan = try fixture("unreadable")
  let savedBinding = HomeCertificateStoredBinding(saved)
  let orphanBinding = HomeCertificateStoredBinding(orphan)
  let added = try store.store(orphan, binding: orphanBinding)
  try require(added && store.identity(orphanBinding) != nil, "could not install the unused import")
  try store.save(["https://other.example.test": savedBinding])
  try require(store.identity(savedBinding) != nil, "expected the saved import before denying the file read")

  let files = FileManager.default
  let support = try files.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: false)
  let bindingFile = support.appendingPathComponent("HomeClientCertificate/bindings.json")
  let permissions = try files.attributesOfItem(atPath: bindingFile.path)[.posixPermissions]
  try files.setAttributes([.posixPermissions: 0], ofItemAtPath: bindingFile.path)
  defer {
    if let permissions { try? files.setAttributes([.posixPermissions: permissions], ofItemAtPath: bindingFile.path) }
  }
  let firstUse = HomeCertificateStore()
  do {
    _ = try firstUse.bindings()
    throw CheckFailure(message: "the first read did not report the unreadable file")
  } catch let error as CocoaError where error.code == .fileReadNoPermission {
    // Foundation found the existing file and refused the read.
  }
  try require(firstUse.identity(savedBinding) != nil, "a read error removed the saved import")
  try require(firstUse.identity(orphanBinding) != nil, "a read error removed an unused import")
}

@main
final class HomeCertificateStoreTests: UIResponder, UIApplicationDelegate {
  func applicationDidBecomeActive(_ application: UIApplication) {
    DispatchQueue.main.async { self.runTests() }
  }

  private func runTests() {
    var failed = 0
    for (name, test) in [
      ("first read cleans only unused imports", firstReadCleansOnlyUnusedImports),
      ("failed readback leaves the earlier binding", failedReadbackLeavesEarlierBinding),
      ("unreadable bindings retain personal imports", unreadableBindingFileKeepsImports),
    ] {
      do {
        try test()
        print("PASS \(name)")
      } catch let error as CheckFailure {
        failed += 1
        print("FAIL \(name): \(error.message)")
      } catch {
        failed += 1
        print("FAIL \(name): unexpected error \(error)")
      }
    }
    print("HomeCertificateStoreTests: 3 tests, \(failed) failed")
    exit(failed == 0 ? 0 : 1)
  }
}
