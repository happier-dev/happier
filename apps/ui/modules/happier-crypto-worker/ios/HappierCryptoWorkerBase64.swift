import Foundation

enum HappierCryptoWorkerBase64 {
  static func decode(_ value: String?) -> Data? {
    guard let value else {
      return nil
    }
    if isCanonicalBase64(value) {
      return Data(base64Encoded: value)
    }
    return Data(base64Encoded: normalize(value))
  }

  private static func isCanonicalBase64(_ value: String) -> Bool {
    let utf8 = value.utf8
    let count = utf8.count
    if count == 0 {
      return true
    }
    if (count & 3) != 0 {
      return false
    }
    if let result = utf8.withContiguousStorageIfAvailable({ buffer -> Bool in
      let bodyEnd = count - 2
      for idx in 0..<bodyEnd {
        if !isBase64Byte(buffer[idx]) {
          return false
        }
      }
      let secondLast = buffer[count - 2]
      let last = buffer[count - 1]
      if last == 61 {
        return secondLast == 61 || isBase64Byte(secondLast)
      }
      return isBase64Byte(secondLast) && isBase64Byte(last)
    }) {
      return result
    }
    var idx = 0
    let bodyEnd = count - 2
    var secondLast: UInt8 = 0
    var last: UInt8 = 0
    for byte in utf8 {
      if idx < bodyEnd {
        if !isBase64Byte(byte) {
          return false
        }
      } else if idx == bodyEnd {
        secondLast = byte
      } else {
        last = byte
      }
      idx += 1
    }
    if last == 61 {
      return secondLast == 61 || isBase64Byte(secondLast)
    }
    return isBase64Byte(secondLast) && isBase64Byte(last)
  }

  private static func normalize(_ value: String) -> String {
    var bytes: [UInt8] = []
    bytes.reserveCapacity(value.utf8.count)

    for byte in value.utf8 where isBase64Byte(byte) {
      bytes.append(byte)
    }

    if bytes.count % 4 == 1 {
      bytes.removeLast()
    }

    let padding = bytes.count % 4
    if padding != 0 {
      bytes.append(contentsOf: Array(repeating: 61, count: 4 - padding))
    }

    return String(decoding: bytes, as: UTF8.self)
  }

  private static func isBase64Byte(_ byte: UInt8) -> Bool {
    (byte >= 65 && byte <= 90) ||
      (byte >= 97 && byte <= 122) ||
      (byte >= 48 && byte <= 57) ||
      byte == 43 ||
      byte == 47
  }
}
