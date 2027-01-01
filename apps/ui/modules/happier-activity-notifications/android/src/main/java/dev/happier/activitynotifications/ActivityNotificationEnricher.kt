package dev.happier.activitynotifications

import android.content.Context
import android.net.Uri
import com.google.firebase.messaging.RemoteMessage
import dev.happier.cryptoworker.HappierCryptoWorkerSessionCrypto
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

object ActivityNotificationEnricher {
  data class Enrichment(val title: String?, val body: String?)

  @JvmStatic fun enrichment(context: Context, alert: MachineRemoteAlert): Enrichment? {
    val prepared = ActivityPreparedContext.home(context, alert.serverId, alert.accountId) ?: return null
    if (alert.phase != "offline" || effectivePreviewBehavior(alert.previewBehavior, prepared.previewCeiling) == "status_only") return null
    val authority = ActivityPreparedContext.authorize(context, prepared) ?: return null
    if (!isCurrentAccount(authority)) return null
    val detail = fetchJson(prepared.apiEndpoint.trimEnd('/') + "/v1/machines/" + Uri.encode(alert.machineId), authority.token, machineStoredContent = true) ?: return null
    val machine = detail.opt("machine") as? JSONObject ?: return null
    val name = openMachineName(machine, alert, prepared) ?: return null
    return Enrichment(name, null).takeIf {
      ActivityPreparedContext.authorizedHome(context, alert.serverId, alert.accountId) == authority
    }
  }

  @JvmStatic fun openMachineName(machine: JSONObject, alert: MachineRemoteAlert, prepared: ActivityPreparedHomeContext): String? {
    if (prepared.serverId != alert.serverId || prepared.accountId != alert.accountId) return null
    if (machine.requiredString("id") != alert.machineId || machine.opt("kind") !in setOf("persistent", "ephemeral_session_runner")
      || !machine.has("revokedAt") || !machine.isNull("revokedAt")
      || !machine.has("replacedByMachineId") || !machine.isNull("replacedByMachineId")) return null
    val access = machine.opt("access") as? JSONObject ?: return null
    val custodian = access.opt("custodian") as? JSONObject ?: return null
    if (!access.hasExactly("custodian", "role", "resourceMode", "accessState")
      || !custodian.hasExactly("accountId", "displayName") || custodian.opt("displayName") !is String
      || access.opt("role") != "manage") return null
    if (custodian.requiredString("accountId") != alert.accountId || access.opt("accessState") != "ready") return null
    val mode = machine.requiredString("storageMode") ?: return null
    if (access.opt("resourceMode") != mode || mode != (if (prepared.encryptionMode == "plain") "plain" else "e2ee")) return null
    return prepared.machineOfflineNames?.get(alert.machineId)
  }

  @JvmStatic fun enrichment(context: Context, alert: ActivityRemoteAlert): Enrichment? {
    val prepared = ActivityPreparedContext.home(context, alert.serverId, alert.accountId) ?: return null
    val effectivePreview = effectivePreviewBehavior(alert.previewBehavior, prepared.previewCeiling)
    if (effectivePreview == "status_only") return null
    val authority = ActivityPreparedContext.authorize(context, prepared) ?: return null
    val enriched = enrichment(alert, authority, effectivePreview)
    // Local device privacy, credentials, or enrollment may change while the
    // bounded network/decryption work is in flight. Re-admit the exact prepared
    // generation before returning any rich content to the presenter.
    return enriched?.takeIf {
      ActivityPreparedContext.authorizedHome(context, alert.serverId, alert.accountId) == authority
    }
  }

