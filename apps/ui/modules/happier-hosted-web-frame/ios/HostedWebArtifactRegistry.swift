import CoreFoundation
import CryptoKit
import Foundation

/**
 The iOS owner of registered opaque Artifact tokens. JavaScript provides either
 the Artifact cache locator or already-verified current-load bytes after the
 persistent owner declines adoption, plus opaque resource ids and the
 Protocol-produced response table. It never provides a local path, URL source,
 or request-path/MIME policy input.

 `unregister` is synchronous: after it returns true, a later scheme request
 cannot resolve the token, and any in-flight off-main-thread persistent disk
 read for that registration generation is re-checked on the delivery queue and
 denied without delivering bytes.
 */
final class HostedWebArtifactRegistry {
  static let defaultIOQueue = DispatchQueue(
    label: "dev.happier.hostedWebArtifact.io",
    qos: .userInitiated,
    attributes: .concurrent
  )

  private let cacheDirectory: URL
  private let lock = NSLock()
  private var nextGeneration: UInt64 = 1
  private var registrations = [String: Registration]()

  init(cacheDirectory: URL) {
    self.cacheDirectory = cacheDirectory.standardizedFileURL.resolvingSymlinksInPath()
  }

  func register(_ input: [String: Any]) -> Bool {
    guard let registration = Registration.parse(input, cacheDirectory: cacheDirectory) else {
      return false
    }
    return withLock {
      guard registrations[registration.token] == nil else {
        return false
      }
      let generation = nextGeneration
      nextGeneration &+= 1
      if nextGeneration == 0 {
        nextGeneration = 1
      }
      registrations[registration.token] = registration.withGeneration(generation)
      return true
    }
  }

  func unregister(_ token: String) -> Bool {
    guard Self.isOpaqueId(token) else {
      return false
    }
    return withLock {
      // An unknown syntactically valid token is already denied. This mirrors
      // the Android registry and lets Artifact retry failed registration
      // cleanup without retaining a second state owner.
      registrations.removeValue(forKey: token)
      return true
    }
  }

  func clear() {
    withLock {
      registrations.removeAll(keepingCapacity: false)
    }
  }

  func origin(for token: String) -> HostedWebArtifactOrigin? {
    withLock {
      registrations[token]?.origin
    }
  }

  /**
   Synchronously validates the token and resolves the PolicyTable under the
   registry lock without performing disk I/O. In-memory responses (`.currentLoad`
   and rejections) return `.immediate`; persistent cache files return
   `.persistent` carrying the registration's monotonic generation so disk I/O
   can run off the main thread and linearize against synchronous revocation.
   */
  func prepareRead(token: String, requestPath: String) -> HostedWebArtifactPreparedRead {
    withLock {
      prepareReadLocked(token: token, requestPath: requestPath)
    }
  }

  func isCurrent(token: String, generation: UInt64) -> Bool {
    withLock {
      registrations[token]?.generation == generation
    }
  }

  /**
   Resolves and copies a request while holding the registry lock. The returned
   bytes are safe to hand to WebKit after the lock is released; no native file
   descriptor or cache path escapes this owner across revocation.
   */
  func readResponse(token: String, requestPath: String) -> HostedWebArtifactLoadedResponse {
    withLock {
      switch prepareReadLocked(token: token, requestPath: requestPath) {
      case .immediate(let response, _):
        return response
      case .persistent(let pending):
        guard let bytes = Self.loadPersistentBytes(pending) else {
          return .rejected(404)
        }
        return .content(
          contentType: pending.contentType,
          headers: pending.headers,
          bytes: bytes
        )
      }
    }
  }

