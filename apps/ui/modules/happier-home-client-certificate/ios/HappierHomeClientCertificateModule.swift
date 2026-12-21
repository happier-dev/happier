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
    let requiresUnboundOrigin: Bool
  }

  private let worker = DispatchQueue(label: "dev.happier.home-client-certificate", qos: .userInitiated)
  private let store = HomeCertificateStore()
  private var picker: CertificateDocumentPicker? // Main queue only.
  private var files: [String: (origin: String, url: URL)] = [:] // Worker queue only.
  private var trials: [String: Trial] = [:]
  private var listeners: [String: (origin: String, binding: HomeCertificateStoredBinding, port: Int)] = [:]
  private var retiredMaterial: [String: HomeCertificateStoredBinding] = [:]

  public func definition() -> ModuleDefinition {
    Name("HappierHomeClientCertificate")
    Events("bindingChanged", "endpointClosed")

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
      self.run(promise) { try self.startEndpoint(origin: origin, bindingId: bindingId) }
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

    AsyncFunction("stageReuse") { (sourceOrigin: String, sourceBindingId: String, targetOrigin: String, attempt: String, promise: Promise) in
      self.run(promise) {
        guard Self.isOrigin(sourceOrigin), Self.isOrigin(targetOrigin), sourceOrigin != targetOrigin,
              self.trials[attempt] == nil else { throw HomeCertificateFailure.unavailable }
        let entries = try self.store.bindings()
        guard entries[targetOrigin] == nil else { throw HomeCertificateFailure.unavailable }
        let identity: HomeCertificateIdentity
        if let source = self.trials.values.first(where: { $0.origin == sourceOrigin && $0.binding.id == sourceBindingId }) {
          identity = source.identity
        } else {
          guard let source = entries[sourceOrigin], source.id == sourceBindingId,
                let saved = self.store.identity(source) else { throw HomeCertificateFailure.unavailable }
          identity = try HomeCertificateIdentity(identity: saved, chainData: self.store.chain(source))
        }
        guard identity.expiresAt > Date() else { throw HomeCertificateFailure.expired }
        let binding = HomeCertificateStoredBinding(identity)
        self.trials[attempt] = Trial(origin: targetOrigin, identity: identity, binding: binding, requiresUnboundOrigin: true)
        return ["status": "selected", "binding": binding.display("available")]
      }
    }

    AsyncFunction("removeBinding") { (origin: String, promise: Promise) in
      self.run(promise) {
        guard Self.isOrigin(origin) else { throw HomeCertificateFailure.unavailable }
        var entries = try self.store.bindings()
        let previous = entries.removeValue(forKey: origin)
        if previous != nil {
          try self.store.save(entries)
          self.sendEvent("bindingChanged", ["origin": origin])
        }
        let cleanupFailed = self.cleanup(previous, retaining: entries)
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
      trials[attempt] = Trial(origin: origin, identity: identity, binding: binding, requiresUnboundOrigin: false)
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
    guard activeBinding.expiresAt > Date() else { throw HomeCertificateFailure.expired }
    var leaf: SecCertificate?
    var key: SecKey?
    guard SecIdentityCopyCertificate(identity, &leaf) == errSecSuccess, let leaf,
          SecIdentityCopyPrivateKey(identity, &key) == errSecSuccess, let key
    else { throw HomeCertificateFailure.unavailable }
    let signer = try HomeCertificateSigner(key: key)
    let chain = [SecCertificateCopyData(leaf) as Data] + intermediates
    let opened = try HomeCertificateForwarder.start(origin: origin, chain: chain, expiresAt: activeBinding.expiresAt, signer: signer) { [weak self] handle in
      self?.sendEvent("endpointClosed", ["leaseId": handle])
    }
    listeners[opened.handle] = (origin, activeBinding, opened.port)
    return opened.response
  }

  private func stopEndpoint(_ handle: String) throws {
    guard HomeCertificateForwarder.stop(handle) else { throw HomeCertificateFailure.unavailable }
    if let listener = listeners[handle], let retired = retiredMaterial[listener.binding.fingerprint] {
      try deleteIfUnused(retired, retaining: store.bindings(), stoppedHandle: handle)
    }
    listeners.removeValue(forKey: handle)
  }

  private func commit(origin: String, attempt: String) throws -> [String: Any] {
    guard let trial = trials[attempt], trial.origin == origin else { throw HomeCertificateFailure.unavailable }
    guard trial.identity.expiresAt > Date() else { throw HomeCertificateFailure.expired }
    var entries = try store.bindings()
    if trial.requiresUnboundOrigin && entries[origin] != nil { throw HomeCertificateFailure.unavailable }
    let binding = trial.binding
    if let current = entries[origin], current.fingerprint == binding.fingerprint,
       store.identity(current) != nil {
      trials.removeValue(forKey: attempt)
      return ["status": "committed", "binding": current.display("available"), "previousBindingId": NSNull()]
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
    sendEvent("bindingChanged", ["origin": origin])
    let cleanupFailed = cleanup(previous, retaining: entries)
    return [
      "status": "committed", "binding": binding.display("available"),
      "previousBindingId": previous.map { $0.id as Any } ?? NSNull(), "cleanupFailed": cleanupFailed,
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
      handle != stoppedHandle && listener.binding.fingerprint == fingerprint
    }) else { return }
    try store.remove(binding)
    retiredMaterial.removeValue(forKey: fingerprint)
  }

  private func run(_ promise: Promise, _ work: @escaping () throws -> Any?) {
    worker.async {
      do {
        promise.resolve(try work())
      } catch let failure as HomeCertificateFailure {
        promise.resolve(failure.response)
      } catch {
        promise.resolve(HomeCertificateFailure.unavailable.response)
      }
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
