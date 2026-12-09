// The widget gallery: seven configurable kinds (Workflow, Sessions, Triage, Reviews, Usage, Status, Metric), each with
// its own picker. Design basis: .happier/design-lab/widgets-lab-1130 (JUDGEMENT.md §3–§5, DECISIONS.md).
//
// Data (App Group v1, written by the app; contract in apps/ui/sources/activity/adapters/ios/widgets/homeWidgetData.ts):
// - `happier-home-widgets-v1/entities-<kind>.json` `{v:1, entities:[{id, title, subtitle, kind, needsYou, recency}]}`:
//   what each picker offers, "needs you" first. The picker reads it here, in the extension, never from the app.
// - `happier-home-widgets-v1/snapshot-<kind>-<placementId>.json`: one pinned subject, already projected for privacy
//   (the T1–T7 envelope `projectHomeWidgetSnapshot` builds). Times are milliseconds since 1970.
// - `happier-home-widgets-v1/placements.json` `{v:1, placements:[{id, kind, entityId, showSensitive}]}`: what is
//   installed. Only this extension writes it, as one atomic replacement, so the app projects only pinned subjects.
// The Sessions kind with no Session chosen draws the Session attention snapshot (the island's forms,
// HappierActivityWidgets.swift) the runtime already writes under this kind's name; a chosen Session is a pin like any
// other kind's. Contract: docs/surface-states.md "Configurable iOS Home Screen widgets".
// Buttons hand off through the Live Activity's authenticated interaction (unlock first); the app owns the effect.

import AppIntents
import SwiftUI
import WidgetKit
internal import ExpoWidgets

// MARK: - Kinds

enum HomeWidgetKind: String, CaseIterable {
  case workflow, sessions, triage, reviews, usage, status, metric

  /// The WidgetKit kind. Sessions keeps the name the runtime already writes its snapshot under and reloads.
  var widgetKind: String {
    switch self {
    case .workflow: return "HappierWorkflowWidget"
    case .sessions: return "HappierSessionsWidget"
    case .triage: return "HappierTriageWidget"
    case .reviews: return "HappierReviewsWidget"
    case .usage: return "HappierUsageWidget"
    case .status: return "HappierStatusWidget"
    case .metric: return "HappierMetricWidget"
    }
  }

  /// The kind's glyph in the closed set, for the whisper line before a snapshot names its own.
  var glyph: String {
    switch self {
    case .workflow: return "arrow.triangle.branch"
    case .sessions: return "terminal"
    case .triage: return "tray"
    case .reviews: return "checkmark.seal"
    case .usage: return "chart.bar"
    case .status: return "waveform.path.ecg"
    case .metric: return "chart.xyaxis.line"
    }
  }

  var name: String { liveActivityString("liveActivity.widget.\(rawValue)") }
  var summary: String { liveActivityString("liveActivity.widget.\(rawValue).description") }
}

// MARK: - App Group files

/// One subject a picker offers (`projectHomeWidgetEntity`).
struct HomeWidgetEntityRecord: Decodable, Hashable {
  let id: String
  let title: String
  let subtitle: String?
  let agentId: String?
  let needsYou: Bool?
  let recency: Double?
}

enum HomeWidgetFiles {
  private static let version = 1
  static let decoder = JSONDecoder()
  static let encoder = JSONEncoder()

