package dev.happier.hardwarekeyboardshortcuts

import android.view.InputDevice
import android.view.KeyCharacterMap
import android.view.KeyEvent
import android.view.View
import android.view.inputmethod.BaseInputConnection
import android.webkit.WebView
import android.widget.EditText
import java.lang.ref.WeakReference

object HappierHardwareKeyboardShortcutsBridge {
  private val LOWER_LETTER_KEYS = Array(26) { ('a'.code + it).toChar().toString() }
  private val DIGIT_KEYS = Array(10) { ('0'.code + it).toChar().toString() }
  private val CODE_LETTER_NAMES = Array(26) { "Key${('A'.code + it).toChar()}" }
  private val CODE_DIGIT_NAMES = Array(10) { "Digit${('0'.code + it).toChar()}" }

  @Volatile
  private var enabled = false

  @Volatile
  private var moduleRef: WeakReference<HappierHardwareKeyboardShortcutsModule>? = null

  fun setModule(module: HappierHardwareKeyboardShortcutsModule) {
    moduleRef = WeakReference(module)
  }

  fun setEnabled(nextEnabled: Boolean) {
    enabled = nextEnabled
  }

  fun releaseFocusForward(source: View?): Boolean {
    // A React host can wrap the focused native control. Traverse from that control,
    // and ignore a delayed release once focus has already left the source host.
    val focused = source?.findFocus() ?: return false
    return focused.focusSearch(View.FOCUS_FORWARD)?.requestFocus() ?: false
  }

  fun dispatchKeyEvent(event: KeyEvent, focusedView: View?): Boolean {
    if (!enabled || event.action != KeyEvent.ACTION_DOWN) return false
    if (event.deviceId == KeyCharacterMap.VIRTUAL_KEYBOARD || (event.flags and KeyEvent.FLAG_SOFT_KEYBOARD) != 0) return false
    if (!event.isFromSource(InputDevice.SOURCE_KEYBOARD)) return false

    // Native IME navigation/commit/cancel must precede the configured host shortcuts.
    if (focusedView is EditText && BaseInputConnection.getComposingSpanStart(focusedView.text) >= 0 &&
      isImeComposingNavigationKey(event.keyCode)) return false

    val module = moduleRef?.get() ?: return false
    if (!module.canReceiveHardwareKeyEvents()) return false
    val shift = event.isShiftPressed
    val ctrl = event.isCtrlPressed
    val meta = event.isMetaPressed
    val alt = event.isAltPressed
    // Activity.currentFocus is the canonical focused native View. ReactEditText
    // reports itself as a text editor through this platform API.
    val isEditableTarget = focusedView?.onCheckIsTextEditor() == true
    // The terminal and browser forward keys from their focused WebView.
    val unicode = if (!isEditableTarget && focusedView !is WebView) event.getUnicodeChar(event.metaState) else 0
    if ((unicode and KeyCharacterMap.COMBINING_ACCENT) != 0) return false
    val characters = printableCharacter(unicode)
    val key = normalizedKey(event.keyCode) ?: characters ?: return false
    val consumed = module.shouldConsumeHardwareKey(key, shift, ctrl, meta, alt, isEditableTarget)
    // Focused input keys (plain Return and arrows) are admitted by the same
    // provider configuration that decides whether Android consumes them.
    // Unmodified/Shift-only printable characters typed into an editable target
    // stay native without allocating payloads or crossing the JS bridge unless
    // explicitly registered in nativeConsumableEventSignatures.
    if (!shouldEmit(key, shift, ctrl, meta, alt, isEditableTarget) && !consumed) return false
    val modifiers = HashMap<String, Boolean>(6).apply {
      put("shift", shift)
      put("ctrl", ctrl)
      put("meta", meta)
      put("alt", alt)
    }
    val payload = HashMap<String, Any>(10).apply {
      put("key", key)
      put("code", codeName(event.keyCode))
      if (characters != null) put("characters", characters)
      put("modifiers", modifiers)
      put("repeat", event.repeatCount > 0)
      put("target", if (characters == null) "activity" else "activityPrintable")
      put("isEditableTarget", isEditableTarget)
    }
    module.emitHardwareKey(payload)
    return consumed
  }

