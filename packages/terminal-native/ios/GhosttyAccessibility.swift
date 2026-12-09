import UIKit

func makeGhosttyAccessibilitySummary(_ value: String, maxCharacters: Int = 4096) -> String {
  let withoutNulls = value.utf8.contains(0)
    ? value.replacingOccurrences(of: "\u{0000}", with: "")
    : value
  let cleaned = withoutNulls.trimmingCharacters(in: .whitespacesAndNewlines)
  guard cleaned.count > maxCharacters else { return cleaned }
  return String(cleaned.prefix(maxCharacters))
}

final class GhosttyAccessibilityModel {
  private struct ActionLabels: Equatable {
    let focus: String
    let copySelection: String
    let selectAll: String
    let openLink: String
  }

  private(set) var summary: String = ""
  private(set) var isAccepted = false
  private(set) var terminalLabel = ""
  private(set) var fallbackValue = ""
  private(set) var focusActionLabel = ""
  private(set) var copySelectionActionLabel = ""
  private(set) var selectAllActionLabel = ""
  private(set) var openLinkActionLabel = ""

  private var rawSummary: String?
  private var rawTerminalLabel: String?
  private var rawFallbackValue: String?
  private var rawFocusActionLabel: String?
  private var rawCopySelectionActionLabel: String?
  private var rawSelectAllActionLabel: String?
  private var rawOpenLinkActionLabel: String?

  private var lastAppliedActive: Bool?
  private var lastAppliedLabel: String?
  private var lastAppliedValue: String?
  private var lastAppliedActionLabels: ActionLabels?
  private weak var lastAppliedTarget: GhosttySurfaceView?

  func update(
    summary: String,
    accepted: Bool,
    terminalLabel: String,
    fallbackValue: String,
    focusActionLabel: String,
    copySelectionActionLabel: String,
    selectAllActionLabel: String,
    openLinkActionLabel: String
  ) {
    if rawSummary != summary {
      rawSummary = summary
      self.summary = summary.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    self.isAccepted = accepted
    if rawTerminalLabel != terminalLabel {
      rawTerminalLabel = terminalLabel
      self.terminalLabel = terminalLabel.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    if rawFallbackValue != fallbackValue {
      rawFallbackValue = fallbackValue
      self.fallbackValue = fallbackValue.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    if rawFocusActionLabel != focusActionLabel {
      rawFocusActionLabel = focusActionLabel
      self.focusActionLabel = focusActionLabel.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    if rawCopySelectionActionLabel != copySelectionActionLabel {
      rawCopySelectionActionLabel = copySelectionActionLabel
      self.copySelectionActionLabel = copySelectionActionLabel.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    if rawSelectAllActionLabel != selectAllActionLabel {
      rawSelectAllActionLabel = selectAllActionLabel
      self.selectAllActionLabel = selectAllActionLabel.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    if rawOpenLinkActionLabel != openLinkActionLabel {
      rawOpenLinkActionLabel = openLinkActionLabel
      self.openLinkActionLabel = openLinkActionLabel.trimmingCharacters(in: .whitespacesAndNewlines)
    }
  }

  func apply(to surfaceView: GhosttySurfaceView) {
    let targetChanged = lastAppliedTarget !== surfaceView
    if targetChanged {
      lastAppliedTarget = surfaceView
      lastAppliedActive = nil
      lastAppliedLabel = nil
      lastAppliedValue = nil
      lastAppliedActionLabels = nil
    }

    guard isAccepted,
          !terminalLabel.isEmpty,
          !fallbackValue.isEmpty,
          !focusActionLabel.isEmpty,
          !copySelectionActionLabel.isEmpty else {
      if lastAppliedActive != false {
        lastAppliedActive = false
        lastAppliedLabel = nil
        lastAppliedValue = nil
        lastAppliedActionLabels = nil
        surfaceView.isAccessibilityElement = false
        surfaceView.accessibilityLabel = nil
        surfaceView.accessibilityValue = nil
        surfaceView.setTerminalAccessibilityCustomActions(nil)
      }
      return
    }

    let exposedSummary = summary.isEmpty ? fallbackValue : summary
    // UIKit owns UITextInput value semantics, so XCTest and VoiceOver do not
    // reliably expose a separately assigned value. Include the bounded current
    // viewport in the node label while retaining the value for clients that do.
    if lastAppliedActive != true {
      lastAppliedActive = true
      surfaceView.isAccessibilityElement = true
      surfaceView.accessibilityTraits = [.staticText, .updatesFrequently]
    }
    if lastAppliedValue != exposedSummary || lastAppliedLabel == nil {
      let nextLabel = "\(terminalLabel). \(exposedSummary)"
      if lastAppliedLabel != nextLabel {
        lastAppliedLabel = nextLabel
        surfaceView.accessibilityLabel = nextLabel
      }
      if lastAppliedValue != exposedSummary {
        lastAppliedValue = exposedSummary
        surfaceView.accessibilityValue = exposedSummary
      }
    } else {
      let expectedPrefixLength = terminalLabel.utf8.count + 2 + exposedSummary.utf8.count
      if lastAppliedLabel?.utf8.count != expectedPrefixLength || lastAppliedLabel?.hasPrefix(terminalLabel) != true {
        let nextLabel = "\(terminalLabel). \(exposedSummary)"
        if lastAppliedLabel != nextLabel {
          lastAppliedLabel = nextLabel
          surfaceView.accessibilityLabel = nextLabel
        }
      }
    }

    let nextActionLabels = ActionLabels(
      focus: focusActionLabel,
      copySelection: copySelectionActionLabel,
      selectAll: selectAllActionLabel,
      openLink: openLinkActionLabel
    )
    if lastAppliedActionLabels != nextActionLabels {
      lastAppliedActionLabels = nextActionLabels
      var actions = [
        UIAccessibilityCustomAction(
          name: focusActionLabel,
          target: surfaceView,
          selector: #selector(GhosttySurfaceView.accessibilityFocusTerminalAction)
        ),
        UIAccessibilityCustomAction(
          name: copySelectionActionLabel,
          target: surfaceView,
          selector: #selector(GhosttySurfaceView.accessibilityCopySelectionAction)
        ),
      ]
      if !selectAllActionLabel.isEmpty {
        actions.append(UIAccessibilityCustomAction(
          name: selectAllActionLabel,
          target: surfaceView,
          selector: #selector(GhosttySurfaceView.accessibilitySelectAllAction)
        ))
      }
      if !openLinkActionLabel.isEmpty {
        actions.append(UIAccessibilityCustomAction(
          name: openLinkActionLabel,
          target: surfaceView,
          selector: #selector(GhosttySurfaceView.accessibilityOpenLinkAction)
        ))
      }
      surfaceView.setTerminalAccessibilityCustomActions(actions)
    }
  }
}