  static let directory: URL? = {
    guard let group = Bundle.main.object(forInfoDictionaryKey: "ExpoWidgetsAppGroupIdentifier") as? String else { return nil }
    return FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)?
      .appendingPathComponent("happier-home-widgets-v1", isDirectory: true)
  }()

  private struct EntityList: Decodable {
    let v: Int
    let entities: [HomeWidgetEntityRecord]
  }

  /// The picker's list for a kind, or nil when the app has not written one yet (never opened since install).
  static func entities(_ kind: HomeWidgetKind) -> [HomeWidgetEntityRecord]? {
    guard let url = directory?.appendingPathComponent("entities-\(kind.rawValue).json"),
          let data = try? Data(contentsOf: url),
          let list = try? decoder.decode(EntityList.self, from: data), list.v == version else { return nil }
    return list.entities
  }

  static func snapshot(_ kind: HomeWidgetKind, placement: String) -> HomeWidgetSnapshot? {
    guard let url = directory?.appendingPathComponent("snapshot-\(kind.rawValue)-\(placement).json"),
          let data = try? Data(contentsOf: url),
          var snapshot = try? decoder.decode(HomeWidgetSnapshot.self, from: data), snapshot.v == version else { return nil }
    if let subject = snapshot.route, let quietURL = quietURL(subject),
       let data = try? Data(contentsOf: quietURL),
       let quiet = try? decoder.decode(HomeWidgetQuietPeriod.self, from: data), quiet.subject == subject {
      snapshot.quietUntil = quiet.quietUntil
    }
    return snapshot
  }

  private static func isLowercaseSha256Hex(_ value: String) -> Bool {
    guard value.utf8.count == 64 else { return false }
    for byte in value.utf8 {
      let isDigit = byte >= 0x30 && byte <= 0x39
      let isLowerHex = byte >= 0x61 && byte <= 0x66
      if !isDigit && !isLowerHex { return false }
    }
    return true
  }

  static func quietURL(_ subject: String) -> URL? {
    guard isLowercaseSha256Hex(subject) else { return nil }
    return directory?.appendingPathComponent("quiet-\(subject).json")
  }

  /// Two tiles pinned to the same subject with the same amounts choice share one snapshot. The id fits the app's
  /// `[A-Za-z0-9_-]{1,64}`: 60 hex characters of the subject plus the amounts choice.
  static func placementId(entityId: String, showSensitive: Bool) -> String {
    "\(entityId.prefix(60))-\(showSensitive ? "s" : "h")"
  }

  private struct Placement: Encodable, Hashable {
    let id: String
    let kind: String
    let entityId: String
    let showSensitive: Bool
  }

  /// Rewrites `placements.json` from what WidgetKit says is installed. Every timeline request calls it, so adding,
  /// re-pinning or removing a tile reaches the app on its next publish.
  @available(iOS 17.0, *)
  static func recordPlacements() async {
    let result = await withCheckedContinuation { continuation in WidgetCenter.shared.getCurrentConfigurations { continuation.resume(returning: $0) } }
    guard let directory, case let .success(infos) = result else { return }
    var placements = Set<Placement>()
    for info in infos {
      guard let pin = HomeWidgetPin.read(info) else { continue }
      // The app rejects the whole file on any malformed entry, so only well-formed subject ids go in.
      guard isLowercaseSha256Hex(pin.entityId) else { continue }
      placements.insert(Placement(
        id: placementId(entityId: pin.entityId, showSensitive: pin.showSensitive),
        kind: pin.kind.rawValue, entityId: pin.entityId, showSensitive: pin.showSensitive
      ))
    }
    let sorted = placements.sorted { ($0.kind, $0.id) < ($1.kind, $1.id) }
    struct File: Encodable { let v: Int; let placements: [Placement] }
    guard let data = try? encoder.encode(File(v: version, placements: sorted)) else { return }
    let url = directory.appendingPathComponent("placements.json")
    if (try? Data(contentsOf: url)) == data { return }
    try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    try? data.write(to: url, options: .atomic)
  }
}

struct HomeWidgetQuietPeriod: Codable {
  let subject: String
  let quietUntil: Double
}

@available(iOS 17.0, *)
struct HomeWidgetLaterTodayIntent: AppIntent {
  static var title: LocalizedStringResource = LocalizedStringResource("liveActivity.widget.action.laterToday", table: "LiveActivity")
  static var isDiscoverable: Bool = false
  static var authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  @Parameter(title: "Subject")
  var subject: String

  init() {}
  init(subject: String) { self.subject = subject }

  func perform() async throws -> some IntentResult {
    guard let url = HomeWidgetFiles.quietURL(subject),
          let midnight = Calendar.autoupdatingCurrent.dateInterval(of: .day, for: Date())?.end else {
      throw CocoaError(.fileWriteInvalidFileName)
    }
    let period = HomeWidgetQuietPeriod(subject: subject, quietUntil: midnight.timeIntervalSince1970 * 1000)
    try HomeWidgetFiles.encoder.encode(period).write(to: url, options: .atomic)
    WidgetCenter.shared.reloadAllTimelines()
    return .result()
  }
}

/// What one installed tile is pinned to, read back from its configuration.
struct HomeWidgetPin {
  let kind: HomeWidgetKind
  let entityId: String
  let showSensitive: Bool

  @available(iOS 17.0, *)
  static func read(_ info: WidgetInfo) -> HomeWidgetPin? {
    func pin<I: HomeWidgetIntent>(_ type: I.Type) -> HomeWidgetPin? {
      guard let intent = info.widgetConfigurationIntent(of: type), let id = intent.subjectId else { return nil }
      return HomeWidgetPin(kind: I.kind, entityId: id, showSensitive: intent.showSensitive)
    }
    switch info.kind {
    case HomeWidgetKind.workflow.widgetKind: return pin(WorkflowWidgetIntent.self)
    case HomeWidgetKind.sessions.widgetKind: return pin(SessionsWidgetIntent.self)
    case HomeWidgetKind.triage.widgetKind: return pin(TriageWidgetIntent.self)
    case HomeWidgetKind.reviews.widgetKind: return pin(ReviewsWidgetIntent.self)
    case HomeWidgetKind.usage.widgetKind: return pin(UsageWidgetIntent.self)
    case HomeWidgetKind.status.widgetKind: return pin(StatusWidgetIntent.self)
    case HomeWidgetKind.metric.widgetKind: return pin(MetricWidgetIntent.self)
    default: return nil
    }
  }
}