  /**
   Canonical off-main-thread loader for Artifact scheme requests. Resolves the
   token and policy synchronously under the registry lock on the caller's queue,
   runs only persistent cache disk I/O on `ioQueue`, and re-validates both
   handler revocation and the registration generation on `deliveryQueue` right
   before delivery so synchronous revocation always wins against an in-flight
   read.
   */
  func loadResponseAsync(
    token: String,
    requestPath: String,
    ioQueue: DispatchQueue = HostedWebArtifactRegistry.defaultIOQueue,
    deliveryQueue: DispatchQueue = .main,
    isTaskCancelled: @escaping () -> Bool,
    isHandlerRevoked: @escaping () -> Bool,
    readBytes: @escaping (HostedWebArtifactPendingFileRead) -> Data? = HostedWebArtifactRegistry.loadPersistentBytes,
    deliver: @escaping (HostedWebArtifactAsyncReadOutcome) -> Void
  ) {
    if isHandlerRevoked() {
      deliver(.revoked)
      return
    }
    switch prepareRead(token: token, requestPath: requestPath) {
    case .immediate(let response, let generation):
      deliver(.response(response, isCurrent: { [weak self] in
        guard !isHandlerRevoked() else { return false }
        guard let generation else { return true }
        guard let self else { return false }
        return self.isCurrent(token: token, generation: generation)
      }))
    case .persistent(let pending):
      ioQueue.async { [weak self] in
        guard let self else {
          deliveryQueue.async {
            deliver(.revoked)
          }
          return
        }
        // Short-circuit before touching disk if already stopped or revoked.
        if isTaskCancelled()
            || isHandlerRevoked()
            || !self.isCurrent(token: pending.token, generation: pending.generation) {
          deliveryQueue.async {
            deliver(.revoked)
          }
          return
        }
        let bytes = readBytes(pending)
        deliveryQueue.async { [weak self] in
          guard let self else {
            deliver(.revoked)
            return
          }
          // Linearization point on deliveryQueue (DispatchQueue.main): re-check
          // revocation after disk I/O and before delivering a single byte.
          guard !isHandlerRevoked(),
                self.isCurrent(token: pending.token, generation: pending.generation) else {
            deliver(.revoked)
            return
          }
          guard let bytes else {
            deliver(.response(.rejected(404), isCurrent: { !isHandlerRevoked() }))
            return
          }
          let response = HostedWebArtifactLoadedResponse.content(
            contentType: pending.contentType,
            headers: pending.headers,
            bytes: bytes
          )
          deliver(.response(response, isCurrent: { [weak self] in
            guard let self else { return false }
            return !isHandlerRevoked() && self.isCurrent(token: pending.token, generation: pending.generation)
          }))
        }
      }
    }
  }

  static func loadPersistentBytes(_ pending: HostedWebArtifactPendingFileRead) -> Data? {
    let candidate = pending.baseDirectory
      .appendingPathComponent(pending.storedFileName, isDirectory: false)
      .standardizedFileURL.resolvingSymlinksInPath()
    guard candidate.deletingLastPathComponent() == pending.baseDirectory else {
      return nil
    }
    var isDirectory: ObjCBool = false
    guard FileManager.default.fileExists(atPath: candidate.path, isDirectory: &isDirectory),
          !isDirectory.boolValue,
          let loaded = try? Data(contentsOf: candidate),
          loaded.count == pending.byteSize else {
      return nil
    }
    return loaded
  }

  static func deliverOutcome(
    _ outcome: HostedWebArtifactAsyncReadOutcome,
    to sink: HostedWebArtifactResponseDelivering
  ) {
    guard !sink.isStopped() else {
      return
    }
    switch outcome {
    case .revoked:
      sink.didFailWithError(NSError(domain: NSURLErrorDomain, code: NSURLErrorCancelled))
    case .response(let response, let isCurrent):
      guard response.status == 200,
            let contentType = response.contentType,
            let bytes = response.bytes else {
        guard sink.didReceiveResponse(
          status: response.status,
          contentType: "text/plain; charset=utf-8",
          headers: [
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          ]
        ) else {
          return
        }
        guard !sink.isStopped() else {
          return
        }
        sink.didFinish()
        return
      }
      guard isCurrent() else {
        sink.didFailWithError(NSError(domain: NSURLErrorDomain, code: NSURLErrorCancelled))
        return
      }
      guard sink.didReceiveResponse(
        status: 200,
        contentType: contentType,
        headers: response.headers
      ) else {
        return
      }
      guard !sink.isStopped() else {
        return
      }
      guard isCurrent() else {
        sink.didFailWithError(NSError(domain: NSURLErrorDomain, code: NSURLErrorCancelled))
        return
      }
      sink.didReceiveData(bytes)
      guard !sink.isStopped() else {
        return
      }
      guard isCurrent() else {
        sink.didFailWithError(NSError(domain: NSURLErrorDomain, code: NSURLErrorCancelled))
        return
      }
      sink.didFinish()
    }
  }

