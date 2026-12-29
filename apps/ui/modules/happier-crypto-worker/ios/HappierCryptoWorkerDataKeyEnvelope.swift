import Clibsodium
import Foundation

enum HappierCryptoWorkerDataKeyEnvelope {
  private static let legacyTag: UInt8 = 0
  private static let selfTag: UInt8 = 1
  private static let envelopeVersionBytes = 1
  private static let publicKeyBytes = 32
  private static let secretKeyBytes = 32
  private static let nonceBytes = 24
  private static let macBytes = 16
  private static let sha512Bytes = 64
  private static let dataKeyBytes = 32
  private static let legacyEnvelopeBytes = envelopeVersionBytes + publicKeyBytes + nonceBytes + macBytes + dataKeyBytes

  private static let selfEnvelopeBytes = envelopeVersionBytes + nonceBytes + macBytes + dataKeyBytes

  static func decryptDataKeyEnvelopeV1Batch(
    _ envelopes: [String], material: [String: String], itemSelfWrappingKeys: [String?]? = nil
  ) -> [String?] {
    guard !envelopes.isEmpty else { return [] }
    guard sodium_init() >= 0 else { return Array(repeating: nil, count: envelopes.count) }
    var legacyKey = material["recipientSecretKeyOrSeedBase64"].flatMap(HappierCryptoWorkerBase64.decode).map { [UInt8]($0) }
    let selfKey = material["selfWrappingKeyBase64"].flatMap(HappierCryptoWorkerBase64.decode)
    var cachedHashedLegacyKey: [UInt8]?
    var hashedLegacyKeyAttempted = false
    defer {
      if var key = legacyKey {
        key.withUnsafeMutableBufferPointer { buffer in
          if let ptr = buffer.baseAddress { sodium_memzero(ptr, buffer.count) }
        }
        legacyKey = nil
      }
      if var hashed = cachedHashedLegacyKey {
        hashed.withUnsafeMutableBufferPointer { buffer in
          if let ptr = buffer.baseAddress { sodium_memzero(ptr, buffer.count) }
        }
        cachedHashedLegacyKey = nil
      }
    }
    return envelopes.enumerated().map { index, encoded in
      guard let envelope = HappierCryptoWorkerBase64.decode(encoded) else { return nil }
      if envelope.first == selfTag, envelope.count == selfEnvelopeBytes {
        if let encodedOverride = itemSelfWrappingKeys?[index] {
          guard var itemKey = HappierCryptoWorkerBase64.decode(encodedOverride) else { return nil }
          defer { itemKey.resetBytes(in: 0..<itemKey.count) }
          return HappierCryptoWorkerSecretbox.openSecretbox(ciphertext: envelope.dropFirst(), key: itemKey)?.base64EncodedString()
        }
        guard let selfKey else { return nil }
        return HappierCryptoWorkerSecretbox.openSecretbox(ciphertext: envelope.dropFirst(), key: selfKey)?.base64EncodedString()
      }
      guard envelope.first == legacyTag, envelope.count == legacyEnvelopeBytes,
        let legacyKey, legacyKey.count == secretKeyBytes else { return nil }
      return openLegacyEnvelope(
        envelope: envelope,
        secret: legacyKey,
        cachedHashedSecret: &cachedHashedLegacyKey,
        hashedSecretAttempted: &hashedLegacyKeyAttempted
      )?.base64EncodedString()
    }
  }

  private static func openLegacyEnvelope(
    envelope: Data,
    secret: [UInt8],
    cachedHashedSecret: inout [UInt8]?,
    hashedSecretAttempted: inout Bool
  ) -> Data? {
    let boxedLength = envelope.count - (envelopeVersionBytes + publicKeyBytes + nonceBytes)
    guard boxedLength == macBytes + dataKeyBytes else { return nil }
    var opened = Data(count: dataKeyBytes)

    let directStatus: Int32 = openBoxBundle(envelope: envelope, boxedLength: boxedLength, secretKey: secret, into: &opened)
    if directStatus == 0 {
      return opened
    }

    if !hashedSecretAttempted {
      hashedSecretAttempted = true
      var hash = [UInt8](repeating: 0, count: sha512Bytes)
      let hashStatus = secret.withUnsafeBufferPointer { secretBuffer in
        hash.withUnsafeMutableBufferPointer { hashBuffer in
          guard
            let hashPointer = hashBuffer.baseAddress,
            let secretPointer = secretBuffer.baseAddress
          else {
            return Int32(-1)
          }
          return crypto_hash_sha512(hashPointer, secretPointer, UInt64(secret.count))
        }
      }
      if hashStatus == 0 {
        cachedHashedSecret = Array(hash.prefix(secretKeyBytes))
      }
      hash.withUnsafeMutableBufferPointer { hashBuffer in
        if let hashPointer = hashBuffer.baseAddress {
          sodium_memzero(hashPointer, hashBuffer.count)
        }
      }
    }
    guard let derivedSecret = cachedHashedSecret else { return nil }
    let derivedStatus: Int32 = openBoxBundle(envelope: envelope, boxedLength: boxedLength, secretKey: derivedSecret, into: &opened)
    return derivedStatus == 0 ? opened : nil
  }

  private static func openBoxBundle(
    envelope: Data,
    boxedLength: Int,
    secretKey: [UInt8],
    into opened: inout Data
  ) -> Int32 {
    envelope.withUnsafeBytes { envelopeRaw in
      secretKey.withUnsafeBufferPointer { secretKeyBuffer in
        opened.withUnsafeMutableBytes { openedRaw in
          guard
            let envelopeBase = envelopeRaw.bindMemory(to: UInt8.self).baseAddress,
            let secretKeyPointer = secretKeyBuffer.baseAddress,
            let openedPointer = openedRaw.bindMemory(to: UInt8.self).baseAddress
          else {
            return Int32(-1)
          }
          let publicKeyPointer = envelopeBase.advanced(by: envelopeVersionBytes)
          let noncePointer = publicKeyPointer.advanced(by: publicKeyBytes)
          let boxedPointer = noncePointer.advanced(by: nonceBytes)
          return crypto_box_open_easy(
            openedPointer,
            boxedPointer,
            UInt64(boxedLength),
            noncePointer,
            publicKeyPointer,
            secretKeyPointer
          )
        }
      }
    }
  }
}
