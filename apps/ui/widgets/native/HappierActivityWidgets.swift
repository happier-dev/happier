// Native renderer for the Home Screen and Lock Screen widgets (Happier Focus, Happier Sessions).
// They draw the ActivitySurfaceSnapshot that
// `apps/ui/sources/activity/presentation/activitySurfaceSnapshot.ts` builds. The runtime hands it to
// expo-widgets `updateSnapshot`, expo-widgets stores it as the widget timeline, and its
// WidgetsTimelineProvider reads it back into the entry these views receive (the expo-widgets
// `entryView` option swaps them in for the JavaScript-evaluated entry view).
// The snapshot owns state, copy, privacy and routes; this file only decides how they look.
// Design basis: .project/tmp/ios-la-audit-1129/design/spec.md §1 and §3.8.

import SwiftUI
import WidgetKit
internal import ExpoWidgets

// MARK: - Snapshot (decoded timeline props; every field optional so an older snapshot still renders)

/// One row a widget draws: a Session, or a Workflow, Review or Triage item projected into the same anatomy
/// (`WidgetSurfaceItemSnapshot.row`), so both read as one list with one set of views.
struct WidgetSurfaceSession: Decodable, Hashable, Identifiable {
  let sessionId: String
  let title: String?
  let subtitle: String?
  let contextLine: String?
  let previewText: String?
  let statusText: String?
  /// The work-status owner's word as a LiveActivity.xcstrings key; it wins over `statusText` when present.
  let statusLabelKey: String?
  let route: String?
  let work: ActivityWork?
  let identity: ActivityIdentity?
  /// The ask's wait start while the Session needs you, else its turn start.
  let sinceMs: Double?
  /// Set only on an item's row (`WidgetSurfaceItemSnapshot.row`); a Session's JSON never carries it.
  var item: WidgetRowItem? = nil

  var id: String { sessionId }
  var itemGlyph: ActivityItemGlyph? { ActivityItemGlyph(item?.glyph) }
  var phase: ActivityPhase { work?.phase ?? .idle }
  var context: String? { contextLine ?? subtitle }
}

struct WidgetItemProgress: Decodable, Hashable {
  let completed: Int
  let total: Int
}

/// What an item's row adds to the Session anatomy: its kind's glyph, its opaque open token and its progress.
struct WidgetRowItem: Decodable, Hashable {
  let glyph: String?
  let target: String?
  let progress: WidgetItemProgress?
  /// The one action's words on a needs-you item ("Review step").
  let openLabel: String?
}

struct WidgetItemWorkStatus: Decodable, Hashable {
  let bucket: String?
  let tone: String?
  let word: String?
}

/// A Workflow Run, Review or Triage item as `buildActivitySurfaceItemViewModels` writes it. The snapshot already
/// applied the Home's privacy: under status only the title is the state word and no detail or progress is sent.
struct WidgetSurfaceItemSnapshot: Decodable, Hashable {
  let key: String
  let interactionTarget: String?
  let glyph: String?
  let workStatus: WidgetItemWorkStatus?
  let title: String?
  let subtitle: String?
  let progress: WidgetItemProgress?
  let progressLabel: String?
  let openLabel: String?
  /// How many of the snapshot's Sessions read before this item.
  let sessionsBefore: Int?

  var row: WidgetSurfaceSession {
    // Under status only the snapshot's title is the state word; the kind names the row instead, as on the island.
    let kindTitle = ActivityItemGlyph(glyph)?.name
    let titleIsState = (title ?? "").isEmpty || title?.caseInsensitiveCompare(workStatus?.word ?? "") == .orderedSame
    return WidgetSurfaceSession(
      sessionId: key,
      title: titleIsState ? kindTitle ?? title : title,
      subtitle: nil,
      contextLine: progressLabel ?? subtitle,
      previewText: nil,
      statusText: workStatus?.word,
      statusLabelKey: nil,
      route: nil,
      work: ActivityWork(bucket: workStatus?.bucket, tone: workStatus?.tone),
      identity: nil,
      sinceMs: nil,
      item: WidgetRowItem(
        glyph: glyph, target: interactionTarget, progress: progressLabel == nil ? nil : progress, openLabel: openLabel
      )
    )
  }
}

struct WidgetSurfaceCounts: Decodable, Hashable {
  let attentionCount: Int?
  let runningCount: Int?
  let permissionCount: Int?
}

