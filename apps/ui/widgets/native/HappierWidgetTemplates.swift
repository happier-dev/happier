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

  var asOfDate: Date? { asOf.map { Date(timeIntervalSince1970: $0 / 1000) } }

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

  var level: ActivityPreviewLevel { ActivityPreviewLevel(ceiling: privacy, statusOnlyMarker: false) }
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
  struct List: Decodable { let count: Count; let rows: [Row] }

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
private func widgetString(_ key: String) -> String { liveActivityString("liveActivity.widget.\(key)") }
private func widgetString(_ key: String, _ args: CVarArg...) -> String {
  String(format: liveActivityString("liveActivity.widget.\(key)"), locale: .current, arguments: args)
}

// MARK: - Formatting (Happier formats; plugins never send formatted text)

enum HomeFormat {
  static func value(_ value: Double, unit: HomeWidgetSnapshot.Unit?, compact: Bool = false) -> String {
    switch unit?.kind {
    case "currency":
      let code = unit?.code.flatMap { $0.isEmpty ? nil : $0 } ?? "USD"
      if compact, abs(value) >= 10_000 {
        // Compact currency notation needs iOS 18; the symbol before a compact number reads the same ("$12.4K").
        let formatter = NumberFormatter()
        formatter.numberStyle = .currency
        formatter.currencyCode = code
        return (formatter.currencySymbol ?? code) + number(value, compact: true)
      }
      return value.formatted(.currency(code: code).precision(.fractionLength(abs(value) >= 100 ? 0 : 2)))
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

  static func number(_ value: Double, compact: Bool) -> String {
    if compact || abs(value) >= 100_000 {
      return value.formatted(.number.notation(.compactName).precision(.significantDigits(1...3)))
    }
    return value.formatted(.number.precision(.fractionLength(value.rounded() == value ? 0...0 : 0...1)))
  }

  /// "+312", "−4.1%".
  static func signed(_ text: String, negative: Bool) -> String { (negative ? "−" : "+") + text }

  static func clock(_ date: Date) -> String { date.formatted(date: .omitted, time: .shortened) }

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
  let form: HomeForm
  /// The big reading: a number, a state word or a clock.
  var measure: HomeMeasure
  /// Beside the measure on its baseline ("+312", "3 of 5", "today").
  var qualifier: String?
  /// The honest timestamp sentence ("30 days · 9:41", "As of 7:12").
  var stamp: String
  /// The question replaces the measure while something needs you; at status_only the kind's sentence stands in.
  var question: String?
  /// The wait, amber, while something needs you.
  var waitingSince: Date?
  var stale = false
  /// The sensitive reading and shape are hidden on a locked phone and in StandBy.
  var sensitive = false
  var failing = false
  var rows: [HomeWidgetData.Row] = []
  var actions: [HomeWidgetSnapshot.Action] = []
  var source: String?
  var unit: HomeWidgetSnapshot.Unit?
  /// A sentence rather than a number (a state message, one record's title): it may take two lines.
  var measureLines = 1
  /// The Figure's reading against its usual range, for the bullet.
  var figureValue: Double?
  var usual: HomeWidgetSnapshot.Usual?

  enum HomeMeasure {
    case text(String)
    case clock(since: Date)
    case countdown(to: Date)
    case none
  }
}

extension HomeTileModel {
  static func preview(_ kind: HomeWidgetKind, now: Date) -> HomeTileModel {
    HomeTileModel(kind: kind, glyph: kind.glyph, name: kind.name, form: .placeholder(dashed: false), measure: .text(kind.name),
                  qualifier: nil, stamp: kind.summary)
  }

  static func notice(_ kind: HomeWidgetKind, title: String?, headline: String, hint: String, dashed: Bool = false, now: Date) -> HomeTileModel {
    var model = HomeTileModel(kind: kind, glyph: kind.glyph, name: title ?? kind.name, form: .placeholder(dashed: dashed),
                              measure: .text(headline), qualifier: nil, stamp: hint)
    model.measureLines = 2
    return model
  }

  init(kind: HomeWidgetKind, snapshot s: HomeWidgetSnapshot, now: Date) {
    let level = s.level
    let stale = s.isStale(at: now)
    let asOf = s.asOfDate ?? now
    let windowLabel = s.window?.label.flatMap { $0.isEmpty ? nil : $0 }
    // "30 days · 9:41"; a stale tile says when it last knew, never "now".
    let stamp = stale
      ? widgetString("state.asOf", HomeFormat.clock(asOf))
      : activitySentence([windowLabel ?? "", HomeFormat.clock(asOf)])
    self.kind = kind
    glyph = s.glyph.flatMap { $0.isEmpty ? nil : $0 } ?? kind.glyph
    name = level == .statusOnly ? kind.name : (s.title.flatMap { $0.isEmpty ? nil : $0 } ?? kind.name)
    self.stale = stale
    self.stamp = stamp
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
      waitingSince = date(ask.since)
      question = level == .includePreview ? ask.question.flatMap { $0.isEmpty ? nil : $0 } : nil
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
      qualifier = Self.deltaWords(s, compare: figure.compare)
    case let .line(line):
      let primary = line.points ?? line.rows?.first?.points ?? []
      form = .line(HomeLineChart.Model(
        points: primary, compare: line.compare ?? [], usual: s.usual, limits: line.limits ?? [],
        window: s.window, now: now, zeroBased: line.shape == "cumulative", stale: stale
      ))
      if let last = primary.last(where: { $0.v != nil })?.v ?? line.rows?.first?.value {
        measure = .text(HomeFormat.value(last, unit: s.unit, compact: true))
      }
      qualifier = s.delta.map { HomeFormat.signed(HomeFormat.value(abs($0.absolute), unit: s.unit, compact: true), negative: $0.absolute < 0) }
    case let .bars(bars):
      form = .bars(HomeBarsChart.Model(buckets: bars.buckets, partial: bars.partial == true, stale: stale))
      if let value = bars.value ?? bars.buckets.last?.v { measure = .text(HomeFormat.value(value, unit: s.unit, compact: true)) }
      qualifier = windowLabel
      self.stamp = Self.usualWords(s, value: bars.value ?? bars.buckets.last?.v) ?? stamp
    case let .meter(meter):
      let paceAt = now
      form = .meter(meter, paceAt: paceAt)
      let reset = date(meter.meter.resetAt)
      measure = reset > now && !stale ? .countdown(to: reset) : .text(Self.percent(meter.meter))
      qualifier = reset > now && !stale ? nil : meter.meter.label
    case let .steps(steps):
      let rail = Self.rail(steps, now: now)
      let started = steps.startedAt.map(date) ?? steps.steps.compactMap(\.startedAt).min().map(date)
      let running = steps.steps.contains { $0.state == "running" }
      form = .steps(rail, live: running && !stale ? started : nil, durations: steps.steps.map { step in
        step.startedAt.map { max((step.endedAt ?? now.timeIntervalSince1970 * 1000) - $0, 0) }
      })
      if let failed = steps.steps.first(where: { $0.state == "failed" }) {
        measure = .text(failed.name.map { widgetString("steps.failedAt", $0) } ?? liveActivityString("liveActivity.failed"))
        failing = true
      } else if let held = steps.steps.first(where: { $0.state == "waiting" }) {
        measure = .text(held.name.map { widgetString("steps.heldAt", $0) } ?? liveActivityString("liveActivity.needsYou"))
      } else if running, let started, !stale {
        measure = .clock(since: started)
        qualifier = steps.steps.first { $0.state == "running" }?.name
      } else if !steps.steps.isEmpty, steps.steps.allSatisfy({ $0.state == "done" || $0.state == "skipped" }) {
        measure = .text(widgetString("steps.done"))
      }
      qualifier = qualifier ?? rail.words
    case let .status(status):
      form = .status(state: status.status, history: status.history ?? [])
      measure = .text(widgetString("status.\(status.status == "ok" || status.status == "failed" || status.status == "running" || status.status == "waiting" ? status.status : "unknown")"))
      qualifier = widgetString("since", HomeFormat.clock(date(status.since)))
      failing = status.status == "failed"
      if let detail = status.detail, !detail.isEmpty, level != .statusOnly { self.stamp = stale ? stamp : activitySentence([detail, HomeFormat.clock(asOf)]) }
    case let .list(list) where list.count.exact == 1 && list.rows.count == 1:
      // One record (a pinned Session): it reads as that record, its state node in the band, not as "1".
      let row = list.rows[0]
      form = .status(state: row.state, history: [])
      measureLines = 2
      measure = .text(level == .statusOnly ? widgetString("status.\(["ok", "failed", "running", "waiting"].contains(row.state) ? row.state : "unknown")") : row.title)
      qualifier = level == .includePreview && s.needsYou == nil ? row.whisper : nil
      failing = row.state == "failed"
    case let .list(list):
      form = .list(list)
      let count = Int(list.count.exact ?? list.count.atLeast ?? Double(list.rows.count))
      measure = .text(list.count.exact == nil && list.count.atLeast != nil ? "\(count)+" : "\(count)")
      qualifier = list.count.coverage
      rows = level == .statusOnly ? [] : list.rows
    case .unknown:
      form = .figure
      measure = .text("–")
    }

    if ["deleted", "noAccess", "signedOut"].contains(s.state ?? "") { measureLines = 2 }
    switch s.state {
    case "deleted": measure = .text(widgetString("state.gone")); self.stamp = widgetString("state.goneHint"); question = nil
    case "noAccess": measure = .text(widgetString("state.noAccess")); self.stamp = s.source ?? stamp; question = nil
    case "signedOut": measure = .text(widgetString("state.signedOut")); self.stamp = widgetString("state.signedOutHint"); question = nil
    case "unreachable": self.stamp = activitySentence([widgetString("state.unreachable", s.source ?? kind.name), HomeFormat.clock(asOf)])
    case "empty": measure = .text(widgetString("state.noData")); qualifier = nil
    default: break
    }
    failing = !quiet && (failing || s.pendingAction?.phase == "failed")
  }

  /// "+6% vs October": direction in words and sign, never in colour (`better` only chooses words elsewhere).
  private static func deltaWords(_ s: HomeWidgetSnapshot, compare: HomeWidgetData.Comparison?) -> String? {
    guard let delta = s.delta else { return nil }
    let amount = delta.percent.map { HomeFormat.signed((abs($0) / 100).formatted(.percent.precision(.fractionLength(0...1))), negative: $0 < 0) }
      ?? HomeFormat.signed(HomeFormat.value(abs(delta.absolute), unit: s.unit, compact: true), negative: delta.absolute < 0)
    guard let label = compare?.label, !label.isEmpty else { return amount }
    return "\(amount) \(widgetString("vs", label))"
  }

  /// "$11.20 on a usual day": the usual range, said against today's reading.
  private static func usualWords(_ s: HomeWidgetSnapshot, value: Double?) -> String? {
    guard let usual = s.usual, let value else { return nil }
    let key = value > usual.high ? "usual.above" : value < usual.low ? "usual.below" : "usual.within"
    return widgetString(key)
  }

  private static func percent(_ meter: HomeWidgetData.Meter) -> String {
    guard meter.limit > 0 else { return "–" }
    return (meter.used / meter.limit).formatted(.percent.precision(.fractionLength(0)))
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
    case .accessoryInline: HomeInline(model: model)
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
        HomeFormView(form: model.form, model: model, context: context, size: .band)
          .frame(height: formHeight)
        Spacer(minLength: 8)
      }
      if let question = model.question {
        Text(question)
          .font(ActivityType.title)
          .foregroundStyle(p.primary)
          .lineLimit(isCompactForm ? 2 : 4)
          .fixedSize(horizontal: false, vertical: true)
      } else {
        HomeMeasureLine(model: model, context: context, font: measureFont)
      }
      HomeStamp(model: model, context: context)
        .padding(.top, 3)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .padding(16)
    .accessibilityElement(children: .combine)
  }