// MARK: - Picker: one entity and query per kind (AppIntents needs concrete types), sharing one reader

/// The shared shape of every kind's subject, so the queries below are one line each.
protocol HomeWidgetSubject: AppEntity where ID == String {
  static var kind: HomeWidgetKind { get }
  init(record: HomeWidgetEntityRecord)
  var record: HomeWidgetEntityRecord { get }
}

extension HomeWidgetSubject {
  var id: String { record.id }

  /// The row says the subject's current state ("Passed at 6:02 · daily at 2:00") so the person picks the thing, not
  /// a name. What needs you is said by its section ("Needs you now"), never by a system-tinted mark.
  var displayRepresentation: DisplayRepresentation {
    DisplayRepresentation(
      title: "\(record.title)",
      subtitle: record.subtitle.flatMap { $0.isEmpty ? nil : "\($0)" },
      image: agentMark ?? .init(systemName: Self.kind.glyph)
    )
  }

  /// A Session's row leads with its Agent's mark, in ink, as on the island; a record without one keeps the kind's glyph.
  private var agentMark: DisplayRepresentation.Image? {
    guard let key = record.agentId, !key.isEmpty else { return nil }
    let name = "agent-mark-\(key)"
    guard ActivityMarkAssetCache.exists(name) else { return nil }
    return DisplayRepresentation.Image(named: name, isTemplate: true)
  }
}

enum HomeWidgetSubjectReader {
  static func all<E: HomeWidgetSubject>(_ type: E.Type) -> [E] {
    (HomeWidgetFiles.entities(E.kind) ?? []).map(E.init(record:))
  }

  static func entities<E: HomeWidgetSubject>(for identifiers: [String], _ type: E.Type) -> [E] {
    let wanted = Set(identifiers)
    return all(type).filter { wanted.contains($0.id) }
  }

  /// Search: the title or the state line, matched the way the system's own search fields match.
  @available(iOS 17.0, *)
  static func matching<E: HomeWidgetSubject>(_ string: String, _ type: E.Type) -> IntentItemCollection<E> {
    let query = string.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !query.isEmpty else { return suggested(type) }
    return IntentItemCollection(items: all(type).filter {
      $0.record.title.localizedStandardContains(query) || ($0.record.subtitle ?? "").localizedStandardContains(query)
    })
  }

  /// "Needs you now" first, then the rest in the app's order (most recent first).
  @available(iOS 17.0, *)
  static func suggested<E: HomeWidgetSubject>(_ type: E.Type) -> IntentItemCollection<E> {
    let subjects = all(type)
    let urgent = subjects.filter { $0.record.needsYou == true }
    let rest = subjects.filter { $0.record.needsYou != true }
    var sections: [IntentItemSection<E>] = []
    if !urgent.isEmpty {
      sections.append(IntentItemSection(LocalizedStringResource("liveActivity.widget.picker.needsYou", table: "LiveActivity"), items: urgent.map { IntentItem($0) }))
    }
    if !rest.isEmpty {
      sections.append(IntentItemSection(LocalizedStringResource("liveActivity.widget.picker.recent", table: "LiveActivity"), items: rest.map { IntentItem($0) }))
    }
    return IntentItemCollection(sections: sections)
  }

  /// A new tile never starts empty: what needs you, else the most recent.
  static func defaultSubject<E: HomeWidgetSubject>(_ type: E.Type) -> E? {
    let subjects = all(type)
    return subjects.first { $0.record.needsYou == true } ?? subjects.first
  }
}

@available(iOS 17.0, *)
struct WorkflowWidgetSubject: HomeWidgetSubject {
  static let kind = HomeWidgetKind.workflow
  static let typeDisplayRepresentation = TypeDisplayRepresentation(name: LocalizedStringResource("liveActivity.widget.workflow", table: "LiveActivity"))
  static let defaultQuery = WorkflowWidgetQuery()
  let record: HomeWidgetEntityRecord
  init(record: HomeWidgetEntityRecord) { self.record = record }
}

@available(iOS 17.0, *)
struct WorkflowWidgetQuery: EntityStringQuery {
  func entities(for identifiers: [String]) async throws -> [WorkflowWidgetSubject] { HomeWidgetSubjectReader.entities(for: identifiers, WorkflowWidgetSubject.self) }
  func entities(matching string: String) async throws -> IntentItemCollection<WorkflowWidgetSubject> { HomeWidgetSubjectReader.matching(string, WorkflowWidgetSubject.self) }
  func suggestedEntities() async throws -> IntentItemCollection<WorkflowWidgetSubject> { HomeWidgetSubjectReader.suggested(WorkflowWidgetSubject.self) }
  func defaultResult() async -> WorkflowWidgetSubject? { HomeWidgetSubjectReader.defaultSubject(WorkflowWidgetSubject.self) }
}

