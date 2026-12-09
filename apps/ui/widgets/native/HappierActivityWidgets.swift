// Native renderer for the Sessions widget (the gallery's Sessions kind, HappierWidgetGallery.swift).
// It draws the ActivitySurfaceSnapshot that
// `apps/ui/sources/activity/presentation/activitySurfaceSnapshot.ts` builds. The runtime hands it to
// expo-widgets `updateSnapshot` under the kind's name, expo-widgets stores it as the widget timeline, and its
// WidgetsTimelineProvider reads it back into the entry this view receives.
// The snapshot owns state, copy, privacy and routes; this file only decides how they look.
// Design basis: "Quiet forms" (.happier/design-lab/islands-lab-1130/JUDGEMENT.md §4 "Widgets", DECISIONS.md §1):
// widgets follow the system appearance, every row ends in its kind's form, and the dot, the wait and the form are
// the accent group in tinted and clear modes.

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
  /// The ask in plain words, present only while a Session needs you (contract 112ab3b9849). Optional per state, so it
  /// is a decoded `var` the decoder contract test (which pins every `let`) does not require in every row.
  var askHeadline: String? = nil
  /// The ask's buttons (Allow once / Deny), drawn on medium and large; each carries the app's opaque token.
  var actions: [HomeWidgetSnapshot.Action]? = nil

  var id: String { sessionId }
  var itemGlyph: ActivityItemGlyph? { ActivityItemGlyph(item?.glyph) }
  var phase: ActivityPhase { work?.phase ?? .idle }
  var context: String? { contextLine ?? subtitle }
}

struct WidgetItemProgress: Decodable, Hashable {
  let completed: Int
  let total: Int
}

/// What an item's row adds to the Session anatomy: its kind's glyph, its opaque open token and its form.
struct WidgetRowItem: Decodable, Hashable {
  let glyph: String?
  let target: String?
  let progress: WidgetItemProgress?
  /// The one action's words on a needs-you item ("Review step").
  let openLabel: String?
  var form: ActivityForm? = nil

  private enum CodingKeys: String, CodingKey { case glyph, target, progress, openLabel }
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
  // The form's facts (contract 112ab3b9849). Each kind carries only its own, so they are decoded `var`s the decoder
  // contract test (which pins every `let`) does not require on every item.
  var kind: String? = nil
  var workflow: ActivityWorkflowFacts? = nil
  var review: ActivityReviewFacts? = nil
  var triage: ActivityTriageFacts? = nil
  var executionRun: ActivityExecutionRunFacts? = nil
  var askHeadline: String? = nil

