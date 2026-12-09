import CryptoKit
import Darwin
import Foundation

#if canImport(XCTest) && !HOSTED_WEB_REGISTRY_STANDALONE
import XCTest

final class HostedWebArtifactRegistryTests: XCTestCase {
  func testInlineDocumentTokenIsProcessLocalAndSynchronouslyRevoked() throws {
    try assertInlineDocumentTokenIsProcessLocalAndSynchronouslyRevoked()
  }

  func testPersistentRegistrationUsesAdmittedCacheBytes() throws {
    try assertPersistentRegistrationUsesAdmittedCacheBytes()
  }

  func testCurrentLoadBytesRemainTokenScopedAndNeedNoPersistentCacheRecord() throws {
    try assertCurrentLoadBytesRemainTokenScoped()
  }

  func testAsyncPersistentLoadDeliversBytesOffMainThreadAndLinearizesDeliveryOnDeliveryQueue() throws {
    try assertAsyncPersistentLoadDeliversBytesOffMainThread()
  }

  func testSynchronousUnregisterWinsAgainstPausedInFlightBackgroundRead() throws {
    try assertSynchronousUnregisterWinsAgainstPausedInFlightBackgroundRead()
  }

  func testSynchronousUnregisterAndSameTokenReregisterWinsAgainstInFlightRead() throws {
    try assertSynchronousUnregisterAndSameTokenReregisterWinsAgainstInFlightRead()
  }

  func testHandlerRevokeAndRegistryClearWinAgainstInFlightRead() throws {
    try assertHandlerRevokeAndRegistryClearWinAgainstInFlightRead()
  }

  func testStoppedTaskDeliversZeroCallbacksIncludingZeroErrors() throws {
    try assertStoppedTaskDeliversZeroCallbacksIncludingZeroErrors()
  }

  func testMidDeliveryRevocationAndStopHaltBeforePayloadBytes() throws {
    try assertMidDeliveryRevocationAndStopHaltBeforePayloadBytes()
  }

  func testCurrentLoadAndRejectionsResolveImmediatelyWithoutBackgroundIO() throws {
    try assertCurrentLoadAndRejectionsResolveImmediatelyWithoutBackgroundIO()
  }
}
#endif

private enum HostedWebArtifactRegistryTestFailure: Error, CustomStringConvertible {
  case assertionFailed(String)

  var description: String {
    switch self {
    case .assertionFailed(let message):
      return message
    }
  }
}

private func assertInlineDocumentTokenIsProcessLocalAndSynchronouslyRevoked() throws {
  let token = "hpa_\(String(repeating: "a", count: 64))"
  let html = "<!doctype html><main>\(String(repeating: "current", count: 300_000))</main>"
  let contentSecurityPolicy = "sandbox allow-scripts"
  let registry = HostedInlineDocumentRegistry.shared
  registry.clear()
  guard !registry.register(["token": token, "html": html]),
        !registry.register([
          "token": token, "html": html,
          "contentSecurityPolicy": "sandbox allow-scripts allow-same-origin",
        ]) else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("inline registration must refuse absent or widened sandbox policy")
  }

  guard registry.register(["token": token, "html": html, "contentSecurityPolicy": contentSecurityPolicy]) else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("inline registration must accept the exact opaque token")
  }
  guard registry.origin(for: token)?.serialized == "happier-hosted-artifact://\(token)" else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("inline registration must publish only its token-scoped origin")
  }
  let registeredResponse = registry.readResponse(token: token, requestPath: "/")
  guard registeredResponse.status == 200,
        registeredResponse.bytes == Data(html.utf8),
        registeredResponse.headers["Cache-Control"] == "no-store",
        registeredResponse.headers["Content-Security-Policy"] == contentSecurityPolicy else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("registered inline bytes must be reachable only through the current token")
  }
  guard registry.readResponse(token: token, requestPath: "/foreign").status == 404,
        registry.readResponse(token: "hpa_\(String(repeating: "b", count: 64))", requestPath: "/").status == 404 else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("inline registration must reject foreign paths and unregistered tokens")
  }

  guard registry.unregister(token) else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("inline revocation must acknowledge synchronously")
  }
  guard registry.origin(for: token) == nil,
        registry.readResponse(token: token, requestPath: "/").status == 404 else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("revoked inline tokens must reject every later read")
  }
}