  private func prepareReadLocked(token: String, requestPath: String) -> HostedWebArtifactPreparedRead {
    guard let registration = registrations[token] else {
      return .immediate(.rejected(404), generation: nil)
    }
    guard let normalized = Self.normalizeRequestPath(requestPath) else {
      return .immediate(.rejected(400), generation: nil)
    }
    if normalized.directoryRequest && !normalized.path.isEmpty {
      return .immediate(.rejected(404), generation: nil)
    }

    let selection: (outcome: PolicyOutcome, fallback: Bool)
    if let exact = registration.table.routes[normalized.path] {
      selection = (exact, false)
    } else if let fallback = registration.table.pathFallback, !Self.hasFileExtension(normalized.path) {
      selection = (fallback, true)
    } else {
      return .immediate(.rejected(404), generation: nil)
    }

    switch selection.outcome {
    case .rejected(let status):
      return .immediate(.rejected(status), generation: nil)
    case .content(let resourceId, let contentType, let headers):
      guard let resource = registration.resources[resourceId] else {
        return .immediate(.rejected(404), generation: nil)
      }
      switch (registration.storage, resource.source) {
      case (.persistent(let baseDirectory), .persistent(let storedFileName)):
        return .persistent(HostedWebArtifactPendingFileRead(
          token: token,
          generation: registration.generation,
          baseDirectory: baseDirectory,
          storedFileName: storedFileName,
          byteSize: resource.byteSize,
          contentType: contentType,
          headers: headers
        ))
      case (.currentLoad, .currentLoad(let currentBytes)):
        guard currentBytes.count == resource.byteSize else {
          return .immediate(.rejected(404), generation: nil)
        }
        return .immediate(
          .content(
            contentType: contentType,
            headers: headers,
            bytes: currentBytes
          ),
          generation: registration.generation
        )
      default:
        return .immediate(.rejected(404), generation: nil)
      }
    }
  }

  private func withLock<T>(_ body: () -> T) -> T {
    lock.lock()
    defer { lock.unlock() }
    return body()
  }

  private struct Registration {
    let token: String
    let generation: UInt64
    let origin: HostedWebArtifactOrigin
    let storage: Storage
    let resources: [String: Resource]
    let table: PolicyTable

    func withGeneration(_ generation: UInt64) -> Registration {
      Registration(
        token: token,
        generation: generation,
        origin: origin,
        storage: storage,
        resources: resources,
        table: table
      )
    }

    static func parse(_ input: [String: Any], cacheDirectory: URL) -> Registration? {
      guard Self.hasExactKeys(input, expected: ["token", "storagePartitionId", "storage", "policyTable"]),
            let token = Self.requiredString(input, key: "token"),
            let partition = Self.requiredString(input, key: "storagePartitionId"),
            HostedWebArtifactRegistry.isOpaqueId(token),
            HostedWebArtifactRegistry.isPartitionId(partition),
            let parsedStorage = parseStorage(input["storage"], cacheDirectory: cacheDirectory) else {
        return nil
      }
      let (storage, resources) = parsedStorage
      guard let table = PolicyTable.parse(input["policyTable"], resourceIds: Set(resources.keys)),
            Set(resources.keys) == table.referencedResourceIds else {
        return nil
      }
      return Registration(
        token: token,
        generation: 0,
        origin: HostedWebArtifactOrigin.artifact(partitionId: partition),
        storage: storage,
        resources: resources,
        table: table,
      )
    }