  private fun enrichment(alert: ActivityRemoteAlert, authority: ActivityAuthorizedHomePreview, effectivePreview: String): Enrichment? {
    val prepared = authority.prepared
    if (!isCurrentAccount(authority)) return null
    val detail = fetchSessionDetail(alert.sessionId, authority, includeTeamAuthenticationRefusal = true) ?: return null
    if (detail.opt("error") == "team_authentication_required") return fetchTeamNotificationTitle(alert, authority)
    val (session, access) = readSessionDetail(detail, alert.sessionId) ?: return null
    if (!isCurrentAssignment(session, alert)) return null
    val sessionMode = session.requiredString("encryptionMode") ?: return null
    val contentKey = resolveContentKey(session, sessionMode, prepared, isOwner = access.opt("level") == "owner") ?: return null

    val title = openMetadataTitle(session, contentKey)
    if (effectivePreview != "include_preview" || !alert.canFetchMessagePreview) {
      return title?.let { Enrichment(title = it, body = null) }
    }
    val sequence = alert.messageSeq?.toLong()?.takeIf { it > 0 }
      ?: return title?.let { Enrichment(title = it, body = null) }

    val messageEndpoint = if (alert.canFetchDiscussionPreview && alert.discussionId != null) {
      prepared.apiEndpoint.trimEnd('/') + "/v2/sessions/" + Uri.encode(alert.sessionId) +
        "/discussions/" + Uri.encode(alert.discussionId) +
        "/messages?afterSeq=" + (sequence - 1) + "&limit=1"
    } else if (alert.canFetchSessionTranscriptPreview) {
      prepared.apiEndpoint.trimEnd('/') + "/v1/sessions/" + Uri.encode(alert.sessionId) +
        "/messages?scope=main&afterSeq=" + (sequence - 1) + "&limit=1"
    } else return title?.let { Enrichment(title = it, body = null) }
    val root = fetchJson(messageEndpoint, authority.token)
      ?: return title?.let { Enrichment(title = it, body = null) }
    val messages = root.optJSONArray("messages")
      ?: return title?.let { Enrichment(title = it, body = null) }
    val message = (0 until messages.length()).asSequence()
      .mapNotNull { messages.opt(it) as? JSONObject }
      .firstOrNull { it.exactLong("seq") == sequence }
      ?: return title?.let { Enrichment(title = it, body = null) }
    val content = message.opt("content") as? JSONObject
      ?: return title?.let { Enrichment(title = it, body = null) }
    val value = openContent(content, contentKey)
      ?: return title?.let { Enrichment(title = it, body = null) }
    val body = previewText(value.opt("content"))?.trim()?.takeIf { it.isNotEmpty() }
    return if (title == null && body == null) null else Enrichment(title, body)
  }

  internal fun protectedMessage(context: Context, message: RemoteMessage, data: JSONObject): RemoteMessage {
    val extras = message.toIntent().extras ?: return message
    data.remove("questionAnswerV1")
    val push = ActivityProtectedPush.parse(data)
    val prepared = push?.let { ActivityPreparedContext.protectedPushHome(context, it) }
    if (push != null && prepared != null) {
      val authority = if (prepared.encryptionMode == "plain" || prepared.previewCeiling == "status_only") null
        else ActivityPreparedContext.authorize(context, prepared)
      val preview = authority?.let { openProtectedPush(push, it) }
      if (preview != null && ActivityPreparedContext.protectedPushHome(context, push)
          ?.let { ActivityPreparedContext.authorize(context, it) } == authority) {
        extras.putString("title", preview.title)
        preview.body?.let { extras.putString("message", it) }
        preview.subtitle?.let { extras.putString("subtitle", it) }
        // Number Check taps open the sealed content with its original authenticated address.
        if (!data.has("numberCheck")) data.put("serverId", prepared.serverId)
        preview.question?.let { data.put("questionAnswerV1", it) }
      }
    }
    extras.putString("body", data.toString())
    return RemoteMessage(extras)
  }

  private fun openProtectedPush(push: ActivityProtectedPush, authority: ActivityAuthorizedHomePreview): ActivityProtectedPush.Preview? {
    val prepared = authority.prepared
    if (!isCurrentAccount(authority)) return null
    if (push.envelope != null) {
      return push.open(prepared.accountNoticeSelfWrappingKey, null, prepared.previewCeiling)
    }
    val sessionId = push.sessionId ?: return null
    val detail = fetchSessionDetail(sessionId, authority) ?: return null
    val (session, access) = readSessionDetail(detail, sessionId) ?: return null
    val mode = session.requiredString("encryptionMode") ?: return null
    val key = resolveContentKey(session, mode, prepared, isOwner = access.opt("level") == "owner") ?: return null
    return push.open(null, key, prepared.previewCeiling)
  }

  /** The first signed read of every preview, so it also asks which Home is at the address. */
  private fun isCurrentAccount(authority: ActivityAuthorizedHomePreview): Boolean {
    val prepared = authority.prepared
    if (!isPreparedHomeAnswering(prepared)) return false
    val endpoint = prepared.apiEndpoint.trimEnd('/') + "/v1/account/encryption/currentness"
    return fetchJson(endpoint, authority.token)?.let { isAccountEncryptionCurrent(it, prepared) } == true
  }

