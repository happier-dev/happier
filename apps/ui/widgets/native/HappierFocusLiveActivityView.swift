// Native renderer for the HappierFocusLiveActivity (Dynamic Island, Lock Screen, StandBy,
// Watch Smart Stack and CarPlay). It draws the JSON snapshot that
// `apps/ui/sources/activity/adapters/ios/liveActivities/buildLiveActivitySnapshots.ts` produces.
// The snapshot owns state, copy, choices, privacy and targets; this file only decides how they look.
// Design basis: "Quiet forms" (.happier/design-lab/islands-lab-1130/JUDGEMENT.md §3–§4, DECISIONS.md): the ask is
// the title, each kind of work keeps one form at every size, decisions appear only where they can be read, and amber
// is only the dot and the wait. Colour, type, forms, the measure and the identity mark are shared with the widgets
// in HappierActivityDesign.swift.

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

/// Another piece of work waiting behind the one shown (`otherItems`): its kind, glyph and form only.
struct LiveActivityOtherItem: Decodable, Hashable {
  let kind: String?
  let glyph: String?
  let form: String?
}

/// A Workflow Run, Review, Triage or Execution run item (`LiveActivityItemSnapshot.item`). Its props are readable on
/// the Lock Screen, so it carries its kind, its form's non-content facts and an opaque token the app resolves.
struct LiveActivityItem: Decodable, Hashable {
  let kind: String?
  let glyph: String?
  let template: String?
  let openTarget: String?
  /// When the Run or notice began (epoch ms); a non-content fact, so it rides the status-only surface too.
  let sinceMs: Double?
  /// The Run's completed share when its owner knows the total.
  let progress: WidgetItemProgress?
  let workflow: ActivityWorkflowFacts?
  let review: ActivityReviewFacts?
  let triage: ActivityTriageFacts?
  let executionRun: ActivityExecutionRunFacts?
}

struct LiveActivitySnapshot: Decodable, Hashable {
  let item: LiveActivityItem?
  let title: String?
  let titleKey: String?
  let subtitle: String?
  let previewText: String?
  let statusText: String?
  /// The work-status owner's word as a LiveActivity.xcstrings key, so the island says what the notch and widgets say.
  let statusLabelKey: String?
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
  /// The preview level the snapshot owner applied ("status_only", "title_only", "include_preview").
  let previewCeiling: String?
  /// The ask in plain words ("Allow a test run in happier?"), projected by preview level by its owner.
  let askHeadline: String?
  let askSinceMs: Double?
  /// False when the owner withholds decisions (below include_preview, or actions turned off).
  let decisionsAllowed: Bool?
  let otherItems: [LiveActivityOtherItem]?

  private static let jsonDecoder = JSONDecoder()

  static let empty = LiveActivitySnapshot(
    item: nil,
    title: nil,
    titleKey: nil,
    subtitle: nil,
    previewText: nil,
    statusText: nil,
    statusLabelKey: nil,
    attentionState: nil,
    staleAt: nil,
    sessionTarget: nil,
    overflowTarget: nil,
    overflowCount: nil,
    totalAttentionCount: nil,
    allowActionButtons: nil,
    work: nil,
    turnStartedAtMs: nil,
    ask: nil,
    identity: nil,
    overflowIdentities: nil,
    pendingAction: nil,
    previewCeiling: nil,
    askHeadline: nil,
    askSinceMs: nil,
    decisionsAllowed: nil,
    otherItems: nil
  )

  static func decode(_ props: String) -> LiveActivitySnapshot? {
    guard let data = props.data(using: .utf8) else { return nil }
    return try? jsonDecoder.decode(LiveActivitySnapshot.self, from: data)
  }
}

// MARK: - Presentation model (pure mapping from snapshot facts to visual roles)

/// What the action zone holds for the current state.
enum LiveActivityAction: Hashable {
  case pending
  case decision
  case reply
  /// An item's one way forward ("Review step", "Open review", "Open issue").
  case openItem(label: String, target: String)
  /// Below include_preview: one quiet line that opens the request.
  case unlock(target: String)
  case none
}

struct LiveActivityModel {
  let activityName: String
  let snapshot: LiveActivitySnapshot
  let isStale: Bool
  let itemGlyph: ActivityItemGlyph?
  let phase: ActivityPhase
  let previewLevel: ActivityPreviewLevel
  /// The item's one form; a Session's form is its clock.
  let form: ActivityForm?
  /// Times are bounded by staleAt, so a frozen activity stops counting on its own.
  private let timerEnd: Date

  init(state: LiveActivityAttributes.ContentState, isStale: Bool) {
    activityName = state.name
    let decoded = state.props.flatMap(LiveActivitySnapshot.decode) ?? .empty
    snapshot = decoded
    self.isStale = isStale
    let resolvedGlyph = ActivityItemGlyph(decoded.item?.glyph)
    itemGlyph = resolvedGlyph
    let resolvedPhase = decoded.work?.phase ?? .idle
    phase = resolvedPhase
    previewLevel = ActivityPreviewLevel(
      ceiling: decoded.previewCeiling,
      statusOnlyMarker: decoded.titleKey == "liveActivity.state" || (decoded.item != nil && (decoded.title ?? "").isEmpty)
    )
    if let item = decoded.item {
      form = ActivityForm.resolve(
        kind: item.kind, glyph: resolvedGlyph, phase: resolvedPhase, workflow: item.workflow, review: item.review,
        triage: item.triage, executionRun: item.executionRun, progress: item.progress
      )
    } else {
      form = nil
    }
    if let staleAt = decoded.staleAt {
      timerEnd = Date(timeIntervalSince1970: staleAt / 1000)
    } else {
      timerEnd = Date().addingTimeInterval(8 * 3600)
    }
  }