private func assertPersistentRegistrationUsesAdmittedCacheBytes() throws {
    let cacheRoot = FileManager.default.temporaryDirectory
      .appendingPathComponent("hosted-web-frame-test-\(UUID().uuidString)", isDirectory: true)
    defer {
      try? FileManager.default.removeItem(at: cacheRoot)
    }

    let registry = HostedWebArtifactRegistry(cacheDirectory: cacheRoot)
    let originalBytes = Data("console.log('frame')".utf8)
    let mutatedBytes = Data(originalBytes.map { $0 ^ 1 })
    guard originalBytes.count == mutatedBytes.count else {
      throw HostedWebArtifactRegistryTestFailure.assertionFailed("mutation must retain byte size")
    }
    guard originalBytes != mutatedBytes else {
      throw HostedWebArtifactRegistryTestFailure.assertionFailed("mutation must change bytes")
    }
    try writeResource(root: cacheRoot, bytes: originalBytes)

    guard registry.register(registration(digest: sha256Digest(originalBytes))) else {
      throw HostedWebArtifactRegistryTestFailure.assertionFailed("registration must accept canonical original digest")
    }
    for _ in 0..<3 {
      let originalResponse = registry.readResponse(token: token, requestPath: "/assets/app.js")
      guard originalResponse.status == 200, originalResponse.bytes == originalBytes else {
        throw HostedWebArtifactRegistryTestFailure.assertionFailed("registered canonical bytes must receive a 200 response")
      }
    }
    try writeResource(root: cacheRoot, bytes: mutatedBytes)

    let response = registry.readResponse(token: token, requestPath: "/assets/app.js")
    guard response.status == 200, response.bytes == mutatedBytes else {
      throw HostedWebArtifactRegistryTestFailure.assertionFailed("admitted local resources must not be digest-verified per response")
    }
    guard registry.unregister(token),
          registry.readResponse(token: token, requestPath: "/assets/app.js").status == 404 else {
      throw HostedWebArtifactRegistryTestFailure.assertionFailed("retired persistent registrations must deny later reads")
    }
    guard registry.register(registration(digest: sha256Digest(originalBytes))),
          registry.readResponse(token: token, requestPath: "/assets/app.js").bytes == mutatedBytes else {
      throw HostedWebArtifactRegistryTestFailure.assertionFailed("persistent registration must trust the admitted local cache rather than rehash it")
    }
    guard registry.unregister(token),
          registry.register(registration(digest: sha256Digest(mutatedBytes))),
          registry.readResponse(token: token, requestPath: "/assets/app.js").bytes == mutatedBytes else {
      throw HostedWebArtifactRegistryTestFailure.assertionFailed("changed bytes with their current digest must reach the consumer on new registration")
    }
  }

private func assertCurrentLoadBytesRemainTokenScoped() throws {
  let cacheRoot = FileManager.default.temporaryDirectory
    .appendingPathComponent("hosted-web-frame-current-load-test-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: cacheRoot) }
  let registry = HostedWebArtifactRegistry(cacheDirectory: cacheRoot)
  let bytes = Data("console.log('current load')".utf8)
  let currentToken = "hpat_current_load_token"
  let digest = sha256Digest(bytes)
  let input: [String: Any] = [
    "token": currentToken,
    "storagePartitionId": "hpa_\(String(repeating: "e", count: 64))",
    "storage": [
      "kind": "currentLoad",
      "resources": [[
        "resourceId": "r0",
        "digest": digest,
        "byteSize": Int64(bytes.count),
        "bytesBase64": bytes.base64EncodedString(),
      ]],
    ],
    "policyTable": [
      "version": 1,
      "routes": [[
        "path": "assets/app.js",
        "outcome": [
          "kind": "content",
          "resourceId": "r0",
          "contentType": "text/javascript; charset=utf-8",
          "headers": [
            "Cache-Control": "no-store",
            "Content-Security-Policy": "default-src 'none'",
            "ETag": "\"\(digest)\"",
            "X-Content-Type-Options": "nosniff",
          ],
        ],
      ]],
    ],
  ]

  var invalidInput = input
  var invalidStorage = input["storage"] as! [String: Any]
  var invalidResources = invalidStorage["resources"] as! [[String: Any]]
  invalidResources[0]["digest"] = "sha256:\(String(repeating: "0", count: 64))"
  invalidStorage["resources"] = invalidResources
  invalidInput["storage"] = invalidStorage
  guard !registry.register(invalidInput),
        registry.readResponse(token: currentToken, requestPath: "/assets/app.js").status == 404 else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("current-load registration must reject bytes that do not match their digest")
  }

  guard registry.register(input) else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("current-load registration must accept verified bytes")
  }
  let response = registry.readResponse(token: currentToken, requestPath: "/assets/app.js")
  guard response.status == 200,
        response.bytes == bytes,
        !FileManager.default.fileExists(atPath: cacheRoot.path) else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("current-load bytes must be served only from the token registration")
  }
  guard registry.unregister(currentToken), registry.readResponse(token: currentToken, requestPath: "/assets/app.js").status == 404 else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("unregister must synchronously retire current-load bytes")
  }
}

  private func writeResource(root: URL, bytes: Data) throws {
    let directory = root
      .appendingPathComponent("happier-plugin-ui-artifacts-v1", isDirectory: true)
      .appendingPathComponent(accountKeyHash, isDirectory: true)
      .appendingPathComponent(artifactKeyHash, isDirectory: true)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    try bytes.write(to: directory.appendingPathComponent(storedFileName, isDirectory: false))
  }

  private func registration(digest: String) -> [String: Any] {
    [
      "token": token,
      "storagePartitionId": "hpa_\(String(repeating: "e", count: 64))",
      "storage": [
        "kind": "persistent",
        "locator": [
          "namespace": "happier-plugin-ui-artifacts-v1",
          "accountKeyHash": accountKeyHash,
          "artifactKeyHash": artifactKeyHash,
        ],
        "resources": [[
          "resourceId": "r0",
          "storedFileName": storedFileName,
          "digest": digest,
          "byteSize": Int64("console.log('frame')".utf8.count),
        ]],
      ],
      "policyTable": [
        "version": 1,
        "routes": [[
          "path": "assets/app.js",
          "outcome": [
            "kind": "content",
            "resourceId": "r0",
            "contentType": "text/javascript; charset=utf-8",
            "headers": [
              "Cache-Control": "public, max-age=31536000, immutable",
              "Content-Security-Policy": "default-src 'none'",
              "ETag": "\"\(digest)\"",
              "X-Content-Type-Options": "nosniff",
            ],
          ],
        ]],
      ],
    ]
  }

  private func sha256Digest(_ bytes: Data) -> String {
    "sha256:" + SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
  }

