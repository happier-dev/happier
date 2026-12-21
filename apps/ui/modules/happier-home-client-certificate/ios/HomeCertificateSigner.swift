import Foundation
import Security

/// Native-only signer for the TLS endpoint worker. The private key never leaves Security.framework.
struct HomeCertificateSigner {
  let schemes: [UInt16]
  let signatureCapacity: Int
  private let key: SecKey
  private let algorithms: [UInt16: SecKeyAlgorithm]

  init(key: SecKey) throws {
    guard let attributes = SecKeyCopyAttributes(key) as? [String: Any],
          let keyType = attributes[kSecAttrKeyType as String] as? String else {
      throw HomeCertificateFailure.unavailable
    }
    let candidates: [(UInt16, SecKeyAlgorithm)]
    if keyType == kSecAttrKeyTypeECSECPrimeRandom as String {
      switch attributes[kSecAttrKeySizeInBits as String] as? Int {
      case 256: candidates = [(0x0403, .ecdsaSignatureMessageX962SHA256)]
      case 384: candidates = [(0x0503, .ecdsaSignatureMessageX962SHA384)]
      case 521: candidates = [(0x0603, .ecdsaSignatureMessageX962SHA512)]
      default: candidates = []
      }
    } else if keyType == kSecAttrKeyTypeRSA as String {
      candidates = [
        (0x0804, .rsaSignatureMessagePSSSHA256),
        (0x0805, .rsaSignatureMessagePSSSHA384),
        (0x0806, .rsaSignatureMessagePSSSHA512),
        (0x0401, .rsaSignatureMessagePKCS1v15SHA256),
        (0x0501, .rsaSignatureMessagePKCS1v15SHA384),
        (0x0601, .rsaSignatureMessagePKCS1v15SHA512),
      ]
    } else {
      candidates = []
    }
    let supported = candidates.filter { SecKeyIsAlgorithmSupported(key, .sign, $0.1) }
    guard !supported.isEmpty else { throw HomeCertificateFailure.unsupported }
    self.key = key
    let keyBytes = SecKeyGetBlockSize(key)
    // An ECDSA DER sequence holds two tagged integers with an optional sign byte.
    signatureCapacity = keyType == kSecAttrKeyTypeRSA as String ? keyBytes : 2 * (keyBytes + 3) + 3
    schemes = supported.map { $0.0 }
    algorithms = Dictionary(uniqueKeysWithValues: supported)
  }

  func sign(_ message: Data, scheme: UInt16) throws -> Data {
    guard let algorithm = algorithms[scheme],
          let signature = SecKeyCreateSignature(key, algorithm, message as CFData, nil) else {
      throw HomeCertificateFailure.unavailable
    }
    return signature as Data
  }
}