@available(iOS 17.0, *)
struct SessionsWidgetSubject: HomeWidgetSubject {
  static let kind = HomeWidgetKind.sessions
  static let typeDisplayRepresentation = TypeDisplayRepresentation(name: LocalizedStringResource("liveActivity.widget.sessions", table: "LiveActivity"))
  static let defaultQuery = SessionsWidgetQuery()
  let record: HomeWidgetEntityRecord
  init(record: HomeWidgetEntityRecord) { self.record = record }
}

@available(iOS 17.0, *)
struct SessionsWidgetQuery: EntityStringQuery {
  func entities(for identifiers: [String]) async throws -> [SessionsWidgetSubject] { HomeWidgetSubjectReader.entities(for: identifiers, SessionsWidgetSubject.self) }
  func entities(matching string: String) async throws -> IntentItemCollection<SessionsWidgetSubject> { HomeWidgetSubjectReader.matching(string, SessionsWidgetSubject.self) }
  func suggestedEntities() async throws -> IntentItemCollection<SessionsWidgetSubject> { HomeWidgetSubjectReader.suggested(SessionsWidgetSubject.self) }
  // Sessions start on every Session (the attention list); choosing one Session pins it.
  func defaultResult() async -> SessionsWidgetSubject? { nil }
}

@available(iOS 17.0, *)
struct TriageWidgetSubject: HomeWidgetSubject {
  static let kind = HomeWidgetKind.triage
  static let typeDisplayRepresentation = TypeDisplayRepresentation(name: LocalizedStringResource("liveActivity.widget.triage", table: "LiveActivity"))
  static let defaultQuery = TriageWidgetQuery()
  let record: HomeWidgetEntityRecord
  init(record: HomeWidgetEntityRecord) { self.record = record }
}

@available(iOS 17.0, *)
struct TriageWidgetQuery: EntityStringQuery {
  func entities(for identifiers: [String]) async throws -> [TriageWidgetSubject] { HomeWidgetSubjectReader.entities(for: identifiers, TriageWidgetSubject.self) }
  func entities(matching string: String) async throws -> IntentItemCollection<TriageWidgetSubject> { HomeWidgetSubjectReader.matching(string, TriageWidgetSubject.self) }
  func suggestedEntities() async throws -> IntentItemCollection<TriageWidgetSubject> { HomeWidgetSubjectReader.suggested(TriageWidgetSubject.self) }
  func defaultResult() async -> TriageWidgetSubject? { HomeWidgetSubjectReader.defaultSubject(TriageWidgetSubject.self) }
}

@available(iOS 17.0, *)
struct ReviewsWidgetSubject: HomeWidgetSubject {
  static let kind = HomeWidgetKind.reviews
  static let typeDisplayRepresentation = TypeDisplayRepresentation(name: LocalizedStringResource("liveActivity.widget.reviews", table: "LiveActivity"))
  static let defaultQuery = ReviewsWidgetQuery()
  let record: HomeWidgetEntityRecord
  init(record: HomeWidgetEntityRecord) { self.record = record }
}

@available(iOS 17.0, *)
struct ReviewsWidgetQuery: EntityStringQuery {
  func entities(for identifiers: [String]) async throws -> [ReviewsWidgetSubject] { HomeWidgetSubjectReader.entities(for: identifiers, ReviewsWidgetSubject.self) }
  func entities(matching string: String) async throws -> IntentItemCollection<ReviewsWidgetSubject> { HomeWidgetSubjectReader.matching(string, ReviewsWidgetSubject.self) }
  func suggestedEntities() async throws -> IntentItemCollection<ReviewsWidgetSubject> { HomeWidgetSubjectReader.suggested(ReviewsWidgetSubject.self) }
  func defaultResult() async -> ReviewsWidgetSubject? { HomeWidgetSubjectReader.defaultSubject(ReviewsWidgetSubject.self) }
}

@available(iOS 17.0, *)
struct UsageWidgetSubject: HomeWidgetSubject {
  static let kind = HomeWidgetKind.usage
  static let typeDisplayRepresentation = TypeDisplayRepresentation(name: LocalizedStringResource("liveActivity.widget.usage", table: "LiveActivity"))
  static let defaultQuery = UsageWidgetQuery()
  let record: HomeWidgetEntityRecord
  init(record: HomeWidgetEntityRecord) { self.record = record }
}

