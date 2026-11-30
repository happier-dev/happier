// Native renderer for the HappierFocusLiveActivity (Dynamic Island, Lock Screen, StandBy,
// Watch Smart Stack and CarPlay). It draws the JSON snapshot that
// `apps/ui/sources/activity/adapters/ios/liveActivities/buildLiveActivitySnapshots.ts` produces.
// The snapshot owns state, copy, choices and targets; this file only decides how they look.
// Design basis: .project/tmp/ios-la-audit-1129/design/spec.md §1 and §3.

import ActivityKit
import SwiftUI
import UIKit
import WidgetKit
internal import ExpoWidgets

// MARK: - Tokens

/// The island and the Lock Screen banner are one ink object, so one palette serves both appearances.
enum LiveActivityInk {
  static let primary = Color.white
  static let secondary = Color.white.opacity(0.62)
  static let tertiary = Color.white.opacity(0.40)
  /// PLANET_ATTENTION_HEX.dark (packages/brand/planet.mjs): amber means the Session needs you.
  static let attention = Color(red: 0xE0 / 255, green: 0xB6 / 255, blue: 0x5A / 255)
  /// state.danger, dark text and mark (apps/ui/sources/theme): rose means failed.
  static let dangerText = Color(red: 0xF5 / 255, green: 0x8B / 255, blue: 0x89 / 255)
  static let dangerMark = Color(red: 0xEE / 255, green: 0x6E / 255, blue: 0x6C / 255)
  /// overlay.stageImmersive, the desktop notch's ink plane.
  static let planeSolid = Color(red: 0x0C / 255, green: 0x0B / 255, blue: 0x0B / 255)
  static let plane = planeSolid.opacity(0.88)
  static let island = Color.black
  static let onPrimary = planeSolid
  static let secondaryFill = Color.white.opacity(0.10)
  static let secondaryStroke = Color.white.opacity(0.18)
  /// PLANET_LIGHT_RAMP (packages/brand/planet.mjs), the planet mark's atmosphere.
  static let planetRamp: [Color] = [
    Color(red: 0xFF / 255, green: 0xB1 / 255, blue: 0x4A / 255),
    Color(red: 0xF5 / 255, green: 0x8B / 255, blue: 0xA8 / 255),
    Color(red: 0xA9 / 255, green: 0x8C / 255, blue: 0xF5 / 255),
    Color(red: 0x6D / 255, green: 0x94 / 255, blue: 0xFF / 255),
  ]
}

private enum LiveActivityType {
  static let compactNumber = Font.system(size: 15, weight: .semibold, design: .rounded)
  static let title = Font.system(.callout, design: .rounded).weight(.semibold)
  static let stateLine = Font.system(.footnote).weight(.medium)
  static let reading = Font.system(.subheadline)
  static let button = Font.system(.subheadline, design: .rounded).weight(.semibold)
  static let timer = Font.system(.subheadline, design: .rounded).weight(.semibold)
  static let smallTitle = Font.system(.footnote, design: .rounded).weight(.semibold)
  static let smallLine = Font.system(.caption).weight(.medium)
  static let standByTimer = Font.system(size: 34, weight: .semibold, design: .rounded)
  static let glyph = Font.system(size: 14, weight: .semibold)
}

private func liveActivityString(_ key: String) -> String {
  NSLocalizedString(key, tableName: "LiveActivity", comment: "")
}

// MARK: - Snapshot (decoded JSON; every field optional so an older activity still renders)

struct LiveActivityIdentity: Decodable, Hashable {
  let kind: String?
  let assetKey: String?
}

struct LiveActivityWork: Decodable, Hashable {
  let bucket: String?
  let tone: String?
}

struct LiveActivityChoice: Decodable, Hashable {
  let id: String
  let label: String?
  let labelKey: String?
  /// The permission-choice owner's primary (Allow once); it gets the one filled button.
  let primary: Bool?
  /// "approve" or "deny" (getSessionPermissionChoiceKind); question answers carry "option".
  let kind: String?
  /// The interaction target the runtime parses; a choice without one renders no button.
  let target: String?
  let accessibilityLabel: String?

