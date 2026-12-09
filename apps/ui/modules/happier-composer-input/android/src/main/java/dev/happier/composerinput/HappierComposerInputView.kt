package dev.happier.composerinput

import android.content.Context
import android.view.ViewGroup
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import com.facebook.react.bridge.ReactContext
import com.facebook.react.modules.core.DeviceEventManagerModule
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

internal class HappierComposerInputView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onComposerChange by EventDispatcher<Map<String, Any>>()
  private val onComposerHistoryDiscard by EventDispatcher<Map<String, Any>>()
  private val onComposerSelection by EventDispatcher<Map<String, Any>>()
  private val onComposerKeyPress by EventDispatcher<Map<String, Any>>()
  private val onComposerSubmitEditing by EventDispatcher<Map<String, Any>>()
  private val onComposerFocus by EventDispatcher<Map<String, Any>>()
  private val onComposerBlur by EventDispatcher<Map<String, Any>>()
  private val onComposerContentHeightChange by EventDispatcher<Map<String, Any>>()
  private val onComposerScroll by EventDispatcher<Map<String, Any>>()
  private val onComposerReferencePress by EventDispatcher<Map<String, Any>>()
  private val onComposerDecorationPress by EventDispatcher<Map<String, Any>>()
  private val onComposerAttachmentDrop by EventDispatcher<Map<String, Any>>()
  private val onComposerPaste by EventDispatcher<Map<String, Any>>()
  val editor = ComposerEditText(context)
  private var autoFocus = false
  private var editable: Boolean? = null
  private var initialScrollY = 0.0
  private var scrollRestoreToken: String? = null
  private var controlledValue: String? = null
  private var mostRecentEventCount = 0
  private var controlledReferences: List<Map<String, Any?>>? = null
  private var controlledDecorations: List<Map<String, Any?>>? = null

  override val shouldUseAndroidLayout = true

  init {
    orientation = VERTICAL
    editor.id = View.generateViewId()
    addView(editor, LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    editor.onComposerChange = { text, selection, eventCount, history ->
      val payload = HashMap<String, Any>(8)
      payload["text"] = text
      payload["selection"] = selection
      payload["eventCount"] = eventCount
      payload["nativeInputTag"] = editor.id
      payload["references"] = editor.referenceSnapshots()
      putCaret(payload)
      if (history != null) payload["history"] = history
      onComposerChange(payload)
    }
    editor.onComposerHistoryDiscard = { ids -> onComposerHistoryDiscard(mapOf("ids" to ids)) }
    editor.onComposerSelection = { selection ->
      val payload = HashMap<String, Any>(4)
      payload["selection"] = selection
      payload["nativeInputTag"] = editor.id
      putCaret(payload)
      onComposerSelection(payload)
    }
    editor.onComposerKey = { event -> onComposerKeyPress(event) }
    editor.onHardwareBack = {
      val back = (appContext.reactContext as? ReactContext)?.getNativeModule(DeviceEventManagerModule::class.java)
      if (back == null) false else {
        // Preserve RN's listener ordering; the active pane still owns closing.
        back.emitHardwareBackPressed()
        hideEditorKeyboard()
        true
      }
    }
    editor.onComposerSubmit = { event -> onComposerSubmitEditing(event) }
    editor.onComposerReference = { ref -> onComposerReferencePress(mapOf("ref" to ref)) }
    editor.onComposerDecoration = { url -> onComposerDecorationPress(mapOf("url" to url)) }
    editor.onComposerAttachmentDrop = { payload -> onComposerAttachmentDrop(payload) }
    editor.onComposerPaste = { payload -> onComposerPaste(payload) }
    editor.onComposerHeight = { height -> onComposerContentHeightChange(mapOf("height" to height)) }
    editor.onComposerScroll = { y ->
      val payload = HashMap<String, Any>(4)
      payload["y"] = y
      putCaret(payload)
      onComposerScroll(payload)
    }
    editor.setOnFocusChangeListener { _, focused ->
      if (focused) {
        val payload = HashMap<String, Any>(4)
        payload["nativeInputTag"] = editor.id
        putCaret(payload)
        onComposerFocus(payload)
      } else {
        onComposerBlur(emptyMap())
      }
    }
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
  }

  private fun putCaret(payload: MutableMap<String, Any>) {
    val rect = editor.caretRect() ?: return
    payload["caretRect"] = mapOf(
      "left" to rect.getValue("x"),
      "top" to rect.getValue("y"),
      "height" to rect.getValue("height"),
    )
  }

  fun stageValue(value: String) { controlledValue = value }
  fun stageEventCount(value: Int) { mostRecentEventCount = value }
  fun stageReferences(value: List<Map<String, Any?>>) { controlledReferences = value }
  fun stageDecorations(value: List<Map<String, Any?>>) { controlledDecorations = value }
  fun applyControlledProps() {
    if (controlledValue == null && controlledReferences == null && controlledDecorations == null) return
    editor.setControlledDocument(controlledValue, mostRecentEventCount, controlledReferences, controlledDecorations)
    controlledValue = null
    controlledReferences = null
    controlledDecorations = null
  }

  fun focusEditor() {
    if (editor.requestFocus()) (context.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager).showSoftInput(editor, InputMethodManager.SHOW_IMPLICIT)
  }

  fun blurEditor() {
    editor.clearFocus()
    hideEditorKeyboard()
  }

  private fun hideEditorKeyboard() {
    (context.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager).hideSoftInputFromWindow(editor.windowToken, 0)
  }

  fun setEditable(enabled: Boolean) {
    if (editable == enabled) return
    editable = enabled
    editor.isFocusable = enabled
    editor.isFocusableInTouchMode = enabled
    editor.isCursorVisible = enabled
    editor.isEnabled = enabled
  }

  fun setAutoFocus(enabled: Boolean) {
    val changed = autoFocus != enabled
    autoFocus = enabled
    if (enabled && changed && isAttachedToWindow) post { focusEditor() }
  }

  fun setReturnKeyType(value: String) {
    val action = when (value) {
      "done" -> EditorInfo.IME_ACTION_DONE
      "go" -> EditorInfo.IME_ACTION_GO
      "next" -> EditorInfo.IME_ACTION_NEXT
      "previous" -> EditorInfo.IME_ACTION_PREVIOUS
      "search" -> EditorInfo.IME_ACTION_SEARCH
      "send" -> EditorInfo.IME_ACTION_SEND
      else -> EditorInfo.IME_ACTION_NONE
    }
    val nextImeOptions = action or EditorInfo.IME_FLAG_NO_EXTRACT_UI
    if (editor.imeOptions != nextImeOptions) editor.imeOptions = nextImeOptions
  }

  fun setInitialScrollY(value: Double) {
    initialScrollY = value
  }

  fun setScrollRestoreToken(value: String?) {
    if (scrollRestoreToken == value) return
    scrollRestoreToken = value
    restoreScroll()
  }

  private fun restoreScroll() {
    post { editor.scrollTo(0, (initialScrollY * resources.displayMetrics.density).toInt()) }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    restoreScroll()
    if (autoFocus) post { focusEditor() }
  }
}