  /**
   * A push can arrive on any network, where another machine may have a plain-HTTP Home's address. It is asked for
   * its public identity, without the sign-in, before a preview is read there. HTTPS proves the address itself.
   */
  private fun isPreparedHomeAnswering(prepared: ActivityPreparedHomeContext): Boolean {
    if (prepared.apiEndpoint.startsWith("https://")) return true
    val expected = prepared.homeServerIdentityId ?: return false
    val features = fetchJson(prepared.apiEndpoint.trimEnd('/') + "/v1/features", token = null)
    return features?.optJSONObject("capabilities")?.optJSONObject("serverIdentity")?.opt("serverIdentityId") == expected
  }

  private fun fetchTeamNotificationTitle(alert: ActivityRemoteAlert, authority: ActivityAuthorizedHomePreview): Enrichment? {
    val prepared = authority.prepared
    val endpoint = prepared.apiEndpoint.trimEnd('/') + "/v2/sessions/" + Uri.encode(alert.sessionId) + "/notification-title" +
      (if (alert.eventType == "assigned") "?assigned=true" else "")
    val result = fetchJson(endpoint, authority.token) ?: return null
    val title = if (result.hasExactly("senderName", "title")) {
      result.requiredString("title")
    } else {
      if (!result.hasExactly("senderName", "sharedDisplay", "dataEncryptionKey")) return null
      val envelope = result.optJSONObject("sharedDisplay") ?: return null
      if (!envelope.hasExactly("t", "c") || envelope.opt("t") != "encrypted") return null
      val key = resolveContentKey(result, "e2ee", prepared, isOwner = false) ?: return null
      val shared = openContent(envelope, key) ?: return null
      if (shared.exactLong("v") != 1L || shared.opt("audience") != "shared"
        || shared.opt("purpose") != "session_shared_display") return null
      val display = shared.optJSONObject("display") ?: return null
      if (display.exactLong("v") != 1L) return null
      (display.opt("summaryText") as? String)?.trim()?.takeIf { it.isNotEmpty() }
    } ?: return null
    val sender = result.requiredString("senderName")
    return Enrichment(title = sender?.let { "$it: $title" } ?: title, body = null)
  }

  private fun fetchSessionDetail(sessionId: String, authority: ActivityAuthorizedHomePreview,
                                 includeTeamAuthenticationRefusal: Boolean = false): JSONObject? {
    val endpoint = authority.prepared.apiEndpoint.trimEnd('/') + "/v2/sessions/" + Uri.encode(sessionId) + "?accessProjectionVersion=1"
    return fetchJson(endpoint, authority.token, includeTeamAuthenticationRefusal = includeTeamAuthenticationRefusal)
  }

  private fun readSessionDetail(detail: JSONObject, sessionId: String): Pair<JSONObject, JSONObject>? {
    val session = detail.optJSONObject("session") ?: return null
    if (session.requiredString("id") != sessionId) return null
    val access = session.optJSONObject("effectiveAccess") ?: return null
    if (access.exactLong("v") != 1L || access.optJSONObject("capabilities")?.opt("readTranscript") != true) return null
    return session to access
  }

  @JvmStatic fun isCurrentAssignment(session: JSONObject, alert: ActivityRemoteAlert): Boolean =
    alert.eventType != "assigned" || session.opt("responsibleAccountId") == alert.accountId

  @JvmStatic fun isAccountEncryptionCurrent(
    root: JSONObject,
    prepared: ActivityPreparedHomeContext,
  ): Boolean {
    if (!root.has("signingKeyFingerprint") || !root.has("contentKeyFingerprint")) return false
    val mode = root.requiredString("mode") ?: return false
    if (root.exactLong("version") != prepared.accountEncryptionVersion || root.exactLong("updatedAt") == null) return false
    if (root.exactLong("settingsVersion") != prepared.settingsVersion) return false
    if (!root.isNull("signingKeyFingerprint") && root.requiredString("signingKeyFingerprint") == null) return false
    if (!root.isNull("contentKeyFingerprint") && root.requiredString("contentKeyFingerprint") == null) return false
    val readiness = root.opt("recipientEnvelopeReadiness") as? JSONObject ?: return false
    if (prepared.encryptionMode == "plain") {
      return mode == "plain" && readiness.hasExactly("status", "reason")
        && readiness.opt("status") == "unavailable" && readiness.opt("reason") == "plain_account"
    }
    return prepared.encryptionMode in setOf("e2ee", "legacy_e2ee") && mode == "e2ee"
      && readiness.hasExactly("status") && readiness.opt("status") == "available"
  }



