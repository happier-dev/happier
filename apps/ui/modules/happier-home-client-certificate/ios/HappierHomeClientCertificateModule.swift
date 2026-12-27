import ExpoModulesCore
import Foundation
import Security
import UIKit
import UniformTypeIdentifiers

public final class HappierHomeClientCertificateModule: Module {
  private struct Trial {
    let origin: String
    let identity: HomeCertificateIdentity
    let binding: HomeCertificateStoredBinding
  }

  private struct ManagedScope: Hashable {
    enum Purpose: String, Hashable {
      case home, accountService
    }

    let origin: String
    let purpose: Purpose
  }

  private final class ManagedGrant {
    let reference: String
    let locked: Bool
    var binding: HomeCertificateStoredBinding?
    var failure: HomeCertificateFailure?

    init(reference: String, locked: Bool) {
      self.reference = reference
      self.locked = locked
    }
  }

  private let worker = DispatchQueue(label: "dev.happier.home-client-certificate", qos: .userInitiated)
  private let store = HomeCertificateStore()
  private var picker: CertificateDocumentPicker? // Main queue only.
  private var files: [String: (origin: String, url: URL)] = [:] // Worker queue only.
  private var trials: [String: Trial] = [:]
  private var listeners: [String: (origin: String, binding: HomeCertificateStoredBinding, port: Int, managed: Bool)] = [:]
  private var retiredMaterial: [String: HomeCertificateStoredBinding] = [:]
  private var managedPolicyTask: Task<Void, Never>?
  private var managedIdentityTask: (token: UUID, task: Task<Void, Never>)?
  private var managedPolicy: String?
  private var receivedManagedPolicy = false
  private var managedPolicyReaders: [Promise] = []
  private var managedGrants: [ManagedScope: ManagedGrant] = [:]
  private var destroyed = false

