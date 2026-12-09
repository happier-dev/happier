import ExpoModulesCore
import UIKit

final class HappierComposerInputView: ExpoView {
  let input = HappierComposerTextView(frame: .zero)
  let onComposerChange = EventDispatcher()
  let onComposerHistoryDiscard = EventDispatcher()
  let onComposerSelection = EventDispatcher()
  let onComposerKeyPress = EventDispatcher()
  let onComposerSubmitEditing = EventDispatcher()
  let onComposerFocus = EventDispatcher()
  let onComposerBlur = EventDispatcher()
  let onComposerContentHeightChange = EventDispatcher()
  let onComposerScroll = EventDispatcher()
  let onComposerReferencePress = EventDispatcher()
  let onComposerDecorationPress = EventDispatcher()
  let onComposerAttachmentDrop = EventDispatcher()
  let onComposerPaste = EventDispatcher()
  var autoFocus = false
  var mostRecentEventCount = 0
  var pendingValue: String?
  var pendingReferences: [[String: Any]]?
  var pendingDecorations: [[String: Any]]?
  private var applyingControlledProps = false

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isAccessibilityElement = false
    addSubview(input)
    input.onReferenceAccessibilityChange = { [weak self] in
      guard let self else { return }
      self.accessibilityElements = [self.input] + self.input.accessibleReferenceElements
    }
    input.onChange = { [weak self] text, selection, history in
      guard let self else { return }
      var payload: [String: Any] = ["text": text, "selection": selection, "eventCount": self.input.eventCount, "references": self.input.referenceSnapshots()]
      if let history { payload["history"] = history }
      self.applyCaret(to: &payload)
      self.onComposerChange(payload)
    }
    input.onHistoryDiscard = { [weak self] ids in self?.onComposerHistoryDiscard(["ids": ids]) }
    input.onSelection = { [weak self] selection in
      guard let self, !self.applyingControlledProps else { return }
      var payload: [String: Any] = ["selection": selection]
      self.applyCaret(to: &payload)
      self.onComposerSelection(payload)
    }
    input.onKeyPress = { [weak self] payload in self?.onComposerKeyPress(payload) }
    input.onSubmitEditing = { [weak self] payload in self?.onComposerSubmitEditing(payload) }
    input.onFocus = { [weak self] in
      guard let self else { return }
      var payload: [String: Any] = [:]
      self.applyCaret(to: &payload)
      self.onComposerFocus(payload)
    }
    input.onBlur = { [weak self] in self?.onComposerBlur([:]) }
    input.onContentHeightChange = { [weak self] height in self?.onComposerContentHeightChange(["height": height]) }
    input.onScroll = { [weak self] y in
      guard let self else { return }
      var payload: [String: Any] = ["y": y]
      self.applyCaret(to: &payload)
      self.onComposerScroll(payload)
    }
    input.onReferencePress = { [weak self] ref in self?.onComposerReferencePress(["ref": ref]) }
    input.onDecorationPress = { [weak self] url in self?.onComposerDecorationPress(["url": url]) }
    input.onAttachmentDrop = { [weak self] payload in self?.onComposerAttachmentDrop(payload) }
    input.onPasteText = { [weak self] payload in self?.onComposerPaste(payload) }
  }

  func applyControlledProps() {
    let value = pendingValue
    let references = pendingReferences
    let decorations = pendingDecorations
    pendingValue = nil; pendingReferences = nil; pendingDecorations = nil
    guard mostRecentEventCount >= input.eventCount else { return }
    applyingControlledProps = true
    let documentMutated = (value != nil || references != nil)
      ? input.setControlledDocument(value: value, references: references, eventCount: mostRecentEventCount)
      : false
    if let decorations { input.setDecorations(decorations) }
    applyingControlledProps = false
    if documentMutated {
      var payload: [String: Any] = ["selection": input.sourceSelection]
      applyCaret(to: &payload)
      onComposerSelection(payload)
    }
  }

  private func applyCaret(to payload: inout [String: Any]) {
    guard let rect = input.sourceCaretFrame() else { return }
    payload["caretRect"] = ["left": Double(rect.minX), "top": Double(rect.minY), "height": Double(rect.height)]
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    input.frame = bounds
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil && autoFocus { input.becomeFirstResponder() }
  }
}
