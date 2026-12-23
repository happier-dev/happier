import ExpoModulesCore
import UIKit

final class HomeCertificatePasswordView: ExpoView {
  private let field = UITextField()
  var accessibilityLabelText: String? {
    get { field.accessibilityLabel }
    set { field.accessibilityLabel = newValue }
  }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    field.isSecureTextEntry = true
    field.autocorrectionType = .no
    field.spellCheckingType = .no
    field.autocapitalizationType = .none
    field.font = .preferredFont(forTextStyle: .body)
    field.adjustsFontForContentSizeCategory = true
    field.textColor = .label
    addSubview(field)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    field.frame = bounds
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil { field.text = nil }
  }

  func takePassword() -> String {
    let password = field.text ?? ""
    field.text = nil
    return password
  }
}