struct WidgetSurfaceLabels: Decodable, Hashable {
  let focusTitle: String?
  let sessionsTitle: String?
  let emptyTitle: String?
  let emptyLine: String?
  let inboxLabel: String?
  let attentionLabel: String?
  let runningLabel: String?
  let staleLabel: String?
}

struct WidgetSurfaceSnapshot: Decodable, Hashable {
  let summaryCounts: WidgetSurfaceCounts?
  let primary: WidgetSurfaceSession?
  let sessions: [WidgetSurfaceSession]?
  let items: [WidgetSurfaceItemSnapshot]?
  /// Set when the selection's first candidate is an item rather than a Session.
  let primaryItem: WidgetSurfaceItemSnapshot?
  let labels: WidgetSurfaceLabels?
  let staleAt: Double?
  let defaultRoute: String?
  let inboxRoute: String?

  static let empty = WidgetSurfaceSnapshot(
    summaryCounts: nil, primary: nil, sessions: nil, items: nil, primaryItem: nil, labels: nil, staleAt: nil, defaultRoute: nil,
    inboxRoute: nil
  )

  static func decode(_ props: [String: Any]?) -> WidgetSurfaceSnapshot {
    guard let props, JSONSerialization.isValidJSONObject(props),
          let data = try? JSONSerialization.data(withJSONObject: props),
          let snapshot = try? JSONDecoder().decode(WidgetSurfaceSnapshot.self, from: data) else { return .empty }
    return snapshot
  }
}

// MARK: - Presentation model (pure mapping from snapshot facts to visual roles)

struct WidgetSurfaceModel {
  let snapshot: WidgetSurfaceSnapshot
  let date: Date
  let palette: ActivityPalette
  let fullColor: Bool
  /// The widget kind, named as the source of an item's open press.
  let source: String

  init(snapshot: WidgetSurfaceSnapshot, date: Date, fullColor: Bool, source: String) {
    self.snapshot = snapshot
    self.date = date
    self.fullColor = fullColor
    self.source = source
    palette = fullColor ? .ink : .monochrome
  }

  /// Sessions and items as one list, in the selection's order: each item stands before the first Session
  /// that did not read before it.
  var sessions: [WidgetSurfaceSession] {
    let sessionRows = snapshot.sessions ?? []
    let items = snapshot.items ?? []
    guard !items.isEmpty else { return sessionRows }
    var rows: [WidgetSurfaceSession] = []
    var pending = items[...]
    for (index, session) in sessionRows.enumerated() {
      while let next = pending.first, (next.sessionsBefore ?? 0) <= index {
        rows.append(next.row)
        pending = pending.dropFirst()
      }
      rows.append(session)
    }
    rows.append(contentsOf: pending.map(\.row))
    return rows
  }

  var primary: WidgetSurfaceSession? { snapshot.primaryItem?.row ?? snapshot.primary ?? sessions.first }
  /// The rows after the primary, in the list's order.
  var others: [WidgetSurfaceSession] { sessions.filter { $0.sessionId != primary?.sessionId } }

  var isStale: Bool {
    guard let staleAt = snapshot.staleAt else { return false }
    return date >= Date(timeIntervalSince1970: staleAt / 1000)
  }

  /// Times are bounded by staleAt, so a frozen widget stops counting on its own.
  private var timerEnd: Date {
    if let staleAt = snapshot.staleAt { return Date(timeIntervalSince1970: staleAt / 1000) }
    return date.addingTimeInterval(8 * 3600)
  }

  func showsDot(_ session: WidgetSurfaceSession) -> Bool { session.phase == .needsYou }

  /// The words the snapshot gives; a stale widget says so once, on its lead Session, and every other
  /// row keeps its last words without colour.
  func stateWord(_ session: WidgetSurfaceSession) -> String {
    if isStale, session.sessionId == primary?.sessionId, let stale = staleLabel { return stale }
    let word = session.statusLabelKey.flatMap { $0.isEmpty ? nil : liveActivityString($0) } ?? session.statusText ?? ""
    // Under status_only the title is the state word itself (resolveViewModelTitle); say it once.
    if let title = session.title, !word.isEmpty, title.caseInsensitiveCompare(word) == .orderedSame { return "" }
    return word
  }

  var staleLabel: String? { isStale ? snapshot.labels?.staleLabel.map(liveActivityString) : nil }

