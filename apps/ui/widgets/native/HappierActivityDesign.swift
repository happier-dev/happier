// The one design language of Happier's native system surfaces: the Live Activity
// (HappierFocusLiveActivityView.swift) and the Home Screen and Lock Screen widgets
// (HappierActivityWidgets.swift). Colour, type, the work phase and the identity mark live here once.
// Design basis: .project/tmp/ios-la-audit-1129/design/spec.md §0 and §1.

import SwiftUI
import UIKit
import WidgetKit

// MARK: - Colour

/// The island, the Lock Screen banner and the widgets are one ink object, so one palette serves both appearances.
enum ActivityInk {
  static let primary = Color.white
  static let secondary = Color.white.opacity(0.62)
  static let tertiary = Color.white.opacity(0.40)
  /// PLANET_ATTENTION_HEX.dark (packages/brand/planet.mjs): amber means the Session needs you.
  static let attention = Color(red: 0xE0 / 255, green: 0xB6 / 255, blue: 0x5A / 255)
  /// state.danger, dark text and mark (apps/ui/sources/theme): rose means failed.
  static let dangerText = Color(red: 0xF5 / 255, green: 0x8B / 255, blue: 0x89 / 255)
  static let dangerMark = Color(red: 0xEE / 255, green: 0x6E / 255, blue: 0x6C / 255)
  /// overlay.stageImmersive, the desktop notch's ink plane, opaque in both appearances (a translucent plane read
  /// charcoal over a light Lock Screen).
  static let planeSolid = Color(red: 0x0C / 255, green: 0x0B / 255, blue: 0x0B / 255)
  static let island = Color.black
  static let onPrimary = planeSolid
  /// The primary pill in the default soft finish, as the desktop notch's primary RoundButton draws it (sampled
  /// #EDEDED over #E3E3E3), so Allow once reads as the same button on the notch and the island.
  static let primaryFill = LinearGradient(
    colors: [Color(red: 0xED / 255, green: 0xED / 255, blue: 0xED / 255), Color(red: 0xE3 / 255, green: 0xE3 / 255, blue: 0xE3 / 255)],
    startPoint: .top,
    endPoint: .bottom
  )
  static let secondaryFill = Color.white.opacity(0.10)
  static let secondaryStroke = Color.white.opacity(0.18)
}

/// The colours a surface draws text and glyphs with. The island, the banner, StandBy, the Watch and CarPlay
/// stay on the ink plane (`ink`). Home Screen widgets follow the system appearance (`system`: light in light mode,
/// with amber and rose deepened to 4.5:1 on white). Where the system tints or makes the surface vibrant (accented,
/// clear and Lock Screen widgets) hue is dropped (`monochrome`), so meaning rests on the dot and the form, never on
/// amber or rose alone.
struct ActivityPalette {
  let primary: Color
  let secondary: Color
  let tertiary: Color
  let attention: Color
  let dangerText: Color
  let dangerMark: Color
  /// The surface the marks stand on: the dot's cut-out ring takes it, so the dot reads as cut from the plane.
  let plane: Color
  /// The one filled button and the words on it.
  let primaryFill: AnyShapeStyle
  let onPrimary: Color
  let secondaryFill: Color

  static let ink = ActivityPalette(
    primary: ActivityInk.primary,
    secondary: ActivityInk.secondary,
    tertiary: ActivityInk.tertiary,
    attention: ActivityInk.attention,
    dangerText: ActivityInk.dangerText,
    dangerMark: ActivityInk.dangerMark,
    plane: ActivityInk.planeSolid,
    primaryFill: AnyShapeStyle(ActivityInk.primaryFill),
    onPrimary: ActivityInk.onPrimary,
    secondaryFill: ActivityInk.secondaryFill
  )

  /// Home Screen widgets in the system appearance. Dark keeps the ink values; light uses the system label inks and
  /// the light amber and rose from the Quiet forms decision (JUDGEMENT §5.1).
  static let system = ActivityPalette(
    primary: Color(UIColor.label),
    secondary: Color(UIColor.secondaryLabel),
    tertiary: Color(UIColor.tertiaryLabel),
    attention: dynamic(light: 0x8F4E00, dark: 0xE0B65A),
    dangerText: dynamic(light: 0xC4241F, dark: 0xF58B89),
    dangerMark: dynamic(light: 0xC4241F, dark: 0xEE6E6C),
    plane: dynamic(light: 0xFFFFFF, dark: 0x1C1C1E),
    primaryFill: AnyShapeStyle(Color(UIColor.label)),
    onPrimary: Color(UIColor.systemBackground),
    secondaryFill: Color(UIColor.label).opacity(0.08)
  )

  static let monochrome = ActivityPalette(
    primary: .primary,
    secondary: .secondary,
    tertiary: Color.primary.opacity(0.5),
    attention: .primary,
    dangerText: .primary,
    dangerMark: .primary,
    plane: .clear,
    primaryFill: AnyShapeStyle(Color.primary.opacity(0.2)),
    onPrimary: .primary,
    secondaryFill: Color.primary.opacity(0.1)
  )

