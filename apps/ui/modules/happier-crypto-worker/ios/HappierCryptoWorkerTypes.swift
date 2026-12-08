import Foundation

enum HappierCryptoWorkerTypes {
  static let moduleVersion = 2
  static let platform = "ios"
  static let supportedOperations = [
    "derivePasswordEnvelopeKey",
    "decryptDataKeyEnvelopeV1",
    "decryptSecretboxJson",
    "decryptAesGcmJson",
    "echoBatchForDiagnostics",
  ]
}