  func stateColor(_ session: WidgetSurfaceSession) -> Color {
    isStale ? palette.secondary : palette.stateColor(for: session.phase)
  }

  /// Live phases carry their time (amber while it waits on the person); settled ones one glyph.
  func trailing(_ session: WidgetSurfaceSession, timedPhases: Set<ActivityPhase>) -> WidgetTrailing {
    if let glyph = palette.glyph(for: session.phase) {
      return .glyph(symbol: glyph.symbol, color: glyph.color, label: stateWord(session))
    }
    guard timedPhases.contains(session.phase), let sinceMs = session.sinceMs else { return .none }
    let start = min(Date(timeIntervalSince1970: sinceMs / 1000), timerEnd)
    let color = session.phase == .needsYou && !isStale ? palette.attention : palette.secondary
    return .timer(start: start, end: timerEnd, color: color, accent: session.phase == .needsYou)
  }

  var needsYouCount: Int { snapshot.summaryCounts?.attentionCount ?? sessions.filter { $0.phase == .needsYou }.count }
  var runningCount: Int { snapshot.summaryCounts?.runningCount ?? 0 }

  /// The whole widget opens what the snapshot says it opens; an empty widget opens the Inbox.
  var defaultURL: URL? {
    // An item lead has no route here (it opens through its press); the widget's own tap falls back to the Inbox.
    let route = primary == nil || primary?.item != nil ? snapshot.inboxRoute : (snapshot.defaultRoute ?? primary?.route)
    return route.flatMap(URL.init(string:))
  }

  var inboxURL: URL? { (snapshot.inboxRoute ?? snapshot.defaultRoute).flatMap(URL.init(string:)) }

  func url(_ session: WidgetSurfaceSession) -> URL? { session.route.flatMap(URL.init(string:)) }

  /// An item opens itself through its opaque token, never through a route in the widget's storage.
  func itemTarget(_ session: WidgetSurfaceSession) -> String? { session.item?.target.flatMap { $0.isEmpty ? nil : $0 } }

  func accessibilitySummary(_ session: WidgetSurfaceSession) -> String {
    [session.title ?? "", stateWord(session), session.context ?? ""].filter { !$0.isEmpty }.joined(separator: ", ")
  }
}

enum WidgetTrailing {
  case timer(start: Date, end: Date, color: Color, accent: Bool)
  case glyph(symbol: String, color: Color, label: String)
  case none
}

// MARK: - Entry views (what the expo-widgets `entryView` option names)

struct HappierFocusWidgetView: View {
  let entry: WidgetsTimelineEntry
  @Environment(\.widgetFamily) private var family
  @Environment(\.widgetRenderingMode) private var renderingMode

  init(entry: WidgetsTimelineEntry) { self.entry = entry }

  var body: some View {
    HappierFocusWidgetBody(
      model: WidgetSurfaceModel(
        snapshot: .decode(entry.props), date: entry.date, fullColor: renderingMode == .fullColor, source: "HappierFocusWidget"
      ),
      family: family
    )
    .widgetSurfaceBackground(family: family)
  }
}

struct HappierSessionsWidgetView: View {
  let entry: WidgetsTimelineEntry
  @Environment(\.widgetFamily) private var family
  @Environment(\.widgetRenderingMode) private var renderingMode

  init(entry: WidgetsTimelineEntry) { self.entry = entry }

  var body: some View {
    HappierSessionsWidgetBody(
      model: WidgetSurfaceModel(
        snapshot: .decode(entry.props), date: entry.date, fullColor: renderingMode == .fullColor, source: "HappierSessionsWidget"
      ),
      family: family
    )
    .widgetSurfaceBackground(family: family)
  }
}

// MARK: - Happier Focus: the one Session that matters now

struct HappierFocusWidgetBody: View {
  let model: WidgetSurfaceModel
  let family: WidgetFamily

  var body: some View {
    Group {
      if let primary = model.primary {
        switch family {
        case .accessoryCircular: WidgetCircularView(model: model, session: primary)
        case .accessoryInline: WidgetInlineView(model: model, session: primary)
        case .accessoryRectangular: WidgetRectangularView(model: model, session: primary)
        case .systemSmall: WidgetItemPress(model: model, session: primary) { focusSmall(primary) }
        default: focusWide(primary)
        }
      } else {
        WidgetEmptyView(model: model, family: family)
      }
    }
    .widgetURL(model.defaultURL)
  }