  // MARK: Facts

  var isItem: Bool { snapshot.item != nil }

  /// Where a tap on an item goes: its opaque token, which the app resolves to the exact Run or notice.
  var itemTarget: String? { snapshot.item?.openTarget.flatMap { $0.isEmpty ? nil : $0 } }

  var orbit: ActivityOrbit? { if case let .orbit(orbit) = form { return orbit } else { return nil } }
  private var queue: ActivityQueue? { if case let .queue(queue) = form { return queue } else { return nil } }
  private var isSeal: Bool { if case .seal = form { return true } else { return false } }

  var severalNeedYou: Bool { phase == .needsYou && snapshot.totalAttentionCount.map { $0 > 1 } == true }
  /// A frozen activity no longer knows whether the Session still waits, so it drops every amber sign.
  var showsDot: Bool { phase == .needsYou && snapshot.pendingAction?.phase != "done" && !isStale }

  var pendingPhase: String? { snapshot.pendingAction?.phase }

  /// The choice the person pressed, from the choice owner's set the snapshot still carries.
  private var pendingChoice: LiveActivityChoice? {
    guard let id = snapshot.pendingAction?.choiceId else { return nil }
    return snapshot.ask?.choices?.first { $0.id == id }
  }

  /// What the press is doing, then what it did, in the words of the choice: "Allowing…", then "Allowed once",
  /// "Always allowed here" or "Denied".
  var pendingLabel: String? {
    let denies = pendingChoice?.kind == "deny"
    let lasting = pendingChoice?.kind == "approve" && pendingChoice?.primary != true
    switch pendingPhase {
    case "sending": return liveActivityString(denies ? "liveActivity.denying" : "liveActivity.allowing")
    case "done":
      return liveActivityString(denies ? "liveActivity.denied" : lasting ? "liveActivity.alwaysAllowed" : "liveActivity.allowedOnce")
    case "failed": return liveActivityString(denies ? "liveActivity.couldNotDeny" : "liveActivity.couldNotAllow")
    default: return nil
    }
  }

  /// The one symbol of a press: the sending ellipsis, then a check (or a cross for a refusal), so the glyph never says
  /// the opposite of the words. One Image carries all three, so the system replaces it in place.
  var pendingSymbol: String {
    switch pendingPhase {
    case "done": return pendingChoice?.kind == "deny" ? "xmark" : "checkmark"
    case "failed": return "exclamationmark.triangle"
    default: return "ellipsis"
    }
  }

  // MARK: Words

  /// The work-status owner's word for this moment (the same word the notch and the widgets show).
  private var ownerWord: String {
    if let key = snapshot.statusLabelKey, !key.isEmpty { return liveActivityString(key) }
    if let statusText = snapshot.statusText { return statusText }
    return liveActivityString(workLabelKey)
  }

  /// Older snapshots carry no owner word; this keeps them readable until every producer sends one.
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

  /// The work's own name: the Session's or Run's title, or the kind's name when the title is withheld.
  var workName: String {
    let title = snapshot.titleKey == "liveActivity.state" ? "" : (snapshot.title ?? "")
    if title.isEmpty, let itemGlyph { return itemGlyph.name }
    return title
  }

  /// The ask in plain words, when the owner sends one (a Session's summary stands in until the headline lands).
  var askTitle: String? {
    guard phase == .needsYou || pendingPhase != nil else { return nil }
    let text = snapshot.askHeadline ?? (isItem ? nil : snapshot.ask?.summary)
    return text.flatMap { $0.isEmpty ? nil : $0 }
  }

  /// While something needs you (or a press is in flight) the question leads and the work's name steps down to a
  /// whisper line above it. At rest the work's name leads with its state beneath.
  var leadsWithWhisper: Bool { (phase == .needsYou || pendingPhase != nil) && !isStale }

  /// At status_only the kind's headline grows into the title, so the level reads as deliberate, not withheld. A counted
  /// queue's headline is its depth ("4 in your queue"), one line with nothing to whisper above it.
  var heroLine: String {
    if let words = queue?.words { return words }
    if orbit != nil { return liveActivityString("liveActivity.hero.executionRun") }
    switch itemGlyph {
    case .workflow: return liveActivityString("liveActivity.hero.workflow")
    case .review: return liveActivityString("liveActivity.hero.review")
    case .triage: return liveActivityString("liveActivity.hero.triage")
    case nil:
      if snapshot.attentionState == "permission_required" { return liveActivityString("liveActivity.hero.permission") }
      if snapshot.ask?.kind == "question" || snapshot.attentionState == "action_required" {
        return liveActivityString("liveActivity.hero.question")
      }
      return liveActivityString("liveActivity.hero.session")
    }
  }

  var title: String {
    if isStale { return workName.isEmpty ? ownerWord : workName }
    if leadsWithWhisper {
      if let askTitle { return askTitle }
      return previewLevel == .statusOnly ? heroLine : workName
    }
    // At rest under status_only the owner's word is the title; say it once.
    if snapshot.titleKey == "liveActivity.state" { return ownerWord }
    return workName
  }

  /// The form's words in a whisper or state line, unless the hero already said them.
  private var formWords: String? {
    guard let words = form?.words else { return nil }
    return words == title ? nil : words
  }

