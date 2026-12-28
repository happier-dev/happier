// The gallery's seven templates (Figure, Line, Bars, Meter, Steps, Status, List), drawn the Quiet tiles way: one grid
// for every tile (whisper line, form band, measure, stamp), charts in ink with one emphasis, the islands' node grammar,
// the question as the title, and a stamp that never lies. Chart craft from Data ink: range frames instead of axes, a
// usual band, area never under a non-zero line, the right edge at "now", missing data as a dot rather than a zero.
// Design basis: .happier/design-lab/widgets-lab-1130 (JUDGEMENT.md §3–§4, quiet-tiles and data-ink boards).
// The snapshot owner (homeWidgetData.ts) decides privacy, delta, pace and the usual range; this file only draws them.

import Charts
import SwiftUI
import WidgetKit
internal import ExpoWidgets

// MARK: - Snapshot (`projectHomeWidgetSnapshot`, v1)

struct HomeWidgetSnapshot: Decodable {
  struct Unit: Decodable { let kind: String; let code: String?; let per: String? }
  struct Window: Decodable { let start: Double; let end: Double; let label: String? }
  struct NeedsYou: Decodable { let question: String?; let since: Double }
  struct Delta: Decodable { let absolute: Double; let percent: Double? }
  struct Usual: Decodable { let low: Double; let high: Double }
  /// A button the subject offers (medium and up). `target` is an opaque token the app minted; the app owns the effect.
  struct Action: Decodable, Hashable { let kind: String; let target: String }
  struct PendingAction: Decodable { let phase: String; let fallback: String; let target: String }

  let v: Int
  let template: String
  let title: String?
  let source: String?
  let glyph: String?
  let unit: Unit?
  let window: Window?
  let asOf: Double?
  let state: String?
  let sensitive: Bool?
  let privacy: String?
  /// The pinned subject's opaque id; a snapshot whose route is another subject's is not drawn.
  let route: String?
  /// The amounts choice the snapshot was projected for.
  var showSensitive: Bool? = nil
  let needsYou: NeedsYou?
  let delta: Delta?
  let pace: Double?
  let usual: Usual?
  let data: HomeWidgetData
  var actions: [Action]? = nil
  /// Buttons are drawn only when the app says decisions may be made from this tile (include_preview and an owner).
  var decisionsAllowed: Bool? = nil
  /// "Later today": a device-local quiet period, ms since 1970, during which the subject does not ask for attention.
  var quietUntil: Double? = nil
  var pendingAction: PendingAction? = nil
  var openUrl: String? = nil

  func isQuiet(at date: Date) -> Bool { quietUntil.map { date < Date(timeIntervalSince1970: $0 / 1000) } ?? false }

  /// The app republishes pinned snapshots on this interval while it runs (homeWidgetRefreshIntervalMs).
  static let refreshInterval: TimeInterval = 30 * 60

  var asOfDate: Date? { asOf.flatMap(observationDate) }

  /// A snapshot is stale once it has missed one periodic republish: its interval, twice.
  var staleAt: Date? { asOfDate?.addingTimeInterval(2 * Self.refreshInterval) }

  func isStale(at date: Date) -> Bool {
    state == "stale" || state == "unreachable" || (staleAt.map { date >= $0 } ?? false)
  }

  var isFailing: Bool {
    switch data {
    case let .status(status): return status.status == "failed"
    case let .steps(steps): return steps.steps.contains { $0.state == "failed" }
    default: return false
    }
  }
}

enum HomeWidgetData: Decodable {
  struct Point: Decodable, Hashable { let t: Double; let v: Double? }
  struct Comparison: Decodable { let value: Double; let label: String }
  struct LineRow: Decodable { let label: String; let value: Double?; let points: [Point] }
  struct Limit: Decodable { let v: Double; let label: String }
  struct Meter: Decodable { let used: Double; let limit: Double; let start: Double; let resetAt: Double; var label: String? = nil }
  struct Step: Decodable { let name: String?; let state: String; let startedAt: Double?; let endedAt: Double? }
  struct History: Decodable { let t: Double; let state: String }
  struct Row: Decodable { let state: String; let title: String; let whisper: String?; let since: Double; let needsYou: Bool?; let share: Double? }
  struct Count: Decodable { let exact: Double?; let atLeast: Double?; let coverage: String? }

  struct Figure: Decodable { let value: Double?; let compare: Comparison?; let better: String? }
  struct Line: Decodable {
    let shape: String
    let points: [Point]?
    let compare: [Point]?
    let limits: [Limit]?
    let rows: [LineRow]?
  }
  struct Bars: Decodable { let buckets: [Point]; let partial: Bool?; let value: Double?; let compare: Comparison? }
  struct MeterData: Decodable { let meter: Meter; let rows: [Meter]? }
  struct Steps: Decodable { let steps: [Step]; let total: Double?; let fraction: Double?; let startedAt: Double? }
  struct Status: Decodable { let status: String; let detail: String?; let since: Double; let history: [History]? }
  struct List: Decodable { let count: Count; let rows: [Row]; let reachable: Int? }

  case figure(Figure)
  case line(Line)
  case bars(Bars)
  case meter(MeterData)
  case steps(Steps)
  case status(Status)
  case list(List)
  /// A template this build does not know: drawn as a Figure with no value (JUDGEMENT §4, the fallback).
  case unknown

  private enum Key: String, CodingKey { case template }

  init(from decoder: Decoder) throws {
    let template = try decoder.container(keyedBy: Key.self).decode(String.self, forKey: .template)
    switch template {
    case "figure": self = .figure(try Figure(from: decoder))
    case "line": self = .line(try Line(from: decoder))
    case "bars": self = .bars(try Bars(from: decoder))
    case "meter": self = .meter(try MeterData(from: decoder))
    case "steps": self = .steps(try Steps(from: decoder))
    case "status": self = .status(try Status(from: decoder))
    case "list": self = .list(try List(from: decoder))
    default: self = .unknown
    }
  }
}

private func date(_ ms: Double) -> Date { Date(timeIntervalSince1970: ms / 1000) }
private func observationDate(_ ms: Double) -> Date? { ms > 0 ? date(ms) : nil }
private func widgetString(_ key: String) -> String { liveActivityString("liveActivity.widget.\(key)") }
private func widgetString(_ key: String, _ args: CVarArg...) -> String {
  String(format: liveActivityString("liveActivity.widget.\(key)"), locale: .current, arguments: args)
}

// MARK: - Formatting (Happier formats; plugins never send formatted text)

enum HomeFormat {
  private static let currencySymbolLock = NSLock()
  private static var currencySymbols: [String: String] = [:]

  private static func currencySymbol(for code: String) -> String {
    let cacheKey = "\(Locale.current.identifier)|\(code)"
    currencySymbolLock.lock()
    if let cached = currencySymbols[cacheKey] {
      currencySymbolLock.unlock()
      return cached
    }
    currencySymbolLock.unlock()

    let formatter = NumberFormatter()
    formatter.numberStyle = .currency
    formatter.currencyCode = code
    let symbol = formatter.currencySymbol ?? code

    currencySymbolLock.lock()
    currencySymbols[cacheKey] = symbol
    currencySymbolLock.unlock()
    return symbol
  }

  /// `like`: a reading this value is said beside (a delta, a range end) takes the reading's precision, never finer.
  static func value(_ value: Double, unit: HomeWidgetSnapshot.Unit?, compact: Bool = false, like reading: Double? = nil) -> String {
    switch unit?.kind {
    case "currency":
      let code = unit?.code.flatMap { $0.isEmpty ? nil : $0 } ?? "USD"
      if compact, abs(value) >= 100_000 {
        // Compact currency notation needs iOS 18; the symbol before a compact number reads the same ("$12.4K").
        return currencySymbol(for: code) + number(value, compact: true)
      }
      return value.formatted(.currency(code: code).precision(.fractionLength(abs(reading ?? value) >= 100 ? 0 : 2)))
    case "duration":
      return Duration.milliseconds(Int64(value)).formatted(.units(allowed: [.hours, .minutes, .seconds], width: .narrow, maximumUnitCount: 2))
    case "bytes":
      return Int64(value).formatted(.byteCount(style: .file))
    case "percent":
      return (value / 100).formatted(.percent.precision(.fractionLength(abs(value) < 10 ? 0...1 : 0...0)))
    case "rate":
      return "\(number(value, compact: compact))/\(unit?.per ?? "s")"
    default:
      return number(value, compact: compact)
    }
  }

  /// Whole up to 100K ("12,480"); compact above it ("1.2M").
  static func number(_ value: Double, compact: Bool) -> String {
    if abs(value) >= 100_000 {
      return value.formatted(.number.notation(.compactName).precision(.significantDigits(1...3)))
    }
    return value.formatted(.number.precision(.fractionLength(value.rounded() == value ? 0...0 : 0...1)))
  }

  /// "+312", "−4.1%".
  static func signed(_ text: String, negative: Bool) -> String { (negative ? "−" : "+") + text }

  static func clock(_ date: Date) -> String { date.formatted(date: .omitted, time: .shortened) }

  /// "Thu 9:00": a moment more than a day away.
  static func dayTime(_ date: Date) -> String { date.formatted(.dateTime.weekday(.abbreviated).hour().minute()) }

  /// A reset more than a day away is said as a day and time, never as a running clock ("71:59:54").
  static func beyondADay(_ date: Date, from now: Date) -> Bool { date.timeIntervalSince(now) > 86_400 }

  /// An axis end: an hour for buckets shorter than a day, else the date.
  static func axisEnd(_ ms: Double, bucket: Double) -> String {
    let date = Date(timeIntervalSince1970: ms / 1000)
    return bucket < 86_400_000 ? clock(date) : date.formatted(.dateTime.month(.abbreviated).day())
  }

  /// "18m", "3h", "2d": a row's age, as the islands write it.
  static func age(_ since: Date, now: Date) -> String {
    let seconds = max(now.timeIntervalSince(since), 0)
    if seconds < 3600 { return "\(max(Int(seconds / 60), 1))m" }
    if seconds < 86_400 { return "\(Int(seconds / 3600))h" }
    return "\(Int(seconds / 86_400))d"
  }

}

// MARK: - The tile's frame: family, palette, privacy

struct HomeTileContext {
  let family: WidgetFamily
  let palette: ActivityPalette
  let fullColor: Bool
  /// StandBy and accented modes drop the container; StandBy draws the tile at nightstand scale on black.
  let showsBackground: Bool
  let now: Date

  var isAccessory: Bool { family == .accessoryCircular || family == .accessoryRectangular || family == .accessoryInline }
  var isSmall: Bool { family == .systemSmall }
  var isLarge: Bool { family == .systemLarge || family == .systemExtraLarge }
  /// Buttons start at medium (DECISIONS §2).
  var allowsButtons: Bool { family == .systemMedium || isLarge }
}