  /// Who and how long on top, what at the bottom: the eye lands on the mark, reads up from the edge.
  private func focusSmall(_ session: WidgetSurfaceSession) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(alignment: .top, spacing: 8) {
        WidgetSessionMark(model: model, session: session, slot: 28)
        Spacer(minLength: 0)
        WidgetTrailingView(trailing: model.trailing(session, timedPhases: [.needsYou, .working]))
      }
      Spacer(minLength: 8)
      Text(session.title ?? "")
        .font(ActivityType.title)
        .foregroundStyle(model.palette.primary)
        .lineLimit(2)
      WidgetStateLine(model: model, session: session, showsContext: false)
        .padding(.top, 2)
      if let progress = session.item?.progress {
        ActivityProgressBar(completed: progress.completed, total: progress.total, palette: model.palette)
          .padding(.top, 6)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .accessibilityElement(children: .combine)
    .accessibilityLabel(model.accessibilitySummary(session))
  }

  /// Medium and large: the banner grid. Header, the ask or latest line (or an item's bar or its one action),
  /// then who else is waiting: medium fills its lower half with the next rows instead of leaving it empty.
  private func focusWide(_ session: WidgetSurfaceSession) -> some View {
    let isLarge = family == .systemLarge || family == .systemExtraLarge
    let reading = session.previewText.flatMap { $0.isEmpty ? nil : $0 }
    let action = model.itemTarget(session) != nil && session.phase == .needsYou ? session.item?.openLabel : nil
    let progress = session.item?.progress
    // Medium has room under the header for two rows, or one beside a reading line, a bar or an action.
    let rowSlots = isLarge ? 4 : (reading != nil || action != nil ? 1 : 2)
    var rows = Array(model.others.prefix(rowSlots))
    // Who else needs you and has no row: their marks, as the island's "more need you" line. On medium the
    // line takes the last row's place.
    if !isLarge, !rows.isEmpty, model.others.dropFirst(rows.count).contains(where: { $0.phase == .needsYou }) {
      rows.removeLast()
    }
    let rest = model.others.dropFirst(rows.count).filter { $0.phase == .needsYou }
    return VStack(alignment: .leading, spacing: 0) {
      WidgetItemPress(model: model, session: session) {
        VStack(alignment: .leading, spacing: 0) {
          WidgetHeaderRow(model: model, session: session, slot: 28)
          if let reading {
            ActivityReadingText(text: reading, isAsk: false, lineLimit: isLarge ? 4 : (rows.isEmpty ? 2 : 1), palette: model.palette)
              .padding(.top, 8)
          }
          if let progress {
            ActivityProgressBar(completed: progress.completed, total: progress.total, palette: model.palette)
              .padding(.leading, 40)
              .padding(.top, 8)
          }
        }
      }
      if let action, let target = model.itemTarget(session) {
        WidgetItemActionButton(model: model, label: action, target: target)
          .padding(.leading, 40)
          .padding(.top, 8)
      }
      if !rows.isEmpty {
        VStack(alignment: .leading, spacing: isLarge ? 12 : 10) {
          ForEach(rows) { other in WidgetSessionRow(model: model, session: other) }
        }
        .padding(.top, isLarge ? 20 : 14)
      }
      if !rest.isEmpty {
        WidgetOverflowStack(model: model, sessions: rest)
          .padding(.top, isLarge ? 16 : 12)
      }
      Spacer(minLength: 0)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }
}

// MARK: - Happier Sessions: who needs you, in order

struct HappierSessionsWidgetBody: View {
  let model: WidgetSurfaceModel
  let family: WidgetFamily

  private var rowLimit: Int {
    switch family {
    case .systemSmall: return 3
    case .systemMedium: return 3
    default: return 6
    }
  }

