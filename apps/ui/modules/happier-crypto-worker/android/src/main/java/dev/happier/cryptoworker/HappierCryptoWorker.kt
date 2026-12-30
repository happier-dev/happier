package dev.happier.cryptoworker

import android.util.Base64
import java.security.InvalidAlgorithmParameterException
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.charset.CharsetDecoder
import java.nio.charset.CodingErrorAction
import java.util.zip.GZIPInputStream
import java.util.zip.GZIPOutputStream

internal object HappierCryptoWorkerContentCodec {
  // Protocol CONTENT_VALUE_MAX_DECODED_BYTES projection; shared fixtures verify parity.
  const val maxDecodedBytes = 100 * 1024 * 1024
  private const val maxChunkBytes = 32 * 1024
  private const val minChunkBytes = 4 * 1024
  private val utf8Decoder = object : ThreadLocal<CharsetDecoder>() {
    override fun initialValue(): CharsetDecoder = Charsets.UTF_8.newDecoder()
      .onMalformedInput(CodingErrorAction.REPORT)
      .onUnmappableCharacter(CodingErrorAction.REPORT)
  }

  fun encode(json: ByteArray): ByteArray {
    val compressed = ByteArrayOutputStream(minOf(maxChunkBytes, maxOf(256, json.size))).also { output ->
      GZIPOutputStream(output).use { it.write(json) }
    }.toByteArray()
    val useCompressed = compressed.size < json.size
    val body = if (useCompressed) compressed else json
    val result = ByteArray(1 + body.size)
    result[0] = if (useCompressed) 1 else 0
    System.arraycopy(body, 0, result, 1, body.size)
    return result
  }

  fun decode(frame: ByteArray, scratchChunk: ByteArray? = null): ByteArray? = try {
    when (frame.firstOrNull()?.toInt()) {
      0 -> if (frame.size - 1 <= maxDecodedBytes) frame.copyOfRange(1, frame.size) else null
      1 -> GZIPInputStream(ByteArrayInputStream(frame, 1, frame.size - 1)).use { input ->
        val output = ByteArrayOutputStream(minOf(maxChunkBytes, maxOf(256, (frame.size - 1) * 2)))
        val chunk = scratchChunk ?: ByteArray(minOf(maxChunkBytes, maxOf(minChunkBytes, frame.size * 2)))
        while (true) {
          val count = input.read(chunk)
          if (count == -1) break
          if (count > maxDecodedBytes - output.size()) return@use null
          output.write(chunk, 0, count)
        }
        output.toByteArray()
      }
      else -> null
    }
  } catch (_: Exception) { null }

  fun decodeLegacy(bytes: ByteArray): ByteArray? =
    if (bytes.firstOrNull() == 0.toByte() || bytes.firstOrNull() == 1.toByte()) decode(bytes) else bytes

  fun json(bytes: ByteArray, offset: Int = 0, length: Int = bytes.size - offset): String? = try {
    val decoder: CharsetDecoder = (utf8Decoder.get() ?: Charsets.UTF_8.newDecoder()).reset()
    decoder.decode(ByteBuffer.wrap(bytes, offset, length)).toString()
  } catch (_: Exception) { null }

  fun decodeToJson(frame: ByteArray, scratchChunk: ByteArray? = null): String? = when (frame.firstOrNull()?.toInt()) {
    0 -> if (frame.size - 1 <= maxDecodedBytes) json(frame, 1, frame.size - 1) else null
    1 -> decode(frame, scratchChunk)?.let { json(it) }
    else -> null
  }

  fun decodeLegacyToJson(bytes: ByteArray, scratchChunk: ByteArray? = null): String? =
    if (bytes.firstOrNull() == 0.toByte() || bytes.firstOrNull() == 1.toByte()) {
      decodeToJson(bytes, scratchChunk)
    } else {
      json(bytes)
    }
}

internal object HappierCryptoWorker {
  private const val aesGcmKeyBytes = 32
  private const val aesGcmNonceBytes = 12
  private const val aesGcmTagBits = 128
  private const val aesGcmTagBytes = 16

  fun capabilities(): Map<String, Any> = mapOf(
    "moduleVersion" to HappierCryptoWorkerTypes.moduleVersion,
    "platform" to HappierCryptoWorkerTypes.platform,
    "supportedOperations" to HappierCryptoWorkerTypes.supportedOperations
  )

  fun echoBatchForDiagnostics(values: List<String>): List<String> = values

  fun encodeContentValueBase64(jsonBase64: String): String? =
    HappierCryptoWorkerBase64.decode(jsonBase64)?.let {
      Base64.encodeToString(HappierCryptoWorkerContentCodec.encode(it), Base64.NO_WRAP)
    }