  var row: WidgetSurfaceSession {
    // Under status only the snapshot's title is the state word; the kind names the row instead, as on the island.
    let kindTitle = ActivityItemGlyph(glyph)?.name
    let titleIsState = (title ?? "").isEmpty || title?.caseInsensitiveCompare(workStatus?.word ?? "") == .orderedSame
    let work = ActivityWork(bucket: workStatus?.bucket, tone: workStatus?.tone)
    let shownProgress = progressLabel == nil ? nil : progress
    let form = ActivityForm.resolve(
      kind: kind, glyph: ActivityItemGlyph(glyph), phase: work.phase, workflow: workflow, review: review, triage: triage,
      executionRun: executionRun, progress: shownProgress
    )
    // The form says how far a Run is; its words would only repeat it.
    let context = form?.words == nil ? (progressLabel ?? subtitle) : subtitle
    return WidgetSurfaceSession(
      sessionId: key,
      title: titleIsState ? kindTitle ?? title : title,
      subtitle: nil,
      contextLine: context,
      previewText: nil,
      statusText: workStatus?.word,
      statusLabelKey: nil,
      route: nil,
      work: work,
      identity: nil,
      sinceMs: nil,
      item: WidgetRowItem(glyph: glyph, target: interactionTarget, progress: shownProgress, openLabel: openLabel, form: form),
      askHeadline: askHeadline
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

  private static let jsonDecoder = JSONDecoder()

  static func decode(_ props: [String: Any]?) -> WidgetSurfaceSnapshot {
    guard let props, JSONSerialization.isValidJSONObject(props),
          let data = try? JSONSerialization.data(withJSONObject: props),
          let snapshot = try? jsonDecoder.decode(WidgetSurfaceSnapshot.self, from: data) else { return .empty }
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
  /// Sessions and items as one list, in the selection's order: each item stands before the first Session
  /// that did not read before it. Materialized once so view bodies do not rebuild rows or forms per read.
  let sessions: [WidgetSurfaceSession]
  let primary: WidgetSurfaceSession?
  /// The rows after the primary, in the list's order.
  let others: [WidgetSurfaceSession]
  let isStale: Bool
  /// Times are bounded by staleAt, so a frozen widget stops counting on its own.
  private let timerEnd: Date
  let staleLabel: String?
  let needsYouCount: Int

  init(snapshot: WidgetSurfaceSnapshot, date: Date, fullColor: Bool, source: String) {
    self.snapshot = snapshot
    self.date = date
    self.fullColor = fullColor
    self.source = source
    palette = fullColor ? .system : .monochrome

    let sessionRows = snapshot.sessions ?? []
    let items = snapshot.items ?? []
    let merged: [WidgetSurfaceSession]
    if items.isEmpty {
      merged = sessionRows
    } else {
      var rows: [WidgetSurfaceSession] = []
      rows.reserveCapacity(sessionRows.count + items.count)
      var pending = items[...]
      for (index, session) in sessionRows.enumerated() {
        while let next = pending.first, (next.sessionsBefore ?? 0) <= index {
          rows.append(next.row)
          pending = pending.dropFirst()
        }
        rows.append(session)
      }
      rows.append(contentsOf: pending.map(\.row))
      merged = rows
    }
    sessions = merged

    let lead = snapshot.primaryItem?.row ?? snapshot.primary ?? merged.first
    primary = lead
    if let leadId = lead?.sessionId {
      others = merged.filter { $0.sessionId != leadId }
    } else {
      others = merged
    }

    if let staleAt = snapshot.staleAt {
      let staleDate = Date(timeIntervalSince1970: staleAt / 1000)
      isStale = date >= staleDate
      timerEnd = staleDate
    } else {
      isStale = false
      timerEnd = date.addingTimeInterval(8 * 3600)
    }
    staleLabel = isStale ? snapshot.labels?.staleLabel.map(liveActivityString) : nil
    needsYouCount = snapshot.summaryCounts?.attentionCount ?? merged.filter { $0.phase == .needsYou }.count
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

  func stateColor(_ session: WidgetSurfaceSession) -> Color {
    isStale ? palette.secondary : palette.stateColor(for: session.phase)
  }

  /// The signature column: every row ends in its kind's form (a Workflow's ring, a Review's seal, a Triage count, a
  /// background run's clock); a Session ends in its time, amber while it waits on the person; settled ones one glyph.
  func measure(_ session: WidgetSurfaceSession) -> ActivityMeasure {
    if let form = session.item?.form {
      switch form {
      case let .rail(rail): return .ring(rail)
      case let .seal(seal): return .seal(seal)
      case let .queue(queue): return .queue(queue)
      case .orbit: break
      }
    }
    if let glyph = palette.glyph(for: session.phase) {
      return .glyph(symbol: glyph.symbol, color: glyph.color, label: stateWord(session))
    }
    guard session.phase == .needsYou || session.phase == .working, let sinceMs = session.sinceMs else { return .none }
    let start = min(Date(timeIntervalSince1970: sinceMs / 1000), timerEnd)
    let color = session.phase == .needsYou && !isStale ? palette.attention : palette.secondary
    return .timer(start: start, end: timerEnd, color: color, paused: nil)
  }

  /// The question leads when the owner sends one; otherwise the work's name.
  func title(_ session: WidgetSurfaceSession) -> String {
    if session.phase == .needsYou, let ask = session.askHeadline, !ask.isEmpty { return ask }
    return session.title ?? ""
  }

  /// Above an ask, the work's name steps down to a whisper.
  func whisper(_ session: WidgetSurfaceSession) -> String? {
    let ask = title(session), name = session.title ?? ""
    guard ask != name else { return nil }
    // An ask that already names the work does not repeat it; the form's words still say how much.
    return activitySentence([ask.localizedCaseInsensitiveContains(name) ? "" : name, session.item?.form?.words ?? ""])
  }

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
    [whisper(session) ?? "", title(session), stateWord(session), session.item?.form?.words ?? "", session.context ?? ""]
      .filter { !$0.isEmpty }.joined(separator: ", ")
  }
}

// MARK: - Entry view (the Sessions gallery kind, HappierWidgetGallery.swift)

/// The Sessions kind: Session attention with the ask leading, or one chosen Session's pin.
struct HappierSessionsKindView: View {
  let entry: SessionsWidgetEntry
  @Environment(\.widgetFamily) private var family
  @Environment(\.widgetRenderingMode) private var renderingMode
  @Environment(\.showsWidgetContainerBackground) private var showsBackground

  var body: some View {
    if let pinned = entry.pinned {
      let fullColor = renderingMode == .fullColor
      let context = HomeTileContext(family: family, palette: fullColor ? .system : .monochrome, fullColor: fullColor,
                                    showsBackground: showsBackground, now: entry.date)
      HomeTileContent(kind: .sessions, content: pinned, context: context)
        .homeTileBackground(context)
    } else {
      let model = WidgetSurfaceModel(
        snapshot: entry.decodedSnapshot ?? WidgetSurfaceSnapshot.decode(entry.activity?.props),
        date: entry.date,
        fullColor: renderingMode == .fullColor,
        source: HomeWidgetKind.sessions.widgetKind
      )
      HappierFocusWidgetBody(model: model, family: family)
        .widgetSurfaceBackground(family: family, palette: model.palette)
    }
  }
}

// MARK: - Happier Focus: the one thing that matters now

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

  /// One kind in its form: who on top, the form as the hero (the wait, the ring, the seal, the count), then what.
  private func focusSmall(_ session: WidgetSurfaceSession) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      WidgetSessionMark(model: model, session: session, slot: 28, inkOnLeadingEdge: true)
      Spacer(minLength: 6)
      WidgetHeroMeasure(model: model, session: session)
      // The ask keeps its words: when it needs a third line, the line under it gives way.
      ViewThatFits(in: .vertical) {
        VStack(alignment: .leading, spacing: 1) {
          smallTitle(session).fixedSize(horizontal: false, vertical: true)
          WidgetStateLine(model: model, session: session, showsContext: model.whisper(session) == nil, usesWhisper: true)
        }
        smallTitle(session).lineLimit(3)
      }
      .padding(.top, 4)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .accessibilityElement(children: .combine)
    .accessibilityLabel(model.accessibilitySummary(session))
  }

  private func smallTitle(_ session: WidgetSurfaceSession) -> some View {
    Text(model.title(session))
      .font(ActivityType.title)
      .foregroundStyle(model.palette.primary)
  }

  /// Medium and large: the banner grid. Header, the ask or latest line (or the form's full drawing and the item's
  /// one action), then the others as rows that end in their forms.
  private func focusWide(_ session: WidgetSurfaceSession) -> some View {
    let isLarge = family == .systemLarge || family == .systemExtraLarge
    let reading = session.previewText.flatMap { $0.isEmpty ? nil : $0 }
    let action = model.itemTarget(session) != nil && session.phase == .needsYou ? session.item?.openLabel : nil
    let hasForm = WidgetFormLine.hasContent(session, model: model)
    // The ask's own buttons when the snapshot carries them (Allow once / Deny); otherwise one line opens it.
    let buttons = (session.actions ?? []).filter { HomeActionRow.label($0.kind) != nil }
    let answerURL = buttons.isEmpty && session.item == nil && session.phase == .needsYou && !model.isStale ? model.url(session) : nil
    // Medium has room under the header for two rows, or one beside a reading line, a form, an action or the buttons.
    // Large fills its height: five rows over the footer, four under a reading line, a form, an action or the answer
    // line, three under the buttons.
    let rowSlots = isLarge
      ? (!buttons.isEmpty ? 3 : reading != nil || action != nil || hasForm || answerURL != nil ? 4 : 5)
      : (reading != nil || action != nil || hasForm || !buttons.isEmpty ? 1 : 2)
    var rows = Array(model.others.prefix(rowSlots))
    // Who else needs you and has no row: their marks, as the island's shelf. On medium the line takes the last
    // row's place.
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
              .padding(.leading, 40)
              .padding(.top, 8)
          }
          if hasForm, action == nil {
            WidgetFormLine(model: model, session: session)
              .padding(.leading, 40)
              .padding(.top, 10)
          }
        }
      }
      if !buttons.isEmpty {
        HomeActionRow(actions: buttons, source: model.source, palette: model.palette)
          .padding(.leading, 40)
          .padding(.top, 10)
      } else if isLarge, let answerURL {
        // The Home Screen is in use, so the line says "Open to answer", as the island does.
        Link(destination: answerURL) { ActivityAnswerLabel(locked: false, palette: model.palette) }
          .padding(.leading, 40)
          .padding(.top, 8)
      } else if let action, let target = model.itemTarget(session) {
        HStack(spacing: 14) {
          if hasForm { WidgetFormLine(model: model, session: session, showsNames: false) }
          Spacer(minLength: 0)
          WidgetItemActionButton(model: model, label: action, target: target)
        }
        .padding(.leading, 40)
        .padding(.top, 8)
      }
      if !rows.isEmpty {
        VStack(alignment: .leading, spacing: 10) {
          ForEach(rows) { other in WidgetSessionRow(model: model, session: other) }
        }
        .padding(.top, isLarge ? 18 : 14)
      }
      if !rest.isEmpty {
        WidgetOverflowStack(model: model, sessions: rest)
          .padding(.top, isLarge ? 16 : 12)
      }
      Spacer(minLength: 0)
      // Large stands on a footer, so a short list never leaves the lower half empty and unexplained.
      if isLarge, let footer = largeFooter {
        Text(footer)
          .font(ActivityType.smallLine)
          .monospacedDigit()
          .foregroundStyle(model.palette.tertiary)
          .lineLimit(1)
          .padding(.top, 10)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }

  /// "Needs you 2 · Working 3", or the stale label once the snapshot is out of date.
  private var largeFooter: String? {
    if let stale = model.staleLabel { return stale }
    let labels = model.snapshot.labels
    let needs = model.needsYouCount > 0 ? labels?.attentionLabel.map { "\($0) \(model.needsYouCount)" } : nil
    let running = model.runningCount > 0 ? labels?.runningLabel.map { "\($0) \(model.runningCount)" } : nil
    let line = activitySentence([needs ?? "", running ?? ""])
    return line.isEmpty ? nil : line
  }
}