  var body: some View {
    let rows = Array(model.sessions.prefix(rowLimit))
    let remaining = model.sessions.count - rows.count
    Group {
      if rows.isEmpty {
        WidgetEmptyView(model: model, family: family)
      } else if family == .systemSmall {
        VStack(alignment: .leading, spacing: 10) {
          ForEach(rows) { session in WidgetCompactRow(model: model, session: session) }
          Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
      } else {
        VStack(alignment: .leading, spacing: 0) {
          HStack(alignment: .firstTextBaseline) {
            Text(model.staleLabel ?? model.snapshot.labels?.sessionsTitle ?? "")
              .font(ActivityType.stateLine)
              .foregroundStyle(model.palette.secondary)
              .lineLimit(1)
            Spacer(minLength: 8)
            if remaining > 0 {
              Text("+\(remaining)")
                .font(ActivityType.stateLine)
                .monospacedDigit()
                .foregroundStyle(model.palette.tertiary)
            }
          }
          VStack(alignment: .leading, spacing: family == .systemMedium ? 10 : 14) {
            ForEach(rows) { session in WidgetSessionRow(model: model, session: session) }
          }
          .padding(.top, 10)
          Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
      }
    }
    // A list opens the Inbox; each row opens its own Session where the family allows links.
    .widgetURL(rows.count == 1 ? (model.url(rows[0]) ?? model.inboxURL) : (model.inboxURL ?? model.defaultURL))
  }
}

// MARK: - Shared pieces

struct WidgetSessionMark: View {
  let model: WidgetSurfaceModel
  let session: WidgetSurfaceSession
  let slot: CGFloat
  var inkOnLeadingEdge: Bool = false

  var body: some View {
    ActivityMark(
      identity: session.identity,
      slot: slot,
      showsDot: model.showsDot(session),
      ring: model.fullColor ? ActivityInk.planeSolid : Color.clear,
      dimmed: model.isStale,
      fullColor: model.fullColor,
      itemGlyph: session.itemGlyph,
      inkOnLeadingEdge: inkOnLeadingEdge
    )
  }
}

struct WidgetStateLine: View {
  let model: WidgetSurfaceModel
  let session: WidgetSurfaceSession
  var showsContext: Bool = true
  var font: Font = ActivityType.stateLine

  var body: some View {
    if !model.stateWord(session).isEmpty || (showsContext && !(session.context ?? "").isEmpty) {
      line.font(font).lineLimit(1)
    }
  }

  private var line: Text {
    let wordText = model.stateWord(session)
    let word = Text(wordText).foregroundColor(model.stateColor(session))
    guard showsContext, let context = session.context, !context.isEmpty else { return word }
    if wordText.isEmpty { return Text(context).foregroundColor(model.palette.secondary) }
    return word + Text(" · \(context)").foregroundColor(model.palette.secondary)
  }
}

/// Mark, title over state line, trailing time: the banner's header row.
struct WidgetHeaderRow: View {
  let model: WidgetSurfaceModel
  let session: WidgetSurfaceSession
  let slot: CGFloat

  var body: some View {
    HStack(alignment: .top, spacing: 12) {
      WidgetSessionMark(model: model, session: session, slot: slot, inkOnLeadingEdge: true)
      VStack(alignment: .leading, spacing: 2) {
        Text(session.title ?? "")
          .font(ActivityType.title)
          .foregroundStyle(model.palette.primary)
          .lineLimit(1)
        WidgetStateLine(model: model, session: session)
      }
      Spacer(minLength: 8)
      WidgetTrailingView(trailing: model.trailing(session, timedPhases: [.needsYou, .working]))
    }
    .accessibilityElement(children: .combine)
    .accessibilityLabel(model.accessibilitySummary(session))
  }
}

/// One Session in a list: a link to it, with the same mark, words and time as everywhere else.
struct WidgetSessionRow: View {
  let model: WidgetSurfaceModel
  let session: WidgetSurfaceSession

  var body: some View {
    let row = HStack(alignment: .center, spacing: 12) {
      // The lead's 28 pt mark column, so every title in the card starts on one edge.
      WidgetSessionMark(model: model, session: session, slot: 24, inkOnLeadingEdge: true)
        .frame(width: 28, alignment: .leading)
      VStack(alignment: .leading, spacing: 1) {
        Text(session.title ?? "")
          .font(ActivityType.rowTitle)
          .foregroundStyle(model.palette.primary)
          .lineLimit(1)
        WidgetStateLine(model: model, session: session)
        if let progress = session.item?.progress {
          ActivityProgressBar(completed: progress.completed, total: progress.total, palette: model.palette)
            .padding(.top, 4)
        }
      }
      Spacer(minLength: 8)
      // Only a wait is timed in a list; working rows stay quiet.
      WidgetTrailingView(trailing: model.trailing(session, timedPhases: [.needsYou]))
    }
    .accessibilityElement(children: .combine)
    .accessibilityLabel(model.accessibilitySummary(session))

    if model.itemTarget(session) != nil {
      WidgetItemPress(model: model, session: session) { row }
    } else if let url = model.url(session) {
      Link(destination: url) { row }
    } else {
      row
    }
  }
}

/// An item opens itself through its opaque token (iOS 17 interactive widgets); a Session, or an older system,
/// keeps the widget's own link.
struct WidgetItemPress<Content: View>: View {
  let model: WidgetSurfaceModel
  let session: WidgetSurfaceSession
  @ViewBuilder let content: () -> Content

  var body: some View {
    if #available(iOS 17.0, *), let target = model.itemTarget(session) {
      Button(intent: LiveActivityOpenAppUserInteraction(source: model.source, target: target)) {
        content().contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel(model.accessibilitySummary(session))
    } else {
      content()
    }
  }
}

/// A needs-you item's one primary action, at the island's button: filled ink, opens the exact item.
struct WidgetItemActionButton: View {
  let model: WidgetSurfaceModel
  let label: String
  let target: String

  var body: some View {
    if #available(iOS 17.0, *) {
      Button(intent: LiveActivityOpenAppUserInteraction(source: model.source, target: target)) {
        Text(label)
          .font(ActivityType.button)
          .foregroundStyle(model.fullColor ? ActivityInk.onPrimary : Color.primary)
          .padding(.horizontal, 14)
          .frame(height: 30)
          .background(Capsule().fill(model.fullColor ? AnyShapeStyle(ActivityInk.primaryFill) : AnyShapeStyle(Color.primary.opacity(0.2))))
      }
      .buttonStyle(.plain)
      .widgetAccentable()
    }
  }
}

/// The small family's row: mark and two short lines, no time.
struct WidgetCompactRow: View {
  let model: WidgetSurfaceModel
  let session: WidgetSurfaceSession