    private static func parseStorage(
      _ value: Any?,
      cacheDirectory: URL
    ) -> (Storage, [String: Resource])? {
      guard let map = value as? [String: Any], let kind = requiredString(map, key: "kind") else {
        return nil
      }
      switch kind {
      case "persistent":
        guard hasExactKeys(map, expected: ["kind", "locator", "resources"]),
              let locator = StorageLocator.parse(map["locator"]),
              let baseDirectory = locator.resolveBaseDirectory(cacheDirectory),
              let resources = parsePersistentResources(map["resources"]) else {
          return nil
        }
        return (.persistent(baseDirectory), resources)
      case "currentLoad":
        guard hasExactKeys(map, expected: ["kind", "resources"]),
              let resources = parseCurrentLoadResources(map["resources"]) else {
          return nil
        }
        return (.currentLoad, resources)
      default:
        return nil
      }
    }

    private static func parsePersistentResources(_ value: Any?) -> [String: Resource]? {
      guard let values = value as? [Any] else {
        return nil
      }
      var resources = [String: Resource]()
      var storedNames = Set<String>()
      for value in values {
        guard let map = value as? [String: Any],
              hasExactKeys(map, expected: ["resourceId", "storedFileName", "digest", "byteSize"]),
              let resourceId = requiredString(map, key: "resourceId"),
              let storedFileName = requiredString(map, key: "storedFileName"),
              let digest = requiredString(map, key: "digest"),
              let byteSize = HostedWebArtifactRegistry.nonNegativeInteger(map["byteSize"]),
              isNativeResourceId(resourceId),
              isStoredFileName(storedFileName),
              HostedWebArtifactRegistry.isSha256Digest(digest),
              resources[resourceId] == nil,
              !storedNames.contains(storedFileName) else {
          return nil
        }
        resources[resourceId] = Resource(
          byteSize: byteSize,
          source: .persistent(storedFileName),
        )
        storedNames.insert(storedFileName)
      }
      return resources
    }

    private static func parseCurrentLoadResources(_ value: Any?) -> [String: Resource]? {
      guard let values = value as? [Any] else {
        return nil
      }
      var resources = [String: Resource]()
      for value in values {
        guard let map = value as? [String: Any],
              hasExactKeys(map, expected: ["resourceId", "digest", "byteSize", "bytesBase64"]),
              let resourceId = requiredString(map, key: "resourceId"),
              let digest = requiredString(map, key: "digest"),
              let byteSize = HostedWebArtifactRegistry.nonNegativeInteger(map["byteSize"]),
              let encoded = requiredString(map, key: "bytesBase64"),
              let bytes = Data(base64Encoded: encoded),
              bytes.base64EncodedString() == encoded,
              byteSize <= Int64(Int.max),
              bytes.count == Int(byteSize),
              HostedWebArtifactRegistry.sha256Digest(bytes) == digest,
              isNativeResourceId(resourceId),
              HostedWebArtifactRegistry.isSha256Digest(digest),
              resources[resourceId] == nil else {
          return nil
        }
        resources[resourceId] = Resource(
          byteSize: byteSize,
          source: .currentLoad(bytes),
        )
      }
      return resources
    }

    private static func requiredString(_ map: [String: Any], key: String) -> String? {
      map[key] as? String
    }

    private static func hasExactKeys(_ map: [String: Any], expected: Set<String>) -> Bool {
      Set(map.keys) == expected
    }

    private static func isNativeResourceId(_ value: String) -> Bool {
      HostedWebArtifactRegistry.matches(HostedWebArtifactRegistry.resourceIdRegex, value)
    }

    private static func isStoredFileName(_ value: String) -> Bool {
      HostedWebArtifactRegistry.matches(HostedWebArtifactRegistry.storedFileNameRegex, value)
    }
  }

