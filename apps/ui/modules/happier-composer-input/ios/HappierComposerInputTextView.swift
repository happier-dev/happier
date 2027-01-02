import UIKit
import UniformTypeIdentifiers

private final class ComposerReferenceAttachment: NSTextAttachment {
  struct DrawSignature: Equatable {
    let label: String
    let glyph: String?
    let state: String?
    let selected: Bool
    let availableWidth: CGFloat
    let presentationRevision: Int
  }

  let token: String
  let tokenUTF16Length: Int
  var reference: [String: Any]
  var selected = false
  var lastDrawSignature: DrawSignature?

  init(token: String, reference: [String: Any]) {
    self.token = token
    self.tokenUTF16Length = (token as NSString).length
    self.reference = reference
    super.init(data: nil, ofType: nil)
  }
  required init?(coder: NSCoder) { nil }
}

private final class ComposerReferenceAccessibilityElement: UIAccessibilityElement {
  var activate: (() -> Void)?
  override func accessibilityActivate() -> Bool {
    guard let activate else { return false }
    activate()
    return true
  }
}

// A reference tap observes alongside UITextView's own gestures. Winning exclusively would
// stop the text interaction's tap, and a tap on the composer would never begin editing.
final class ComposerReferenceTapDelegate: NSObject, UIGestureRecognizerDelegate {
  func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
  ) -> Bool { true }
}

// Keep the delegate separate from UITextView: Keyboard Controller forwards unknown
// delegate selectors, which must never resolve back to UIKit's text view itself.
private final class ComposerTextViewDelegate: NSObject, UITextViewDelegate {
  private weak var owner: HappierComposerTextView?

  init(owner: HappierComposerTextView) { self.owner = owner }

  func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
    owner?.textView(textView, shouldChangeTextIn: range, replacementText: text) ?? true
  }

  func textViewDidChange(_ textView: UITextView) { owner?.textViewDidChange(textView) }
  func textViewDidChangeSelection(_ textView: UITextView) { owner?.textViewDidChangeSelection(textView) }
  func textViewDidBeginEditing(_ textView: UITextView) { owner?.textViewDidBeginEditing(textView) }
  func textViewDidEndEditing(_ textView: UITextView) { owner?.textViewDidEndEditing(textView) }
  func scrollViewDidScroll(_ scrollView: UIScrollView) { owner?.scrollViewDidScroll(scrollView) }
}

/// One reference follows an effect between UIKit's undo and redo registrations.
private final class ComposerHistoryEffect {
  let id: Int
  private let discard: (Int) -> Void

  init(id: Int, discard: @escaping (Int) -> Void) {
    self.id = id
    self.discard = discard
  }

  deinit { discard(id) }
}

/// Owns token-bearing UTF-16 source offsets while UIKit retains text, marked text and undo history.
@objc(HappierComposerTextView)
final class HappierComposerTextView: UITextView, UITextDropDelegate, UIContextMenuInteractionDelegate, UIDropInteractionDelegate {
  private lazy var composerDelegate = ComposerTextViewDelegate(owner: self)
  private let referenceTapDelegate = ComposerReferenceTapDelegate()
  var acceptsAttachmentDrops = false
  var attachmentDropScope = "" {
    didSet {
      if oldValue != attachmentDropScope { undoManager?.removeAllActions(withTarget: self) }
    }
  }
  var onAttachmentDrop: (([String: Any]) -> Void)?
  var onPasteText: (([String: Any]) -> Void)?
  var onChange: ((String, [String: Int], [String: Any]?) -> Void)?
  var onHistoryDiscard: (([Int]) -> Void)?
  var onSelection: (([String: Int]) -> Void)?
  var onKeyPress: (([String: Any]) -> Void)?
  var onSubmitEditing: (([String: Any]) -> Void)?
  var onFocus: (() -> Void)?
  var onBlur: (() -> Void)?
  var onContentHeightChange: ((CGFloat) -> Void)?
  var onScroll: ((CGFloat) -> Void)?
  var onReferencePress: ((String) -> Void)?
  var onDecorationPress: ((String) -> Void)?
  var referenceMenuLabels: [String: String] = [:]
  var onReferenceAccessibilityChange: (() -> Void)?
  // The system clipboard is a process boundary; native tests replace only these OS operations.
  var readClipboardText: () -> String? = { UIPasteboard.general.string }
  var writeClipboardText: (String) -> Void = { UIPasteboard.general.string = $0 }
  var clipboardHasText: () -> Bool = { UIPasteboard.general.hasStrings }
  var maximumHeight: CGFloat? { didSet { if oldValue != maximumHeight { contentMetricsDirty = true; setNeedsLayout() } } }
  var minimumHeight: CGFloat = 0 { didSet { if oldValue != minimumHeight { contentMetricsDirty = true; setNeedsLayout() } } }
  var submitBehavior = "newline"
  var placeholder = "" {
    didSet {
      guard oldValue != placeholder else { return }
      placeholderAttributesDirty = true
      contentMetricsDirty = true
      updatePlaceholder()
      setNeedsLayout()
    }
  }
  var composerAccessibilityHint: String? {
    didSet {
      guard oldValue != composerAccessibilityHint else { return }
      accessibilityHintDirty = true
      accessibilityDirty = true
      updateAccessibility()
    }
  }
  private(set) var accessibleReferenceElements: [UIAccessibilityElement] = []
  private(set) var eventCount = 0

  private let placeholderLabel = UILabel()
  private let dropCaret = UIView()
  private var references: [[String: Any]] = []
  private var decorations: [[String: Any]] = []
  private var theme: [String: String] = [:]
  private var typography: [String: Any] = [:]
  private struct DocumentUpdate {
    var text: String?
    var references: [[String: Any]]?
    var selection: [String: Int]?
    var acknowledgedEventCount: Int?
    var isCommand: Bool
    var historyId: Int? = nil
  }
  private var pendingDocument: DocumentUpdate?
  private var pendingPresentation = false
  private var rendering = false
  private var dropOffset: Int?
  private var lastHeight: CGFloat = -1
  private var lastEmittedText = ""
  private var lastPublishedDisplayLength = -1
  private var lastPublishedWasMarked = false
  private var lastEmittedScrollY: CGFloat = .nan
  private var hasAppliedDecorations = false
  private static let chipParagraphStyle: NSParagraphStyle = {
    let style = NSMutableParagraphStyle()
    style.lineBreakMode = .byTruncatingTail
    return style
  }()
  private var cachedThemeColors: [String: UIColor] = [:]
  private var cachedBaseAttributes: [NSAttributedString.Key: Any]?
  private var cachedBodyScale: CGFloat?
  private var cachedChipFont: UIFont?
  private var cachedMonoFont: UIFont?
  private var presentationRevision = 0
  private var activeChangeRuns: [(range: NSRange, attachment: ComposerReferenceAttachment)]?
  private var lastAccessibilityHint: String?
  private var accessibilityHintDirty = true
  private var initialScrollY: CGFloat = 0
  private var scrollRestoreToken: String?
  private var pendingScrollRestore = false
  private var hardwareModifiers: UIKeyModifierFlags = []
  private var handlingHardwareKey = false
  private var measuredChipContainerWidth: CGFloat = -1
  private var placeholderAttributesDirty = true
  private var lastPlaceholderLayoutWidth: CGFloat = -1
  private var lastPlaceholderInsets: UIEdgeInsets = .zero
  private var contentMetricsDirty = true
  private var lastMeasuredBoundsWidth: CGFloat = -1
  private var lastMeasuredMinimumHeight: CGFloat = -1
  private var lastMeasuredMaximumHeight: CGFloat? = nil
  private struct ReferenceAccessibilitySignature: Equatable {
    let ref: String?
    let label: String?
    let frame: CGRect
  }
  private var mayContainReferenceAttachments = false
  private var lastReferenceAccessibilitySignatures: [ReferenceAccessibilitySignature] = []
  private var lastAccessibilityValue: String?
  private var accessibilityDirty = true
  private var lastAccessibilityBounds: CGRect = .null

