import ExpoModulesCore
import UIKit

public final class HappierComposerInputModule: Module {
  public func definition() -> ModuleDefinition {
    Name("HappierComposerInput")
    View(HappierComposerInputView.self) {
      Events("onComposerChange", "onComposerHistoryDiscard", "onComposerSelection", "onComposerKeyPress", "onComposerSubmitEditing", "onComposerFocus", "onComposerBlur",
             "onComposerContentHeightChange", "onComposerScroll", "onComposerReferencePress", "onComposerDecorationPress", "onComposerAttachmentDrop", "onComposerPaste")
      Prop("acceptsAttachmentDrops") { (view: HappierComposerInputView, value: Bool) in
        if view.input.acceptsAttachmentDrops != value { view.input.acceptsAttachmentDrops = value }
      }
      Prop("attachmentDropScope") { (view: HappierComposerInputView, value: String) in
        if view.input.attachmentDropScope != value { view.input.attachmentDropScope = value }
      }
      Prop("value") { (view: HappierComposerInputView, value: String) in view.pendingValue = value }
      Prop("mostRecentEventCount") { (view: HappierComposerInputView, value: Int) in view.mostRecentEventCount = value }
      Prop("references") { (view: HappierComposerInputView, value: [[String: Any]]) in view.pendingReferences = value }
      Prop("decorations") { (view: HappierComposerInputView, value: [[String: Any]]) in view.pendingDecorations = value }
      Prop("theme") { (view: HappierComposerInputView, value: [String: String]) in view.input.setTheme(value) }
      Prop("typography") { (view: HappierComposerInputView, value: [String: Any]) in view.input.setTypography(value) }
      Prop("padding") { (view: HappierComposerInputView, value: [String: Double]) in view.input.setPadding(value) }
      Prop("maxHeight") { (view: HappierComposerInputView, value: Double?) in view.input.maximumHeight = value.map { CGFloat($0) } }
      Prop("minHeight") { (view: HappierComposerInputView, value: Double?) in view.input.minimumHeight = value.map { CGFloat($0) } ?? 0 }
      Prop("editable") { (view: HappierComposerInputView, value: Bool) in
        if view.input.isEditable != value { view.input.isEditable = value }
      }
      Prop("placeholder") { (view: HappierComposerInputView, value: String?) in view.input.placeholder = value ?? "" }
      Prop("referenceMenuLabels") { (view: HappierComposerInputView, value: [String: String]) in
        if view.input.referenceMenuLabels != value { view.input.referenceMenuLabels = value }
      }
      Prop("returnKeyType") { (view: HappierComposerInputView, value: String?) in
        let nextReturnKeyType: UIReturnKeyType = value == "send" ? .send : value == "done" ? .done : value == "go" ? .go : .default
        if view.input.returnKeyType != nextReturnKeyType { view.input.returnKeyType = nextReturnKeyType }
      }
      Prop("submitBehavior") { (view: HappierComposerInputView, value: String?) in
        let nextSubmitBehavior = value ?? "newline"
        if view.input.submitBehavior != nextSubmitBehavior { view.input.submitBehavior = nextSubmitBehavior }
      }
      Prop("autoFocus") { (view: HappierComposerInputView, value: Bool) in view.autoFocus = value }
      Prop("accessibilityLabel") { (view: HappierComposerInputView, value: String?) in
        if view.input.accessibilityLabel != value { view.input.accessibilityLabel = value }
      }
      Prop("accessibilityHint") { (view: HappierComposerInputView, value: String?) in view.input.composerAccessibilityHint = value }
      Prop("autoCorrect") { (view: HappierComposerInputView, value: Bool) in
        let nextAutoCorrect: UITextAutocorrectionType = value ? .yes : .no
        if view.input.autocorrectionType != nextAutoCorrect { view.input.autocorrectionType = nextAutoCorrect }
      }
      Prop("autoCapitalize") { (view: HappierComposerInputView, value: String?) in
        let nextAutoCapitalize: UITextAutocapitalizationType
        switch value {
        case "none": nextAutoCapitalize = .none
        case "words": nextAutoCapitalize = .words
        case "characters": nextAutoCapitalize = .allCharacters
        default: nextAutoCapitalize = .sentences
        }
        if view.input.autocapitalizationType != nextAutoCapitalize { view.input.autocapitalizationType = nextAutoCapitalize }
      }
      Prop("initialScrollY") { (view: HappierComposerInputView, value: Double?) in view.input.restoreScrollY(value.map { CGFloat($0) } ?? 0) }
      Prop("scrollRestoreToken") { (view: HappierComposerInputView, value: String?) in view.input.setScrollRestoreToken(value) }
      OnViewDidUpdateProps { (view: HappierComposerInputView) in view.applyControlledProps() }
      AsyncFunction("focus") { (view: HappierComposerInputView) in view.input.becomeFirstResponder() }
      AsyncFunction("blur") { (view: HappierComposerInputView) in view.input.resignFirstResponder() }
      AsyncFunction("setTextAndSelection") { (view: HappierComposerInputView, text: String, selection: [String: Int], references: [[String: Any]]) in
        view.input.setTextAndSelection(text, selection: selection, references: references)
      }
      AsyncFunction("setSelection") { (view: HappierComposerInputView, selection: [String: Int]) in view.input.setSourceSelection(selection) }
      AsyncFunction("offsetAtPoint") { (view: HappierComposerInputView, x: Double, y: Double) -> Int? in
        view.input.sourceOffsetAtWindowPoint(x: CGFloat(x), y: CGFloat(y))
      }
      AsyncFunction("setDropCaret") { (view: HappierComposerInputView, offset: Int?) in view.input.setDropCaret(offset) }
      AsyncFunction("getCaretRect") { (view: HappierComposerInputView) -> [String: Double]? in view.input.sourceCaretRect() }
    }
  }
}