private let token = "hpat_digest_mutation_token"
private let accountKeyHash = String(repeating: "a", count: 64)
private let artifactKeyHash = String(repeating: "b", count: 64)
private let storedFileName = String(repeating: "c", count: 64) + ".bin"

private final class LockedFlag {
  private let lock = NSLock()
  private var value: Bool

  init(_ initial: Bool = false) {
    self.value = initial
  }

  func get() -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return value
  }

  func set(_ next: Bool) {
    lock.lock()
    value = next
    lock.unlock()
  }
}

private final class RecordingSchemeTaskSink: HostedWebArtifactResponseDelivering {
  private let lock = NSLock()
  private let stoppedFlag: LockedFlag
  private let expectedDeliveryKey: DispatchSpecificKey<Bool>?
  private let onDidReceiveResponseHook: (() -> Void)?

  private(set) var responseStatuses = [Int]()
  private(set) var responseContentTypes = [String]()
  private(set) var responseHeaders = [[String: String]]()
  private(set) var receivedChunks = [Data]()
  private(set) var finishCount = 0
  private(set) var failedErrors = [NSError]()
  private(set) var allCallbacksOnExpectedDeliveryQueue = true

  init(
    stoppedFlag: LockedFlag = LockedFlag(false),
    expectedDeliveryKey: DispatchSpecificKey<Bool>? = nil,
    onDidReceiveResponseHook: (() -> Void)? = nil
  ) {
    self.stoppedFlag = stoppedFlag
    self.expectedDeliveryKey = expectedDeliveryKey
    self.onDidReceiveResponseHook = onDidReceiveResponseHook
  }

  private func recordQueueCheckLocked() {
    if let key = expectedDeliveryKey, DispatchQueue.getSpecific(key: key) != true {
      allCallbacksOnExpectedDeliveryQueue = false
    }
  }

  func isStopped() -> Bool {
    stoppedFlag.get()
  }

  func didReceiveResponse(status: Int, contentType: String, headers: [String: String]) -> Bool {
    lock.lock()
    recordQueueCheckLocked()
    responseStatuses.append(status)
    responseContentTypes.append(contentType)
    responseHeaders.append(headers)
    lock.unlock()
    onDidReceiveResponseHook?()
    return true
  }

  func didReceiveData(_ data: Data) {
    lock.lock()
    recordQueueCheckLocked()
    receivedChunks.append(data)
    lock.unlock()
  }

  func didFinish() {
    lock.lock()
    recordQueueCheckLocked()
    finishCount += 1
    lock.unlock()
  }

  func didFailWithError(_ error: Error) {
    lock.lock()
    recordQueueCheckLocked()
    failedErrors.append(error as NSError)
    lock.unlock()
  }

  var deliveredBytes: Data {
    lock.lock()
    defer { lock.unlock() }
    return receivedChunks.reduce(into: Data()) { $0.append($1) }
  }
}