  var displayLabel: String { labelKey.map(liveActivityString) ?? label ?? "" }
  var displayAccessibilityLabel: String { labelKey.map(liveActivityString) ?? accessibilityLabel ?? displayLabel }
}

struct LiveActivityAsk: Decodable, Hashable {
  let kind: String?
  let sinceMs: Double?
  let summary: String?
  let choices: [LiveActivityChoice]?
  let replyTarget: String?
}

struct LiveActivityPendingAction: Decodable, Hashable {
  let choiceId: String?
  let phase: String?
}

struct LiveActivitySnapshot: Decodable, Hashable {
  let title: String?
  let titleKey: String?
  let subtitle: String?
  let previewText: String?
  let statusText: String?
  let attentionState: String?
  let staleAt: Double?
  let sessionTarget: String?
  let overflowTarget: String?
  let overflowCount: Int?
  let totalAttentionCount: Int?
  let allowActionButtons: Bool?
  let work: LiveActivityWork?
  let turnStartedAtMs: Double?
  let ask: LiveActivityAsk?
  let identity: LiveActivityIdentity?
  let overflowIdentities: [LiveActivityIdentity]?
  let pendingAction: LiveActivityPendingAction?
  /// Every ask action requires an unlocked device (LiveActivitySessionFacts.requiresUnlock).
  let requiresUnlock: Bool?

  static func decode(_ props: String) -> LiveActivitySnapshot? {
    guard let data = props.data(using: .utf8) else { return nil }
    return try? JSONDecoder().decode(LiveActivitySnapshot.self, from: data)
  }
}

// MARK: - Presentation model (pure mapping from snapshot facts to visual roles)

enum LiveActivityPhase {
  case needsYou, working, finished, failed, offline, idle
}

enum LiveActivityTrailing: Hashable {
  case timer(start: Date, end: Date, color: Color)
  case count(Int)
  case glyph(symbol: String, color: Color, label: String)
  case none
}

struct LiveActivityModel {
  let activityName: String
  let snapshot: LiveActivitySnapshot
  let isStale: Bool

  init(state: LiveActivityAttributes.ContentState, isStale: Bool) {
    activityName = state.name
    snapshot = LiveActivitySnapshot.decode(state.props) ?? LiveActivitySnapshot.decode("{}")!
    self.isStale = isStale
  }

  var title: String { snapshot.titleKey == "liveActivity.state" ? liveActivityString(workLabelKey) : snapshot.title ?? "" }

  var phase: LiveActivityPhase {
    if snapshot.work?.tone == "danger" { return .failed }
    switch snapshot.work?.bucket {
    case "needs_you": return .needsYou
    case "working": return .working
    case "finished": return .finished
    case "offline": return .offline
    default: return .idle
    }
  }

  var severalNeedYou: Bool { phase == .needsYou && snapshot.totalAttentionCount.map { $0 > 1 } == true }
  var showsDot: Bool { phase == .needsYou && snapshot.pendingAction?.phase != "done" }

  var pendingPhase: String? { snapshot.pendingAction?.phase }

  var pendingLabel: String? {
    switch pendingPhase {
    case "sending": return liveActivityString("liveActivity.sending")
    case "done": return liveActivityString("liveActivity.done")
    case "failed": return liveActivityString("liveActivity.failed")
    default: return nil
    }
  }

  var stateWord: String {
    if isStale { return liveActivityString("liveActivity.stale") }
    if let pending = pendingLabel {
      return pending.trimmingCharacters(in: CharacterSet(charactersIn: "…. "))
    }
    if let statusText = snapshot.statusText { return statusText }
    return liveActivityString(workLabelKey)
  }

  private var workLabelKey: String {
    switch phase {
    case .needsYou:
      if snapshot.attentionState == "permission_required" { return "liveActivity.permission" }
      if snapshot.attentionState == "action_required", snapshot.ask?.kind == "question" { return "liveActivity.question" }
      return "liveActivity.needsYou"
    case .working: return "liveActivity.working"
    case .finished: return "liveActivity.finished"
    case .idle: return "liveActivity.idle"
    case .offline: return "liveActivity.offline"
    case .failed: return "liveActivity.failed"
    }
  }