// MARK: - Shared pieces

struct WidgetSessionMark: View {
  let model: WidgetSurfaceModel
  let session: WidgetSurfaceSession
  let slot: CGFloat
  var inkOnLeadingEdge: Bool = false

  private var orbit: ActivityOrbit? { if case let .orbit(orbit) = session.item?.form { return orbit } else { return nil } }

  var body: some View {
    ActivityMark(
      identity: session.identity,
      slot: slot,
      showsDot: model.showsDot(session),
      ring: model.palette.plane,
      dimmed: model.isStale,
      fullColor: model.fullColor,
      itemGlyph: session.itemGlyph,
      inkOnLeadingEdge: inkOnLeadingEdge,
      orbit: orbit,
      palette: model.palette
    )
  }
}

/// The small widget's hero: the form at full size. A Session's wait (amber) or elapsed time, a Workflow's ring with its
/// step, a Review's seal, a Triage count beside its receding bars.
struct WidgetHeroMeasure: View {
  let model: WidgetSurfaceModel
  let session: WidgetSurfaceSession

  var body: some View {
    switch model.measure(session) {
    case let .ring(rail):
      HStack(spacing: 8) {
        ActivitySegmentedRing(rail: rail, size: 34, lineWidth: 3.5, palette: model.palette).widgetAccentable()
        ActivityMeasureView(measure: .fraction(rail), font: ActivityType.heroMeasure, slot: 70, palette: model.palette, alignment: .leading)
      }
    case let .seal(seal):
      HStack(spacing: 8) {
        ActivitySealView(seal: seal, size: 30, palette: model.palette).widgetAccentable()
        if !seal.tally.isEmpty { ActivityTallyView(seal: seal, height: 16, palette: model.palette) }
      }
    case let .queue(queue):
      HStack(alignment: .firstTextBaseline, spacing: 8) {
        if let count = queue.countLabel {
          Text(count)
            .font(ActivityType.heroMeasure)
            .monospacedDigit()
            .foregroundStyle(model.palette.primary)
        }
        ActivityQueueBars(width: queue.countLabel == nil ? 26 : 18, palette: model.palette)
      }
      .widgetAccentable()
    case .none:
      EmptyView()
    case let measure:
      ActivityMeasureView(measure: measure, font: ActivityType.heroMeasure, slot: 120, minimumScale: 0.6, palette: model.palette, alignment: .leading)
    }
  }
}

