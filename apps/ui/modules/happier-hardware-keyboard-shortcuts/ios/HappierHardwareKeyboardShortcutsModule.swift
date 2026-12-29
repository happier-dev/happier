import ExpoModulesCore
import Foundation
import ObjectiveC
import UIKit

private typealias PressesBeganImplementation = @convention(c) (
  AnyObject,
  Selector,
  NSSet,
  UIPressesEvent?
) -> Void

private typealias HardwareKeyHandler = ([String: Any]) -> Void

private enum HardwareKeyboardShortcutMode: Hashable {
  case genericHardwareKey
  case legacyShiftEnter
}

private final class HardwareKeyboardTextViewInterceptor {
  static let shared = HardwareKeyboardTextViewInterceptor()

  private let textInputClassNames = ["RCTUITextView", "RCTUITextField", "HappierComposerTextView"]
  private let originalSelector = #selector(UIResponder.pressesBegan(_:with:))
  private let interceptedSelector = Selector(("happierHardwareKeyboardShortcuts_pressesBegan:withEvent:"))
  private let methodEncoding = "v@:@@"

  private var activeModes = Set<HardwareKeyboardShortcutMode>()
  private var nativeConsumableEventSignatures = Set<String>()
  private var consumableKeyMasks = [String: UInt16]()
  private var unparsedConsumableSignatures = Set<String>()
  private var installedClassNames = Set<String>()
  private var onHardwareKey: HardwareKeyHandler?

  private init() {}

  func setModes(
    _ modes: Set<HardwareKeyboardShortcutMode>,
    nativeConsumableEventSignatures: Set<String>,
    onHardwareKey: HardwareKeyHandler?
  ) {
    dispatchPrecondition(condition: .onQueue(.main))
    activeModes = modes
    if self.nativeConsumableEventSignatures != nativeConsumableEventSignatures {
      self.nativeConsumableEventSignatures = nativeConsumableEventSignatures
      let parsed = Self.compileConsumableSignatures(nativeConsumableEventSignatures)
      self.consumableKeyMasks = parsed.masks
      self.unparsedConsumableSignatures = parsed.unparsed
    }
    self.onHardwareKey = onHardwareKey

    if !modes.isEmpty {
      installIfNeeded()
    }
  }

  private func installIfNeeded() {
    guard installedClassNames.count < textInputClassNames.count else {
      return
    }
    for className in textInputClassNames where !installedClassNames.contains(className) {
      install(className: className)
    }
  }

  private func install(className: String) {
    guard let textViewClass = NSClassFromString(className) else {
      return
    }

    let interceptedBlock: @convention(block) (AnyObject, NSSet, UIPressesEvent?) -> Void = { receiver, presses, event in
      if HardwareKeyboardTextViewInterceptor.shared.handlePresses(receiver: receiver, presses: presses) {
        return
      }

      HardwareKeyboardTextViewInterceptor.callOriginalPressesBegan(
        receiver: receiver,
        selector: HardwareKeyboardTextViewInterceptor.shared.interceptedSelector,
        presses: presses,
        event: event
      )
    }

    let interceptedImplementation = imp_implementationWithBlock(interceptedBlock)
    guard class_addMethod(textViewClass, interceptedSelector, interceptedImplementation, methodEncoding) else {
      if class_getInstanceMethod(textViewClass, interceptedSelector) != nil {
        installedClassNames.insert(className)
      }
      return
    }

    guard
      let originalMethod = class_getInstanceMethod(textViewClass, originalSelector),
      let interceptedMethod = class_getInstanceMethod(textViewClass, interceptedSelector)
    else {
      return
    }

    if class_addMethod(
      textViewClass,
      originalSelector,
      method_getImplementation(interceptedMethod),
      method_getTypeEncoding(interceptedMethod)
    ) {
      class_replaceMethod(
        textViewClass,
        interceptedSelector,
        method_getImplementation(originalMethod),
        method_getTypeEncoding(originalMethod)
      )
    } else {
      method_exchangeImplementations(originalMethod, interceptedMethod)
    }

    installedClassNames.insert(className)
  }

