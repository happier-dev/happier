import Darwin
import Foundation

@main
struct EncryptedPushContentVectors {
  static func main() throws {
    let source = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
    let vector = try JSONSerialization.jsonObject(with: source) as! [String: Any]
    let routing = vector["routing"] as! [String: Any]
    let expected = vector["content"] as! [String: Any]
    let wrappingKey = vector["accountNoticeWrappingKey"] as? String
    let sessionKey = vector["sessionDataKey"] as? String

    func check(_ condition: @autoclosure () -> Bool, _ label: String) {
      guard condition() else {
        FileHandle.standardError.write(Data("FAIL \(label)\n".utf8))
        exit(1)
      }
    }

    for name in ["accountNotice", "session"] {
      let sealed = vector[name] as! [String: Any]
      var data = routing
      data[ActivityProtectedPush.field] = sealed
      let parsed = ActivityProtectedPush(data)
      let preview = parsed?.open(accountNoticeKey: wrappingKey, sessionKey: sessionKey, ceiling: "include_preview")
      check(parsed?.registrationId == "reg_1" && parsed?.homeServerIdentityId == "srv_home_a", "\(name) selects exact scope")
      check(preview?.title == expected["title"] as? String && preview?.body == expected["body"] as? String
        && preview?.subtitle == expected["subtitle"] as? String && preview?.question?["questionKey"] as? String == "q",
        "\(name) opens Protocol golden content and restores action data")
      let title = parsed?.open(accountNoticeKey: wrappingKey, sessionKey: sessionKey, ceiling: "title_only")
      check(title?.title == preview?.title && title != nil && title?.body == nil && title?.subtitle == nil && title?.question == nil,
        "\(name) obeys title ceiling")
      check(parsed?.open(accountNoticeKey: wrappingKey, sessionKey: sessionKey, ceiling: "status_only") == nil, "\(name) obeys status ceiling")
      for field in ["homeServerIdentityId", "registrationId", "requestId"] {
        var moved = data
        moved[field] = "different"
        check(ActivityProtectedPush(moved)?.open(accountNoticeKey: wrappingKey, sessionKey: sessionKey, ceiling: "include_preview") == nil,
          "\(name) rejects moved \(field)")
      }
      if name == "accountNotice" {
        check(parsed?.open(accountNoticeKey: vector["wrongPurposeWrappingKey"] as? String, sessionKey: sessionKey,
          ceiling: "include_preview") == nil, "wrong purpose")
        var wrongTag = sealed
        let actualEnvelope = Data(base64Encoded: sealed["envelope"] as! String)!
        wrongTag["envelope"] = (Data([0]) + actualEnvelope.dropFirst()).base64EncodedString()
        data[ActivityProtectedPush.field] = wrongTag
        check(ActivityProtectedPush(data)?.open(accountNoticeKey: wrappingKey, sessionKey: sessionKey, ceiling: "include_preview") == nil,
          "non-SELF tag")
      }
    }
    print("PASS Swift protected notification reader: Account-notice and Session vectors, exact routing, action data, privacy, wrong purpose/tag")
  }
}