private func assertAsyncPersistentLoadDeliversBytesOffMainThread() throws {
  let cacheRoot = FileManager.default.temporaryDirectory
    .appendingPathComponent("hosted-web-frame-async-happy-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: cacheRoot) }

  let registry = HostedWebArtifactRegistry(cacheDirectory: cacheRoot)
  let originalBytes = Data("console.log('frame')".utf8)
  try writeResource(root: cacheRoot, bytes: originalBytes)
  guard registry.register(registration(digest: sha256Digest(originalBytes))) else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("happy-path registration must succeed")
  }

  let ioQueue = DispatchQueue(label: "test.hostedWeb.happy.io", qos: .userInitiated, attributes: .concurrent)
  let deliveryQueue = DispatchQueue(label: "test.hostedWeb.happy.delivery")
  let deliveryKey = DispatchSpecificKey<Bool>()
  deliveryQueue.setSpecific(key: deliveryKey, value: true)

  let readRanOffDeliveryQueue = LockedFlag(false)
  let readRanOffMainThread = LockedFlag(false)
  let done = DispatchSemaphore(value: 0)
  let sink = RecordingSchemeTaskSink(expectedDeliveryKey: deliveryKey)

  registry.loadResponseAsync(
    token: token,
    requestPath: "/assets/app.js",
    ioQueue: ioQueue,
    deliveryQueue: deliveryQueue,
    isTaskCancelled: { sink.isStopped() },
    isHandlerRevoked: { false },
    readBytes: { pending in
      readRanOffDeliveryQueue.set(DispatchQueue.getSpecific(key: deliveryKey) != true)
      readRanOffMainThread.set(!Thread.isMainThread)
      return HostedWebArtifactRegistry.loadPersistentBytes(pending)
    },
    deliver: { outcome in
      HostedWebArtifactRegistry.deliverOutcome(outcome, to: sink)
      done.signal()
    }
  )

  guard done.wait(timeout: .now() + 5) == .success else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("async happy-path load timed out")
  }
  guard readRanOffDeliveryQueue.get(), readRanOffMainThread.get() else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("persistent disk read must run off both main thread and delivery queue")
  }
  guard sink.allCallbacksOnExpectedDeliveryQueue,
        sink.responseStatuses == [200],
        sink.responseContentTypes == ["text/javascript; charset=utf-8"],
        sink.responseHeaders.first?["X-Content-Type-Options"] == "nosniff",
        sink.deliveredBytes == originalBytes,
        sink.finishCount == 1,
        sink.failedErrors.isEmpty else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("async happy-path load must deliver exact bytes, headers, and MIME type on delivery queue")
  }
}

private func assertSynchronousUnregisterWinsAgainstPausedInFlightBackgroundRead() throws {
  let cacheRoot = FileManager.default.temporaryDirectory
    .appendingPathComponent("hosted-web-frame-async-revoke-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: cacheRoot) }

  let registry = HostedWebArtifactRegistry(cacheDirectory: cacheRoot)
  let originalBytes = Data("console.log('frame')".utf8)
  try writeResource(root: cacheRoot, bytes: originalBytes)
  guard registry.register(registration(digest: sha256Digest(originalBytes))) else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("revoke-race registration must succeed")
  }

  let ioQueue = DispatchQueue(label: "test.hostedWeb.revoke.io", qos: .userInitiated, attributes: .concurrent)
  let deliveryQueue = DispatchQueue(label: "test.hostedWeb.revoke.delivery")
  let deliveryKey = DispatchSpecificKey<Bool>()
  deliveryQueue.setSpecific(key: deliveryKey, value: true)

  let readStarted = DispatchSemaphore(value: 0)
  let releaseRead = DispatchSemaphore(value: 0)
  let done = DispatchSemaphore(value: 0)
  let sink = RecordingSchemeTaskSink(expectedDeliveryKey: deliveryKey)

  registry.loadResponseAsync(
    token: token,
    requestPath: "/assets/app.js",
    ioQueue: ioQueue,
    deliveryQueue: deliveryQueue,
    isTaskCancelled: { sink.isStopped() },
    isHandlerRevoked: { false },
    readBytes: { pending in
      // Read bytes before pausing to model the worst case: POSIX read completed
      // right before synchronous revocation and cache file deletion.
      let loaded = HostedWebArtifactRegistry.loadPersistentBytes(pending)
      readStarted.signal()
      _ = releaseRead.wait(timeout: .now() + 5)
      return loaded
    },
    deliver: { outcome in
      HostedWebArtifactRegistry.deliverOutcome(outcome, to: sink)
      done.signal()
    }
  )

  guard readStarted.wait(timeout: .now() + 5) == .success else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("background read never started")
  }
  // Synchronous revocation must acknowledge immediately without waiting for the paused I/O.
  guard registry.unregister(token) else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("synchronous unregister must succeed while read is in flight")
  }
  try? FileManager.default.removeItem(at: cacheRoot)
  releaseRead.signal()

  guard done.wait(timeout: .now() + 5) == .success else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("revoked in-flight load timed out")
  }
  guard sink.allCallbacksOnExpectedDeliveryQueue,
        sink.responseStatuses.isEmpty,
        sink.receivedChunks.isEmpty,
        sink.deliveredBytes.isEmpty,
        sink.finishCount == 0,
        sink.failedErrors.count == 1,
        sink.failedErrors[0].domain == NSURLErrorDomain,
        sink.failedErrors[0].code == NSURLErrorCancelled else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("synchronous unregister must win against an in-flight read with zero bytes delivered")
  }
}

