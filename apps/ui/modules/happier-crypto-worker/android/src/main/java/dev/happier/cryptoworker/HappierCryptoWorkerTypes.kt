package dev.happier.cryptoworker

internal object HappierCryptoWorkerTypes {
  const val moduleVersion = 2
  const val platform = "android"

  val supportedOperations = listOf(
    "derivePasswordEnvelopeKey",
    "decryptDataKeyEnvelopeV1",
    "decryptSecretboxJson",
    "decryptAesGcmJson",
    "echoBatchForDiagnostics"
  )
}
