import CryptoKit
import Foundation
import zlib

// This is the native adapter for Protocol's contentByteCodec frame. Keeping it
// beside the byte cipher also lets the notification extension use the same path.
enum HappierCryptoWorkerContentCodec {
  // Protocol CONTENT_VALUE_MAX_DECODED_BYTES projection; shared fixtures verify parity.
  static let maxDecodedBytes = 100 * 1024 * 1024
  static func encode(_ json: Data) -> Data? {
    guard let compressed = gzip(json[...], encode: true) else { return nil }
    let useCompressed = compressed.count < json.count
    let body = useCompressed ? compressed : json
    var frame = Data(capacity: 1 + body.count)
    frame.append(useCompressed ? 1 : 0)
    frame.append(body)
    return frame
  }

  static func decode(_ frame: Data) -> Data? {
    guard let encoding = frame.first else { return nil }
    switch encoding {
    case 0: return frame.count - 1 <= maxDecodedBytes ? Data(frame.dropFirst()) : nil
    case 1: return gzip(frame.dropFirst(), encode: false)
    default: return nil
    }
  }

  static func decodeLegacy(_ bytes: Data) -> Data? {
    bytes.first == 0 || bytes.first == 1 ? decode(bytes) : bytes
  }

  private static func gzip(_ input: Data.SubSequence, encode: Bool) -> Data? {
    var stream = z_stream()
    let initialized = encode
      ? deflateInit2_(&stream, Z_DEFAULT_COMPRESSION, Z_DEFLATED, MAX_WBITS + 16, 8, Z_DEFAULT_STRATEGY, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size))
      : inflateInit2_(&stream, MAX_WBITS + 16, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size))
    guard initialized == Z_OK else { return nil }
    defer { if encode { deflateEnd(&stream) } else { inflateEnd(&stream) } }
    return input.withUnsafeBytes { bytes -> Data? in
      stream.next_in = UnsafeMutablePointer(mutating: bytes.bindMemory(to: Bytef.self).baseAddress)
      stream.avail_in = uInt(input.count)
      let chunkSize = encode ? min(32 * 1024, max(256, input.count + 64)) : 32 * 1024
      var output = Data(capacity: encode ? min(32 * 1024, input.count + 32) : min(32 * 1024, max(256, input.count * 4)))
      return withUnsafeTemporaryAllocation(of: Bytef.self, capacity: chunkSize) { buffer -> Data? in
        let base = buffer.baseAddress
        while true {
          stream.next_out = base
          stream.avail_out = uInt(chunkSize)
          let status = encode ? deflate(&stream, Z_FINISH) : inflate(&stream, Z_NO_FLUSH)
          let produced = chunkSize - Int(stream.avail_out)
          if !encode && produced > maxDecodedBytes - output.count { return nil }
          if produced > 0, let base {
            output.append(base, count: produced)
          }
          if status == Z_STREAM_END { return stream.avail_in == 0 ? output : nil }
          guard status == Z_OK, produced > 0 else { return nil }
        }
      }
    }
  }
}

enum HappierCryptoWorkerAesGcm {
  private static let keyBytes = 32
  private static let nonceBytes = 12
  private static let tagBytes = 16

  static func encodeContentValueBase64(_ jsonBase64: String) -> String? {
    guard let json = HappierCryptoWorkerBase64.decode(jsonBase64),
          let frame = HappierCryptoWorkerContentCodec.encode(json) else { return nil }
    return frame.base64EncodedString()
  }

  static func encryptAesGcmContentBatch(_ items: [[String: String]]) -> [String?] {
    items.map { item in
      guard let json = HappierCryptoWorkerBase64.decode(item["jsonBase64"] ?? ""),
            let key = HappierCryptoWorkerBase64.decode(item["keyBase64"] ?? ""), key.count == keyBytes,
            let nonce = HappierCryptoWorkerBase64.decode(item["nonceBase64"] ?? ""), nonce.count == nonceBytes,
            let frame = HappierCryptoWorkerContentCodec.encode(json) else { return nil }
      do {
        let sealed = try AES.GCM.seal(frame, using: SymmetricKey(data: key), nonce: AES.GCM.Nonce(data: nonce))
        var result = Data(capacity: 1 + nonce.count + sealed.ciphertext.count + sealed.tag.count)
        result.append(1)
        result.append(nonce)
        result.append(sealed.ciphertext)
        result.append(sealed.tag)
        return result.base64EncodedString()
      } catch { return nil }
    }
  }

  static func decryptAesGcmJsonBatch(_ items: [[String: String]]) -> [String?] {
    openAesGcmContentBatch(items).map { $0["serializedJson"] }
  }

  static func openAesGcmContentBatch(_ items: [[String: String]]) -> [[String: String]] {
    items.map { item in
      guard let payload = HappierCryptoWorkerBase64.decode(item["encryptedPayloadBase64"] ?? ""),
            let key = HappierCryptoWorkerBase64.decode(item["keyBase64"] ?? ""),
            key.count == keyBytes, payload.count >= 1 + nonceBytes + tagBytes,
            payload.first == 0 || payload.first == 1 else { return ["status": "unsupported"] }
      guard let opened = openCombined(payload.dropFirst(), key: key) else {
        return ["status": "authentication_failed"]
      }
      let json = payload.first == 1 ? HappierCryptoWorkerContentCodec.decode(opened) : opened
      guard let bytes = json, let serializedJson = String(data: bytes, encoding: .utf8) else {
        return ["status": "invalid_payload"]
      }
      return ["status": "authenticated", "serializedJson": serializedJson]
    }
  }

  static func openCombined(_ payload: Data, key: Data, aad: Data = Data()) -> Data? {
    guard key.count == keyBytes, payload.count >= nonceBytes + tagBytes else { return nil }
    do {
      let sealedBox = try AES.GCM.SealedBox(combined: payload)
      return try AES.GCM.open(sealedBox, using: SymmetricKey(data: key), authenticating: aad)
    } catch {
      return nil
    }
  }
}