private func assertSynchronousUnregisterAndSameTokenReregisterWinsAgainstInFlightRead() throws {
  let cacheRoot = FileManager.default.temporaryDirectory
    .appendingPathComponent("hosted-web-frame-async-aba-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: cacheRoot) }

  let registry = HostedWebArtifactRegistry(cacheDirectory: cacheRoot)
  let originalBytes = Data("console.log('frame')".utf8)
  let mutatedBytes = Data(originalBytes.map { $0 ^ 1 })
  try writeResource(root: cacheRoot, bytes: originalBytes)
  guard registry.register(registration(digest: sha256Digest(originalBytes))) else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("gen-1 registration must succeed")
  }

  let ioQueue = DispatchQueue(label: "test.hostedWeb.aba.io", qos: .userInitiated, attributes: .concurrent)
  let deliveryQueue = DispatchQueue(label: "test.hostedWeb.aba.delivery")
  let readStarted = DispatchSemaphore(value: 0)
  let releaseRead = DispatchSemaphore(value: 0)
  let done1 = DispatchSemaphore(value: 0)
  let sink1 = RecordingSchemeTaskSink()

  registry.loadResponseAsync(
    token: token,
    requestPath: "/assets/app.js",
    ioQueue: ioQueue,
    deliveryQueue: deliveryQueue,
    isTaskCancelled: { sink1.isStopped() },
    isHandlerRevoked: { false },
    readBytes: { pending in
      let loaded = HostedWebArtifactRegistry.loadPersistentBytes(pending)
      readStarted.signal()
      _ = releaseRead.wait(timeout: .now() + 5)
      return loaded
    },
    deliver: { outcome in
      HostedWebArtifactRegistry.deliverOutcome(outcome, to: sink1)
      done1.signal()
    }
  )

  guard readStarted.wait(timeout: .now() + 5) == .success else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("gen-1 background read never started")
  }
  guard registry.unregister(token) else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("gen-1 unregister must succeed")
  }
  try writeResource(root: cacheRoot, bytes: mutatedBytes)
  guard registry.register(registration(digest: sha256Digest(mutatedBytes))) else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("gen-2 same-token re-registration must succeed")
  }
  releaseRead.signal()

  guard done1.wait(timeout: .now() + 5) == .success else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("gen-1 load completion timed out")
  }
  guard sink1.responseStatuses.isEmpty,
        sink1.deliveredBytes.isEmpty,
        sink1.finishCount == 0,
        sink1.failedErrors.count == 1,
        sink1.failedErrors[0].code == NSURLErrorCancelled else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("gen-1 in-flight read must lose even when the same token is immediately re-registered")
  }

  let done2 = DispatchSemaphore(value: 0)
  let sink2 = RecordingSchemeTaskSink()
  registry.loadResponseAsync(
    token: token,
    requestPath: "/assets/app.js",
    ioQueue: ioQueue,
    deliveryQueue: deliveryQueue,
    isTaskCancelled: { sink2.isStopped() },
    isHandlerRevoked: { false },
    deliver: { outcome in
      HostedWebArtifactRegistry.deliverOutcome(outcome, to: sink2)
      done2.signal()
    }
  )
  guard done2.wait(timeout: .now() + 5) == .success else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("gen-2 load timed out")
  }
  guard sink2.responseStatuses == [200],
        sink2.deliveredBytes == mutatedBytes,
        sink2.finishCount == 1,
        sink2.failedErrors.isEmpty else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("gen-2 load must deliver replacement registration bytes cleanly")
  }
}

