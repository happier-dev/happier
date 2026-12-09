import CryptoKit
import Foundation
import zlib

// This is the native adapter for Protocol's contentByteCodec frame. Keeping it
// beside the byte cipher also lets the notification extension use the same path.
enum HappierCryptoWorkerContentCodec {
  // Protocol CONTENT_VALUE_MAX_DECODED_BYTES projection; shared fixtures verify parity.
  static let maxDecodedBytes = 100 * 1024 * 1024

  final class BatchInflater {
    private var stream = z_stream()
    private var initialized = false
    private var chunkBuffer: UnsafeMutableBufferPointer<Bytef>?

    deinit {
      if initialized {
        inflateEnd(&stream)
      }
      chunkBuffer?.deallocate()
    }

    func gunzip(_ input: Data.SubSequence) -> Data? {
      if !initialized {
        let status = inflateInit2_(&stream, MAX_WBITS + 16, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size))
        guard status == Z_OK else { return nil }
        initialized = true
      } else if inflateReset(&stream) != Z_OK {
        inflateEnd(&stream)
        initialized = false
        let status = inflateInit2_(&stream, MAX_WBITS + 16, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size))
        guard status == Z_OK else { return nil }
        initialized = true
      }

      let chunkSize = 32 * 1024
      let buffer: UnsafeMutableBufferPointer<Bytef>
      if let existing = chunkBuffer {
        buffer = existing
      } else {
        let allocated = UnsafeMutableBufferPointer<Bytef>.allocate(capacity: chunkSize)
        chunkBuffer = allocated
        buffer = allocated
      }
      guard let base = buffer.baseAddress else { return nil }

