package dev.happier.hardwarekeyboardshortcuts

import android.content.Context
import android.hardware.input.InputManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.InputDevice
import android.view.View
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class HappierHardwareKeyboardShortcutsModule : Module() {
  @Volatile
  private var hardwareKeyEventsEnabled = false

  @Volatile
  private var hasHardwareKeyListener = false

  @Volatile
  private var nativeConsumableEventSignatures = emptySet<String>()

  @Volatile
  private var cachedSignatureSet: Set<String>? = null

  @Volatile
  private var cachedKeyModifierMasks: Map<String, Int> = emptyMap()

  @Volatile
  private var cachedUnparsedSignatures: Set<String> = emptySet()

  @Volatile
  private var lastKeyboardPresence: Boolean? = null

  private var observedInputManager: InputManager? = null
  private val inputDeviceListener = object : InputManager.InputDeviceListener {
    override fun onInputDeviceAdded(deviceId: Int) = publishKeyboardPresence()
    override fun onInputDeviceChanged(deviceId: Int) = publishKeyboardPresence()
    override fun onInputDeviceRemoved(deviceId: Int) = publishKeyboardPresence()
  }

  override fun definition() = ModuleDefinition {
    Name("HappierHardwareKeyboardShortcuts")

    Events("hardwareKey", "hardwareKeyboardPresenceChanged")

    Function("hasPhysicalKeyboard") {
      lastKeyboardPresence ?: inputManager()?.let(::hasPhysicalKeyboard)
    }

    OnStartObserving("hardwareKeyboardPresenceChanged") {
      startObservingKeyboardPresence()
    }

    OnStopObserving("hardwareKeyboardPresenceChanged") {
      stopObservingKeyboardPresence()
    }

    OnDestroy {
      stopObservingKeyboardPresence()
    }

    // Expo calls these at first-listener/zero-listener boundaries; the bridge
    // must not consume Activity keys unless JS has a live native listener.
    OnStartObserving("hardwareKey") {
      hasHardwareKeyListener = true
      updateBridgeRegistration()
    }

    OnStopObserving("hardwareKey") {
      hasHardwareKeyListener = false
      updateBridgeRegistration()
    }

    AsyncFunction("setHardwareKeyEventsEnabled") { enabled: Boolean ->
      if (hardwareKeyEventsEnabled != enabled) {
        hardwareKeyEventsEnabled = enabled
        updateBridgeRegistration()
      }
    }

    AsyncFunction("setHardwareKeyConsumableEventSignatures") { signatures: List<String> ->
      val next = signatures.toSet()
      if (nativeConsumableEventSignatures != next) {
        nativeConsumableEventSignatures = next
        compileSignatureCache(next)
      }
    }

    AsyncFunction("releaseFocusForward") { reactTag: Int ->
      // Resolve through React so editors inside native Modal windows are included.
      HappierHardwareKeyboardShortcutsBridge.releaseFocusForward(appContext.findView<View>(reactTag))
    }.runOnQueue(Queues.MAIN)
  }

  private fun inputManager() =
    appContext.reactContext?.getSystemService(Context.INPUT_SERVICE) as? InputManager

  private fun hasPhysicalKeyboard(manager: InputManager): Boolean =
    manager.inputDeviceIds.any { id ->
      val device = manager.getInputDevice(id) ?: return@any false
      !device.isVirtual && device.supportsSource(InputDevice.SOURCE_KEYBOARD) &&
        (Build.VERSION.SDK_INT < 27 || device.isEnabled) &&
        (device.keyboardType == InputDevice.KEYBOARD_TYPE_ALPHABETIC ||
          (Build.VERSION.SDK_INT >= 29 && device.isExternal))
    }

  @Synchronized
  private fun startObservingKeyboardPresence() {
    val manager = inputManager() ?: return
    observedInputManager = manager
    manager.registerInputDeviceListener(inputDeviceListener, Handler(Looper.getMainLooper()))
    publishKeyboardPresence()
  }

  @Synchronized
  private fun publishKeyboardPresence() {
    val manager = observedInputManager ?: return
    val present = hasPhysicalKeyboard(manager)
    if (present == lastKeyboardPresence) return
    lastKeyboardPresence = present
    sendEvent("hardwareKeyboardPresenceChanged", emptyMap<String, Any>())
  }

  @Synchronized
  private fun stopObservingKeyboardPresence() {
    observedInputManager?.unregisterInputDeviceListener(inputDeviceListener)
    observedInputManager = null
    lastKeyboardPresence = null
  }

  fun canReceiveHardwareKeyEvents(): Boolean = hardwareKeyEventsEnabled && hasHardwareKeyListener

  fun emitHardwareKey(payload: Map<String, Any>) {
    sendEvent("hardwareKey", payload)
  }

  fun shouldConsumeHardwareKey(payload: Map<String, Any>): Boolean =
    nativeConsumableEventSignatures.contains(signatureForPayload(payload))

  fun shouldConsumeHardwareKey(
    key: String,
    shift: Boolean,
    ctrl: Boolean,
    meta: Boolean,
    alt: Boolean,
  ): Boolean {
    val signatures = nativeConsumableEventSignatures
    if (signatures.isEmpty()) return false
    if (signatures !== cachedSignatureSet) {
      compileSignatureCache(signatures)
    }
    val bits = cachedKeyModifierMasks[key]
    if (bits != null) {
      val mask = (if (shift) 1 else 0) or (if (ctrl) 2 else 0) or (if (meta) 4 else 0) or (if (alt) 8 else 0)
      if ((bits and (1 shl mask)) != 0) return true
    }
    val unparsed = cachedUnparsedSignatures
    if (unparsed.isEmpty()) return false
    return unparsed.contains(signatureForKey(key, shift, ctrl, meta, alt))
  }

  private fun compileSignatureCache(signatures: Set<String>) {
    if (signatures.isEmpty()) {
      cachedKeyModifierMasks = emptyMap()
      cachedUnparsedSignatures = emptySet()
      cachedSignatureSet = signatures
      return
    }
    val masks = HashMap<String, Int>(signatures.size)
    var unparsed: HashSet<String>? = null
    for (signature in signatures) {
      val p1 = signature.indexOf('|')
      if (p1 <= 0) {
        (unparsed ?: HashSet<String>().also { unparsed = it }).add(signature)
        continue
      }
      val p2 = signature.indexOf('|', p1 + 1)
      val p3 = if (p2 > 0) signature.indexOf('|', p2 + 1) else -1
      val p4 = if (p3 > 0) signature.indexOf('|', p3 + 1) else -1
      val p5 = if (p4 > 0) signature.indexOf('|', p4 + 1) else -1
      if (p2 < 0 || p3 < 0 || p4 < 0 || p5 >= 0) {
        (unparsed ?: HashSet<String>().also { unparsed = it }).add(signature)
        continue
      }
      val shift = parseBoolField(signature, p1 + 1, p2, "shift=")
      val ctrl = parseBoolField(signature, p2 + 1, p3, "ctrl=")
      val meta = parseBoolField(signature, p3 + 1, p4, "meta=")
      val alt = parseBoolField(signature, p4 + 1, signature.length, "alt=")
      if (shift == null || ctrl == null || meta == null || alt == null) {
        (unparsed ?: HashSet<String>().also { unparsed = it }).add(signature)
        continue
      }
      val key = signature.substring(0, p1)
      val mask = (if (shift) 1 else 0) or (if (ctrl) 2 else 0) or (if (meta) 4 else 0) or (if (alt) 8 else 0)
      masks[key] = (masks[key] ?: 0) or (1 shl mask)
    }
    cachedKeyModifierMasks = masks
    cachedUnparsedSignatures = unparsed ?: emptySet()
    cachedSignatureSet = signatures
  }

  private fun parseBoolField(value: String, start: Int, end: Int, prefix: String): Boolean? {
    val prefixLen = prefix.length
    val len = end - start
    if (len < prefixLen || !value.regionMatches(start, prefix, 0, prefixLen)) return null
    val valStart = start + prefixLen
    val valLen = end - valStart
    if (valLen == 4 && value.regionMatches(valStart, "true", 0, 4)) return true
    if (valLen == 5 && value.regionMatches(valStart, "false", 0, 5)) return false
    return null
  }

  private fun signatureForPayload(payload: Map<String, Any>): String {
    val key = payload["key"] as? String ?: "Unidentified"
    val modifiers = payload["modifiers"] as? Map<*, *> ?: emptyMap<String, Boolean>()
    return signatureForKey(
      key = key,
      shift = modifiers["shift"] == true,
      ctrl = modifiers["ctrl"] == true,
      meta = modifiers["meta"] == true,
      alt = modifiers["alt"] == true,
    )
  }

  private fun signatureForKey(
    key: String,
    shift: Boolean,
    ctrl: Boolean,
    meta: Boolean,
    alt: Boolean,
  ): String = "$key|shift=$shift|ctrl=$ctrl|meta=$meta|alt=$alt"

  private fun updateBridgeRegistration() {
    HappierHardwareKeyboardShortcutsBridge.setModule(this)
    HappierHardwareKeyboardShortcutsBridge.setEnabled(canReceiveHardwareKeyEvents())
  }
}
