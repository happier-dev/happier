import Foundation
import CoreFoundation

struct ActivityPreparedHomeContext: Equatable {
  let serverId: String
  let apiEndpoint: URL
  let accountId: String
  let token: String
  let encryptionMode: String
  let sessionLegacyEnvelopeKey: String?
  let settingsVersion: Int
  let accountEncryptionVersion: Int
  let registrationId: String
  let pushToken: String
  let previewCeiling: String
  let sessionSelfWrappingKey: String?
  var accountNoticeSelfWrappingKey: String? = nil
  var homeServerIdentityId: String? = nil
  var remoteAlertsAllowed: Bool? = nil
  var machineOfflineNames: [String: String]? = nil
}

enum ActivityPreparedContext {
  static let fileName = "happier-activity-alert-context-v1.json"

  static func parse(_ data: Data) -> [ActivityPreparedHomeContext]? {
    guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          exactKeys(root, ["v", "homes"]), exactInteger(root["v"]) == 2,
          let rows = root["homes"] as? [[String: Any]], !rows.isEmpty else { return nil }
    var seen = Set<String>()
    var homes: [ActivityPreparedHomeContext] = []
    for row in rows {
      let optional = Set(["homeServerIdentityId", "remoteAlertsAllowed", "machineOfflineNames"])
      guard Set(row.keys).subtracting(optional) == ["v", "serverId", "apiEndpoint", "accountId", "credential",
              "settingsVersion", "accountEncryptionVersion", "registrationId", "pushToken", "previewCeiling"],
            exactInteger(row["v"]) == 2,
            let serverId = requiredString(row["serverId"]),
            let endpointText = requiredString(row["apiEndpoint"]),
            let endpoint = URL(string: endpointText), ["http", "https"].contains(endpoint.scheme?.lowercased() ?? ""),
            let accountId = requiredString(row["accountId"]),
            let credential = row["credential"] as? [String: Any],
            let token = requiredString(credential["token"]),
            let encryptionMode = requiredString(credential["encryptionMode"]),
            let settingsVersion = exactInteger(row["settingsVersion"]), settingsVersion >= 0,
            let accountEncryptionVersion = exactInteger(row["accountEncryptionVersion"]), accountEncryptionVersion >= 0,
            let registrationId = requiredString(row["registrationId"]),
            let pushToken = requiredString(row["pushToken"]),
            let previewCeiling = requiredString(row["previewCeiling"]),
            ["status_only", "title_only", "include_preview"].contains(previewCeiling) else { return nil }
      let homeServerIdentityId = requiredString(row["homeServerIdentityId"])
      let remoteAlertsAllowed = row["remoteAlertsAllowed"] as? NSNumber
      guard row["homeServerIdentityId"] == nil || homeServerIdentityId != nil,
            row["remoteAlertsAllowed"] == nil || remoteAlertsAllowed.map({ CFGetTypeID($0) == CFBooleanGetTypeID() }) == true else { return nil }
      let sessionLegacyEnvelopeKey: String?
      var sessionSelfWrappingKey: String?
      var accountNoticeSelfWrappingKey: String?
      if encryptionMode == "plain" {
        guard exactKeys(credential, ["token", "encryptionMode"]) else { return nil }
        sessionLegacyEnvelopeKey = nil
      } else if encryptionMode == "legacy_e2ee" || encryptionMode == "e2ee" {
        var keys: Set<String> = ["token", "encryptionMode"]
        if credential["sessionLegacyEnvelopeKey"] != nil {
          keys.insert("sessionLegacyEnvelopeKey")
          guard let text = requiredString(credential["sessionLegacyEnvelopeKey"]) else { return nil }
          sessionLegacyEnvelopeKey = text
        } else {
          sessionLegacyEnvelopeKey = nil
        }
        if credential["sessionSelfWrappingKey"] != nil {
          keys.insert("sessionSelfWrappingKey")
          guard let text = requiredString(credential["sessionSelfWrappingKey"]),
                let bytes = Data(base64Encoded: text), bytes.count == 32, bytes.base64EncodedString() == text else { return nil }
          sessionSelfWrappingKey = text
        }
        if credential["accountNoticeSelfWrappingKey"] != nil {
          keys.insert("accountNoticeSelfWrappingKey")
          guard let text = requiredString(credential["accountNoticeSelfWrappingKey"]),
                let bytes = Data(base64Encoded: text), bytes.count == 32, bytes.base64EncodedString() == text else { return nil }
          accountNoticeSelfWrappingKey = text
        }
        guard exactKeys(credential, keys) else { return nil }
        if sessionLegacyEnvelopeKey != nil || sessionSelfWrappingKey != nil {
          guard remoteAlertsAllowed?.boolValue == true else { return nil }
        }
      } else { return nil }
      var machineOfflineNames: [String: String]?
      if let rawNames = row["machineOfflineNames"] {
        guard remoteAlertsAllowed?.boolValue == true, let names = rawNames as? [String: String],
              names.allSatisfy({ requiredString($0.key) != nil && requiredString($0.value) != nil }) else { return nil }
        machineOfflineNames = names
      }
      let identity = serverId + "\u{0}" + accountId
      guard seen.insert(identity).inserted else { return nil }
      homes.append(ActivityPreparedHomeContext(serverId: serverId, apiEndpoint: endpoint, accountId: accountId,
        token: token, encryptionMode: encryptionMode, sessionLegacyEnvelopeKey: sessionLegacyEnvelopeKey, settingsVersion: settingsVersion,
        accountEncryptionVersion: accountEncryptionVersion,
        registrationId: registrationId, pushToken: pushToken, previewCeiling: previewCeiling,
        sessionSelfWrappingKey: sessionSelfWrappingKey, accountNoticeSelfWrappingKey: accountNoticeSelfWrappingKey,
        homeServerIdentityId: homeServerIdentityId, remoteAlertsAllowed: remoteAlertsAllowed?.boolValue,
        machineOfflineNames: machineOfflineNames))
    }
    return homes
  }