      return input.withUnsafeBytes { bytes -> Data? in
        stream.next_in = UnsafeMutablePointer(mutating: bytes.bindMemory(to: Bytef.self).baseAddress)
        stream.avail_in = uInt(input.count)
        var output = Data(capacity: min(chunkSize, max(256, input.count * 4)))
        while true {
          stream.next_out = base
          stream.avail_out = uInt(chunkSize)
          let status = inflate(&stream, Z_NO_FLUSH)
          let produced = chunkSize - Int(stream.avail_out)
          if produced > maxDecodedBytes - output.count { return nil }
          if produced > 0 {
            output.append(base, count: produced)
          }
          if status == Z_STREAM_END { return stream.avail_in == 0 ? output : nil }
          guard status == Z_OK, produced > 0 else { return nil }
        }
      }
    }
  }

  final class BatchDeflater {
    private var stream = z_stream()
    private var initialized = false
    private var chunkBuffer: UnsafeMutableBufferPointer<Bytef>?

    deinit {
      if initialized {
        deflateEnd(&stream)
      }
      chunkBuffer?.deallocate()
    }

    func gzip(_ input: Data.SubSequence) -> Data? {
      if !initialized {
        let status = deflateInit2_(&stream, Z_DEFAULT_COMPRESSION, Z_DEFLATED, MAX_WBITS + 16, 8, Z_DEFAULT_STRATEGY, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size))
        guard status == Z_OK else { return nil }
        initialized = true
      } else if deflateReset(&stream) != Z_OK {
        deflateEnd(&stream)
        initialized = false
        let status = deflateInit2_(&stream, Z_DEFAULT_COMPRESSION, Z_DEFLATED, MAX_WBITS + 16, 8, Z_DEFAULT_STRATEGY, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size))
        guard status == Z_OK else { return nil }
        initialized = true
      }

      let chunkSize = 32 * 1024
      let buffer: UnsafeMutableBufferPointer<Bytef>
      if let existing = chunkBuffer {
        buffer = existing
      } else {
        let allocated = UnsafeMutableBufferPointer<Bytef>.allocate(capacity: chunkSize)
        chunkBuffer = allocated
        buffer = allocated
      }
      guard let base = buffer.baseAddress else { return nil }

      return input.withUnsafeBytes { bytes -> Data? in
        stream.next_in = UnsafeMutablePointer(mutating: bytes.bindMemory(to: Bytef.self).baseAddress)
        stream.avail_in = uInt(input.count)
        var output = Data(capacity: min(chunkSize, input.count + 32))
        while true {
          stream.next_out = base
          stream.avail_out = uInt(chunkSize)
          let status = deflate(&stream, Z_FINISH)
          let produced = chunkSize - Int(stream.avail_out)
          if produced > 0 {
            output.append(base, count: produced)
          }
          if status == Z_STREAM_END { return stream.avail_in == 0 ? output : nil }
          guard status == Z_OK, produced > 0 else { return nil }
        }
      }
    }
  }

  static func encode(_ json: Data) -> Data? {
    let deflater = BatchDeflater()
    return encode(json, deflater: deflater)
  }

  static func encode(_ json: Data, deflater: BatchDeflater) -> Data? {
    guard let compressed = deflater.gzip(json[...]) else { return nil }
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
    case 1: return BatchInflater().gunzip(frame.dropFirst())
    default: return nil
    }
  }

  static func decodeToUtf8(_ frame: Data, inflater: inout BatchInflater) -> String? {
    guard let encoding = frame.first else { return nil }
    switch encoding {
    case 0:
      guard frame.count - 1 <= maxDecodedBytes else { return nil }
      return String(data: frame.dropFirst(), encoding: .utf8)
    case 1:
      guard let decompressed = inflater.gunzip(frame.dropFirst()) else { return nil }
      return String(data: decompressed, encoding: .utf8)
    default:
      return nil
    }
  }

  static func decodeLegacy(_ bytes: Data) -> Data? {
    bytes.first == 0 || bytes.first == 1 ? decode(bytes) : bytes
  }

  static func decodeLegacyToUtf8(_ bytes: Data, inflater: inout BatchInflater) -> String? {
    if bytes.first == 0 || bytes.first == 1 {
      return decodeToUtf8(bytes, inflater: &inflater)
    }
    return String(data: bytes, encoding: .utf8)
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
    guard !items.isEmpty else { return [] }
    let deflater = HappierCryptoWorkerContentCodec.BatchDeflater()
    var lastKeyBase64: String?
    var lastSymmetricKey: SymmetricKey?
    return items.map { item in
      guard let json = HappierCryptoWorkerBase64.decode(item["jsonBase64"] ?? ""),
            let keyBase64 = item["keyBase64"],
            let nonce = HappierCryptoWorkerBase64.decode(item["nonceBase64"] ?? ""), nonce.count == nonceBytes else { return nil }
      let symmetricKey: SymmetricKey
      if keyBase64 == lastKeyBase64, let cached = lastSymmetricKey {
        symmetricKey = cached
      } else {
        guard let key = HappierCryptoWorkerBase64.decode(keyBase64), key.count == keyBytes else { return nil }
        let created = SymmetricKey(data: key)
        lastKeyBase64 = keyBase64
        lastSymmetricKey = created
        symmetricKey = created
      }
      guard let frame = HappierCryptoWorkerContentCodec.encode(json, deflater: deflater) else { return nil }
      do {
        let sealed = try AES.GCM.seal(frame, using: symmetricKey, nonce: AES.GCM.Nonce(data: nonce))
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
    guard !items.isEmpty else { return [] }
    var inflater = HappierCryptoWorkerContentCodec.BatchInflater()
    var lastKeyBase64: String?
    var lastSymmetricKey: SymmetricKey?
    return items.map { item in
      guard let payload = HappierCryptoWorkerBase64.decode(item["encryptedPayloadBase64"] ?? ""),
            let keyBase64 = item["keyBase64"],
            payload.count >= 1 + nonceBytes + tagBytes,
            payload.first == 0 || payload.first == 1 else { return ["status": "unsupported"] }
      let symmetricKey: SymmetricKey
      if keyBase64 == lastKeyBase64, let cached = lastSymmetricKey {
        symmetricKey = cached
      } else {
        guard let key = HappierCryptoWorkerBase64.decode(keyBase64), key.count == keyBytes else {
          return ["status": "unsupported"]
        }
        let created = SymmetricKey(data: key)
        lastKeyBase64 = keyBase64
        lastSymmetricKey = created
        symmetricKey = created
      }
      guard let opened = openCombined(payload.dropFirst(), symmetricKey: symmetricKey) else {
        return ["status": "authentication_failed"]
      }
      let serializedJson = payload.first == 1
        ? HappierCryptoWorkerContentCodec.decodeToUtf8(opened, inflater: &inflater)
        : String(data: opened, encoding: .utf8)
      guard let serializedJson else {
        return ["status": "invalid_payload"]
      }
      return ["status": "authenticated", "serializedJson": serializedJson]
    }
  }

  static func openCombined(_ payload: Data, key: Data, aad: Data = Data()) -> Data? {
    guard key.count == keyBytes else { return nil }
    return openCombined(payload[...], symmetricKey: SymmetricKey(data: key), aad: aad)
  }

  private static func openCombined(_ payload: Data.SubSequence, symmetricKey: SymmetricKey, aad: Data = Data()) -> Data? {
    guard payload.count >= nonceBytes + tagBytes else { return nil }
    do {
      let sealedBox = try AES.GCM.SealedBox(combined: payload)
      return try AES.GCM.open(sealedBox, using: symmetricKey, authenticating: aad)
    } catch {
      return nil
    }
  }
}