struct HomeWidgetView: View {
  let entry: HomeWidgetEntry
  @Environment(\.widgetFamily) private var family
  @Environment(\.widgetRenderingMode) private var renderingMode
  @Environment(\.showsWidgetContainerBackground) private var showsBackground

  var body: some View {
    let fullColor = renderingMode == .fullColor
    let context = HomeTileContext(
      family: family, palette: fullColor ? .system : .monochrome, fullColor: fullColor, showsBackground: showsBackground,
      now: entry.date
    )
    HomeTileContent(kind: entry.kind, content: entry.content, context: context)
      .homeTileBackground(context)
  }
}

struct HomeTileContent: View {
  let kind: HomeWidgetKind
  let content: HomeWidgetEntry.Content
  let context: HomeTileContext

  var body: some View {
    switch content {
    case .preview:
      HomeTile(model: .preview(kind, now: context.now), context: context)
    case let .unconfigured(hasChoices):
      HomeTile(model: hasChoices
        ? .notice(kind, title: nil, headline: widgetString("state.choose"), hint: widgetString("state.chooseHint"), now: context.now)
        : .notice(kind, title: nil, headline: widgetString("state.nothing"), hint: widgetString("state.nothingHint"), now: context.now),
        context: context)
    case let .loading(title):
      HomeTile(model: .notice(kind, title: title, headline: widgetString("state.loading"), hint: "", now: context.now), context: context)
    case let .gone(title):
      HomeTile(model: .notice(kind, title: title, headline: widgetString("state.gone"), hint: widgetString("state.goneHint"), dashed: true, now: context.now), context: context)
    case let .snapshot(snapshot):
      HomeTile(model: HomeTileModel(kind: kind, snapshot: snapshot, now: context.now), context: context)
        .widgetURL(snapshot.openUrl.flatMap(URL.init(string:)))
    }
  }
}

// MARK: - The tile model: what each band says

/// The form band's drawing.
enum HomeForm {
  case line(HomeLineChart.Model)
  case bars(HomeBarsChart.Model)
  case meter(HomeWidgetData.MeterData, paceAt: Date)
  case steps(ActivityRail, live: Date?, durations: [Double?])
  case status(state: String, history: [HomeWidgetData.History])
  case list(HomeWidgetData.List)
  case figure
  /// The faint form a notice keeps, so a broken tile still says what it is.
  case placeholder(dashed: Bool)
}

struct HomeTileModel {
  let kind: HomeWidgetKind
  let glyph: String
  /// The whisper line's words: the subject's name, or the kind's at status_only.
  let name: String
  var form: HomeForm
  /// The big reading: a number or a clock (hero sizes), or a sentence (title sizes).
  var measure: HomeMeasure
  /// Beside the measure on its baseline ("+312", "step 3 of 5", "waiting"); the first thing dropped for room.
  var qualifier: String?
  /// The honest timestamp sentence, longest first ("Daily at 2:00 · Started 9:38", "Started 9:38"): the tile draws the
  /// first that fits on one line.
  var stamps: [String]
  /// The question replaces the measure while something needs you; at status_only the kind's sentence stands in.
  var question: String?
  /// The wait, amber, while something needs you.
  var waitingSince: Date?
  var stale = false
  /// The sensitive reading and shape are hidden on a locked phone and in StandBy.
  var sensitive = false
  var failing = false
  var rows: [HomeWidgetData.Row] = []
  /// A list's count in words for the whisper line's end ("4 waiting"), only while its rows lead.
  var countWords: String?
  /// A Review queue with nothing owed: its seal is stamped.
  var settled = false
  var actions: [HomeWidgetSnapshot.Action] = []
  var source: String?
  var unit: HomeWidgetSnapshot.Unit?
  /// The Figure's reading against its usual range, for the bullet.
  var figureValue: Double?
  var usual: HomeWidgetSnapshot.Usual?

  var stamp: String { stamps.first ?? "" }

  enum HomeMeasure {
    /// A number ("12,480", "62%", "11").
    case text(String)
    /// A sentence ("Failed at Test", "Nothing owed", "No longer available"): title size, two lines, never shrunk.
    case words(String)
    case clock(since: Date)
    case countdown(to: Date)
    case none
  }
}

extension HomeTileModel {
  static func preview(_ kind: HomeWidgetKind, now: Date) -> HomeTileModel {
    HomeTileModel(kind: kind, glyph: kind.glyph, name: kind.name, form: .placeholder(dashed: false), measure: .words(kind.name),
                  qualifier: nil, stamps: [kind.summary])
  }

  static func notice(_ kind: HomeWidgetKind, title: String?, headline: String, hint: String, dashed: Bool = false, now: Date) -> HomeTileModel {
    HomeTileModel(kind: kind, glyph: kind.glyph, name: title ?? kind.name, form: .placeholder(dashed: dashed),
                  measure: .words(headline), qualifier: nil, stamps: [hint])
  }

  init(kind: HomeWidgetKind, snapshot s: HomeWidgetSnapshot, now: Date) {
    let stale = s.isStale(at: now)
    let windowLabel = s.window?.label.flatMap { $0.isEmpty ? nil : $0 }
    let clock = s.asOfDate.map(HomeFormat.clock)
    let asOfWords = clock.map { [widgetString("state.asOf", $0)] } ?? []
    let generic = stale ? asOfWords : (windowLabel.map { [activitySentence([$0, clock ?? ""])] } ?? []) + asOfWords
    self.kind = kind
    glyph = s.glyph.flatMap { $0.isEmpty ? nil : $0 } ?? kind.glyph
    name = s.title.flatMap { $0.isEmpty ? nil : $0 } ?? kind.name
    self.stale = stale
    // A plugin metric says where it comes from on the tiles wide enough to carry it.
    if kind == .metric, !stale, let source = s.source, !source.isEmpty {
      stamps = [activitySentence([source, windowLabel ?? "", clock ?? ""])] + generic
    } else {
      stamps = generic
    }
    sensitive = s.sensitive == true
    let quiet = s.isQuiet(at: now)
    actions = s.decisionsAllowed == true && !quiet ? s.actions ?? [] : []
    if s.decisionsAllowed == true, !quiet, let pending = s.pendingAction, pending.phase == "failed" {
      actions = [HomeWidgetSnapshot.Action(kind: pending.fallback, target: pending.target)]
    }
    source = s.source
    unit = s.unit
    usual = s.usual
    if let ask = s.needsYou, !quiet {
      waitingSince = observationDate(ask.since)
      question = ask.question.flatMap { $0.isEmpty ? nil : $0 }
      question = question ?? liveActivityString(kind == .reviews ? "liveActivity.hero.review"
        : kind == .triage ? "liveActivity.hero.triage" : kind == .sessions ? "liveActivity.hero.session" : "liveActivity.hero.workflow")
    }
    measure = .none
    qualifier = nil

    switch s.data {
    case let .figure(figure):
      form = .figure
      figureValue = figure.value
      measure = figure.value.map { .text(HomeFormat.value($0, unit: s.unit, compact: true)) } ?? .text("–")
      qualifier = Self.deltaWords(s, reading: figure.value, compare: figure.compare)
    case let .line(line):
      let primary = line.points ?? line.rows?.first?.points ?? []
      form = .line(HomeLineChart.Model(
        points: primary, compare: line.compare ?? [], usual: s.usual, limits: line.limits ?? [],
        window: s.window, now: now, zeroBased: line.shape == "cumulative", stale: stale
      ))
      let last = primary.last(where: { $0.v != nil })?.v ?? line.rows?.first?.value
      if let last { measure = .text(HomeFormat.value(last, unit: s.unit, compact: true)) }
      // A level line says its change as an amount ("+312"), at the reading's precision.
      qualifier = s.delta.map { HomeFormat.signed(HomeFormat.value(abs($0.absolute), unit: s.unit, compact: true, like: last), negative: $0.absolute < 0) }
    case let .bars(bars):
      form = .bars(HomeBarsChart.Model(buckets: bars.buckets, partial: bars.partial == true, stale: stale))
      let value = bars.value ?? bars.buckets.last?.v
      if let value { measure = .text(HomeFormat.value(value, unit: s.unit, compact: true)) }
      // "Claude today" already says today.
      qualifier = windowLabel.flatMap { name.localizedCaseInsensitiveContains($0) ? nil : $0 }
      // The usual range is a comparison: it never stands in for a stale stamp, and a hidden amount hides it too.
      if !stale, !sensitive, let usual = s.usual {
        let range = widgetString("usual.range", HomeFormat.value(usual.low, unit: s.unit, compact: true), HomeFormat.value(usual.high, unit: s.unit, compact: true))
        stamps = [activitySentence([range, clock ?? ""])] + stamps
      }
    case let .meter(meter):
      form = .meter(meter, paceAt: now)
      let reset = date(meter.meter.resetAt)
      let counting = reset > now && !stale
      // A clock longer than a day reads as words ("Resets Thu 9:00"), never "71:59:54".
      measure = !counting ? .text(Self.percent(meter.meter))
        : HomeFormat.beyondADay(reset, from: now) ? .words(widgetString("meter.resetsAt", HomeFormat.dayTime(reset))) : .countdown(to: reset)
      qualifier = counting ? nil : meter.meter.label
    case let .steps(steps):
      let rail = Self.rail(steps, now: now)
      let started = steps.startedAt.map(date) ?? steps.steps.compactMap(\.startedAt).min().map(date)
      let running = steps.steps.contains { $0.state == "running" }
      let allDone = !steps.steps.isEmpty && steps.steps.allSatisfy { $0.state == "done" || $0.state == "skipped" }
      form = .steps(rail, live: running && !stale ? started : nil, durations: steps.steps.map { step in
        step.startedAt.map { max((step.endedAt ?? now.timeIntervalSince1970 * 1000) - $0, 0) }
      })
      if let failed = steps.steps.first(where: { $0.state == "failed" }) {
        measure = .words(failed.name.map { widgetString("steps.failedAt", $0) } ?? liveActivityString("liveActivity.failed"))
        failing = true
      } else if let held = steps.steps.first(where: { $0.state == "waiting" }) {
        measure = .words(held.name.map { widgetString("steps.heldAt", $0) } ?? liveActivityString("liveActivity.needsYou"))
      } else if running, let started, !stale {
        measure = .clock(since: started)
        qualifier = steps.steps.first { $0.state == "running" }?.name
      } else if allDone {
        measure = .words(widgetString("steps.done"))
      } else if let last = steps.steps.last(where: { $0.state == "running" || $0.state == "done" })?.name {
        // Stale: the last step it was known to be on, receded.
        measure = .words(last)
      } else {
        measure = .words(liveActivityString("liveActivity.widget.workflow"))
      }
      qualifier = qualifier ?? rail.words
      // "Started 9:38" or "Finished 9:52", after the schedule when there is room; a question takes the step count.
      let finished = allDone ? steps.steps.compactMap(\.endedAt).max().map(date) : nil
      let timeWords = finished.map { widgetString("stamp.finished", HomeFormat.clock($0)) }
        ?? started.map { widgetString("stamp.started", HomeFormat.clock($0)) }
      if !stale, let timeWords {
        // While a question stands in for the measure, the stamp keeps the step count ("Step 4 of 5").
        stamps = question != nil
          ? [activitySentence([Self.sentenceCase(rail.words), timeWords]), Self.sentenceCase(rail.words)]
          : [activitySentence([windowLabel ?? "", timeWords]), timeWords]
      }
    case let .status(status):
      form = .status(state: status.status, history: status.history ?? [])
      measure = .words(widgetString("status.\(status.status == "ok" || status.status == "failed" || status.status == "running" || status.status == "waiting" ? status.status : "unknown")"))
      // "Healthy since 7:43" is a claim about now: a stale or unreachable tile keeps only the word, receded.
      qualifier = stale ? nil : observationDate(status.since).map { widgetString("since", HomeFormat.clock($0)) }
      failing = status.status == "failed"
      if let detail = status.detail, !detail.isEmpty, !stale {
        stamps = [activitySentence([detail, clock ?? ""])] + stamps
      }
    case let .list(list) where list.count.exact == 1 && list.rows.count == 1 && list.reachable == nil:
      // One record (a pinned Session): it reads as that record, its state node in the band, not as "1".
      let row = list.rows[0]
      form = .status(state: row.state, history: [])
      measure = .words(row.title.isEmpty ? widgetString("status.\(["ok", "failed", "running", "waiting"].contains(row.state) ? row.state : "unknown")") : row.title)
      qualifier = s.needsYou == nil ? row.whisper : nil
      failing = row.state == "failed"
    case let .list(list):
      form = .list(list)
      let exact = list.count.exact.map { Int($0) }
      let count = exact ?? Int(list.count.atLeast ?? Double(list.rows.count))
      let countLabel = exact == nil && list.count.atLeast != nil ? "\(count)+" : "\(count)"
      rows = list.rows.filter { !$0.title.isEmpty }
      if count == 0, s.state == "ok" || s.state == "empty" {
        // A queue with nothing owed is settled, not broken.
        measure = .words(widgetString(kind == .reviews ? "list.nothingOwed" : "list.nothingAssigned"))
        settled = kind == .reviews
        rows = rows.filter { $0.needsYou != true }
        if kind == .reviews, let last = rows.filter({ $0.state == "ok" }).compactMap({ observationDate($0.since) }).max(), !stale {
          stamps = [widgetString("list.lastVerdict", HomeFormat.clock(last))] + stamps
        }
      } else if kind == .status {
        // A fleet: how many answer, of how many.
        if let reachable = list.reachable ?? (exact == list.rows.count
          ? list.rows.filter { $0.state == "ok" || $0.state == "running" }.count : nil) {
          let words = widgetString("list.reachable", Int64(reachable), Int64(count))
          measure = .words(words)
          countWords = words
        } else {
          measure = .text(countLabel)
        }
      } else {
        measure = .text(countLabel)
        qualifier = list.count.coverage ?? widgetString("list.waiting")
        countWords = widgetString("list.waitingCount", countLabel)
        // A partial count says what it could not reach, wherever the qualifier gives way.
        if let coverage = list.count.coverage, !coverage.isEmpty { stamps = stamps.map { activitySentence([coverage, $0]) } + stamps }
      }
    case .unknown:
      form = .figure
      measure = .text("–")
    }

    // A tile that cannot show its subject keeps the kind's form at rest, never the last data drawn as current.
    switch s.state {
    case "deleted":
      measure = .words(widgetString("state.gone")); stamps = [widgetString("state.goneHint")]; question = nil
      form = .placeholder(dashed: true); qualifier = nil; rows = []; countWords = nil
    case "noAccess":
      measure = .words(widgetString("state.noAccess")); stamps = [s.source ?? kind.name]; question = nil
      form = .placeholder(dashed: true); qualifier = nil; rows = []; countWords = nil
    case "signedOut":
      measure = .words(widgetString("state.signedOut")); stamps = [widgetString("state.signedOutHint")]; question = nil
      form = .placeholder(dashed: false); qualifier = nil; rows = []; countWords = nil
    case "unreachable":
      stamps = [activitySentence(asOfWords + [widgetString("state.unreachable", s.source ?? kind.name)])] + asOfWords
    case "empty":
      if case .list = s.data {} else { measure = .words(widgetString("state.noData")); qualifier = nil }
    default: break
    }
    failing = !quiet && (failing || s.pendingAction?.phase == "failed")
  }

