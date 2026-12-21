import CFNetwork
import Foundation
import ObjectiveC

private typealias SignCallback = @convention(c) (UnsafeMutableRawPointer, UInt16, UnsafePointer<UInt8>, Int, UnsafeMutablePointer<UInt8>, Int) -> Int
private typealias DirectCallback = @convention(c) (UnsafePointer<CChar>) -> Bool
private typealias CloseCallback = @convention(c) (UnsafeMutableRawPointer, UnsafePointer<CChar>) -> Void
private typealias ReleaseCallback = @convention(c) (UnsafeMutableRawPointer) -> Void

@_silgen_name("happier_home_https_start")
private func startNativeForwarder(
  _ request: UnsafePointer<CChar>, _ signer: UnsafeMutableRawPointer, _ sign: SignCallback,
  _ direct: DirectCallback, _ close: CloseCallback, _ release: ReleaseCallback
) -> UnsafeMutablePointer<CChar>?

@_silgen_name("happier_home_https_stop")
private func stopNativeForwarder(_ handle: UnsafePointer<CChar>) -> Bool

@_silgen_name("happier_home_https_is_listening")
private func nativeForwarderIsListening(_ handle: UnsafePointer<CChar>) -> Bool

@_silgen_name("happier_home_https_retire_idle_connections")
private func retireNativeIdleConnections(_ handle: UnsafePointer<CChar>) -> Bool

@_silgen_name("happier_iroh_native_free_string")
private func freeNativeForwarderResult(_ value: UnsafeMutablePointer<CChar>)

private final class SigningContext {
  let signer: HomeCertificateSigner
  let onClosed: (String) -> Void

  init(_ signer: HomeCertificateSigner, onClosed: @escaping (String) -> Void) {
    self.signer = signer
    self.onClosed = onClosed
  }
}

struct HomeCertificateForwarder {
  static func retireIdleConnections(_ handle: String) -> Bool {
    handle.withCString(retireNativeIdleConnections)
  }

  struct Handle: Decodable {
    let handle: String
    let port: Int
    let capability: String

    var response: [String: Any] { ["handle": handle, "port": port, "capability": capability] }
  }

  private struct OpenRequest: Encodable {
    let origin: String
    let chain: [Data]
    let schemes: [UInt16]
    let expiresAtMs: UInt64
    let signatureCapacity: Int
  }

  static func start(
    origin: String, chain: [Data], expiresAt: Date, signer: HomeCertificateSigner,
    onClosed: @escaping (String) -> Void
  ) throws -> Handle {
    // The usual SocketRocket build can route a numeric loopback URL to a system
    // proxy. Fail before issuing a capability if this binary lacks local routing.
    guard let socketRocket = NSClassFromString("SRWebSocket"),
          class_getInstanceMethod(socketRocket, NSSelectorFromString("happierUsesPrivateHomeCertificateLoopback")) != nil
    else { throw HomeCertificateFailure.unsupported }
    let request = OpenRequest(
      origin: origin, chain: chain, schemes: signer.schemes,
      expiresAtMs: UInt64(expiresAt.timeIntervalSince1970 * 1000), signatureCapacity: signer.signatureCapacity
    )
    let bytes = try JSONEncoder().encode(request)
    guard let string = String(data: bytes, encoding: .utf8) else { throw HomeCertificateFailure.unavailable }
    let context = Unmanaged.passRetained(SigningContext(signer, onClosed: onClosed)).toOpaque()
    let result = string.withCString { native in
      startNativeForwarder(native, context, { raw, scheme, message, count, output, capacity in
        let box = Unmanaged<SigningContext>.fromOpaque(raw).takeUnretainedValue()
        guard let signature = try? box.signer.sign(Data(bytes: message, count: count), scheme: scheme),
              signature.count <= capacity else { return 0 }
        signature.copyBytes(to: output, count: signature.count)
        return signature.count
      }, { raw in
        guard let url = URL(string: String(cString: raw)),
              let settings = CFNetworkCopySystemProxySettings()?.takeRetainedValue(),
              let proxies = CFNetworkCopyProxiesForURL(url as CFURL, settings).takeRetainedValue() as? [[String: Any]]
        else { return false }
        let first = proxies.first?[kCFProxyTypeKey as String] as? String
        return first == kCFProxyTypeNone as String
      }, { raw, handle in
        Unmanaged<SigningContext>.fromOpaque(raw).takeUnretainedValue().onClosed(String(cString: handle))
      }, { raw in
        Unmanaged<SigningContext>.fromOpaque(raw).release()
      })
    }
    guard let result else { throw HomeCertificateFailure.unavailable }
    defer { freeNativeForwarderResult(result) }
    let data = Data(String(cString: result).utf8)
    if let handle = try? JSONDecoder().decode(Handle.self, from: data) { return handle }
    let failure = try? JSONDecoder().decode([String: String].self, from: data)
    throw failure?["code"].flatMap(HomeCertificateFailure.init(rawValue:)) ?? .unavailable
  }

  static func stop(_ handle: String) -> Bool { handle.withCString(stopNativeForwarder) }

  static func isListening(_ handle: String) -> Bool { handle.withCString(nativeForwarderIsListening) }
}
