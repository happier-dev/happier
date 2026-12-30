import ExpoModulesCore
import Foundation

public final class HappierTerminalNativeModule: Module {
  private let writeDecodeQueue = DispatchQueue(label: "dev.happier.terminal.writeDecode", qos: .userInitiated)

  public func definition() -> ModuleDefinition {
    Name("HappierTerminalNative")

    Events("rendererCrash", "surfaceReady", "writeAck", "input", "resize", "link", "selection", "copy", "title", "bell")

    Function("getAvailability") { () -> [String: Any] in
      makeGhosttyRuntimeDiagnostic().availabilityPayload()
    }

    Function("getQaCapabilities") { () -> [String: Any] in
#if HAPPIER_TERMINAL_NATIVE_QA_CRASH_INJECTION
      return ["rendererCrashInjection": true]
#else
      return ["rendererCrashInjection": false]
#endif
    }

    AsyncFunction("qaInjectRendererCrash") { (surfaceId: String) async -> [String: Any] in
#if HAPPIER_TERMINAL_NATIVE_QA_CRASH_INJECTION
      return await MainActor.run {
        guard !surfaceId.isEmpty,
              let view = GhosttySurfaceRegistry.shared.surface(id: surfaceId) else {
          return ["injected": false, "reason": "surface-not-ready"]
        }
        view.injectRendererCrashForQa()
        return ["injected": true, "surfaceId": surfaceId]
      }
#else
      return ["injected": false, "reason": "qa-disabled"]
#endif
    }

    AsyncFunction("createSurface") { (surfaceId: String) async -> [String: Any] in
      await MainActor.run {
        let diagnostic = makeGhosttyRuntimeDiagnostic()
        guard diagnostic.isAvailable else {
          return diagnostic.availabilityPayload()
        }
        guard let view = GhosttySurfaceRegistry.shared.surface(id: surfaceId) else {
          return [
            "available": false,
            "reason": "surface-not-ready",
            "detail": "Native terminal surface is not mounted or has no drawable size.",
          ]
        }
        guard view.prepareSurface() else {
          return [
            "available": false,
            "reason": "surface-not-ready",
            "detail": "Native terminal surface is not mounted or has no drawable size.",
          ]
        }
        return diagnostic.availabilityPayload()
      }
    }

    AsyncFunction("writeBytes") { (surfaceId: String, base64Bytes: String, byteOffset: Int64) async -> [String: Any] in
      await withCheckedContinuation { continuation in
        self.writeDecodeQueue.async {
          let decoded = Data(base64Encoded: base64Bytes)
          DispatchQueue.main.async {
            MainActor.assumeIsolated {
              guard let view = GhosttySurfaceRegistry.shared.surface(id: surfaceId) else {
                continuation.resume(returning: [
                  "accepted": false,
                  "reason": "surface-not-ready",
                  "detail": "Native terminal surface is not mounted.",
                ])
                return
              }
              guard let bytes = decoded else {
                continuation.resume(returning: [
                  "accepted": false,
                  "reason": "invalid-ack",
                  "detail": "Native terminal write payload was not valid base64.",
                ])
                return
              }
              continuation.resume(returning: view.writeBytes(bytes, byteOffset: byteOffset))
            }
          }
        }
      }
    }

    AsyncFunction("writeDisplayText") { (surfaceId: String, text: String) async -> Bool in
      await withCheckedContinuation { continuation in
        self.writeDecodeQueue.async {
          let bytes = Data(text.utf8)
          DispatchQueue.main.async {
            MainActor.assumeIsolated {
              continuation.resume(returning: GhosttySurfaceRegistry.shared.surface(id: surfaceId)?.writeDisplayBytes(bytes) ?? false)
            }
          }
        }
      }
    }

    AsyncFunction("resizeSurface") { (surfaceId: String, cols: Int, rows: Int) async -> Void in
      await MainActor.run {
        GhosttySurfaceRegistry.shared.surface(id: surfaceId)?.resize(cols: cols, rows: rows)
      }
    }

    AsyncFunction("focusSurface") { (surfaceId: String) async -> Void in
      await MainActor.run {
        GhosttySurfaceRegistry.shared.surface(id: surfaceId)?.focusSurface()
      }
    }

    AsyncFunction("clearSurface") { (surfaceId: String) async -> Void in
      await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
        self.writeDecodeQueue.async {
          DispatchQueue.main.async {
            MainActor.assumeIsolated {
              GhosttySurfaceRegistry.shared.surface(id: surfaceId)?.clearSurface()
              continuation.resume()
            }
          }
        }
      }
    }

    AsyncFunction("disposeSurface") { (surfaceId: String) async -> Void in
      await MainActor.run {
        GhosttySurfaceRegistry.shared.surface(id: surfaceId)?.disposeSurface()
      }
    }

    AsyncFunction("sendArrow") { (surfaceId: String, direction: String, ctrl: Bool, alt: Bool) async -> Bool in
      await MainActor.run {
        GhosttySurfaceRegistry.shared.surface(id: surfaceId)?.sendArrow(direction, ctrl: ctrl, alt: alt) ?? false
      }
    }

    AsyncFunction("copySelection") { (surfaceId: String) async -> [String: Any] in
      await MainActor.run {
        GhosttySurfaceRegistry.shared.surface(id: surfaceId)?.copySelection() ?? [
          "copied": false,
          "reason": "surface-not-ready",
        ]
      }
    }

    View(GhosttySurfaceView.self) {
      ViewName("HappierTerminalNativeView")

      Prop("surfaceId") { [weak self] (view: GhosttySurfaceView, surfaceId: String) in
        view.setEventEmitter { [weak self] eventName, payload in
          self?.sendEvent(eventName, payload)
        }
        view.surfaceId = surfaceId
      }

      Prop("fontSize", 14.0) { (view: GhosttySurfaceView, fontSize: Double) in
        view.fontSize = fontSize
      }

      Prop("lineHeightPx", 18.0) { (view: GhosttySurfaceView, lineHeightPx: Double) in
        view.lineHeightPx = lineHeightPx
      }

      Prop("accessibilitySummary") { (view: GhosttySurfaceView, accessibilitySummary: String) in
        view.accessibilitySummary = accessibilitySummary
      }

      Prop("accessibilityAccepted", false) { (view: GhosttySurfaceView, accessibilityAccepted: Bool) in
        view.accessibilityAccepted = accessibilityAccepted
      }

      Prop("accessibilityTerminalLabel") { (view: GhosttySurfaceView, value: String) in
        view.accessibilityTerminalLabel = value
      }

      Prop("accessibilityFallbackValue") { (view: GhosttySurfaceView, value: String) in
        view.accessibilityFallbackValue = value
      }

      Prop("accessibilityFocusActionLabel") { (view: GhosttySurfaceView, value: String) in
        view.accessibilityFocusActionLabel = value
      }

      Prop("accessibilityCopySelectionActionLabel") { (view: GhosttySurfaceView, value: String) in
        view.accessibilityCopySelectionActionLabel = value
      }

      Prop("accessibilitySelectAllActionLabel") { (view: GhosttySurfaceView, value: String) in
        view.accessibilitySelectAllActionLabel = value
      }

      Prop("accessibilityOpenLinkActionLabel") { (view: GhosttySurfaceView, value: String) in
        view.accessibilityOpenLinkActionLabel = value
      }
    }
  }
}