  private static func dynamic(light: UInt32, dark: UInt32) -> Color {
    func color(_ hex: UInt32) -> UIColor {
      UIColor(red: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
    }
    return Color(UIColor { $0.userInterfaceStyle == .dark ? color(dark) : color(light) })
  }

  /// Words never carry amber (the dot and the wait already say "needs you"); only failure is said in rose.
  func stateColor(for phase: ActivityPhase) -> Color {
    phase == .failed ? dangerText : secondary
  }

  /// Settled phases say so with one glyph; live phases keep their time instead.
  func glyph(for phase: ActivityPhase) -> (symbol: String, color: Color)? {
    switch phase {
    case .finished: return ("checkmark", secondary)
    case .failed: return ("exclamationmark.triangle.fill", dangerMark)
    case .offline: return ("wifi.slash", tertiary)
    default: return nil
    }
  }
}

// MARK: - Type (SF Pro; Rounded for titles and numerals)

enum ActivityType {
  static let compactNumber = Font.system(size: 15, weight: .semibold, design: .rounded)
  static let title = Font.system(.callout, design: .rounded).weight(.semibold)
  static let stateLine = Font.system(.footnote).weight(.medium)
  static let reading = Font.system(.subheadline)
  static let button = Font.system(.subheadline, design: .rounded).weight(.semibold)
  static let timer = Font.system(.subheadline, design: .rounded).weight(.semibold)
  static let smallTitle = Font.system(.footnote, design: .rounded).weight(.semibold)
  static let smallLine = Font.system(.caption).weight(.medium)
  static let standByTimer = Font.system(size: 34, weight: .semibold, design: .rounded)
  /// Inline code in an ask: SF Mono reads larger than SF Pro at one size, so it sits one step under `reading`.
  static let code = Font.system(.footnote, design: .monospaced)
  static let glyph = Font.system(size: 14, weight: .semibold)
  /// "+2" after the dimmed marks of who else waits.
  static let overflowCount = Font.system(size: 12, weight: .semibold, design: .rounded)
  /// A list row's Session name in a widget: one step under the hero title.
  static let rowTitle = Font.system(.subheadline, design: .rounded).weight(.semibold)
  /// The hero count in an empty or Lock Screen widget.
  static let heroNumber = Font.system(.title2, design: .rounded).weight(.semibold)
  /// The whisper line above an ask: the work's name steps down to it once the question leads.
  static let whisper = Font.system(.footnote).weight(.medium)
  /// The ask as the title on the Lock Screen banner, one step over the island's title.
  static let askTitle = Font.system(.body, design: .rounded).weight(.semibold)
  /// A unit set beside its number, smaller and in tertiary ink ("3/5", "12 m").
  static let unit = Font.system(.footnote, design: .rounded).weight(.semibold)
  /// A widget's hero measure (small family) and StandBy's wait.
  static let heroMeasure = Font.system(size: 30, weight: .semibold, design: .rounded)
  static let standByMeasure = Font.system(size: 44, weight: .semibold, design: .rounded)
  /// StandBy's ask and its whisper: read across a room, so the question grows toward the 44 pt measure.
  static let standByAsk = Font.system(.largeTitle, design: .rounded).weight(.semibold)
  static let standByWhisper = Font.system(.title3).weight(.medium)
  /// A headline that shares its line with the measure steps down through these before it wraps.
  static let headlineStepOne = Font.system(.callout, design: .rounded).weight(.semibold)
  static let headlineStepTwo = Font.system(.subheadline, design: .rounded).weight(.semibold)
  static let standByHeadlineStepOne = Font.system(.title, design: .rounded).weight(.semibold)
  static let standByHeadlineStepTwo = Font.system(.title2, design: .rounded).weight(.semibold)
}

// MARK: - Preview level

/// How much the surface may say, decided by the snapshot owner (`previewCeiling`) and never re-derived from content.
/// Decisions appear only at include_preview; below it the next step is "Unlock to answer".
enum ActivityPreviewLevel {
  case statusOnly, titleOnly, includePreview

  /// `statusOnlyMarker`: the snapshot already says status only (an empty item title, the `liveActivity.state` key),
  /// for a snapshot written before the ceiling travelled with it.
  init(ceiling: String?, statusOnlyMarker: Bool) {
    switch ceiling {
    case "status_only": self = .statusOnly
    case "title_only": self = .titleOnly
    case "include_preview": self = .includePreview
    default: self = statusOnlyMarker ? .statusOnly : .includePreview
    }
  }
}

// MARK: - Reading text

/// The ask or the latest line. An ask reads in primary ink; anything else is secondary.
struct ActivityReadingText: View {
  let text: String
  let isAsk: Bool
  var lineLimit: Int = 2
  var palette: ActivityPalette = .ink

  var body: some View {
    Text(Self.attributed(text))
      .font(ActivityType.reading)
      .foregroundStyle(isAsk ? palette.primary : palette.secondary)
      .lineLimit(lineLimit)
      .lineSpacing(2)
      .fixedSize(horizontal: false, vertical: true)
  }

  private static let markdownOptions = AttributedString.MarkdownParsingOptions(
    interpretedSyntax: .inlineOnlyPreservingWhitespace
  )

  /// Inline code in an ask ("Run `pnpm test`") reads as code; nothing else is interpreted.
  static func attributed(_ text: String) -> AttributedString {
    var hasMarkdownSyntax = false
    for byte in text.utf8 {
      switch byte {
      case 0x60, 0x2A, 0x5F, 0x5B, 0x7E, 0x5C, 0x3C, 0x26:
        hasMarkdownSyntax = true
      default:
        continue
      }
      break
    }
    guard hasMarkdownSyntax else { return AttributedString(text) }
    guard var attributed = try? AttributedString(markdown: text, options: markdownOptions) else { return AttributedString(text) }
    for run in attributed.runs where run.inlinePresentationIntent?.contains(.code) == true {
      attributed[run.range].font = ActivityType.code
    }
    return attributed
  }
}

func liveActivityString(_ key: String) -> String {
  NSLocalizedString(key, tableName: "LiveActivity", comment: "")
}

/// Joins a line's parts with " · " and starts it with a capital, whichever part leads ("Step 4 of 5").
func activitySentence(_ parts: [String]) -> String {
  let line = parts.filter { !$0.isEmpty }.joined(separator: " · ")
  guard let first = line.first else { return "" }
  return first.uppercased() + line.dropFirst()
}

/// Where a decision cannot be read or made yet: one quiet line that opens the request. A locked surface (the Lock
/// Screen banner) says "Unlock to answer"; one in use (the island, a Home Screen widget) says "Open to answer".
struct ActivityAnswerLabel: View {
  let locked: Bool
  var palette: ActivityPalette = .ink