  var stateColor: Color {
    if isStale || pendingPhase != nil { return LiveActivityInk.secondary }
    switch phase {
    case .needsYou: return LiveActivityInk.attention
    case .failed: return LiveActivityInk.dangerText
    default: return LiveActivityInk.secondary
    }
  }

  var accessibilitySummary: String {
    [title, stateWord].filter { !$0.isEmpty }.joined(separator: ", ")
  }

  /// Times are bounded by staleAt, so a frozen activity stops counting on its own.
  private var timerEnd: Date {
    if let staleAt = snapshot.staleAt { return Date(timeIntervalSince1970: staleAt / 1000) }
    return Date().addingTimeInterval(8 * 3600)
  }

  private func timer(sinceMs: Double?, color: Color) -> LiveActivityTrailing {
    guard let sinceMs else { return .none }
    let start = Date(timeIntervalSince1970: sinceMs / 1000)
    return .timer(start: min(start, timerEnd), end: timerEnd, color: color)
  }

  /// Compact trades the wait time for the count when several Sessions need you; the larger
  /// presentations keep the time and say "N more need you" in their own row.
  var trailing: LiveActivityTrailing { trailing(compact: true) }
  var expandedTrailing: LiveActivityTrailing { trailing(compact: false) }

  private func trailing(compact: Bool) -> LiveActivityTrailing {
    // Compact has room for one sign, so sending shows the ellipsis; larger presentations keep
    // the time and say "Allowing…" in their own row.
    if compact, pendingPhase == "sending" {
      return .glyph(symbol: "ellipsis", color: LiveActivityInk.secondary, label: stateWord)
    }
    switch phase {
    case .needsYou:
      if compact, severalNeedYou, let count = snapshot.totalAttentionCount { return .count(count) }
      // Once answered, the wait is no longer waiting on the person: it leaves amber.
      let color = pendingPhase == nil ? LiveActivityInk.attention : LiveActivityInk.secondary
      return timer(sinceMs: snapshot.ask?.sinceMs ?? snapshot.turnStartedAtMs, color: color)
    case .working, .idle:
      return timer(sinceMs: snapshot.turnStartedAtMs, color: LiveActivityInk.secondary)
    case .finished:
      return .glyph(symbol: "checkmark", color: LiveActivityInk.secondary, label: stateWord)
    case .failed:
      return .glyph(symbol: "exclamationmark.triangle.fill", color: LiveActivityInk.dangerMark, label: stateWord)
    case .offline:
      return .glyph(symbol: "wifi.slash", color: LiveActivityInk.tertiary, label: stateWord)
    }
  }

  var askText: String? {
    guard let summary = snapshot.ask?.summary, !summary.isEmpty else { return nil }
    return summary
  }

  var readingText: String? { askText ?? snapshot.previewText }

  var readingIsAsk: Bool { askText != nil }

  var canAct: Bool { snapshot.allowActionButtons == true }

  var choices: [LiveActivityChoice] { canAct ? (snapshot.ask?.choices ?? []).filter { $0.target != nil } : [] }

  /// The unlock requirement belongs to the snapshot; a missing fact fails closed to unlock.
  func intentKind(for choice: LiveActivityChoice) -> LiveActivityIntentKind {
    if snapshot.requiresUnlock == false, choice.kind == "deny" { return .plain }
    return .requiresUnlock
  }

  var isQuestion: Bool { snapshot.ask?.kind == "question" }

  var overflowLabel: String? {
    guard let count = snapshot.overflowCount, count > 0 else { return nil }
    return String.localizedStringWithFormat(liveActivityString("liveActivity.moreNeedYou"), Int64(count))
  }
}

// MARK: - Widget