  /// The line above the ask: the work's name and its measure in words; never an amber state word.
  var whisper: String {
    var parts: [String] = []
    if askTitle != nil {
      // An ask that already names the work ("Approve “Retry failed card charges”?") does not repeat it.
      if !workName.isEmpty, !title.localizedCaseInsensitiveContains(workName) { parts.append(workName) }
    } else if previewLevel != .statusOnly, !((isSeal || queue != nil) && formWords != nil) {
      // A seal's or a queue's words say what waits ("3 findings, 1 blocking", "4 in your queue"); the owner's word
      // would only repeat the hollow form and crowd the count off the line.
      parts.append(ownerWord)
    }
    if let formWords { parts.append(formWords) }
    return activitySentence(parts)
  }

  /// The line under the work's name at rest: the owner's word, the form's words and where.
  var stateLineParts: (word: String, rest: String) {
    if isStale { return (liveActivityString("liveActivity.stale"), "") }
    let word = snapshot.titleKey == "liveActivity.state" ? "" : ownerWord
    var rest: [String] = []
    if let formWords { rest.append(formWords) }
    if let subtitle = snapshot.subtitle, !subtitle.isEmpty { rest.append(subtitle) }
    return (word, rest.joined(separator: " · "))
  }

  var stateColor: Color { isStale ? ActivityInk.secondary : ActivityPalette.ink.stateColor(for: phase) }

  var accessibilitySummary: String {
    let state = leadsWithWhisper ? whisper : [stateLineParts.word, stateLineParts.rest].filter { !$0.isEmpty }.joined(separator: ", ")
    return [title, pendingLabel ?? state, overflowLabel ?? ""].filter { !$0.isEmpty }.joined(separator: ", ")
  }

  var overflowLabel: String? {
    guard let count = snapshot.overflowCount, count > 0 else { return nil }
    return String.localizedStringWithFormat(liveActivityString("liveActivity.moreNeedYou"), Int64(count))
  }

  /// The reading line under the title at rest (the latest line); an ask never repeats under itself.
  var readingText: String? {
    guard !leadsWithWhisper, previewLevel == .includePreview else { return nil }
    return snapshot.previewText.flatMap { $0.isEmpty ? nil : $0 }
  }

  // MARK: Measures

  private func timer(sinceMs: Double?, color: Color, paused: Date? = nil) -> ActivityMeasure {
    guard let sinceMs else { return .none }
    let start = min(Date(timeIntervalSince1970: sinceMs / 1000), timerEnd)
    return .timer(start: start, end: timerEnd, color: color, paused: paused.map { max(min($0, timerEnd), start) })
  }

  private var waitSinceMs: Double? { snapshot.askSinceMs ?? snapshot.ask?.sinceMs ?? snapshot.item?.sinceMs ?? snapshot.turnStartedAtMs }

  /// The compact island's one sign: each kind's form, the Session's clock, "+N" when several wait.
  var compactMeasure: ActivityMeasure { measure(compact: true) }
  /// The expanded island's and the banner's measure: a wait in amber when it is yours, otherwise the form's reading.
  var expandedMeasure: ActivityMeasure { measure(compact: false) }

  private func measure(compact: Bool) -> ActivityMeasure {
    let liveColor = isStale ? ActivityInk.tertiary : ActivityInk.secondary
    // The press's one symbol: the sending dots, then the check.
    if compact, let pendingPhase, pendingPhase != "failed" {
      return .glyph(symbol: pendingSymbol, color: pendingPhase == "done" ? ActivityInk.primary : ActivityInk.secondary, label: pendingLabel ?? "")
    }
    // Several wait: the asker's mark leads, the rest are counted.
    if compact, severalNeedYou, !isStale, let total = snapshot.totalAttentionCount { return .more(total - 1) }
    let waiting = phase == .needsYou && pendingPhase == nil && !isStale
    if let form {
      if waiting, !compact { return timer(sinceMs: waitSinceMs, color: ActivityInk.attention) }
      switch form {
      case let .rail(rail):
        if phase == .failed, compact == false { return .glyph(symbol: "exclamationmark.triangle.fill", color: ActivityInk.dangerMark, label: ownerWord) }
        return compact ? .ring(rail) : .fraction(rail)
      case let .seal(seal): return .seal(seal)
      case let .queue(queue): return .queue(queue)
      case let .orbit(orbit):
        let paused = orbit.stalled ? (orbit.lastProgressAt ?? Date()) : nil
        // Amber counts the wait on you, never the run's age.
        return waiting
          ? timer(sinceMs: waitSinceMs, color: ActivityInk.attention)
          : timer(sinceMs: snapshot.item?.sinceMs, color: liveColor, paused: paused)
      }
    }
    if isItem {
      if let glyph = ActivityPalette.ink.glyph(for: phase) { return .glyph(symbol: glyph.symbol, color: glyph.color, label: ownerWord) }
      return timer(sinceMs: snapshot.item?.sinceMs, color: waiting ? ActivityInk.attention : liveColor)
    }
    switch phase {
    case .needsYou:
      // Once answered, the wait is no longer waiting on the person: it leaves amber.
      return timer(sinceMs: waitSinceMs, color: waiting ? ActivityInk.attention : liveColor)
    case .working, .idle:
      return timer(sinceMs: snapshot.turnStartedAtMs, color: liveColor)
    case .finished, .failed, .offline:
      guard let glyph = ActivityPalette.ink.glyph(for: phase) else { return .none }
      return .glyph(symbol: glyph.symbol, color: glyph.color, label: ownerWord)
    }
  }