  public func definition() -> ModuleDefinition {
    Name("HappierHomeClientCertificate")
    Events("bindingChanged", "endpointClosed", "managedOrganizationPolicyChanged")

    AsyncFunction("readManagedOrganizationPolicy") { (promise: Promise) in
      self.worker.async { self.readManagedPolicy(promise) }
    }

    AsyncFunction("readManagedBinding") { (origin: String, reference: String, locked: Bool, policy: String, purpose: String, promise: Promise) in
      self.worker.async {
        self.managedBinding(origin: origin, reference: reference, locked: locked, policy: policy, purpose: purpose, prepare: false, promise: promise)
      }
    }

    AsyncFunction("prepareManagedBinding") { (origin: String, reference: String, locked: Bool, policy: String, purpose: String, promise: Promise) in
      self.worker.async {
        self.managedBinding(origin: origin, reference: reference, locked: locked, policy: policy, purpose: purpose, prepare: true, promise: promise)
      }
    }

    AsyncFunction("choose") { (origin: String, attempt: String, promise: Promise) in
      self.choose(origin: origin, attempt: attempt, promise: promise)
    }.runOnQueue(.main)

    AsyncFunction("cancel") { (origin: String, attempt: String, promise: Promise) in
      if let picker = self.picker, picker.origin == origin, picker.attempt == attempt {
        self.picker = nil
        picker.cancel()
      }
      self.run(promise) {
        if self.files[attempt]?.origin == origin { self.files.removeValue(forKey: attempt) }
        if self.trials[attempt]?.origin == origin { self.trials.removeValue(forKey: attempt) }
        return nil
      }
    }.runOnQueue(.main)

    AsyncFunction("readBinding") { (origin: String, promise: Promise) in
      self.run(promise) {
        guard Self.isOrigin(origin), let binding = try self.store.bindings()[origin] else { return nil }
        if binding.expiresAt <= Date() { return binding.display("expired") }
        return binding.display(self.store.identity(binding) == nil ? "unavailable" : "available")
      }
    }

    AsyncFunction("prepareBinding") { (origin: String, attempt: String?, promise: Promise) in
      self.run(promise) {
        guard Self.isOrigin(origin) else { throw HomeCertificateFailure.unavailable }
        let binding: HomeCertificateStoredBinding
        if let attempt {
          guard let trial = self.trials[attempt], trial.origin == origin else { throw HomeCertificateFailure.unavailable }
          binding = trial.binding
        } else {
          guard let saved = try self.store.bindings()[origin] else { return ["status": "unbound"] }
          binding = saved
        }
        guard binding.expiresAt > Date() else { throw HomeCertificateFailure.expired }
        if attempt == nil && self.store.identity(binding) == nil { throw HomeCertificateFailure.unavailable }
        return ["status": "ready", "bindingId": binding.id]
      }
    }

    AsyncFunction("startEndpoint") { (origin: String, bindingId: String, promise: Promise) in
      self.worker.async {
        if let (scope, grant) = self.managedGrants.first(where: { scope, grant in
          scope.origin == origin && grant.binding?.id == bindingId
        }) {
          self.startManagedEndpoint(scope: scope, grant: grant, bindingId: bindingId, promise: promise)
        } else {
          self.resolve(promise) { try self.startEndpoint(origin: origin, bindingId: bindingId) }
        }
      }
    }

    AsyncFunction("stopEndpoint") { (handle: String, promise: Promise) in
      self.worker.async {
        do {
          try self.stopEndpoint(handle)
          promise.resolve(nil)
        } catch {
          promise.reject("client_certificate_unavailable", "Could not retire the Home certificate endpoint")
        }
      }
    }

    AsyncFunction("isEndpointListening") { (origin: String, bindingId: String, port: Int, promise: Promise) in
      self.run(promise) {
        guard let listener = self.listeners.first(where: { _, value in
          value.origin == origin && value.binding.id == bindingId && value.port == port
        }) else { return false }
        return HomeCertificateForwarder.isListening(listener.key)
      }
    }

    AsyncFunction("retireUpstreamConnections") { (handles: [String], promise: Promise) in
      self.worker.async {
        var success = true
        for handle in handles where self.listeners[handle] != nil {
          if !HomeCertificateForwarder.retireIdleConnections(handle) { success = false }
        }
        if success { promise.resolve(nil) }
        else { promise.reject("client_certificate_unavailable", "Could not retire idle Home certificate connections") }
      }
    }

    OnDestroy {
      self.worker.async {
        self.destroyed = true
        self.managedPolicyTask?.cancel()
        self.stopObservingManagedIdentities()
        self.managedGrants.removeAll()
        self.managedPolicyReaders.forEach { $0.resolve(nil) }
        self.managedPolicyReaders.removeAll()
        for handle in Array(self.listeners.keys) {
          do { try self.stopEndpoint(handle) }
          catch { NSLog("Could not retire the Home certificate endpoint during shutdown") }
        }
        self.trials.removeAll()
        self.files.removeAll()
      }
    }

    AsyncFunction("commitTrial") { (origin: String, attempt: String, promise: Promise) in
      self.run(promise) { try self.commit(origin: origin, attempt: attempt) }
    }

    AsyncFunction("removeBinding") { (origin: String, promise: Promise) in
      self.run(promise) {
        guard Self.isOrigin(origin) else { throw HomeCertificateFailure.unavailable }
        var entries = try self.store.bindings()
        let previous = entries.removeValue(forKey: origin)
        var retirementFailed = false
        if let previous {
          try self.store.save(entries)
          retirementFailed = self.retireBindingEndpoints(origin: origin, bindingId: previous.id)
          self.sendEvent("bindingChanged", ["origin": origin])
        }
        let cleanupFailed = self.cleanup(previous, retaining: entries) || retirementFailed
        return ["status": "removed", "previousBindingId": previous.map { $0.id as Any } ?? NSNull(), "cleanupFailed": cleanupFailed]
      }
    }

    View(HomeCertificatePasswordView.self) {
      Prop("accessibilityLabel") { (view: HomeCertificatePasswordView, label: String) in
        view.accessibilityLabelText = label
      }
      AsyncFunction("submitImportPassword") { (view: HomeCertificatePasswordView, origin: String, attempt: String, promise: Promise) in
        let password = view.takePassword()
        self.run(promise) { try self.importFile(origin: origin, attempt: attempt, password: password) }
      }
    }
  }

