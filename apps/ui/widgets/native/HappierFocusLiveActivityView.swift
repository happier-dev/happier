// Native renderer for the HappierFocusLiveActivity (Dynamic Island, Lock Screen, StandBy,
// Watch Smart Stack and CarPlay). It draws the JSON snapshot that
// `apps/ui/sources/activity/adapters/ios/liveActivities/buildLiveActivitySnapshots.ts` produces.
// The snapshot owns state, copy, choices and targets; this file only decides how they look.
// Design basis: .project/tmp/ios-la-audit-1129/design/spec.md §1 and §3. Colour, type, the work phase
// and the identity mark are shared with the widgets in HappierActivityDesign.swift.

import ActivityKit
import SwiftUI
import UIKit
import WidgetKit
internal import ExpoWidgets

// MARK: - Snapshot (decoded JSON; every field optional so an older activity still renders)

struct LiveActivityChoice: Decodable, Hashable {
  let id: String
  let label: String?
  let labelKey: String?
  /// The permission-choice owner's primary (Allow once); it gets the one filled button.
  let primary: Bool?
  /// "approve" or "deny" (getSessionPermissionChoiceKind).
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

/// A Workflow Run, Review or Triage item (`LiveActivityItemSnapshot.item`). Its props are readable on the
/// Lock Screen, so it carries only its kind and an opaque token that the app resolves to the exact item.
struct LiveActivityItem: Decodable, Hashable {
  let kind: String?
  let glyph: String?
  let template: String?
  let openTarget: String?
}

struct LiveActivitySnapshot: Decodable, Hashable {
  let item: LiveActivityItem?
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
  let work: ActivityWork?
  let turnStartedAtMs: Double?
  let ask: LiveActivityAsk?
  let identity: ActivityIdentity?
  let overflowIdentities: [ActivityIdentity]?
  let pendingAction: LiveActivityPendingAction?

  static func decode(_ props: String) -> LiveActivitySnapshot? {
    guard let data = props.data(using: .utf8) else { return nil }
    return try? JSONDecoder().decode(LiveActivitySnapshot.self, from: data)
  }
}

// MARK: - Presentation model (pure mapping from snapshot facts to visual roles)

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

  var title: String {
    // An item carries no title (status only): its kind names it, the state line says where it stands.
    if let itemGlyph, (snapshot.title ?? "").isEmpty { return itemGlyph.name }
    return snapshot.titleKey == "liveActivity.state" ? liveActivityString(workLabelKey) : snapshot.title ?? ""
  }

  var itemGlyph: ActivityItemGlyph? { ActivityItemGlyph(snapshot.item?.glyph) }

  /// Where a tap on an item goes: its opaque token, which the app resolves to the exact Run or notice.
  var itemTarget: String? { snapshot.item?.openTarget.flatMap { $0.isEmpty ? nil : $0 } }