  var text: String { liveActivityString(locked ? "liveActivity.unlockToAnswer" : "liveActivity.openToAnswer") }

  var body: some View {
    HStack(spacing: 4) {
      Text(text)
      Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold))
    }
    .font(ActivityType.stateLine)
    .foregroundStyle(palette.secondary)
    .contentShape(Rectangle())
  }
}

// MARK: - Shared snapshot facts

struct ActivityIdentity: Decodable, Hashable {
  let kind: String?
  let assetKey: String?
}

/// The Awareness work status the snapshot carries (readSessionAwarenessWorkStatusV1); the surface
/// never re-derives it from raw session state.
struct ActivityWork: Decodable, Hashable {
  let bucket: String?
  let tone: String?

  var phase: ActivityPhase {
    if tone == "danger" { return .failed }
    switch bucket {
    case "needs_you": return .needsYou
    case "working": return .working
    case "finished": return .finished
    case "offline": return .offline
    default: return .idle
    }
  }
}

enum ActivityPhase {
  case needsYou, working, finished, failed, offline, idle
}

/// The kind of work a non-Session item is (`ActivityItemGlyph` in activityAttentionTypes.ts). It names a kind,
/// never content, so it draws on a status-only surface too.
enum ActivityItemGlyph: String {
  case workflow, review, triage

  init?(_ raw: String?) {
    guard let raw, let glyph = ActivityItemGlyph(rawValue: raw) else { return nil }
    self = glyph
  }

  /// The template asset of the glyph the desktop notch draws for each kind, in the default icon family
  /// (`activityItemGlyphIcon.ts` owns the choice), so an item reads the same on every surface.
  var assetName: String { "item-glyph-\(rawValue)" }

  /// The kind's name, for a status-only surface that has no title to show.
  var name: String { liveActivityString("liveActivity.item.\(rawValue)") }
}

// MARK: - Forms: one per kind of work, held at every size (Quiet forms, the form layer from Shape of the work)

/// The Workflow Run's step facts (`item.workflow`). Indices are zero-based in the Run summary's step order.
struct ActivityWorkflowFacts: Decodable, Hashable {
  let stepNames: [String?]?
  let currentStepIndex: Int?
  let heldStepIndex: Int?
  let failedStepIndex: Int?
}

/// The Review's findings (`item.review`); `verdictOwed` means the person's verdict is what it waits on.
struct ActivityReviewFacts: Decodable, Hashable {
  let findingsBySeverity: [String: Int]?
  let blockingCount: Int?
  let verdictOwed: Bool?
  let result: String?
}

/// The Triage queue (`item.triage`): the viewer's open assigned tasks, read through the Triage owner's window.
/// `partial` means the window is incomplete, so the count is a floor ("4+"). Triage has no blocking fact. Tail titles
/// appear from title_only up.
struct ActivityTriageFacts: Decodable, Hashable {
  let outstanding: Int?
  let partial: Bool?
  let sourceLabel: String?
  let tailTitles: [String]?
}

/// A background Execution run hanging from its parent (`item.executionRun`).
struct ActivityExecutionRunFacts: Decodable, Hashable {
  struct Child: Decodable, Hashable { let state: String? }
  let subagentCount: Int?
  let waiting: Bool?
  let stalled: Bool?
  let lastProgressAt: Double?
  let children: [Child]?
}

/// Filled = done or running, half = current, hollow = waiting on you, rose = failed, faint = ahead or stalled.
/// The grammar works without hue, so tinted, clear and StandBy night lose nothing.
enum ActivityNodeState: Hashable {
  case done, current, held, failed, ahead
}

/// A Workflow Run as a rail of named steps.
struct ActivityRail: Hashable {
  let states: [ActivityNodeState]
  let names: [String?]
  /// The 1-based step the person reads ("step 4 of 5").
  let position: Int
  /// Each step's share of the Run's length (a widget's Workflow: Data ink's duration rail); nil spaces steps evenly.
  var weights: [Double]? = nil

  var total: Int { states.count }

  init(states: [ActivityNodeState], names: [String?], position: Int, weights: [Double]? = nil) {
    self.states = states
    self.names = names
    self.position = position
    self.weights = weights?.count == states.count ? weights : nil
  }

  init?(facts: ActivityWorkflowFacts?, completed: Int?, total: Int?, phase: ActivityPhase) {
    let names = facts?.stepNames ?? []
    let count = names.isEmpty ? (total ?? 0) : names.count
    guard count > 0 else { return nil }
    let current = min(max(facts?.currentStepIndex ?? completed ?? 0, 0), count - 1)
    let held = facts?.heldStepIndex ?? (phase == .needsYou ? current : nil)
    let failed = facts?.failedStepIndex ?? (phase == .failed ? current : nil)
    states = (0..<count).map { index in
      if phase == .finished { return .done }
      if index == failed { return .failed }
      if index == held { return .held }
      if index < current { return .done }
      return index == current ? .current : .ahead
    }
    self.names = names.isEmpty ? Array(repeating: nil, count: count) : names
    position = phase == .finished ? count : min(current + 1, count)
  }

  /// "Step 4 of 5"; the whisper and VoiceOver say it, the ring and rail draw it.
  var words: String {
    String.localizedStringWithFormat(liveActivityString("liveActivity.stepOf"), Int64(position), Int64(total))
  }