  var body: some View {
    HStack(alignment: .center, spacing: 8) {
      WidgetSessionMark(model: model, session: session, slot: 20)
      VStack(alignment: .leading, spacing: 0) {
        Text(session.title ?? "")
          .font(ActivityType.smallTitle)
          .foregroundStyle(model.palette.primary)
          .lineLimit(1)
        WidgetStateLine(model: model, session: session, showsContext: false, font: ActivityType.smallLine)
      }
    }
    .accessibilityElement(children: .combine)
    .accessibilityLabel(model.accessibilitySummary(session))
  }
}

/// Who else needs you: up to three marks and the count beyond them, like the notch's rest stack.
struct WidgetOverflowStack: View {
  let model: WidgetSurfaceModel
  let sessions: [WidgetSurfaceSession]

  var body: some View {
    let shown = Array(sessions.prefix(3))
    HStack(spacing: 8) {
      // Marks stand on their own with no tile, so they sit side by side rather than overlap.
      HStack(spacing: 4) {
        ForEach(shown) { session in
          WidgetSessionMark(model: model, session: session, slot: 20)
        }
      }
      if sessions.count > shown.count {
        Text("+\(sessions.count - shown.count)")
          .font(ActivityType.stateLine)
          .monospacedDigit()
          .foregroundStyle(model.palette.secondary)
      }
      Spacer(minLength: 0)
    }
    // Bare marks have no words of their own, so the stack names whose Sessions they are.
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(sessions.compactMap(\.title).joined(separator: ", "))
  }
}

struct WidgetTrailingView: View {
  let trailing: WidgetTrailing

  var body: some View {
    switch trailing {
    case let .timer(start, end, color, accent):
      Text(timerInterval: start...end, countsDown: false)
        .font(ActivityType.timer)
        .monospacedDigit()
        .foregroundStyle(color)
        .multilineTextAlignment(.trailing)
        .lineLimit(1)
        .minimumScaleFactor(0.7)
        // A timer's text is greedy, so the slot is a fixed, trailing-aligned width.
        .frame(width: 56, alignment: .trailing)
        .widgetAccentable(accent)
    case let .glyph(symbol, color, label):
      Image(systemName: symbol)
        .font(ActivityType.glyph)
        .symbolRenderingMode(.monochrome)
        .foregroundStyle(color)
        .accessibilityLabel(label)
    case .none:
      EmptyView()
    }
  }
}

/// Nothing to show: the planet, the calm line, and how much is running. Opens the Inbox.
struct WidgetEmptyView: View {
  let model: WidgetSurfaceModel
  let family: WidgetFamily