/// The item's full form under its header: the named rail, the review's tally, the queue's tail, the branch.
struct WidgetFormLine: View {
  let model: WidgetSurfaceModel
  let session: WidgetSurfaceSession
  var showsNames: Bool = true

  var body: some View {
    switch session.item?.form {
    case let .rail(rail): ActivityRailView(rail: rail, showsNames: showsNames, palette: model.palette)
    case let .seal(seal) where model.whisper(session) == nil:
      // The seal stands in the measure column; its findings are said once, in words (an ask's whisper says them).
      if let words = seal.words {
        Text(words).font(ActivityType.stateLine).foregroundStyle(model.palette.secondary).lineLimit(1)
      }
    case let .queue(queue) where !queue.tail.isEmpty: ActivityQueueTail(queue: queue, palette: model.palette)
    case let .orbit(orbit): ActivityBranchView(orbit: orbit, palette: model.palette)
    default: EmptyView()
    }
  }

  static func hasContent(_ session: WidgetSurfaceSession, model: WidgetSurfaceModel) -> Bool {
    switch session.item?.form {
    case .rail, .orbit: return true
    case let .seal(seal): return seal.words != nil && model.whisper(session) == nil
    case let .queue(queue): return !queue.tail.isEmpty
    case nil: return false
    }
  }
}