struct HappierFocusLiveActivityWidget: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: LiveActivityAttributes.self) { context in
      LiveActivityLockScreenView(model: LiveActivityModel(state: context.state, isStale: context.isStale))
        .widgetURL(getLiveActivityUrl(forName: context.state.name))
    } dynamicIsland: { context in
      let model = LiveActivityModel(state: context.state, isStale: context.isStale)
      return DynamicIsland {
        // Mark and time ride the sensor line; title, state, the ask and the decision run the full
        // width below, within the 160 pt expanded cap.
        DynamicIslandExpandedRegion(.leading) {
          LiveActivityMark(identity: model.snapshot.identity, slot: 28, showsDot: model.showsDot, ring: LiveActivityInk.island, dimmed: model.isStale)
            .accessibilityLabel(model.accessibilitySummary)
            .padding(.leading, 6)
        }
        DynamicIslandExpandedRegion(.trailing) {
          LiveActivityTrailingView(trailing: model.expandedTrailing, font: LiveActivityType.timer, maxWidth: 56)
            .padding(.trailing, 6)
        }
        DynamicIslandExpandedRegion(.bottom) {
          LiveActivityExpandedBody(model: model, buttonHeight: 30)
            .padding(.horizontal, 6)
        }
      } compactLeading: {
        LiveActivityMark(identity: model.snapshot.identity, slot: 24, showsDot: model.showsDot, ring: LiveActivityInk.island, dimmed: model.isStale)
          .accessibilityLabel(model.accessibilitySummary)
      } compactTrailing: {
        LiveActivityTrailingView(trailing: model.trailing, font: LiveActivityType.compactNumber, maxWidth: 44)
      } minimal: {
        // Who only. With several Sessions waiting the island does not claim one of them.
        LiveActivityMark(
          identity: model.severalNeedYou ? nil : model.snapshot.identity,
          slot: 24,
          showsDot: model.showsDot,
          ring: LiveActivityInk.island,
          dimmed: model.isStale
        )
        .accessibilityLabel(model.accessibilitySummary)
      }
      .widgetURL(getLiveActivityUrl(forName: context.state.name))
      .keylineTint(model.showsDot ? LiveActivityInk.attention.opacity(0.6) : nil)
    }
    .liveActivitySupplementalFamilies()
  }
}

private extension WidgetConfiguration {
  func liveActivitySupplementalFamilies() -> some WidgetConfiguration {
    if #available(iOS 18.0, iOSApplicationExtension 18.0, *) {
      return self.supplementalActivityFamilies([.small, .medium])
    } else {
      return self
    }
  }
}

// MARK: - Identity mark

/// Who: the agent mark (or the Happier planet), with the one amber needs-you dot anchored to the slot.
struct LiveActivityMark: View {
  let identity: LiveActivityIdentity?
  let slot: CGFloat
  let showsDot: Bool
  let ring: Color
  var dimmed: Bool = false

  private var assetName: String? {
    guard identity?.kind == "agent", let key = identity?.assetKey, !key.isEmpty else { return nil }
    let name = "agent-mark-\(key)"
    return UIImage(named: name) == nil ? nil : name
  }

  var body: some View {
    ZStack(alignment: .bottomTrailing) {
      Group {
        if let assetName {
          Image(assetName)
            .renderingMode(.template)
            .resizable()
            .scaledToFit()
            .foregroundStyle(LiveActivityInk.primary)
            .frame(width: slot * 0.72, height: slot * 0.72)
        } else {
          LiveActivityPlanetMark()
            .frame(width: slot * 0.68, height: slot * 0.68)
        }
      }
      .frame(width: slot, height: slot)
      .opacity(dimmed ? 0.6 : 1)

      if showsDot {
        Circle()
          .fill(LiveActivityInk.attention)
          .frame(width: 8, height: 8)
          .padding(2)
          .background(Circle().fill(ring))
          .widgetAccentable()
          .transition(.opacity)
      }
    }
    .frame(width: slot, height: slot)
  }
}

/// The Happier planet: a lit sphere in the brand atmosphere.
struct LiveActivityPlanetMark: View {
  var body: some View {
    Circle()
      .fill(LinearGradient(colors: LiveActivityInk.planetRamp, startPoint: .topLeading, endPoint: .bottomTrailing))
      .overlay(
        Circle().fill(
          RadialGradient(
            colors: [Color.white.opacity(0.35), Color.clear, Color.black.opacity(0.45)],
            center: UnitPoint(x: 0.32, y: 0.28),
            startRadius: 0,
            endRadius: 18
          )
        )
      )
  }
}