  /// "+6% vs October", "+312": direction in words and sign, never in colour, at the reading's own precision.
  private static func deltaWords(_ s: HomeWidgetSnapshot, reading: Double?, compare: HomeWidgetData.Comparison?) -> String? {
    guard let delta = s.delta else { return nil }
    let amount = delta.percent.map { HomeFormat.signed((abs($0) / 100).formatted(.percent.precision(.fractionLength(0...1))), negative: $0 < 0) }
      ?? HomeFormat.signed(HomeFormat.value(abs(delta.absolute), unit: s.unit, compact: true, like: reading), negative: delta.absolute < 0)
    guard let label = compare?.label, !label.isEmpty else { return amount }
    return "\(amount) \(widgetString("vs", label))"
  }

  private static func percent(_ meter: HomeWidgetData.Meter) -> String {
    guard meter.limit > 0 else { return "–" }
    return (meter.used / meter.limit).formatted(.percent.precision(.fractionLength(0)))
  }

  /// "step 4 of 5" as a stamp's first word.
  private static func sentenceCase(_ words: String) -> String {
    words.prefix(1).uppercased() + words.dropFirst()
  }

  /// The islands' rail, with step lengths proportional to their durations when the Run reports them.
  static func rail(_ steps: HomeWidgetData.Steps, now: Date) -> ActivityRail {
    let states: [ActivityNodeState] = steps.steps.map {
      switch $0.state {
      case "done", "skipped": return .done
      case "running": return .current
      case "waiting": return .held
      case "failed": return .failed
      default: return .ahead
      }
    }
    let position = (states.firstIndex { $0 == .current || $0 == .held || $0 == .failed } ?? states.count - 1) + 1
    let durations: [Double?] = steps.steps.map { step in
      guard let start = step.startedAt else { return nil }
      return max((step.endedAt ?? now.timeIntervalSince1970 * 1000) - start, 0)
    }
    let known = durations.compactMap { $0 }
    let mean = known.isEmpty ? nil : known.reduce(0, +) / Double(known.count)
    let weights = mean.map { mean in durations.map { $0 ?? mean } }
    return ActivityRail(states: states, names: steps.steps.map(\.name), position: max(position, 1), weights: weights)
  }
}

// MARK: - The tile

struct HomeTile: View {
  let model: HomeTileModel
  let context: HomeTileContext

  private var p: ActivityPalette { context.palette }

  var body: some View {
    switch context.family {
    case .accessoryCircular: HomeCircular(model: model, context: context)
    case .accessoryRectangular: HomeRectangular(model: model, context: context)
    case .accessoryInline: HomeInline(model: model, context: context)
    case .systemSmall: small
    case .systemMedium: medium
    default: large
    }
  }