  private var line: String { model.snapshot.labels?.emptyLine ?? model.snapshot.labels?.emptyTitle ?? "" }

  var body: some View {
    switch family {
    case .accessoryCircular:
      ZStack {
        AccessoryWidgetBackground()
        ActivityMark(identity: nil, slot: 28, showsDot: false, ring: .clear, fullColor: false)
      }
    case .accessoryInline:
      Text(line)
    case .accessoryRectangular:
      HStack(spacing: 8) {
        ActivityMark(identity: nil, slot: 20, showsDot: false, ring: .clear, fullColor: false)
        Text(line).font(ActivityType.rowTitle).lineLimit(2)
        Spacer(minLength: 0)
      }
    default:
      VStack(alignment: .leading, spacing: 0) {
        ActivityMark(identity: nil, slot: family == .systemLarge ? 44 : 28, showsDot: false, ring: ActivityInk.planeSolid, dimmed: model.isStale, fullColor: model.fullColor)
        Spacer(minLength: 8)
        Text(line)
          .font(ActivityType.title)
          .foregroundStyle(model.palette.primary)
          .lineLimit(2)
        if model.runningCount > 0, let running = model.snapshot.labels?.runningLabel {
          (Text(running).foregroundColor(model.palette.secondary)
            + Text("  \(model.runningCount)").foregroundColor(model.palette.secondary).monospacedDigit())
            .font(ActivityType.stateLine)
            .lineLimit(1)
            .padding(.top, 2)
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
  }
}

// MARK: - Lock Screen accessory families

/// Mark + title / state + wait / the ask: three monochrome lines.
struct WidgetRectangularView: View {
  let model: WidgetSurfaceModel
  let session: WidgetSurfaceSession

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 6) {
        ActivityMark(identity: session.identity, slot: 16, showsDot: model.showsDot(session), ring: .clear, dimmed: model.isStale, fullColor: false, itemGlyph: session.itemGlyph)
        Text(session.title ?? "").font(ActivityType.rowTitle).lineLimit(1)
      }
      HStack(spacing: 4) {
        let word = model.stateWord(session)
        if !word.isEmpty { Text(word).font(ActivityType.stateLine).lineLimit(1) }
        if case let .timer(start, end, _, _) = model.trailing(session, timedPhases: [.needsYou, .working]) {
          if !word.isEmpty { Text("·").font(ActivityType.stateLine) }
          Text(timerInterval: start...end, countsDown: false)
            .font(ActivityType.stateLine)
            .monospacedDigit()
            .lineLimit(1)
        }
      }
      .foregroundStyle(.secondary)
      if let reading = session.previewText, !reading.isEmpty {
        Text(ActivityReadingText.attributed(reading)).font(ActivityType.stateLine).foregroundStyle(.secondary).lineLimit(1)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .combine)
    .accessibilityLabel(model.accessibilitySummary(session))
  }
}

/// Who, with the dot when it needs you.
struct WidgetCircularView: View {
  let model: WidgetSurfaceModel
  let session: WidgetSurfaceSession

  var body: some View {
    ZStack {
      AccessoryWidgetBackground()
      ActivityMark(identity: session.identity, slot: 30, showsDot: model.showsDot(session), ring: .clear, dimmed: model.isStale, fullColor: false, itemGlyph: session.itemGlyph)
    }
    .accessibilityLabel(model.accessibilitySummary(session))
  }
}

struct WidgetInlineView: View {
  let model: WidgetSurfaceModel
  let session: WidgetSurfaceSession

  var body: some View {
    let word = model.stateWord(session)
    Text(word.isEmpty ? (session.title ?? "") : "\(word) · \(session.title ?? "")")
  }
}

// MARK: - Background

private extension View {
  /// The ink plane on the Home Screen; the system's own vibrant ground on the Lock Screen. The system
  /// removes the plane itself in accented and clear modes.
  @ViewBuilder
  func widgetSurfaceBackground(family: WidgetFamily) -> some View {
    let accessory = family == .accessoryCircular || family == .accessoryInline || family == .accessoryRectangular
    if #available(iOS 17.0, *) {
      self.containerBackground(for: .widget) { accessory ? Color.clear : ActivityInk.planeSolid }
    } else {
      self.background(accessory ? Color.clear : ActivityInk.planeSolid)
    }
  }
}