// MARK: - Trailing (timer, count or glyph)

struct LiveActivityTrailingView: View {
  let trailing: LiveActivityTrailing
  let font: Font
  let maxWidth: CGFloat

  var body: some View {
    switch trailing {
    case let .timer(start, end, color):
      Text(timerInterval: start...end, countsDown: false)
        .font(font)
        .monospacedDigit()
        .foregroundStyle(color)
        .multilineTextAlignment(.trailing)
        .lineLimit(1)
        .minimumScaleFactor(0.7)
        // A timer's text is greedy and the system sizes regions from ideal widths, so the slot is
        // a fixed, trailing-aligned width (never fixedSize: expo/expo#51863).
        .frame(width: maxWidth, alignment: .trailing)
    case let .count(value):
      Text("\(value)")
        .font(font)
        .monospacedDigit()
        .foregroundStyle(LiveActivityInk.attention)
        .contentTransition(.numericText())
    case let .glyph(symbol, color, label):
      Image(systemName: symbol)
        .font(LiveActivityType.glyph)
        .symbolRenderingMode(.monochrome)
        .foregroundStyle(color)
        .liveActivitySymbolTransition()
        .accessibilityLabel(label)
    case .none:
      EmptyView()
    }
  }
}

// MARK: - Title, state line, reading text

struct LiveActivityHeading: View {
  let model: LiveActivityModel
  var titleFont: Font = LiveActivityType.title
  var lineFont: Font = LiveActivityType.stateLine
  var lineSpacing: CGFloat = 2

  var body: some View {
    VStack(alignment: .leading, spacing: lineSpacing) {
      Text(model.title)
        .font(titleFont)
        .foregroundStyle(LiveActivityInk.primary)
        .lineLimit(1)
      stateLine
        .font(lineFont)
        .lineLimit(1)
        .contentTransition(.opacity)
    }
  }

  private var stateLine: Text {
    let word = Text(model.stateWord).foregroundColor(model.stateColor)
    guard let context = model.snapshot.subtitle, !context.isEmpty else { return word }
    if model.stateWord.isEmpty { return Text(context).foregroundColor(LiveActivityInk.secondary) }
    return word + Text(" · \(context)").foregroundColor(LiveActivityInk.secondary)
  }
}

struct LiveActivityReadingText: View {
  let text: String
  let isAsk: Bool
  var lineLimit: Int = 2

  var body: some View {
    Text(Self.attributed(text))
      .font(LiveActivityType.reading)
      .foregroundStyle(isAsk ? LiveActivityInk.primary : LiveActivityInk.secondary)
      .lineLimit(lineLimit)
      .lineSpacing(2)
      .fixedSize(horizontal: false, vertical: true)
  }

  /// Inline code in an ask ("Run `pnpm test`") reads as code; nothing else is interpreted.
  static func attributed(_ text: String) -> AttributedString {
    let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
    return (try? AttributedString(markdown: text, options: options)) ?? AttributedString(text)
  }
}

// MARK: - Actions

struct LiveActivityButtonLabel: View {
  let text: String
  var symbol: String? = nil
  let primary: Bool
  let height: CGFloat
  @Environment(\.isLuminanceReduced) private var isLuminanceReduced

  var body: some View {
    HStack(spacing: 6) {
      if let symbol {
        Image(systemName: symbol).font(LiveActivityType.glyph)
      }
      Text(text).lineLimit(1).fixedSize()
    }
    .font(LiveActivityType.button)
    .foregroundStyle(primary && !isLuminanceReduced ? LiveActivityInk.onPrimary : LiveActivityInk.primary)
    .padding(.horizontal, 14)
    .frame(height: height)
    .frame(maxWidth: .infinity)
    .background(Capsule().fill(fill))
    .overlay(Capsule().strokeBorder(stroke, lineWidth: 1))
    .contentShape(Capsule())
  }

