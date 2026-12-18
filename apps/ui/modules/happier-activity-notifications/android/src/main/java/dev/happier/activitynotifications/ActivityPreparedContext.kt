package dev.happier.activitynotifications

import android.content.Context
import android.system.Os
import android.util.Base64
import org.json.JSONObject
import java.io.File

data class ActivityPreparedHomeContext(
  val serverId: String,
  val apiEndpoint: String,
  val accountId: String,
  val encryptionMode: String,
  val sessionLegacyEnvelopeKey: String?,
  val settingsVersion: Long,
  val accountEncryptionVersion: Long,
  val registrationId: String,
  val pushToken: String,
  val previewCeiling: String,
  val sessionSelfWrappingKey: String? = null,
  val accountNoticeSelfWrappingKey: String? = null,
  val homeServerIdentityId: String? = null,
  val remoteAlertsAllowed: Boolean? = null,
  val machineOfflineNames: Map<String, String>? = null,
)

internal data class ActivityAuthorizedHomePreview(val prepared: ActivityPreparedHomeContext, val token: String) {
  override fun toString() = "ActivityAuthorizedHomePreview"
}

object ActivityPreparedContext {
  private const val FILE_NAME = "happier-activity-alert-context-v1.json"

  @JvmStatic fun parse(serialized: String): List<ActivityPreparedHomeContext>? {
    val root = try { JSONObject(serialized) } catch (_: Throwable) { return null }
    if (!root.hasExactly("v", "homes") || root.exactLong("v") != 2L) return null
    val rows = root.optJSONArray("homes") ?: return null
    if (rows.length() == 0) return null
    val seen = mutableSetOf<String>()
    val homes = mutableListOf<ActivityPreparedHomeContext>()
    for (index in 0 until rows.length()) {
      val row = rows.opt(index) as? JSONObject ?: return null
      val required = setOf("v", "serverId", "apiEndpoint", "accountId", "credential", "settingsVersion",
        "accountEncryptionVersion", "registrationId", "pushToken", "previewCeiling")
      if (row.keys().asSequence().toSet() - setOf("homeServerIdentityId", "remoteAlertsAllowed", "machineOfflineNames") != required ||
        row.exactLong("v") != 2L) return null
      val homeServerIdentityId = if (row.has("homeServerIdentityId")) row.requiredString("homeServerIdentityId") ?: return null else null
      val remoteAlertsAllowed = if (row.has("remoteAlertsAllowed")) row.opt("remoteAlertsAllowed") as? Boolean ?: return null else null
      val serverId = row.requiredString("serverId") ?: return null
      val endpoint = row.requiredString("apiEndpoint") ?: return null
      if (!endpoint.startsWith("https://") && !endpoint.startsWith("http://")) return null
      val accountId = row.requiredString("accountId") ?: return null
      val credential = row.opt("credential") as? JSONObject ?: return null
      val mode = credential.requiredString("encryptionMode") ?: return null
      var sessionSelfWrappingKey: String? = null
      var accountNoticeSelfWrappingKey: String? = null
      val sessionLegacyEnvelopeKey = when (mode) {
        "plain" -> {
          if (!credential.hasExactly("encryptionMode")) return null
          null
        }
        "legacy_e2ee", "e2ee" -> {
          val keys = mutableListOf("encryptionMode")
          val recipient = if (credential.has("sessionLegacyEnvelopeKey")) {
            keys.add("sessionLegacyEnvelopeKey")
            credential.requiredString("sessionLegacyEnvelopeKey") ?: return null
          } else null
          if (credential.has("sessionSelfWrappingKey")) {
            keys.add("sessionSelfWrappingKey")
            sessionSelfWrappingKey = credential.wrappingKey("sessionSelfWrappingKey") ?: return null
          }
          if (credential.has("accountNoticeSelfWrappingKey")) {
            keys.add("accountNoticeSelfWrappingKey")
            accountNoticeSelfWrappingKey = credential.wrappingKey("accountNoticeSelfWrappingKey") ?: return null
          }
          if (!credential.hasExactly(*keys.toTypedArray())) return null
          if ((recipient != null || sessionSelfWrappingKey != null) && remoteAlertsAllowed != true) return null
          recipient
        }
        else -> return null
      }
      val settingsVersion = row.exactLong("settingsVersion") ?: return null
      if (settingsVersion < 0) return null
      val accountEncryptionVersion = row.exactLong("accountEncryptionVersion") ?: return null
      if (accountEncryptionVersion < 0) return null
      val registrationId = row.requiredString("registrationId") ?: return null
      val pushToken = row.requiredString("pushToken") ?: return null
      val ceiling = row.requiredString("previewCeiling") ?: return null
      if (ceiling !in setOf("status_only", "title_only", "include_preview")) return null
      val machineOfflineNames = if (row.has("machineOfflineNames")) {
        if (remoteAlertsAllowed != true) return null
        val names = row.optJSONObject("machineOfflineNames") ?: return null
        names.keys().asSequence().associateWith { machineId ->
          if (machineId.isEmpty() || machineId.trim() != machineId) return null
          names.requiredString(machineId) ?: return null
        }
      } else null
      if (!seen.add("$serverId\u0000$accountId")) return null
      homes.add(ActivityPreparedHomeContext(serverId, endpoint, accountId, mode, sessionLegacyEnvelopeKey,
        settingsVersion, accountEncryptionVersion, registrationId, pushToken, ceiling, sessionSelfWrappingKey,
        accountNoticeSelfWrappingKey, homeServerIdentityId, remoteAlertsAllowed, machineOfflineNames))
    }
    return homes
  }