  fun encryptAesGcmContentBatch(items: List<Map<String, String>>): List<String?> {
    if (items.isEmpty()) return emptyList()
    var cipher = Cipher.getInstance("AES/GCM/NoPadding")
    var lastKeyBase64: String? = null
    var lastKeySpec: SecretKeySpec? = null
    return items.map { item ->
      val json = HappierCryptoWorkerBase64.decode(item["jsonBase64"]) ?: return@map null
      val keyBase64 = item["keyBase64"] ?: return@map null
      val nonce = HappierCryptoWorkerBase64.decode(item["nonceBase64"]) ?: return@map null
      if (nonce.size != aesGcmNonceBytes) return@map null
      val keySpec = if (keyBase64 == lastKeyBase64 && lastKeySpec != null) {
        lastKeySpec!!
      } else {
        val key = HappierCryptoWorkerBase64.decode(keyBase64) ?: return@map null
        if (key.size != aesGcmKeyBytes) return@map null
        SecretKeySpec(key, "AES").also {
          lastKeyBase64 = keyBase64
          lastKeySpec = it
        }
      }
      try {
        val paramSpec = GCMParameterSpec(aesGcmTagBits, nonce)
        try {
          cipher.init(Cipher.ENCRYPT_MODE, keySpec, paramSpec)
        } catch (_: InvalidAlgorithmParameterException) {
          cipher = Cipher.getInstance("AES/GCM/NoPadding")
          cipher.init(Cipher.ENCRYPT_MODE, keySpec, paramSpec)
        }
        val encrypted = cipher.doFinal(HappierCryptoWorkerContentCodec.encode(json))
        val frame = ByteArray(1 + nonce.size + encrypted.size)
        frame[0] = 1
        System.arraycopy(nonce, 0, frame, 1, nonce.size)
        System.arraycopy(encrypted, 0, frame, 1 + nonce.size, encrypted.size)
        Base64.encodeToString(frame, Base64.NO_WRAP)
      } catch (_: Exception) { null }
    }
  }

  fun decryptDataKeyEnvelopeV1Batch(
    envelopes: List<String>, material: Map<String, String>, itemSelfWrappingKeys: List<String?>? = null,
  ): List<String?> {
    val legacy = HappierCryptoWorkerBase64.decode(material["recipientSecretKeyOrSeedBase64"])
    val self = HappierCryptoWorkerBase64.decode(material["selfWrappingKeyBase64"])
    // A null slot inherits the shared key. An invalid override must still refuse.
    val itemSelf = itemSelfWrappingKeys?.map { encoded ->
      encoded?.let { HappierCryptoWorkerBase64.decode(it) ?: ByteArray(0) }
    }?.toTypedArray()
    try {
      val openings = HappierCryptoWorkerNative.openDataKeyEnvelopeV1Batch(
        envelopes.map { HappierCryptoWorkerBase64.decode(it) }.toTypedArray(), legacy, self, itemSelf,
      )
      return openings.map { it?.let { opened -> Base64.encodeToString(opened, Base64.NO_WRAP) } }
    } finally {
      legacy?.fill(0)
      self?.fill(0)
      itemSelf?.forEach { it?.fill(0) }
    }
  }

  fun decryptOtherDataKeyEnvelopeV1Batch(bodies: List<String>, material: Map<String, String>): List<String?> =
    openXWingBodies(bodies, material, byteArrayOf(), 32)

  fun openXWingBoxV1(body: String, material: Map<String, String>, context: String, plaintextBytes: Int): String? {
    val contextBytes = HappierCryptoWorkerBase64.decode(context) ?: return null
    val publicKey = HappierCryptoWorkerBase64.decode(material["otherRecipientPublicKeyBase64"]) ?: return null
    return openXWingBodies(listOf(body), material, contextBytes, plaintextBytes, publicKey).firstOrNull()
  }

  private fun openXWingBodies(
    bodies: List<String>, material: Map<String, String>, context: ByteArray, plaintextBytes: Int,
    publicKey: ByteArray? = null,
  ): List<String?> {
    val purpose = material["otherPurpose"] ?: return bodies.map { null }
    val seed = HappierCryptoWorkerBase64.decode(material["otherRecipientSeedBase64"]) ?: return bodies.map { null }
    val label = "happier:box-other:xwing-draft11:v1\u0000${purpose}\u0000".toByteArray(Charsets.UTF_8)
    try {
      val openings = HappierCryptoWorkerNative.openOtherDataKeyEnvelopeV1Batch(
        bodies.map { HappierCryptoWorkerBase64.decode(it) }.toTypedArray(), seed, label, context, plaintextBytes, publicKey,
      )
      return openings.map { opened ->
        opened?.let {
          try { Base64.encodeToString(it, Base64.NO_WRAP) } finally { it.fill(0) }
        }
      }
    } finally { seed.fill(0) }
  }