  // Night StandBy and Always-On turn fills into strokes; the shape keeps the meaning.
  private var fill: Color {
    if isLuminanceReduced { return .clear }
    return primary ? LiveActivityInk.primary : LiveActivityInk.secondaryFill
  }

  private var stroke: Color {
    if isLuminanceReduced { return primary ? LiveActivityInk.primary : LiveActivityInk.secondaryStroke }
    return primary ? .clear : LiveActivityInk.secondaryStroke
  }
}

enum LiveActivityIntentKind {
  /// Refusing or opening; runs without unlock.
  case plain
  /// Grants or answers on the person's behalf; the system asks for unlock first.
  case requiresUnlock
  /// Continues in the app (Reply, Open); opening the app needs an unlocked device.
  case opensApp
}

struct LiveActivityIntentButton<Label: View>: View {
  let activityName: String
  let target: String
  let kind: LiveActivityIntentKind
  let accessibilityLabel: String
  @ViewBuilder let label: () -> Label

  var body: some View {
    if #available(iOS 17.0, *) {
      Group {
        switch kind {
        case .plain:
          Button(intent: LiveActivityUserInteraction(source: activityName, target: target), label: label)
        case .requiresUnlock:
          Button(intent: LiveActivityAuthenticatedUserInteraction(source: activityName, target: target), label: label)
        case .opensApp:
          Button(intent: LiveActivityOpenAppUserInteraction(source: activityName, target: target), label: label)
        }
      }
      .buttonStyle(.plain)
      .accessibilityLabel(accessibilityLabel)
    }
  }
}

/// The decision row: Deny | Allow once, plus the lasting grant only when it fits.
struct LiveActivityPermissionRow: View {
  let model: LiveActivityModel
  let height: CGFloat

  private var allowOnce: LiveActivityChoice? { model.choices.first { $0.primary == true } }
  private var deny: LiveActivityChoice? { model.choices.first { $0.kind == "deny" } }
  private var lasting: LiveActivityChoice? {
    model.choices.first { $0.primary != true && $0.kind != "deny" }
  }

  var body: some View {
    ViewThatFits(in: .horizontal) {
      if let lasting {
        row([lasting, deny, allowOnce].compactMap { $0 })
      }
      row([deny, allowOnce].compactMap { $0 })
    }
  }

  private func row(_ choices: [LiveActivityChoice]) -> some View {
    HStack(spacing: 8) {
      ForEach(choices, id: \.id) { choice in
        let primary = choice.primary == true
        LiveActivityIntentButton(
          activityName: model.activityName,
          target: choice.target ?? "",
          kind: model.intentKind(for: choice),
          accessibilityLabel: choice.displayAccessibilityLabel
        ) {
          LiveActivityButtonLabel(text: choice.displayLabel, symbol: primary ? "checkmark" : nil, primary: primary, height: height)
        }
      }
    }
  }
}

/// A question: at most two short answers, then Reply, which continues in the composer.
struct LiveActivityQuestionRow: View {
  let model: LiveActivityModel
  let height: CGFloat

  private var options: [LiveActivityChoice] {
    let options = model.choices.filter { $0.kind == "option" }
    guard options.count <= 2, options.allSatisfy({ $0.displayLabel.count <= 12 }) else { return [] }
    return options
  }

  var body: some View {
    HStack(spacing: 8) {
      ForEach(options, id: \.id) { option in
        LiveActivityIntentButton(
          activityName: model.activityName,
          target: option.target ?? "",
          kind: model.intentKind(for: option),
          accessibilityLabel: option.displayAccessibilityLabel
        ) {
          LiveActivityButtonLabel(text: option.displayLabel, primary: false, height: height).fixedSize()
        }
      }
      Spacer(minLength: 0)
      if let reply = model.snapshot.ask?.replyTarget {
        let label = liveActivityString("liveActivity.reply")
        LiveActivityIntentButton(activityName: model.activityName, target: reply, kind: .opensApp, accessibilityLabel: label) {
          LiveActivityButtonLabel(text: label, symbol: "arrowshape.turn.up.left.fill", primary: true, height: height).fixedSize()
        }
      }
    }
  }
}

