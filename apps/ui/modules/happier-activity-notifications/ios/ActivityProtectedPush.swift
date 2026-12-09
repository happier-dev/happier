import CoreFoundation
import Foundation

struct ActivityProtectedPush {
  static let field = "encryptedContentV1"
  private static let aadKeys = ["serverId", "accountId", "sessionId", "requestId", "turnId", "runId", "kind", "type", "topic",
                                "homeServerIdentityId", "registrationId", "serverUrl"]
  let routing: [String: Any]
  let homeServerIdentityId: String
  let accountId: String
  let registrationId: String
  let sessionId: String?
  let envelope: String?
  private let payload: String

  static func remoteData(_ userInfo: [AnyHashable: Any]) -> [String: Any]? {
    if let body = userInfo["body"] as? [String: Any] { return body }
    guard let body = userInfo["body"] as? String else { return nil }
    return (try? JSONSerialization.jsonObject(with: Data(body.utf8))) as? [String: Any]
  }

  init?(_ routing: [String: Any]) {
    guard let sealed = routing[Self.field] as? [String: Any],
          let version = sealed["v"] as? NSNumber, CFGetTypeID(version) != CFBooleanGetTypeID(), version == 1,
          let key = sealed["key"] as? String,
          let payload = Self.identifier(sealed["payload"]),
          let home = Self.identifier(routing["homeServerIdentityId"]),
          let account = Self.identifier(routing["accountId"]),
          let registration = Self.identifier(routing["registrationId"]) else { return nil }
    let session = Self.identifier(routing["sessionId"])
    switch key {
    case "account_notice":
      guard Set(sealed.keys) == ["v", "key", "envelope", "payload"], let inline = Self.identifier(sealed["envelope"]) else { return nil }
      envelope = inline
    case "session":
      guard Set(sealed.keys) == ["v", "key", "payload"], session != nil else { return nil }
      envelope = nil
    default: return nil
    }
    guard Self.aadKeys.allSatisfy({ (routing[$0] as? String)?.contains(where: { $0 == "\n" || $0 == "\r" }) != true }) else { return nil }
    self.routing = routing
    homeServerIdentityId = home
    accountId = account
    registrationId = registration
    sessionId = session
    self.payload = payload
  }

  struct Preview {
    let title: String
    let body: String?
    let subtitle: String?
    let question: [String: Any]?
  }

  func open(accountNoticeKey: String?, sessionKey: String?, ceiling: String) -> Preview? {
    guard ceiling != "status_only" else { return nil }
    #if canImport(Clibsodium)
    let key: String?
    if let envelope {
      guard let accountNoticeKey else { return nil }
      key = HappierCryptoWorkerSessionCrypto.openSessionDataKey(envelopeBase64: envelope,
        recipientSecretKeyOrSeedBase64: nil, selfWrappingKeyBase64: accountNoticeKey)
    } else {
      key = sessionKey
    }
    let aad = Data((["happier:push-content:v1"] + Self.aadKeys.map { "\($0)=\(routing[$0] as? String ?? "")" })
      .joined(separator: "\n").utf8)
    guard let key, let data = HappierCryptoWorkerSessionCrypto.openAuthenticatedPayload(
            ciphertextBase64: payload, dataKeyBase64: key, aad: aad),
          let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          Set(json.keys).isSubset(of: ["title", "body", "subtitle", "previewBehavior", "data"]),
          let title = json["title"] as? String, let body = json["body"] as? String,
          json["subtitle"] == nil || json["subtitle"] is String,
          json["data"] == nil || json["data"] is [String: Any],
          json["previewBehavior"] == nil || json["previewBehavior"] is String else { return nil }
    let submitted = json["previewBehavior"] as? String ?? "include_preview"
    return switch ActivityNotificationEnricher.effectivePreviewBehavior(submitted, ceiling) {
    case "title_only": Preview(title: title, body: nil, subtitle: nil, question: nil)
    case "include_preview": Preview(title: title, body: body, subtitle: json["subtitle"] as? String,
      question: (json["data"] as? [String: Any])?["questionAnswerV1"] as? [String: Any])
    default: nil
    }
    #else
    return nil
    #endif
  }

  private static func identifier(_ value: Any?) -> String? {
    guard let text = value as? String, !text.isEmpty,
          text == text.trimmingCharacters(in: .whitespacesAndNewlines) else { return nil }
    return text
  }
}
