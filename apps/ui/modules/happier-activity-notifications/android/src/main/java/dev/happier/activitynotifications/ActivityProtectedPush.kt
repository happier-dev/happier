package dev.happier.activitynotifications

import dev.happier.cryptoworker.HappierCryptoWorkerSessionCrypto
import org.json.JSONObject

internal class ActivityProtectedPush private constructor(
  val routing: JSONObject,
  val homeServerIdentityId: String,
  val accountId: String,
  val registrationId: String,
  val sessionId: String?,
  val envelope: String?,
  private val payload: String,
) {
  data class Preview(val title: String, val body: String?, val subtitle: String?, val question: JSONObject?)

  fun open(accountNoticeKey: String?, sessionKey: String?, ceiling: String): Preview? {
    if (ceiling == "status_only") return null
    val key = if (envelope != null) {
      accountNoticeKey ?: return null
      HappierCryptoWorkerSessionCrypto.openSessionDataKey(envelope, null, accountNoticeKey)
    } else sessionKey
    val binding = (listOf("happier:push-content:v1") + aadKeys.map { "$it=${routing.opt(it) as? String ?: ""}" })
      .joinToString("\n").toByteArray(Charsets.UTF_8)
    val raw = HappierCryptoWorkerSessionCrypto.openAuthenticatedPayload(payload, key ?: return null, binding) ?: return null
    val json = readData(raw.toString(Charsets.UTF_8)) ?: return null
    if (json.keys().asSequence().any { it !in plaintextFields }) return null
    val title = json.opt("title") as? String ?: return null
    val body = json.opt("body") as? String ?: return null
    val subtitle = json.opt("subtitle") as? String
    val data = json.opt("data") as? JSONObject
    val preview = json.opt("previewBehavior") as? String
    if ((json.has("subtitle") && subtitle == null) || (json.has("data") && data == null)
      || (json.has("previewBehavior") && preview == null)) return null
    return when (effectivePreviewBehavior(preview ?: "include_preview", ceiling)) {
      "title_only" -> Preview(title, null, null, null)
      "include_preview" -> Preview(title, body, subtitle, data?.optJSONObject("questionAnswerV1"))
      else -> null
    }
  }

  companion object {
    const val field = "encryptedContentV1"
    private val aadKeys = listOf("serverId", "accountId", "sessionId", "requestId", "turnId", "runId", "kind", "type",
      "topic", "homeServerIdentityId", "registrationId", "serverUrl")
    private val plaintextFields = setOf("title", "body", "subtitle", "previewBehavior", "data")

    fun readData(body: String?): JSONObject? = body?.let {
      try { JSONObject(it) } catch (_: org.json.JSONException) { null }
    }

    fun parse(routing: JSONObject): ActivityProtectedPush? {
      val sealed = routing.optJSONObject(field) ?: return null
      if ((sealed.opt("v") as? Number)?.toDouble() != 1.0) return null
      val payload = sealed.identifier("payload") ?: return null
      val home = routing.identifier("homeServerIdentityId") ?: return null
      val account = routing.identifier("accountId") ?: return null
      val registration = routing.identifier("registrationId") ?: return null
      val session = routing.identifier("sessionId")
      val keys = sealed.keys().asSequence().toSet()
      val envelope = when (sealed.opt("key")) {
        "account_notice" -> {
          if (keys != setOf("v", "key", "envelope", "payload")) return null
          sealed.identifier("envelope") ?: return null
        }
        "session" -> {
          if (keys != setOf("v", "key", "payload") || session == null) return null
          null
        }
        else -> return null
      }
      if (aadKeys.any { (routing.opt(it) as? String)?.any { char -> char == '\n' || char == '\r' } == true }) return null
      return ActivityProtectedPush(routing, home, account, registration, session, envelope, payload)
    }

    private fun JSONObject.identifier(key: String): String? =
      (opt(key) as? String)?.takeIf { it.isNotEmpty() && it == it.trim() }
  }
}

internal fun effectivePreviewBehavior(submitted: String, prepared: String): String {
  val order = listOf("status_only", "title_only", "include_preview")
  val submittedIndex = order.indexOf(submitted)
  val preparedIndex = order.indexOf(prepared)
  return if (submittedIndex < 0 || preparedIndex < 0) "status_only" else order[minOf(submittedIndex, preparedIndex)]
}