/// After a press the row never goes silent: sending, then the resolved line, or an honest failure.
struct LiveActivityPendingRow: View {
  let model: LiveActivityModel

  var body: some View {
    let label = model.pendingLabel ?? ""
    switch model.pendingPhase {
    case "failed":
      LiveActivityIntentButton(
        activityName: model.activityName,
        target: model.snapshot.sessionTarget ?? "",
        kind: .opensApp,
        accessibilityLabel: label
      ) {
        Text(label).font(LiveActivityType.reading).foregroundStyle(LiveActivityInk.dangerText)
      }
    case "done":
      Label {
        Text(label)
      } icon: {
        Image(systemName: "checkmark").font(LiveActivityType.glyph)
      }
      .font(LiveActivityType.reading)
      .foregroundStyle(LiveActivityInk.primary)
    default:
      Label {
        Text(label)
      } icon: {
        Image(systemName: "ellipsis").font(LiveActivityType.glyph)
      }
      .font(LiveActivityType.reading)
      .foregroundStyle(LiveActivityInk.secondary)
    }
  }
}

/// "2 more need you": a stack of who, opening the Inbox when the snapshot names a target.
struct LiveActivityOverflowRow: View {
  let model: LiveActivityModel

  var body: some View {
    if let label = model.overflowLabel {
      let content = HStack(spacing: 8) {
        HStack(spacing: -6) {
          ForEach(Array((model.snapshot.overflowIdentities ?? []).prefix(3).enumerated()), id: \.offset) { _, identity in
            LiveActivityMark(identity: identity, slot: 16, showsDot: false, ring: LiveActivityInk.island)
          }
        }
        Text(label)
          .font(LiveActivityType.stateLine)
          .foregroundStyle(LiveActivityInk.secondary)
          .contentTransition(.numericText())
      }
      if let target = model.snapshot.overflowTarget {
        LiveActivityIntentButton(activityName: model.activityName, target: target, kind: .opensApp, accessibilityLabel: label) {
          content
        }
      } else {
        content
      }
    }
  }
}

/// The action zone for the current state, shared by the expanded island and the banner.
struct LiveActivityActions: View {
  let model: LiveActivityModel
  let buttonHeight: CGFloat

  var body: some View {
    Group {
      if model.pendingPhase != nil {
        LiveActivityPendingRow(model: model)
      } else if model.phase == .needsYou, model.isQuestion, model.canAct {
        LiveActivityQuestionRow(model: model, height: buttonHeight)
      } else if model.phase == .needsYou, !model.choices.isEmpty {
        LiveActivityPermissionRow(model: model, height: buttonHeight)
      }
    }
    .liveActivityPushTransition()
  }

  static func hasContent(_ model: LiveActivityModel) -> Bool {
    if model.pendingPhase != nil { return true }
    if model.phase == .needsYou { return model.canAct && (model.isQuestion || !model.choices.isEmpty) }
    return false
  }
}

// MARK: - Expanded island

struct LiveActivityExpandedBody: View {
  let model: LiveActivityModel
  let buttonHeight: CGFloat

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      LiveActivityHeading(model: model, lineSpacing: 1)
      if let reading = model.readingText {
        // Under a decision row the island keeps the ask to one line to stay within its cap;
        // the Lock Screen banner gives it two.
        LiveActivityReadingText(text: reading, isAsk: model.readingIsAsk, lineLimit: LiveActivityActions.hasContent(model) ? 1 : 2)
          .padding(.top, 2)
      }
      if LiveActivityActions.hasContent(model) {
        LiveActivityActions(model: model, buttonHeight: buttonHeight)
          .padding(.top, 6)
      }
      // Within the 160 pt cap the decision wins; the compact count still says how many wait.
      if !LiveActivityActions.hasContent(model) {
        LiveActivityOverflowRow(model: model)
          .padding(.top, model.overflowLabel != nil ? 8 : 0)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
  }
}

// MARK: - Lock Screen, StandBy, Watch and CarPlay

struct LiveActivityLockScreenView: View {
  let model: LiveActivityModel