  private fun normalizedKey(keyCode: Int): String? = when (keyCode) {
    KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> "Enter"
    KeyEvent.KEYCODE_ESCAPE -> "Escape"
    KeyEvent.KEYCODE_DPAD_UP -> "ArrowUp"
    KeyEvent.KEYCODE_DPAD_DOWN -> "ArrowDown"
    KeyEvent.KEYCODE_K -> "k"
    else -> normalizedPrintableKey(keyCode)
  }

  private fun codeName(keyCode: Int): String = when (keyCode) {
    KeyEvent.KEYCODE_ENTER -> "Enter"
    KeyEvent.KEYCODE_NUMPAD_ENTER -> "NumpadEnter"
    KeyEvent.KEYCODE_ESCAPE -> "Escape"
    KeyEvent.KEYCODE_DPAD_UP -> "ArrowUp"
    KeyEvent.KEYCODE_DPAD_DOWN -> "ArrowDown"
    KeyEvent.KEYCODE_K -> "KeyK"
    else -> codeNameForPrintableKey(keyCode)
  }

  private fun normalizedPrintableKey(keyCode: Int): String? = when {
    keyCode in KeyEvent.KEYCODE_A..KeyEvent.KEYCODE_Z -> LOWER_LETTER_KEYS[keyCode - KeyEvent.KEYCODE_A]
    keyCode in KeyEvent.KEYCODE_0..KeyEvent.KEYCODE_9 -> DIGIT_KEYS[keyCode - KeyEvent.KEYCODE_0]
    keyCode == KeyEvent.KEYCODE_PERIOD -> "."
    keyCode == KeyEvent.KEYCODE_LEFT_BRACKET -> "["
    keyCode == KeyEvent.KEYCODE_RIGHT_BRACKET -> "]"
    keyCode == KeyEvent.KEYCODE_SLASH -> "/"
    else -> null
  }

  private fun codeNameForPrintableKey(keyCode: Int): String = when {
    keyCode in KeyEvent.KEYCODE_A..KeyEvent.KEYCODE_Z -> CODE_LETTER_NAMES[keyCode - KeyEvent.KEYCODE_A]
    keyCode in KeyEvent.KEYCODE_0..KeyEvent.KEYCODE_9 -> CODE_DIGIT_NAMES[keyCode - KeyEvent.KEYCODE_0]
    keyCode == KeyEvent.KEYCODE_SPACE -> "Space"
    keyCode == KeyEvent.KEYCODE_PERIOD -> "Period"
    keyCode == KeyEvent.KEYCODE_LEFT_BRACKET -> "BracketLeft"
    keyCode == KeyEvent.KEYCODE_RIGHT_BRACKET -> "BracketRight"
    keyCode == KeyEvent.KEYCODE_SLASH -> "Slash"
    else -> "Unidentified"
  }

  internal fun printableCharacter(unicode: Int): String? =
    if (!Character.isValidCodePoint(unicode) || Character.isISOControl(unicode)) null
    else String(Character.toChars(unicode))

  private fun shouldEmit(
    key: String,
    shift: Boolean,
    ctrl: Boolean,
    meta: Boolean,
    alt: Boolean,
    isEditableTarget: Boolean,
  ): Boolean {
    return when {
      key == "Escape" -> true
      key == "Enter" -> shift || ctrl || meta
      Character.codePointCount(key, 0, key.length) == 1 -> !isEditableTarget || ctrl || meta || alt
      else -> false
    }
  }

  private fun isImeComposingNavigationKey(keyCode: Int): Boolean = when (keyCode) {
    KeyEvent.KEYCODE_ENTER,
    KeyEvent.KEYCODE_NUMPAD_ENTER,
    KeyEvent.KEYCODE_DPAD_UP,
    KeyEvent.KEYCODE_DPAD_DOWN,
    KeyEvent.KEYCODE_DPAD_LEFT,
    KeyEvent.KEYCODE_DPAD_RIGHT,
    KeyEvent.KEYCODE_TAB,
    KeyEvent.KEYCODE_ESCAPE,
    KeyEvent.KEYCODE_DEL,
    KeyEvent.KEYCODE_FORWARD_DEL -> true
    else -> false
  }
}