  // MARK: Actions

  var canAct: Bool { snapshot.allowActionButtons == true }

  /// Decisions appear only where they can be read: include_preview, with the owner allowing them.
  var decisionsVisible: Bool {
    previewLevel == .includePreview && snapshot.decisionsAllowed != false && canAct
  }

  var choices: [LiveActivityChoice] { decisionsVisible ? (snapshot.ask?.choices ?? []).filter { $0.target != nil } : [] }

  var isQuestion: Bool { snapshot.ask?.kind == "question" }

  var action: LiveActivityAction {
    if pendingPhase != nil { return .pending }
    guard phase == .needsYou, !isStale else { return .none }
    if !isItem {
      if decisionsVisible, isQuestion, snapshot.ask?.replyTarget != nil { return .reply }
      if !choices.isEmpty { return .decision }
      return snapshot.sessionTarget.map { LiveActivityAction.unlock(target: $0) } ?? .none
    }
    guard let target = itemTarget else { return .none }
    if previewLevel == .includePreview, let label = itemActionLabel { return .openItem(label: label, target: target) }
    return .unlock(target: target)
  }

  /// An item's one way forward at include_preview. A Review opens until its owner has a typed verdict Action.
  private var itemActionLabel: String? {
    if orbit != nil { return nil }
    switch itemGlyph {
    case .workflow: return liveActivityString("liveActivity.reviewStep")
    case .review: return liveActivityString("liveActivity.openReview")
    case .triage: return liveActivityString("liveActivity.openIssue")
    case nil: return nil
    }
  }
}

// MARK: - Widget