@available(iOS 17.0, *)
struct UsageWidgetQuery: EntityStringQuery {
  func entities(for identifiers: [String]) async throws -> [UsageWidgetSubject] { HomeWidgetSubjectReader.entities(for: identifiers, UsageWidgetSubject.self) }
  func entities(matching string: String) async throws -> IntentItemCollection<UsageWidgetSubject> { HomeWidgetSubjectReader.matching(string, UsageWidgetSubject.self) }
  func suggestedEntities() async throws -> IntentItemCollection<UsageWidgetSubject> { HomeWidgetSubjectReader.suggested(UsageWidgetSubject.self) }
  func defaultResult() async -> UsageWidgetSubject? { HomeWidgetSubjectReader.defaultSubject(UsageWidgetSubject.self) }
}

@available(iOS 17.0, *)
struct StatusWidgetSubject: HomeWidgetSubject {
  static let kind = HomeWidgetKind.status
  static let typeDisplayRepresentation = TypeDisplayRepresentation(name: LocalizedStringResource("liveActivity.widget.status", table: "LiveActivity"))
  static let defaultQuery = StatusWidgetQuery()
  let record: HomeWidgetEntityRecord
  init(record: HomeWidgetEntityRecord) { self.record = record }
}

@available(iOS 17.0, *)
struct StatusWidgetQuery: EntityStringQuery {
  func entities(for identifiers: [String]) async throws -> [StatusWidgetSubject] { HomeWidgetSubjectReader.entities(for: identifiers, StatusWidgetSubject.self) }
  func entities(matching string: String) async throws -> IntentItemCollection<StatusWidgetSubject> { HomeWidgetSubjectReader.matching(string, StatusWidgetSubject.self) }
  func suggestedEntities() async throws -> IntentItemCollection<StatusWidgetSubject> { HomeWidgetSubjectReader.suggested(StatusWidgetSubject.self) }
  func defaultResult() async -> StatusWidgetSubject? { HomeWidgetSubjectReader.defaultSubject(StatusWidgetSubject.self) }
}

@available(iOS 17.0, *)
struct MetricWidgetSubject: HomeWidgetSubject {
  static let kind = HomeWidgetKind.metric
  static let typeDisplayRepresentation = TypeDisplayRepresentation(name: LocalizedStringResource("liveActivity.widget.metric", table: "LiveActivity"))
  static let defaultQuery = MetricWidgetQuery()
  let record: HomeWidgetEntityRecord
  init(record: HomeWidgetEntityRecord) { self.record = record }
}

@available(iOS 17.0, *)
struct MetricWidgetQuery: EntityStringQuery {
  func entities(for identifiers: [String]) async throws -> [MetricWidgetSubject] { HomeWidgetSubjectReader.entities(for: identifiers, MetricWidgetSubject.self) }
  func entities(matching string: String) async throws -> IntentItemCollection<MetricWidgetSubject> { HomeWidgetSubjectReader.matching(string, MetricWidgetSubject.self) }
  func suggestedEntities() async throws -> IntentItemCollection<MetricWidgetSubject> { HomeWidgetSubjectReader.suggested(MetricWidgetSubject.self) }
  func defaultResult() async -> MetricWidgetSubject? { HomeWidgetSubjectReader.defaultSubject(MetricWidgetSubject.self) }
}

// MARK: - Configuration intents: "which one", plus the amounts choice where money can show

@available(iOS 17.0, *)
protocol HomeWidgetIntent: WidgetConfigurationIntent {
  static var kind: HomeWidgetKind { get }
  var subjectId: String? { get }
  var subjectTitle: String? { get }
  /// The per-tile opt-out from hiding money on a locked phone and in StandBy (DECISIONS §3).
  var showSensitive: Bool { get }
}

@available(iOS 17.0, *)
struct WorkflowWidgetIntent: HomeWidgetIntent {
  static let kind = HomeWidgetKind.workflow
  static let title = LocalizedStringResource("liveActivity.widget.workflow", table: "LiveActivity")
  static let description = IntentDescription(LocalizedStringResource("liveActivity.widget.workflow.description", table: "LiveActivity"))
  @Parameter(title: LocalizedStringResource("liveActivity.widget.workflow", table: "LiveActivity")) var subject: WorkflowWidgetSubject?
  var subjectId: String? { subject?.id }
  var subjectTitle: String? { subject?.record.title }
  var showSensitive: Bool { false }
  init() {}
}

@available(iOS 17.0, *)
struct SessionsWidgetIntent: HomeWidgetIntent {
  static let kind = HomeWidgetKind.sessions
  static let title = LocalizedStringResource("liveActivity.widget.sessions", table: "LiveActivity")
  static let description = IntentDescription(LocalizedStringResource("liveActivity.widget.sessions.description", table: "LiveActivity"))
  @Parameter(title: LocalizedStringResource("liveActivity.widget.sessions.scope", table: "LiveActivity")) var subject: SessionsWidgetSubject?
  var subjectId: String? { subject?.id }
  var subjectTitle: String? { subject?.record.title }
  var showSensitive: Bool { false }
  init() {}
}