  // Empty string is the plain-mode marker; null always fails closed.
  private fun resolveContentKey(session: JSONObject, sessionMode: String,
                                prepared: ActivityPreparedHomeContext, isOwner: Boolean): String? {
    if (prepared.encryptionMode == "plain") {
      if (sessionMode != "plain" || !session.has("dataEncryptionKey") || !session.isNull("dataEncryptionKey")) return null
      return ""
    }
    if (prepared.encryptionMode !in setOf("e2ee", "legacy_e2ee") || sessionMode != "e2ee") return null
    val envelope = session.requiredString("dataEncryptionKey") ?: return null
    // The extension can open predecessor member keys and the owner's SELF key.
    // Shared OTHER envelopes have no opener in the extension.
    val selfWrappingKey = prepared.sessionSelfWrappingKey.takeIf { isOwner }
    if (prepared.sessionLegacyEnvelopeKey == null && selfWrappingKey == null) return null
    return HappierCryptoWorkerSessionCrypto.openSessionDataKey(envelope, prepared.sessionLegacyEnvelopeKey, selfWrappingKey)
  }

  private fun openContent(content: JSONObject, contentKey: String): JSONObject? {
    if (contentKey.isEmpty()) {
      if (content.opt("t") != "plain") return null
      return content.opt("v") as? JSONObject
    }
    if (content.opt("t") != "encrypted") return null
    val ciphertext = content.requiredString("c") ?: return null
    val decrypted = HappierCryptoWorkerSessionCrypto.decryptSessionPayload(ciphertext, contentKey) ?: return null
    return try { JSONObject(decrypted) } catch (_: Throwable) { null }
  }

  private fun openMetadataTitle(session: JSONObject, contentKey: String): String? {
    if (session.exactLong("metadataLayoutVersion") != 1L) return null
    val stored = session.requiredString("metadata") ?: return null
    val serialized = if (contentKey.isEmpty()) stored
      else HappierCryptoWorkerSessionCrypto.decryptSessionPayload(stored, contentKey) ?: return null
    val metadata = try { JSONObject(serialized) } catch (_: Throwable) { return null }
    if (metadata.exactLong("v") != 1L) return null
    val summary = metadata.opt("summary") as? JSONObject ?: return null
    val title = (summary.opt("text") as? String)?.trim()?.takeIf { it.isNotEmpty() } ?: return null
    return title
  }

  private fun fetchJson(endpoint: String, token: String?, machineStoredContent: Boolean = false,
                        includeTeamAuthenticationRefusal: Boolean = false): JSONObject? {
    val connection = try { URL(endpoint).openConnection() as HttpURLConnection } catch (_: Throwable) { return null }
    return try {
      connection.connectTimeout = 2_500
      connection.readTimeout = 2_500
      connection.instanceFollowRedirects = false
      if (token != null) connection.setRequestProperty("Authorization", "Bearer $token")
      connection.setRequestProperty("Accept", "application/json")
      // V2 is the existing Plain Machine stored-content declaration; this read
      // consumes no newer protocol operations or unknown projection authority.
      if (machineStoredContent) connection.setRequestProperty("x-happier-account-stored-content-protocol", "2")
      when (connection.responseCode) {
        200 -> JSONObject(connection.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() })
        403 -> if (includeTeamAuthenticationRefusal) connection.errorStream?.bufferedReader(Charsets.UTF_8)
          ?.use { JSONObject(it.readText()) }?.takeIf { it.opt("error") == "team_authentication_required" } else null
        else -> null
      }
    } catch (_: Throwable) {
      null
    } finally {
      connection.disconnect()
    }
  }

  private fun previewText(rawContent: Any?): String? = when (rawContent) {
    is JSONObject -> if (rawContent.opt("type") == "text") rawContent.opt("text") as? String else null
    is org.json.JSONArray -> (0 until rawContent.length()).asSequence()
      .mapNotNull { rawContent.opt(it) as? JSONObject }.firstOrNull { it.opt("type") == "text" }
      ?.opt("text") as? String
    else -> null
  }

  private fun JSONObject.requiredString(key: String): String? =
    (opt(key) as? String)?.takeIf { it.isNotEmpty() && it.trim() == it }

  private fun JSONObject.exactLong(key: String): Long? {
    val number = opt(key) as? Number ?: return null
    val value = number.toDouble()
    if (!value.isFinite() || value % 1.0 != 0.0 || value < 0 || value > Long.MAX_VALUE.toDouble()) return null
    return value.toLong()
  }

  private fun JSONObject.hasExactly(vararg keys: String): Boolean =
    keys().asSequence().toSet() == keys.toSet()
}