  private func readManagedPolicy(_ promise: Promise) {
    guard !destroyed, #available(iOS 18.4, *) else {
      promise.resolve(nil)
      return
    }
    if receivedManagedPolicy {
      promise.resolve(managedPolicy)
      return
    }
    managedPolicyReaders.append(promise)
    if managedPolicyTask != nil { return }
    managedPolicyTask = HomeManagedCertificateApp().observePolicy { [weak self] policy in
      guard let self else { return }
      self.worker.async {
        self.updateManagedPolicy(policy)
      }
    }
  }

  private func updateManagedPolicy(_ policy: String?) {
    guard !destroyed else { return }
    if !receivedManagedPolicy {
      receivedManagedPolicy = true
      managedPolicy = policy
      managedPolicyReaders.forEach { $0.resolve(policy) }
      managedPolicyReaders.removeAll()
      return
    }
    if let managedPolicy, let policy, managedPolicy.utf8.elementsEqual(policy.utf8) { return }
    guard managedPolicy != nil || policy != nil else { return }
    managedPolicy = policy
    stopObservingManagedIdentities()
    let previous = managedGrants
    managedGrants.removeAll()
    for (scope, grant) in previous {
      retireBindingEndpoints(origin: scope.origin, bindingId: grant.binding?.id, notifyClosure: true)
    }
    sendEvent("managedOrganizationPolicyChanged", [:])
  }

  private func managedBinding(
    origin: String, reference: String, locked: Bool, policy: String, purpose: String, prepare: Bool, promise: Promise
  ) {
    guard #available(iOS 18.4, *) else {
      promise.resolve(HomeCertificateFailure.unsupported.response)
      return
    }
    // JS parses the validated policy and selects the exact HTTPS origin. A
    // concurrent MDM update cannot authorize a selection from another snapshot.
    guard !destroyed, let managedPolicy, managedPolicy.utf8.elementsEqual(policy.utf8),
          Self.isOrigin(origin), !reference.isEmpty, let purpose = ManagedScope.Purpose(rawValue: purpose) else {
      promise.resolve(HomeCertificateFailure.unavailable.response)
      return
    }
    if prepare && purpose == .home && !locked {
      do {
        guard try store.bindings()[origin] == nil else {
          promise.resolve(HomeCertificateFailure.unavailable.response)
          return
        }
      } catch {
        promise.resolve(HomeCertificateFailure.unavailable.response)
        return
      }
    }
    if managedIdentityTask == nil {
      let token = UUID()
      let task = HomeManagedCertificateApp().observeIdentities { [weak self] identifiers, initial in
        guard let self else { return }
        self.worker.async {
          guard self.managedIdentityTask?.token == token else { return }
          self.refreshManagedGrants(identifiers, initial: initial)
        }
      }
      managedIdentityTask = (token, task)
    }
    let scope = ManagedScope(origin: origin, purpose: purpose)
    let grant: ManagedGrant
    if let current = managedGrants[scope], current.reference.utf8.elementsEqual(reference.utf8), current.locked == locked {
      grant = current
    } else {
      let previous = managedGrants[scope]
      grant = ManagedGrant(reference: reference, locked: locked)
      managedGrants[scope] = grant
      retireBindingEndpoints(origin: origin, bindingId: previous?.binding?.id, notifyClosure: true)
    }
    let respond: (ManagedGrant) -> Void = { grant in
      if let binding = grant.binding {
        let expired = binding.expiresAt <= Date()
        if prepare {
          promise.resolve(expired ? HomeCertificateFailure.expired.response : ["status": "ready", "bindingId": binding.id])
        } else {
          promise.resolve(binding.display(expired ? "expired" : "available", managed: true, locked: grant.locked))
        }
      } else {
        promise.resolve((grant.failure ?? .unavailable).response)
      }
    }
    if grant.binding != nil || (!prepare && grant.failure != nil) {
      respond(grant)
      return
    }
    resolveManagedIdentity(scope: scope, grant: grant) { current, _ in
      if let current { respond(current) }
      else { promise.resolve(HomeCertificateFailure.unavailable.response) }
    }
  }

  private func stopObservingManagedIdentities() {
    managedIdentityTask?.task.cancel()
    managedIdentityTask = nil
  }

  @available(iOS 18.4, *)
  private func refreshManagedGrants(_ identifiers: [String], initial: Bool) {
    for (scope, previous) in Array(managedGrants) {
      // Initial admission already obtains the current identity from the OS.
      if initial && previous.binding == nil && previous.failure == nil { continue }
      // Discard any lookup already in flight when the OS announced a change.
      let grant = ManagedGrant(reference: previous.reference, locked: previous.locked)
      grant.binding = previous.binding
      grant.failure = previous.failure
      managedGrants[scope] = grant
      if identifiers.contains(where: { $0.utf8.elementsEqual(grant.reference.utf8) }) {
        resolveManagedIdentity(scope: scope, grant: grant) { _, _ in }
      } else {
        updateManagedGrant(scope: scope, grant: grant, result: .failure(.revoked))
      }
    }
  }

  @available(iOS 18.4, *)
  private func resolveManagedIdentity(
    scope: ManagedScope, grant: ManagedGrant,
    completion: @escaping (ManagedGrant?, Result<HomeCertificateIdentity, HomeCertificateFailure>) -> Void
  ) {
    Task { [weak self] in
      let result: Result<SecIdentity, HomeCertificateFailure>
      do {
        result = .success(try await HomeManagedCertificateApp().identity(reference: grant.reference))
      } catch {
        result = .failure(error as? HomeCertificateFailure ?? .unavailable)
      }
      guard let self else {
        completion(nil, .failure(.unavailable))
        return
      }
      self.worker.async {
        // Policy replacement, revocation, and destruction invalidate pending work.
        guard self.managedGrants[scope] === grant else {
          completion(nil, .failure(.unavailable))
          return
        }
        let resolved = result.flatMap { value -> Result<HomeCertificateIdentity, HomeCertificateFailure> in
          do { return .success(try HomeCertificateIdentity.managed(value)) }
          catch let failure as HomeCertificateFailure where failure == .expired || failure == .locked {
            return .failure(failure)
          } catch { return .failure(.unavailable) }
        }
        self.updateManagedGrant(scope: scope, grant: grant, result: resolved)
        completion(grant, resolved)
      }
    }
  }

  private func updateManagedGrant(
    scope: ManagedScope, grant: ManagedGrant, result: Result<HomeCertificateIdentity, HomeCertificateFailure>
  ) {
    let previous = grant.binding
    let lastFailure = grant.failure
    switch result {
    case .success(let identity):
      if previous?.fingerprint == identity.fingerprint { return }
      grant.binding = HomeCertificateStoredBinding(identity)
      grant.failure = nil
    case .failure(let failure):
      // A transient lookup failure does not withdraw a grant that still has
      // usable access. The caller opening a fresh endpoint receives the failure.
      if previous != nil && failure != .revoked && failure != .expired { return }
      grant.binding = nil
      grant.failure = failure == .revoked && previous == nil && lastFailure != .revoked ? .unavailable : failure
    }
    retireBindingEndpoints(origin: scope.origin, bindingId: previous?.id, notifyClosure: true)
    if previous != nil || (lastFailure != nil && lastFailure != grant.failure) {
      var event: [String: Any] = ["origin": scope.origin]
      if scope.purpose == .home && previous == nil && grant.binding != nil {
        event["managedHomeGrantAvailable"] = true
      }
      sendEvent("bindingChanged", event)
    }
  }

  @discardableResult
  private func retireBindingEndpoints(origin: String, bindingId: String?, notifyClosure: Bool = false) -> Bool {
    guard let bindingId else { return false }
    var failed = false
    for (handle, listener) in Array(listeners)
      where listener.origin == origin && listener.binding.id == bindingId {
      do {
        try stopEndpoint(handle)
        if notifyClosure { sendEvent("endpointClosed", ["leaseId": handle]) }
      } catch {
        failed = true
        NSLog("Could not retire a Home certificate endpoint")
      }
    }
    return failed
  }

  private func startManagedEndpoint(scope: ManagedScope, grant: ManagedGrant, bindingId: String, promise: Promise) {
    guard #available(iOS 18.4, *) else {
      promise.resolve(HomeCertificateFailure.unsupported.response)
      return
    }
    resolveManagedIdentity(scope: scope, grant: grant) { [weak self] current, result in
      guard let self else { promise.resolve(HomeCertificateFailure.unavailable.response); return }
      self.resolve(promise) {
        let identity = try result.get()
        guard let current, let binding = current.binding, binding.id == bindingId else {
          throw HomeCertificateFailure.unavailable
        }
        return try self.openEndpoint(origin: scope.origin, material: identity.identity, intermediates: identity.chain, binding: binding, managed: true)
      }
    }
  }

  private func choose(origin: String, attempt: String, promise: Promise) {
    guard Self.isOrigin(origin), picker == nil,
          let host = appContext?.utilities?.currentViewController() else {
      promise.resolve(HomeCertificateFailure.unavailable.response)
      return
    }

    let document = CertificateDocumentPicker(origin: origin, attempt: attempt) { [weak self] url in
      guard let self else {
        promise.resolve(["status": "cancelled"])
        return
      }
      self.picker = nil
      guard let url else {
        promise.resolve(["status": "cancelled"])
        return
      }
      self.run(promise) {
        self.files[attempt] = (origin, url)
        do {
          return try self.importFile(origin: origin, attempt: attempt, password: "")
        } catch HomeCertificateFailure.importAuthentication {
          return ["status": "password_required"]
        }
      }
    }
    picker = document
    host.present(document.controller, animated: true)
  }

  private func importFile(origin: String, attempt: String, password: String) throws -> [String: Any] {
    guard let selection = files[attempt], selection.origin == origin else {
      return ["status": "cancelled"]
    }
    let accessible = selection.url.startAccessingSecurityScopedResource()
    defer { if accessible { selection.url.stopAccessingSecurityScopedResource() } }

    let coordinator = NSFileCoordinator()
    var coordinationError: NSError?
    var result: Result<HomeCertificateIdentity, Error>?
    coordinator.coordinate(readingItemAt: selection.url, options: [], error: &coordinationError) { url in
      result = Result {
        try HomeCertificateIdentity.read(data: Data(contentsOf: url, options: .mappedIfSafe), password: password)
      }
    }
    do {
      guard coordinationError == nil, let result else { throw HomeCertificateFailure.unavailable }
      let identity = try result.get()
      files.removeValue(forKey: attempt)
      let binding = HomeCertificateStoredBinding(identity)
      trials[attempt] = Trial(origin: origin, identity: identity, binding: binding)
      return ["status": "selected", "binding": binding.display("available")]
    } catch HomeCertificateFailure.importAuthentication {
      // Retain the selected URL for another native password entry, never the entered password.
      throw HomeCertificateFailure.importAuthentication
    } catch {
      files.removeValue(forKey: attempt)
      throw error
    }
  }

  private func startEndpoint(origin: String, bindingId: String) throws -> [String: Any] {
    guard Self.isOrigin(origin) else { throw HomeCertificateFailure.unavailable }
    let identity: SecIdentity
    let intermediates: [Data]
    let activeBinding: HomeCertificateStoredBinding
    if let trial = trials.values.first(where: { $0.origin == origin && $0.binding.id == bindingId }) {
      identity = trial.identity.identity
      intermediates = trial.identity.chain
      activeBinding = trial.binding
    } else {
      guard let binding = try store.bindings()[origin], binding.id == bindingId,
            let storedIdentity = store.identity(binding) else { throw HomeCertificateFailure.unavailable }
      identity = storedIdentity
      intermediates = try store.chain(binding)
      activeBinding = binding
    }
    return try openEndpoint(origin: origin, material: identity, intermediates: intermediates, binding: activeBinding)
  }

  private func openEndpoint(
    origin: String, material: SecIdentity, intermediates: [Data], binding: HomeCertificateStoredBinding, managed: Bool = false
  ) throws -> [String: Any] {
    guard binding.expiresAt > Date() else { throw HomeCertificateFailure.expired }
    var leaf: SecCertificate?
    var key: SecKey?
    guard SecIdentityCopyCertificate(material, &leaf) == errSecSuccess, let leaf,
          SecIdentityCopyPrivateKey(material, &key) == errSecSuccess, let key
    else { throw HomeCertificateFailure.unavailable }
    let signer = try HomeCertificateSigner(key: key)
    let chain = [SecCertificateCopyData(leaf) as Data] + intermediates
    let opened = try HomeCertificateForwarder.start(origin: origin, chain: chain, expiresAt: binding.expiresAt, signer: signer) { [weak self] handle in
      self?.sendEvent("endpointClosed", ["leaseId": handle])
    }
    listeners[opened.handle] = (origin, binding, opened.port, managed)
    return opened.response
  }

  private func stopEndpoint(_ handle: String) throws {
    guard HomeCertificateForwarder.stop(handle) else { throw HomeCertificateFailure.unavailable }
    if let listener = listeners[handle], !listener.managed, let retired = retiredMaterial[listener.binding.fingerprint] {
      try deleteIfUnused(retired, retaining: store.bindings(), stoppedHandle: handle)
    }
    listeners.removeValue(forKey: handle)
  }

  private func commit(origin: String, attempt: String) throws -> [String: Any] {
    guard let trial = trials[attempt], trial.origin == origin else { throw HomeCertificateFailure.unavailable }
    guard trial.identity.expiresAt > Date() else { throw HomeCertificateFailure.expired }
    var entries = try store.bindings()
    let binding = trial.binding
    if let current = entries[origin], current.fingerprint == binding.fingerprint,
       store.identity(current) != nil {
      guard try store.chain(current) != trial.identity.chain else {
        trials.removeValue(forKey: attempt)
        return ["status": "unchanged"]
      }
      let corrected = HomeCertificateStoredBinding(trial.identity, id: current.id)
      entries[origin] = corrected
      try store.save(entries)
      trials.removeValue(forKey: attempt)
      let cleanupFailed = retireBindingEndpoints(origin: origin, bindingId: current.id)
      sendEvent("bindingChanged", ["origin": origin])
      return [
        "status": "committed", "binding": corrected.display("available"),
        "previousBindingId": current.id, "cleanupFailed": cleanupFailed,
      ]
    }
    let added = try store.store(trial.identity, binding: binding)
    let previous = entries.updateValue(binding, forKey: origin)
    do {
      try store.save(entries)
    } catch {
      if added { try store.remove(binding) }
      throw error
    }
    trials.removeValue(forKey: attempt)
    let displaced: String?
    if let previous {
      displaced = previous.id
    } else {
      // Removing the grant also invalidates a managed lookup already in flight.
      displaced = managedGrants.removeValue(forKey: ManagedScope(origin: origin, purpose: .home))?.binding?.id
    }
    let retirementFailed = retireBindingEndpoints(origin: origin, bindingId: displaced)
    sendEvent("bindingChanged", ["origin": origin])
    let cleanupFailed = cleanup(previous, retaining: entries) || retirementFailed
    return [
      "status": "committed", "binding": binding.display("available"),
      "previousBindingId": displaced.map { $0 as Any } ?? NSNull(), "cleanupFailed": cleanupFailed,
    ]
  }

  private func cleanup(_ binding: HomeCertificateStoredBinding?, retaining entries: [String: HomeCertificateStoredBinding]) -> Bool {
    guard let binding else { return false }
    do {
      try deleteIfUnused(binding, retaining: entries, stoppedHandle: nil)
      return false
    } catch {
      return true
    }
  }

  private func deleteIfUnused(
    _ binding: HomeCertificateStoredBinding,
    retaining entries: [String: HomeCertificateStoredBinding],
    stoppedHandle: String?
  ) throws {
    let fingerprint = binding.fingerprint
    if entries.values.contains(where: { $0.fingerprint == fingerprint }) {
      retiredMaterial.removeValue(forKey: fingerprint)
      return
    }
    // Keep ownership through a failed stop or a failed Keychain deletion.
    retiredMaterial[fingerprint] = binding
    guard !listeners.contains(where: { handle, listener in
      handle != stoppedHandle && !listener.managed && listener.binding.fingerprint == fingerprint
    }) else { return }
    try store.remove(binding)
    retiredMaterial.removeValue(forKey: fingerprint)
  }

  private func run(_ promise: Promise, _ work: @escaping () throws -> Any?) {
    worker.async {
      self.resolve(promise, work)
    }
  }

  private func resolve(_ promise: Promise, _ work: () throws -> Any?) {
    do {
      promise.resolve(try work())
    } catch let failure as HomeCertificateFailure {
      promise.resolve(failure.response)
    } catch {
      promise.resolve(HomeCertificateFailure.unavailable.response)
    }
  }

  private static func isOrigin(_ origin: String) -> Bool {
    guard let url = URLComponents(string: origin) else { return false }
    return url.scheme == "https" && !(url.host?.isEmpty ?? true)
      && url.user == nil && url.password == nil && url.path.isEmpty && url.query == nil && url.fragment == nil
  }
}

private final class CertificateDocumentPicker: NSObject, UIDocumentPickerDelegate {
  let origin: String
  let attempt: String
  let controller: UIDocumentPickerViewController
  private var complete: ((URL?) -> Void)?

  init(origin: String, attempt: String, complete: @escaping (URL?) -> Void) {
    self.origin = origin
    self.attempt = attempt
    self.complete = complete
    let extensions = ["p12", "pfx"].compactMap { UTType(filenameExtension: $0) }
    controller = UIDocumentPickerViewController(forOpeningContentTypes: extensions, asCopy: false)
    super.init()
    controller.delegate = self
    controller.allowsMultipleSelection = false
  }

  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) { finish(urls.first) }
  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { finish(nil) }

  func cancel() {
    finish(nil)
    controller.dismiss(animated: true)
  }

  private func finish(_ url: URL?) {
    let finish = complete
    complete = nil
    finish?(url)
  }
}