  private struct Resource {
    let byteSize: Int64
    let source: ResourceSource
  }

  private enum Storage {
    case persistent(URL)
    case currentLoad
  }

  private enum ResourceSource {
    case persistent(String)
    case currentLoad(Data)
  }

  private struct StorageLocator {
    let namespace: String
    let accountKeyHash: String
    let artifactKeyHash: String

    static func parse(_ value: Any?) -> StorageLocator? {
      guard let map = value as? [String: Any],
            Set(map.keys) == Set(["namespace", "accountKeyHash", "artifactKeyHash"]),
            let namespace = map["namespace"] as? String,
            let accountKeyHash = map["accountKeyHash"] as? String,
            let artifactKeyHash = map["artifactKeyHash"] as? String,
            namespace == HostedWebArtifactRegistry.persistentArtifactNamespace,
            HostedWebArtifactRegistry.isHash(accountKeyHash),
            HostedWebArtifactRegistry.isHash(artifactKeyHash) else {
        return nil
      }
      return StorageLocator(
        namespace: namespace,
        accountKeyHash: accountKeyHash,
        artifactKeyHash: artifactKeyHash,
      )
    }

    func resolveBaseDirectory(_ cacheDirectory: URL) -> URL? {
      let root = cacheDirectory.standardizedFileURL.resolvingSymlinksInPath()
      let candidate = root
        .appendingPathComponent(namespace, isDirectory: true)
        .appendingPathComponent(accountKeyHash, isDirectory: true)
        .appendingPathComponent(artifactKeyHash, isDirectory: true)
        .standardizedFileURL.resolvingSymlinksInPath()
      guard candidate.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent() == root else {
        return nil
      }
      return candidate
    }
  }

  private enum PolicyOutcome {
    case content(resourceId: String, contentType: String, headers: [String: String])
    case rejected(status: Int)
  }

  private struct PolicyTable {
    let routes: [String: PolicyOutcome]
    let pathFallback: PolicyOutcome?
    let referencedResourceIds: Set<String>

    static func parse(_ value: Any?, resourceIds: Set<String>) -> PolicyTable? {
      guard let map = value as? [String: Any],
            Set(map.keys) == Set(["version", "routes"]) || Set(map.keys) == Set(["version", "routes", "pathFallback"]),
            let version = HostedWebArtifactRegistry.nonNegativeInteger(map["version"]), version == 1,
            let rawRoutes = map["routes"] as? [Any] else {
        return nil
      }

      var routes = [String: PolicyOutcome]()
      var referencedResourceIds = Set<String>()
      for rawRoute in rawRoutes {
        guard let route = rawRoute as? [String: Any],
              Set(route.keys) == Set(["path", "outcome"]),
              let path = route["path"] as? String,
              isCanonicalPolicyPath(path),
              routes[path] == nil,
              let outcome = parseOutcome(route["outcome"], resourceIds: resourceIds) else {
          return nil
        }
        if case .content(let resourceId, _, _) = outcome {
          referencedResourceIds.insert(resourceId)
        }
        routes[path] = outcome
      }

      let fallback: PolicyOutcome?
      if let rawFallback = map["pathFallback"] {
        guard let parsed = parseContent(rawFallback, resourceIds: resourceIds) else {
          return nil
        }
        if case .content(let resourceId, _, _) = parsed {
          referencedResourceIds.insert(resourceId)
        }
        fallback = parsed
      } else {
        fallback = nil
      }
      return PolicyTable(
        routes: routes,
        pathFallback: fallback,
        referencedResourceIds: referencedResourceIds,
      )
    }

    private static func parseOutcome(_ value: Any?, resourceIds: Set<String>) -> PolicyOutcome? {
      guard let map = value as? [String: Any], let kind = map["kind"] as? String else {
        return nil
      }
      switch kind {
      case "content":
        return parseContent(map, resourceIds: resourceIds)
      case "rejected":
        guard Set(map.keys) == Set(["kind", "code", "status"]),
              let code = map["code"] as? String,
              let status = HostedWebArtifactRegistry.nonNegativeInteger(map["status"]),
              status <= Int64(Int.max),
              statusForPolicyFailure(code) == Int(status) else {
          return nil
        }
        return .rejected(status: Int(status))
      default:
        return nil
      }
    }