private func assertHandlerRevokeAndRegistryClearWinAgainstInFlightRead() throws {
  let cacheRoot = FileManager.default.temporaryDirectory
    .appendingPathComponent("hosted-web-frame-async-clear-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: cacheRoot) }

  let registry = HostedWebArtifactRegistry(cacheDirectory: cacheRoot)
  let originalBytes = Data("console.log('frame')".utf8)
  try writeResource(root: cacheRoot, bytes: originalBytes)
  guard registry.register(registration(digest: sha256Digest(originalBytes))) else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("handler-revoke registration must succeed")
  }

  let ioQueue = DispatchQueue(label: "test.hostedWeb.clear.io", qos: .userInitiated, attributes: .concurrent)
  let deliveryQueue = DispatchQueue(label: "test.hostedWeb.clear.delivery")

  // (a) Handler revoke (clearCurrentFrameState / detach / token change)
  let handlerRevoked = LockedFlag(false)
  let readStartedA = DispatchSemaphore(value: 0)
  let releaseReadA = DispatchSemaphore(value: 0)
  let doneA = DispatchSemaphore(value: 0)
  let sinkA = RecordingSchemeTaskSink()

  registry.loadResponseAsync(
    token: token,
    requestPath: "/assets/app.js",
    ioQueue: ioQueue,
    deliveryQueue: deliveryQueue,
    isTaskCancelled: { sinkA.isStopped() },
    isHandlerRevoked: { handlerRevoked.get() },
    readBytes: { pending in
      let loaded = HostedWebArtifactRegistry.loadPersistentBytes(pending)
      readStartedA.signal()
      _ = releaseReadA.wait(timeout: .now() + 5)
      return loaded
    },
    deliver: { outcome in
      HostedWebArtifactRegistry.deliverOutcome(outcome, to: sinkA)
      doneA.signal()
    }
  )

  guard readStartedA.wait(timeout: .now() + 5) == .success else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("handler-revoke read never started")
  }
  handlerRevoked.set(true)
  releaseReadA.signal()
  guard doneA.wait(timeout: .now() + 5) == .success else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("handler-revoke completion timed out")
  }
  guard sinkA.responseStatuses.isEmpty,
        sinkA.deliveredBytes.isEmpty,
        sinkA.finishCount == 0,
        sinkA.failedErrors.count == 1,
        sinkA.failedErrors[0].code == NSURLErrorCancelled else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("synchronous handler revoke must win against in-flight read")
  }

  // (b) Registry clear (module OnDestroy)
  let readStartedB = DispatchSemaphore(value: 0)
  let releaseReadB = DispatchSemaphore(value: 0)
  let doneB = DispatchSemaphore(value: 0)
  let sinkB = RecordingSchemeTaskSink()

  registry.loadResponseAsync(
    token: token,
    requestPath: "/assets/app.js",
    ioQueue: ioQueue,
    deliveryQueue: deliveryQueue,
    isTaskCancelled: { sinkB.isStopped() },
    isHandlerRevoked: { false },
    readBytes: { pending in
      let loaded = HostedWebArtifactRegistry.loadPersistentBytes(pending)
      readStartedB.signal()
      _ = releaseReadB.wait(timeout: .now() + 5)
      return loaded
    },
    deliver: { outcome in
      HostedWebArtifactRegistry.deliverOutcome(outcome, to: sinkB)
      doneB.signal()
    }
  )

  guard readStartedB.wait(timeout: .now() + 5) == .success else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("registry-clear read never started")
  }
  registry.clear()
  releaseReadB.signal()
  guard doneB.wait(timeout: .now() + 5) == .success else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("registry-clear completion timed out")
  }
  guard sinkB.responseStatuses.isEmpty,
        sinkB.deliveredBytes.isEmpty,
        sinkB.finishCount == 0,
        sinkB.failedErrors.count == 1,
        sinkB.failedErrors[0].code == NSURLErrorCancelled else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("synchronous registry.clear() must win against in-flight read")
  }
}

private func assertStoppedTaskDeliversZeroCallbacksIncludingZeroErrors() throws {
  let cacheRoot = FileManager.default.temporaryDirectory
    .appendingPathComponent("hosted-web-frame-async-stop-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: cacheRoot) }

  let registry = HostedWebArtifactRegistry(cacheDirectory: cacheRoot)
  let originalBytes = Data("console.log('frame')".utf8)
  try writeResource(root: cacheRoot, bytes: originalBytes)
  guard registry.register(registration(digest: sha256Digest(originalBytes))) else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("stop-task registration must succeed")
  }

  let ioQueue = DispatchQueue(label: "test.hostedWeb.stop.io", qos: .userInitiated, attributes: .concurrent)
  let deliveryQueue = DispatchQueue(label: "test.hostedWeb.stop.delivery")
  let stopped = LockedFlag(false)
  let readStarted = DispatchSemaphore(value: 0)
  let releaseRead = DispatchSemaphore(value: 0)
  let done = DispatchSemaphore(value: 0)
  let sink = RecordingSchemeTaskSink(stoppedFlag: stopped)

  registry.loadResponseAsync(
    token: token,
    requestPath: "/assets/app.js",
    ioQueue: ioQueue,
    deliveryQueue: deliveryQueue,
    isTaskCancelled: { stopped.get() },
    isHandlerRevoked: { false },
    readBytes: { pending in
      let loaded = HostedWebArtifactRegistry.loadPersistentBytes(pending)
      readStarted.signal()
      _ = releaseRead.wait(timeout: .now() + 5)
      return loaded
    },
    deliver: { outcome in
      HostedWebArtifactRegistry.deliverOutcome(outcome, to: sink)
      done.signal()
    }
  )

  guard readStarted.wait(timeout: .now() + 5) == .success else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("stop-task background read never started")
  }
  stopped.set(true)
  releaseRead.signal()
  guard done.wait(timeout: .now() + 5) == .success else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("stop-task completion timed out")
  }
  guard sink.responseStatuses.isEmpty,
        sink.deliveredBytes.isEmpty,
        sink.finishCount == 0,
        sink.failedErrors.isEmpty else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("stopped WKURLSchemeTask must receive zero callbacks, including zero errors")
  }
}