struct HappierFocusLiveActivityWidget: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: LiveActivityAttributes.self) { context in
      LiveActivityLockScreenView(model: LiveActivityModel(state: context.state, isStale: context.isStale))
        .widgetURL(context.attributes.url.flatMap(URL.init(string:)))
    } dynamicIsland: { context in
      let model = LiveActivityModel(state: context.state, isStale: context.isStale)
      return DynamicIsland {
        // Mark and measure ride the sensor line; the whisper, the ask and the one decision run the full width below,
        // within the 160 pt expanded cap.
        DynamicIslandExpandedRegion(.leading) {
          LiveActivityLeadingMark(model: model, slot: 28, ring: ActivityInk.island)
            .padding(.leading, 6)
            .opensItem(model)
        }
        DynamicIslandExpandedRegion(.trailing) {
          // The same 28 pt line as the mark, so the measure centres on it rather than hanging from the top.
          ActivityMeasureView(measure: model.expandedMeasure, font: ActivityType.timer, slot: LiveActivityLayout.timerSlot, formSize: 20)
            .frame(height: 28, alignment: .trailing)
            .padding(.trailing, 6)
            .dynamicTypeSize(...LiveActivityExpandedBody.largestType)
        }
        DynamicIslandExpandedRegion(.bottom) {
          LiveActivityExpandedBody(model: model, buttonHeight: 28)
            .padding(.horizontal, 6)
            .opensItem(model)
        }
      } compactLeading: {
        LiveActivityLeadingMark(model: model, slot: 24, ring: ActivityInk.island, inkOnLeadingEdge: false)
      } compactTrailing: {
        ActivityMeasureView(measure: model.compactMeasure, font: ActivityType.compactNumber, slot: 44, minimumScale: 0.7, formSize: 18)
      } minimal: {
        LiveActivityMinimalView(model: model)
      }
      .widgetURL(context.attributes.url.flatMap(URL.init(string:)))
      // No keyline tint: amber is only the dot and the wait.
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

enum LiveActivityLayout {
  /// The expanded island's and the banner's time slot: wide enough for "1:02:14" in `ActivityType.timer`.
  static let timerSlot: CGFloat = 64
}

// MARK: - Who

/// Who: the agent mark, the kind's glyph, or a background run's parent in its orbit, with the one amber dot.
struct LiveActivityLeadingMark: View {
  let model: LiveActivityModel
  let slot: CGFloat
  let ring: Color
  var inkOnLeadingEdge: Bool = true

  var body: some View {
    ActivityMark(
      identity: model.snapshot.identity, slot: slot, showsDot: model.showsDot, ring: ring, dimmed: model.isStale,
      itemGlyph: model.itemGlyph, inkOnLeadingEdge: inkOnLeadingEdge, orbit: model.orbit
    )
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(model.accessibilitySummary)
  }
}

/// Minimal (beside another app's activity): who, except where the form says more in a circle: a Workflow's ring
/// with its step, a Review's seal, a Triage numeral. With several waiting it claims none of them.
struct LiveActivityMinimalView: View {
  let model: LiveActivityModel
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    Group {
      if model.severalNeedYou {
        ActivityMark(identity: nil, slot: 24, showsDot: model.showsDot, ring: ActivityInk.island, dimmed: model.isStale)
      } else {
        switch model.form {
        case let .rail(rail):
          dotted { ActivitySegmentedRing(rail: rail, size: 22, lineWidth: 2.2, showsNumber: true) }
        case let .seal(seal):
          dotted { ActivitySealView(seal: seal, size: 17) }
        case let .queue(queue):
          dotted {
            if let count = queue.countLabel {
              Text(count)
                .font(ActivityType.compactNumber)
                .monospacedDigit()
                .foregroundStyle(ActivityInk.primary)
                .contentTransition(.numericText())
            } else {
              ActivityQueueBars(width: 14)
            }
          }
        default:
          LiveActivityLeadingMark(model: model, slot: 24, ring: ActivityInk.island, inkOnLeadingEdge: false)
        }
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(model.accessibilitySummary)
  }

  private func dotted<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
    ZStack(alignment: .bottomTrailing) {
      content().frame(width: 24, height: 24)
      if model.showsDot {
        Circle().fill(ActivityInk.attention).frame(width: 7, height: 7).padding(1.5).background(Circle().fill(ActivityInk.island))
          .offset(x: 2, y: 2)
          .transition(reduceMotion ? .opacity : .scale(scale: 0.4).combined(with: .opacity))
      }
    }
  }
}

// MARK: - Lead: whisper, title and state line

/// The words that lead every larger presentation. Asking: a whisper line (the work's name and its measure in words),
/// then the question as the title. At rest: the work's name, then its state line.
struct LiveActivityLead<Accessory: View>: View {
  let model: LiveActivityModel
  var titleFont: Font = ActivityType.title
  var titleLines: Int = 2
  var whisperFont: Font = ActivityType.whisper
  /// The smaller fonts a headline that shares its line with the measure steps through before it wraps.
  var headlineSteps: (Font, Font) = (ActivityType.headlineStepOne, ActivityType.headlineStepTwo)
  /// Rides the first line's baseline: the banner's measure shares the whisper's (or the title's) baseline.
  @ViewBuilder var accessory: () -> Accessory

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      if model.leadsWithWhisper, !model.whisper.isEmpty {
        firstLine {
          // The whisper never gives up its count to the shelf beside it.
          Text(model.whisper)
            .font(whisperFont)
            .foregroundStyle(ActivityInk.secondary)
            .lineLimit(1)
            .layoutPriority(1)
        }
        askTitle
      } else if model.leadsWithWhisper {
        // Nothing to whisper (status only): the title takes the first line and the measure its baseline. The headline
        // stays one line beside the measure, one or two type steps smaller where that is what it takes (the narrowest
        // banner, a 16e, needs two for "A Session needs your permission"); a translation too long even then wraps.
        // The steps are fonts, not a Dynamic Type override: the system's Live Activity renderer ignores the latter.
        firstLine {
          ViewThatFits(in: .horizontal) {
            oneLineTitle(titleFont)
            oneLineTitle(headlineSteps.0)
            oneLineTitle(headlineSteps.1)
            askTitle
          }
        }
      } else {
        firstLine {
          Text(model.title)
            .font(titleFont)
            .foregroundStyle(ActivityInk.primary)
            .lineLimit(1)
        }
        let line = model.stateLineParts
        if !line.word.isEmpty || !line.rest.isEmpty {
          stateLine(line)
            .font(ActivityType.stateLine)
            .lineLimit(1)
            .contentTransition(.opacity)
        }
      }
    }
  }

  private func oneLineTitle(_ font: Font) -> some View {
    Text(model.title).font(font).foregroundStyle(ActivityInk.primary).lineLimit(1).fixedSize()
  }

  /// The ask (or the status-only hero) as the title.
  private var askTitle: some View {
    Text(model.title)
      .font(titleFont)
      .foregroundStyle(model.pendingPhase == "done" ? ActivityInk.secondary : ActivityInk.primary)
      .lineLimit(titleLines)
      .fixedSize(horizontal: false, vertical: true)
      .contentTransition(.opacity)
  }

  /// The first line: the words, then who else waits, then the accessory on the same baseline. A kind's form sits
  /// beside its action below (`LiveActivityFormAndActions`), never as a smudge on this line.
  private func firstLine<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 6) {
      // The words take the row before the measure does, so a title that shares the line wraps at the measure, not at
      // half the row.
      content()
        .frame(maxWidth: .infinity, alignment: .leading)
        .layoutPriority(1)
      LiveActivityShelf(model: model)
      accessory()
    }
  }

  private func stateLine(_ line: (word: String, rest: String)) -> Text {
    let word = Text(line.word).foregroundColor(model.stateColor)
    if line.rest.isEmpty { return word }
    if line.word.isEmpty { return Text(line.rest).foregroundColor(ActivityInk.secondary) }
    return word + Text(" · \(line.rest)").foregroundColor(ActivityInk.secondary)
  }
}

extension LiveActivityLead where Accessory == EmptyView {
  init(model: LiveActivityModel, titleFont: Font = ActivityType.title, titleLines: Int = 2, whisperFont: Font = ActivityType.whisper) {
    self.init(model: model, titleFont: titleFont, titleLines: titleLines, whisperFont: whisperFont, accessory: { EmptyView() })
  }
}

/// Who else waits, on the first line: their marks (or their kinds' glyphs) dimmed, then "+N". It opens the Inbox
/// when the snapshot names a target.
struct LiveActivityShelf: View {
  let model: LiveActivityModel

  private var tokens: [(identity: ActivityIdentity?, glyph: ActivityItemGlyph?)] {
    let marks = model.snapshot.overflowIdentities ?? []
    guard let others = model.snapshot.otherItems, !others.isEmpty else { return marks.prefix(3).map { ($0, nil) } }
    var nextMark = marks.makeIterator()
    return others.prefix(3).map { other in
      other.kind == "session" ? (nextMark.next(), nil) : (nil, ActivityItemGlyph(other.glyph))
    }
  }

