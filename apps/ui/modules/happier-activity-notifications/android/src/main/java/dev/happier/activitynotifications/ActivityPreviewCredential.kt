package dev.happier.activitynotifications

import android.content.Context
import android.system.Os
import org.json.JSONArray
import java.io.File
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec

/** TokenStorage is the only writer. The two Android processes share these no-backup files. */
internal object ActivityPreviewCredential {
  private const val NONCE_BYTES = 12
  private const val TAG_BITS = 128
  private const val CIPHER = "AES/GCM/NoPadding"

  fun read(context: Context, serverId: String, accountId: String): String? = runCatching {
    val scope = scope(serverId, accountId)
    val file = accountFile(homeDirectory(context, serverId), accountId)
    if (!file.isFile) return null
    val encrypted = file.readBytes()
    if (encrypted.size <= NONCE_BYTES + TAG_BITS / Byte.SIZE_BITS) return null
    val key = ActivityPreviewKey.read() ?: return null
    val cipher = Cipher.getInstance(CIPHER)
    cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, encrypted, 0, NONCE_BYTES))
    cipher.updateAAD(scope)
    cipher.doFinal(encrypted, NONCE_BYTES, encrypted.size - NONCE_BYTES).toString(Charsets.UTF_8)
      .takeIf { it.isNotEmpty() && it.trim() == it }
  }.getOrNull()

  fun update(context: Context, serverId: String, accountId: String?, token: String?): Boolean = runCatching {
    val directory = homeDirectory(context, serverId)
    if (accountId == null) return token == null && clearHome(directory)
    val destination = accountFile(directory, accountId)
    if (token == null) return deleteIfPresent(destination)
    if (token == read(context, serverId, accountId)) return true
    if (!directory.mkdir() && !directory.isDirectory) return false
    val cipher = Cipher.getInstance(CIPHER)
    cipher.init(Cipher.ENCRYPT_MODE, ActivityPreviewKey.getOrCreate())
    if (cipher.iv.size != NONCE_BYTES) return false
    cipher.updateAAD(scope(serverId, accountId))
    val ciphertext = cipher.doFinal(token.toByteArray(Charsets.UTF_8))
    val staging = File.createTempFile("activity-preview-", ".staging", directory)
    try {
      staging.writeBytes(cipher.iv + ciphertext)
      Os.rename(staging.absolutePath, destination.absolutePath)
      true
    } finally {
      staging.delete()
    }
  }.getOrDefault(false)

  private fun scope(serverId: String, accountId: String): ByteArray =
    JSONArray(listOf(serverId, accountId)).toString().toByteArray(Charsets.UTF_8)

  private fun homeDirectory(context: Context, serverId: String): File =
    File(context.noBackupFilesDir, "activity-preview-${digest(serverId)}")

  private fun accountFile(directory: File, accountId: String): File = File(directory, digest(accountId))

  private fun digest(value: String): String = MessageDigest.getInstance("SHA-256")
    .digest(value.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }

  private fun deleteIfPresent(file: File): Boolean = file.delete() || !file.exists()

  private fun clearHome(directory: File): Boolean {
    if (!directory.exists()) return true
    val entries = directory.listFiles() ?: return false
    return entries.all(::deleteIfPresent) && deleteIfPresent(directory)
  }
}