  /// The name of the step the person is on (or held at), for the rail's one bright label.
  var focusName: String? {
    let index = states.firstIndex { $0 == .held || $0 == .failed || $0 == .current } ?? (position - 1)
    return names.indices.contains(index) ? names[index] : nil
  }
}

/// A Review as a seal: an empty outline while your verdict is owed, a count while it only reports, stamped once given.
struct ActivitySeal: Hashable {
  let owed: Bool
  let stamped: Bool
  let findings: Int
  let blocking: Int
  /// One bar per finding (capped), blocking first: the tally's weight.
  let tally: [ActivityNodeState]

  /// A review queue's seal on a widget: owed while a verdict waits, else the count inside; stamped once nothing is owed.
  init(owed: Bool, findings: Int, stamped: Bool = false) {
    self.owed = owed
    self.stamped = stamped && !owed
    self.findings = findings
    blocking = 0
    tally = []
  }

  init(facts: ActivityReviewFacts?, phase: ActivityPhase) {
    let severities = facts?.findingsBySeverity ?? [:]
    let blocking = facts?.blockingCount ?? ((severities["critical"] ?? 0) + (severities["error"] ?? 0))
    let findings = severities.values.reduce(0, +)
    owed = facts?.verdictOwed ?? (phase == .needsYou)
    stamped = !owed && facts?.result == "settled"
    self.findings = max(findings, blocking)
    self.blocking = blocking
    let notes = severities["warning"] ?? 0
    let bars = Array(repeating: ActivityNodeState.failed, count: blocking)
      + Array(repeating: .current, count: notes)
      + Array(repeating: .ahead, count: max(self.findings - blocking - notes, 0))
    tally = Array(bars.prefix(8))
  }

  var symbol: String { stamped ? "checkmark.seal.fill" : "seal" }

  /// "3 findings, 1 blocking"; nil when the Review reported nothing.
  var words: String? {
    guard findings > 0 else { return nil }
    return blocking > 0
      ? String.localizedStringWithFormat(liveActivityString("liveActivity.findingsBlocking"), Int64(findings), Int64(blocking))
      : String.localizedStringWithFormat(liveActivityString("liveActivity.findings"), Int64(findings))
  }
}

/// A Triage queue: the head in full ink, the tail receding, the depth as a number. The queue is the kind's form even
/// before its owner sends a count: the receding bars then stand alone and no number is claimed. A partial window is a
/// floor, never a total ("4+").
struct ActivityQueue: Hashable {
  let outstanding: Int?
  let partial: Bool
  let tail: [String]
  let source: String?

  init(facts: ActivityTriageFacts?) {
    outstanding = facts?.outstanding
    partial = facts?.partial == true
    tail = Array((facts?.tailTitles ?? []).prefix(2))
    source = facts?.sourceLabel
  }

  /// "4" or "4+"; nil without a count.
  var countLabel: String? { outstanding.map { partial ? "\($0)+" : "\($0)" } }

  /// "4 in your queue" or "4+ in your queue"; nil without a count.
  var words: String? {
    guard let outstanding else { return nil }
    return String.localizedStringWithFormat(liveActivityString(partial ? "liveActivity.queuePartial" : "liveActivity.queue"), Int64(outstanding))
  }
}

/// A background run orbiting its parent: one node per subagent; a stalled run breaks its orbit and stops its clock.
struct ActivityOrbit: Hashable {
  let nodes: [ActivityNodeState]
  let stalled: Bool
  let waiting: Bool
  let lastProgressAt: Date?

  init(facts: ActivityExecutionRunFacts?, phase: ActivityPhase) {
    stalled = facts?.stalled == true
    waiting = facts?.waiting == true || phase == .needsYou
    lastProgressAt = facts?.lastProgressAt.map { Date(timeIntervalSince1970: $0 / 1000) }
    if let children = facts?.children, !children.isEmpty {
      nodes = children.prefix(6).map { child in
        switch child.state {
        case "done": return .done
        case "waiting": return .held
        case "stalled": return .ahead
        default: return .current
        }
      }
    } else {
      let count = min(max(facts?.subagentCount ?? 1, 1), 6)
      let marked: ActivityNodeState = waiting ? .held : stalled ? .ahead : .current
      nodes = Array(repeating: .current, count: count - 1) + [marked]
    }
  }
}

/// The one form a piece of work takes. A Session's form is its clock (the `ActivityMeasure` timer).
enum ActivityForm: Hashable {
  case rail(ActivityRail)
  case seal(ActivitySeal)
  case queue(ActivityQueue)
  case orbit(ActivityOrbit)

  /// Resolves an item's form from its facts. A Workflow without step facts falls back to its progress total;
  /// a Triage item is always a queue, counted once its owner sends the count.
  static func resolve(
    kind: String?, glyph: ActivityItemGlyph?, phase: ActivityPhase,
    workflow: ActivityWorkflowFacts?, review: ActivityReviewFacts?, triage: ActivityTriageFacts?,
    executionRun: ActivityExecutionRunFacts?, progress: WidgetItemProgress?
  ) -> ActivityForm? {
    if kind == "execution_run" || executionRun != nil { return .orbit(ActivityOrbit(facts: executionRun, phase: phase)) }
    switch glyph {
    case .workflow:
      return ActivityRail(facts: workflow, completed: progress?.completed, total: progress?.total, phase: phase).map(ActivityForm.rail)
    case .review: return .seal(ActivitySeal(facts: review, phase: phase))
    case .triage: return .queue(ActivityQueue(facts: triage))
    case nil: return nil
    }
  }

  /// The form's words for a whisper line or VoiceOver ("Step 4 of 5", "3 findings, 1 blocking", "4 in your queue").
  var words: String? {
    switch self {
    case let .rail(rail): return rail.words
    case let .seal(seal): return seal.words
    case let .queue(queue): return queue.words
    case .orbit: return nil
    }
  }
}

