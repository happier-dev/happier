import Foundation

/// Public, React-free access to the same Session cryptography used by the
/// native batch worker. Native extensions can compose these primitives without
/// copying the envelope or payload algorithms into another owner.
public enum HappierCryptoWorkerSessionCrypto {

  public static func openAuthenticatedPayload(ciphertextBase64: String, dataKeyBase64: String, aad: Data) -> Data? {
    guard let ciphertext = HappierCryptoWorkerBase64.decode(ciphertextBase64),
          var key = HappierCryptoWorkerBase64.decode(dataKeyBase64) else { return nil }
    defer { key.resetBytes(in: 0..<key.count) }
    return HappierCryptoWorkerAesGcm.openCombined(ciphertext, key: key, aad: aad)
  }

  public static func openSessionDataKey(
    envelopeBase64: String,
    recipientSecretKeyOrSeedBase64: String?,
    selfWrappingKeyBase64: String? = nil
  ) -> String? {
    var material: [String: String] = [:]
    if let recipientSecretKeyOrSeedBase64 { material["recipientSecretKeyOrSeedBase64"] = recipientSecretKeyOrSeedBase64 }
    if let selfWrappingKeyBase64 { material["selfWrappingKeyBase64"] = selfWrappingKeyBase64 }
    return HappierCryptoWorkerDataKeyEnvelope.decryptDataKeyEnvelopeV1Batch([envelopeBase64], material: material).first ?? nil
  }

  public static func decryptSessionPayload(
    ciphertextBase64: String,
    sessionDataKeyBase64: String
  ) -> String? {
    guard let serialized = HappierCryptoWorkerAesGcm.decryptAesGcmJsonBatch([[
      "encryptedPayloadBase64": ciphertextBase64,
      "keyBase64": sessionDataKeyBase64,
    ]]).first ?? nil,
      let data = serialized.data(using: .utf8),
      let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
    guard object["__happierSerializedJsonValueV1"] as? Bool == true else { return serialized }
    guard object["type"] as? String == "json", let value = object["value"] as? [String: Any],
          let json = try? JSONSerialization.data(withJSONObject: value) else { return nil }
    return String(data: json, encoding: .utf8)
  }

  public static func decryptMachinePayload(ciphertextBase64: String, machineDataKeyBase64: String) -> String? {
    decryptSessionPayload(ciphertextBase64: ciphertextBase64, sessionDataKeyBase64: machineDataKeyBase64)
  }
}
