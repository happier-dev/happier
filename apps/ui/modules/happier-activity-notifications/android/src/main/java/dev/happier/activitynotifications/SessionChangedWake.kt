package dev.happier.activitynotifications

import com.google.firebase.messaging.RemoteMessage
import org.json.JSONObject

/**
 * The Home's content-free closed-app wake.
 *
 * Mirrors `SessionChangedWakeV1Schema` in `packages/protocol/src/push/sessionChangedWake.ts`,
 * the single owner of this wire shape. It names a Session and, when the Home
 * knows its own identity, that Home, with an optional mute qualifier or Finished occurrence.
 * Admission is strict so a
 * remote alert, a badge refresh or any payload carrying content can never be
 * handed to the app process as a wake, and no title or body
 * can ride along inside one.
 *
 * This consumer never presents, enriches or decides anything: the app process's
 * registered wake task synchronizes that exact Home, and the incumbent local
 * notification path then applies the recipient's own policy and content builder.
 */
data class SessionChangedWake(
  val serverId: String?,
  val sessionId: String,
) {
  companion object {
    private const val TYPE = "session_changed"
    // The Protocol's z.int() operates on JavaScript safe integers.
    private const val MAX_SAFE_SEQUENCE = 9_007_199_254_740_991.0
    private val wakeKeys = setOf("type", "serverId", "sessionId", "alert", "finished")
    private val finishedKeys = setOf("accountId", "occurrence")
    private val occurrenceKeys = setOf("messageSeq", "localId")

    @JvmStatic
    fun parse(remoteMessage: RemoteMessage): SessionChangedWake? {
      val raw = remoteMessage.data["body"] ?: return null
      val payload = try {
        JSONObject(raw)
      } catch (_: Throwable) {
        return null
      }
      if (!payload.hasOnlyKeys(wakeKeys)) return null
      if (payload.has("alert") && payload.opt("alert") != "muted") return null
      if (payload.requiredString("type") != TYPE) return null
      val sessionId = payload.requiredString("sessionId") ?: return null
      val serverId = if (payload.has("serverId")) payload.requiredString("serverId") ?: return null else null
      if (payload.has("finished") && !payload.optJSONObject("finished").isFinishedOccurrence()) return null
      return SessionChangedWake(serverId, sessionId)
    }

    private fun JSONObject?.isFinishedOccurrence(): Boolean {
      if (this == null || !hasOnlyKeys(finishedKeys) || !hasNonEmptyString("accountId")) return false
      val occurrence = optJSONObject("occurrence") ?: return false
      if (!occurrence.hasOnlyKeys(occurrenceKeys)) return false
      val sequence = (occurrence.opt("messageSeq") as? Number)?.toDouble() ?: return false
      if (sequence !in 1.0..MAX_SAFE_SEQUENCE || sequence % 1.0 != 0.0) return false
      return !occurrence.has("localId") || occurrence.hasNonEmptyString("localId")
    }

    private fun JSONObject.hasOnlyKeys(allowed: Set<String>): Boolean =
      keys().asSequence().all(allowed::contains)

    private fun JSONObject.hasNonEmptyString(key: String): Boolean =
      !(opt(key) as? String).isNullOrEmpty()

    private fun JSONObject.requiredString(key: String): String? {
      val value = (opt(key) as? String)?.trim() ?: return null
      return value.ifEmpty { null }
    }
  }
}