// MARK: - Form drawings

/// The Workflow rail: a node per step on a hairline. Names sit under the nodes (first and last on the content
/// edges) when the surface may show them; otherwise only the step the person is on is named.
struct ActivityRailView: View {
  let rail: ActivityRail
  var showsNames: Bool = true
  var palette: ActivityPalette = .ink

  private let node: CGFloat = 10

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      GeometryReader { proxy in
        let xs = positions(width: proxy.size.width)
        ZStack(alignment: .topLeading) {
          ForEach(0..<max(rail.total - 1, 0), id: \.self) { index in
            connector(index, xs: xs)
          }
          ForEach(0..<rail.total, id: \.self) { index in
            ActivityNodeView(state: rail.states[index], size: node, palette: palette)
              .offset(x: xs[index] - node / 2)
          }
        }
      }
      .frame(height: node)
      if showsNames, rail.names.contains(where: { $0 != nil }) {
        GeometryReader { proxy in
          let xs = positions(width: proxy.size.width)
          ZStack(alignment: .topLeading) {
            ForEach(0..<rail.total, id: \.self) { index in
              label(index, xs: xs, width: proxy.size.width)
            }
          }
        }
        .frame(height: 13)
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(rail.words)
  }

  /// The hairline into step `index + 1`: travelled in full ink, ahead (and into a held step) faint.
  private func connector(_ index: Int, xs: [CGFloat]) -> some View {
    let next = rail.states[index + 1]
    let travelled = next != .ahead && next != .held
    let width: CGFloat = max(xs[index + 1] - xs[index] - node - 4, 0)
    return Capsule()
      .fill(travelled ? palette.primary : palette.tertiary)
      .frame(width: width, height: 1.5)
      .offset(x: xs[index] + node / 2 + 2, y: node / 2 - 0.75)
  }

  /// A step's name: the first and last sit on the content edges, the rest centre under their nodes. Only the step the
  /// person is on is lit.
  private func label(_ index: Int, xs: [CGFloat], width: CGFloat) -> some View {
    let state = rail.states[index]
    let lit = state == .current || state == .held || state == .failed
    let span: CGFloat = rail.total > 1 ? width / CGFloat(rail.total - 1) - 4 : width
    let isFirst = index == 0
    let isLast = index == rail.total - 1 && !isFirst
    let alignment: Alignment = isFirst ? .leading : isLast ? .trailing : .center
    let x: CGFloat = isFirst ? 0 : isLast ? width - span : xs[index] - span / 2
    let color: Color = state == .failed ? palette.dangerText : lit ? palette.primary : palette.tertiary
    // On a duration rail short steps crowd: an unlit name with too little room beside its node is left out.
    let room = min(index > 0 ? xs[index] - xs[index - 1] : .infinity, index < xs.count - 1 ? xs[index + 1] - xs[index] : .infinity)
    let crowded = rail.weights != nil && !lit && room < 60
    return Text(crowded ? "" : rail.names[index] ?? "")
      .font(.system(.caption2).weight(lit ? .semibold : .regular))
      .foregroundStyle(color)
      .lineLimit(1)
      .frame(width: span, alignment: alignment)
      .offset(x: x)
  }

  private func positions(width: CGFloat) -> [CGFloat] {
    guard rail.total > 1 else { return [node / 2] }
    // Duration rail: the gap leading into a node is that step's length, so a long step reads long as itself. The ends
    // stay on the content edges and nodes never touch.
    if let weights = rail.weights, weights.reduce(0, +) > 0 {
      let gaps = Array(weights.dropFirst())
      let floor = Double(node + 6)
      let span = Double(width - node)
      let raw = gaps.reduce(0, +)
      guard raw > 0, floor * Double(gaps.count) < span else { return even(width: width) }
      // Give every gap the floor, then share what is left by length.
      let spare = span - floor * Double(gaps.count)
      var x = Double(node / 2)
      return [CGFloat(x)] + gaps.map { gap in
        x += floor + spare * gap / raw
        return CGFloat(x)
      }
    }
    return even(width: width)
  }

  private func even(width: CGFloat) -> [CGFloat] {
    let step = (width - node) / CGFloat(rail.total - 1)
    return (0..<rail.total).map { node / 2 + CGFloat($0) * step }
  }
}

/// One node of a rail or branch in the shared grammar.
struct ActivityNodeView: View {
  let state: ActivityNodeState
  var size: CGFloat = 10
  var palette: ActivityPalette = .ink

  var body: some View {
    ZStack {
      switch state {
      case .done:
        Circle().fill(palette.primary).frame(width: size * 0.6, height: size * 0.6)
      case .current:
        Circle().strokeBorder(palette.primary, lineWidth: 1.5)
        Circle().fill(palette.primary).frame(width: size * 0.4, height: size * 0.4)
      case .held:
        Circle().strokeBorder(palette.primary, lineWidth: 1.5)
      case .failed:
        ActivityCrossedNode(color: palette.dangerMark)
      case .ahead:
        // Faint and filled: hollow is kept for what waits on you.
        Circle().fill(palette.tertiary).frame(width: size * 0.4, height: size * 0.4)
      }
    }
    .frame(width: size, height: size)
  }
}

/// The failed node: a filled disc with the cross cut out of it, so failure reads in shape on tinted, clear and
/// Lock Screen surfaces where rose turns to ink.
struct ActivityCrossedNode: View {
  let color: Color