  private func handlePresses(receiver: AnyObject, presses: NSSet) -> Bool {
    guard !activeModes.isEmpty, let onHardwareKey else {
      return false
    }

    guard let responder = receiver as? UIResponder, responder.isFirstResponder else {
      return false
    }

    // UIKit owns marked-text confirmation/cancellation. Returning false calls the
    // original responder without emitting or consuming a Find/composer shortcut.
    if let textInput = receiver as? UITextInput, textInput.markedTextRange != nil {
      return false
    }

    guard let matched = makePayload(presses: presses) else {
      return false
    }

    onHardwareKey(matched.payload)
    return matched.consumed
  }

  // Called at the end of the app's responder chain. An editor or embedded view
  // that handled a press has already had its turn before the delegate sees it.
  func observeUnhandledPresses(_ presses: Set<UIPress>) {
    guard activeModes.contains(.genericHardwareKey), let onHardwareKey, !UIAccessibility.isVoiceOverRunning else {
      return
    }

    for press in presses {
      guard !(press.responder is UIKeyInput),
            let key = press.key,
            key.modifierFlags.intersection([.command, .control]).isEmpty,
            !key.characters.isEmpty,
            key.characters.rangeOfCharacter(from: .controlCharacters) == nil
      else { continue }

      onHardwareKey(keyPayload(key, normalizedKey: normalizeKey(key) ?? key.characters, isEditableTarget: false))
    }
  }

  private func makePayload(presses: NSSet) -> (payload: [String: Any], consumed: Bool)? {
    guard #available(iOS 13.4, *) else {
      return nil
    }

    let hasGenericMode = activeModes.contains(.genericHardwareKey)
    let hasLegacyShiftEnter = activeModes.contains(.legacyShiftEnter)

    for object in presses {
      guard let press = object as? UIPress, let key = press.key else {
        continue
      }
      guard let normalizedKey = normalizeKey(key) else {
        continue
      }

      let flags = key.modifierFlags
      let shift = flags.contains(.shift)
      let ctrl = flags.contains(.control)
      let meta = flags.contains(.command)
      let alt = flags.contains(.alternate)

      let genericMatch = hasGenericMode && isConsumableSignature(
        key: normalizedKey,
        shift: shift,
        ctrl: ctrl,
        meta: meta,
        alt: alt
      )
      let legacyMatch = hasLegacyShiftEnter && normalizedKey == "Enter" && shift && !ctrl && !meta && !alt
      guard genericMatch || legacyMatch else {
        continue
      }

      return (payload: keyPayload(key, normalizedKey: normalizedKey, isEditableTarget: true), consumed: true)
    }