private func assertMidDeliveryRevocationAndStopHaltBeforePayloadBytes() throws {
  let cacheRoot = FileManager.default.temporaryDirectory
    .appendingPathComponent("hosted-web-frame-async-mid-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: cacheRoot) }

  let registry = HostedWebArtifactRegistry(cacheDirectory: cacheRoot)
  let originalBytes = Data("console.log('frame')".utf8)
  try writeResource(root: cacheRoot, bytes: originalBytes)

  let ioQueue = DispatchQueue(label: "test.hostedWeb.mid.io", qos: .userInitiated, attributes: .concurrent)
  let deliveryQueue = DispatchQueue(label: "test.hostedWeb.mid.delivery")

  // (a) Synchronous unregister during didReceiveResponse must prevent any payload bytes.
  guard registry.register(registration(digest: sha256Digest(originalBytes))) else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("mid-delivery revoke registration must succeed")
  }
  let doneA = DispatchSemaphore(value: 0)
  let sinkA = RecordingSchemeTaskSink(onDidReceiveResponseHook: {
    _ = registry.unregister(token)
  })
  registry.loadResponseAsync(
    token: token,
    requestPath: "/assets/app.js",
    ioQueue: ioQueue,
    deliveryQueue: deliveryQueue,
    isTaskCancelled: { sinkA.isStopped() },
    isHandlerRevoked: { false },
    deliver: { outcome in
      HostedWebArtifactRegistry.deliverOutcome(outcome, to: sinkA)
      doneA.signal()
    }
  )
  guard doneA.wait(timeout: .now() + 5) == .success else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("mid-delivery revoke timed out")
  }
  guard sinkA.responseStatuses == [200],
        sinkA.receivedChunks.isEmpty,
        sinkA.deliveredBytes.isEmpty,
        sinkA.finishCount == 0,
        sinkA.failedErrors.count == 1,
        sinkA.failedErrors[0].code == NSURLErrorCancelled else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("revocation during didReceiveResponse must block payload bytes and fail cancelled")
  }

  // (b) Reentrant stop during didReceiveResponse must prevent payload bytes and any further callbacks.
  guard registry.register(registration(digest: sha256Digest(originalBytes))) else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("mid-delivery stop registration must succeed")
  }
  let stoppedB = LockedFlag(false)
  let doneB = DispatchSemaphore(value: 0)
  let sinkB = RecordingSchemeTaskSink(stoppedFlag: stoppedB, onDidReceiveResponseHook: {
    stoppedB.set(true)
  })
  registry.loadResponseAsync(
    token: token,
    requestPath: "/assets/app.js",
    ioQueue: ioQueue,
    deliveryQueue: deliveryQueue,
    isTaskCancelled: { stoppedB.get() },
    isHandlerRevoked: { false },
    deliver: { outcome in
      HostedWebArtifactRegistry.deliverOutcome(outcome, to: sinkB)
      doneB.signal()
    }
  )
  guard doneB.wait(timeout: .now() + 5) == .success else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("mid-delivery stop timed out")
  }
  guard sinkB.responseStatuses == [200],
        sinkB.receivedChunks.isEmpty,
        sinkB.finishCount == 0,
        sinkB.failedErrors.isEmpty else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("reentrant stop during didReceiveResponse must halt without payload bytes, finish, or error")
  }
}

