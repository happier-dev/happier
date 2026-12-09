import Foundation

final class SileroVadDetector: FrameFedVadDetector {
  private let lock = NSLock()
  private var inner: HappierSherpaSileroVadDetector?
  private var sampleBuffer = [Float]()

  init(modelPath: String, sampleRate: Int32, minSpeechSec: Float, minSilenceSec: Float) throws {
    let d = try HappierSherpaSileroVadDetector(
      modelPath: modelPath,
      sampleRate: sampleRate,
      minSpeechSec: minSpeechSec,
      minSilenceSec: minSilenceSec
    )
    inner = d
  }

  func acceptPcm16(data: Data, sampleRate: Int32, channels: Int32) throws -> FrameFedVadDetection {
    guard sampleRate == 16_000 else {
      throw NSError(domain: "HappierSherpaNative", code: 414, userInfo: [NSLocalizedDescriptionKey: "VAD expects 16000 Hz PCM"])
    }
    guard channels > 0, data.count.isMultiple(of: 2) else {
      throw NSError(domain: "HappierSherpaNative", code: 415, userInfo: [NSLocalizedDescriptionKey: "VAD expects complete PCM16 samples"])
    }

    let channelCount = Int(channels)
    let rawSampleCount = data.count / 2
    guard rawSampleCount >= channelCount else {
      return FrameFedVadDetection(speechDetected: false, speechEnded: false)
    }

    lock.lock()
    defer { lock.unlock() }
    guard let inner else {
      throw NSError(domain: "HappierSherpaNative", code: 416, userInfo: [NSLocalizedDescriptionKey: "VAD detector is closed"])
    }

    let frameCount = rawSampleCount / channelCount
    sampleBuffer.removeAll(keepingCapacity: true)
    if sampleBuffer.capacity < frameCount {
      sampleBuffer.reserveCapacity(frameCount)
    }
    let invScale: Float = 1.0 / (32768.0 * Float(channelCount))
    data.withUnsafeBytes { bytes in
      let raw = bytes.bindMemory(to: UInt8.self)
      var frameIndex = 0
      while frameIndex + channelCount <= rawSampleCount {
        var sum: Int32 = 0
        for channel in 0..<channelCount {
          let byteIndex = (frameIndex + channel) * 2
          let bits = UInt16(raw[byteIndex]) | (UInt16(raw[byteIndex + 1]) << 8)
          sum += Int32(Int16(bitPattern: bits))
        }
        sampleBuffer.append(Float(sum) * invScale)
        frameIndex += channelCount
      }
    }

    var speechDetected = ObjCBool(false)
    let speechEnded = sampleBuffer.withUnsafeBufferPointer { buffer -> Bool in
      guard let baseAddress = buffer.baseAddress else { return false }
      return inner.acceptWaveform(baseAddress, count: Int32(buffer.count), speechDetected: &speechDetected)
    }
    return FrameFedVadDetection(speechDetected: speechDetected.boolValue, speechEnded: speechEnded)
  }

  func close() {
    lock.lock()
    defer { lock.unlock() }
    inner?.close()
    inner = nil
    sampleBuffer.removeAll(keepingCapacity: false)
  }
}

private final class HappierSherpaNativeBundleLocator: NSObject {}

enum VadModelResolver {
  static func resolveSileroVadModelPath() throws -> String {
    // Model is shipped via a CocoaPods resource bundle.
    let owning = Bundle(for: HappierSherpaNativeBundleLocator.self)
    if let url = owning.url(forResource: "silero_vad_v5", withExtension: "onnx") {
      return url.path
    }

    if let bundleURL = owning.url(forResource: "HappierSherpaNativeResources", withExtension: "bundle"),
       let bundle = Bundle(url: bundleURL),
       let url = bundle.url(forResource: "silero_vad_v5", withExtension: "onnx") {
      return url.path
    }

    throw NSError(domain: "HappierSherpaNative", code: 413, userInfo: [NSLocalizedDescriptionKey: "silero_vad_v5.onnx resource not found"])
  }
}