  @JvmStatic fun load(context: Context): List<ActivityPreparedHomeContext>? {
    val file = File(context.filesDir, FILE_NAME)
    return try { parse(file.readText(Charsets.UTF_8)) } catch (_: Throwable) { null }
  }

  @JvmStatic fun home(context: Context, serverId: String, accountId: String): ActivityPreparedHomeContext? =
    load(context)?.firstOrNull { it.serverId == serverId && it.accountId == accountId && it.remoteAlertsAllowed != false }

  internal fun authorizedHome(context: Context, serverId: String, accountId: String): ActivityAuthorizedHomePreview? =
    home(context, serverId, accountId)?.let { authorize(context, it) }

  internal fun protectedPushHome(context: Context, push: ActivityProtectedPush): ActivityPreparedHomeContext? =
    load(context)?.singleOrNull {
      it.homeServerIdentityId == push.homeServerIdentityId && it.accountId == push.accountId && it.registrationId == push.registrationId
    }

  internal fun authorize(context: Context, prepared: ActivityPreparedHomeContext): ActivityAuthorizedHomePreview? =
    ActivityPreviewCredential.read(context, prepared.serverId, prepared.accountId)?.let {
      ActivityAuthorizedHomePreview(prepared, it)
    }

  /** Called by the main-process writer on startup, before it can stage a new projection. */
  internal fun discardPredecessor(context: Context) {
    val destination = File(context.filesDir, FILE_NAME)
    val existing = runCatching { destination.readText(Charsets.UTF_8) }.getOrNull()
    if (existing != null && parse(existing) == null) destination.delete()
    File(context.filesDir, "$FILE_NAME.staging").delete()
  }

  @JvmStatic fun write(context: Context, serialized: String): Boolean {
    val incoming = parse(serialized) ?: return false
    if (incoming.size != 1) return false
    val prepared = incoming.single()
    val destination = File(context.filesDir, FILE_NAME)
    val existingText = try { destination.readText(Charsets.UTF_8) } catch (_: Throwable) { null }
    val homes = (existingText?.let(::parse) ?: emptyList())
      .filterNot { it.serverId == prepared.serverId && it.accountId == prepared.accountId }
      .plus(prepared)
      .sortedWith(compareBy({ it.serverId }, { it.accountId }))
    val encoded = JSONObject().put("v", 2).put("homes", org.json.JSONArray(homes.map(::jsonObject))).toString()
    if (existingText == encoded) return true
    val staging = File(context.filesDir, "$FILE_NAME.staging")
    return try {
      staging.writeText(encoded, Charsets.UTF_8)
      Os.rename(staging.absolutePath, destination.absolutePath)
      true
    } catch (_: Throwable) {
      staging.delete()
      false
    }
  }

  @JvmStatic fun remove(context: Context, serverId: String, accountId: String?, registrationId: String?): Boolean {
    val destination = File(context.filesDir, FILE_NAME)
    val loaded = load(context)
    if (loaded == null) return !destination.exists() || destination.delete()
    val homes = loaded.filterNot { home ->
      home.serverId == serverId && (accountId == null || home.accountId == accountId) &&
        (registrationId == null || home.registrationId == registrationId)
    }
    if (homes.size == loaded.size) return true
    if (homes.isEmpty()) return !destination.exists() || destination.delete()
    val encoded = JSONObject().put("v", 2).put("homes", org.json.JSONArray(homes.map(::jsonObject))).toString()
    val staging = File(context.filesDir, "$FILE_NAME.staging")
    return try {
      staging.writeText(encoded, Charsets.UTF_8)
      Os.rename(staging.absolutePath, destination.absolutePath)
      true
    } catch (_: Throwable) {
      staging.delete()
      false
    }
  }

  @JvmStatic fun remove(context: Context) { File(context.filesDir, FILE_NAME).delete() }

  private fun jsonObject(home: ActivityPreparedHomeContext): JSONObject = JSONObject()
    .put("v", 2)
    .put("serverId", home.serverId)
    .put("apiEndpoint", home.apiEndpoint)
    .put("accountId", home.accountId)
    .put("credential", JSONObject().put("encryptionMode", home.encryptionMode).apply {
      if (home.sessionLegacyEnvelopeKey != null) put("sessionLegacyEnvelopeKey", home.sessionLegacyEnvelopeKey)
      if (home.sessionSelfWrappingKey != null) put("sessionSelfWrappingKey", home.sessionSelfWrappingKey)
      if (home.accountNoticeSelfWrappingKey != null) put("accountNoticeSelfWrappingKey", home.accountNoticeSelfWrappingKey)
    })
    .put("settingsVersion", home.settingsVersion)
    .put("accountEncryptionVersion", home.accountEncryptionVersion)
    .put("registrationId", home.registrationId)
    .put("pushToken", home.pushToken)
    .put("previewCeiling", home.previewCeiling)
    .put("homeServerIdentityId", home.homeServerIdentityId)
    .put("remoteAlertsAllowed", home.remoteAlertsAllowed)
    .put("machineOfflineNames", home.machineOfflineNames?.let { names ->
      JSONObject().apply {
        names.forEach { (id, name) -> put(id, name) }
      }
    })

  private fun JSONObject.wrappingKey(key: String): String? {
    val text = requiredString(key) ?: return null
    val bytes = try { Base64.decode(text, Base64.NO_WRAP) } catch (_: IllegalArgumentException) { return null }
    return text.takeIf { bytes.size == 32 && Base64.encodeToString(bytes, Base64.NO_WRAP) == text }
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