  var phase: ActivityPhase { snapshot.work?.phase ?? .idle }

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
    // Under status_only the title already is the state word; say it once.
    if snapshot.titleKey == "liveActivity.state" { return "" }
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
    if isStale || pendingPhase != nil { return ActivityInk.secondary }
    return ActivityPalette.ink.stateColor(for: phase)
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
      return .glyph(symbol: "ellipsis", color: ActivityInk.secondary, label: stateWord)
    }
    switch phase {
    case .needsYou:
      if compact, severalNeedYou, let count = snapshot.totalAttentionCount { return .count(count) }
      // Once answered, the wait is no longer waiting on the person: it leaves amber.
      let color = pendingPhase == nil ? ActivityInk.attention : ActivityInk.secondary
      return timer(sinceMs: snapshot.ask?.sinceMs ?? snapshot.turnStartedAtMs, color: color)
    case .working, .idle:
      return timer(sinceMs: snapshot.turnStartedAtMs, color: ActivityInk.secondary)
    case .finished, .failed, .offline:
      guard let glyph = ActivityPalette.ink.glyph(for: phase) else { return .none }
      return .glyph(symbol: glyph.symbol, color: glyph.color, label: stateWord)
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
          ActivityMark(identity: model.snapshot.identity, slot: 28, showsDot: model.showsDot, ring: ActivityInk.island, dimmed: model.isStale, itemGlyph: model.itemGlyph)
            .accessibilityLabel(model.accessibilitySummary)
            .padding(.leading, 6)
            .opensItem(model)
        }
        DynamicIslandExpandedRegion(.trailing) {
          LiveActivityTrailingView(trailing: model.expandedTrailing, font: ActivityType.timer, maxWidth: 56)
            .padding(.trailing, 6)
        }
        DynamicIslandExpandedRegion(.bottom) {
          LiveActivityExpandedBody(model: model, buttonHeight: 30)
            .padding(.horizontal, 6)
            .opensItem(model)
        }
      } compactLeading: {
        ActivityMark(identity: model.snapshot.identity, slot: 24, showsDot: model.showsDot, ring: ActivityInk.island, dimmed: model.isStale, itemGlyph: model.itemGlyph)
          .accessibilityLabel(model.accessibilitySummary)
      } compactTrailing: {
        LiveActivityTrailingView(trailing: model.trailing, font: ActivityType.compactNumber, maxWidth: 44)
      } minimal: {
        // Who only. With several Sessions waiting the island does not claim one of them.
        ActivityMark(
          identity: model.severalNeedYou ? nil : model.snapshot.identity,
          slot: 24,
          showsDot: model.showsDot,
          ring: ActivityInk.island,
          dimmed: model.isStale,
          itemGlyph: model.severalNeedYou ? nil : model.itemGlyph
        )
        .accessibilityLabel(model.accessibilitySummary)
      }
      .widgetURL(getLiveActivityUrl(forName: context.state.name))
      .keylineTint(model.showsDot ? ActivityInk.attention.opacity(0.6) : nil)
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
        .foregroundStyle(ActivityInk.attention)
        .contentTransition(.numericText())
    case let .glyph(symbol, color, label):
      Image(systemName: symbol)
        .font(ActivityType.glyph)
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
  var titleFont: Font = ActivityType.title
  var lineFont: Font = ActivityType.stateLine
  var lineSpacing: CGFloat = 2

  var body: some View {
    VStack(alignment: .leading, spacing: lineSpacing) {
      Text(model.title)
        .font(titleFont)
        .foregroundStyle(ActivityInk.primary)
        .lineLimit(1)
      if !model.stateWord.isEmpty || !(model.snapshot.subtitle ?? "").isEmpty {
        stateLine
          .font(lineFont)
          .lineLimit(1)
          .contentTransition(.opacity)
      }
    }
  }

  private var stateLine: Text {
    let word = Text(model.stateWord).foregroundColor(model.stateColor)
    guard let context = model.snapshot.subtitle, !context.isEmpty else { return word }
    if model.stateWord.isEmpty { return Text(context).foregroundColor(ActivityInk.secondary) }
    return word + Text(" · \(context)").foregroundColor(ActivityInk.secondary)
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
        Image(systemName: symbol).font(ActivityType.glyph)
      }
      Text(text).lineLimit(1).fixedSize()
    }
    .font(ActivityType.button)
    .foregroundStyle(primary && !isLuminanceReduced ? ActivityInk.onPrimary : ActivityInk.primary)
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
    return primary ? ActivityInk.primary : ActivityInk.secondaryFill
  }

  private var stroke: Color {
    if isLuminanceReduced { return primary ? ActivityInk.primary : ActivityInk.secondaryStroke }
    return primary ? .clear : ActivityInk.secondaryStroke
  }
}

enum LiveActivityIntentKind {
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
          kind: .requiresUnlock,
          accessibilityLabel: choice.displayAccessibilityLabel
        ) {
          LiveActivityButtonLabel(text: choice.displayLabel, symbol: primary ? "checkmark" : nil, primary: primary, height: height)
        }
      }
    }
  }
}

/// Reply continues in the composer.
struct LiveActivityQuestionRow: View {
  let model: LiveActivityModel
  let height: CGFloat

