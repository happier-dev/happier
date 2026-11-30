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
  /// PLANET_LIGHT_RAMP (packages/brand/planet.mjs), the planet mark's atmosphere.
  static let planetRamp: [Color] = [
    Color(red: 0xFF / 255, green: 0xB1 / 255, blue: 0x4A / 255),
    Color(red: 0xF5 / 255, green: 0x8B / 255, blue: 0xA8 / 255),
    Color(red: 0xA9 / 255, green: 0x8C / 255, blue: 0xF5 / 255),
    Color(red: 0x6D / 255, green: 0x94 / 255, blue: 0xFF / 255),
  ]
}

/// The colours a surface draws text and glyphs with. On the ink plane they are ActivityInk; where the
/// system tints or makes the surface vibrant (accented, clear and Lock Screen widgets) hue is dropped,
/// so meaning rests on the dot and the words, never on amber or rose alone.
struct ActivityPalette {
  let primary: Color
  let secondary: Color
  let tertiary: Color
  let attention: Color
  let dangerText: Color
  let dangerMark: Color

  static let ink = ActivityPalette(
    primary: ActivityInk.primary,
    secondary: ActivityInk.secondary,
    tertiary: ActivityInk.tertiary,
    attention: ActivityInk.attention,
    dangerText: ActivityInk.dangerText,
    dangerMark: ActivityInk.dangerMark
  )

  static let monochrome = ActivityPalette(
    primary: .primary,
    secondary: .secondary,
    tertiary: Color.primary.opacity(0.5),
    attention: .primary,
    dangerText: .primary,
    dangerMark: .primary
  )

  /// The state word is coloured only when it asks something of the person: amber needs you, rose failed.
  func stateColor(for phase: ActivityPhase) -> Color {
    switch phase {
    case .needsYou: return attention
    case .failed: return dangerText
    default: return secondary
    }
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

  /// Inline code in an ask ("Run `pnpm test`") reads as code; nothing else is interpreted.
  static func attributed(_ text: String) -> AttributedString {
    let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
    guard var attributed = try? AttributedString(markdown: text, options: options) else { return AttributedString(text) }
    for run in attributed.runs where run.inlinePresentationIntent?.contains(.code) == true {
      attributed[run.range].font = ActivityType.code
    }
    return attributed
  }
}

func liveActivityString(_ key: String) -> String {
  NSLocalizedString(key, tableName: "LiveActivity", comment: "")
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

/// A run's completed share in the compact island's one sign: a small determinate ring, ink on ink.
struct ActivityProgressRing: View {
  let completed: Int
  let total: Int

  var body: some View {
    let fraction = total > 0 ? min(max(Double(completed) / Double(total), 0), 1) : 0
    ZStack {
      Circle().stroke(ActivityInk.tertiary.opacity(0.6), lineWidth: 2.5)
      Circle()
        .trim(from: 0, to: fraction)
        .stroke(ActivityInk.secondary, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
        .rotationEffect(.degrees(-90))
    }
    .frame(width: 15, height: 15)
    .accessibilityLabel(String.localizedStringWithFormat(liveActivityString("liveActivity.progress"), Int64(completed), Int64(total)))
  }
}

/// A run's completed share of its known total: a thin determinate bar under its words, ink on ink.
struct ActivityProgressBar: View {
  let completed: Int
  let total: Int
  var palette: ActivityPalette = .ink

  var body: some View {
    let fraction = total > 0 ? min(max(Double(completed) / Double(total), 0), 1) : 0
    GeometryReader { proxy in
      ZStack(alignment: .leading) {
        Capsule().fill(palette.tertiary.opacity(0.45))
        Capsule().fill(palette.secondary).frame(width: proxy.size.width * fraction)
      }
    }
    .frame(height: 3)
    .accessibilityHidden(true)
  }
}

// MARK: - Identity mark

/// Who: the agent mark (or the Happier planet), with the one amber needs-you dot anchored to the slot.
struct ActivityMark: View {
  let identity: ActivityIdentity?
  let slot: CGFloat
  let showsDot: Bool
  let ring: Color
  var dimmed: Bool = false
  /// False where the system tints or makes the surface vibrant: the planet loses its atmosphere and the
  /// dot keeps its shape on its accent layer.
  var fullColor: Bool = true
  /// A Workflow, Review or Triage item: its kind's glyph stands in the slot in place of an agent mark.
  var itemGlyph: ActivityItemGlyph? = nil
  /// Where text starts on the mark's own edge (the banner, the expanded island, a widget's lead and rows), the
  /// mark shifts optically so its ink, not its slot, sits on that edge; the text beside it stays put.
  var inkOnLeadingEdge: Bool = false

  private var assetName: String? {
    guard identity?.kind == "agent", let key = identity?.assetKey, !key.isEmpty else { return nil }
    let name = "agent-mark-\(key)"
    return UIImage(named: name) == nil ? nil : name
  }

  /// The share of the slot the drawing fills: marks and item glyphs share one box, the planet a touch less.
  private var inkScale: CGFloat { itemGlyph == nil && assetName == nil ? 0.68 : 0.72 }

  var body: some View {
    ZStack(alignment: .bottomTrailing) {
      Group {
        if let itemGlyph {
          // The notch's own drawing, in the agent marks' box and ink, so the column reads as one set.
          Image(itemGlyph.assetName)
            .renderingMode(.template)
            .resizable()
            .scaledToFit()
            .foregroundStyle(fullColor ? ActivityInk.primary : Color.primary)
            .frame(width: slot * inkScale, height: slot * inkScale)
        } else if let assetName {
          Image(assetName)
            .renderingMode(.template)
            .resizable()
            .scaledToFit()
            .foregroundStyle(fullColor ? ActivityInk.primary : Color.primary)
            .frame(width: slot * inkScale, height: slot * inkScale)
        } else {
          ActivityPlanetMark(fullColor: fullColor)
            .frame(width: slot * inkScale, height: slot * inkScale)
        }
      }
      .frame(width: slot, height: slot)
      .opacity(dimmed ? 0.6 : 1)

      if showsDot {
        Circle()
          .fill(fullColor ? ActivityInk.attention : Color.primary)
          .frame(width: 8, height: 8)
          .padding(2)
          .background(Circle().fill(ring))
          .widgetAccentable()
          .transition(.opacity)
      }
    }
    .frame(width: slot, height: slot)
    .offset(x: inkOnLeadingEdge ? -slot * (1 - inkScale) / 2 : 0)
  }
}

/// The Happier planet: a lit sphere in the brand atmosphere, or a plain disc where hue is dropped.
struct ActivityPlanetMark: View {
  var fullColor: Bool = true

  var body: some View {
    if fullColor {
      Circle()
        .fill(LinearGradient(colors: ActivityInk.planetRamp, startPoint: .topLeading, endPoint: .bottomTrailing))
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
    } else {
      Circle().strokeBorder(Color.primary, lineWidth: 1.5)
        .overlay(Circle().fill(Color.primary.opacity(0.35)).padding(4))
    }
  }
}