  fun decryptSecretboxJsonBatch(items: List<Map<String, String>>): List<String?> {
    if (items.isEmpty()) return emptyList()
    var lastKeyBase64: String? = null
    var lastKey: ByteArray? = null
    var scratchChunk: ByteArray? = null
    return items.map { item ->
      val ciphertext = HappierCryptoWorkerBase64.decode(item["ciphertextBase64"]) ?: return@map null
      val keyBase64 = item["keyBase64"] ?: return@map null
      val key = if (keyBase64 == lastKeyBase64 && lastKey != null) {
        lastKey!!
      } else {
        (HappierCryptoWorkerBase64.decode(keyBase64) ?: return@map null).also {
          lastKeyBase64 = keyBase64
          lastKey = it
        }
      }
      val opened = HappierCryptoWorkerNative.openSecretboxJson(ciphertext, key) ?: return@map null
      if (opened.firstOrNull() == 1.toByte() && scratchChunk == null) {
        scratchChunk = ByteArray(32 * 1024)
      }
      HappierCryptoWorkerContentCodec.decodeLegacyToJson(opened, scratchChunk)
    }
  }

  fun openAuthenticatedPayload(payload: ByteArray, key: ByteArray, aad: ByteArray): ByteArray? {
    if (key.size != aesGcmKeyBytes || payload.size < aesGcmNonceBytes + aesGcmTagBytes) return null
    return try {
      openCombined(Cipher.getInstance("AES/GCM/NoPadding"), payload, SecretKeySpec(key, "AES"), 0, aad)
    } catch (_: java.security.GeneralSecurityException) { null }
  }

  private fun openCombined(cipher: Cipher, payload: ByteArray, keySpec: SecretKeySpec,
                           nonceOffset: Int, aad: ByteArray? = null): ByteArray {
    cipher.init(Cipher.DECRYPT_MODE, keySpec,
      GCMParameterSpec(aesGcmTagBits, payload, nonceOffset, aesGcmNonceBytes))
    if (aad != null) cipher.updateAAD(aad)
    val offset = nonceOffset + aesGcmNonceBytes
    return cipher.doFinal(payload, offset, payload.size - offset)
  }

  fun decryptAesGcmJsonBatch(items: List<Map<String, String>>): List<String?> =
    openAesGcmContentBatch(items).map { it["serializedJson"] }

  fun openAesGcmContentBatch(items: List<Map<String, String>>): List<Map<String, String>> {
    if (items.isEmpty()) return emptyList()
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    var scratchChunk: ByteArray? = null
    var lastKeyBase64: String? = null
    var lastKeySpec: SecretKeySpec? = null
    return items.map { item ->
      val encryptedPayload = HappierCryptoWorkerBase64.decode(item["encryptedPayloadBase64"])
      val keyBase64 = item["keyBase64"]
      if (keyBase64 == null || encryptedPayload == null ||
        encryptedPayload.size < 1 + aesGcmNonceBytes + aesGcmTagBytes ||
        (encryptedPayload[0] != 0.toByte() && encryptedPayload[0] != 1.toByte())) {
        return@map mapOf("status" to "unsupported")
      }
      val keySpec = if (keyBase64 == lastKeyBase64 && lastKeySpec != null) {
        lastKeySpec!!
      } else {
        val key = HappierCryptoWorkerBase64.decode(keyBase64)
        if (key == null || key.size != aesGcmKeyBytes) {
          return@map mapOf("status" to "unsupported")
        }
        SecretKeySpec(key, "AES").also {
          lastKeyBase64 = keyBase64
          lastKeySpec = it
        }
      }
      val opened = try {
        openCombined(cipher, encryptedPayload, keySpec, 1)
      } catch (_: Exception) { return@map mapOf("status" to "authentication_failed") }
      val serializedJson = if (encryptedPayload[0] == 1.toByte()) {
        if (opened.firstOrNull() == 1.toByte() && scratchChunk == null) {
          scratchChunk = ByteArray(32 * 1024)
        }
        HappierCryptoWorkerContentCodec.decodeToJson(opened, scratchChunk)
      } else {
        HappierCryptoWorkerContentCodec.json(opened)
      } ?: return@map mapOf("status" to "invalid_payload")
      mapOf("status" to "authenticated", "serializedJson" to serializedJson)
    }
  }
}
