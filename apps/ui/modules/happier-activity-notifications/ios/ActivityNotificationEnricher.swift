import Foundation
import CoreFoundation

enum ActivityNotificationEnricher {
  struct Enrichment {
    let title: String?
    let body: String?
  }
  typealias OpenSessionDataKey = (_ envelopeBase64: String, _ recipientSecretKeyOrSeedBase64: String?, _ selfWrappingKey: String?) -> String?
  typealias DecryptSessionPayload = (_ ciphertextBase64: String, _ sessionDataKeyBase64: String) -> String?

  static func fetchEnrichment(alert: MachineRemoteAlert, prepared: ActivityPreparedHomeContext,
                              completion: @escaping (Enrichment?) -> Void) {
    guard alert.phase == "offline", effectivePreviewBehavior(alert.previewBehavior, prepared.previewCeiling) != "status_only" else {
      completion(nil)
      return
    }
    withCurrentAccount(prepared: prepared, request: productionRequest) { current in
      guard current else { completion(nil); return }
      let detailURL = prepared.apiEndpoint.appendingPathComponent("v1/machines").appendingPathComponent(alert.machineId)
      requestJSON(url: detailURL, token: prepared.token, machineStoredContent: true) { root in
        guard let machine = root?["machine"] as? [String: Any],
              let name = openMachineName(machine: machine, alert: alert, prepared: prepared) else { completion(nil); return }
        completion(Enrichment(title: name, body: nil))
      }
    }
  }

  static func openMachineName(machine: [String: Any], alert: MachineRemoteAlert, prepared: ActivityPreparedHomeContext) -> String? {
    guard prepared.serverId == alert.serverId, prepared.accountId == alert.accountId,
          machine["id"] as? String == alert.machineId,
          let kind = machine["kind"] as? String, ["persistent", "ephemeral_session_runner"].contains(kind),
          machine["revokedAt"] is NSNull, machine["replacedByMachineId"] is NSNull,
          let access = machine["access"] as? [String: Any],
          let custodian = access["custodian"] as? [String: Any], custodian["accountId"] as? String == alert.accountId,
          exactKeys(access, ["custodian", "role", "resourceMode", "accessState"]), access["role"] as? String == "manage",
          exactKeys(custodian, ["accountId", "displayName"]), custodian["displayName"] is String,
          access["accessState"] as? String == "ready",
          let mode = machine["storageMode"] as? String, access["resourceMode"] as? String == mode,
          mode == (prepared.encryptionMode == "plain" ? "plain" : "e2ee") else { return nil }
    return prepared.machineOfflineNames?[alert.machineId]
  }