  var body: some View {
    if let label = model.overflowLabel, let count = model.snapshot.overflowCount {
      let content = HStack(spacing: 3) {
        ForEach(Array(tokens.enumerated()), id: \.offset) { _, token in
          ActivityMark(identity: token.identity, slot: 14, showsDot: false, ring: ActivityInk.island, dimmed: true, itemGlyph: token.glyph)
        }
        Text("+\(count)")
          .font(ActivityType.overflowCount)
          .monospacedDigit()
          .foregroundStyle(ActivityInk.tertiary)
          .contentTransition(.numericText())
      }
      .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 4 }
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(label)
      if let target = model.snapshot.overflowTarget {
        LiveActivityIntentButton(activityName: model.activityName, target: target, kind: .opensApp, accessibilityLabel: label) { content }
      } else {
        content
      }
    }
  }
}

// MARK: - Form line (under the title)

/// Each kind's full form under its title: the Workflow rail, the Triage tail, the background run's branch.
/// A Review's form leads the whisper (seal and tally), and a Session's form is its clock.
struct LiveActivityFormLine: View {
  let model: LiveActivityModel
  /// Names under the rail only where the surface has the height for them.
  var roomForNames: Bool = true
  /// How many of the queue's tail lines fit under the 160 pt cap beside the action row.
  var tailLimit: Int = 2

  var body: some View {
    switch model.form {
    case let .rail(rail):
      ActivityRailView(rail: rail, showsNames: roomForNames && model.previewLevel != .statusOnly)
    case let .queue(queue) where Self.showsTail(model, limit: tailLimit):
      ActivityQueueTail(queue: queue, limit: tailLimit)
    case let .orbit(orbit):
      ActivityBranchView(orbit: orbit)
    default:
      EmptyView()
    }
  }

  static func showsTail(_ model: LiveActivityModel, limit: Int) -> Bool {
    guard case let .queue(queue) = model.form else { return false }
    return limit > 0 && model.previewLevel != .statusOnly && !queue.tail.isEmpty
  }

