import Clibsodium
import CryptoKit
import Foundation

enum HappierCryptoWorkerOtherDataKeyEnvelope {
  private static let dataKeyBytes = 32

  // Protocol validates the exact envelope suite and removes its tag before crossing the bridge.
  static func openBatch(_ bodies: [String], material: [String: String]) -> [String?] {
    guard let purpose = material["otherPurpose"],
          let encodedSeed = material["otherRecipientSeedBase64"], sodium_init() >= 0,
          let seedData = Data(base64Encoded: encodedSeed),
          seedData.count == Int(crypto_kem_xwing_SEEDBYTES) else {
      return bodies.map { _ in nil }
    }
    var seed = [UInt8](seedData)
    var secretKey = [UInt8](repeating: 0, count: Int(crypto_kem_xwing_SECRETKEYBYTES))
    var publicKey = [UInt8](repeating: 0, count: Int(crypto_kem_xwing_PUBLICKEYBYTES))
    defer {
      zero(&seed)
      zero(&secretKey)
    }
    guard crypto_kem_xwing_seed_keypair(&publicKey, &secretKey, seed) == 0 else {
      return bodies.map { _ in nil }
    }
    let label = Array("happier:box-other:xwing-draft11:v1\0\(purpose)\0".utf8)
    let contextHash = Array(SHA256.hash(data: Data()))
    let kemBytes = Int(crypto_kem_xwing_CIPHERTEXTBYTES)
    let boxedBytes = Int(crypto_secretbox_MACBYTES) + dataKeyBytes
    return bodies.map { encoded in
      guard let body = Data(base64Encoded: encoded), body.count == kemBytes + boxedBytes else { return nil }
      let ciphertext = Array(body.prefix(kemBytes))
      let boxed = Array(body.suffix(boxedBytes))
      var ss = [UInt8](repeating: 0, count: Int(crypto_kem_xwing_SHAREDSECRETBYTES))
      var boxMaterial = [UInt8](repeating: 0, count: Int(crypto_auth_hmacsha512_BYTES))
      var opened = [UInt8](repeating: 0, count: dataKeyBytes)
      defer {
        zero(&ss)
        zero(&boxMaterial)
        zero(&opened)
      }
      guard crypto_kem_xwing_dec(&ss, ciphertext, secretKey) == 0 else { return nil }
      let transcript = label + ciphertext + publicKey + contextHash
      guard crypto_auth_hmacsha512(&boxMaterial, transcript, UInt64(transcript.count), ss) == 0 else { return nil }
      let status = boxMaterial.withUnsafeBufferPointer { bytes in
        let key = bytes.baseAddress!
        return crypto_secretbox_open_easy(&opened, boxed, UInt64(boxedBytes), key + Int(crypto_secretbox_KEYBYTES), key)
      }
      return status == 0 ? Data(opened).base64EncodedString() : nil
    }
  }

  private static func zero(_ bytes: inout [UInt8]) {
    bytes.withUnsafeMutableBytes { sodium_memzero($0.baseAddress, $0.count) }
  }
}
