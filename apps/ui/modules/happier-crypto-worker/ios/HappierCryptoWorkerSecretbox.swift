import Clibsodium
import Foundation

enum HappierCryptoWorkerSecretbox {
  private static let keyBytes = 32
  private static let nonceBytes = 24
  private static let macBytes = 16

  static func decryptSecretboxJsonBatch(_ items: [[String: String]]) -> [String?] {
    guard !items.isEmpty else { return [] }
    guard sodium_init() >= 0 else { return Array(repeating: nil, count: items.count) }
    var lastKeyBase64: String?
    var lastKey: Data?
    var inflater = HappierCryptoWorkerContentCodec.BatchInflater()
    return items.map { item in
      guard
        let ciphertextBase64 = item["ciphertextBase64"],
        let keyBase64 = item["keyBase64"],
        let ciphertext = HappierCryptoWorkerBase64.decode(ciphertextBase64)
      else {
        return nil
      }
      let key: Data
      if keyBase64 == lastKeyBase64, let cachedKey = lastKey {
        key = cachedKey
      } else {
        guard let decodedKey = HappierCryptoWorkerBase64.decode(keyBase64) else {
          return nil
        }
        lastKeyBase64 = keyBase64
        lastKey = decodedKey
        key = decodedKey
      }
      guard let opened = openSecretbox(ciphertext: ciphertext, key: key) else {
        return nil
      }
      return HappierCryptoWorkerContentCodec.decodeLegacyToUtf8(opened, inflater: &inflater)
    }
  }

  static func openSecretbox(ciphertext: Data, key: Data) -> Data? {
    guard sodium_init() >= 0 else {
      return nil
    }
    guard key.count == keyBytes else {
      return nil
    }
    let minBytes = nonceBytes + macBytes
    guard ciphertext.count >= minBytes else {
      return nil
    }

    let boxedCount = ciphertext.count - nonceBytes
    let plaintextLength = boxedCount - macBytes
    var opened = Data(count: plaintextLength)

    let status: Int32 = ciphertext.withUnsafeBytes { ciphertextRaw in
      key.withUnsafeBytes { keyRaw in
        guard
          let ciphertextBase = ciphertextRaw.bindMemory(to: UInt8.self).baseAddress,
          let keyPointer = keyRaw.bindMemory(to: UInt8.self).baseAddress
        else {
          return Int32(-1)
        }
        let noncePointer = ciphertextBase
        let boxedPointer = ciphertextBase.advanced(by: nonceBytes)
        if plaintextLength == 0 {
          var dummyByte: UInt8 = 0
          return crypto_secretbox_open_easy(
            &dummyByte,
            boxedPointer,
            UInt64(boxedCount),
            noncePointer,
            keyPointer
          )
        }
        return opened.withUnsafeMutableBytes { openedRaw in
          guard let openedPointer = openedRaw.bindMemory(to: UInt8.self).baseAddress else {
            return Int32(-1)
          }
          return crypto_secretbox_open_easy(
            openedPointer,
            boxedPointer,
            UInt64(boxedCount),
            noncePointer,
            keyPointer
          )
        }
      }
    }
    return status == 0 ? opened : nil
  }
}