  // Small: whisper · form band · measure · stamp (the Quiet grid). A question takes the measure's place.
  private var small: some View {
    VStack(alignment: .leading, spacing: 0) {
      HomeWhisper(model: model, context: context)
      Spacer(minLength: 8)
      if model.question == nil || isCompactForm {
        form(.band).frame(height: formHeight)
        Spacer(minLength: 8)
      }
      if let question = model.question {
        Text(question)
          .font(ActivityType.title)
          .foregroundStyle(p.primary)
          .lineLimit(isCompactForm ? 3 : 4)
          .fixedSize(horizontal: false, vertical: true)
      } else {
        HomeMeasureLine(model: model, context: context, font: measureFont, lines: 2)
      }
      HomeStamp(model: model, context: context)
        .padding(.top, 3)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .padding(16)
    .accessibilityElement(children: .combine)
  }

  // Medium: the whisper across the tile; then the small tile's reading on the left and the form on the right, or, for
  // Steps, Status and meter rows, the form across the width. Lists lead with their head. The stamp or the buttons last.
  private var medium: some View {
    VStack(alignment: .leading, spacing: 0) {
      HomeWhisper(model: model, context: context, trailing: model.question == nil && !model.rows.isEmpty ? model.countWords : nil)
      if listForm {
        listBody(large: false)
      } else if isWideForm {
        Spacer(minLength: 6)
        if let question = model.question {
          Text(question).font(ActivityType.title).foregroundStyle(p.primary).lineLimit(2)
            .fixedSize(horizontal: false, vertical: true).padding(.bottom, 8)
        }
        if !(model.question != nil && model.form.isLoneNode) {
          form(.wide).frame(maxHeight: meterRows ? 64 : 44, alignment: .topLeading)
        }
        Spacer(minLength: 6)
        bottomLine
      } else {
        Spacer(minLength: 6)
        HStack(alignment: .bottom, spacing: 14) {
          VStack(alignment: .leading, spacing: 0) {
            Spacer(minLength: 0)
            if let question = model.question {
              Text(question).font(ActivityType.title).foregroundStyle(p.primary).lineLimit(3)
            } else {
              HomeMeasureLine(model: model, context: context, font: measureFont, lines: 2, stacked: true)
            }
          }
          .frame(width: 150, alignment: .bottomLeading)
          form(.side).frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        Spacer(minLength: 6)
        bottomLine
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .padding(16)
  }

  // Large: whisper, the reading (a number at hero size, a sentence at the ask's size), then the form fills every point
  // down to the stamp, so the lower half is never left empty. Lists show the rows that fit.
  private var large: some View {
    VStack(alignment: .leading, spacing: 0) {
      HomeWhisper(model: model, context: context, trailing: model.question == nil && !model.rows.isEmpty ? model.countWords : nil)
      if listForm {
        listBody(large: true)
      } else {
        if let question = model.question {
          Text(question).font(ActivityType.askTitle).foregroundStyle(p.primary).lineLimit(3)
            .fixedSize(horizontal: false, vertical: true).padding(.top, 14)
        } else {
          HomeMeasureLine(model: model, context: context, font: measureFont, lines: 3)
            .padding(.top, 14)
        }
        if model.form.isLoneNode {
          // One record's node says nothing the words above do not; the ask or the stamp and buttons take the foot.
          Spacer(minLength: 0)
        } else {
          form(.hero)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .padding(.top, 14)
        }
        bottomLine.padding(.top, 10)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .padding(16)
  }

  /// A list at medium and large: the kind's form beside the head (the question, else the first record, else the count
  /// in words), the rest of the queue receding under it as far as the tile has room, then the stamp or the buttons.
  @ViewBuilder
  private func listBody(large: Bool) -> some View {
    let headRow = model.question == nil && listCount > 0 && !model.settled ? model.rows.first : nil
    let tail = Array(model.question != nil || headRow != nil ? model.rows.dropFirst() : model.rows[...])
    let total = listCount
    HStack(alignment: .top, spacing: 10) {
      if let token = listToken(size: large ? 26 : 22) { token.padding(.top, 2) }
      VStack(alignment: .leading, spacing: 2) {
        if let question = model.question {
          Text(question).font(large ? ActivityType.askTitle : ActivityType.title).foregroundStyle(p.primary)
            .lineLimit(2).fixedSize(horizontal: false, vertical: true)
          if let whisper = model.rows.first?.whisper, !whisper.isEmpty {
            Text(whisper).font(ActivityType.stateLine).foregroundStyle(p.secondary).lineLimit(1)
          } else if model.rows.isEmpty, let count = model.countWords {
            // status_only: no records, so the count says how many.
            Text(count).font(ActivityType.stateLine).foregroundStyle(p.secondary).lineLimit(1)
          }
        } else if let headRow {
          Text(headRow.title).font(large ? ActivityType.askTitle : ActivityType.title).foregroundStyle(p.primary)
            .lineLimit(large ? 2 : 1)
          if let whisper = headRow.whisper, !whisper.isEmpty {
            Text(whisper).font(ActivityType.stateLine).foregroundStyle(p.secondary).lineLimit(1)
          }
        } else {
          HomeMeasureLine(model: model, context: context, font: measureFont, lines: 2)
        }
      }
    }
    .padding(.top, large ? 14 : 8)
    .opacity(model.stale ? 0.55 : 1)
    // The tail takes the rows that fit; what is left is counted, never clipped.
    let shown = model.rows.isEmpty ? 0 : model.rows.count - tail.count
    ViewThatFits(in: .vertical) {
      ForEach(Array(stride(from: min(tail.count, large ? 6 : 2), through: 0, by: -1)), id: \.self) { n in
        listTail(Array(tail.prefix(n)), more: model.rows.isEmpty ? 0 : max(total - shown - n, 0), large: large)
      }
    }
  }

  private func listTail(_ rows: [HomeWidgetData.Row], more: Int, large: Bool) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      VStack(alignment: .leading, spacing: large ? 10 : 4) {
        ForEach(Array(rows.enumerated()), id: \.offset) { index, row in
          // A fleet's machine keeps what it is doing on a medium tile too ("Busy · 92% CPU"): it is the row's state.
          HomeListRow(row: row, context: context, depth: index, detailed: large, inlineWhisper: !large && model.kind == .status)
        }
      }
      .padding(.top, rows.isEmpty ? 0 : large ? 14 : 8)
      .opacity(model.stale ? 0.55 : 1)
      Spacer(minLength: 6)
      if context.allowsButtons, !model.actions.isEmpty {
        HomeActionRow(actions: model.actions, source: "HappierWidget.\(model.kind.rawValue)", palette: context.palette)
      } else {
        HomeStamp(model: model, context: context, lead: moreLead(more))
      }
    }
  }

  /// "+5 more", and the queue's total beside it when the whisper's count gave its place to the wait ("+5 more · 12
  /// waiting"): the rest is counted against something.
  private func moreLead(_ more: Int) -> String? {
    guard more > 0 else { return nil }
    let words = widgetString("list.more", Int64(more))
    guard model.question != nil, let total = model.countWords else { return words }
    return activitySentence([words, total])
  }

  /// The kind's islands form at the head of a list: the seal for Reviews, the receding queue for Triage and Sessions. A
  /// fleet's rows carry their own nodes.
  private func listToken(size: CGFloat) -> AnyView? {
    switch model.kind {
    case .reviews:
      return AnyView(ActivitySealView(seal: ActivitySeal(owed: model.question != nil, findings: listCount, stamped: model.settled),
                                      size: size, palette: p).widgetAccentable())
    case .status: return nil
    default: return AnyView(ActivityQueueBars(width: size * 0.8, palette: p).widgetAccentable().frame(height: size, alignment: .center))
    }
  }

  private var listCount: Int {
    guard case let .list(list) = model.form else { return 0 }
    return Int(list.count.exact ?? list.count.atLeast ?? Double(list.rows.count))
  }

  private func form(_ size: HomeFormSize) -> some View {
    HomeFormView(form: model.form, model: model, context: context, size: size)
      .opacity(model.stale ? 0.55 : 1)
  }

  /// The stamp, or the buttons with the stamp above them.
  @ViewBuilder
  private var bottomLine: some View {
    if context.allowsButtons, !model.actions.isEmpty {
      VStack(alignment: .leading, spacing: 8) {
        if context.isLarge { HomeStamp(model: model, context: context) }
        else if isWideForm, model.question == nil {
          HomeMeasureLine(model: model, context: context, font: ActivityType.title, lines: 1)
        }
        HomeActionRow(actions: model.actions, source: "HappierWidget.\(model.kind.rawValue)", palette: context.palette)
      }
    } else if context.isLarge || meterRows || !isWideForm || model.question != nil {
      // A question already says what the state word would (one message per state).
      HomeStamp(model: model, context: context)
    } else {
      // Medium Steps and Status: the measure and the stamp share the last line; the stamp gives way first.
      HStack(alignment: .firstTextBaseline) {
        HomeMeasureLine(model: model, context: context, font: ActivityType.title, lines: 1).layoutPriority(1)
        Spacer(minLength: 8)
        HomeStamp(model: model, context: context, yields: true)
      }
    }
  }

  private var isCompactForm: Bool {
    if case .steps = model.form { return true }
    return false
  }

  private var isWideForm: Bool {
    switch model.form {
    case .steps, .status: return true
    case let .meter(meter, _): return (meter.rows?.count ?? 0) > 1
    default: return false
    }
  }

  private var listForm: Bool { if case .list = model.form { return true } else { return false } }
  private var meterRows: Bool { if case let .meter(meter, _) = model.form { return (meter.rows?.count ?? 0) > 1 } else { return false } }

  private var formHeight: CGFloat {
    switch model.form {
    case .steps: return 12
    case .meter: return 56
    default: return 44
    }
  }

  /// Sentences at title sizes, numbers and clocks at hero sizes (the Quiet tiles type scale).
  private var measureFont: Font {
    if case .words = model.measure { return context.isLarge ? ActivityType.askTitle : ActivityType.title }
    // "Resets in 1:47:55" is a phrase with a clock in it: on a small tile it takes the title size to stay on one line.
    if case .countdown = model.measure, context.isSmall { return ActivityType.title }
    switch context.family {
    case .systemSmall: return ActivityType.heroNumber
    case .systemMedium: return ActivityType.heroMeasure
    default: return ActivityType.standByMeasure
    }
  }
}

private extension HomeForm {
  /// A status with no history draws one node.
  var isLoneNode: Bool { if case let .status(_, history) = self { return history.isEmpty } else { return false } }
}

// MARK: - Bands

/// The whisper line: the glyph (with the amber dot while something needs you) and the name; the wait sits at the end.
struct HomeWhisper: View {
  let model: HomeTileModel
  let context: HomeTileContext
  var trailing: String? = nil

  var body: some View {
    let p = context.palette
    HStack(spacing: 6) {
      ZStack(alignment: .topTrailing) {
        Image(systemName: model.glyph)
          .font(.system(size: 12, weight: .semibold))
          .foregroundStyle(p.secondary)
          .frame(width: 16, height: 16)
        if model.question != nil {
          Circle()
            .fill(p.attention)
            .frame(width: 6, height: 6)
            .overlay(Circle().stroke(p.plane, lineWidth: 1.5))
            .offset(x: 3, y: -2)
            .widgetAccentable()
        }
      }
      Text(model.name)
        .font(ActivityType.whisper)
        .foregroundStyle(p.secondary)
        .lineLimit(1)
      Spacer(minLength: 4)
      if let since = model.waitingSince, !context.isSmall, !model.stale {
        HomeWait(since: since, now: context.now, font: ActivityType.timer, palette: p)
      } else if let trailing {
        Text(trailing).font(ActivityType.smallLine).foregroundStyle(p.tertiary).lineLimit(1)
      }
    }
  }
}

/// The reading and its qualifier on one baseline; the qualifier gives way before the reading truncates or shrinks. A
/// sentence takes up to `lines` lines at its own size. A sensitive reading is hidden until the phone unlocks.
struct HomeMeasureLine: View {
  let model: HomeTileModel
  let context: HomeTileContext
  let font: Font
  var lines = 1
  var stacked = false

  var body: some View {
    let p = context.palette
    HomeSensitive(sensitive: model.sensitive, context: context) {
      if stacked {
        VStack(alignment: .leading, spacing: 2) {
          reading(lines: lines)
          qualifierText
        }
      } else if model.qualifier?.isEmpty == false {
        ViewThatFits(in: .horizontal) {
          HStack(alignment: .firstTextBaseline, spacing: 6) {
            reading(lines: 1).fixedSize()
            qualifierText.fixedSize()
          }
          reading(lines: lines)
        }
      } else {
        reading(lines: lines)
      }
    } hidden: {
      Text(widgetString("state.unlock")).font(ActivityType.title).foregroundStyle(p.primary).lineLimit(1)
    }
  }

  private var ink: Color {
    let p = context.palette
    return model.failing ? p.dangerText : model.stale ? p.secondary : p.primary
  }

  @ViewBuilder
  private var qualifierText: some View {
    if let qualifier = model.qualifier, !qualifier.isEmpty {
      Text(qualifier).font(ActivityType.stateLine).foregroundStyle(context.palette.secondary).lineLimit(1)
    }
  }

  @ViewBuilder
  private func reading(lines: Int) -> some View {
    switch model.measure {
    case let .words(text):
      Text(text).font(font).foregroundStyle(ink).lineLimit(lines).fixedSize(horizontal: false, vertical: true)
    case let .text(text):
      Text(text).font(font).monospacedDigit().foregroundStyle(ink).lineLimit(1).minimumScaleFactor(0.7)
    case let .clock(since):
      Text(timerInterval: since...since.addingTimeInterval(24 * 3600), countsDown: false)
        .font(font).monospacedDigit().foregroundStyle(ink).lineLimit(1)
    case let .countdown(to):
      (Text(widgetString("meter.resetsIn") + " ").font(ActivityType.stateLine).foregroundColor(context.palette.secondary)
        + Text(timerInterval: context.now...max(to, context.now), countsDown: true).font(font).monospacedDigit())
        .foregroundStyle(ink).lineLimit(1)
    case .none:
      Text(model.name).font(font).foregroundStyle(ink).lineLimit(lines)
    }
  }
}

/// The timestamp sentence: the longest of the tile's stamps that fits on one line, after `lead` ("+2 more"). Small tiles
/// carry the wait at its end, so the stamp gives way and the wait never does.
struct HomeStamp: View {
  let model: HomeTileModel
  let context: HomeTileContext
  var lead: String? = nil
  /// Beside the reading on one line: with no room even for the shortest stamp, it steps aside rather than truncate.
  var yields = false

  var body: some View {
    let p = context.palette
    let candidates = model.stamps.map { stamp in lead.map { activitySentence([$0, stamp]) } ?? stamp } + (lead.map { [$0] } ?? [])
    HStack(spacing: 4) {
      ViewThatFits(in: .horizontal) {
        ForEach(Array(candidates.enumerated()), id: \.offset) { _, text in
          Text(text).fixedSize()
        }
        if yields { Color.clear.frame(width: 0, height: 0) } else { Text(candidates.last ?? "") }
      }
      .font(ActivityType.smallLine)
      .foregroundStyle(p.tertiary)
      .lineLimit(1)
      if context.isSmall, let since = model.waitingSince, !model.stale {
        Spacer(minLength: 4)
        HomeWait(since: since, now: context.now, font: ActivityType.smallTitle, palette: p).layoutPriority(1)
      }
    }
  }
}

/// The wait, amber: a live clock for the first hour, then "3h" (the islands' age words; the timeline refreshes them).
struct HomeWait: View {
  let since: Date
  let now: Date
  let font: Font
  let palette: ActivityPalette

  var body: some View {
    Group {
      if now.timeIntervalSince(since) < 3600 {
        // Under an hour: at most "59:59".
        Text(timerInterval: since...since.addingTimeInterval(24 * 3600), countsDown: false)
          .multilineTextAlignment(.trailing)
          .frame(maxWidth: 46, alignment: .trailing)
      } else {
        Text(HomeFormat.age(since, now: now))
      }
    }
    .font(font)
    .monospacedDigit()
    .foregroundStyle(palette.attention)
    .lineLimit(1)
    .widgetAccentable()
  }
}

/// A sensitive value on a locked phone or in StandBy: WidgetKit renders the `.privacySensitive` subtree with the
/// privacy redaction, and we draw "Unlock to see" ourselves instead of the system's grey placeholder bars.
struct HomeSensitive<Content: View, Hidden: View>: View {
  let sensitive: Bool
  let context: HomeTileContext
  @ViewBuilder let content: () -> Content
  @ViewBuilder let hidden: () -> Hidden

  var body: some View {
    if sensitive {
      Reader(content: content, hidden: hidden).privacySensitive()
    } else {
      content()
    }
  }

  private struct Reader: View {
    let content: () -> Content
    let hidden: () -> Hidden
    @Environment(\.redactionReasons) private var reasons

    var body: some View {
      if reasons.contains(.privacy) { hidden().unredacted() } else { content() }
    }
  }
}

// MARK: - Forms

enum HomeFormSize { case band, side, wide, hero }

struct HomeFormView: View {
  let form: HomeForm
  let model: HomeTileModel
  let context: HomeTileContext
  let size: HomeFormSize

  var body: some View {
    let p = context.palette
    switch form {
    case let .line(chart):
      HomeSensitive(sensitive: model.sensitive, context: context) {
        HomeLineChart(model: chart, palette: p, showsEnds: size != .band, unit: model.unit)
      } hidden: {
        HomeFlatLine(palette: p)
      }
    case let .bars(chart):
      HomeSensitive(sensitive: model.sensitive, context: context) {
        HomeBarsChart(model: chart, palette: p, showsEnds: size != .band)
      } hidden: {
        HomeFlatLine(palette: p)
      }
    case let .meter(meter, paceAt):
      HomeSensitive(sensitive: model.sensitive, context: context) {
        HomeMeterForm(meter: meter, paceAt: paceAt, size: size, palette: p, stale: model.stale)
      } hidden: {
        HomeMeterRing(fraction: 0, pace: nil, palette: p, label: nil).frame(width: 56, height: 56)
      }
    case let .steps(rail, live, durations):
      HomeStepsForm(rail: rail, live: live, durations: durations, size: size, palette: p)
    case let .status(state, history):
      HomeStatusForm(state: state, history: history, size: size, palette: p)
    case let .list(list):
      HomeListForm(list: list, model: model, context: context)
    case .figure:
      HomeFigureForm(model: model, context: context, size: size)
    case let .placeholder(dashed):
      HomePlaceholderForm(kind: model.kind, dashed: dashed, palette: p, size: size)
    }
  }
}

/// A redacted trend: the line flattens to dots, because a shape also discloses.
struct HomeFlatLine: View {
  let palette: ActivityPalette
  var body: some View {
    GeometryReader { proxy in
      Path { path in
        path.move(to: CGPoint(x: 0, y: proxy.size.height * 0.6))
        path.addLine(to: CGPoint(x: proxy.size.width, y: proxy.size.height * 0.6))
      }
      .stroke(palette.tertiary, style: StrokeStyle(lineWidth: 1.5, lineCap: .round, dash: [0.1, 5]))
    }
    .accessibilityHidden(true)
  }
}

// MARK: Line (T2)

struct HomeLineChart: View {
  struct Model {
    let points: [HomeWidgetData.Point]
    let compare: [HomeWidgetData.Point]
    let usual: HomeWidgetSnapshot.Usual?
    let limits: [HomeWidgetData.Limit]
    let window: HomeWidgetSnapshot.Window?
    let now: Date
    let zeroBased: Bool
    let stale: Bool
    /// Runs of observed points; a missing observation breaks the line instead of drawing a zero.
    let segments: [[HomeWidgetData.Point]]
    let last: HomeWidgetData.Point?
    /// Time runs to now: the right edge is the moment the tile renders while the window is open.
    let xDomain: ClosedRange<Double>
    let yDomain: ClosedRange<Double>

    init(
      points: [HomeWidgetData.Point],
      compare: [HomeWidgetData.Point],
      usual: HomeWidgetSnapshot.Usual?,
      limits: [HomeWidgetData.Limit],
      window: HomeWidgetSnapshot.Window?,
      now: Date,
      zeroBased: Bool,
      stale: Bool
    ) {
      self.points = points
      self.compare = compare
      self.usual = usual
      self.limits = limits
      self.window = window
      self.now = now
      self.zeroBased = zeroBased
      self.stale = stale

      var runs: [[HomeWidgetData.Point]] = [[]]
      var lastObserved: HomeWidgetData.Point?
      var minValue = Double.infinity
      var maxValue = -Double.infinity
      for point in points {
        if let v = point.v {
          runs[runs.count - 1].append(point)
          lastObserved = point
          if v < minValue { minValue = v }
          if v > maxValue { maxValue = v }
        } else if !(runs.last?.isEmpty ?? true) {
          runs.append([])
        }
      }
      segments = runs.filter { !$0.isEmpty }
      last = lastObserved

      let first = points.first?.t ?? window?.start ?? 0
      let lastT = points.last?.t ?? first
      let nowMs = now.timeIntervalSince1970 * 1000
      let edge = max(lastT, min(nowMs, window?.end ?? lastT))
      xDomain = first...max(edge, first + 1)

      for point in compare {
        if let v = point.v {
          if v < minValue { minValue = v }
          if v > maxValue { maxValue = v }
        }
      }
      for limit in limits {
        if limit.v < minValue { minValue = limit.v }
        if limit.v > maxValue { maxValue = limit.v }
      }
      if let usual {
        if usual.low < minValue { minValue = usual.low }
        if usual.high < minValue { minValue = usual.high }
        if usual.low > maxValue { maxValue = usual.low }
        if usual.high > maxValue { maxValue = usual.high }
      }
      if minValue.isFinite && maxValue.isFinite {
        let low = zeroBased ? min(minValue, 0) : minValue
        var high = maxValue
        if high == low { high = low + 1 }
        let pad = (high - low) * 0.08
        yDomain = (zeroBased && low >= 0 ? low : low - pad)...(high + pad)
      } else {
        yDomain = 0...1
      }
    }
  }

  let model: Model
  let palette: ActivityPalette
  var showsEnds: Bool = true
  var unit: HomeWidgetSnapshot.Unit? = nil

  var body: some View {
    VStack(spacing: 3) {
      ZStack {
        base
        accent.widgetAccentable()
      }
      if showsEnds, let first = model.points.first, model.last != nil {
        HStack {
          Text(HomeFormat.axisEnd(first.t, bucket: bucketWidth))
          Spacer()
          Text(HomeFormat.axisEnd(model.xDomain.upperBound, bucket: bucketWidth))
        }
        .font(.system(size: 10, weight: .medium))
        .foregroundStyle(palette.tertiary)
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(model.last?.v.map { HomeFormat.value($0, unit: unit) } ?? "")
  }

  private var base: some View {
    Chart {
      // The usual range belongs to the latest reading (the low and high of earlier periods' readings), so it stands at
      // the right edge, at now, behind the present dot: inside it is usual, above or below it is not. A small tile keeps
      // only the line.
      if showsEnds, let usual = model.usual {
        RuleMark(x: .value("t", model.xDomain.upperBound), yStart: .value("v", usual.low), yEnd: .value("v", usual.high))
          .foregroundStyle(palette.primary.opacity(0.16))
          .lineStyle(StrokeStyle(lineWidth: 6, lineCap: .round))
      }
      ForEach(Array(model.limits.enumerated()), id: \.offset) { _, limit in
        RuleMark(y: .value("v", limit.v))
          .foregroundStyle(palette.tertiary)
          .lineStyle(StrokeStyle(lineWidth: 1, dash: [3, 3]))
          .annotation(position: .top, alignment: .leading, spacing: 1) {
            if showsEnds, !limit.label.isEmpty {
              Text(limit.label).font(.system(size: 10, weight: .medium)).foregroundStyle(palette.tertiary)
            }
          }
      }
      ForEach(Array(model.compare.enumerated()), id: \.offset) { _, point in
        if let v = point.v {
          LineMark(x: .value("t", point.t), y: .value("v", v), series: .value("s", "compare"))
            .foregroundStyle(palette.tertiary)
            .lineStyle(StrokeStyle(lineWidth: 1.5, lineCap: .round, dash: [0.1, 4]))
        }
      }
      ForEach(Array(model.segments.enumerated()), id: \.offset) { index, run in
        ForEach(run, id: \.t) { point in
          LineMark(x: .value("t", point.t), y: .value("v", point.v ?? 0), series: .value("s", "run\(index)"))
            .foregroundStyle(palette.primary)
            .lineStyle(StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
            .interpolationMethod(.monotone)
        }
      }
      // A gap between runs is bridged by dots; late data is dotted to now.
      ForEach(Array(bridges.enumerated()), id: \.offset) { index, pair in
        ForEach([pair.0, pair.1], id: \.t) { point in
          LineMark(x: .value("t", point.t), y: .value("v", point.v ?? 0), series: .value("s", "gap\(index)"))
            .foregroundStyle(palette.tertiary)
            .lineStyle(StrokeStyle(lineWidth: 1.5, lineCap: .round, dash: [0.1, 4]))
        }
      }
    }
    .chartXScale(domain: model.xDomain)
    .chartYScale(domain: model.yDomain)
    .chartXAxis(.hidden)
    .chartYAxis(.hidden)
    .chartLegend(.hidden)
  }

  /// The accent group is now: only the present reading, with a surface ring; a stale line ends hollow.
  private var accent: some View {
    Chart {
      if let last = model.last, let v = last.v {
        PointMark(x: .value("t", last.t), y: .value("v", v))
          .symbol {
            ZStack {
              Circle().fill(palette.plane).frame(width: 9, height: 9)
              if model.stale {
                Circle().strokeBorder(palette.primary, lineWidth: 1.5).frame(width: 6, height: 6)
              } else {
                Circle().fill(palette.primary).frame(width: 6, height: 6)
              }
            }
          }
      }
    }
    .chartXScale(domain: model.xDomain)
    .chartYScale(domain: model.yDomain)
    .chartXAxis(.hidden)
    .chartYAxis(.hidden)
  }

  private var bridges: [(HomeWidgetData.Point, HomeWidgetData.Point)] {
    let runs = model.segments
    var pairs: [(HomeWidgetData.Point, HomeWidgetData.Point)] = []
    for index in runs.indices.dropFirst() {
      if let end = runs[index - 1].last, let start = runs[index].first { pairs.append((end, start)) }
    }
    if let last = model.last, model.xDomain.upperBound - last.t > bucketWidth * 1.5 {
      pairs.append((last, HomeWidgetData.Point(t: model.xDomain.upperBound, v: last.v)))
    }
    return pairs
  }

  private var bucketWidth: Double {
    guard model.points.count > 1, let first = model.points.first, let last = model.points.last else { return .infinity }
    return (last.t - first.t) / Double(model.points.count - 1)
  }
}

// MARK: Bars (T3)

struct HomeBarsChart: View {
  struct Model {
    let buckets: [HomeWidgetData.Point]
    let partial: Bool
    let stale: Bool
    let yMax: Double

    init(buckets: [HomeWidgetData.Point], partial: Bool, stale: Bool) {
      self.buckets = buckets
      self.partial = partial
      self.stale = stale
      var peak = -Double.infinity
      for bucket in buckets {
        if let v = bucket.v, v > peak { peak = v }
      }
      yMax = max(peak.isFinite ? peak : 1, 1e-9) * 1.05
    }
  }

  let model: Model
  let palette: ActivityPalette
  var showsEnds: Bool = true

  var body: some View {
    VStack(spacing: 3) {
      ZStack {
        chart(current: false)
        chart(current: true).widgetAccentable()
      }
      if showsEnds, let first = model.buckets.first, let last = model.buckets.last, model.buckets.contains(where: { $0.v != nil }) {
        let bucket = model.buckets.count > 1 ? (last.t - first.t) / Double(model.buckets.count - 1) : .infinity
        HStack {
          Text(HomeFormat.axisEnd(first.t, bucket: bucket))
          Spacer()
          Text(HomeFormat.axisEnd(last.t, bucket: bucket))
        }
        .font(.system(size: 10, weight: .medium))
        .foregroundStyle(palette.tertiary)
      }
    }
    .accessibilityHidden(true)
  }

  /// Past buckets whisper; the current one is solid ink and the only accented mark. A missing bucket is a dot on the
  /// baseline, never a zero bar. (The usual range belongs to the period's total, so it is said in words, not drawn on
  /// the buckets' scale.)
  private func chart(current: Bool) -> some View {
    let lastIndex = model.buckets.count - 1
    return GeometryReader { proxy in
      let slot = proxy.size.width / CGFloat(max(model.buckets.count, 1))
      let bar = max(min(slot - 2, 8), 2)
      Chart {
        ForEach(Array(model.buckets.enumerated()), id: \.offset) { index, bucket in
          let isCurrent = index == lastIndex && !model.stale
          if isCurrent == current {
            if let v = bucket.v {
              BarMark(x: .value("i", Double(index)), y: .value("v", v), width: .fixed(bar))
                .foregroundStyle(isCurrent ? palette.primary : palette.tertiary)
                .clipShape(RoundedRectangle(cornerRadius: min(bar / 2, 1.5)))
            } else if !current {
              PointMark(x: .value("i", Double(index)), y: .value("v", 0))
                .symbolSize(5)
                .foregroundStyle(palette.tertiary)
            }
          }
        }
      }
      .chartXScale(domain: -0.5...(Double(max(lastIndex, 0)) + 0.5))
      .chartYScale(domain: 0...model.yMax)
      .chartXAxis(.hidden)
      .chartYAxis(.hidden)
    }
  }
}

// MARK: Meter (T4)

struct HomeMeterForm: View {
  let meter: HomeWidgetData.MeterData
  let paceAt: Date
  let size: HomeFormSize
  let palette: ActivityPalette
  let stale: Bool

  var body: some View {
    let rows = Array((meter.rows ?? []).prefix(3))
    if rows.count > 1, size != .band {
      // Each window once, as its own ring with its label and reset. Large draws the same rings larger, their words under
      // them, centred in the room under the hero countdown; a bar per window as well would say each reading a second
      // time (LA-WB-ACCEPT delta follow-up 1).
      HStack(alignment: .center, spacing: 14) {
        ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
          let words = VStack(alignment: .leading, spacing: 1) {
            Text(row.label ?? "").font(ActivityType.stateLine).foregroundStyle(palette.secondary).lineLimit(1)
            // On large the hero countdown already says the leading window's reset.
            if !(size == .hero && row.resetAt == meter.meter.resetAt) {
              HomeResetWords(meter: row, now: paceAt, stale: stale, palette: palette)
            }
          }
          let ring = HomeMeterRing(fraction: fraction(row), pace: pace(row), palette: palette, label: percent(row))
          Group {
            if size == .hero {
              VStack(alignment: .leading, spacing: 10) { ring.frame(width: 104, height: 104); words }
            } else {
              HStack(spacing: 8) { ring.frame(width: 48, height: 48); words }
            }
          }
          .frame(maxWidth: .infinity, alignment: .leading)
        }
      }
      .frame(maxHeight: size == .hero ? .infinity : nil, alignment: .center)
    } else {
      HStack(spacing: 10) {
        HomeMeterRing(fraction: fraction(meter.meter), pace: pace(meter.meter), palette: palette, label: percent(meter.meter))
          .frame(width: size == .hero ? 120 : 56, height: size == .hero ? 120 : 56)
        if size == .band, let label = meter.meter.label {
          Text(label).font(ActivityType.smallLine).foregroundStyle(palette.secondary).lineLimit(2)
        }
        Spacer(minLength: 0)
      }
      .frame(maxHeight: .infinity, alignment: size == .hero ? .center : .leading)
    }
  }

  private func fraction(_ m: HomeWidgetData.Meter) -> Double { m.limit > 0 ? min(max(m.used / m.limit, 0), 1) : 0 }
  private func percent(_ m: HomeWidgetData.Meter) -> String { "\(Int((fraction(m) * 100).rounded()))" }
  /// How much of the window has passed: a usage ahead of this tick is ahead of pace.
  private func pace(_ m: HomeWidgetData.Meter) -> Double? {
    let total = m.resetAt - m.start
    guard total > 0 else { return nil }
    return min(max((paceAt.timeIntervalSince1970 * 1000 - m.start) / total, 0), 1)
  }
}

/// "Resets in 1:48" while under a day, "Resets Thu 9:00" beyond it; nothing on a stale tile.
struct HomeResetWords: View {
  let meter: HomeWidgetData.Meter
  let now: Date
  let stale: Bool
  let palette: ActivityPalette

  var body: some View {
    let reset = Date(timeIntervalSince1970: meter.resetAt / 1000)
    Group {
      if stale || reset <= now {
        EmptyView()
      } else if HomeFormat.beyondADay(reset, from: now) {
        Text(widgetString("meter.resetsAt", HomeFormat.dayTime(reset)))
      } else {
        Text(widgetString("meter.resetsIn") + " ") + Text(timerInterval: now...reset, countsDown: true).monospacedDigit()
      }
    }
    .font(ActivityType.smallLine)
    .foregroundStyle(palette.tertiary)
    .lineLimit(1)
  }
}

/// A 270° ring, filled to the share used, with a tick where pace would be. The fill is the accent.
struct HomeMeterRing: View {
  let fraction: Double
  let pace: Double?
  let palette: ActivityPalette
  let label: String?

  var body: some View {
    GeometryReader { proxy in
      let side = min(proxy.size.width, proxy.size.height)
      let line = max(side * 0.08, 3)
      ZStack {
        Circle().trim(from: 0, to: 0.75)
          .stroke(palette.tertiary.opacity(0.6), style: StrokeStyle(lineWidth: line, lineCap: .round))
          .rotationEffect(.degrees(135))
        Circle().trim(from: 0, to: 0.75 * fraction)
          .stroke(palette.primary, style: StrokeStyle(lineWidth: line, lineCap: .round))
          .rotationEffect(.degrees(135))
          .widgetAccentable()
        if let pace {
          Capsule().fill(palette.secondary)
            .frame(width: 1.5, height: line * 1.9)
            .offset(y: -side / 2 + line / 2)
            .rotationEffect(.degrees(-135 + 270 * pace))
        }
        if let label {
          (Text(label).font(.system(size: side * 0.3, weight: .semibold, design: .rounded))
            + Text("%").font(.system(size: side * 0.15, weight: .semibold, design: .rounded)).foregroundColor(palette.tertiary))
            .monospacedDigit()
            .foregroundStyle(palette.primary)
        }
      }
      .frame(width: side, height: side)
      .padding(line / 2)
    }
    .accessibilityHidden(true)
  }
}

/// One meter row: label, a thin capacity bar with the pace tick, the share used and the reset.
struct HomeMeterBar: View {
  let meter: HomeWidgetData.Meter
  let paceAt: Date
  let palette: ActivityPalette
  let stale: Bool

  var body: some View {
    let fraction = meter.limit > 0 ? min(max(meter.used / meter.limit, 0), 1) : 0
    let total = meter.resetAt - meter.start
    let pace = total > 0 ? min(max((paceAt.timeIntervalSince1970 * 1000 - meter.start) / total, 0), 1) : nil
    let reset = Date(timeIntervalSince1970: meter.resetAt / 1000)
    VStack(alignment: .leading, spacing: 4) {
      HStack(alignment: .firstTextBaseline) {
        Text(meter.label ?? "").font(ActivityType.stateLine).foregroundStyle(palette.secondary).lineLimit(1)
        Spacer(minLength: 6)
        Text(fraction.formatted(.percent.precision(.fractionLength(0))))
          .font(ActivityType.smallTitle).monospacedDigit().foregroundStyle(palette.primary)
        if reset > paceAt, !stale {
          if HomeFormat.beyondADay(reset, from: paceAt) {
            Text(HomeFormat.dayTime(reset)).font(ActivityType.smallLine).foregroundStyle(palette.tertiary).lineLimit(1)
          } else {
            Text(timerInterval: paceAt...reset, countsDown: true)
              .font(ActivityType.smallLine).monospacedDigit().foregroundStyle(palette.tertiary)
              .frame(maxWidth: 52, alignment: .trailing)
          }
        }
      }
      GeometryReader { proxy in
        ZStack(alignment: .leading) {
          Capsule().fill(palette.tertiary.opacity(0.5)).frame(height: 3)
          Capsule().fill(palette.primary).frame(width: proxy.size.width * fraction, height: 3).widgetAccentable()
          if let pace {
            Capsule().fill(palette.secondary).frame(width: 1.5, height: 9).offset(x: proxy.size.width * pace - 0.75)
          }
        }
        .frame(maxHeight: .infinity)
      }
      .frame(height: 9)
    }
  }
}

// MARK: Steps (T5)

struct HomeStepsForm: View {
  let rail: ActivityRail
  let live: Date?
  let durations: [Double?]
  let size: HomeFormSize
  let palette: ActivityPalette

  var body: some View {
    switch size {
    case .band:
      ActivityRailView(rail: rail, showsNames: false, palette: palette)
    case .side, .wide:
      ActivityRailView(rail: rail, showsNames: true, palette: palette)
    case .hero:
      // Large: the rail, then every step with its length, the one the Run is on lit.
      VStack(alignment: .leading, spacing: 0) {
        ActivityRailView(rail: rail, showsNames: false, palette: palette)
        stepList
        Spacer(minLength: 0)
      }
    }
  }

  private var stepList: some View {
        VStack(alignment: .leading, spacing: 9) {
          ForEach(Array(rail.states.enumerated()), id: \.offset) { index, state in
            let lit = state == .current || state == .held || state == .failed
            HStack(spacing: 10) {
              ActivityNodeView(state: state, size: 10, palette: palette)
              // status_only sends no names: the steps are numbered instead.
              Text((rail.names.indices.contains(index) ? rail.names[index] : nil) ?? widgetString("steps.numbered", Int64(index + 1)))
                .font(ActivityType.stateLine.weight(lit ? .semibold : .medium))
                .foregroundStyle(state == .failed ? palette.dangerText : state == .ahead ? palette.tertiary : palette.primary)
              Spacer(minLength: 8)
              if state == .current, let start = live {
                Text(timerInterval: start...start.addingTimeInterval(24 * 3600), countsDown: false)
                  .font(ActivityType.smallLine).monospacedDigit().foregroundStyle(palette.secondary)
                  .multilineTextAlignment(.trailing).frame(maxWidth: 60, alignment: .trailing)
              } else if durations.indices.contains(index), let ms = durations[index], state != .ahead {
                Text(HomeFormat.value(ms, unit: HomeWidgetSnapshot.Unit(kind: "duration", code: nil, per: nil)))
                  .font(ActivityType.smallLine).monospacedDigit().foregroundStyle(palette.tertiary)
              }
            }
          }
        }
        .padding(.top, 14)
  }
}

// MARK: Status (T6)

struct HomeStatusForm: View {
  let state: String
  let history: [HomeWidgetData.History]
  let size: HomeFormSize
  let palette: ActivityPalette

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      if history.isEmpty || size == .band && history.count < 3 {
        HomeStatusNode(state: state, palette: palette).frame(width: 18, height: 18)
      } else {
        HomeTicks(history: history, palette: palette)
          .frame(height: size == .hero ? 96 : 22)
      }
      if size == .hero { Spacer(minLength: 0) }
    }
  }
}

/// The status in the islands' node grammar: filled up, half running, hollow waiting on you, crossed rose down,
/// dashed unknown.
struct HomeStatusNode: View {
  let state: String
  let palette: ActivityPalette

  var body: some View {
    ZStack {
      switch state {
      case "ok": Circle().fill(palette.primary)
      case "running":
        Circle().strokeBorder(palette.primary, lineWidth: 1.5)
        Circle().fill(palette.primary).padding(5)
      case "waiting": Circle().strokeBorder(palette.primary, lineWidth: 1.5)
      case "failed":
        ActivityCrossedNode(color: palette.dangerMark)
      default: Circle().strokeBorder(palette.tertiary, style: StrokeStyle(lineWidth: 1.5, dash: [2, 2]))
      }
    }
    .widgetAccentable()
  }
}

/// History ticks, newest at the right edge, spread across the width: a pass is a short tick, a failure stands full
/// height, a running check is a hollow tick, no data is a dot. Failure still reads once accented rendering turns rose
/// to ink.
struct HomeTicks: View {
  let history: [HomeWidgetData.History]
  let palette: ActivityPalette

  var body: some View {
    GeometryReader { proxy in
      // At least 3 pt a tick (2 pt mark, 1 pt gap); at most 8 pt, so a short history does not turn into a fence.
      let fit = max(Int(proxy.size.width / 3), 1)
      let shown = Array(history.suffix(fit))
      let pitch = min(proxy.size.width / CGFloat(max(shown.count, 1)), 8)
      HStack(alignment: .bottom, spacing: max(pitch - 2, 1)) {
        Spacer(minLength: 0)
        ForEach(Array(shown.enumerated()), id: \.offset) { index, tick in
          tickView(tick.state, height: proxy.size.height, latest: index == shown.count - 1)
        }
      }
      .frame(maxHeight: .infinity, alignment: .bottom)
    }
    .accessibilityHidden(true)
  }

  @ViewBuilder
  private func tickView(_ state: String, height: CGFloat, latest: Bool) -> some View {
    switch state {
    case "failed":
      Capsule().fill(palette.dangerMark).frame(width: 2, height: height)
    case "running":
      Capsule().strokeBorder(palette.primary, lineWidth: 0.75).frame(width: 2, height: height * 0.45)
    case "ok":
      Capsule().fill(latest ? palette.primary : palette.secondary).frame(width: 2, height: height * 0.45)
        .widgetAccentable(latest)
    default:
      Circle().fill(palette.tertiary).frame(width: 2, height: 2)
    }
  }
}

// MARK: List (T7)

struct HomeListForm: View {
  let list: HomeWidgetData.List
  let model: HomeTileModel
  let context: HomeTileContext

  var body: some View {
    let p = context.palette
    // The kind's islands form at small size: a seal for reviews (stamped once nothing is owed), pips for a fleet, the
    // receding queue for everything else; the head record beside it.
    HStack(spacing: 10) {
      if model.kind == .reviews {
        ActivitySealView(seal: ActivitySeal(owed: model.question != nil, findings: list.rows.filter { $0.needsYou == true }.count, stamped: model.settled),
                         size: 26, palette: p)
          .widgetAccentable()
      } else if model.kind == .status {
        HStack(spacing: 4) { ForEach(Array(list.rows.prefix(8).enumerated()), id: \.offset) { _, row in HomeStatusNode(state: row.state, palette: p).frame(width: 9, height: 9) } }
      } else {
        ActivityQueueBars(width: 22, palette: p).widgetAccentable()
      }
      if model.kind != .status, !model.settled, let head = model.rows.first {
        Text(head.title).font(ActivityType.smallTitle).foregroundStyle(p.primary).lineLimit(2)
      }
      Spacer(minLength: 0)
    }
  }
}

/// One record in a list's tail: its node in the islands grammar (hollow while it waits on you), its title receding
/// with depth, its age in tertiary ink. Amber stays with the header's dot and wait: one amber per tile.
struct HomeListRow: View {
  let row: HomeWidgetData.Row
  let context: HomeTileContext
  var depth = 0
  /// Large tiles give each record its whisper on a second line.
  var detailed = false
  /// Where there is no second line, the whisper follows the title, and gives way whole when the line is full.
  var inlineWhisper = false

  var body: some View {
    let p = context.palette
    HStack(alignment: .top, spacing: 8) {
      ActivityNodeView(state: node, size: 9, palette: p)
        .padding(.top, detailed ? 5 : 3)
      VStack(alignment: .leading, spacing: 1) {
        if inlineWhisper, !detailed, let whisper = row.whisper, !whisper.isEmpty {
          ViewThatFits(in: .horizontal) {
            (title + Text(" · \(whisper)").foregroundColor(p.tertiary)).font(titleFont).lineLimit(1)
              .fixedSize(horizontal: true, vertical: false)
            title.font(titleFont).lineLimit(1)
          }
        } else {
          title.font(titleFont).lineLimit(1)
        }
        if detailed, let whisper = row.whisper, !whisper.isEmpty {
          Text(whisper).font(ActivityType.smallLine).foregroundStyle(p.tertiary).lineLimit(1)
        }
      }
      Spacer(minLength: 6)
      if let share = row.share {
        Capsule().fill(p.primary).frame(width: max(CGFloat(share) * 40, 2), height: 2).frame(width: 40, alignment: .leading)
          .padding(.top, 8)
      }
      if let since = observationDate(row.since) {
        Text(HomeFormat.age(since, now: context.now))
          .font(ActivityType.smallLine).monospacedDigit()
          .foregroundStyle(p.tertiary)
          .padding(.top, detailed ? 2 : 1)
      }
    }
  }

  private var titleFont: Font { detailed ? ActivityType.rowTitle : ActivityType.stateLine }

  private var title: Text {
    let p = context.palette
    return Text(row.title)
      .foregroundColor(depth == 0 ? (detailed ? p.primary : p.secondary) : depth == 1 ? p.secondary : p.tertiary)
  }

  private var node: ActivityNodeState {
    if row.needsYou == true { return .held }
    switch row.state {
    case "ok": return .done
    case "running": return .current
    case "waiting": return .held
    case "failed": return .failed
    default: return .ahead
    }
  }
}

// MARK: Figure (T1)

/// A number needs no chart. Medium and large add the usual range as a bullet: a faint band with the reading's tick. A
/// hidden amount hides its comparison too.
struct HomeFigureForm: View {
  let model: HomeTileModel
  let context: HomeTileContext
  let size: HomeFormSize

  var body: some View {
    let p = context.palette
    VStack(alignment: .leading, spacing: 6) {
      if size == .hero { Spacer(minLength: 0) }
      if let usual = model.usual, let value = model.figureValue {
        HomeSensitive(sensitive: model.sensitive, context: context) {
          VStack(alignment: .leading, spacing: 6) {
            if size == .hero {
              Text(widgetString("usual.range", HomeFormat.value(usual.low, unit: model.unit, compact: true), HomeFormat.value(usual.high, unit: model.unit, compact: true)))
                .font(ActivityType.stateLine).foregroundStyle(p.secondary)
            }
            HomeBullet(value: value, usual: usual, palette: p).frame(height: size == .hero ? 18 : 12)
            HStack {
              Text(HomeFormat.value(usual.low, unit: model.unit, compact: true))
              Spacer()
              Text(HomeFormat.value(usual.high, unit: model.unit, compact: true))
            }
            .font(.system(size: 10, weight: .medium))
            .foregroundStyle(p.tertiary)
          }
        } hidden: {
          HomeFlatLine(palette: p).frame(height: 8)
        }
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
    .accessibilityHidden(true)
  }
}

/// The usual range as a faint band with the reading's tick (the bullet's reference); the tick is the accent.
struct HomeBullet: View {
  let value: Double
  let usual: HomeWidgetSnapshot.Usual
  let palette: ActivityPalette

  var body: some View {
    GeometryReader { proxy in
      let low = min(usual.low, value), high = max(usual.high, value)
      let span = max(high - low, 1e-9)
      let x = { (v: Double) in CGFloat((v - low) / span) * proxy.size.width }
      ZStack(alignment: .leading) {
        Capsule().fill(palette.tertiary.opacity(0.4)).frame(height: 2)
        Capsule().fill(palette.secondary).frame(width: max(x(usual.high) - x(usual.low), 2), height: 4).offset(x: x(usual.low))
        Capsule().fill(palette.primary).frame(width: 2, height: proxy.size.height).offset(x: min(max(x(value) - 1, 0), proxy.size.width - 2))
          .widgetAccentable()
      }
      .frame(maxHeight: .infinity)
    }
  }
}

// MARK: Placeholder (gallery, unconfigured, gone)

/// The real form at rest with no values: never skeleton bars. A gone subject draws it dashed.
struct HomePlaceholderForm: View {
  let kind: HomeWidgetKind
  let dashed: Bool
  let palette: ActivityPalette
  let size: HomeFormSize

  var body: some View {
    let ink = palette.tertiary
    Group {
      switch kind {
      case .workflow:
        ActivityRailView(rail: ActivityRail(states: Array(repeating: dashed ? .ahead : .done, count: 5), names: Array(repeating: nil, count: 5), position: 1),
                         showsNames: false, palette: palette)
          .opacity(dashed ? 1 : 0.35)
      case .usage, .metric:
        HomeFlatLine(palette: palette)
      case .status:
        HomeStatusNode(state: dashed ? "unknown" : "ok", palette: palette).frame(width: 14, height: 14).opacity(0.4)
      case .reviews:
        Image(systemName: "seal").font(.system(size: 22)).foregroundStyle(ink)
      case .triage, .sessions:
        ActivityQueueBars(width: 22, palette: palette).opacity(0.4)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    .accessibilityHidden(true)
  }
}

// MARK: - Lock Screen accessories (vibrant; they speak only in shape)

struct HomeCircular: View {
  let model: HomeTileModel
  let context: HomeTileContext

  var body: some View {
    let p = context.palette
    ZStack {
      AccessoryWidgetBackground()
      switch model.form {
      case let .meter(meter, _):
        let m = meter.meter
        Gauge(value: m.limit > 0 ? min(max(m.used / m.limit, 0), 1) : 0) {
          Image(systemName: model.glyph)
        } currentValueLabel: {
          Text("\(m.limit > 0 ? Int((m.used / m.limit * 100).rounded()) : 0)").monospacedDigit()
        }
        .gaugeStyle(.accessoryCircularCapacity)
        .privacySensitive(model.sensitive)
      case let .steps(rail, _, _):
        ActivitySegmentedRing(rail: rail, size: 50, lineWidth: 4, showsNumber: true, palette: p)
      case let .status(state, _):
        VStack(spacing: 3) {
          HomeStatusNode(state: state, palette: p).frame(width: 14, height: 14)
          Text(model.measureWords).font(.system(size: 11, weight: .semibold, design: .rounded)).lineLimit(1).minimumScaleFactor(0.7)
        }
      default:
        VStack(spacing: 1) {
          Image(systemName: model.glyph).font(.system(size: 11, weight: .semibold))
          HomeSensitive(sensitive: model.sensitive, context: context) {
            Text(model.measureWords).font(.system(size: 17, weight: .semibold, design: .rounded)).monospacedDigit()
              .lineLimit(1).minimumScaleFactor(0.5)
          } hidden: {
            Image(systemName: "lock.fill").font(.system(size: 12))
          }
        }
        .padding(6)
      }
    }
    .widgetAccentable()
    .accessibilityElement(children: .ignore)
    // The label sits outside the redacted subtree: a hidden amount is never spoken on a locked phone.
    .accessibilityLabel("\(model.name), \(model.sensitive ? widgetString("state.unlock") : model.measureWords)")
  }
}

struct HomeRectangular: View {
  let model: HomeTileModel
  let context: HomeTileContext

  var body: some View {
    let p = context.palette
    VStack(alignment: .leading, spacing: 1) {
      HStack(spacing: 5) {
        Image(systemName: model.glyph)
          .font(.system(size: 11, weight: .semibold))
          .overlay(alignment: .topTrailing) {
            if model.question != nil {
              Circle().frame(width: 5, height: 5).offset(x: 3, y: -2)
            }
          }
          .widgetAccentable()
        Text(model.name).font(ActivityType.rowTitle).lineLimit(1)
      }
      if let question = model.question {
        Text(question).font(ActivityType.stateLine).lineLimit(2)
      } else {
        HomeSensitive(sensitive: model.sensitive, context: context) {
          HStack(spacing: 4) {
            Text(model.measureWords).font(ActivityType.stateLine).monospacedDigit().lineLimit(1)
            if let qualifier = model.qualifier { Text(qualifier).font(ActivityType.stateLine).foregroundStyle(.secondary).lineLimit(1) }
          }
        } hidden: {
          Text(widgetString("state.unlock")).font(ActivityType.stateLine)
        }
      }
      Group {
        switch model.form {
        case let .steps(rail, _, _): ActivityRailView(rail: rail, showsNames: false, palette: p).padding(.top, 3)
        case let .line(chart):
          HomeSensitive(sensitive: model.sensitive, context: context) {
            HomeLineChart(model: chart, palette: p, showsEnds: false).frame(height: 14).padding(.horizontal, 5)
          } hidden: { HomeFlatLine(palette: p).frame(height: 10) }
        case let .bars(chart):
          HomeSensitive(sensitive: model.sensitive, context: context) {
            HomeBarsChart(model: chart, palette: p, showsEnds: false).frame(height: 14)
          } hidden: { HomeFlatLine(palette: p).frame(height: 10) }
        case let .status(_, history) where !history.isEmpty: HomeTicks(history: history, palette: p).frame(height: 12)
        case let .meter(meter, paceAt): HomeMeterBar(meter: meter.meter, paceAt: paceAt, palette: p, stale: model.stale)
        default: Text(model.stamp).font(ActivityType.smallLine).foregroundStyle(.secondary).lineLimit(1)
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .combine)
  }
}

struct HomeInline: View {
  let model: HomeTileModel
  let context: HomeTileContext

  var body: some View {
    // One short phrase: "Nightly release waiting · 12m", never a clipped question.
    let words = if model.question != nil {
      activitySentence([widgetString("inline.waiting", model.name),
                        model.waitingSince.map { HomeFormat.age($0, now: context.now) } ?? ""])
    } else {
      activitySentence([model.name, model.sensitive ? widgetString("state.unlock") : model.measureWords])
    }
    Label(words, systemImage: model.glyph)
  }
}

extension HomeTileModel {
  /// The measure in words, for accessories and VoiceOver.
  var measureWords: String {
    switch measure {
    case let .text(text), let .words(text): return text
    case let .clock(since): return HomeFormat.age(since, now: Date())
    case let .countdown(to): return widgetString("meter.resetsAt", HomeFormat.clock(to))
    case .none: return name
    }
  }
}

// MARK: - Buttons (medium and up; every one unlocks first)

/// A subject's buttons, at most two: the first is the one filled pill. Each runs the Live Activity's authenticated
/// interaction (the person unlocks first) with the widget as its source and the app's opaque token as its target; the
/// app performs the effect (LA-WB-ACTIONS-1130 owns the tokens and their handling).
struct HomeActionRow: View {
  let actions: [HomeWidgetSnapshot.Action]
  let source: String
  let palette: ActivityPalette

  var body: some View {
    let shown = Array(actions.filter { Self.label($0.kind) != nil }.prefix(2))
    HStack(spacing: 8) {
      ForEach(Array(shown.enumerated()), id: \.offset) { index, action in
        if #available(iOS 17.0, *) {
          Group {
            let label = HomeActionLabel(text: Self.label(action.kind) ?? "", primary: index == 0, palette: palette)
            if action.kind == "laterToday" {
              Button(intent: HomeWidgetLaterTodayIntent(subject: action.target)) { label }
            } else if action.kind == "open" || action.kind == "openReview" {
              Button(intent: LiveActivityOpenAppUserInteraction(source: source, target: action.target)) { label }
            } else {
              Button(intent: LiveActivityAuthenticatedUserInteraction(source: source, target: action.target)) { label }
            }
          }
          .buttonStyle(.plain)
          .widgetAccentable(index == 0)
        }
      }
    }
  }

  /// The closed button set (DECISIONS §2); an unknown kind is not drawn.
  static func label(_ kind: String) -> String? {
    switch kind {
    case "allowOnce": return liveActivityString("liveActivity.allowOnce")
    case "deny": return liveActivityString("liveActivity.deny")
    case "approve", "retry", "markSeen", "laterToday", "open", "openReview": return widgetString("action.\(kind)")
    default: return nil
    }
  }
}

/// The pill: the first button filled with ink, the second a quiet fill.
struct HomeActionLabel: View {
  let text: String
  let primary: Bool
  let palette: ActivityPalette

  var body: some View {
    let fill: AnyShapeStyle = primary ? palette.primaryFill : AnyShapeStyle(palette.secondaryFill)
    Text(text)
      .font(ActivityType.button)
      .foregroundStyle(primary ? palette.onPrimary : palette.primary)
      .lineLimit(1)
      .frame(maxWidth: .infinity)
      .frame(height: 32)
      .background(Capsule().fill(fill))
  }
}

// MARK: - Background

extension View {
  /// The system's widget plane in the system appearance; accented, clear and StandBy remove it, accessories stand on
  /// the vibrant ground.
  @ViewBuilder
  func homeTileBackground(_ context: HomeTileContext) -> some View {
    if #available(iOS 17.0, *) {
      self.containerBackground(for: .widget) { context.isAccessory ? Color.clear : context.palette.plane }
    } else {
      self.background(context.isAccessory ? Color.clear : context.palette.plane)
    }
  }
}
