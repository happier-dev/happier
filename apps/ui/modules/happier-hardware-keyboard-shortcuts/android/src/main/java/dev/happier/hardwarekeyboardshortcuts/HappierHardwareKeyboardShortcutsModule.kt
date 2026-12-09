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
      hardwareKeyEventsEnabled = enabled
      updateBridgeRegistration()
    }

    AsyncFunction("setHardwareKeyConsumableEventSignatures") { signatures: List<String> ->
      nativeConsumableEventSignatures = signatures.toSet()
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
    return signatures.contains(signatureForKey(key, shift, ctrl, meta, alt))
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