    private static func parseContent(_ value: Any?, resourceIds: Set<String>) -> PolicyOutcome? {
      guard let map = value as? [String: Any],
            Set(map.keys) == Set(["kind", "resourceId", "contentType", "headers"]),
            map["kind"] as? String == "content",
            let resourceId = map["resourceId"] as? String,
            resourceIds.contains(resourceId),
            let contentType = map["contentType"] as? String, !contentType.isEmpty,
            let headers = parseHeaders(map["headers"]) else {
        return nil
      }
      return .content(resourceId: resourceId, contentType: contentType, headers: headers)
    }

    private static func parseHeaders(_ value: Any?) -> [String: String]? {
      guard let map = value as? [String: Any], Set(map.keys) == HostedWebArtifactRegistry.requiredHeaders else {
        return nil
      }
      var headers = [String: String]()
      for name in HostedWebArtifactRegistry.requiredHeaders {
        guard let value = map[name] as? String, !value.isEmpty else {
          return nil
        }
        headers[name] = value
      }
      return headers
    }

    private static func isCanonicalPolicyPath(_ path: String) -> Bool {
      guard !path.contains("\0") else {
        return false
      }
      if path.isEmpty {
        return true
      }
      return HostedWebArtifactRegistry.normalizeArtifactPath(path) == path
    }

    private static func statusForPolicyFailure(_ code: String) -> Int? {
      switch code {
      case "invalid_request_path":
        return 400
      case "mime_type_not_allowed":
        return 415
      case "asset_not_declared", "directory_listing_disabled", "source_map_unavailable":
        return 404
      default:
        return nil
      }
    }
  }

  private static let persistentArtifactNamespace = "happier-plugin-ui-artifacts-v1"
  private static let opaqueIdRegex = try! NSRegularExpression(pattern: "^[A-Za-z][A-Za-z0-9_-]{1,255}$")
  private static let partitionIdRegex = try! NSRegularExpression(pattern: "^hpa_[a-f0-9]{64}$")
  private static let hashRegex = try! NSRegularExpression(pattern: "^[a-f0-9]{64}$")
  private static let sha256DigestRegex = try! NSRegularExpression(pattern: "^sha256:[a-f0-9]{64}$")
  private static let resourceIdRegex = try! NSRegularExpression(pattern: "^r(?:0|[1-9]\\d*)$")
  private static let storedFileNameRegex = try! NSRegularExpression(pattern: "^[a-f0-9]{64}\\.bin$")
  private static let windowsDriveSegmentRegex = try! NSRegularExpression(pattern: "(?:^|/)[A-Za-z]:")
  private static let requiredHeaders: Set<String> = [
    "Cache-Control",
    "Content-Security-Policy",
    "ETag",
    "X-Content-Type-Options",
  ]

  private static func isOpaqueId(_ value: String) -> Bool {
    matches(opaqueIdRegex, value)
  }

  private static func isPartitionId(_ value: String) -> Bool {
    matches(partitionIdRegex, value)
  }

  private static func isHash(_ value: String) -> Bool {
    matches(hashRegex, value)
  }

  private static func isSha256Digest(_ value: String) -> Bool {
    matches(sha256DigestRegex, value)
  }

  private static func sha256Digest(_ bytes: Data) -> String {
    "sha256:" + SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
  }

  private static func matches(_ regex: NSRegularExpression, _ value: String) -> Bool {
    let range = NSRange(value.startIndex..<value.endIndex, in: value)
    return regex.firstMatch(in: value, range: range)?.range == range
  }