struct WidgetStateLine: View {
  let model: WidgetSurfaceModel
  let session: WidgetSurfaceSession
  var showsContext: Bool = true
  var font: Font = ActivityType.stateLine
  /// Where the ask is the title (the small widget), the work's name steps down to this line.
  var usesWhisper: Bool = false

  private var whisper: String? { usesWhisper ? model.whisper(session) : nil }

  var body: some View {
    let whisperText = whisper
    let wordText = whisperText == nil ? model.stateWord(session) : ""
    let hasContext = showsContext && !(session.context ?? "").isEmpty
    if !wordText.isEmpty || hasContext || whisperText != nil {
      if whisperText == nil, hasContext, !wordText.isEmpty {
        // The suffix ("· Approve the deploy?") drops whole when it does not fit, rather than cutting the line mid-word.
        ViewThatFits(in: .horizontal) {
          line(whisperText: nil, wordText: wordText, withContext: true).font(font).lineLimit(1).fixedSize(horizontal: true, vertical: false)
          line(whisperText: nil, wordText: wordText, withContext: false).font(font).lineLimit(1)
        }
      } else {
        line(whisperText: whisperText, wordText: wordText, withContext: showsContext).font(font).lineLimit(1)
      }
    }
  }

  private func line(whisperText: String?, wordText: String, withContext: Bool) -> Text {
    // Under an ask the work's name is the line; the state word would repeat the dot.
    if let whisperText { return Text(whisperText).foregroundColor(model.palette.secondary) }
    let word = Text(wordText).foregroundColor(model.stateColor(session))
    guard withContext, let context = session.context, !context.isEmpty else { return word }
    if wordText.isEmpty { return Text(context).foregroundColor(model.palette.secondary) }
    return word + Text(" · \(context)").foregroundColor(model.palette.secondary)
  }
}

