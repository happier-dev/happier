package dev.happier.activitynotifications

import android.util.Base64
import java.io.File
import org.json.JSONObject

fun main(args: Array<String>) {
  val vector = JSONObject(File(args.single()).readText())
  val routing = vector.getJSONObject("routing")
  val expected = vector.getJSONObject("content")
  val wrappingKey = vector.getString("accountNoticeWrappingKey")
  val sessionKey = vector.getString("sessionDataKey")

  for (name in listOf("accountNotice", "session")) {
    val sealed = vector.getJSONObject(name)
    val data = JSONObject(routing.toString()).put(ActivityProtectedPush.field, sealed)
    val parsed = checkNotNull(ActivityProtectedPush.parse(data))
    check(parsed.registrationId == "reg_1" && parsed.homeServerIdentityId == "srv_home_a") { "$name selects exact scope" }
    val preview = checkNotNull(parsed.open(wrappingKey, sessionKey, "include_preview")) { "$name opens the Protocol golden vector" }
    check(preview.title == expected.getString("title") && preview.body == expected.getString("body")
      && preview.subtitle == expected.getString("subtitle") && preview.question?.optString("questionKey") == "q") {
      "$name opens Protocol golden content and restores action data"
    }
    val title = checkNotNull(parsed.open(wrappingKey, sessionKey, "title_only"))
    check(title.title == preview.title && title.body == null && title.subtitle == null && title.question == null) { "$name obeys title ceiling" }
    check(parsed.open(wrappingKey, sessionKey, "status_only") == null) { "$name obeys status ceiling" }
    for (field in listOf("homeServerIdentityId", "registrationId", "requestId")) {
      val moved = JSONObject(data.toString()).put(field, "different")
      check(ActivityProtectedPush.parse(moved)?.open(wrappingKey, sessionKey, "include_preview") == null) {
        "$name rejects moved $field"
      }
    }
    if (name == "accountNotice") {
      check(parsed.open(vector.getString("wrongPurposeWrappingKey"), sessionKey, "include_preview") == null) { "wrong purpose" }
      val wrongTag = Base64.decode(sealed.getString("envelope"), Base64.DEFAULT).also { it[0] = 0 }
      val wrongEnvelope = JSONObject(sealed.toString()).put("envelope", Base64.encodeToString(wrongTag, Base64.NO_WRAP))
      data.put(ActivityProtectedPush.field, wrongEnvelope)
      check(ActivityProtectedPush.parse(data)?.open(wrappingKey, sessionKey, "include_preview") == null) { "non-SELF tag" }
    }
  }
  println("PASS Kotlin protected notification reader: Account-notice and Session vectors, exact routing, action data, privacy, wrong purpose/tag")
}
