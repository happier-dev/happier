import CryptoKit
import Foundation

@main struct ContentCodecTests {
  static func fromHex(_ hex: String) -> Data {
    var output = Data()
    var index = hex.startIndex
    while index < hex.endIndex {
      let next = hex.index(index, offsetBy: 2)
      output.append(UInt8(hex[index..<next], radix: 16)!)
      index = next
    }
    return output
  }

  static func main() throws {
    let fixture = try JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))) as! [String: Any]
    let key = fixture["keyBase64"] as! String
    for vector in fixture["vectors"] as! [[String: Any]] {
      let ciphertext = vector["ciphertextBase64"] as! String
      let opened = vector["variant"] as! String == "dataKey"
        ? HappierCryptoWorkerAesGcm.decryptAesGcmJsonBatch([["encryptedPayloadBase64": ciphertext, "keyBase64": key]])[0]
        : HappierCryptoWorkerSecretbox.decryptSecretboxJsonBatch([["ciphertextBase64": ciphertext, "keyBase64": key]])[0]
      precondition(opened == vector["serializedJson"] as? String, "native fixture failed: \(vector["name"]!)")
      if vector["variant"] as! String == "dataKey" {
        let notification = HappierCryptoWorkerSessionCrypto.decryptSessionPayload(ciphertextBase64: ciphertext, sessionDataKeyBase64: key)
        let value = notification.flatMap { $0.data(using: .utf8) }.flatMap { try? JSONSerialization.jsonObject(with: $0) }
        precondition((value as? NSDictionary) == (vector["value"] as? NSDictionary), "notification facade failed: \(vector["name"]!)")
      }
      let json = (vector["serializedJson"] as! String).data(using: .utf8)!
      let encoded = HappierCryptoWorkerAesGcm.encryptAesGcmContentBatch([[
        "jsonBase64": json.base64EncodedString(), "keyBase64": key,
        "nonceBase64": Data(repeating: 9, count: 12).base64EncodedString(),
      ]])[0]!
      precondition(HappierCryptoWorkerAesGcm.decryptAesGcmJsonBatch([[
        "encryptedPayloadBase64": encoded, "keyBase64": key,
      ]])[0] == opened, "native byte AES round trip failed")
      var tampered = Data(base64Encoded: encoded)!
      tampered[tampered.count - 1] ^= 1
      precondition(HappierCryptoWorkerAesGcm.decryptAesGcmJsonBatch([[
        "encryptedPayloadBase64": tampered.base64EncodedString(), "keyBase64": key,
      ]])[0] == nil, "modified ciphertext opened")
      precondition(HappierCryptoWorkerAesGcm.openAesGcmContentBatch([["encryptedPayloadBase64": tampered.base64EncodedString(), "keyBase64": key]])[0]["status"] == "authentication_failed", "tampered ciphertext classification failed")
    }
    // Independent HMAC-SHA-512 and libsodium secretbox vector shared with Protocol's Machine test.
    let selfEnvelope = Data(base64Encoded: "AQABAgMEBQYHCAkKCwwNDg8QERITFBUWF9GzDUD9MiyQXWFTBJk8UtRxKqIEmEahlSGk8mN9j3fwH6E8Qbv5OY1oYSErzY80vA==")!
    let selfKey = "fasQCClpeVhSw8rXibFqpZCcmzclNCXlBqdJcsC3eeY="
    let expectedDataKey = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8="
    for (envelope, expected) in [(selfEnvelope, expectedDataKey), (Data(selfEnvelope.dropLast()), nil), (Data([2]) + selfEnvelope.dropFirst(), nil)] {
      precondition(HappierCryptoWorkerDataKeyEnvelope.decryptDataKeyEnvelopeV1Batch(
        [envelope.base64EncodedString()], material: ["selfWrappingKeyBase64": selfKey]
      )[0] == expected, "native SELF suite or fixed-length check failed")
    }
    let xWing = try JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[3]))) as! [String: Any]
    let kemVectors = xWing["kem"] as! [[String: String]]
    for vector in xWing["fixedEnvelopes"] as! [[String: Any]] {
      let kem = kemVectors[vector["kemVector"] as! Int]
      let body = fromHex(kem["ct"]! + (vector["secretbox"] as! String))
      let expected = fromHex(vector["dataKey"] as! String).base64EncodedString()
      let seed = fromHex(kem["seed"]!).base64EncodedString()
      let wrongSeed = fromHex(kemVectors[1]["seed"]!).base64EncodedString()
      let purpose = vector["purpose"] as! String
      let encoded = body.base64EncodedString()
      let rejected = [Data(body.dropLast()), body + Data([0]), Data([1]) + body]
        .map { $0.base64EncodedString() }
      let batch = HappierCryptoWorkerOtherDataKeyEnvelope.openBatch(
        [encoded] + rejected, material: ["otherRecipientSeedBase64": seed, "otherPurpose": purpose]
      )
      precondition(batch == [expected, nil, nil, nil], "native OTHER fixed envelope vector failed")
      for material in [
        ["otherRecipientSeedBase64": wrongSeed, "otherPurpose": purpose],
        ["otherRecipientSeedBase64": seed, "otherPurpose": "artifact"],
      ] {
        precondition(HappierCryptoWorkerOtherDataKeyEnvelope.openBatch(
          [encoded], material: material
        ) == [nil], "OTHER opened with the wrong recipient or purpose")
      }
    }
    for vector in xWing["contextualEnvelopes"] as! [[String: Any]] {
      let kem = kemVectors[vector["kemVector"] as! Int]
      let body = fromHex(kem["ct"]! + (vector["secretbox"] as! String))
      let plaintext = fromHex(vector["plaintext"] as! String)
      let context = Data((vector["contextUtf8"] as! String).utf8)
      let material = ["otherRecipientSeedBase64": fromHex(kem["seed"]!).base64EncodedString(),
                      "otherRecipientPublicKeyBase64": fromHex(kem["pk"]!).base64EncodedString(),
                      "otherPurpose": vector["purpose"] as! String]
      let encoded = body.base64EncodedString()
      let opened = HappierCryptoWorkerOtherDataKeyEnvelope.openBox(encoded, material: material,
        contextBase64: context.base64EncodedString(), plaintextBytes: plaintext.count)
      precondition(opened == plaintext.base64EncodedString(), "native contextual X-Wing vector failed")
      for wrongContext in [Data(), context + Data([0])] {
        precondition(HappierCryptoWorkerOtherDataKeyEnvelope.openBox(encoded, material: material,
          contextBase64: wrongContext.base64EncodedString(), plaintextBytes: plaintext.count) == nil,
          "X-Wing opened with the wrong context")
      }
      precondition(HappierCryptoWorkerOtherDataKeyEnvelope.openBox(encoded, material: material,
        contextBase64: context.base64EncodedString(), plaintextBytes: plaintext.count + 1) == nil)
      var wrongRecipient = material
      wrongRecipient["otherRecipientPublicKeyBase64"] = "AA=="
      precondition(HappierCryptoWorkerOtherDataKeyEnvelope.openBox(encoded, material: wrongRecipient,
        contextBase64: context.base64EncodedString(), plaintextBytes: plaintext.count) == nil)
    }
    let keyBytes = Data(base64Encoded: key)!
    let nonceBytes = Data(repeating: 7, count: 12)
    for invalidFrame in [Data([2]), Data([1, 1, 2, 3]), Data([0, 0xff])] {
      let sealed = try AES.GCM.seal(invalidFrame, using: SymmetricKey(data: keyBytes), nonce: AES.GCM.Nonce(data: nonceBytes))
      let bundle = Data([1]) + nonceBytes + sealed.ciphertext + sealed.tag
      let result = HappierCryptoWorkerAesGcm.openAesGcmContentBatch([["encryptedPayloadBase64": bundle.base64EncodedString(), "keyBase64": key]])[0]
      precondition(result["status"] == "invalid_payload", "authenticated malformed frame reported as wrong key")
    }
    let small = Data("1".utf8)
    precondition(HappierCryptoWorkerContentCodec.encode(small)?.first == 0, "small content grew through gzip")
    let large = Data(String(repeating: "repeated content ", count: 200).utf8)
    precondition(HappierCryptoWorkerContentCodec.encode(large)?.first == 1, "compressible content stayed raw")
    precondition(HappierCryptoWorkerContentCodec.decode(Data([2])) == nil, "unknown codec admitted")
    precondition(HappierCryptoWorkerContentCodec.decode(Data([1, 1, 2, 3])) == nil, "malformed gzip admitted")
    let bounds = try JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[2]))) as! [String: Any]
    precondition(bounds["maxDecodedBytes"] as? Int == HappierCryptoWorkerContentCodec.maxDecodedBytes, "native ceiling diverged from Protocol")
    for vector in bounds["vectors"] as! [[String: Any]] {
      let frame = Data(base64Encoded: vector["frameBase64"] as! String)!
      let decoded = HappierCryptoWorkerContentCodec.decode(frame)
      if vector["expectedStatus"] as! String == "authenticated" {
        precondition(decoded?.count == vector["decodedBytes"] as? Int, "valid near-bound content rejected")
      } else {
        precondition(decoded == nil, "gzip expanded beyond Protocol ingress ceiling")
      }
    }
    print("native content fixtures and byte AES round trips passed")
  }
}
