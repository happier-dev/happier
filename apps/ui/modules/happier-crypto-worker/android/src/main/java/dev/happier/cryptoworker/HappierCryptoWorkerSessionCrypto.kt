package dev.happier.cryptoworker
import org.json.JSONObject

/**
 * Public, React-free access to the canonical Session crypto primitives.
 * Background and extension consumers use this facade instead of maintaining a
 * second envelope or payload implementation.
 */
public object HappierCryptoWorkerSessionCrypto {

  public fun openAuthenticatedPayload(ciphertextBase64: String, dataKeyBase64: String, aad: ByteArray): ByteArray? {
    val ciphertext = HappierCryptoWorkerBase64.decode(ciphertextBase64) ?: return null
    val key = HappierCryptoWorkerBase64.decode(dataKeyBase64) ?: return null
    return try { HappierCryptoWorker.openAuthenticatedPayload(ciphertext, key, aad) } finally { key.fill(0) }
  }

  /** Machine data-key content uses the canonical AES-GCM worker, not Session secretbox. */
  @JvmStatic
  public fun decryptMachinePayload(ciphertextBase64: String, machineDataKeyBase64: String): String? =
    decryptSessionPayload(ciphertextBase64, machineDataKeyBase64)

  @JvmStatic
  @JvmOverloads
  public fun openSessionDataKey(
    envelopeBase64: String,
    recipientSecretKeyOrSeedBase64: String?,
    selfWrappingKeyBase64: String? = null,
  ): String? {
    val material = mutableMapOf<String, String>()
    if (recipientSecretKeyOrSeedBase64 != null) material["recipientSecretKeyOrSeedBase64"] = recipientSecretKeyOrSeedBase64
    if (selfWrappingKeyBase64 != null) material["selfWrappingKeyBase64"] = selfWrappingKeyBase64
    return HappierCryptoWorker.decryptDataKeyEnvelopeV1Batch(listOf(envelopeBase64), material).firstOrNull()
  }

  @JvmStatic
  public fun decryptSessionPayload(
    ciphertextBase64: String,
    sessionDataKeyBase64: String,
  ): String? {
    val serialized = HappierCryptoWorker.decryptAesGcmJsonBatch(listOf(mapOf(
      "encryptedPayloadBase64" to ciphertextBase64,
      "keyBase64" to sessionDataKeyBase64,
    ))).firstOrNull() ?: return null
    return try {
      val root = JSONObject(serialized)
      if (root.opt("__happierSerializedJsonValueV1") != true) serialized
      else if (root.opt("type") == "json") (root.opt("value") as? JSONObject)?.toString()
      else null
    } catch (_: Exception) { null }
  }
}