/// Mark, title over state line, the measure: the banner's header row.
struct WidgetHeaderRow: View {
  let model: WidgetSurfaceModel
  let session: WidgetSurfaceSession
  let slot: CGFloat

  var body: some View {
    let whisperText = model.whisper(session)
    let sessionMeasure = model.measure(session)
    HStack(alignment: .top, spacing: 12) {
      WidgetSessionMark(model: model, session: session, slot: slot, inkOnLeadingEdge: true)
      VStack(alignment: .leading, spacing: 2) {
        if let whisperText {
          Text(whisperText).font(ActivityType.whisper).foregroundStyle(model.palette.secondary).lineLimit(1)
        }
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          Text(model.title(session))
            .font(ActivityType.title)
            .foregroundStyle(model.palette.primary)
            .lineLimit(whisperText == nil ? 1 : 2)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
          ActivityMeasureView(measure: sessionMeasure, font: ActivityType.timer, slot: 56, minimumScale: 0.7, formSize: 18, palette: model.palette)
            .alignmentGuide(.firstTextBaseline) { sessionMeasure.isTimer ? $0[.firstTextBaseline] : $0[VerticalAlignment.center] + 4 }
        }
        if whisperText == nil { WidgetStateLine(model: model, session: session) }
      }
    }
    .accessibilityElement(children: .combine)
    .accessibilityLabel(model.accessibilitySummary(session))
  }
}

/// One row in a list: a link to it, with the same mark and words as everywhere else, ending in its form.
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
      }
      Spacer(minLength: 8)
      ActivityMeasureView(measure: model.measure(session), font: ActivityType.timer, slot: 56, minimumScale: 0.7, formSize: 17, palette: model.palette)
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

/// A needs-you item's one primary action, at the island's button: the one filled pill, opens the exact item. It is
/// part of the accent group in tinted and clear modes.
struct WidgetItemActionButton: View {
  let model: WidgetSurfaceModel
  let label: String
  let target: String

  var body: some View {
    if #available(iOS 17.0, *) {
      Button(intent: LiveActivityOpenAppUserInteraction(source: model.source, target: target)) {
        Text(label)
          .font(ActivityType.button)
          .foregroundStyle(model.palette.onPrimary)
          .padding(.horizontal, 14)
          .frame(height: 30)
          .background(Capsule().fill(model.palette.primaryFill))
      }
      .buttonStyle(.plain)
      .widgetAccentable()
    }
  }
}

/// The small family's row: mark and two short lines, ending in its form.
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
      Spacer(minLength: 0)
      let sessionMeasure = model.measure(session)
      if !sessionMeasure.isTimer {
        ActivityMeasureView(measure: sessionMeasure, font: ActivityType.smallTitle, slot: 30, formSize: 14, palette: model.palette)
      }
    }
    .accessibilityElement(children: .combine)
    .accessibilityLabel(model.accessibilitySummary(session))
  }
}