  var body: some View {
    GeometryReader { proxy in
      let side = min(proxy.size.width, proxy.size.height)
      Circle()
        .fill(color)
        .overlay {
          Image(systemName: "xmark")
            .font(.system(size: max(side * 0.5, 4), weight: .black))
            .blendMode(.destinationOut)
        }
        .compositingGroup()
        .frame(width: side, height: side)
    }
  }
}

/// The rail bent into a ring of segments: the only Workflow form that reads at 24–44 pt (compact, minimal,
/// StandBy, the circular accessory). The held segment is drawn thin (hollow), the current one at half ink.
struct ActivitySegmentedRing: View {
  let rail: ActivityRail
  let size: CGFloat
  var lineWidth: CGFloat = 2.5
  var showsNumber: Bool = false
  var palette: ActivityPalette = .ink

  var body: some View {
    let count = max(rail.total, 1)
    let gap = count > 1 ? 0.06 : 0
    ZStack {
      ForEach(0..<count, id: \.self) { index in
        let start = Double(index) / Double(count) + gap / 2
        let end = Double(index + 1) / Double(count) - gap / 2
        let state = rail.states.indices.contains(index) ? rail.states[index] : .ahead
        Circle()
          .trim(from: start, to: max(end, start))
          .stroke(color(state), style: stroke(state))
          .rotationEffect(.degrees(-90))
      }
      if showsNumber, rail.states.contains(.failed) {
        // A failure reads without hue: the step's segment breaks and the centre is crossed.
        Image(systemName: "xmark")
          .font(.system(size: size * 0.3, weight: .heavy))
          .foregroundStyle(palette.dangerMark)
      } else if showsNumber {
        Text("\(rail.position)")
          .font(.system(size: size * 0.42, weight: .semibold, design: .rounded))
          .monospacedDigit()
          .foregroundStyle(palette.primary)
          .minimumScaleFactor(0.5)
      }
    }
    .padding(lineWidth / 2)
    .frame(width: size, height: size)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(rail.words)
  }

  private func stroke(_ state: ActivityNodeState) -> StrokeStyle {
    switch state {
    case .held: return StrokeStyle(lineWidth: max(lineWidth * 0.45, 1), lineCap: .butt)
    case .failed: return StrokeStyle(lineWidth: lineWidth, lineCap: .butt, dash: [max(lineWidth * 0.7, 1.5), max(lineWidth * 0.7, 1.5)])
    default: return StrokeStyle(lineWidth: lineWidth, lineCap: .butt)
    }
  }

  private func color(_ state: ActivityNodeState) -> Color {
    switch state {
    case .done, .held: return palette.primary
    case .current: return palette.primary.opacity(0.5)
    case .failed: return palette.dangerMark
    case .ahead: return palette.tertiary.opacity(0.7)
    }
  }
}

/// The Review seal: outline while the verdict is owed, the count inside while it only reports, stamped once given.
struct ActivitySealView: View {
  let seal: ActivitySeal
  let size: CGFloat
  var palette: ActivityPalette = .ink

  var body: some View {
    ZStack {
      Image(systemName: seal.symbol)
        .font(.system(size: size, weight: .regular))
        .symbolRenderingMode(.monochrome)
        .foregroundStyle(palette.primary)
        .liveActivitySymbolReplace()
      if !seal.owed, !seal.stamped, seal.findings > 0 {
        Text("\(seal.findings)")
          .font(.system(size: size * 0.42, weight: .semibold, design: .rounded))
          .monospacedDigit()
          .foregroundStyle(palette.primary)
      }
    }
    .frame(width: size * 1.15, height: size * 1.15)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(seal.words ?? liveActivityString("liveActivity.item.review"))
  }
}

/// The Review's weight: one bar per finding, blocking bars tall and in full ink, notes shorter, nits shortest.
struct ActivityTallyView: View {
  let seal: ActivitySeal
  var height: CGFloat = 11
  var palette: ActivityPalette = .ink

  var body: some View {
    HStack(alignment: .bottom, spacing: 2) {
      ForEach(Array(seal.tally.enumerated()), id: \.offset) { _, state in
        Capsule()
          .fill(state == .failed ? palette.primary : state == .current ? palette.secondary : palette.tertiary)
          .frame(width: 2, height: state == .failed ? height : state == .current ? height * 0.7 : height * 0.45)
      }
    }
    .frame(height: height, alignment: .bottom)
    .accessibilityHidden(true)
  }
}

/// The Triage queue's token: three receding bars, the head the longest and in full ink.
struct ActivityQueueBars: View {
  var width: CGFloat = 12
  var palette: ActivityPalette = .ink

  var body: some View {
    VStack(alignment: .leading, spacing: width * 0.18) {
      Capsule().fill(palette.primary).frame(width: width, height: 2)
      Capsule().fill(palette.secondary).frame(width: width * 0.72, height: 2)
      Capsule().fill(palette.tertiary).frame(width: width * 0.45, height: 2)
    }
    .frame(width: width, alignment: .leading)
    .accessibilityHidden(true)
  }
}

/// The Triage queue's token: the receding bars, then the depth ("4", "4+") where no words say it.
struct ActivityQueueToken: View {
  let queue: ActivityQueue
  let font: Font
  var barWidth: CGFloat = 11
  var showsCount: Bool = true
  var palette: ActivityPalette = .ink

