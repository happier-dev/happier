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

  static func decryptDataKeyEnvelopeV1Batch(_ envelopes: [String], material: [String: String]) -> [String?] {
    let legacyKey = material["recipientSecretKeyOrSeedBase64"].flatMap(HappierCryptoWorkerBase64.decode).map { [UInt8]($0) }
    let selfKey = material["selfWrappingKeyBase64"].flatMap(HappierCryptoWorkerBase64.decode)
    return envelopes.map { encoded in
      guard let envelope = HappierCryptoWorkerBase64.decode(encoded) else { return nil }
      if envelope.first == selfTag, envelope.count == selfEnvelopeBytes, let selfKey {
        return HappierCryptoWorkerSecretbox.openSecretbox(ciphertext: Data(envelope.dropFirst()), key: selfKey)?.base64EncodedString()
      }
      guard envelope.first == legacyTag, envelope.count == legacyEnvelopeBytes,
        let legacyKey, legacyKey.count == secretKeyBytes else { return nil }
      return openLegacyEnvelope(envelope: envelope, secret: legacyKey)?.base64EncodedString()
    }
  }

  private static func openLegacyEnvelope(envelope: Data, secret: [UInt8]) -> Data? {
    guard sodium_init() >= 0 else { return nil }
    let envelopeBytes = [UInt8](envelope)
    let bundleOffset = envelopeVersionBytes
    let ephemeralPublicKey = Array(envelopeBytes[bundleOffset..<bundleOffset + publicKeyBytes])
    let nonceOffset = bundleOffset + publicKeyBytes
    let nonce = Array(envelopeBytes[nonceOffset..<nonceOffset + nonceBytes])
    let boxedOffset = nonceOffset + nonceBytes
    let boxed = Array(envelopeBytes[boxedOffset..<envelopeBytes.count])

    if let opened = openBoxBundle(ephemeralPublicKey: ephemeralPublicKey, nonce: nonce, boxed: boxed, secretKey: secret) {
      return opened.count == dataKeyBytes ? Data(opened) : nil
    }

    var hash = [UInt8](repeating: 0, count: sha512Bytes)
    let hashCount = hash.count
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
    guard hashStatus == 0 else {
      return nil
    }
    defer {
      hash.withUnsafeMutableBufferPointer { hashBuffer in
        if let hashPointer = hashBuffer.baseAddress {
          sodium_memzero(hashPointer, hashCount)
        }
      }
    }
    guard let openedFromSeed = openBoxBundle(
      ephemeralPublicKey: ephemeralPublicKey,
      nonce: nonce,
      boxed: boxed,
      secretKey: Array(hash.prefix(secretKeyBytes))
    ) else {
      return nil
    }
    guard openedFromSeed.count == dataKeyBytes else {
      return nil
    }
    return Data(openedFromSeed)
  }

  private static func openBoxBundle(
    ephemeralPublicKey: [UInt8],
    nonce: [UInt8],
    boxed: [UInt8],
    secretKey: [UInt8]
  ) -> [UInt8]? {
    guard boxed.count >= macBytes else {
      return nil
    }
    var opened = [UInt8](repeating: 0, count: boxed.count - macBytes)
    let status = opened.withUnsafeMutableBufferPointer { openedBuffer in
      boxed.withUnsafeBufferPointer { boxedBuffer in
        nonce.withUnsafeBufferPointer { nonceBuffer in
          ephemeralPublicKey.withUnsafeBufferPointer { publicKeyBuffer in
            secretKey.withUnsafeBufferPointer { secretKeyBuffer in
              guard
                let openedPointer = openedBuffer.baseAddress,
                let boxedPointer = boxedBuffer.baseAddress,
                let noncePointer = nonceBuffer.baseAddress,
                let publicKeyPointer = publicKeyBuffer.baseAddress,
                let secretKeyPointer = secretKeyBuffer.baseAddress
              else {
                return Int32(-1)
              }
              return crypto_box_open_easy(
                openedPointer,
                boxedPointer,
                UInt64(boxed.count),
                noncePointer,
                publicKeyPointer,
                secretKeyPointer
              )
            }
          }
        }
      }
    }
    return status == 0 ? opened : nil
  }
}