private func assertCurrentLoadAndRejectionsResolveImmediatelyWithoutBackgroundIO() throws {
  let cacheRoot = FileManager.default.temporaryDirectory
    .appendingPathComponent("hosted-web-frame-async-immediate-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: cacheRoot) }

  let registry = HostedWebArtifactRegistry(cacheDirectory: cacheRoot)
  let bytes = Data("console.log('immediate')".utf8)
  let currentToken = "hpat_async_immediate_token"
  let digest = sha256Digest(bytes)
  let input: [String: Any] = [
    "token": currentToken,
    "storagePartitionId": "hpa_\(String(repeating: "e", count: 64))",
    "storage": [
      "kind": "currentLoad",
      "resources": [[
        "resourceId": "r0",
        "digest": digest,
        "byteSize": Int64(bytes.count),
        "bytesBase64": bytes.base64EncodedString(),
      ]],
    ],
    "policyTable": [
      "version": 1,
      "routes": [[
        "path": "assets/app.js",
        "outcome": [
          "kind": "content",
          "resourceId": "r0",
          "contentType": "text/javascript; charset=utf-8",
          "headers": [
            "Cache-Control": "no-store",
            "Content-Security-Policy": "default-src 'none'",
            "ETag": "\"\(digest)\"",
            "X-Content-Type-Options": "nosniff",
          ],
        ],
      ]],
    ],
  ]
  guard registry.register(input) else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("immediate currentLoad registration must succeed")
  }

  let diskReadAttempted = LockedFlag(false)
  let immediateDelivered = LockedFlag(false)
  let sink = RecordingSchemeTaskSink()

  registry.loadResponseAsync(
    token: currentToken,
    requestPath: "/assets/app.js",
    isTaskCancelled: { false },
    isHandlerRevoked: { false },
    readBytes: { pending in
      diskReadAttempted.set(true)
      return HostedWebArtifactRegistry.loadPersistentBytes(pending)
    },
    deliver: { outcome in
      HostedWebArtifactRegistry.deliverOutcome(outcome, to: sink)
      immediateDelivered.set(true)
    }
  )

  guard immediateDelivered.get(),
        !diskReadAttempted.get(),
        sink.responseStatuses == [200],
        sink.deliveredBytes == bytes,
        sink.finishCount == 1,
        sink.failedErrors.isEmpty else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("currentLoad artifact must deliver synchronously without background disk I/O")
  }

  let rejectedSink = RecordingSchemeTaskSink()
  let rejectedDelivered = LockedFlag(false)
  registry.loadResponseAsync(
    token: currentToken,
    requestPath: "/missing.js",
    isTaskCancelled: { false },
    isHandlerRevoked: { false },
    readBytes: { pending in
      diskReadAttempted.set(true)
      return HostedWebArtifactRegistry.loadPersistentBytes(pending)
    },
    deliver: { outcome in
      HostedWebArtifactRegistry.deliverOutcome(outcome, to: rejectedSink)
      rejectedDelivered.set(true)
    }
  )
  guard rejectedDelivered.get(),
        !diskReadAttempted.get(),
        rejectedSink.responseStatuses == [404],
        rejectedSink.deliveredBytes.isEmpty,
        rejectedSink.finishCount == 1,
        rejectedSink.failedErrors.isEmpty else {
    throw HostedWebArtifactRegistryTestFailure.assertionFailed("policy 404 must resolve synchronously without background disk I/O")
  }
}

#if !canImport(XCTest) || HOSTED_WEB_REGISTRY_STANDALONE
@main
private struct HostedWebArtifactRegistryTestRunner {
  static func main() {
    do {
      try assertInlineDocumentTokenIsProcessLocalAndSynchronouslyRevoked()
      print("PASS HostedWebArtifactRegistryTests.testInlineDocumentTokenIsProcessLocalAndSynchronouslyRevoked")
      try assertPersistentRegistrationUsesAdmittedCacheBytes()
      print("PASS HostedWebArtifactRegistryTests.testPersistentRegistrationUsesAdmittedCacheBytes")
      try assertCurrentLoadBytesRemainTokenScoped()
      print("PASS HostedWebArtifactRegistryTests.testCurrentLoadBytesRemainTokenScopedAndNeedNoPersistentCacheRecord")
      try assertAsyncPersistentLoadDeliversBytesOffMainThread()
      print("PASS HostedWebArtifactRegistryTests.testAsyncPersistentLoadDeliversBytesOffMainThreadAndLinearizesDeliveryOnDeliveryQueue")
      try assertSynchronousUnregisterWinsAgainstPausedInFlightBackgroundRead()
      print("PASS HostedWebArtifactRegistryTests.testSynchronousUnregisterWinsAgainstPausedInFlightBackgroundRead")
      try assertSynchronousUnregisterAndSameTokenReregisterWinsAgainstInFlightRead()
      print("PASS HostedWebArtifactRegistryTests.testSynchronousUnregisterAndSameTokenReregisterWinsAgainstInFlightRead")
      try assertHandlerRevokeAndRegistryClearWinAgainstInFlightRead()
      print("PASS HostedWebArtifactRegistryTests.testHandlerRevokeAndRegistryClearWinAgainstInFlightRead")
      try assertStoppedTaskDeliversZeroCallbacksIncludingZeroErrors()
      print("PASS HostedWebArtifactRegistryTests.testStoppedTaskDeliversZeroCallbacksIncludingZeroErrors")
      try assertMidDeliveryRevocationAndStopHaltBeforePayloadBytes()
      print("PASS HostedWebArtifactRegistryTests.testMidDeliveryRevocationAndStopHaltBeforePayloadBytes")
      try assertCurrentLoadAndRejectionsResolveImmediatelyWithoutBackgroundIO()
      print("PASS HostedWebArtifactRegistryTests.testCurrentLoadAndRejectionsResolveImmediatelyWithoutBackgroundIO")
      exit(EXIT_SUCCESS)
    } catch {
      fputs("FAIL HostedWebArtifactRegistryTests: \(error)\n", stderr)
      exit(EXIT_FAILURE)
    }
  }
}
#endif