@available(iOS 17.0, *)
struct TriageWidgetIntent: HomeWidgetIntent {
  static let kind = HomeWidgetKind.triage
  static let title = LocalizedStringResource("liveActivity.widget.triage", table: "LiveActivity")
  static let description = IntentDescription(LocalizedStringResource("liveActivity.widget.triage.description", table: "LiveActivity"))
  @Parameter(title: LocalizedStringResource("liveActivity.widget.triage", table: "LiveActivity")) var subject: TriageWidgetSubject?
  var subjectId: String? { subject?.id }
  var subjectTitle: String? { subject?.record.title }
  var showSensitive: Bool { false }
  init() {}
}

@available(iOS 17.0, *)
struct ReviewsWidgetIntent: HomeWidgetIntent {
  static let kind = HomeWidgetKind.reviews
  static let title = LocalizedStringResource("liveActivity.widget.reviews", table: "LiveActivity")
  static let description = IntentDescription(LocalizedStringResource("liveActivity.widget.reviews.description", table: "LiveActivity"))
  @Parameter(title: LocalizedStringResource("liveActivity.widget.reviews", table: "LiveActivity")) var subject: ReviewsWidgetSubject?
  var subjectId: String? { subject?.id }
  var subjectTitle: String? { subject?.record.title }
  var showSensitive: Bool { false }
  init() {}
}

@available(iOS 17.0, *)
struct UsageWidgetIntent: HomeWidgetIntent {
  static let kind = HomeWidgetKind.usage
  static let title = LocalizedStringResource("liveActivity.widget.usage", table: "LiveActivity")
  static let description = IntentDescription(LocalizedStringResource("liveActivity.widget.usage.description", table: "LiveActivity"))
  @Parameter(title: LocalizedStringResource("liveActivity.widget.usage", table: "LiveActivity")) var subject: UsageWidgetSubject?
  @Parameter(title: LocalizedStringResource("liveActivity.widget.showAmounts", table: "LiveActivity"), default: false) var showAmounts: Bool
  var subjectId: String? { subject?.id }
  var subjectTitle: String? { subject?.record.title }
  var showSensitive: Bool { showAmounts }
  init() {}
}

@available(iOS 17.0, *)
struct StatusWidgetIntent: HomeWidgetIntent {
  static let kind = HomeWidgetKind.status
  static let title = LocalizedStringResource("liveActivity.widget.status", table: "LiveActivity")
  static let description = IntentDescription(LocalizedStringResource("liveActivity.widget.status.description", table: "LiveActivity"))
  @Parameter(title: LocalizedStringResource("liveActivity.widget.status", table: "LiveActivity")) var subject: StatusWidgetSubject?
  var subjectId: String? { subject?.id }
  var subjectTitle: String? { subject?.record.title }
  var showSensitive: Bool { false }
  init() {}
}

@available(iOS 17.0, *)
struct MetricWidgetIntent: HomeWidgetIntent {
  static let kind = HomeWidgetKind.metric
  static let title = LocalizedStringResource("liveActivity.widget.metric", table: "LiveActivity")
  static let description = IntentDescription(LocalizedStringResource("liveActivity.widget.metric.description", table: "LiveActivity"))
  @Parameter(title: LocalizedStringResource("liveActivity.widget.metric", table: "LiveActivity")) var subject: MetricWidgetSubject?
  @Parameter(title: LocalizedStringResource("liveActivity.widget.showAmounts", table: "LiveActivity"), default: false) var showAmounts: Bool
  var subjectId: String? { subject?.id }
  var subjectTitle: String? { subject?.record.title }
  var showSensitive: Bool { showAmounts }
  init() {}
}

// MARK: - Timeline

/// What one tile draws at one moment: its pin and the pinned subject's snapshot, or the reason there is none.
struct HomeWidgetEntry: TimelineEntry {
  enum Content {
    /// The real form at rest with no values: the gallery preview and WidgetKit's placeholder.
    case preview
    /// No subject is chosen; `hasChoices` says whether the picker has anything to offer yet.
    case unconfigured(hasChoices: Bool)
    /// A subject is pinned but the app has not written its snapshot yet.
    case loading(title: String)
    /// The pinned subject is no longer in the picker's list: deleted, or no longer this person's to see.
    case gone(title: String?)
    case snapshot(HomeWidgetSnapshot)
  }

  let date: Date
  let kind: HomeWidgetKind
  let content: Content
  let relevance: TimelineEntryRelevance?

