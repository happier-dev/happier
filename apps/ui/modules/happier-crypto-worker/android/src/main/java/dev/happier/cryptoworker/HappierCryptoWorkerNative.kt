package dev.happier.cryptoworker

internal class HappierCryptoWorkerNative private constructor() {
  companion object {
    init {
      System.loadLibrary("happiercryptoworker")
    }

    @JvmStatic
    external fun derivePasswordEnvelopeKey(password: ByteArray, salt: ByteArray, opsLimit: Long, memLimitBytes: Long, outputBytes: Int): ByteArray?

    @JvmStatic
    external fun openDataKeyEnvelopeV1Batch(
    envelopes: Array<ByteArray?>, recipientSecretKeyOrSeed: ByteArray?, selfWrappingKey: ByteArray?,
    itemSelfWrappingKeys: Array<ByteArray?>?,
  ): Array<ByteArray?>

    @JvmStatic
    external fun openOtherDataKeyEnvelopeV1Batch(
      bodies: Array<ByteArray?>, recipientSeed: ByteArray, label: ByteArray, context: ByteArray,
      plaintextBytes: Int, recipientPublicKey: ByteArray?,
    ): Array<ByteArray?>

    @JvmStatic
    external fun openSecretboxJson(ciphertext: ByteArray, key: ByteArray): ByteArray?
  }
}