    return nil
  }

  @available(iOS 13.4, *)
  private func keyPayload(_ key: UIKey, normalizedKey: String, isEditableTarget: Bool) -> [String: Any] {
    let flags = key.modifierFlags
    let modifiers: [String: Bool] = [
      "shift": flags.contains(.shift),
      "ctrl": flags.contains(.control),
      "meta": flags.contains(.command),
      "alt": flags.contains(.alternate),
    ]
    return [
      "key": normalizedKey,
      "code": codeName(for: key, normalizedKey: normalizedKey),
      "characters": key.characters,
      "modifiers": modifiers,
      "repeat": false,
      "target": isEditableTarget ? "reactNativeTextInput" : "appDelegate",
      "isEditableTarget": isEditableTarget,
    ]
  }

  @available(iOS 13.4, *)
  private func normalizeKey(_ key: UIKey) -> String? {
    switch key.keyCode {
    case UIKeyboardHIDUsage.keyboardReturnOrEnter, UIKeyboardHIDUsage.keypadEnter:
      return "Enter"
    case UIKeyboardHIDUsage.keyboardEscape:
      return "Escape"
    case UIKeyboardHIDUsage.keyboardUpArrow:
      return "ArrowUp"
    case UIKeyboardHIDUsage.keyboardDownArrow:
      return "ArrowDown"
    case UIKeyboardHIDUsage.keyboardK:
      return "k"
    default:
      if key.characters == "\n" || key.characters == "\r" {
        return "Enter"
      }
      return normalizedPrintableKey(key.charactersIgnoringModifiers)
    }
  }

  @available(iOS 13.4, *)
  private func codeName(for key: UIKey, normalizedKey: String) -> String {
    switch key.keyCode {
    case UIKeyboardHIDUsage.keyboardReturnOrEnter:
      return "Enter"
    case UIKeyboardHIDUsage.keypadEnter:
      return "NumpadEnter"
    case UIKeyboardHIDUsage.keyboardEscape:
      return "Escape"
    case UIKeyboardHIDUsage.keyboardUpArrow:
      return "ArrowUp"
    case UIKeyboardHIDUsage.keyboardDownArrow:
      return "ArrowDown"
    case UIKeyboardHIDUsage.keyboardK:
      return "KeyK"
    default:
      return codeNameForPrintableKey(normalizedKey)
    }
  }

  private func normalizedPrintableKey(_ characters: String) -> String? {
    guard characters.utf8.count == 1, let byte = characters.utf8.first else {
      return nil
    }
    guard byte >= 0x20 && byte < 0x7F else {
      return nil
    }
    if byte >= 0x41 && byte <= 0x5A {
      return String(UnicodeScalar(byte + 32))
    }
    return characters
  }

  private func codeNameForPrintableKey(_ key: String?) -> String {
    guard let key, key.utf8.count == 1, let value = key.utf8.first else {
      return "Unidentified"
    }
    if value >= 0x61 && value <= 0x7A {
      return "Key\(Character(UnicodeScalar(value - 32)))"
    }
    if value >= 0x30 && value <= 0x39 {
      return "Digit\(key)"
    }
    switch key {
    case " ": return "Space"
    case ".": return "Period"
    case "[": return "BracketLeft"
    case "]": return "BracketRight"
    case "/": return "Slash"
    default: return "Unidentified"
    }
  }

  private func isConsumableSignature(key: String, shift: Bool, ctrl: Bool, meta: Bool, alt: Bool) -> Bool {
    if let bits = consumableKeyMasks[key] {
      let mask = (shift ? 1 : 0) | (ctrl ? 2 : 0) | (meta ? 4 : 0) | (alt ? 8 : 0)
      if (bits & (UInt16(1) << mask)) != 0 {
        return true
      }
    }
    if unparsedConsumableSignatures.isEmpty {
      return false
    }
    return unparsedConsumableSignatures.contains(
      "\(key)|shift=\(shift)|ctrl=\(ctrl)|meta=\(meta)|alt=\(alt)"
    )
  }

  private static func compileConsumableSignatures(
    _ signatures: Set<String>
  ) -> (masks: [String: UInt16], unparsed: Set<String>) {
    var masks = [String: UInt16]()
    var unparsed = Set<String>()
    masks.reserveCapacity(signatures.count)
    for signature in signatures {
      let parts = signature.split(separator: "|", omittingEmptySubsequences: false)
      guard parts.count == 5,
            let shift = parseBoolField(parts[1], prefix: "shift="),
            let ctrl = parseBoolField(parts[2], prefix: "ctrl="),
            let meta = parseBoolField(parts[3], prefix: "meta="),
            let alt = parseBoolField(parts[4], prefix: "alt=")
      else {
        unparsed.insert(signature)
        continue
      }
      let key = String(parts[0])
      let mask = (shift ? 1 : 0) | (ctrl ? 2 : 0) | (meta ? 4 : 0) | (alt ? 8 : 0)
      masks[key, default: 0] |= (UInt16(1) << mask)
    }
    return (masks, unparsed)
  }

  private static func parseBoolField(_ part: Substring, prefix: String) -> Bool? {
    guard part.hasPrefix(prefix) else { return nil }
    let value = part.dropFirst(prefix.count)
    if value == "true" { return true }
    if value == "false" { return false }
    return nil
  }

  private static func callOriginalPressesBegan(
    receiver: AnyObject,
    selector: Selector,
    presses: NSSet,
    event: UIPressesEvent?
  ) {
    guard let implementation = class_getMethodImplementation(object_getClass(receiver), selector) else {
      return
    }

    let original = unsafeBitCast(implementation, to: PressesBeganImplementation.self)
    original(receiver, selector, presses, event)
  }
}