  var body: some View {
    HStack(spacing: 5) {
      ActivityQueueBars(width: barWidth, palette: palette)
      if showsCount, let count = queue.countLabel {
        Text(count)
          .font(font)
          .monospacedDigit()
          .foregroundStyle(palette.primary)
          .contentTransition(.numericText())
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(queue.words ?? liveActivityString("liveActivity.item.triage"))
  }
}

/// The queue's tail under its head: up to two lines, each in a lighter ink with a shorter marker.
struct ActivityQueueTail: View {
  let queue: ActivityQueue
  var limit: Int = 2
  var palette: ActivityPalette = .ink

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      ForEach(Array(queue.tail.prefix(limit).enumerated()), id: \.offset) { index, title in
        HStack(spacing: 6) {
          Capsule().fill(index == 0 ? palette.secondary : palette.tertiary).frame(width: index == 0 ? 8 : 5, height: 1.5)
          Text(title)
            .font(ActivityType.stateLine)
            .foregroundStyle(index == 0 ? palette.secondary : palette.tertiary)
            .lineLimit(1)
        }
      }
    }
  }
}

/// The Execution run's branch: an elbow from the parent's edge and one node per subagent; the waiting node hollow.
/// A stalled run draws its elbow dashed: it has not failed, so it never turns rose.
struct ActivityBranchView: View {
  let orbit: ActivityOrbit
  var palette: ActivityPalette = .ink

  var body: some View {
    HStack(spacing: 5) {
      Path { path in
        path.move(to: CGPoint(x: 1, y: 0))
        path.addLine(to: CGPoint(x: 1, y: 6))
        path.addQuadCurve(to: CGPoint(x: 6, y: 11), control: CGPoint(x: 1, y: 11))
        path.addLine(to: CGPoint(x: 14, y: 11))
      }
      .stroke(palette.tertiary, style: StrokeStyle(lineWidth: 1.2, lineCap: .round, dash: orbit.stalled ? [2, 2.5] : []))
      .frame(width: 14, height: 12)
      .offset(y: -5)
      ForEach(Array(orbit.nodes.enumerated()), id: \.offset) { _, state in
        ActivityNodeView(state: state, size: 9, palette: palette)
      }
    }
    .accessibilityHidden(true)
  }
}

// MARK: - Identity mark

/// Caches asset-catalog existence checks across widget renders so repeated mark rows
/// avoid redundant `UIImage(named:)` lookups inside the 30 MB widget extension budget.
enum ActivityMarkAssetCache {
  private static let lock = NSLock()
  private static var availability: [String: Bool] = [:]

  static func exists(_ name: String) -> Bool {
    lock.lock()
    if let cached = availability[name] {
      lock.unlock()
      return cached
    }
    lock.unlock()

    let found = UIImage(named: name) != nil

    lock.lock()
    availability[name] = found
    lock.unlock()
    return found
  }
}

/// Who: the agent mark (or the Happier mark), with the one amber needs-you dot anchored to the slot.
struct ActivityMark: View {
  let identity: ActivityIdentity?
  let slot: CGFloat
  let showsDot: Bool
  let ring: Color
  var dimmed: Bool = false
  /// False where the system tints or makes the surface vibrant: every mark draws in the system's ink and the
  /// dot keeps its shape on its accent layer.
  var fullColor: Bool = true
  /// A Workflow, Review or Triage item: its kind's glyph stands in the slot in place of an agent mark.
  var itemGlyph: ActivityItemGlyph? = nil
  /// Where text starts on the mark's own edge (the banner, the expanded island, a widget's lead and rows), the
  /// mark shifts optically so its ink, not its slot, sits on that edge; the text beside it stays put.
  var inkOnLeadingEdge: Bool = false
  /// A background run: the parent's mark inside a hairline orbit, broken (dashed) while the run is stalled.
  var orbit: ActivityOrbit? = nil
  var palette: ActivityPalette = .ink
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private func resolveAssetName() -> String? {
    guard itemGlyph == nil, identity?.kind == "agent", let key = identity?.assetKey, !key.isEmpty else { return nil }
    let name = "agent-mark-\(key)"
    return ActivityMarkAssetCache.exists(name) ? name : nil
  }

  /// The share of the slot the drawing fills: marks and item glyphs share one box, the solid Happier mark a touch less
  /// so it weighs the same as the stroked ones; inside an orbit the mark steps down so the ring keeps the slot.
  private func inkScale(hasCustomAsset: Bool) -> CGFloat {
    let base: CGFloat = itemGlyph == nil && !hasCustomAsset ? 0.66 : 0.72
    return orbit == nil ? base : base * 0.66
  }

  var body: some View {
    let resolvedAsset = resolveAssetName()
    let scale = inkScale(hasCustomAsset: resolvedAsset != nil)
    ZStack(alignment: .bottomTrailing) {
      Group {
        // The notch's glyph for an item, the agent's mark, or the one-bit Happier mark (packages/brand/glyph-mark.mjs):
        // all ink, in one box, so the column reads as one set and the dot is the only hue.
        Image(itemGlyph?.assetName ?? resolvedAsset ?? ActivityMark.happierMarkAsset)
          .renderingMode(.template)
          .resizable()
          .scaledToFit()
          .foregroundStyle(fullColor ? palette.primary : Color.primary)
          .frame(width: slot * scale, height: slot * scale)
      }
      .frame(width: slot, height: slot)
      .overlay {
        if let orbit {
          Circle()
            .stroke(fullColor ? palette.secondary : Color.primary, style: StrokeStyle(lineWidth: 1.2, dash: orbit.stalled ? [2.5, 2.5] : []))
            .padding(1)
        }
      }
      .opacity(dimmed ? 0.6 : 1)

      if showsDot {
        // The one amber sign. It arrives scaling from its own centre and leaves the same way (one update each).
        Circle()
          .fill(fullColor ? palette.attention : Color.primary)
          .frame(width: 8, height: 8)
          .padding(2)
          .background(Circle().fill(ring))
          .widgetAccentable()
          .transition(reduceMotion ? .opacity : .scale(scale: 0.4).combined(with: .opacity))
      }
    }
    .frame(width: slot, height: slot)
    .offset(x: inkOnLeadingEdge ? -slot * (1 - scale) / 2 : 0)
  }