/// Who else needs you: up to three marks and the count beyond them, like the island's shelf.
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
        ActivityMark(identity: nil, slot: family == .systemLarge ? 44 : 28, showsDot: false, ring: model.palette.plane, dimmed: model.isStale, fullColor: model.fullColor, palette: model.palette)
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

/// Mark + title / state + wait, or a Workflow's rail: three monochrome lines.
struct WidgetRectangularView: View {
  let model: WidgetSurfaceModel
  let session: WidgetSurfaceSession

  var body: some View {
    VStack(alignment: .leading, spacing: 1) {
      HStack(spacing: 6) {
        WidgetSessionMark(model: model, session: session, slot: 16)
        Text(model.title(session)).font(ActivityType.rowTitle).lineLimit(1)
      }
      HStack(spacing: 4) {
        let word = model.stateWord(session)
        if !word.isEmpty { Text(word).font(ActivityType.stateLine).lineLimit(1) }
        if case let .timer(start, end, _, _) = model.measure(session) {
          if !word.isEmpty { Text("·").font(ActivityType.stateLine) }
          Text(timerInterval: start...end, countsDown: false)
            .font(ActivityType.stateLine)
            .monospacedDigit()
            .lineLimit(1)
        } else if let words = session.item?.form?.words {
          if !word.isEmpty { Text("·").font(ActivityType.stateLine) }
          Text(words).font(ActivityType.stateLine).lineLimit(1)
        }
      }
      .foregroundStyle(.secondary)
      if case let .rail(rail) = session.item?.form {
        ActivityRailView(rail: rail, showsNames: false, palette: model.palette)
          .padding(.top, 3)
      } else if let reading = session.previewText, !reading.isEmpty {
        Text(ActivityReadingText.attributed(reading)).font(ActivityType.stateLine).foregroundStyle(.secondary).lineLimit(1)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .combine)
    .accessibilityLabel(model.accessibilitySummary(session))
  }
}

/// The form in a circle: a Workflow's ring with its step, a Review's seal, a Triage count, or who with the dot.
struct WidgetCircularView: View {
  let model: WidgetSurfaceModel
  let session: WidgetSurfaceSession

  var body: some View {
    ZStack {
      AccessoryWidgetBackground()
      switch session.item?.form {
      case let .rail(rail):
        ActivitySegmentedRing(rail: rail, size: 50, lineWidth: 4, showsNumber: true, palette: model.palette)
      case let .seal(seal):
        ActivitySealView(seal: seal, size: 28, palette: model.palette)
      case let .queue(queue):
        VStack(spacing: 2) {
          if let count = queue.countLabel { Text(count).font(ActivityType.heroNumber).monospacedDigit() }
          ActivityQueueBars(width: queue.countLabel == nil ? 20 : 14, palette: model.palette)
        }
      default:
        WidgetSessionMark(model: model, session: session, slot: 30)
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(model.accessibilitySummary(session))
  }
}

struct WidgetInlineView: View {
  let model: WidgetSurfaceModel
  let session: WidgetSurfaceSession

  var body: some View {
    let word = session.item?.form?.words ?? model.stateWord(session)
    Text(word.isEmpty ? (session.title ?? "") : "\(session.title ?? "") · \(word)")
  }
}

// MARK: - Background

private extension View {
  /// The system's own widget plane, light in light mode; the system removes it in accented and clear modes. The Lock
  /// Screen accessories stand on the system's vibrant ground.
  @ViewBuilder
  func widgetSurfaceBackground(family: WidgetFamily, palette: ActivityPalette) -> some View {
    let accessory = family == .accessoryCircular || family == .accessoryInline || family == .accessoryRectangular
    if #available(iOS 17.0, *) {
      self.containerBackground(for: .widget) { accessory ? Color.clear : palette.plane }
    } else {
      self.background(accessory ? Color.clear : palette.plane)
    }
  }
}