  private static func nonNegativeInteger(_ value: Any?) -> Int64? {
    guard let number = value as? NSNumber,
          CFGetTypeID(number) != CFBooleanGetTypeID() else {
      return nil
    }
    let double = number.doubleValue
    guard double.isFinite, double >= 0, double.rounded(.towardZero) == double,
          double <= Double(Int64.max) else {
      return nil
    }
    return number.int64Value
  }

  private static func normalizeRequestPath(_ requestPath: String) -> NormalizedRequestPath? {
    let rawPath = String(requestPath.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false).first ?? "")
    guard !hasEncodedTraversalOrSeparator(rawPath), let decoded = rawPath.removingPercentEncoding,
          !decoded.contains("\0"), !hasWindowsPathSyntax(decoded) else {
      return nil
    }
    let directoryRequest = decoded.hasSuffix("/")
    let trimmed = String(decoded.drop(while: { $0 == "/" }))
    if trimmed.isEmpty {
      return NormalizedRequestPath(path: "", directoryRequest: false)
    }
    guard let normalized = normalizeArtifactPath(trimmed) else {
      return nil
    }
    return NormalizedRequestPath(path: normalized, directoryRequest: directoryRequest)
  }

  private static func normalizeArtifactPath(_ path: String) -> String? {
    guard !path.contains("\0"), !hasWindowsPathSyntax(path) else {
      return nil
    }
    let trimmed = path.trimmingCharacters(in: .whitespacesAndNewlines)
      .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    guard !trimmed.isEmpty else {
      return nil
    }
    var segments = [String]()
    for segment in trimmed.split(separator: "/", omittingEmptySubsequences: false).map(String.init) {
      switch segment {
      case "", ".":
        continue
      case "..":
        guard !segments.isEmpty else {
          return nil
        }
        segments.removeLast()
      default:
        segments.append(segment)
      }
    }
    return segments.isEmpty ? nil : segments.joined(separator: "/")
  }

  private static func hasWindowsPathSyntax(_ path: String) -> Bool {
    path.contains("\\")
      || path.hasPrefix("//")
      || path.hasPrefix("\\\\")
      || matches(windowsDriveSegmentRegex, path)
  }

  private static func hasEncodedTraversalOrSeparator(_ rawPath: String) -> Bool {
    for rawSegment in rawPath.split(separator: "/", omittingEmptySubsequences: false) {
      let segment = String(rawSegment)
      guard segment.contains("%") else {
        continue
      }
      guard let decoded = segment.removingPercentEncoding else {
        return true
      }
      if decoded == "." || decoded == ".." || decoded.contains("/") || decoded.contains("\\") {
        return true
      }
    }
    return false
  }

  private static func hasFileExtension(_ path: String) -> Bool {
    let basename = path.split(separator: "/").last.map(String.init) ?? path
    guard let lastDot = basename.lastIndex(of: ".") else {
      return false
    }
    return lastDot != basename.startIndex
  }
}

struct HostedWebArtifactOrigin: Hashable {
  // Must match Protocol's one admitted non-HTTP bridge origin grammar.
  static let localScheme = "happier-hosted-artifact"

  let scheme: String
  let host: String
  let port: Int?

  static func artifact(partitionId: String) -> HostedWebArtifactOrigin {
    HostedWebArtifactOrigin(scheme: localScheme, host: partitionId, port: nil)
  }

  var serialized: String {
    if let port {
      return "\(scheme)://\(host):\(port)"
    }
    return "\(scheme)://\(host)"
  }

  func matches(_ url: URL) -> Bool {
    guard let scheme = url.scheme?.lowercased(), let host = url.host?.lowercased() else {
      return false
    }
    return scheme == self.scheme && host == self.host && effectivePort(scheme: scheme, port: url.port) == effectivePort(scheme: self.scheme, port: port)
  }