  /// The template asset of the Happier mark (widgets/native/assets/happier-mark.svg). The planet stays an app-icon
  /// drawing; on a system surface only the dot carries hue.
  static let happierMarkAsset = "happier-mark"
}

// MARK: - Measure: the one sign in a trailing slot, shared by the island, the banner and the widgets

/// What the work measures itself by, in the trailing slot: a Session's clock, a Workflow's ring or "3/5", a Review's
/// seal, a Triage count, "+N" when several wait, or one settled glyph.
enum ActivityMeasure: Hashable {
  /// `paused`: a stalled run's clock stops where it last moved.
  case timer(start: Date, end: Date, color: Color, paused: Date?)
  case ring(ActivityRail)
  case fraction(ActivityRail)
  case seal(ActivitySeal)
  /// The receding bars, with the depth once the owner counts it.
  case queue(ActivityQueue)
  case more(Int)
  case glyph(symbol: String, color: Color, label: String)
  case none

  var isTimer: Bool { if case .timer = self { return true } else { return false } }
}

struct ActivityMeasureView: View {
  let measure: ActivityMeasure
  let font: Font
  /// The fixed trailing slot. A timer's text is greedy and the system sizes regions from ideal widths, so every sign
  /// sits in one fixed, trailing-aligned width and the island keeps its width as the sign changes (expo/expo#51863).
  let slot: CGFloat
  var minimumScale: CGFloat = 1
  /// The drawn forms' size in this slot (ring diameter, seal glyph).
  var formSize: CGFloat = 18
  var palette: ActivityPalette = .ink
  /// Trailing in a trailing slot; a widget's hero stands on the content edge.
  var alignment: Alignment = .trailing

  var body: some View {
    if measure == .none {
      EmptyView()
    } else {
      sign.frame(width: slot, alignment: alignment)
    }
  }

  @ViewBuilder
  private var sign: some View {
    switch measure {
    case let .timer(start, end, color, paused):
      Text(timerInterval: start...end, pauseTime: paused, countsDown: false)
        .font(font)
        .monospacedDigit()
        .foregroundStyle(color)
        .multilineTextAlignment(alignment == .leading ? .leading : .trailing)
        .lineLimit(1)
        .minimumScaleFactor(minimumScale)
        .widgetAccentable(color == palette.attention)
    case let .ring(rail):
      ActivitySegmentedRing(rail: rail, size: formSize, lineWidth: formSize > 30 ? 6 : 3, showsNumber: formSize > 30, palette: palette)
        .widgetAccentable()
    case let .fraction(rail):
      (Text("\(rail.position)").font(font).foregroundColor(palette.primary)
        + Text("/\(rail.total)").font(ActivityType.unit).foregroundColor(palette.tertiary))
        .monospacedDigit()
        .contentTransition(.numericText())
        .lineLimit(1)
        .accessibilityLabel(rail.words)
    case let .seal(seal):
      ActivitySealView(seal: seal, size: formSize * 0.9, palette: palette)
        .widgetAccentable()
    case let .queue(queue):
      ActivityQueueToken(queue: queue, font: font, barWidth: formSize * 0.6, palette: palette)
        .widgetAccentable()
    case let .more(count):
      Text("+\(count)")
        .font(font)
        .monospacedDigit()
        .foregroundStyle(palette.secondary)
        .contentTransition(.numericText())
        .accessibilityLabel(String.localizedStringWithFormat(liveActivityString("liveActivity.moreNeedYou"), Int64(count)))
    case let .glyph(symbol, color, label):
      ActivitySettledGlyph(symbol: symbol, color: color, label: label)
    case .none:
      EmptyView()
    }
  }
}

/// One symbol that changes in place across updates: the sending ellipsis (its dots walking where motion is allowed)
/// replaced by the check, which lands with one bounce. The same Image identity carries every state, so the system's
/// Magic Replace plays between two updates; without motion it is a plain swap.
struct ActivitySettledGlyph: View {
  let symbol: String
  let color: Color
  let label: String
  var font: Font = ActivityType.glyph
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    Image(systemName: symbol)
      .font(font)
      .symbolRenderingMode(.monochrome)
      .foregroundStyle(color)
      .liveActivitySymbolReplace()
      .liveActivitySending(symbol == "ellipsis" && !reduceMotion)
      .liveActivityBounce(symbol == "checkmark" && !reduceMotion, value: symbol)
      .accessibilityLabel(label)
  }
}

// MARK: - Motion (every transition is a one-shot the system plays between two updates)

extension View {
  /// Magic Replace between symbols (iOS 18), the plain replace before it.
  @ViewBuilder
  func liveActivitySymbolReplace() -> some View {
    if #available(iOS 18.0, *) {
      self.contentTransition(.symbolEffect(.replace.magic(fallback: .downUp.byLayer), options: .nonRepeating))
    } else if #available(iOS 17.0, *) {
      self.contentTransition(.symbolEffect(.replace))
    } else {
      self
    }
  }

  /// The sending ellipsis walks its dots. A Live Activity may refuse an indefinite effect; the static ellipsis is
  /// the designed fallback, so nothing depends on it running.
  @ViewBuilder
  func liveActivitySending(_ active: Bool) -> some View {
    if #available(iOS 17.0, *), active {
      self.symbolEffect(.variableColor.iterative.dimInactiveLayers.nonReversing, options: .repeating)
    } else {
      self
    }
  }

  /// One bounce when the check lands.
  @ViewBuilder
  func liveActivityBounce(_ active: Bool, value: String) -> some View {
    if #available(iOS 17.0, *), active {
      self.symbolEffect(.bounce.up, options: .nonRepeating, value: value)
    } else {
      self
    }
  }
}
