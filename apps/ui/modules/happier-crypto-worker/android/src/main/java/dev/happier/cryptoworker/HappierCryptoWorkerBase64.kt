package dev.happier.cryptoworker

import android.util.Base64

internal object HappierCryptoWorkerBase64 {
  fun decode(value: String?): ByteArray? {
    if (value == null) return null
    return try {
      val input = if (isCanonicalBase64(value)) value else normalize(value)
      Base64.decode(input, Base64.NO_WRAP)
    } catch (_: IllegalArgumentException) {
      null
    }
  }

  private fun isCanonicalBase64(value: String): Boolean {
    val length = value.length
    if (length == 0) return true
    if ((length and 3) != 0) return false
    val bodyEnd = length - 2
    for (index in 0 until bodyEnd) {
      if (!isBase64Char(value[index])) return false
    }
    val secondLast = value[length - 2]
    val last = value[length - 1]
    if (last == '=') {
      return secondLast == '=' || isBase64Char(secondLast)
    }
    return isBase64Char(secondLast) && isBase64Char(last)
  }

  private fun normalize(value: String): String {
    val normalized = StringBuilder(value.length)
    for (char in value) {
      if (isBase64Char(char)) {
        normalized.append(char)
      }
    }

    if (normalized.length % 4 == 1) {
      normalized.setLength(normalized.length - 1)
    }

    val padding = normalized.length % 4
    if (padding != 0) {
      repeat(4 - padding) {
        normalized.append('=')
      }
    }

    return normalized.toString()
  }

  private fun isBase64Char(char: Char): Boolean =
    char in 'A'..'Z' ||
      char in 'a'..'z' ||
      char in '0'..'9' ||
      char == '+' ||
      char == '/'
}