  /// The pinned subject's snapshot, used only when it is for this pin: same subject and same amounts choice.
  @available(iOS 17.0, *)
  static func content<I: HomeWidgetIntent>(for configuration: I) -> Content {
    guard let id = configuration.subjectId else {
      return .unconfigured(hasChoices: !(HomeWidgetFiles.entities(I.kind) ?? []).isEmpty)
    }
    let placement = HomeWidgetFiles.placementId(entityId: id, showSensitive: configuration.showSensitive)
    if let snapshot = HomeWidgetFiles.snapshot(I.kind, placement: placement), snapshot.route == id,
       (snapshot.showSensitive ?? false) == configuration.showSensitive {
      return .snapshot(snapshot)
    }
    if let list = HomeWidgetFiles.entities(I.kind), !list.contains(where: { $0.id == id }) {
      return .gone(title: configuration.subjectTitle)
    }
    return .loading(title: configuration.subjectTitle ?? I.kind.name)
  }
}

@available(iOS 17.0, *)
struct HomeWidgetProvider<Intent: HomeWidgetIntent>: AppIntentTimelineProvider {
  func placeholder(in context: Context) -> HomeWidgetEntry {
    HomeWidgetEntry(date: Date(), kind: Intent.kind, content: .preview, relevance: nil)
  }

  func snapshot(for configuration: Intent, in context: Context) async -> HomeWidgetEntry {
    context.isPreview && configuration.subjectId == nil
      ? placeholder(in: context)
      : entry(for: configuration, at: Date())
  }

  func timeline(for configuration: Intent, in context: Context) async -> Timeline<HomeWidgetEntry> {
    await HomeWidgetFiles.recordPlacements()
    let now = Date()
    let first = entry(for: configuration, at: now)
    var entries = [first]
    // Stale is said when it becomes true, not at the next reload: one more entry at the moment the snapshot ages out.
    // So is the end of a quiet period ("Later today"): the ask returns on its own.
    if case let .snapshot(snapshot) = first.content {
      let quietEnd = snapshot.quietUntil.map { Date(timeIntervalSince1970: $0 / 1000) }
      for moment in [snapshot.staleAt, quietEnd].compactMap({ $0 }).filter({ $0 > now }).sorted() {
        entries.append(HomeWidgetEntry(date: moment, kind: Intent.kind, content: first.content, relevance: Self.relevance(first.content, at: moment)))
      }
    }
    // The app reloads on every change it publishes; this is only the floor for a tile whose app has not run.
    return Timeline(entries: entries, policy: .after(now.addingTimeInterval(HomeWidgetSnapshot.refreshInterval)))
  }

  private func entry(for configuration: Intent, at date: Date) -> HomeWidgetEntry {
    let content = HomeWidgetEntry.content(for: configuration)
    return HomeWidgetEntry(date: date, kind: Intent.kind, content: content, relevance: Self.relevance(content, at: date))
  }

  /// The Smart Stack raises what waits on you, then what failed until it is seen (JUDGEMENT §3.4).
  static func relevance(_ content: HomeWidgetEntry.Content, at date: Date) -> TimelineEntryRelevance? {
    guard case let .snapshot(snapshot) = content else { return nil }
    if snapshot.isQuiet(at: date) { return TimelineEntryRelevance(score: 0) }
    if snapshot.needsYou != nil { return TimelineEntryRelevance(score: 1) }
    if snapshot.isFailing { return TimelineEntryRelevance(score: 0.9) }
    return TimelineEntryRelevance(score: 0)
  }
}

/// The Sessions kind: with no Session chosen, the Session attention snapshot the runtime already writes under this
/// kind's name, read through expo-widgets' own reader; with one chosen, that Session's pin.
struct SessionsWidgetEntry: TimelineEntry {
  let date: Date
  let activity: WidgetsTimelineEntry?
  let decodedSnapshot: WidgetSurfaceSnapshot?
  let pinned: HomeWidgetEntry.Content?
  let relevance: TimelineEntryRelevance?
}

@available(iOS 17.0, *)
struct SessionsWidgetProvider: AppIntentTimelineProvider {
  private let activity = WidgetsTimelineProvider(name: HomeWidgetKind.sessions.widgetKind)

  func placeholder(in context: Context) -> SessionsWidgetEntry {
    SessionsWidgetEntry(date: Date(), activity: nil, decodedSnapshot: nil, pinned: nil, relevance: nil)
  }

  func snapshot(for configuration: SessionsWidgetIntent, in context: Context) async -> SessionsWidgetEntry {
    if configuration.subjectId != nil {
      let pinned = HomeWidgetEntry.content(for: configuration)
      return SessionsWidgetEntry(date: Date(), activity: nil, decodedSnapshot: nil, pinned: pinned, relevance: HomeWidgetProvider<SessionsWidgetIntent>.relevance(pinned, at: Date()))
    }
    let entry = await withCheckedContinuation { continuation in activity.getSnapshot(in: context) { continuation.resume(returning: $0) } }
    let decoded = WidgetSurfaceSnapshot.decode(entry.props)
    return SessionsWidgetEntry(date: entry.date, activity: entry, decodedSnapshot: decoded, pinned: nil, relevance: nil)
  }