  var body: some View {
    if #available(iOS 18.0, *) {
      LiveActivityFamilyView(model: model)
    } else {
      LiveActivityBanner(model: model)
    }
  }
}

@available(iOS 18.0, *)
struct LiveActivityFamilyView: View {
  let model: LiveActivityModel
  @Environment(\.activityFamily) private var activityFamily

  var body: some View {
    if activityFamily == .small {
      LiveActivitySmallView(model: model)
    } else {
      LiveActivityBanner(model: model)
    }
  }
}

/// The island opened out: the same grid on the ink plane, one 16 pt content edge.
struct LiveActivityBanner: View {
  let model: LiveActivityModel
  @Environment(\.isActivityFullscreen) private var isFullscreen

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(alignment: .top, spacing: 12) {
        LiveActivityMark(
          identity: model.snapshot.identity,
          slot: isFullscreen ? 40 : 28,
          showsDot: model.showsDot,
          ring: isFullscreen ? LiveActivityInk.island : LiveActivityInk.planeSolid,
          dimmed: model.isStale
        )
        .accessibilityLabel(model.accessibilitySummary)
        LiveActivityHeading(model: model)
        Spacer(minLength: 8)
        LiveActivityTrailingView(
          trailing: model.expandedTrailing,
          font: isFullscreen ? LiveActivityType.standByTimer : LiveActivityType.timer,
          maxWidth: isFullscreen ? 128 : 56
        )
      }
      if let reading = model.readingText {
        LiveActivityReadingText(text: reading, isAsk: model.readingIsAsk)
          .padding(.top, 8)
      }
      if LiveActivityActions.hasContent(model) {
        LiveActivityActions(model: model, buttonHeight: 40)
          .padding(.top, 12)
      }
      if !LiveActivityActions.hasContent(model) {
        LiveActivityOverflowRow(model: model)
          .padding(.top, model.overflowLabel != nil ? 10 : 0)
      }
    }
    .padding(16)
    .frame(maxWidth: .infinity, alignment: .leading)
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    // StandBy draws on black, so the plane goes; everywhere else the banner is the ink plane.
    .activityBackgroundTint(isFullscreen ? Color.clear : LiveActivityInk.plane)
    .activitySystemActionForegroundColor(LiveActivityInk.primary)
  }
}

/// Watch Smart Stack and CarPlay: who, the Session, state and time. No preview, no buttons.
struct LiveActivitySmallView: View {
  let model: LiveActivityModel

  var body: some View {
    HStack(spacing: 8) {
      LiveActivityMark(identity: model.snapshot.identity, slot: 20, showsDot: model.showsDot, ring: LiveActivityInk.planeSolid, dimmed: model.isStale)
        .accessibilityLabel(model.accessibilitySummary)
      VStack(alignment: .leading, spacing: 1) {
        Text(model.title)
          .font(LiveActivityType.smallTitle)
          .foregroundStyle(LiveActivityInk.primary)
          .lineLimit(1)
        smallLine
          .font(LiveActivityType.smallLine)
          .lineLimit(1)
      }
      Spacer(minLength: 0)
    }
    .padding(.horizontal, 10)
    .padding(.vertical, 8)
    .activityBackgroundTint(LiveActivityInk.plane)
  }

  private var smallLine: Text {
    let word = Text(model.stateWord).foregroundColor(model.stateColor)
    switch model.trailing {
    case let .timer(start, end, color):
      return word + Text(" · ").foregroundColor(LiveActivityInk.secondary)
        + Text(timerInterval: start...end, countsDown: false).foregroundColor(color)
    default:
      return word
    }
  }
}

// MARK: - Motion helpers (every transition is a one-shot the system plays on update)

private extension View {
  @ViewBuilder
  func liveActivitySymbolTransition() -> some View {
    if #available(iOS 17.0, *) {
      self.contentTransition(.symbolEffect(.replace))
    } else {
      self
    }
  }

  @ViewBuilder
  func liveActivityPushTransition() -> some View {
    if #available(iOS 17.0, *) {
      self.transition(.push(from: .bottom).combined(with: .opacity))
    } else {
      self.transition(.opacity)
    }
  }
}