  static func hasContent(_ model: LiveActivityModel, tailLimit: Int = 2) -> Bool {
    switch model.form {
    case .rail, .orbit: return true
    case .queue: return showsTail(model, limit: tailLimit)
    default: return false
    }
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
  private var fill: AnyShapeStyle {
    if isLuminanceReduced { return AnyShapeStyle(Color.clear) }
    return primary ? AnyShapeStyle(ActivityInk.primaryFill) : AnyShapeStyle(ActivityInk.secondaryFill)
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

/// One filled pill on the trailing edge: Reply continues in the composer; an item's button opens the exact item.
struct LiveActivityTrailingButton: View {
  let model: LiveActivityModel
  let label: String
  let symbol: String?
  let target: String
  let height: CGFloat

  var body: some View {
    LiveActivityIntentButton(activityName: model.activityName, target: target, kind: .opensApp, accessibilityLabel: label) {
      LiveActivityButtonLabel(text: label, symbol: symbol, primary: true, height: height).fixedSize()
    }
  }
}

/// Below include_preview: one quiet line in place of decisions nobody could read. On the Lock Screen it says
/// "Unlock to answer"; the island only shows while the phone is in use, so there it says "Open to answer".
struct LiveActivityUnlockRow: View {
  let model: LiveActivityModel
  let target: String
  let locked: Bool

  var body: some View {
    let label = ActivityAnswerLabel(locked: locked)
    LiveActivityIntentButton(activityName: model.activityName, target: target, kind: .opensApp, accessibilityLabel: label.text) {
      label
    }
  }
}

/// After a press the row never goes silent: the sending dots, then the check landing with one bounce, or an honest
/// failure that opens the Session. One symbol carries all three states so the system replaces it in place.
struct LiveActivityPendingRow: View {
  let model: LiveActivityModel

  var body: some View {
    let label = model.pendingLabel ?? ""
    let failed = model.pendingPhase == "failed"
    let row = HStack(spacing: 6) {
      ActivitySettledGlyph(
        symbol: model.pendingSymbol,
        color: failed ? ActivityInk.dangerMark : model.pendingPhase == "done" ? ActivityInk.primary : ActivityInk.secondary,
        label: label
      )
      Text(label)
        .font(ActivityType.reading)
        .foregroundStyle(failed ? ActivityInk.dangerText : model.pendingPhase == "done" ? ActivityInk.primary : ActivityInk.secondary)
        .contentTransition(.opacity)
    }
    if failed, let target = model.snapshot.sessionTarget {
      LiveActivityIntentButton(activityName: model.activityName, target: target, kind: .opensApp, accessibilityLabel: label) { row }
    } else {
      row
    }
  }
}

/// The action zone for the current state, shared by the expanded island and the banner.
struct LiveActivityActions: View {
  let model: LiveActivityModel
  let buttonHeight: CGFloat
  let locked: Bool
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    Group {
      switch model.action {
      case .pending:
        LiveActivityPendingRow(model: model)
      case .decision:
        LiveActivityPermissionRow(model: model, height: buttonHeight)
      case .reply:
        HStack {
          Spacer(minLength: 0)
          LiveActivityTrailingButton(
            model: model, label: liveActivityString("liveActivity.reply"), symbol: "arrowshape.turn.up.left",
            target: model.snapshot.ask?.replyTarget ?? "", height: buttonHeight
          )
        }
      case let .openItem(label, target):
        HStack {
          Spacer(minLength: 0)
          LiveActivityTrailingButton(model: model, label: label, symbol: nil, target: target, height: buttonHeight)
        }
      case let .unlock(target):
        LiveActivityUnlockRow(model: model, target: target, locked: locked)
      case .none:
        EmptyView()
      }
    }
    // The decision row arrives from below with the ask; with Reduce Motion it fades.
    .transition(reduceMotion ? .opacity : .push(from: .bottom).combined(with: .opacity))
  }
}

/// Each kind's form leads into its one action. A Workflow's held rail shares the row with "Review step"; while a Review
/// or a Triage queue waits, its seal or its counted bars stand left of "Open review", "Open issue" or the unlock line,
/// so the kind still reads with every word blurred.
struct LiveActivityFormAndActions: View {
  let model: LiveActivityModel
  let buttonHeight: CGFloat
  let locked: Bool
  let formSpacing: CGFloat
  let actionSpacing: CGFloat
  var roomForNames: Bool = true
  var tailLimit: Int = 2
  /// The seal's size beside an action (the queue's bars scale with it).
  var tokenSize: CGFloat = 20

  var body: some View {
    let hasForm = LiveActivityFormLine.hasContent(model, tailLimit: tailLimit)
    if case .rail = model.form, case let .openItem(label, target) = model.action {
      HStack(alignment: .center, spacing: 14) {
        LiveActivityFormLine(model: model, roomForNames: false)
        LiveActivityTrailingButton(model: model, label: label, symbol: nil, target: target, height: buttonHeight)
      }
      .padding(.top, actionSpacing)
    } else if let token = LiveActivityKindToken(model: model, size: tokenSize), model.action != .none {
      if hasForm {
        LiveActivityFormLine(model: model, roomForNames: roomForNames, tailLimit: tailLimit)
          .padding(.top, formSpacing)
      }
      HStack(alignment: .center, spacing: 10) {
        token
        if case let .openItem(label, target) = model.action {
          Spacer(minLength: 8)
          LiveActivityTrailingButton(model: model, label: label, symbol: nil, target: target, height: buttonHeight)
        } else {
          LiveActivityActions(model: model, buttonHeight: buttonHeight, locked: locked)
        }
      }
      .frame(minHeight: tokenSize + 4)
      .padding(.top, actionSpacing)
    } else {
      if hasForm {
        LiveActivityFormLine(model: model, roomForNames: roomForNames, tailLimit: tailLimit)
          .padding(.top, formSpacing)
      }
      if model.action != .none {
        LiveActivityActions(model: model, buttonHeight: buttonHeight, locked: locked)
          .padding(.top, actionSpacing)
      }
    }
  }
}

/// While a Review or a Triage queue waits on you, its form in a size that reads beside an action: the hollow seal, or
/// the receding bars. Their counts are said once, in the words above. Nil for every other kind and at rest, where the measure corner
/// already draws the form.
struct LiveActivityKindToken: View {
  let model: LiveActivityModel
  let size: CGFloat
  private let form: ActivityForm

  init?(model: LiveActivityModel, size: CGFloat) {
    guard model.leadsWithWhisper, model.pendingPhase == nil, let form = model.form else { return nil }
    switch form {
    case .seal, .queue: break
    default: return nil
    }
    self.model = model
    self.size = size
    self.form = form
  }

  var body: some View {
    switch form {
    case let .seal(seal):
      ActivitySealView(seal: seal, size: size)
    case let .queue(queue):
      // The whisper or the title says the depth in words; the bars say "queue" without repeating it.
      ActivityQueueToken(queue: queue, font: ActivityType.timer, barWidth: size * 0.8, showsCount: false)
    default:
      EmptyView()
    }
  }
}

// MARK: - Expanded island

struct LiveActivityExpandedBody: View {
  let model: LiveActivityModel
  let buttonHeight: CGFloat

  /// The island never grows past 160 pt, so its text stops at the largest size where a decision still fits
  /// (XXXL clips the buttons). The Lock Screen banner keeps scaling to accessibility1.
  static let largestType = DynamicTypeSize.xxLarge

  var body: some View {
    // Within the 160 pt cap the ask keeps two lines unless a form and an action both need the room.
    let crowded = model.action != .none && LiveActivityFormLine.hasContent(model, tailLimit: 0)
    VStack(alignment: .leading, spacing: 0) {
      LiveActivityLead(model: model, titleLines: crowded ? 1 : 2)
      if let reading = model.readingText {
        ActivityReadingText(text: reading, isAsk: false, lineLimit: LiveActivityFormLine.hasContent(model) ? 1 : 2)
          .padding(.top, 6)
      }
      LiveActivityFormAndActions(
        model: model, buttonHeight: buttonHeight, locked: false, formSpacing: 8, actionSpacing: 8,
        roomForNames: !crowded, tailLimit: model.action == .none ? 2 : 0
      )
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .dynamicTypeSize(...Self.largestType)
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

/// The island opened out: the same grid on the ink plane in both appearances, one 16 pt content edge. In StandBy
/// the plane goes and the measure becomes the hero.
struct LiveActivityBanner: View {
  let model: LiveActivityModel
  @Environment(\.isActivityFullscreen) private var isFullscreen

  var body: some View {
    LiveActivityBannerLayout(model: model, isFullscreen: isFullscreen)
  }
}

/// The banner's layout for a given presentation: the Lock Screen (ink plane) or StandBy (fullscreen, on black).
struct LiveActivityBannerLayout: View {
  let model: LiveActivityModel
  let isFullscreen: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(alignment: .top, spacing: 12) {
        LiveActivityLeadingMark(model: model, slot: isFullscreen ? 40 : 28, ring: isFullscreen ? ActivityInk.island : ActivityInk.planeSolid)
        if isFullscreen {
          // StandBy reads across a room: the ask grows toward the measure, the whisper with it.
          if standByMeasure.isTimer {
            // StandBy reads across a room: the wait rides the whisper's line, as on the banner, so the grown ask takes
            // the full row beneath it instead of a column beside a 150 pt measure.
            LiveActivityLead(
              model: model, titleFont: model.leadsWithWhisper ? ActivityType.standByAsk : ActivityType.askTitle,
              whisperFont: ActivityType.standByWhisper, headlineSteps: (ActivityType.standByHeadlineStepOne, ActivityType.standByHeadlineStepTwo)
            ) {
              ActivityMeasureView(measure: standByMeasure, font: ActivityType.standByMeasure, slot: 120, minimumScale: 0.7, formSize: 96)
            }
          } else {
            // The ring is the hero: it keeps its own column beside the name and the state line.
            LiveActivityLead(model: model, titleFont: ActivityType.askTitle, whisperFont: ActivityType.standByWhisper)
            Spacer(minLength: 8)
            ActivityMeasureView(measure: standByMeasure, font: ActivityType.standByMeasure, slot: 150, formSize: 96)
          }
        } else {
          // The measure shares the first line's baseline: the whisper's while asking, the title's at rest.
          LiveActivityLead(model: model, titleFont: model.leadsWithWhisper ? ActivityType.askTitle : ActivityType.title) {
            // A narrower slot than the island's: the rare hour-long wait shrinks rather than holding 64 pt from the line.
            ActivityMeasureView(measure: model.expandedMeasure, font: ActivityType.timer, slot: 52, minimumScale: 0.8, formSize: 18)
              .alignmentGuide(.firstTextBaseline) { model.expandedMeasure.isTimer ? $0[.firstTextBaseline] : $0[VerticalAlignment.center] + 4 }
          }
        }
      }
      if let reading = model.readingText {
        ActivityReadingText(text: reading, isAsk: false)
          .padding(.leading, isFullscreen ? 52 : 40)
          .padding(.top, 8)
      }
      LiveActivityFormAndActions(
        model: model, buttonHeight: isFullscreen ? 52 : 40, locked: true, formSpacing: 10, actionSpacing: 12,
        tailLimit: model.action == .none ? 2 : 1, tokenSize: isFullscreen ? 32 : 22
      )
    }
    .padding(16)
    .frame(maxWidth: .infinity, alignment: .leading)
    .opensItem(model)
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    // StandBy draws on black, so the plane goes; everywhere else the banner is the ink plane.
    .activityBackgroundTint(isFullscreen ? Color.clear : ActivityInk.planeSolid)
    .activitySystemActionForegroundColor(ActivityInk.primary)
  }

  /// StandBy's hero: the wait, or the Workflow's ring at full size.
  private var standByMeasure: ActivityMeasure {
    if case let .rail(rail) = model.form, model.expandedMeasure.isTimer == false { return .ring(rail) }
    return model.expandedMeasure
  }
}

/// Watch Smart Stack and CarPlay: who, the work's name (never the ask: CarPlay must not show it) and one line with
/// its measure. No buttons.
struct LiveActivitySmallView: View {
  let model: LiveActivityModel

  var body: some View {
    HStack(spacing: 8) {
      LiveActivityLeadingMark(model: model, slot: 20, ring: ActivityInk.planeSolid, inkOnLeadingEdge: false)
      VStack(alignment: .leading, spacing: 1) {
        // The work's name, never the ask; at status only a waiting item says its kind's headline instead.
        Text(model.previewLevel == .statusOnly && model.leadsWithWhisper ? model.heroLine : model.workName)
          .font(ActivityType.smallTitle)
          .foregroundStyle(ActivityInk.primary)
          .lineLimit(1)
        smallLine
          .font(ActivityType.smallLine)
          .lineLimit(1)
      }
      Spacer(minLength: 0)
      if case let .rail(rail) = model.form {
        ActivitySegmentedRing(rail: rail, size: 18)
      } else if case let .seal(seal) = model.form {
        ActivitySealView(seal: seal, size: 15)
      } else if case let .queue(queue) = model.form {
        ActivityMeasureView(measure: .queue(queue), font: ActivityType.smallTitle, slot: 34, formSize: 14)
      }
    }
    .padding(.horizontal, 10)
    .padding(.vertical, 8)
    .activityBackgroundTint(ActivityInk.planeSolid)
  }

  private var smallLine: Text {
    let word = model.leadsWithWhisper ? "" : model.stateLineParts.word
    let lead = Text(word).foregroundColor(model.stateColor)
    switch model.expandedMeasure {
    case let .timer(start, end, color, paused):
      let timer = Text(timerInterval: start...end, pauseTime: paused, countsDown: false).foregroundColor(color)
      if word.isEmpty { return timer }
      return lead + Text(" · ").foregroundColor(ActivityInk.secondary) + timer
    default:
      let words = model.form?.words ?? ""
      if word.isEmpty { return Text(words).foregroundColor(ActivityInk.secondary) }
      if words.isEmpty { return lead }
      return lead + Text(" · \(words)").foregroundColor(ActivityInk.secondary)
    }
  }
}

// MARK: - Opening an item

private extension View {
  /// A Workflow, Review or Triage item opens itself, not the Inbox: the press sends its opaque token, which the
  /// app resolves against its current admission (the whole region is the press).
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
