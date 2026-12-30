import CryptoKit
import Foundation
import Security

enum HomeCertificateFailure: String, Error {
  case unavailable = "client_certificate_unavailable"
  case unsupported = "client_certificate_unsupported"
  case proxyRequired = "client_certificate_proxy_required"
  case locked = "client_certificate_locked"
  case revoked = "client_certificate_revoked"
  case expired = "client_certificate_expired"
  case invalidImport = "client_certificate_import_invalid"
  case importAuthentication = "client_certificate_import_authentication"
  case noIdentity = "client_certificate_import_no_identity"

  var response: [String: String] { ["status": "failed", "code": rawValue] }
}

struct HomeCertificateIdentity {
  let identity: SecIdentity
  let chain: [Data]
  let fingerprint: String
  let label: String
  let issuer: String?
  let expiresAt: Date

  init(identity: SecIdentity, chain: [SecCertificate]) throws {
    try self.init(identity: identity, chainData: chain.map { SecCertificateCopyData($0) as Data })
  }

  init(identity: SecIdentity, chainData: [Data], managed: Bool = false) throws {
    var leaf: SecCertificate?
    guard SecIdentityCopyCertificate(identity, &leaf) == errSecSuccess, let leaf else {
      throw HomeCertificateFailure.noIdentity
    }
    var key: SecKey?
    let keyStatus = SecIdentityCopyPrivateKey(identity, &key)
    if managed && keyStatus == errSecInteractionNotAllowed { throw HomeCertificateFailure.locked }
    guard keyStatus == errSecSuccess, key != nil else {
      throw HomeCertificateFailure.noIdentity
    }
    let leafData = SecCertificateCopyData(leaf) as Data
    let dates = try Self.validity(leaf: leaf, der: leafData)
    guard dates.notAfter > Date() else { throw HomeCertificateFailure.expired }
    guard dates.notBefore <= Date() else { throw HomeCertificateFailure.unavailable }
    self.identity = identity
    self.chain = chainData.filter { $0 != leafData }
    self.fingerprint = Self.fingerprint(of: leafData)
    self.label = (SecCertificateCopySubjectSummary(leaf) as String?) ?? "Certificate"
    self.issuer = self.chain.first.flatMap { SecCertificateCreateWithData(nil, $0 as CFData) }
      .flatMap { SecCertificateCopySubjectSummary($0) as String? }
    self.expiresAt = dates.notAfter
  }

  static func fingerprint(of leafData: Data) -> String {
    SHA256.hash(data: leafData).map { String(format: "%02x", $0) }.joined()
  }

  static func managed(_ identity: SecIdentity) throws -> Self {
    var leaf: SecCertificate?
    guard SecIdentityCopyCertificate(identity, &leaf) == errSecSuccess, let leaf else {
      throw HomeCertificateFailure.unavailable
    }
    var trust: SecTrust?
    var chain: [SecCertificate] = []
    // ManagedApp supplies the identity's leaf. Use locally provisioned
    // intermediates when Security can build a chain without contacting the network.
    if SecTrustCreateWithCertificates(leaf, SecPolicyCreateBasicX509(), &trust) == errSecSuccess,
       let trust, SecTrustSetNetworkFetchAllowed(trust, false) == errSecSuccess {
      _ = SecTrustEvaluateWithError(trust, nil)
      chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate] ?? []
    }
    return try Self(identity: identity, chainData: chain.map { SecCertificateCopyData($0) as Data }, managed: true)
  }

  static func read(data: Data, password: String) throws -> Self {
    var raw: CFArray?
    let status = SecPKCS12Import(data as CFData, [kSecImportExportPassphrase: password] as CFDictionary, &raw)
    switch status {
    case errSecSuccess: break
    case errSecAuthFailed: throw HomeCertificateFailure.importAuthentication
    case errSecDecode: throw HomeCertificateFailure.invalidImport
    default: throw HomeCertificateFailure.unavailable
    }
    guard let items = raw as? [[String: Any]], items.count == 1, let item = items.first,
          let value = item[kSecImportItemIdentity as String], CFGetTypeID(value as CFTypeRef) == SecIdentityGetTypeID() else {
      throw HomeCertificateFailure.noIdentity
    }
    // The Security type ID above establishes the dynamic Core Foundation type.
    let identity = value as! SecIdentity
    return try Self(identity: identity, chain: item[kSecImportItemCertChain as String] as? [SecCertificate] ?? [])
  }

  private static func validity(leaf: SecCertificate, der: Data) throws -> (notBefore: Date, notAfter: Date) {
    if #available(iOS 18, *),
       let notBefore = SecCertificateCopyNotValidBeforeDate(leaf),
       let notAfter = SecCertificateCopyNotValidAfterDate(leaf) {
      return (notBefore as Date, notAfter as Date)
    }
    return try legacyValidity(der)
  }

  // iOS before 18 supplies validated DER but has no public SecCertificate date accessor.
  // Read only TBSCertificate.validity. Security remains responsible for TLS verification.
  private static func legacyValidity(_ der: Data) throws -> (Date, Date) {
    var outer = der[...]
    var certificate = try node(&outer, tag: 0x30)
    var tbs = try node(&certificate, tag: 0x30)
    if tbs.first == 0xa0 { _ = try node(&tbs, tag: 0xa0) }
    _ = try node(&tbs, tag: 0x02) // Serial number
    _ = try node(&tbs, tag: 0x30) // Signature algorithm
    _ = try node(&tbs, tag: 0x30) // Issuer
    var validity = try node(&tbs, tag: 0x30)
    return (try x509Time(&validity), try x509Time(&validity))
  }

  private static func node(_ input: inout Data.SubSequence, tag: UInt8) throws -> Data.SubSequence {
    guard input.count >= 2, input.removeFirst() == tag else { throw HomeCertificateFailure.invalidImport }
    let first = Int(input.removeFirst())
    var length = first
    if first >= 128 {
      let count = first & 127
      guard (1...4).contains(count), count <= input.count else { throw HomeCertificateFailure.invalidImport }
      length = 0
      for _ in 0..<count { length = length * 256 + Int(input.removeFirst()) }
    }
    guard length <= input.count else { throw HomeCertificateFailure.invalidImport }
    let value = input.prefix(length)
    input = input.dropFirst(length)
    return value
  }

  private static func x509Time(_ input: inout Data.SubSequence) throws -> Date {
    guard let tag = input.first, tag == 0x17 || tag == 0x18 else { throw HomeCertificateFailure.invalidImport }
    let encoded = try node(&input, tag: tag)
    guard encoded.count == (tag == 0x17 ? 13 : 15), encoded.last == 90,
          encoded.dropLast().allSatisfy({ (48...57).contains($0) }),
          let value = String(data: encoded, encoding: .ascii) else { throw HomeCertificateFailure.invalidImport }
    let yearPrefix = tag == 0x17 ? (Int(value.prefix(2))! < 50 ? "20" : "19") : ""
    let format = DateFormatter()
    format.locale = Locale(identifier: "en_US_POSIX")
    format.timeZone = TimeZone(secondsFromGMT: 0)
    format.dateFormat = "yyyyMMddHHmmss'Z'"
    guard let date = format.date(from: yearPrefix + value) else { throw HomeCertificateFailure.invalidImport }
    return date
  }
}
