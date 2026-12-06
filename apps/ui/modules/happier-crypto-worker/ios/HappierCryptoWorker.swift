import Foundation

enum HappierCryptoWorker {
  static func capabilities() -> [String: Any] {
    [
      "moduleVersion": HappierCryptoWorkerTypes.moduleVersion,
      "platform": HappierCryptoWorkerTypes.platform,
      "supportedOperations": HappierCryptoWorkerTypes.supportedOperations,
    ]
  }

  static func echoBatchForDiagnostics(_ values: [String]) -> [String] {
    values
  }

  static func decryptDataKeyEnvelopeV1Batch(_ envelopes: [String], material: [String: String]) -> [String?] {
    HappierCryptoWorkerDataKeyEnvelope.decryptDataKeyEnvelopeV1Batch(envelopes, material: material)
  }

  static func decryptSecretboxJsonBatch(_ items: [[String: String]]) -> [String?] {
    HappierCryptoWorkerSecretbox.decryptSecretboxJsonBatch(items)
  }

  static func decryptAesGcmJsonBatch(_ items: [[String: String]]) -> [String?] {
    HappierCryptoWorkerAesGcm.decryptAesGcmJsonBatch(items)
  }
}