  private final class RejectRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
      completionHandler(nil)
    }
  }

  static func fetchEnrichment(alert: ActivityRemoteAlert, prepared: ActivityPreparedHomeContext,
                              completion: @escaping (Enrichment?) -> Void) {
    fetchEnrichment(alert: alert, prepared: prepared, openSessionDataKey: productionOpenSessionDataKey,
                 decryptSessionPayload: productionDecryptSessionPayload, completion: completion)
  }

  static func fetchEnrichment(alert: ActivityRemoteAlert, prepared: ActivityPreparedHomeContext,
                              openSessionDataKey: @escaping OpenSessionDataKey,
                              decryptSessionPayload: @escaping DecryptSessionPayload,
                              request: @escaping (URL, String?, @escaping ([String: Any]?) -> Void) -> Void = { url, token, done in
                                requestJSON(url: url, token: token, includeTeamAuthenticationRefusal: true, completion: done)
                              },
                              completion: @escaping (Enrichment?) -> Void) {
    guard effectivePreviewBehavior(alert.previewBehavior, prepared.previewCeiling) != "status_only" else {
      completion(nil)
      return
    }

    withCurrentAccount(prepared: prepared, request: request) { current in
      guard current else { completion(nil); return }
      fetchSession(sessionId: alert.sessionId, prepared: prepared, request: request) { session, access, teamSignInRequired in
        if teamSignInRequired {
          fetchTeamNotificationTitle(alert: alert, prepared: prepared, request: request,
            openSessionDataKey: openSessionDataKey, decryptSessionPayload: decryptSessionPayload, completion: completion)
          return
        }
        guard let session, let access, isCurrentAssignment(session: session, alert: alert),
              let sessionMode = session["encryptionMode"] as? String,
              let contentKey = resolveContentKey(session: session, sessionMode: sessionMode, prepared: prepared,
                isOwner: access["level"] as? String == "owner", openSessionDataKey: openSessionDataKey) else {
          completion(nil)
          return
        }
        let title = openMetadataTitle(session: session, contentKey: contentKey,
                                      decryptSessionPayload: decryptSessionPayload)
        guard effectivePreviewBehavior(alert.previewBehavior, prepared.previewCeiling) == "include_preview",
              alert.canFetchMessagePreview,
              let sequence = alert.messageSeq, sequence > 0 else {
          completion(title.map { Enrichment(title: $0, body: nil) })
          return
        }
        fetchMessage(alert: alert, prepared: prepared, sequence: sequence, contentKey: contentKey,
                     decryptSessionPayload: decryptSessionPayload) { body in
          completion(title == nil && body == nil ? nil : Enrichment(title: title, body: body))
        }
      }
    }
  }

  static func openProtectedPush(_ push: ActivityProtectedPush, prepared: ActivityPreparedHomeContext,
                                completion: @escaping (ActivityProtectedPush.Preview?) -> Void) {
    guard prepared.previewCeiling != "status_only", prepared.encryptionMode != "plain" else { completion(nil); return }
    withCurrentAccount(prepared: prepared, request: productionRequest) { current in
      guard current else { completion(nil); return }
      if push.envelope != nil {
        completion(push.open(accountNoticeKey: prepared.accountNoticeSelfWrappingKey, sessionKey: nil, ceiling: prepared.previewCeiling))
        return
      }
      guard let sessionId = push.sessionId else { completion(nil); return }
      fetchSession(sessionId: sessionId, prepared: prepared, request: productionRequest) { session, access, _ in
        guard let session, let access, let mode = session["encryptionMode"] as? String,
              let key = resolveContentKey(session: session, sessionMode: mode, prepared: prepared,
                isOwner: access["level"] as? String == "owner", openSessionDataKey: productionOpenSessionDataKey) else {
          completion(nil)
          return
        }
        completion(push.open(accountNoticeKey: nil, sessionKey: key, ceiling: prepared.previewCeiling))
      }
    }
  }

  private typealias JSONRequest = (URL, String?, @escaping ([String: Any]?) -> Void) -> Void

  private static func productionRequest(_ url: URL, _ token: String?, _ completion: @escaping ([String: Any]?) -> Void) {
    requestJSON(url: url, token: token, completion: completion)
  }

  /// The first signed read of every preview, so it also asks which Home is at the address.
  private static func withCurrentAccount(prepared: ActivityPreparedHomeContext, request: @escaping JSONRequest,
                                         completion: @escaping (Bool) -> Void) {
    withPreparedHomeAnswering(prepared: prepared, request: request) { answering in
      guard answering else { completion(false); return }
      let url = prepared.apiEndpoint.appendingPathComponent("v1").appendingPathComponent("account")
        .appendingPathComponent("encryption").appendingPathComponent("currentness")
      request(url, prepared.token) { result in
        completion(result.map { isAccountEncryptionCurrent($0, prepared: prepared) } == true)
      }
    }
  }

  /// A push can arrive on any network, where another machine may have a plain-HTTP Home's address. It is asked for
  /// its public identity, without the sign-in, before a preview is read there. HTTPS proves the address itself.
  private static func withPreparedHomeAnswering(prepared: ActivityPreparedHomeContext, request: JSONRequest,
                                                completion: @escaping (Bool) -> Void) {
    if prepared.apiEndpoint.scheme?.lowercased() == "https" { completion(true); return }
    guard let expected = prepared.homeServerIdentityId else { completion(false); return }
    request(prepared.apiEndpoint.appendingPathComponent("v1").appendingPathComponent("features"), nil) { root in
      let capabilities = root?["capabilities"] as? [String: Any]
      let identity = capabilities?["serverIdentity"] as? [String: Any]
      completion(identity?["serverIdentityId"] as? String == expected)
    }
  }

  private static func fetchTeamNotificationTitle(alert: ActivityRemoteAlert, prepared: ActivityPreparedHomeContext,
    request: JSONRequest, openSessionDataKey: @escaping OpenSessionDataKey,
    decryptSessionPayload: @escaping DecryptSessionPayload, completion: @escaping (Enrichment?) -> Void) {
    var endpoint = URLComponents(url: prepared.apiEndpoint.appendingPathComponent("v2")
      .appendingPathComponent("sessions").appendingPathComponent(alert.sessionId)
      .appendingPathComponent("notification-title"), resolvingAgainstBaseURL: false)
    if alert.eventType == "assigned" { endpoint?.queryItems = [URLQueryItem(name: "assigned", value: "true")] }
    guard let url = endpoint?.url else { completion(nil); return }
    request(url, prepared.token) { result in
      guard let result else { completion(nil); return }
      let title: String?
      if exactKeys(result, ["senderName", "title"]) {
        title = requiredString(result["title"])
      } else {
        guard exactKeys(result, ["senderName", "sharedDisplay", "dataEncryptionKey"]),
              let envelope = result["sharedDisplay"] as? [String: Any], exactKeys(envelope, ["t", "c"]),
              envelope["t"] as? String == "encrypted",
              let key = resolveContentKey(session: result, sessionMode: "e2ee", prepared: prepared,
                isOwner: false, openSessionDataKey: openSessionDataKey),
              let shared = openContent(envelope, contentKey: key, decryptSessionPayload: decryptSessionPayload),
              exactInteger(shared["v"]) == 1, shared["audience"] as? String == "shared",
              shared["purpose"] as? String == "session_shared_display",
              let display = shared["display"] as? [String: Any], exactInteger(display["v"]) == 1 else {
          completion(nil)
          return
        }
        let summary = (display["summaryText"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        title = requiredString(summary)
      }
      guard let title else { completion(nil); return }
      let sender = requiredString(result["senderName"])
      completion(Enrichment(title: sender.map { "\($0): \(title)" } ?? title, body: nil))
    }
  }

  private static func fetchSession(sessionId: String, prepared: ActivityPreparedHomeContext, request: JSONRequest,
                                   completion: @escaping ([String: Any]?, [String: Any]?, Bool) -> Void) {
    var detail = URLComponents(url: prepared.apiEndpoint.appendingPathComponent("v2")
      .appendingPathComponent("sessions").appendingPathComponent(sessionId), resolvingAgainstBaseURL: false)
    detail?.queryItems = [URLQueryItem(name: "accessProjectionVersion", value: "1")]
    guard let url = detail?.url else { completion(nil, nil, false); return }
    request(url, prepared.token) { root in
      if root?["error"] as? String == "team_authentication_required" {
        completion(nil, nil, true)
        return
      }
      guard let session = root?["session"] as? [String: Any],
            session["id"] as? String == sessionId,
            let access = session["effectiveAccess"] as? [String: Any], exactInteger(access["v"]) == 1,
            let capabilities = access["capabilities"] as? [String: Any],
            exactBoolean(capabilities["readTranscript"]) == true else { completion(nil, nil, false); return }
      completion(session, access, false)
    }
  }

  static func isCurrentAssignment(session: [String: Any], alert: ActivityRemoteAlert) -> Bool {
    alert.eventType != "assigned" || session["responsibleAccountId"] as? String == alert.accountId
  }

  static func isAccountEncryptionCurrent(_ root: [String: Any],
                                         prepared: ActivityPreparedHomeContext) -> Bool {
    guard let mode = requiredString(root["mode"]),
          exactInteger(root["version"]) == prepared.accountEncryptionVersion,
          exactInteger(root["settingsVersion"]) == prepared.settingsVersion,
          exactInteger(root["updatedAt"]) != nil,
          (root["signingKeyFingerprint"] is NSNull || requiredString(root["signingKeyFingerprint"]) != nil),
          (root["contentKeyFingerprint"] is NSNull || requiredString(root["contentKeyFingerprint"]) != nil),
          let readiness = root["recipientEnvelopeReadiness"] as? [String: Any] else { return false }
    if prepared.encryptionMode == "plain" {
      return mode == "plain"
        && exactKeys(readiness, ["status", "reason"])
        && readiness["status"] as? String == "unavailable"
        && readiness["reason"] as? String == "plain_account"
    }
    return (prepared.encryptionMode == "e2ee" || prepared.encryptionMode == "legacy_e2ee")
      && mode == "e2ee"
      && exactKeys(readiness, ["status"])
      && readiness["status"] as? String == "available"
  }

  static func effectivePreviewBehavior(_ submitted: String, _ prepared: String) -> String {
    let order = ["status_only", "title_only", "include_preview"]
    guard let submittedIndex = order.firstIndex(of: submitted),
          let preparedIndex = order.firstIndex(of: prepared) else { return "status_only" }
    return order[min(submittedIndex, preparedIndex)]
  }

  // Empty string is the plain-mode marker; nil always fails closed.
  static func resolveContentKey(session: [String: Any], sessionMode: String,
                                prepared: ActivityPreparedHomeContext,
                                isOwner: Bool, openSessionDataKey: OpenSessionDataKey) -> String? {
    if prepared.encryptionMode == "plain" {
      guard sessionMode == "plain", session["dataEncryptionKey"] is NSNull else { return nil }
      return ""
    }
    // The extension can open predecessor member keys and the owner's SELF key.
    // Shared OTHER envelopes have no opener in the extension.
    let selfWrappingKey = isOwner ? prepared.sessionSelfWrappingKey : nil
    guard (prepared.encryptionMode == "e2ee" || prepared.encryptionMode == "legacy_e2ee"),
          sessionMode == "e2ee", let envelope = requiredString(session["dataEncryptionKey"]),
          prepared.sessionLegacyEnvelopeKey != nil || selfWrappingKey != nil else { return nil }
    return openSessionDataKey(envelope, prepared.sessionLegacyEnvelopeKey, selfWrappingKey)
  }

  private static func fetchMessage(alert: ActivityRemoteAlert, prepared: ActivityPreparedHomeContext,
                                   sequence: Int64, contentKey: String,
                                   decryptSessionPayload: @escaping DecryptSessionPayload,
                                   completion: @escaping (String?) -> Void) {
    let messageOwnerURL: URL
    if alert.canFetchDiscussionPreview, let discussionId = alert.discussionId {
      messageOwnerURL = prepared.apiEndpoint.appendingPathComponent("v2")
        .appendingPathComponent("sessions").appendingPathComponent(alert.sessionId)
        .appendingPathComponent("discussions").appendingPathComponent(discussionId)
        .appendingPathComponent("messages")
    } else if alert.canFetchSessionTranscriptPreview {
      messageOwnerURL = prepared.apiEndpoint.appendingPathComponent("v1")
        .appendingPathComponent("sessions").appendingPathComponent(alert.sessionId)
        .appendingPathComponent("messages")
    } else {
      completion(nil)
      return
    }
    var components = URLComponents(url: messageOwnerURL, resolvingAgainstBaseURL: false)
    var queryItems = [
      URLQueryItem(name: "afterSeq", value: String(sequence - 1)),
      URLQueryItem(name: "limit", value: "1"),
    ]
    if alert.canFetchSessionTranscriptPreview {
      queryItems.insert(URLQueryItem(name: "scope", value: "main"), at: 0)
    }
    components?.queryItems = queryItems
    guard let url = components?.url else { completion(nil); return }
    requestJSON(url: url, token: prepared.token) { root in
      guard let messages = root?["messages"] as? [[String: Any]],
            let message = messages.first(where: { exactSequence($0["seq"]) == sequence }),
            let content = message["content"] as? [String: Any],
            let value = openContent(content, contentKey: contentKey,
                                    decryptSessionPayload: decryptSessionPayload),
            let raw = previewText(value["content"]) else { completion(nil); return }
      let preview = raw.trimmingCharacters(in: .whitespacesAndNewlines)
      completion(preview.isEmpty ? nil : preview)
    }
  }

  static func openContent(_ content: [String: Any], contentKey: String,
                          decryptSessionPayload: DecryptSessionPayload) -> [String: Any]? {
    if contentKey.isEmpty {
      guard content["t"] as? String == "plain" else { return nil }
      return content["v"] as? [String: Any]
    }
    guard content["t"] as? String == "encrypted", let ciphertext = requiredString(content["c"]),
          let decrypted = decryptSessionPayload(ciphertext, contentKey),
          let data = decrypted.data(using: .utf8) else { return nil }
    return try? JSONSerialization.jsonObject(with: data) as? [String: Any]
  }

  static func openMetadataTitle(session: [String: Any], contentKey: String,
                                decryptSessionPayload: DecryptSessionPayload) -> String? {
    guard exactInteger(session["metadataLayoutVersion"]) == 1,
          let stored = requiredString(session["metadata"]) else { return nil }
    let serialized: String
    if contentKey.isEmpty {
      serialized = stored
    } else {
      guard let opened = decryptSessionPayload(stored, contentKey) else { return nil }
      serialized = opened
    }
    guard let data = serialized.data(using: .utf8),
          let metadata = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          exactInteger(metadata["v"]) == 1,
          let summary = metadata["summary"] as? [String: Any],
          let raw = summary["text"] as? String else { return nil }
    let title = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    return title.isEmpty ? nil : title
  }

  private static func productionOpenSessionDataKey(_ envelope: String, _ legacyEnvelopeKey: String?, selfWrappingKey: String? = nil) -> String? {
    #if canImport(Clibsodium)
    return HappierCryptoWorkerSessionCrypto.openSessionDataKey(
      envelopeBase64: envelope, recipientSecretKeyOrSeedBase64: legacyEnvelopeKey, selfWrappingKeyBase64: selfWrappingKey)
    #else
    return nil
    #endif
  }

  private static func productionDecryptSessionPayload(_ ciphertext: String, _ contentKey: String) -> String? {
    #if canImport(Clibsodium)
    return HappierCryptoWorkerSessionCrypto.decryptSessionPayload(
      ciphertextBase64: ciphertext, sessionDataKeyBase64: contentKey)
    #else
    return nil
    #endif
  }

  private static let redirectRejector = RejectRedirects()

  /// Shared ephemeral session with no disk cache, no cookie store, and redirects
  /// disabled so sequential enrichment requests reuse the existing TLS connection.
  private static let ephemeralSession: URLSession = {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.urlCache = nil
    configuration.httpCookieStorage = nil
    return URLSession(configuration: configuration, delegate: redirectRejector, delegateQueue: nil)
  }()

  private static func requestJSON(url: URL, token: String?, machineStoredContent: Bool = false,
                                  includeTeamAuthenticationRefusal: Bool = false,
                                  completion: @escaping ([String: Any]?) -> Void) {
    var request = URLRequest(url: url, timeoutInterval: 2.5)
    if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    if machineStoredContent { request.setValue("2", forHTTPHeaderField: "x-happier-account-stored-content-protocol") }
    ephemeralSession.dataTask(with: request) { data, response, _ in
      guard let status = (response as? HTTPURLResponse)?.statusCode,
            status == 200 || (includeTeamAuthenticationRefusal && status == 403),
            let data, let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            status == 200 || root["error"] as? String == "team_authentication_required" else {
        completion(nil)
        return
      }
      completion(root)
    }.resume()
  }

  private static func exactBoolean(_ value: Any?) -> Bool? {
    guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { return nil }
    return number.boolValue
  }

  private static func exactInteger(_ value: Any?) -> Int? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
    let raw = number.doubleValue
    guard raw.isFinite, raw.rounded() == raw, raw >= 0, raw <= Double(Int.max) else { return nil }
    return number.intValue
  }

  private static func exactSequence(_ value: Any?) -> Int64? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
    let raw = number.doubleValue
    guard raw.isFinite, raw.rounded() == raw, raw > 0, raw <= Double(Int64.max) else { return nil }
    return number.int64Value
  }

  private static func requiredString(_ value: Any?) -> String? {
    guard let value = value as? String, !value.isEmpty,
          value.trimmingCharacters(in: .whitespacesAndNewlines) == value else { return nil }
    return value
  }

  private static func exactKeys(_ value: [String: Any], _ keys: Set<String>) -> Bool {
    Set(value.keys) == keys
  }

  private static func previewText(_ content: Any?) -> String? {
    if let block = content as? [String: Any], block["type"] as? String == "text" { return block["text"] as? String }
    if let blocks = content as? [[String: Any]] {
      return blocks.first { $0["type"] as? String == "text" }?["text"] as? String
    }
    return nil
  }
}