  static func navigationOrigin(_ value: String) -> HostedWebArtifactOrigin? {
    guard let components = URLComponents(string: value),
          let scheme = components.scheme?.lowercased(),
          let host = components.host?.lowercased(),
          scheme == "https" || scheme == "http",
          components.user == nil,
          components.password == nil,
          components.query == nil,
          components.fragment == nil,
          components.path.isEmpty || components.path == "/" else {
      return nil
    }
    let port = effectivePort(scheme: scheme, port: components.port)
    guard let port, (1...65535).contains(port) else {
      return nil
    }
    return HostedWebArtifactOrigin(scheme: scheme, host: host, port: port)
  }

  private func effectivePort(scheme: String, port: Int?) -> Int? {
    Self.effectivePort(scheme: scheme, port: port)
  }

  private static func effectivePort(scheme: String, port: Int?) -> Int? {
    if let port {
      return port
    }
    switch scheme {
    case "https":
      return 443
    case "http":
      return 80
    default:
      return nil
    }
  }
}

struct HostedWebArtifactPendingFileRead {
  let token: String
  let generation: UInt64
  let baseDirectory: URL
  let storedFileName: String
  let byteSize: Int64
  let contentType: String
  let headers: [String: String]
}

enum HostedWebArtifactPreparedRead {
  case immediate(HostedWebArtifactLoadedResponse, generation: UInt64?)
  case persistent(HostedWebArtifactPendingFileRead)
}

enum HostedWebArtifactAsyncReadOutcome {
  case response(HostedWebArtifactLoadedResponse, isCurrent: () -> Bool)
  case revoked
}

protocol HostedWebArtifactResponseDelivering {
  func isStopped() -> Bool
  func didReceiveResponse(status: Int, contentType: String, headers: [String: String]) -> Bool
  func didReceiveData(_ data: Data)
  func didFinish()
  func didFailWithError(_ error: Error)
}

struct HostedWebArtifactLoadedResponse {
  let status: Int
  let contentType: String?
  let headers: [String: String]
  let bytes: Data?

  static func rejected(_ status: Int) -> HostedWebArtifactLoadedResponse {
    HostedWebArtifactLoadedResponse(status: status, contentType: nil, headers: [:], bytes: nil)
  }

  static func content(contentType: String, headers: [String: String], bytes: Data) -> HostedWebArtifactLoadedResponse {
    HostedWebArtifactLoadedResponse(status: 200, contentType: contentType, headers: headers, bytes: bytes)
  }
}

private struct NormalizedRequestPath {
  let path: String
  let directoryRequest: Bool
}

/** One app-local registry instance, never a second artifact/cache owner. */
final class HostedWebArtifactRegistryOwner {
  static let shared = HostedWebArtifactRegistryOwner()

  private let registry: HostedWebArtifactRegistry?

  private init() {
    guard let cacheDirectory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else {
      registry = nil
      return
    }
    registry = HostedWebArtifactRegistry(cacheDirectory: cacheDirectory)
  }

  func register(_ input: [String: Any]) -> Bool {
    registry?.register(input) ?? false
  }

  func unregister(_ token: String) -> Bool {
    registry?.unregister(token) ?? false
  }

  func clear() {
    registry?.clear()
  }

  func origin(for token: String) -> HostedWebArtifactOrigin? {
    registry?.origin(for: token)
  }

  func readResponse(token: String, requestPath: String) -> HostedWebArtifactLoadedResponse {
    registry?.readResponse(token: token, requestPath: requestPath) ?? .rejected(404)
  }

  func loadResponseAsync(
    token: String,
    requestPath: String,
    isTaskCancelled: @escaping () -> Bool,
    isHandlerRevoked: @escaping () -> Bool,
    deliver: @escaping (HostedWebArtifactAsyncReadOutcome) -> Void
  ) {
    guard let registry else {
      deliver(.response(.rejected(404), isCurrent: { !isHandlerRevoked() }))
      return
    }
    registry.loadResponseAsync(
      token: token,
      requestPath: requestPath,
      isTaskCancelled: isTaskCancelled,
      isHandlerRevoked: isHandlerRevoked,
      deliver: deliver
    )
  }
}
