package dev.happier.hardwarekeyboardshortcuts

import android.view.InputDevice
import android.app.Activity
import android.view.KeyCharacterMap
import android.view.KeyEvent
import android.view.inputmethod.BaseInputConnection
import android.widget.EditText
import android.widget.Button
import android.widget.LinearLayout
import android.view.View
import expo.modules.kotlin.modules.Module
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Robolectric
import org.robolectric.annotation.Config
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode
import org.robolectric.annotation.SQLiteMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.LEGACY)
@SQLiteMode(SQLiteMode.Mode.LEGACY)
@ConscryptMode(ConscryptMode.Mode.OFF)
class HardwareCompositionTest {
  private lateinit var module: HappierHardwareKeyboardShortcutsModule

  @Before fun enableRealBridge() {
    module = HappierHardwareKeyboardShortcutsModule()
    // Only the external Expo→JS delivery is suppressed; native admission and consumption stay real.
    Module::class.java.getDeclaredField("moduleEventEmitter\$delegate").apply { isAccessible = true }.set(module, lazyOf(null))
    fun configure(field: String, value: Any) {
      module.javaClass.getDeclaredField(field).apply { isAccessible = true }.set(module, value)
    }
    configure("hardwareKeyEventsEnabled", true)
    configure("hasHardwareKeyListener", true)
    configure("nativeConsumableEventSignatures", setOf("Enter|shift=false|ctrl=false|meta=false|alt=false", "ArrowUp|shift=false|ctrl=false|meta=false|alt=false", "outsideEditable:j|shift=false|ctrl=false|meta=false|alt=false"))
    HappierHardwareKeyboardShortcutsBridge.setModule(module)
    HappierHardwareKeyboardShortcutsBridge.setEnabled(true)
  }

  @After fun disableBridge() { HappierHardwareKeyboardShortcutsBridge.setEnabled(false) }

  private fun event(key: Int) = KeyEvent(0, 0, KeyEvent.ACTION_DOWN, key, 0, 0, 1, 0, 0, InputDevice.SOURCE_KEYBOARD)

  @Test fun releaseMovesPhysicalFocusForwardAndIgnoresAStaleSource() {
    val activity = Robolectric.buildActivity(Activity::class.java).setup()
    val context = activity.get()
    val layout = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
    val editorHost = LinearLayout(context)
    val editor = EditText(context)
    val next = Button(context).apply { isFocusableInTouchMode = true }
    editorHost.addView(editor)
    layout.addView(editorHost)
    layout.addView(next)
    context.setContentView(layout)
    layout.measure(View.MeasureSpec.makeMeasureSpec(400, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(800, View.MeasureSpec.EXACTLY))
    layout.layout(0, 0, 400, 800)
    assertTrue(editor.requestFocus())
    HappierHardwareKeyboardShortcutsBridge.releaseFocusForward(editorHost)
    assertTrue(next.isFocused)
    HappierHardwareKeyboardShortcutsBridge.releaseFocusForward(editorHost)
    assertTrue(next.isFocused)
    activity.pause().stop().destroy()
  }

  @Test fun registeredNavigationLetterStaysWithTheFocusedEditor() {
    val context = RuntimeEnvironment.getApplication()
    val key = event(KeyEvent.KEYCODE_J)
    assertTrue(HappierHardwareKeyboardShortcutsBridge.dispatchKeyEvent(key, Button(context)))
    assertFalse(HappierHardwareKeyboardShortcutsBridge.dispatchKeyEvent(key, EditText(context)))
  }

  @Test fun printableHardwareCharactersKeepTheirCaseSpaceAndFullCodePoint() {
    val printable = HappierHardwareKeyboardShortcutsBridge::printableCharacter
    assertEquals("A", printable('A'.code))
    assertEquals(" ", printable(' '.code))
    assertEquals("é", printable('é'.code))
    assertEquals("😀", printable(0x1F600))
    assertNull(printable(0))
    assertNull(printable('\n'.code))
    assertNull(printable(KeyCharacterMap.COMBINING_ACCENT or '^'.code))
  }

  @Test fun registeredInputKeysStayWithTheImeUntilCompositionEnds() {
    val input = EditText(RuntimeEnvironment.getApplication())
    input.setText("に")
    BaseInputConnection.setComposingSpans(input.text)
    assertFalse(HappierHardwareKeyboardShortcutsBridge.dispatchKeyEvent(event(KeyEvent.KEYCODE_ENTER), input))
    assertFalse(HappierHardwareKeyboardShortcutsBridge.dispatchKeyEvent(event(KeyEvent.KEYCODE_DPAD_UP), input))
    BaseInputConnection.removeComposingSpans(input.text)
    assertTrue(HappierHardwareKeyboardShortcutsBridge.dispatchKeyEvent(event(KeyEvent.KEYCODE_ENTER), input))
    assertTrue(HappierHardwareKeyboardShortcutsBridge.dispatchKeyEvent(event(KeyEvent.KEYCODE_DPAD_UP), input))
  }
}