  func timeline(for configuration: SessionsWidgetIntent, in context: Context) async -> Timeline<SessionsWidgetEntry> {
    await HomeWidgetFiles.recordPlacements()
    if configuration.subjectId != nil {
      let entry = await snapshot(for: configuration, in: context)
      var entries = [entry]
      if let pinned = entry.pinned, case let .snapshot(snapshot) = pinned,
         let quietUntil = snapshot.quietUntil {
        let end = Date(timeIntervalSince1970: quietUntil / 1000)
        if end > entry.date {
          entries.append(SessionsWidgetEntry(date: end, activity: nil, decodedSnapshot: nil, pinned: pinned,
            relevance: HomeWidgetProvider<SessionsWidgetIntent>.relevance(pinned, at: end)))
        }
      }
      return Timeline(entries: entries, policy: .after(Date().addingTimeInterval(HomeWidgetSnapshot.refreshInterval)))
    }
    let timeline = await withCheckedContinuation { continuation in activity.getTimeline(in: context) { continuation.resume(returning: $0) } }
    let entries = timeline.entries.map { entry in
      let decoded = WidgetSurfaceSnapshot.decode(entry.props)
      let needsYou = decoded.sessions?.contains { $0.phase == .needsYou } == true
      return SessionsWidgetEntry(date: entry.date, activity: entry, decodedSnapshot: decoded, pinned: nil, relevance: TimelineEntryRelevance(score: needsYou ? 1 : 0))
    }
    return Timeline(entries: entries.isEmpty ? [placeholder(in: context)] : entries, policy: .atEnd)
  }
}

// MARK: - The seven widgets

private let homeFamilies: [WidgetFamily] = [
  .systemSmall, .systemMedium, .systemLarge, .accessoryRectangular, .accessoryCircular, .accessoryInline,
]

@available(iOS 17.0, *)
private func homeConfiguration<I: HomeWidgetIntent>(_ intent: I.Type) -> some WidgetConfiguration {
  AppIntentConfiguration(kind: I.kind.widgetKind, intent: intent, provider: HomeWidgetProvider<I>()) { entry in
    HomeWidgetView(entry: entry)
  }
  .configurationDisplayName(I.kind.name)
  .description(I.kind.summary)
  .supportedFamilies(homeFamilies)
  .contentMarginsDisabled()
}

@available(iOS 17.0, *)
struct HappierWorkflowWidget: Widget {
  var body: some WidgetConfiguration { homeConfiguration(WorkflowWidgetIntent.self) }
}

@available(iOS 17.0, *)
struct HappierSessionsWidget: Widget {
  var body: some WidgetConfiguration {
    AppIntentConfiguration(kind: HomeWidgetKind.sessions.widgetKind, intent: SessionsWidgetIntent.self, provider: SessionsWidgetProvider()) { entry in
      HappierSessionsKindView(entry: entry)
    }
    .configurationDisplayName(HomeWidgetKind.sessions.name)
    .description(HomeWidgetKind.sessions.summary)
    .supportedFamilies(homeFamilies)
  }
}

@available(iOS 17.0, *)
struct HappierTriageWidget: Widget {
  var body: some WidgetConfiguration { homeConfiguration(TriageWidgetIntent.self) }
}

@available(iOS 17.0, *)
struct HappierReviewsWidget: Widget {
  var body: some WidgetConfiguration { homeConfiguration(ReviewsWidgetIntent.self) }
}

@available(iOS 17.0, *)
struct HappierUsageWidget: Widget {
  var body: some WidgetConfiguration { homeConfiguration(UsageWidgetIntent.self) }
}

@available(iOS 17.0, *)
struct HappierStatusWidget: Widget {
  var body: some WidgetConfiguration { homeConfiguration(StatusWidgetIntent.self) }
}

@available(iOS 17.0, *)
struct HappierMetricWidget: Widget {
  var body: some WidgetConfiguration { homeConfiguration(MetricWidgetIntent.self) }
}

/// Everything the widget extension shows: the Live Activity and the gallery. expo-widgets places this one entry in
/// its generated bundle (app.config.js `liveActivity.widgetName`); configurable widgets need iOS 17, the Live
/// Activity keeps iOS 16.
@WidgetBundleBuilder
func HappierWidgetExtension() -> some Widget {
  HappierFocusLiveActivityWidget()
  if #available(iOS 17.0, *) {
    HappierWidgetGallery().body
  }
}

@available(iOS 17.0, *)
struct HappierWidgetGallery: WidgetBundle {
  var body: some Widget {
    HappierWorkflowWidget()
    HappierSessionsWidget()
    HappierTriageWidget()
    HappierReviewsWidget()
    HappierUsageWidget()
    HappierStatusWidget()
    HappierMetricWidget()
  }
}