  override init(frame: CGRect, textContainer: NSTextContainer? = nil) {
    let storage = NSTextStorage()
    let layout = NSLayoutManager()
    let container = textContainer ?? NSTextContainer(size: .zero)
    storage.addLayoutManager(layout)
    layout.addTextContainer(container)
    super.init(frame: frame, textContainer: container)
    delegate = composerDelegate
    textDropDelegate = self
    textDragInteraction?.isEnabled = false
    addInteraction(UIDropInteraction(delegate: self))
    allowsEditingTextAttributes = false
    backgroundColor = .clear
    textContainerInset = .zero
    self.textContainer.lineFragmentPadding = 0
    self.textContainer.widthTracksTextView = true
    font = UIFont.preferredFont(forTextStyle: .body)
    adjustsFontForContentSizeCategory = true
    if #available(iOS 17.0, *) {
      registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) { (view: HappierComposerTextView, _: UITraitCollection) in
        view.updatePresentation()
      }
    }
    placeholderLabel.isAccessibilityElement = false
    placeholderLabel.numberOfLines = 0
    addSubview(placeholderLabel)
    dropCaret.isUserInteractionEnabled = false
    dropCaret.isAccessibilityElement = false
    dropCaret.isHidden = true
    addSubview(dropCaret)
    addInteraction(UIContextMenuInteraction(delegate: self))
    let tap = UITapGestureRecognizer(target: self, action: #selector(referenceTapped(_:)))
    tap.cancelsTouchesInView = false
    tap.delegate = referenceTapDelegate
    addGestureRecognizer(tap)
    updatePresentation()
  }
  required init?(coder: NSCoder) { nil }

  private var fullRange: NSRange { NSRange(location: 0, length: textStorage.length) }
  private func referenceRuns() -> [(range: NSRange, attachment: ComposerReferenceAttachment)] {
    if !mayContainReferenceAttachments { return [] }
    var result: [(NSRange, ComposerReferenceAttachment)] = []
    textStorage.enumerateAttribute(.attachment, in: fullRange) { value, range, _ in
      if let attachment = value as? ComposerReferenceAttachment { result.append((range, attachment)) }
    }
    return result
  }
  var sourceText: String { sourceText(runs: referenceRuns()) }
  private func sourceText(runs: [(range: NSRange, attachment: ComposerReferenceAttachment)]) -> String {
    if runs.isEmpty { return textStorage.string }
    let result = NSMutableString(string: textStorage.string)
    for run in runs.reversed() { result.replaceCharacters(in: run.range, with: run.attachment.token) }
    return result as String
  }
  private func sourceLength(runs: [(range: NSRange, attachment: ComposerReferenceAttachment)]) -> Int {
    var length = textStorage.length
    for run in runs { length += run.attachment.tokenUTF16Length - run.range.length }
    return length
  }
  var sourceSelection: [String: Int] { sourceSelection(runs: referenceRuns()) }
  private func sourceSelection(runs: [(range: NSRange, attachment: ComposerReferenceAttachment)]) -> [String: Int] {
    let start = sourceOffset(forDisplay: selectedRange.location, runs: runs)
    if selectedRange.length == 0 {
      return ["start": start, "end": start]
    }
    return ["start": start, "end": sourceOffset(forDisplay: NSMaxRange(selectedRange), runs: runs)]
  }
  func referenceSnapshots() -> [[String: Any]] { referenceSnapshots(runs: activeChangeRuns ?? referenceRuns()) }
  private func referenceSnapshots(runs: [(range: NSRange, attachment: ComposerReferenceAttachment)]) -> [[String: Any]] {
    if runs.isEmpty { return [] }
    var snapshots: [[String: Any]] = []
    snapshots.reserveCapacity(runs.count)
    var delta = 0
    for run in runs {
      let start = run.range.location + delta
      let end = start + run.attachment.tokenUTF16Length
      delta += run.attachment.tokenUTF16Length - run.range.length
      guard let ref = run.attachment.reference["ref"] as? String else { continue }
      snapshots.append(["ref": ref, "token": run.attachment.token, "start": start, "end": end])
    }
    return snapshots
  }
  private func sourceOffset(forDisplay offset: Int, runs: [(range: NSRange, attachment: ComposerReferenceAttachment)]? = nil) -> Int {
    let bounded = min(max(0, offset), textStorage.length)
    var result = bounded
    for run in runs ?? referenceRuns() {
      if NSMaxRange(run.range) <= bounded {
        result += run.attachment.tokenUTF16Length - run.range.length
      } else {
        break
      }
    }
    return result
  }
  private func displayOffset(
    forSource offset: Int,
    edge: Int = 0,
    runs precomputedRuns: [(range: NSRange, attachment: ComposerReferenceAttachment)]? = nil,
    sourceLength precomputedSourceLength: Int? = nil
  ) -> Int {
    let runs = precomputedRuns ?? referenceRuns()
    let totalSourceLength = precomputedSourceLength ?? sourceLength(runs: runs)
    let bounded = min(max(0, offset), totalSourceLength)
    var delta = 0
    for run in runs {
      let start = run.range.location + delta
      let end = start + run.attachment.tokenUTF16Length
      if bounded > start && bounded < end {
        if edge < 0 { return run.range.location }
        if edge > 0 { return NSMaxRange(run.range) }
        return bounded - start <= end - bounded ? run.range.location : NSMaxRange(run.range)
      }
      if bounded >= end { delta += end - start - run.range.length }
    }
    return bounded - delta
  }
  func setTextAndSelection(_ value: String, selection: [String: Int], references: [[String: Any]], historyId: Int? = nil) {
    admitDocument(DocumentUpdate(text: value, references: references, selection: selection, isCommand: true,
                                 historyId: historyId ?? selection["historyId"]))
  }
  @discardableResult
  func setControlledDocument(value: String? = nil, references: [[String: Any]]? = nil, eventCount acknowledgedEventCount: Int? = nil) -> Bool {
    if let acknowledgedEventCount, acknowledgedEventCount < eventCount { return false }
    let pending = pendingDocument?.acknowledgedEventCount == acknowledgedEventCount ? pendingDocument : nil
    if acknowledgedEventCount != nil, value == "", markedTextRange != nil, textStorage.length > 0 {
      // The App cleared the acknowledged draft. Retire its marked text and any parked update.
      pendingDocument = nil
      rendering = true
      super.unmarkText()
      rendering = false
      let mutated = applyDocument(DocumentUpdate(text: value, references: references ?? pending?.references, isCommand: false))
      flushDeferredUpdates()
      return mutated
    }
    guard pendingDocument?.isCommand != true else { return false }
    return admitDocument(DocumentUpdate(text: value ?? pending?.text,
                                        references: references ?? pending?.references,
                                        selection: pendingDocument?.selection,
                                        acknowledgedEventCount: acknowledgedEventCount, isCommand: false))
  }
  @discardableResult
  private func admitDocument(_ update: DocumentUpdate) -> Bool {
    if markedTextRange != nil { pendingDocument = update; return false }
    return applyDocument(update)
  }
  @discardableResult
  private func applyDocument(_ update: DocumentUpdate) -> Bool {
    let currentValue = sourceText
    let value = update.text ?? currentValue
    let referencesChanged: Bool
    if let nextReferences = update.references {
      referencesChanged = !(references.isEmpty && nextReferences.isEmpty) && !NSArray(array: references).isEqual(to: nextReferences)
    } else {
      referencesChanged = false
    }
    if let updatedReferences = update.references { references = updatedReferences }
    var mutated = false
    if value != currentValue || update.historyId != nil {
      let selection = update.selection ?? sourceSelection
      if !update.isCommand { undoManager?.removeAllActions(withTarget: self) }
      render(value, selection: selection, recordUndo: update.isCommand, historyId: update.historyId)
      mutated = true
    } else if referencesChanged {
      let selection = update.selection ?? sourceSelection
      updateReferencePresentation(selection: selection)
      mutated = true
    } else if let selection = update.selection {
      setSourceSelection(selection)
      mutated = true
    }
    if update.text != nil { lastEmittedText = value; lastPublishedDisplayLength = textStorage.length }
    return mutated
  }
  private func updateReferencePresentation(selection: [String: Int]) {
    let runs = referenceRuns()
    // The document echoes shifted ranges after typing. Keep UIKit's storage/undo in that case.
    var matchesExistingRuns = runs.count == references.count
    if matchesExistingRuns {
      var delta = 0
      for (run, reference) in zip(runs, references) {
        let start = run.range.location + delta
        let end = start + run.attachment.tokenUTF16Length
        delta += run.attachment.tokenUTF16Length - run.range.length
        if start != reference["start"] as? Int ||
           end != reference["end"] as? Int ||
           run.attachment.reference["ref"] as? String != reference["ref"] as? String ||
           ((reference["token"] as? String).map { $0 != run.attachment.token } ?? false) {
          matchesExistingRuns = false
          break
        }
      }
    }
    if matchesExistingRuns {
      var accessibilityChanged = false
      for (run, reference) in zip(runs, references) {
        let previousRef = run.attachment.reference
        if (previousRef["accessibilityLabel"] as? String) != (reference["accessibilityLabel"] as? String) ||
           (previousRef["label"] as? String) != (reference["label"] as? String) ||
           (previousRef["marker"] as? String) != (reference["marker"] as? String) {
          accessibilityChanged = true
        }
        run.attachment.reference = reference
        if drawChip(run.attachment) {
          layoutManager.invalidateDisplay(forCharacterRange: run.range)
        }
      }
      setSourceSelection(selection, runs: runs)
      if accessibilityChanged || accessibilityDirty {
        accessibilityDirty = true
        updateAccessibility(runs: runs)
      }
      return
    }
    render(sourceText(runs: runs), selection: selection)
  }
  func setSourceSelection(_ selection: [String: Int]) {
    setSourceSelection(selection, runs: nil)
  }
  private func setSourceSelection(_ selection: [String: Int], runs precomputedRuns: [(range: NSRange, attachment: ComposerReferenceAttachment)]?) {
    if markedTextRange != nil {
      if pendingDocument != nil { pendingDocument?.selection = selection }
      else { pendingDocument = DocumentUpdate(selection: selection, isCommand: false) }
      return
    }
    let start = selection["start"] ?? 0
    let end = selection["end"] ?? start
    let collapsed = start == end
    let runs = precomputedRuns ?? referenceRuns()
    let totalSourceLength = sourceLength(runs: runs)
    let lower = displayOffset(forSource: min(start, end), edge: collapsed ? 0 : -1, runs: runs, sourceLength: totalSourceLength)
    let upper = displayOffset(forSource: max(start, end), edge: collapsed ? 0 : 1, runs: runs, sourceLength: totalSourceLength)
    selectedRange = NSRange(location: lower, length: upper - lower)
    updateSelectionPresentation(runs: runs)
  }
  private func render(_ value: String, selection: [String: Int], recordUndo: Bool = false, historyId: Int? = nil) {
    guard !rendering else { return }
    rendering = true
    let source = value as NSString
    let attributed = NSMutableAttributedString(string: value, attributes: baseAttributes())
    var previousEnd = 0
    var admitted: [(NSRange, [String: Any])] = []
    for reference in references.sorted(by: { ($0["start"] as? Int ?? 0) < ($1["start"] as? Int ?? 0) }) {
      guard let start = reference["start"] as? Int, let end = reference["end"] as? Int,
            reference["ref"] is String, start >= previousEnd, start >= 0, end > start, end <= source.length else { continue }
      let range = NSRange(location: start, length: end - start)
      if let token = reference["token"] as? String, token != source.substring(with: range) { continue }
      admitted.append((range, reference))
      previousEnd = end
    }
    for (range, reference) in admitted.reversed() {
      let attachment = ComposerReferenceAttachment(token: source.substring(with: range), reference: reference)
      drawChip(attachment)
      attributed.replaceCharacters(in: range, with: NSAttributedString(attachment: attachment))
    }
    if !admitted.isEmpty {
      mayContainReferenceAttachments = true
    } else if !recordUndo && undoManager?.canUndo != true && undoManager?.canRedo != true {
      mayContainReferenceAttachments = false
    }
    let scroll = contentOffset
    if recordUndo {
      let effect = historyId.map { id in
        ComposerHistoryEffect(id: id) { [weak self] discardedId in self?.onHistoryDiscard?([discardedId]) }
      }
      registerCommandUndo(effect: effect)
      textStorage.setAttributedString(attributed)
    } else {
      attributedText = attributed
    }
    typingAttributes = baseAttributes()
    lastPublishedDisplayLength = textStorage.length
    rendering = false
    setSourceSelection(selection)
    applyDecorations()
    setContentOffset(scroll, animated: false)
    updatePlaceholder()
    contentMetricsDirty = true
    accessibilityDirty = true
    setNeedsLayout()
  }
  private func registerCommandUndo(effect: ComposerHistoryEffect?, direction: String = "undo") {
    guard let undoManager else { return }
    let before = NSAttributedString(attributedString: textStorage)
    let selection = selectedRange
    undoManager.registerUndo(withTarget: self) { input in
      input.registerCommandUndo(effect: effect, direction: direction == "undo" ? "redo" : "undo")
      input.rendering = true
      input.mayContainReferenceAttachments = true
      input.textStorage.setAttributedString(before)
      input.hasAppliedDecorations = true
      input.selectedRange = selection
      input.typingAttributes = input.baseAttributes()
      input.rendering = false
      input.publishChange(history: effect.map { ["id": $0.id, "direction": direction] })
    }
  }
  override func setMarkedText(_ markedText: String?, selectedRange: NSRange) {
    super.setMarkedText(markedText, selectedRange: selectedRange)
    textViewDidChange(self)
  }
  override func unmarkText() { super.unmarkText(); flushDeferredUpdates() }
  private func flushDeferredUpdates() {
    guard markedTextRange == nil else { return }
    let update = pendingDocument
    pendingDocument = nil
    if let update {
      if update.acknowledgedEventCount.map({ $0 < eventCount }) != true { applyDocument(update) }
      else if let selection = update.selection { setSourceSelection(selection) }
    }
    if pendingPresentation { pendingPresentation = false; updatePresentation() }
  }

  override func deleteBackward() {
    if markedTextRange == nil && selectedRange.length == 0 && selectedRange.location > 0,
       textStorage.attribute(.attachment, at: selectedRange.location - 1, effectiveRange: nil) is ComposerReferenceAttachment {
      selectedRange = NSRange(location: selectedRange.location - 1, length: 1)
      updateSelectionPresentation()
      onSelection?(sourceSelection)
      if !handlingHardwareKey { emitKey("Backspace") }
      return
    }
    super.deleteBackward()
    textViewDidChange(self)
  }
  override func insertText(_ text: String) {
    super.insertText(text)
    textViewDidChange(self)
  }
  func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
    if handlingHardwareKey { return true }
    if markedTextRange == nil && text == "\n" {
      if !hardwareModifiers.isEmpty { return true }
      emitKey("Enter", submitting: submitBehavior != "newline")
      if submitBehavior != "newline" {
        onSubmitEditing?(keyPayload("Enter"))
        if submitBehavior == "blurAndSubmit" { resignFirstResponder() }
        return false
      }
    } else if hardwareModifiers.isEmpty && markedTextRange == nil { emitKey(text.isEmpty ? "Backspace" : text) }
    return true
  }
  func textViewDidChange(_ textView: UITextView) {
    publishChange()
  }
  private func publishChange(history: [String: Any]? = nil) {
    guard !rendering else { return }
    let runs = referenceRuns()
    let value = sourceText(runs: runs)
    let changed = value != lastEmittedText || history != nil
    let displayLength = textStorage.length
    let isMarked = markedTextRange != nil
    // UIKit fires delegate.textViewDidChange during super.insertText/deleteBackward before our override
    // calls textViewDidChange(self). Skip duplicate layout/decoration/accessibility passes when nothing changed.
    if !changed && !isMarked && !lastPublishedWasMarked && displayLength == lastPublishedDisplayLength && pendingDocument == nil && !pendingPresentation {
      return
    }
    lastPublishedDisplayLength = displayLength
    lastPublishedWasMarked = isMarked
    if changed {
      lastEmittedText = value
      eventCount += 1
      activeChangeRuns = runs
      defer { activeChangeRuns = nil }
      onChange?(value, sourceSelection(runs: runs), history)
    }
    updatePlaceholder()
    if markedTextRange == nil { flushDeferredUpdates(); applyDecorations() }
    contentMetricsDirty = true
    accessibilityDirty = true
    updateSelectionPresentation(runs: runs)
    setNeedsLayout()
  }
  func textViewDidChangeSelection(_ textView: UITextView) {
    guard !rendering else { return }
    let runs = referenceRuns()
    onSelection?(sourceSelection(runs: runs))
    updateSelectionPresentation(runs: runs)
  }
  func textViewDidBeginEditing(_ textView: UITextView) { onFocus?() }
  func textViewDidEndEditing(_ textView: UITextView) { flushDeferredUpdates(); onBlur?() }
  func scrollViewDidScroll(_ scrollView: UIScrollView) {
    let offsetY = contentOffset.y
    if offsetY != lastEmittedScrollY {
      lastEmittedScrollY = offsetY
      onScroll?(offsetY)
    }
    updateDropCaret()
  }

  override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    guard markedTextRange == nil else { super.pressesBegan(presses, with: event); return }
    handlingHardwareKey = true
    defer { handlingHardwareKey = false; hardwareModifiers = [] }
    for press in presses {
      guard let key = press.key else { continue }
      hardwareModifiers = key.modifierFlags
      let normalized: String
      switch key.keyCode {
      case .keyboardReturnOrEnter, .keypadEnter: normalized = "Enter"
      case .keyboardDeleteOrBackspace: normalized = "Backspace"
      case .keyboardDeleteForward: normalized = "Delete"
      case .keyboardLeftArrow: normalized = "ArrowLeft"
      case .keyboardRightArrow: normalized = "ArrowRight"
      case .keyboardUpArrow: normalized = "ArrowUp"
      case .keyboardDownArrow: normalized = "ArrowDown"
      case .keyboardEscape: normalized = "Escape"
      case .keyboardTab: normalized = "Tab"
      default: normalized = key.charactersIgnoringModifiers
      }
      emitKey(normalized, submitting: normalized == "Enter" && !key.modifierFlags.contains(.shift) && submitBehavior != "newline")
      if normalized == "Enter" {
        if key.modifierFlags.contains(.shift) { super.insertText("\n"); textViewDidChange(self) }
        else if submitBehavior != "newline" {
          onSubmitEditing?(keyPayload("Enter"))
          if submitBehavior == "blurAndSubmit" { resignFirstResponder() }
        } else { super.insertText("\n"); textViewDidChange(self) }
        return
      }
    }
    super.pressesBegan(presses, with: event)
  }
  private func keyPayload(_ key: String) -> [String: Any] {
    ["key": key, "shiftKey": hardwareModifiers.contains(.shift), "ctrlKey": hardwareModifiers.contains(.control),
     "altKey": hardwareModifiers.contains(.alternate), "metaKey": hardwareModifiers.contains(.command)]
  }
  private func emitKey(_ key: String, submitting: Bool = false) {
    var payload = keyPayload(key)
    if submitting { payload["submitting"] = true }
    onKeyPress?(payload)
  }
  override func copy(_ sender: Any?) {
    guard selectedRange.length > 0 else { return }
    writeClipboardText(readableText(in: selectedRange))
  }
  override func cut(_ sender: Any?) {
    guard isEditable, selectedRange.length > 0 else { return }
    copy(sender)
    super.insertText("")
    textViewDidChange(self)
  }
  override func paste(_ sender: Any?) {
    guard isEditable, let plain = readClipboardText() else { return }
    if markedTextRange != nil { unmarkText() }
    onPasteText?(["text": plain, "range": sourceSelection])
  }
  override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
    if action == #selector(paste(_:)) { return isEditable && clipboardHasText() }
    return super.canPerformAction(action, withSender: sender)
  }
  func textDroppableView(_ textDroppableView: UIView & UITextDroppable, proposalForDrop drop: UITextDropRequest) -> UITextDropProposal {
    // Shared entity/attachment intake owns drops; UIKit may never install foreign attachments.
    UITextDropProposal(operation: .cancel)
  }
  func attachmentDropType(_ provider: NSItemProvider) -> String? {
    if provider.hasItemConformingToTypeIdentifier(UTType.folder.identifier) { return UTType.folder.identifier }
    let file = provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier)
    return provider.registeredTypeIdentifiers.first { identifier in
      guard let type = UTType(identifier), type.conforms(to: .data) else { return false }
      return file || type.conforms(to: .image) || (provider.suggestedName != nil && !type.conforms(to: .text))
    } ?? (file ? UTType.fileURL.identifier : nil)
  }
  func dropInteraction(_ interaction: UIDropInteraction, canHandle session: UIDropSession) -> Bool {
    isEditable && acceptsAttachmentDrops && !session.items.isEmpty && session.items.allSatisfy { attachmentDropType($0.itemProvider) != nil }
  }
  func dropInteraction(_ interaction: UIDropInteraction, sessionDidUpdate session: UIDropSession) -> UIDropProposal {
    guard dropInteraction(interaction, canHandle: session), let window else { setDropCaret(nil); return UIDropProposal(operation: .cancel) }
    let point = session.location(in: window)
    setDropCaret(sourceOffsetAtWindowPoint(x: point.x, y: point.y))
    return UIDropProposal(operation: .copy)
  }
  func dropInteraction(_ interaction: UIDropInteraction, sessionDidExit session: UIDropSession) { setDropCaret(nil) }
  func dropInteraction(_ interaction: UIDropInteraction, sessionDidEnd session: UIDropSession) { setDropCaret(nil) }
  func dropInteraction(_ interaction: UIDropInteraction, performDrop session: UIDropSession) {
    guard dropInteraction(interaction, canHandle: session), let window else { return }
    let point = session.location(in: window)
    guard let offset = sourceOffsetAtWindowPoint(x: point.x, y: point.y) else { return }
    let scope = attachmentDropScope
    setDropCaret(nil)
    let providers = session.items.map(\.itemProvider)
    // Preserve provider order even when asynchronous file-provider loads finish out of order.
    func load(_ index: Int, sources: [[String: Any]]) {
      guard index < providers.count else {
        onAttachmentDrop?(["sources": sources, "offset": offset, "scope": scope]); return
      }
      let provider = providers[index]
      guard let type = attachmentDropType(provider) else { return }
      let receive: (URL?, Error?) -> Void = { url, error in
        let result = Result { () throws -> [String: Any] in
          if let error { throw error }
          guard let url else { throw CocoaError(.fileReadUnknown) }
          return try ComposerAttachmentDrop.read(url)
        }
        DispatchQueue.main.async {
          guard self.acceptsAttachmentDrops, self.isEditable, self.attachmentDropScope == scope else { return }
          switch result {
          case .success(let source): load(index + 1, sources: sources + [source])
          case .failure: self.onAttachmentDrop?(["sources": [], "offset": offset, "scope": scope, "error": true])
          }
        }
      }
      if type == UTType.fileURL.identifier {
        provider.loadItem(forTypeIdentifier: type, options: nil) { item, error in
          receive(item as? URL, error)
        }
      } else {
        provider.loadInPlaceFileRepresentation(forTypeIdentifier: type) { url, _, error in receive(url, error) }
      }
    }
    load(0, sources: [])
  }
  private func readableText(in range: NSRange, runs: [(range: NSRange, attachment: ComposerReferenceAttachment)]? = nil) -> String {
    let resolvedRuns = runs ?? referenceRuns()
    if resolvedRuns.isEmpty {
      if range.location == 0 && range.length == textStorage.length {
        return textStorage.string
      }
      return (textStorage.string as NSString).substring(with: range)
    }
    let result = NSMutableString(string: (textStorage.string as NSString).substring(with: range))
    for run in resolvedRuns.reversed() where NSIntersectionRange(run.range, range).length > 0 {
      let marker = run.attachment.reference["marker"] as? String ?? run.attachment.reference["label"] as? String ?? ""
      result.replaceCharacters(in: NSRange(location: run.range.location - range.location, length: run.range.length), with: marker)
    }
    return result as String
  }

  func sourceOffsetAtWindowPoint(x: CGFloat, y: CGFloat) -> Int? {
    guard let window else { return nil }
    let point = convert(CGPoint(x: x, y: y), from: window)
    for run in referenceRuns() {
      let rect = referenceRect(run.range)
      if rect.contains(point) { return sourceOffset(forDisplay: point.x <= rect.midX ? run.range.location : NSMaxRange(run.range)) }
    }
    guard let position = closestPosition(to: point) else { return nil }
    return sourceOffset(forDisplay: offset(from: beginningOfDocument, to: position))
  }
  func sourceCaretFrame() -> CGRect? {
    guard let window, let selection = selectedTextRange else { return nil }
    return convert(caretRect(for: selection.end), to: window)
  }
  func sourceCaretRect() -> [String: Double]? {
    guard let rect = sourceCaretFrame() else { return nil }
    return ["x": Double(rect.minX), "y": Double(rect.minY), "width": Double(rect.width), "height": Double(rect.height)]
  }
  func setDropCaret(_ offset: Int?) { dropOffset = offset; updateDropCaret() }
  private func updateDropCaret() {
    guard let dropOffset, let position = position(from: beginningOfDocument, offset: displayOffset(forSource: dropOffset)) else {
      if !dropCaret.isHidden { dropCaret.isHidden = true }
      return
    }
    dropCaret.frame = caretRect(for: position)
    dropCaret.isHidden = false
    bringSubviewToFront(dropCaret)
  }
  func restoreScrollY(_ value: CGFloat) {
    let clamped = max(0, value)
    guard clamped != initialScrollY else { return }
    initialScrollY = clamped
    pendingScrollRestore = true
    setNeedsLayout()
  }
  func setScrollRestoreToken(_ token: String?) {
    guard token != scrollRestoreToken else { return }
    scrollRestoreToken = token; pendingScrollRestore = true; setNeedsLayout()
  }
  override func layoutSubviews() {
    super.layoutSubviews()
    if measuredChipContainerWidth != availableChipWidth {
      measuredChipContainerWidth = availableChipWidth
      remeasureChips()
    }
    updatePlaceholder()
    let widthChanged = lastMeasuredBoundsWidth != bounds.width
    if contentMetricsDirty || widthChanged || lastMeasuredMinimumHeight != minimumHeight || lastMeasuredMaximumHeight != maximumHeight {
      let measured = sizeThatFits(CGSize(width: bounds.width, height: .greatestFiniteMagnitude)).height
      // A placeholder that wraps is drawn in full, so an empty field is as tall as it.
      let placeholderHeight = placeholderLabel.isHidden ? 0 : placeholderLabel.frame.maxY + textContainerInset.bottom
      let height = max(minimumHeight, measured, placeholderHeight)
      isScrollEnabled = maximumHeight.map { height > $0 } ?? false
      if lastHeight != height { lastHeight = height; onContentHeightChange?(height) }
      lastMeasuredBoundsWidth = bounds.width
      lastMeasuredMinimumHeight = minimumHeight
      lastMeasuredMaximumHeight = maximumHeight
      contentMetricsDirty = false
    }
    if pendingScrollRestore && bounds.width > 0 {
      pendingScrollRestore = false
      setContentOffset(CGPoint(x: 0, y: min(initialScrollY, max(0, contentSize.height - bounds.height))), animated: false)
    }
    updateDropCaret()
    if accessibilityDirty || bounds != lastAccessibilityBounds {
      updateAccessibility()
    }
  }
  override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
    super.traitCollectionDidChange(previousTraitCollection)
    if #available(iOS 17.0, *) { return }
    if previousTraitCollection?.preferredContentSizeCategory != traitCollection.preferredContentSizeCategory { updatePresentation() }
  }
  func setTheme(_ value: [String: String]) { guard theme != value else { return }; theme = value; cachedThemeColors.removeAll(keepingCapacity: true); updatePresentation() }
  func setTypography(_ value: [String: Any]) {
    if typography.isEmpty && value.isEmpty { return }
    guard !NSDictionary(dictionary: typography).isEqual(to: value) else { return }
    typography = value
    updatePresentation()
  }
  func setPadding(_ value: [String: Double]) {
    let nextInset = UIEdgeInsets(top: value["top"] ?? 0, left: value["left"] ?? 0, bottom: value["bottom"] ?? 0, right: value["right"] ?? 0)
    guard textContainerInset != nextInset else { return }
    textContainerInset = nextInset
    contentMetricsDirty = true
    accessibilityDirty = true
    setNeedsLayout()
  }
  func setDecorations(_ value: [[String: Any]]) {
    if decorations.isEmpty && value.isEmpty { return }
    guard !NSArray(array: decorations).isEqual(to: value) else { return }
    decorations = value
    accessibilityHintDirty = true
    if markedTextRange != nil { pendingPresentation = true; return }
    applyDecorations()
    contentMetricsDirty = true
    accessibilityDirty = true
    updateAccessibility()
  }
  private func ink(_ key: String, fallback: UIColor = .label) -> UIColor {
    if let cached = cachedThemeColors[key] { return cached }
    guard var hex = theme[key]?.trimmingCharacters(in: .whitespacesAndNewlines) else { return fallback }
    let resolved: UIColor
    if hex == "transparent" {
      resolved = .clear
    } else if hex.hasPrefix("rgb(") || hex.hasPrefix("rgba(") {
      let parts = hex.components(separatedBy: CharacterSet(charactersIn: "(), ")).filter { !$0.isEmpty }
      guard parts.count == 4 || parts.count == 5,
            let red = Double(parts[1]), let green = Double(parts[2]), let blue = Double(parts[3]),
            let alpha = parts.count == 5 ? Double(parts[4]) : 1 else { return fallback }
      resolved = UIColor(red: CGFloat(red / 255), green: CGFloat(green / 255), blue: CGFloat(blue / 255), alpha: CGFloat(alpha))
    } else {
      guard hex.hasPrefix("#") else { return fallback }
      hex.removeFirst()
      if hex.count == 3 || hex.count == 4 { hex = hex.map { "\($0)\($0)" }.joined() }
      guard (hex.count == 6 || hex.count == 8), let value = UInt64(hex, radix: 16) else { return fallback }
      let alpha = hex.count == 8 ? CGFloat(value & 255) / 255 : 1
      let rgb = hex.count == 8 ? value >> 8 : value
      resolved = UIColor(red: CGFloat((rgb >> 16) & 255) / 255, green: CGFloat((rgb >> 8) & 255) / 255, blue: CGFloat(rgb & 255) / 255, alpha: alpha)
    }
    cachedThemeColors[key] = resolved
    return resolved
  }
  private func baseAttributes() -> [NSAttributedString.Key: Any] {
    if let cachedBaseAttributes { return cachedBaseAttributes }
    let paragraph = NSMutableParagraphStyle()
    if let lineHeight = typography["lineHeight"] as? Double { paragraph.minimumLineHeight = UIFontMetrics(forTextStyle: .body).scaledValue(for: CGFloat(lineHeight), compatibleWith: traitCollection) }
    let attributes: [NSAttributedString.Key: Any] = [.font: font ?? UIFont.preferredFont(forTextStyle: .body), .foregroundColor: ink("text"), .paragraphStyle: paragraph]
    cachedBaseAttributes = attributes
    return attributes
  }
  private func updatePresentation() {
    if markedTextRange != nil { pendingPresentation = true; return }
    presentationRevision += 1
    cachedBaseAttributes = nil
    cachedBodyScale = nil
    cachedChipFont = nil
    cachedMonoFont = nil
    let size = CGFloat(typography["fontSize"] as? Double ?? Double(UIFont.preferredFont(forTextStyle: .body).pointSize))
    let family = typography["fontFamily"] as? String
    let weightNumber = Double(typography["fontWeight"] as? String ?? "400") ?? typography["fontWeight"] as? Double ?? 400
    let weight: UIFont.Weight = weightNumber >= 600 ? .semibold : weightNumber >= 500 ? .medium : .regular
    let authored = family.flatMap { UIFont(name: $0, size: size) } ?? UIFont.systemFont(ofSize: size, weight: weight)
    font = UIFontMetrics(forTextStyle: .body).scaledFont(for: authored, compatibleWith: traitCollection)
    textColor = ink("text"); tintColor = ink("selection", fallback: .systemBlue)
    dropCaret.backgroundColor = tintColor
    textStorage.addAttributes(baseAttributes(), range: fullRange)
    typingAttributes = baseAttributes()
    remeasureChips()
    placeholderAttributesDirty = true
    contentMetricsDirty = true
    accessibilityDirty = true
    applyDecorations(); updatePlaceholder(); setNeedsLayout()
  }
  private func updatePlaceholder() {
    let hidden = textStorage.length > 0
    if placeholderLabel.isHidden != hidden { placeholderLabel.isHidden = hidden }
    guard !hidden else { return }
    let available = max(0, bounds.width - textContainerInset.left - textContainerInset.right)
    if placeholderAttributesDirty {
      // The typed line's own attributes (its line height included), so the first typed glyph lands where the
      // placeholder's did and nothing shifts when typing replaces it.
      var attributes = baseAttributes(); attributes[.foregroundColor] = ink("placeholder", fallback: .placeholderText)
      placeholderLabel.attributedText = NSAttributedString(string: placeholder, attributes: attributes)
      placeholderAttributesDirty = false
      lastPlaceholderLayoutWidth = -1
    }
    if lastPlaceholderLayoutWidth != available || lastPlaceholderInsets != textContainerInset {
      let size = placeholderLabel.sizeThatFits(CGSize(width: available, height: .greatestFiniteMagnitude))
      placeholderLabel.frame = CGRect(x: textContainerInset.left, y: textContainerInset.top, width: available, height: size.height)
      lastPlaceholderLayoutWidth = available
      lastPlaceholderInsets = textContainerInset
    }
  }
  private func applyDecorations() {
    guard markedTextRange == nil else { return }
    let base = baseAttributes()
    if decorations.isEmpty && !hasAppliedDecorations {
      typingAttributes = base
      return
    }
    let runs = decorations.isEmpty ? [] : referenceRuns()
    let totalSourceLength = decorations.isEmpty ? 0 : sourceLength(runs: runs)
    textStorage.beginEditing()
    for key in [NSAttributedString.Key.foregroundColor, .backgroundColor, .underlineStyle, .underlineColor, .font, .link] { textStorage.removeAttribute(key, range: fullRange) }
    textStorage.addAttributes(base, range: fullRange)
    for decoration in decorations {
      guard let start = decoration["start"] as? Int, let end = decoration["end"] as? Int, end > start else { continue }
      let lower = displayOffset(forSource: start, edge: -1, runs: runs, sourceLength: totalSourceLength), upper = displayOffset(forSource: end, edge: 1, runs: runs, sourceLength: totalSourceLength)
      let treatment = decoration["treatment"] as? String ?? (decoration["treatment"] as? [String: Any])?["kind"] as? String
      var attributes: [NSAttributedString.Key: Any] = [:]
      switch treatment {
      case "muted": attributes[.foregroundColor] = ink("muted", fallback: .secondaryLabel)
      case "warning", "success":
        attributes[.underlineStyle] = NSUnderlineStyle.patternDot.rawValue | NSUnderlineStyle.single.rawValue
        attributes[.underlineColor] = ink(treatment ?? "text")
      case "highlight": attributes[.backgroundColor] = ink("chipBackground", fallback: .secondarySystemFill)
      case "code":
        if let cachedMonoFont {
          attributes[.font] = cachedMonoFont
        } else {
          let size = font?.pointSize ?? UIFont.preferredFont(forTextStyle: .body).pointSize
          let monoFont = (typography["monoFontFamily"] as? String).flatMap { UIFont(name: $0, size: size) } ?? UIFont.monospacedSystemFont(ofSize: size, weight: .regular)
          cachedMonoFont = monoFont
          attributes[.font] = monoFont
        }
      case "link": attributes[.foregroundColor] = ink("link", fallback: tintColor); attributes[.underlineStyle] = NSUnderlineStyle.single.rawValue
      default: break
      }
      textStorage.addAttributes(attributes, range: NSRange(location: lower, length: upper - lower))
    }
    textStorage.endEditing()
    hasAppliedDecorations = !decorations.isEmpty
    typingAttributes = base
  }
  /// One CA painter consumes the JS theme/typography owner; no chip has embedded controls.
  private var availableChipWidth: CGFloat {
    let viewWidth = max(0, bounds.width - textContainerInset.left - textContainerInset.right)
    let containerWidth = textContainer.size.width > 0 ? min(viewWidth, textContainer.size.width) : viewWidth
    return max(0, containerWidth - 2 * textContainer.lineFragmentPadding)
  }
  private func remeasureChips() {
    guard markedTextRange == nil else { pendingPresentation = true; return }
    let runs = referenceRuns()
    guard !runs.isEmpty else { return }
    var anyRedrawn = false
    for run in runs {
      if drawChip(run.attachment) {
        anyRedrawn = true
        layoutManager.invalidateLayout(forCharacterRange: run.range, actualCharacterRange: nil)
        layoutManager.invalidateDisplay(forCharacterRange: run.range)
      }
    }
    if anyRedrawn {
      contentMetricsDirty = true
      accessibilityDirty = true
    }
  }
  @discardableResult
  private func drawChip(_ attachment: ComposerReferenceAttachment) -> Bool {
    let availableWidth = availableChipWidth
    let label = attachment.reference["label"] as? String ?? ""
    let state = attachment.reference["state"] as? String
    let glyphName = attachment.reference["glyph"] as? String
    let signature = ComposerReferenceAttachment.DrawSignature(
      label: label,
      glyph: glyphName,
      state: state,
      selected: attachment.selected,
      availableWidth: availableWidth,
      presentationRevision: presentationRevision
    )
    if attachment.lastDrawSignature == signature && (attachment.image != nil || availableWidth <= 0) {
      return false
    }
    let font = self.font ?? UIFont.preferredFont(forTextStyle: .body)
    let scale: CGFloat
    if let cachedBodyScale {
      scale = cachedBodyScale
    } else {
      let computed = UIFontMetrics(forTextStyle: .body).scaledValue(for: 1, compatibleWith: traitCollection)
      cachedBodyScale = computed
      scale = computed
    }
    let height = CGFloat(typography["chipHeight"] as? Double ?? Double(font.lineHeight)) * scale
    let radius = CGFloat(typography["chipRadius"] as? Double ?? 0) * scale
    let inset = CGFloat(typography["chipPaddingLeft"] as? Double ?? 0) * scale
    let rightInset = CGFloat(typography["chipPaddingRight"] as? Double ?? 0) * scale
    let glyphSize = CGFloat(typography["chipGlyphSize"] as? Double ?? 0) * scale
    let gap = CGFloat(typography["chipGap"] as? Double ?? 0) * scale
    let maxLabel = CGFloat(typography["chipMaxLabelWidth"] as? Double ?? Double(bounds.width)) * scale
    let foreground = ink("chipForeground")
    let chipFont: UIFont
    if let cachedChipFont {
      chipFont = cachedChipFont
    } else {
      let resolved = (typography["chipFontFamily"] as? String).flatMap { UIFont(name: $0, size: font.pointSize) } ?? font
      cachedChipFont = resolved
      chipFont = resolved
    }
    let attributes: [NSAttributedString.Key: Any] = [.font: chipFont, .foregroundColor: foreground, .paragraphStyle: Self.chipParagraphStyle]
    let chromeWidth = inset + rightInset + glyphSize + gap
    let labelWidth = min(maxLabel, max(0, availableWidth - chromeWidth), ceil((label as NSString).size(withAttributes: attributes).width))
    let width = min(availableWidth, chromeWidth + labelWidth)
    guard width > 0, height > 0 else {
      attachment.image = nil
      attachment.bounds = .zero
      attachment.lastDrawSignature = signature
      return true
    }
    let opacity: CGFloat = state == "pending" || state == "removed" || state == "unavailable" ? 0.55 : 1
    let image = glyphName.flatMap { UIImage(systemName: $0) }
    attachment.image = UIGraphicsImageRenderer(size: CGSize(width: width, height: height)).image { context in
      context.cgContext.setAlpha(opacity)
      ink("chipBackground", fallback: .secondarySystemFill).setFill()
      UIBezierPath(roundedRect: CGRect(x: 0, y: 0, width: width, height: height), cornerRadius: radius).fill()
      if attachment.selected {
        ink("selection", fallback: tintColor).setStroke()
        let border = UIBezierPath(roundedRect: CGRect(x: 0.5, y: 0.5, width: width - 1, height: height - 1), cornerRadius: radius)
        border.lineWidth = 1; border.stroke()
      }
      image?.withTintColor(ink("chipGlyphForeground", fallback: foreground), renderingMode: .alwaysOriginal).draw(in: CGRect(x: inset, y: (height - glyphSize) / 2, width: glyphSize, height: glyphSize))
      (label as NSString).draw(in: CGRect(x: inset + glyphSize + gap, y: (height - font.lineHeight) / 2, width: labelWidth, height: font.lineHeight), withAttributes: attributes)
    }
    attachment.bounds = CGRect(x: 0, y: (font.capHeight - height) / 2, width: width, height: height)
    attachment.lastDrawSignature = signature
    return true
  }
  private func updateSelectionPresentation(runs precomputedRuns: [(range: NSRange, attachment: ComposerReferenceAttachment)]? = nil) {
    guard markedTextRange == nil else { return }
    let runs = precomputedRuns ?? referenceRuns()
    for run in runs {
      let selected = NSIntersectionRange(run.range, selectedRange).length > 0
      if run.attachment.selected != selected {
        run.attachment.selected = selected
        if drawChip(run.attachment) {
          layoutManager.invalidateDisplay(forCharacterRange: run.range)
        }
      }
    }
    if accessibilityDirty { updateAccessibility(runs: runs) }
  }
  private func referenceRect(_ range: NSRange, ensuringLayout: Bool = true) -> CGRect {
    if ensuringLayout { layoutManager.ensureLayout(for: textContainer) }
    let glyphRange = layoutManager.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
    return layoutManager.boundingRect(forGlyphRange: glyphRange, in: textContainer).offsetBy(dx: textContainerInset.left, dy: textContainerInset.top)
  }
  private func updateAccessibility(runs precomputedRuns: [(range: NSRange, attachment: ComposerReferenceAttachment)]? = nil) {
    let runs = precomputedRuns ?? referenceRuns()
    let hadReferenceAccessibility = !accessibleReferenceElements.isEmpty || (accessibilityCustomActions?.isEmpty == false)
    if !runs.isEmpty {
      layoutManager.ensureLayout(for: textContainer)
      var nextSignatures: [ReferenceAccessibilitySignature] = []
      nextSignatures.reserveCapacity(runs.count)
      for run in runs {
        let label = run.attachment.reference["accessibilityLabel"] as? String ?? run.attachment.reference["label"] as? String
        let ref = run.attachment.reference["ref"] as? String
        nextSignatures.append(ReferenceAccessibilitySignature(
          ref: ref,
          label: label,
          frame: referenceRect(run.range, ensuringLayout: false)
        ))
      }
      if nextSignatures != lastReferenceAccessibilitySignatures || !hadReferenceAccessibility {
        lastReferenceAccessibilitySignatures = nextSignatures
        accessibleReferenceElements = zip(runs, nextSignatures).map { run, signature in
          let element = ComposerReferenceAccessibilityElement(accessibilityContainer: self)
          element.accessibilityLabel = signature.label
          element.accessibilityTraits = .button
          element.accessibilityFrameInContainerSpace = signature.frame
          element.activate = { [weak self] in if let ref = run.attachment.reference["ref"] as? String { self?.onReferencePress?(ref) } }
          return element
        }
        accessibilityCustomActions = zip(runs, nextSignatures).map { run, signature in
          let name = signature.label ?? ""
          return UIAccessibilityCustomAction(name: name) { [weak self] _ in
            guard let ref = run.attachment.reference["ref"] as? String else { return false }
            self?.onReferencePress?(ref); return true
          }
        }
        onReferenceAccessibilityChange?()
      }
    } else if hadReferenceAccessibility {
      lastReferenceAccessibilitySignatures = []
      accessibleReferenceElements = []
      accessibilityCustomActions = []
      onReferenceAccessibilityChange?()
    }
    let nextValue = readableText(in: fullRange, runs: runs)
    if nextValue != lastAccessibilityValue {
      lastAccessibilityValue = nextValue
      accessibilityValue = nextValue
    }
    if accessibilityHintDirty {
      let nextHint = ([composerAccessibilityHint].compactMap { $0 } + decorations.compactMap { $0["label"] as? String }).joined(separator: ". ")
      if nextHint != lastAccessibilityHint {
        lastAccessibilityHint = nextHint
        accessibilityHint = nextHint
      }
      accessibilityHintDirty = false
    }
    accessibilityDirty = false
    lastAccessibilityBounds = bounds
  }
  @objc private func referenceTapped(_ recognizer: UITapGestureRecognizer) {
    let point = recognizer.location(in: self)
    if let run = referenceRuns().first(where: { referenceRect($0.range).contains(point) }), let ref = run.attachment.reference["ref"] as? String { onReferencePress?(ref) }
  }
  func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configurationForMenuAtLocation location: CGPoint) -> UIContextMenuConfiguration? {
    if let run = referenceRuns().first(where: { referenceRect($0.range).contains(location) }), let ref = run.attachment.reference["ref"] as? String {
      return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self] _ in
        var actions: [UIAction] = []
        if let title = self?.referenceMenuLabels["open"] {
          actions.append(UIAction(title: title, image: UIImage(systemName: "arrow.up.forward")) { _ in self?.onReferencePress?(ref) })
        }
        if let self, self.isEditable, let title = self.referenceMenuLabels["remove"] {
          actions.append(UIAction(title: title, image: UIImage(systemName: "trash")) { [weak self] _ in
            guard let self, let current = self.referenceRuns().first(where: { $0.attachment === run.attachment }) else { return }
            self.selectedRange = current.range
            self.insertText("")
          })
        }
        return UIMenu(children: actions)
      }
    }
    guard let position = closestPosition(to: location) else { return nil }
    let source = sourceOffset(forDisplay: offset(from: beginningOfDocument, to: position))
    guard let decoration = decorations.first(where: { ($0["start"] as? Int ?? 0) <= source && source < ($0["end"] as? Int ?? 0) }),
      let treatment = decoration["treatment"] as? [String: Any], treatment["kind"] as? String == "link",
      let destination = treatment["url"] as? String, let title = referenceMenuLabels["open"] else { return nil }
    return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self] _ in
      UIMenu(children: [UIAction(title: title, image: UIImage(systemName: "arrow.up.forward")) { _ in self?.onDecorationPress?(destination) }])
    }
  }
}