  var body: some View {
    HStack(spacing: 8) {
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
        Text(label).font(ActivityType.reading).foregroundStyle(ActivityInk.dangerText)
      }
    case "done":
      Label {
        Text(label)
      } icon: {
        Image(systemName: "checkmark").font(ActivityType.glyph)
      }
      .font(ActivityType.reading)
      .foregroundStyle(ActivityInk.primary)
    default:
      Label {
        Text(label)
      } icon: {
        Image(systemName: "ellipsis").font(ActivityType.glyph)
      }
      .font(ActivityType.reading)
      .foregroundStyle(ActivityInk.secondary)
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
            ActivityMark(identity: identity, slot: 16, showsDot: false, ring: ActivityInk.island)
          }
        }
        Text(label)
          .font(ActivityType.stateLine)
          .foregroundStyle(ActivityInk.secondary)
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
        ActivityReadingText(text: reading, isAsk: model.readingIsAsk, lineLimit: LiveActivityActions.hasContent(model) ? 1 : 2)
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
        ActivityMark(
          identity: model.snapshot.identity,
          slot: isFullscreen ? 40 : 28,
          showsDot: model.showsDot,
          ring: isFullscreen ? ActivityInk.island : ActivityInk.planeSolid,
          dimmed: model.isStale,
          itemGlyph: model.itemGlyph
        )
        .accessibilityLabel(model.accessibilitySummary)
        LiveActivityHeading(model: model)
        Spacer(minLength: 8)
        LiveActivityTrailingView(
          trailing: model.expandedTrailing,
          font: isFullscreen ? ActivityType.standByTimer : ActivityType.timer,
          maxWidth: isFullscreen ? 128 : 56
        )
      }
      if let reading = model.readingText {
        ActivityReadingText(text: reading, isAsk: model.readingIsAsk)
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
    .opensItem(model)
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    // StandBy draws on black, so the plane goes; everywhere else the banner is the ink plane.
    .activityBackgroundTint(isFullscreen ? Color.clear : ActivityInk.plane)
    .activitySystemActionForegroundColor(ActivityInk.primary)
  }
}

/// Watch Smart Stack and CarPlay: who, the Session, state and time. No preview, no buttons.
struct LiveActivitySmallView: View {
  let model: LiveActivityModel

  var body: some View {
    HStack(spacing: 8) {
      ActivityMark(identity: model.snapshot.identity, slot: 20, showsDot: model.showsDot, ring: ActivityInk.planeSolid, dimmed: model.isStale, itemGlyph: model.itemGlyph)
        .accessibilityLabel(model.accessibilitySummary)
      VStack(alignment: .leading, spacing: 1) {
        Text(model.title)
          .font(ActivityType.smallTitle)
          .foregroundStyle(ActivityInk.primary)
          .lineLimit(1)
        smallLine
          .font(ActivityType.smallLine)
          .lineLimit(1)
      }
      Spacer(minLength: 0)
    }
    .padding(.horizontal, 10)
    .padding(.vertical, 8)
    .activityBackgroundTint(ActivityInk.plane)
  }

  private var smallLine: Text {
    let word = Text(model.stateWord).foregroundColor(model.stateColor)
    switch model.trailing {
    case let .timer(start, end, color):
      let timer = Text(timerInterval: start...end, countsDown: false).foregroundColor(color)
      if model.stateWord.isEmpty { return timer }
      return word + Text(" · ").foregroundColor(ActivityInk.secondary) + timer
    default:
      return word
    }
  }
}

// MARK: - Opening an item

private extension View {
  /// A Workflow, Review or Triage item opens itself, not the Inbox: the press sends its opaque token, which the
  /// app resolves against its current admission (an item has no other control, so the whole region is the press).
  /// The compact and minimal islands take no buttons, so there the system's own tap opens the app at the Inbox.
  @ViewBuilder
  func opensItem(_ model: LiveActivityModel) -> some View {
    // Interactive Live Activities start at iOS 17; before that the system's tap opens the app.
    if #available(iOS 17.0, *), let target = model.itemTarget {
      LiveActivityIntentButton(activityName: model.activityName, target: target, kind: .opensApp, accessibilityLabel: model.accessibilitySummary) {
        self.contentShape(Rectangle())
      }
    } else {
      self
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