  static func load(root: URL) -> [ActivityPreparedHomeContext]? {
    guard let data = try? Data(contentsOf: root.appendingPathComponent(fileName), options: [.mappedIfSafe]) else { return nil }
    return parse(data)
  }

  static func home(root: URL, serverId: String, accountId: String) -> ActivityPreparedHomeContext? {
    load(root: root)?.first { $0.serverId == serverId && $0.accountId == accountId && $0.remoteAlertsAllowed != false }
  }

  static func protectedPushHome(root: URL, homeServerIdentityId: String, accountId: String, registrationId: String) -> ActivityPreparedHomeContext? {
    guard let matches = load(root: root)?.filter({
      $0.homeServerIdentityId == homeServerIdentityId && $0.accountId == accountId && $0.registrationId == registrationId
    }), matches.count == 1 else { return nil }
    return matches.first
  }

  static func write(_ serialized: String, root: URL) throws -> Bool {
    guard let data = serialized.data(using: .utf8), let incoming = parse(data), incoming.count == 1,
          let prepared = incoming.first else { return false }
    let destination = root.appendingPathComponent(fileName)
    let existingData = try? Data(contentsOf: destination, options: [.mappedIfSafe])
    var homes = existingData.flatMap(parse) ?? []
    homes.removeAll { $0.serverId == prepared.serverId && $0.accountId == prepared.accountId }
    homes.append(prepared)
    homes.sort { ($0.serverId, $0.accountId) < ($1.serverId, $1.accountId) }
    let encoded = try encodeHomes(homes)
    if existingData == encoded { return true }
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    try saveEncoded(encoded, to: destination)
    return true
  }

  static func remove(root: URL, serverId: String, accountId: String?, registrationId: String?) throws -> Bool {
    let destination = root.appendingPathComponent(fileName)
    guard var homes = load(root: root) else {
      if FileManager.default.fileExists(atPath: destination.path) { try FileManager.default.removeItem(at: destination) }
      return true
    }
    let beforeCount = homes.count
    homes.removeAll { home in
      guard home.serverId == serverId else { return false }
      if let accountId, home.accountId != accountId { return false }
      if let registrationId, home.registrationId != registrationId { return false }
      return true
    }
    if homes.count == beforeCount { return true }
    if homes.isEmpty {
      if FileManager.default.fileExists(atPath: destination.path) { try FileManager.default.removeItem(at: destination) }
      return true
    }
    try saveEncoded(try encodeHomes(homes), to: destination)
    return true
  }

  static func remove(root: URL) throws {
    let url = root.appendingPathComponent(fileName)
    if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
  }

  private static func encodeHomes(_ homes: [ActivityPreparedHomeContext]) throws -> Data {
    try JSONSerialization.data(withJSONObject: ["v": 2, "homes": homes.map(jsonObject)], options: [.sortedKeys])
  }

  private static func saveEncoded(_ encoded: Data, to destination: URL) throws {
    var file = destination
    try encoded.write(to: file, options: [.atomic, .completeFileProtectionUnlessOpen])
    // Atomic replacement can reset backup metadata, so mark the new file after each save.
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    do {
      try file.setResourceValues(values)
    } catch {
      try FileManager.default.removeItem(at: file)
      throw error
    }
  }

  private static func jsonObject(_ home: ActivityPreparedHomeContext) -> [String: Any] {
    var row: [String: Any] = [
      "v": 2,
      "serverId": home.serverId,
      "apiEndpoint": home.apiEndpoint.absoluteString,
      "accountId": home.accountId,
      "credential": credentialObject(home),
      "settingsVersion": home.settingsVersion,
      "accountEncryptionVersion": home.accountEncryptionVersion,
      "registrationId": home.registrationId,
      "pushToken": home.pushToken,
      "previewCeiling": home.previewCeiling,
    ]
    row["homeServerIdentityId"] = home.homeServerIdentityId
    row["remoteAlertsAllowed"] = home.remoteAlertsAllowed
    row["machineOfflineNames"] = home.machineOfflineNames
    return row
  }

  private static func credentialObject(_ home: ActivityPreparedHomeContext) -> [String: Any] {
    var credential: [String: Any] = ["token": home.token, "encryptionMode": home.encryptionMode]
    if let sessionLegacyEnvelopeKey = home.sessionLegacyEnvelopeKey { credential["sessionLegacyEnvelopeKey"] = sessionLegacyEnvelopeKey }
    if let sessionSelfWrappingKey = home.sessionSelfWrappingKey { credential["sessionSelfWrappingKey"] = sessionSelfWrappingKey }
    credential["accountNoticeSelfWrappingKey"] = home.accountNoticeSelfWrappingKey
    return credential
  }

  private static func requiredString(_ value: Any?) -> String? {
    guard let value = value as? String, !value.isEmpty,
          value.trimmingCharacters(in: .whitespacesAndNewlines) == value else { return nil }
    return value
  }

  private static func exactInteger(_ value: Any?) -> Int? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
    let value = number.doubleValue
    guard value.isFinite, value.rounded() == value, value >= 0, value <= Double(Int.max) else { return nil }
    return Int(value)
  }

  private static func exactKeys(_ value: [String: Any], _ keys: Set<String>) -> Bool {
    Set(value.keys) == keys
  }
}