public final class HappierHardwareKeyboardShortcutsModule: Module {
  private let interceptor = HardwareKeyboardTextViewInterceptor.shared
  private var hardwareKeyEventsEnabled = false
  private var legacyShiftEnterEnabled = false
  private var nativeConsumableEventSignatures = Set<String>()

  public static func observeUnhandledPresses(_ presses: Set<UIPress>) {
    HardwareKeyboardTextViewInterceptor.shared.observeUnhandledPresses(presses)
  }

  public func definition() -> ModuleDefinition {
    Name("HappierHardwareKeyboardShortcuts")

    Events("hardwareKey", "shiftEnter")

    AsyncFunction("setHardwareKeyEventsEnabled") { [weak self] (enabled: Bool) in
      self?.setHardwareKeyEventsEnabled(enabled)
    }.runOnQueue(.main)

    AsyncFunction("setHardwareKeyConsumableEventSignatures") { [weak self] (signatures: [String]) in
      self?.setHardwareKeyConsumableEventSignatures(signatures)
    }.runOnQueue(.main)

    AsyncFunction("setShiftEnterEnabled") { [weak self] (enabled: Bool) in
      self?.setLegacyShiftEnterEnabled(enabled)
    }.runOnQueue(.main)
  }

  private func setHardwareKeyEventsEnabled(_ enabled: Bool) {
    guard hardwareKeyEventsEnabled != enabled else { return }
    hardwareKeyEventsEnabled = enabled
    updateInterceptorRegistration()
  }

  private func setHardwareKeyConsumableEventSignatures(_ signatures: [String]) {
    let next = Set(signatures)
    guard nativeConsumableEventSignatures != next else { return }
    nativeConsumableEventSignatures = next
    updateInterceptorRegistration()
  }

  private func setLegacyShiftEnterEnabled(_ enabled: Bool) {
    guard legacyShiftEnterEnabled != enabled else { return }
    // Legacy composer wiring only owns pure Shift+Enter. Generic shortcuts must
    // enable genericHardwareKey separately so Cmd/Ctrl+Enter and Escape are not
    // consumed before the registry subscription is installed.
    legacyShiftEnterEnabled = enabled
    updateInterceptorRegistration()
  }

  private func updateInterceptorRegistration() {
    let updateRegistration = { [weak self] in
      guard let self else {
        return
      }
      var modes = Set<HardwareKeyboardShortcutMode>()
      if self.hardwareKeyEventsEnabled {
        modes.insert(.genericHardwareKey)
      }
      if self.legacyShiftEnterEnabled {
        modes.insert(.legacyShiftEnter)
      }

      self.interceptor.setModes(
        modes,
        nativeConsumableEventSignatures: self.nativeConsumableEventSignatures
      ) { [weak self] payload in
        guard let self else {
          return
        }
        if self.hardwareKeyEventsEnabled {
          self.sendEvent("hardwareKey", payload)
        }
        if self.legacyShiftEnterEnabled, Self.isShiftEnter(payload: payload) {
          self.sendEvent("shiftEnter", [:])
        }
      }
    }

    if Thread.isMainThread {
      updateRegistration()
    } else {
      DispatchQueue.main.async(execute: updateRegistration)
    }
  }

  private static func isShiftEnter(payload: [String: Any]) -> Bool {
    guard payload["key"] as? String == "Enter" else {
      return false
    }
    guard let modifiers = payload["modifiers"] as? [String: Bool] else {
      return false
    }
    return modifiers["shift"] == true &&
      modifiers["ctrl"] != true &&
      modifiers["meta"] != true &&
      modifiers["alt"] != true
  }

  deinit {
    DispatchQueue.main.async { [interceptor] in
      interceptor.setModes([], nativeConsumableEventSignatures: [], onHardwareKey: nil)
    }
  }
}