  // Medium: the small tile's column on the left, the form given the right side; Steps, Status, List and meter rows
  // take the full width under the whisper instead. Buttons sit on the last line.
  private var medium: some View {
    VStack(alignment: .leading, spacing: 0) {
      if isWideForm {
        HomeWhisper(model: model, context: context, trailing: windowWords)
        Spacer(minLength: 6)
        if let question = model.question, !listForm {
          Text(question).font(ActivityType.title).foregroundStyle(p.primary).lineLimit(2).padding(.bottom, 8)
        }
        if !(model.question != nil && model.form.isLoneNode) {
          HomeFormView(form: model.form, model: model, context: context, size: .wide)
            .frame(maxHeight: listForm ? .infinity : 44, alignment: .topLeading)
        }
        Spacer(minLength: 6)
        bottomLine
      } else {
        HStack(alignment: .top, spacing: 14) {
          VStack(alignment: .leading, spacing: 0) {
            HomeWhisper(model: model, context: context)
            Spacer(minLength: 6)
            if let question = model.question {
              Text(question).font(ActivityType.title).foregroundStyle(p.primary).lineLimit(3)
            } else {
              HomeMeasureLine(model: model, context: context, font: ActivityType.heroMeasure, stacked: true)
            }
            Spacer(minLength: 4)
            if model.actions.isEmpty || !context.allowsButtons { HomeStamp(model: model, context: context) }
          }
          .frame(maxWidth: 150, maxHeight: .infinity, alignment: .topLeading)
          HomeFormView(form: model.form, model: model, context: context, size: .side)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        if context.allowsButtons, !model.actions.isEmpty {
          HomeActionRow(actions: model.actions, source: "HappierWidget.\(model.kind.rawValue)", palette: context.palette).padding(.top, 8)
        }
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .padding(16)
  }

  // Large: whisper, the measure as the hero, then the form fills every point down to the stamp, so the lower half is
  // never left empty. Lists show six rows; the rest say how many more.
  private var large: some View {
    VStack(alignment: .leading, spacing: 0) {
      HomeWhisper(model: model, context: context, trailing: listForm ? nil : windowWords)
      if let question = model.question, !listForm {
        Text(question).font(ActivityType.askTitle).foregroundStyle(p.primary).lineLimit(3).padding(.top, 14)
      } else {
        HomeMeasureLine(model: model, context: context, font: ActivityType.standByMeasure)
          .padding(.top, 14)
      }
      HomeFormView(form: model.form, model: model, context: context, size: .hero)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .padding(.top, 14)
      bottomLine.padding(.top, 10)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .padding(16)
  }

  /// The stamp, or the buttons with the stamp above them.
  @ViewBuilder
  private var bottomLine: some View {
    if context.allowsButtons, !model.actions.isEmpty {
      VStack(alignment: .leading, spacing: 8) {
        if context.isLarge { HomeStamp(model: model, context: context) }
        else if !listForm, model.question == nil {
          HomeMeasureLine(model: model, context: context, font: ActivityType.title)
        }
        HomeActionRow(actions: model.actions, source: "HappierWidget.\(model.kind.rawValue)", palette: context.palette)
      }
    } else if context.isLarge || listForm || meterRows {
      HomeStamp(model: model, context: context)
    } else {
      // Medium Steps and Status: the measure and the stamp share the last line.
      HStack(alignment: .firstTextBaseline) {
        HomeMeasureLine(model: model, context: context, font: ActivityType.title).layoutPriority(1)
        Spacer(minLength: 8)
        HomeStamp(model: model, context: context)
      }
    }
  }

  private var isCompactForm: Bool {
    if case .steps = model.form { return true }
    return false
  }

  private var isWideForm: Bool {
    switch model.form {
    case .steps, .status, .list: return true
    case let .meter(meter, _): return (meter.rows?.count ?? 0) > 1
    default: return false
    }
  }

  private var listForm: Bool { if case .list = model.form { return true } else { return false } }
  private var meterRows: Bool { if case let .meter(meter, _) = model.form { return (meter.rows?.count ?? 0) > 1 } else { return false } }

  /// A list says its count at the whisper line's end ("11", "40+"); the rows below are its head.
  private var windowWords: String? {
    guard listForm, case let .text(count) = model.measure else { return nil }
    return count
  }

  private var formHeight: CGFloat {
    switch model.form {
    case .steps: return 12
    case .meter: return 56
    case .list: return 44
    default: return 44
    }
  }

  private var measureFont: Font {
    if case .text = model.measure, model.form.isWordMeasure { return ActivityType.title }
    return ActivityType.heroNumber
  }
}

private extension HomeForm {
  /// A status with no history draws one node.
  var isLoneNode: Bool { if case let .status(_, history) = self { return history.isEmpty } else { return false } }

  /// Forms whose measure is a word ("Passing", "Failed at Test") rather than a number.
  var isWordMeasure: Bool {
    switch self {
    case .steps, .status, .placeholder: return true
    default: return false
    }
  }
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
        if model.waitingSince != nil {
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

/// The reading and its qualifier on one baseline. A sensitive reading is hidden until the phone unlocks.
struct HomeMeasureLine: View {
  let model: HomeTileModel
  let context: HomeTileContext
  let font: Font
  var stacked = false

  var body: some View {
    let p = context.palette
    HomeSensitive(sensitive: model.sensitive, context: context) {
      let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 6))
      layout {
        measureText
          .font(font)
          .foregroundStyle(model.failing ? p.dangerText : p.primary)
          .lineLimit(model.measureLines)
          .minimumScaleFactor(model.measureLines > 1 ? 1 : 0.6)
        if let qualifier = model.qualifier, !qualifier.isEmpty {
          Text(qualifier).font(ActivityType.stateLine).foregroundStyle(p.secondary).lineLimit(1)
        }
      }
    } hidden: {
      Text(widgetString("state.unlock")).font(ActivityType.title).foregroundStyle(p.primary).lineLimit(1)
    }
  }

  @ViewBuilder
  private var measureText: some View {
    switch model.measure {
    case let .text(text): Text(text).monospacedDigit()
    case let .clock(since): Text(timerInterval: since...since.addingTimeInterval(24 * 3600), countsDown: false).monospacedDigit()
    case let .countdown(to):
      Text(widgetString("meter.resetsIn") + " ").font(ActivityType.stateLine).foregroundColor(context.palette.secondary)
        + Text(timerInterval: context.now...max(to, context.now), countsDown: true).monospacedDigit()
    case .none: Text(model.name)
    }
  }
}

/// The timestamp sentence; small tiles carry the wait at its end so the name never truncates.
struct HomeStamp: View {
  let model: HomeTileModel
  let context: HomeTileContext

  var body: some View {
    let p = context.palette
    HStack(spacing: 4) {
      Text(model.stamp).font(ActivityType.smallLine).foregroundStyle(p.tertiary).lineLimit(1)
      if context.isSmall, let since = model.waitingSince, !model.stale {
        Spacer(minLength: 4)
        HomeWait(since: since, now: context.now, font: ActivityType.smallTitle, palette: p)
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
        Text(timerInterval: since...since.addingTimeInterval(24 * 3600), countsDown: false)
          .multilineTextAlignment(.trailing)
          .frame(maxWidth: 56, alignment: .trailing)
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
      HomeListForm(list: list, model: model, context: context, size: size)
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
    var segments: [[HomeWidgetData.Point]] {
      var runs: [[HomeWidgetData.Point]] = [[]]
      for point in points {
        if point.v == nil { if !(runs.last?.isEmpty ?? true) { runs.append([]) } } else { runs[runs.count - 1].append(point) }
      }
      return runs.filter { !$0.isEmpty }
    }

    var last: HomeWidgetData.Point? { points.last { $0.v != nil } }

    /// Time runs to now: the right edge is the moment the tile renders while the window is open.
    var xDomain: ClosedRange<Double> {
      let first = points.first?.t ?? window?.start ?? 0
      let lastT = points.last?.t ?? first
      let nowMs = now.timeIntervalSince1970 * 1000
      let edge = max(lastT, min(nowMs, window?.end ?? lastT))
      return first...max(edge, first + 1)
    }

    var yDomain: ClosedRange<Double> {
      var values = points.compactMap(\.v) + compare.compactMap(\.v) + limits.map(\.v)
      if let usual { values += [usual.low, usual.high] }
      guard var low = values.min(), var high = values.max() else { return 0...1 }
      if zeroBased { low = min(low, 0) }
      if high == low { high = low + 1 }
      let pad = (high - low) * 0.08
      return (zeroBased && low >= 0 ? low : low - pad)...(high + pad)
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
      if showsEnds, let first = model.points.first {
        HStack {
          Text(Date(timeIntervalSince1970: first.t / 1000), format: .dateTime.month(.abbreviated).day())
          Spacer()
          Text(Date(timeIntervalSince1970: model.xDomain.upperBound / 1000), format: .dateTime.month(.abbreviated).day())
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
      // The usual band is context for a reading with room around it; a small tile keeps only the line.
      if showsEnds, let usual = model.usual {
        RectangleMark(xStart: .value("t", model.xDomain.lowerBound), xEnd: .value("t", model.xDomain.upperBound),
                      yStart: .value("v", usual.low), yEnd: .value("v", usual.high))
          .foregroundStyle(palette.primary.opacity(0.045))
      }
      ForEach(Array(model.limits.enumerated()), id: \.offset) { _, limit in
        RuleMark(y: .value("v", limit.v))
          .foregroundStyle(palette.tertiary)
          .lineStyle(StrokeStyle(lineWidth: 1, dash: [3, 3]))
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

    var yMax: Double { max(buckets.compactMap(\.v).max() ?? 1, 1e-9) * 1.05 }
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
      if showsEnds, let first = model.buckets.first, let last = model.buckets.last {
        HStack {
          Text(Date(timeIntervalSince1970: first.t / 1000), format: .dateTime.month(.abbreviated).day())
          Spacer()
          Text(Date(timeIntervalSince1970: last.t / 1000), format: .dateTime.month(.abbreviated).day())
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
    let rows = meter.rows ?? []
    if rows.count > 1, size != .band {
      VStack(alignment: .leading, spacing: size == .hero ? 14 : 8) {
        ForEach(Array(rows.prefix(3).enumerated()), id: \.offset) { _, row in
          HomeMeterBar(meter: row, paceAt: paceAt, palette: palette, stale: stale)
        }
        if size == .hero { Spacer(minLength: 0) }
      }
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
          Text(timerInterval: paceAt...reset, countsDown: true)
            .font(ActivityType.smallLine).monospacedDigit().foregroundStyle(palette.tertiary)
            .frame(maxWidth: 52, alignment: .trailing)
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
        VStack(alignment: .leading, spacing: 9) {
          ForEach(Array(rail.states.enumerated()), id: \.offset) { index, state in
            let lit = state == .current || state == .held || state == .failed
            HStack(spacing: 10) {
              ActivityNodeView(state: state, size: 10, palette: palette)
              Text(rail.names.indices.contains(index) ? rail.names[index] ?? "" : "")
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
        Spacer(minLength: 0)
      }
    }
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
          .frame(height: size == .hero ? 44 : 22)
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
        Circle().fill(palette.dangerMark)
        Image(systemName: "xmark").font(.system(size: 8, weight: .heavy)).foregroundStyle(palette.plane)
      default: Circle().strokeBorder(palette.tertiary, style: StrokeStyle(lineWidth: 1.5, dash: [2, 2]))
      }
    }
    .widgetAccentable()
  }
}

/// History ticks, newest at the right edge: a pass is a short tick, a failure stands full height, a running check is
/// a hollow tick, no data is a dot. Failure still reads once accented rendering turns rose to ink.
struct HomeTicks: View {
  let history: [HomeWidgetData.History]
  let palette: ActivityPalette

  var body: some View {
    GeometryReader { proxy in
      let fit = max(Int(proxy.size.width / 4), 1)
      let shown = Array(history.suffix(fit))
      HStack(alignment: .bottom, spacing: 2) {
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
  let size: HomeFormSize

  var body: some View {
    let p = context.palette
    switch size {
    case .band:
      // The kind's islands form at small size: a seal for reviews, the receding queue for everything else.
      HStack(spacing: 10) {
        if model.kind == .reviews {
          ActivitySealView(seal: ActivitySeal(owed: model.waitingSince != nil, findings: list.rows.count), size: 26, palette: p)
            .widgetAccentable()
        } else if model.kind == .status {
          HStack(spacing: 4) { ForEach(Array(list.rows.prefix(8).enumerated()), id: \.offset) { _, row in HomeStatusNode(state: row.state, palette: p).frame(width: 9, height: 9) } }
        } else {
          ActivityQueueBars(width: 22, palette: p).widgetAccentable()
        }
        if let head = model.rows.first {
          Text(head.title).font(ActivityType.smallTitle).foregroundStyle(p.primary).lineLimit(2)
        }
        Spacer(minLength: 0)
      }
    default:
      let limit = size == .hero ? 6 : 2
      let rows = Array(model.rows.prefix(limit))
      let more = Int(list.count.exact ?? list.count.atLeast ?? Double(list.rows.count)) - rows.count
      VStack(alignment: .leading, spacing: size == .hero ? 12 : 8) {
        ForEach(Array(rows.enumerated()), id: \.offset) { index, row in
          HomeListRow(row: row, context: context, lead: index == 0)
        }
        if more > 0 {
          Text(widgetString("list.more", Int64(more))).font(ActivityType.smallLine).foregroundStyle(p.tertiary)
        }
        if size == .hero { Spacer(minLength: 0) }
      }
    }
  }
}

/// One record: its state node, its title and whisper, its age; the head row leads in full ink.
struct HomeListRow: View {
  let row: HomeWidgetData.Row
  let context: HomeTileContext
  var lead = false

  var body: some View {
    let p = context.palette
    HStack(alignment: .firstTextBaseline, spacing: 10) {
      ZStack {
        if row.needsYou == true {
          Circle().fill(p.attention).frame(width: 7, height: 7).widgetAccentable()
        } else {
          HomeStatusNode(state: row.state, palette: p).frame(width: 8, height: 8)
        }
      }
      .frame(width: 10)
      VStack(alignment: .leading, spacing: 1) {
        Text(row.title).font(ActivityType.rowTitle).foregroundStyle(lead ? p.primary : p.primary.opacity(0.92)).lineLimit(1)
        if let whisper = row.whisper, !whisper.isEmpty {
          Text(whisper).font(ActivityType.smallLine).foregroundStyle(p.secondary).lineLimit(1)
        }
      }
      Spacer(minLength: 6)
      if let share = row.share {
        Capsule().fill(p.primary).frame(width: max(CGFloat(share) * 40, 2), height: 2).frame(width: 40, alignment: .leading)
      }
      Text(HomeFormat.age(Date(timeIntervalSince1970: row.since / 1000), now: context.now))
        .font(ActivityType.smallLine).monospacedDigit()
        .foregroundStyle(row.needsYou == true ? p.attention : p.tertiary)
    }
  }
}

// MARK: Figure (T1)

/// A number needs no chart. Medium and large add the usual range as a bullet: a faint band with the reading's tick.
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
          HomeBullet(value: value, usual: usual, palette: p).frame(height: 12)
        } hidden: {
          HomeFlatLine(palette: p).frame(height: 8)
        }
        HStack {
          Text(HomeFormat.value(usual.low, unit: model.unit, compact: true))
          Spacer()
          Text(HomeFormat.value(usual.high, unit: model.unit, compact: true))
        }
        .font(.system(size: 10, weight: .medium))
        .foregroundStyle(p.tertiary)
        .privacySensitive(model.sensitive)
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
    .accessibilityLabel("\(model.name), \(model.measureWords)")
  }
}

struct HomeRectangular: View {
  let model: HomeTileModel
  let context: HomeTileContext

  var body: some View {
    let p = context.palette
    VStack(alignment: .leading, spacing: 1) {
      HStack(spacing: 5) {
        Image(systemName: model.waitingSince != nil ? "circle.fill" : model.glyph)
          .font(.system(size: model.waitingSince != nil ? 7 : 11, weight: .semibold))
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
            HomeLineChart(model: chart, palette: p, showsEnds: false).frame(height: 14)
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

  var body: some View {
    let words = model.question ?? (model.sensitive ? widgetString("state.unlock") : model.measureWords)
    Label("\(model.name) · \(words)", systemImage: model.glyph)
  }
}

extension HomeTileModel {
  /// The measure in words, for accessories and VoiceOver.
  var measureWords: String {
    switch measure {
    case let .text(text): return text
    case let .clock(since): return HomeFormat.age(since, now: Date())
    case let .countdown(to): return HomeFormat.clock(to)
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
