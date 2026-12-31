import { createContext, useContext, isValidElement, useCallback, useState, type ReactNode } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { Path, Svg } from 'react-native-svg';

import {
  useOptionalHappierUiTheme,
  useOptionalHappierUiTextScale,
  useOptionalHappierUiTypography,
} from '../../environment/context.js';
import type {
  HappierLayoutChangeEvent,
  HappierStyleProp,
} from '../portableTypes.js';
import { HappierText } from '../text/Text.js';
import {
  HappierDisclosure,
  type HappierControlledDisclosure,
  type HappierDisclosureMotionDriver,
} from '../collection/Disclosure.js';
import { HAPPIER_INSTANT_DISCLOSURE_MOTION } from '../collection/collectionMotion.js';
import { HappierPressable } from '../interaction/Pressable.js';
import { happierFocusRingStyle } from '../interaction/focusVisible.js';
import { HAPPIER_RADIUS_V1 } from '../../environment/radius.js';
import { HAPPIER_SPACE_STEPS } from '../../environment/spacing.js';
import { resolveHappierTypeLineMetrics } from '../text/typeScale.js';
import {
  HAPPIER_DISCLOSURE_CHEVRON_METRICS,
  HappierDisclosureChevron,
} from '../collection/DisclosureChevron.js';
import { HAPPIER_PAGE_METRICS } from './pageMetrics.js';
import { HappierBodyEdgeContext } from './columnEdge.js';
import { HAPPIER_PAGE_TEXT, resolveHappierPageTextStyle } from './pageText.js';
import { HappierMaterialSurface, type HappierMaterialSurfaceRender } from './Surface.js';
import type { HappierSurfaceGradient } from './material.js';

/**
 * How a widget is framed. `card` gives it its own surface; `plain` puts it on the page with a
 * hairline above. Header, body, footer, size, order and states are identical in both.
 */
export type HappierWidgetFrameStyle = 'card' | 'plain';

/** Where the widget is placed. Each placement has a per-surface default style (Home and Board card, Companion plain). */
export type HappierWidgetFramePlacement = 'home' | 'board' | 'companion';

export const HAPPIER_WIDGET_FRAME_STYLES: readonly HappierWidgetFrameStyle[] =
  Object.freeze(['card', 'plain']);

/**
 * Geometry of the one widget frame, shared by Happier core's widget frame and any plugin page that
 * shows a glance in the same frame.
 */
export const HAPPIER_WIDGET_FRAME_METRICS = Object.freeze({
  /** A card's corner: the page sheet's radius, so a Board card and a page sheet read as one family. */
  cardRadiusPx: HAPPIER_PAGE_METRICS.sheetRadiusPx,
  /**
   * From a card's edge to its mark, title, body and footer text, in every placement: a step of the
   * spacing rhythm (DESIGN.md → "Spacing runs on one rhythm"; lab `ui-refine` R2).
   */
  cardInsetPx: HAPPIER_PAGE_METRICS.cardPaddingPx,
  /** A plain widget sits on the page: its text keeps only an optical inset from the column's edge. */
  plainInsetPx: 2,
  /** One header height in every placement; the menu inside it keeps its own touch target. */
  headerMinHeightPx: 40,
  /**
   * A plain widget's header is a section label over its rows (lab crows B): the height of the control its ⋯ menu
   * is, so the label and the menu share one line without the card header's room.
   */
  plainHeaderMinHeightPx: HAPPIER_PAGE_METRICS.controlHeightPx,
  /** A card's identity line: its mark, title and controls stand in one row of this height. */
  identityRowPx: 32,
  /** Between the header's mark, title block, meta and controls. */
  headerGapPx: 8,
  /** Between a bound source's glyph and its text. */
  sourceGlyphGapPx: 4,
  /** Above and below a plain header whose source stands under its title. */
  plainStackedHeaderPaddingPx: 8,
  /** A plain footer rides up into the body's bottom inset by this much, and keeps it below. */
  plainFooterOverlapPx: 6,
  /** An item card (lab store `y:card`): below its identity row, to its title. */
  cardTitleGapPx: 12,
  /** A card: from its title to its description beneath. */
  cardDescriptionGapPx: 2,
  /** A card under a preview band: from its title to the `where` line beneath. */
  previewPlaceGapPx: 1,
  /** A card: above its one quiet facts line, which stands at the card's foot. */
  cardFactsGapPx: 12,
  /** The menu's own hit area supplies the card's right inset. */
  headerTrailingInsetPx: 6,
  /** Below the body, above the footer or the frame's edge. */
  bodyBottomInsetPx: 12,
  plainBodyBottomInsetPx: 14,
  /** A plain widget's page-level navigation line. Card facts size naturally. */
  plainFooterMinHeightPx: 30,
  /** Below this measured width the source leaves the header, before the title starts to truncate. */
  sourceHiddenBelowPx: 300,
  /** A row card (lab c7/c8): above and below its identity, tighter than a card that holds a body. */
  rowInsetYPx: 10,
  /** The room a row card keeps for its title beside its controls, at standard text size: a short name on one line. */
  rowTitleRoomPx: 200,
  /** The same room for a phone card's title, which stands on one line ("PRs & Issues"). */
  cardTitleRoomPx: 160,
  /**
   * The same room in a card whose header keeps one line (a desktop's side column): a short name and its mark. Words
   * alone ("last 24 h") leave it in the narrowest column; a Machine choice does not.
   */
  inlineTitleRoomPx: 120,
  /** Controls that leave less room and pass this share of the card move beneath its title; a lone ⋯ or arrow stays. */
  rowControlsBelowShare: 0.25,
  /** How many lines a row card's title may take once it has the line to itself. */
  rowTitleLines: 2,
} as const);

/**
 * A card group draws its children plain inside its one card. Each child's text stands one card inset in from the
 * group's edge, from the left and from the top alike (owner 2026-11-11: header top = left): the cell adds what
 * the plain frame's own inset leaves on the left, and above the title what the plain header's line does not
 * already give it (a plain header centres its title in the control-height line).
 */
export const HAPPIER_WIDGET_GROUP_CARD_CELL_INSETS = Object.freeze({
  horizontalPx: HAPPIER_WIDGET_FRAME_METRICS.cardInsetPx - HAPPIER_WIDGET_FRAME_METRICS.plainInsetPx,
  topPx: Math.max(0, HAPPIER_WIDGET_FRAME_METRICS.cardInsetPx
    - (HAPPIER_WIDGET_FRAME_METRICS.plainHeaderMinHeightPx - Number(HAPPIER_PAGE_TEXT.meta.lineHeight)) / 2),
} as const);

/** The caret's box (lab `.wf-cv`): 24pt, extended by the slop to a comfortable target without crowding the mark. */
const DISCLOSURE_BOX_STYLE = Object.freeze({
  width: HAPPIER_DISCLOSURE_CHEVRON_METRICS.boxPx,
  height: HAPPIER_DISCLOSURE_CHEVRON_METRICS.boxPx,
  borderRadius: HAPPIER_RADIUS_V1.sm,
  alignItems: 'center',
  justifyContent: 'center',
  // Optically, the caret hangs into the inset so the mark and title keep their column.
  marginLeft: -4,
  marginRight: -3,
} as const);
/** Only an unthemed, unhosted frame (a bare test mount) falls back to a neutral mid-grey caret. */
const DISCLOSURE_FALLBACK_INK = 'rgb(128, 128, 128)';

/** Out of the header's flow (no room, no gap), centred on the header's line at its end. */
const ACCESSORY_OVERLAY_STYLE = { position: 'absolute', right: 0, top: 0, bottom: 0, justifyContent: 'center' } as const;

/** The frame's one narrowing rule: the source line leaves before the title truncates. */
export function isHappierWidgetFrameSourceShown(
  widthPx: number | null,
): boolean {
  return (
    widthPx === null ||
    widthPx >= HAPPIER_WIDGET_FRAME_METRICS.sourceHiddenBelowPx
  );
}

/**
 * What the source slot draws at a width: the source, or — below the narrowing width — its compact
 * form when the widget gives one (a glyph and a value, its phrase kept as the accessible label), else
 * nothing, so the title keeps its room.
 */
export function resolveHappierWidgetFrameSource<T>(input: Readonly<{ widthPx: number | null; source: T; compactSource?: T }>): T | null {
  if (isHappierWidgetFrameSourceShown(input.widthPx)) return input.source;
  return input.compactSource ?? null;
}

/**
 * How a source is bound, drawn as a small glyph before its text: `pin` is a value chosen for this
 * widget (or group) itself; `follow` is a value it takes from where it sits (its group).
 */
export type HappierWidgetFrameSourceBinding = 'pin' | 'follow';

/**
 * A bound source for the frame's source slot ("📌 website · main", "🔗 Following group · happier"):
 * the frame draws the binding glyph and the text, and names the line for assistive tech. A widget
 * whose source is only a name passes a string instead.
 */
export type HappierWidgetFrameSourceDescriptor = Readonly<{
  binding: HappierWidgetFrameSourceBinding;
  /** The line as written ("Following group · happier"). */
  text: string;
  /**
   * The short form a narrow frame keeps (the value alone: "happier"), beside the same glyph. Without
   * one, the source leaves a narrow frame before the title truncates.
   */
  compactText?: string;
  /** The accessible name when it says more than the visible text; defaults to `text`. */
  accessibilityLabel?: string;
}>;

export function isHappierWidgetFrameSourceDescriptor(source: unknown): source is HappierWidgetFrameSourceDescriptor {
  return typeof source === 'object' && source !== null && !isValidElement(source)
    && 'binding' in source && 'text' in source;
}

/** The text a bound source shows at a width: its line, its short form below the narrowing width, or nothing. */
export function resolveHappierWidgetFrameSourceText(input: Readonly<{
  widthPx: number | null;
  source: Pick<HappierWidgetFrameSourceDescriptor, 'text' | 'compactText'>;
}>): string | null {
  return resolveHappierWidgetFrameSource({
    widthPx: input.widthPx,
    source: input.source.text,
    ...(input.source.compactText === undefined ? {} : { compactSource: input.source.compactText }),
  });
}

/** The glyph's box beside the source's `meta` text step. */
const SOURCE_GLYPH_PX = 12;
/** Lab `dashboards` kit: the pin and the follow link, drawn on a 24 grid at the lab's 1.6 stroke. */
const SOURCE_GLYPH_PATHS: Readonly<Record<HappierWidgetFrameSourceBinding, string>> = Object.freeze({
  pin: 'M9 4h6l-1 5 3 3v1.5H7V12l3-3-1-5Z M12 13.5V20',
  follow: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
});

/** The frame's own binding glyph, for a host that passes no icon pack (a plugin's frame). */
function DefaultSourceGlyph(props: Readonly<{ binding: HappierWidgetFrameSourceBinding; color: string; testID: string }>) {
  return (
    <Svg testID={props.testID} width={SOURCE_GLYPH_PX} height={SOURCE_GLYPH_PX} viewBox="0 0 24 24" aria-hidden>
      <Path d={SOURCE_GLYPH_PATHS[props.binding]} fill="none" stroke={props.color} strokeWidth={1.6}
        strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

/**
 * What the meta slot draws at a width: the meta, or — below the narrowing width — its compact form
 * when the widget gives one ("Refreshing…" becomes its spinner), so the title keeps its room.
 */
export function resolveHappierWidgetFrameMeta<T>(input: Readonly<{ widthPx: number | null; meta: T; compactMeta?: T }>): T {
  return isHappierWidgetFrameSourceShown(input.widthPx) || input.compactMeta === undefined ? input.meta : input.compactMeta;
}

/** From the frame's edge to its header and body content, for this style (the same in every placement). */
export function resolveHappierWidgetFrameInsetPx(
  frameStyle: HappierWidgetFrameStyle,
): number {
  return frameStyle === 'plain'
    ? HAPPIER_WIDGET_FRAME_METRICS.plainInsetPx
    : HAPPIER_WIDGET_FRAME_METRICS.cardInsetPx;
}

const WidgetHeadingLevel = createContext<2 | 3>(2);

export type HappierWidgetFrameTextRole = 'title' | 'source';

export type HappierWidgetFrameTextRender = (
  input: Readonly<{
    headingLevel?: 2 | 3;
    role: HappierWidgetFrameTextRole;
    text: string;
    testID: string;
    /** How many lines the text may take; one when absent. */
    numberOfLines?: number;
    /** A plain frame's title is its section label (quiet, small); a card's is its heading. */
    frameStyle?: HappierWidgetFrameStyle;
  }>,
) => ReactNode;

/**
 * What a card frames. `widget` (the default) is a glance on Home, a Board or the Companion: its mark, title,
 * source, meta and controls share one identity line (atmosphere lab, berthd). `item` is one item of a
 * Collection drawn as a card (a catalog entry, a Board column's card; lab store `y:card`): its mark and controls
 * stand on an identity row, its full-width title and description beneath. `previewItem` is an item under a preview
 * band (lab artifacts A1): the band already says what it is, so its mark steps down beside its title, with no row of
 * its own. `row` is one thing a story or list names (a Session, a linked pull request; lab c7/c8): its mark, its title
 * with the source beneath, its state and control at the end, at a row's height. A narrow row keeps its title whole:
 * controls too wide to share the line move beneath it.
 */
export type HappierWidgetFrameAnatomy = 'widget' | 'item' | 'previewItem' | 'row';

type FrameLine = Parameters<typeof resolveHappierTypeLineMetrics>[0];

export type HappierWidgetFrameSummary = Readonly<{
  content: ReactNode;
  lastLine: FrameLine;
  firstBodyLine: FrameLine;
  /** Existing leading air in the first Collection row or heading. */
  firstBodyInsetPx?: number;
  /** The summary's declared content height at the current text scale. */
  heightPx: number;
  /** The text scale of the rendered summary when it has its own presentation scope. */
  textScale?: number;
  hairline?: false;
  /** Summary rule color on a placement that omits its outer dividers. */
  dividerColor?: string;
}>;

export function resolveHappierWidgetSummaryGeometry(summary: HappierWidgetFrameSummary, platform: string, textScale: number) {
  if (summary.hairline === false) return { above: 0, below: 0, rule: 0, height: summary.heightPx };
  const rule = StyleSheet.hairlineWidth;
  const scale = summary.textScale ?? textScale;
  const above = Math.max(0, HAPPIER_SPACE_STEPS.s16 - resolveHappierTypeLineMetrics(summary.lastLine, platform).bottomBaselineGapPx * scale);
  const below = Math.max(0, HAPPIER_SPACE_STEPS.s16 - resolveHappierTypeLineMetrics(summary.firstBodyLine, platform).topInkGapPx * scale
    - (summary.firstBodyInsetPx ?? 0));
  return { above, below, rule, height: summary.heightPx + above + rule + below };
}

export type HappierWidgetFrameProps = Readonly<{
  frameStyle: HappierWidgetFrameStyle;
  placement: HappierWidgetFramePlacement;
  /** A card's anatomy; plain frames are always one line. */
  anatomy?: HappierWidgetFrameAnatomy;
  /** The adapter's resolved card surface (background, radius, hairline edge, elevation). */
  cardStyle?: HappierStyleProp;
  gradient?: HappierSurfaceGradient | null;
  renderMaterialSurface?: HappierMaterialSurfaceRender;
  /** The hairline above a plain widget and under a card's body, before its footer. */
  dividerColor?: string;
  /** A control before the mark while the widget's surface is being arranged (its move handle). */
  leading?: ReactNode;
  /** The source's mark: a glyph or a brand mark. It stands alone, never on a tile. */
  mark?: ReactNode;
  /** A string is drawn in the frame's title step; an element (a rename field) is drawn as-is. */
  title: ReactNode;
  /** How many lines a string title may take before it is cut (one by default). */
  titleLines?: number;
  /**
   * The source, quiet beside the title (or under it on a phone): its name, or — when it is a bound
   * value — a descriptor the frame draws with the pin or follow glyph.
   */
  source?: ReactNode | HappierWidgetFrameSourceDescriptor;
  /** The host's icon pack for a bound source's glyph; without it the frame draws its own. */
  renderSourceGlyph?: (binding: HappierWidgetFrameSourceBinding) => ReactNode;
  /**
   * `below` on phones: the source sits under the title instead of competing with it. `fit`: beside the title while
   * both fit on the line, and wrapped whole under it when they do not (a phone's short caption, lab d2top-P).
   */
  sourcePlacement?: 'inline' | 'below' | 'fit';
  /**
   * The widget declares that its body names its source once it reads ("Last 7 days"). A caption placed `below` holds
   * its line from the first paint. With `fit` (a phone) nothing is held (owner 2026-12-14): the caption arrives when
   * the body mounts, sits on the title line when it fits and moves nothing, and grows the frame once when it wraps.
   */
  sourceHeld?: boolean;
  /** Freshness ("as of 10:42") or a count, only when the source knows it. */
  meta?: ReactNode;
  /** The meta's short form for a narrow frame (an activity word becomes its spinner), drawn instead of crowding the title. */
  compactMeta?: ReactNode;
  /** The widget's own controls at the end of the header: its ⋯ menu, a move handle. */
  accessory?: ReactNode;
  /**
   * `overlay`: the controls stand over the header's end and take no room in it, so the meta ends on the content
   * edge. For controls a host shows only while the widget is hovered or focused; the host moves the meta aside
   * while they show. `inline` (default): they share the header line beside the meta.
   */
  accessoryPlacement?: 'inline' | 'overlay';
  /** Quiet facts supplied by the domain, without a footer band or divider. */
  facts?: ReactNode;
  /** Independent card-open target beneath content and native controls. */
  onOpen?: () => void;
  /** An existing host target carrying its own ref, keyboard and drag semantics. */
  openTarget?: ReactNode;
  /** Viewer-local controlled collapse, independent from header/body actions. */
  disclosure?: HappierControlledDisclosure;
  /** The host's existing disclosure driver; unhosted frames reveal immediately. */
  disclosureMotion?: HappierDisclosureMotionDriver;
  reducedMotion?: boolean;
  /**
   * The disclosure caret's inks: at rest, under hover/focus, and its focus ring. A host without the plugin
   * environment theme (Happier core) passes its own roles; a plugin surface reads them from its environment.
   */
  disclosureColors?: Readonly<{
    glyph: string;
    glyphActive: string;
    focus: string;
  }>;
  children?: ReactNode;
  summary?: HappierWidgetFrameSummary;
  /** Style for the body (a fixed or reserved height, full-bleed insets). */
  bodyStyle?: HappierStyleProp;
  /** The one footer row, where the widget leads somewhere. */
  footer?: ReactNode;
  /** Drawn over the frame's edge (the one-shot "just arrived" ring). */
  overlay?: ReactNode;
  /** Fill the parent's height (a card in a grid row shares its height with its neighbours). */
  fill?: boolean;
  /** How a string title or source is drawn (Happier core passes its own text owner). */
  renderText?: HappierWidgetFrameTextRender;
  accessibilityLabel?: string;
  testID?: string;
}>;

function DefaultFrameText(
  props: Readonly<{
    headingLevel?: 2 | 3;
    role: HappierWidgetFrameTextRole;
    text: string;
    testID: string;
    numberOfLines?: number;
    frameStyle?: HappierWidgetFrameStyle;
  }>,
) {
  const theme = useOptionalHappierUiTheme();
  const typography = useOptionalHappierUiTypography();
  const title = props.role === 'title';
  // A plain frame's title is a section label: the quiet meta step, like the source beside it.
  const label = title && props.frameStyle === 'plain';
  const color = theme
    ? title && !label
      ? theme.colors.text
      : theme.colors.secondaryText
    : undefined;
  return (
    <HappierText
      testID={props.testID}
      numberOfLines={props.numberOfLines ?? 1}
      accessibilityRole={title ? 'header' : undefined}
      aria-level={title ? props.headingLevel ?? 2 : undefined}
      style={[
        resolveHappierPageTextStyle(
          title && !label ? 'sectionTitle' : 'meta',
          typography,
        ),
        color === undefined ? null : { color },
      ]}
    >
      {props.text}
    </HappierText>
  );
}

const renderDefaultFrameText: HappierWidgetFrameTextRender = (input) => (
  <DefaultFrameText headingLevel={input.headingLevel} role={input.role} text={input.text} testID={input.testID} {...(input.numberOfLines === undefined ? {} : { numberOfLines: input.numberOfLines })} {...(input.frameStyle ? { frameStyle: input.frameStyle } : {})} />
);

function isEmptySlot(slot: ReactNode): boolean {
  return slot === null || slot === undefined || slot === false || slot === '';
}

function renderSlot(
  slot: ReactNode,
  role: HappierWidgetFrameTextRole,
  testID: string,
  renderText: HappierWidgetFrameTextRender,
  numberOfLines?: number,
  frameStyle?: HappierWidgetFrameStyle,
): ReactNode {
  if (isEmptySlot(slot)) return null;
  if (typeof slot === 'string' || typeof slot === 'number')
    return renderText({ role, text: String(slot), testID, ...(numberOfLines === undefined ? {} : { numberOfLines }), ...(frameStyle ? { frameStyle } : {}) });
  return slot;
}

/**
 * The one widget frame (F1): the same header grammar — mark · title · source · meta · controls —
 * the same body and one footer on Home, the Board and the Companion, drawn as a card or plain.
 *
 * The frame owns structure and geometry; colours, elevation and text faces are the adapter's
 * (Happier core's theme, or a plugin's palette). A plugin widget's body is drawn inside it by the
 * host; a plugin page that shows a glance of its own uses the same frame through the public
 * `WidgetFrame`.
 */
export function HappierWidgetFrame(props: HappierWidgetFrameProps) {
  const [widthPx, setWidthPx] = useState<number | null>(null);
  const onLayout = useCallback((event: HappierLayoutChangeEvent) => {
    const next = event.nativeEvent.layout.width;
    setWidthPx((current) => (current === next ? current : next));
  }, []);
  const [rowMetaWidthPx, setRowMetaWidthPx] = useState<number | null>(null);
  const onRowMetaLayout = useCallback((event: HappierLayoutChangeEvent) => {
    const next = event.nativeEvent.layout.width;
    setRowMetaWidthPx((current) => (current === next ? current : next));
  }, []);
  const [rowAccessoryWidthPx, setRowAccessoryWidthPx] = useState<number | null>(null);
  const onRowAccessoryLayout = useCallback((event: HappierLayoutChangeEvent) => {
    const next = event.nativeEvent.layout.width;
    setRowAccessoryWidthPx((current) => (current === next ? current : next));
  }, []);
  const testID = props.testID ?? 'widget-frame';
  const environmentTheme = useOptionalHappierUiTheme();
  const textScale = useOptionalHappierUiTextScale() ?? 1;
  const disclosureExpanded = props.disclosure?.collapsed !== true;
  // The caret is the quietest control in the header; it comes to the text ink under hover or focus.
  const disclosureColors = props.disclosureColors ?? {
    glyph: environmentTheme?.colors.secondaryText ?? DISCLOSURE_FALLBACK_INK,
    glyphActive: environmentTheme?.colors.text ?? DISCLOSURE_FALLBACK_INK,
    focus: environmentTheme?.colors.focus ?? DISCLOSURE_FALLBACK_INK,
  };
  const plain = props.frameStyle === 'plain';
  const summaryGeometry = props.summary && resolveHappierWidgetSummaryGeometry(props.summary, Platform.OS, textScale);
  const inset = resolveHappierWidgetFrameInsetPx(props.frameStyle);
  const headingLevel = useContext(WidgetHeadingLevel);
  const textRenderer = props.renderText ?? renderDefaultFrameText;
  const renderText: HappierWidgetFrameTextRender = input => textRenderer({ ...input, headingLevel });
  const previewItem = !plain && props.anatomy === 'previewItem';
  const item = previewItem || (!plain && props.anatomy === 'item');
  const row = !plain && props.anatomy === 'row';
  // An item card stacks its description under its title; a widget's source stands beside the title (under it
  // on a phone, when asked), so a glance keeps one identity line.
  const below = item || row || props.sourcePlacement === 'below';
  const fit = !below && props.sourcePlacement === 'fit';
  // A card's controls (a Machine choice, a filter) must leave its name readable at every width, as a row's do.
  const measuresControls = row || (!below && !plain);
  // A row's meta and controls are measured apart from the header's line, so moving the meta beneath never changes the
  // answer. Only the meta moves: the ⋯ keeps its place at the end of the title line in every card (Visual Check p369).
  const controlsWidthPx = rowMetaWidthPx === null || rowAccessoryWidthPx === null ? null
    : rowMetaWidthPx + rowAccessoryWidthPx + (isEmptySlot(props.accessory) ? 0 : HAPPIER_WIDGET_FRAME_METRICS.headerGapPx);
  const metaBelow = measuresControls && widthPx !== null && controlsWidthPx !== null && !isEmptySlot(props.meta)
    && widthPx - inset * 2 - controlsWidthPx
      < (row ? HAPPIER_WIDGET_FRAME_METRICS.rowTitleRoomPx : fit ? HAPPIER_WIDGET_FRAME_METRICS.cardTitleRoomPx
        : HAPPIER_WIDGET_FRAME_METRICS.inlineTitleRoomPx) * textScale
    && controlsWidthPx > widthPx * HAPPIER_WIDGET_FRAME_METRICS.rowControlsBelowShare;
  // The header width has three readers: a row's controls, a fitting caption and an inline source or compact meta.
  // A caption below a non-row anatomy draws its full source and meta, so it measures nothing.
  const readsWidth = row || !below;
  // Fitting, a source laid out beneath the title (it would share a narrow column with the controls) moves under the
  // whole header, on its full width (cut 81 P3); a wider frame tries the title's line again. The slot is keyed on the
  // frame's width, so every width asks again: a box that only moved, or one laid out before the width was known, sends
  // no further layout event of its own (D11).
  const sourceKey = isHappierWidgetFrameSourceDescriptor(props.source) ? props.source.text : props.source;
  const fitTitle = typeof props.title === 'string' ? props.title : null;
  const [fitWrapped, setFitWrapped] = useState<Readonly<{ source: unknown; title: string | null; widthPx: number }> | null>(null);
  const fitBelow = fit && fitWrapped !== null && fitWrapped.source === sourceKey && fitWrapped.title === fitTitle && (widthPx ?? 0) <= fitWrapped.widthPx;
  // Wrapped, the caption starts below the title's line. Beside the title, the shared baseline sets it a pixel or two lower.
  const onFitSourceLayout = (event: HappierLayoutChangeEvent) => {
    const { y, height } = event.nativeEvent.layout;
    if (y > height / 2 && widthPx !== null) setFitWrapped({ source: sourceKey, title: fitTitle, widthPx });
  };
  // Under a preview band the caption also leaves the card's ⋯ to the title's line and runs to the card's edge.
  const sourceWrappedBelow = (below && !item && !row) || fitBelow || (previewItem && !isEmptySlot(props.accessory));
  // Stacked under the title, the source never competes for the title's width.
  let source: ReactNode;
  if (isHappierWidgetFrameSourceDescriptor(props.source)) {
    const bound = props.source;
    const text = below || fit ? bound.text : resolveHappierWidgetFrameSourceText({ widthPx, source: bound });
    source = text === null ? null : (
      <View
        testID={`${testID}.source`}
        accessible
        accessibilityLabel={bound.accessibilityLabel ?? bound.text}
        aria-label={bound.accessibilityLabel ?? bound.text}
        style={{ flexDirection: 'row', alignItems: 'center', gap: HAPPIER_WIDGET_FRAME_METRICS.sourceGlyphGapPx, minWidth: 0 }}
      >
        {props.renderSourceGlyph
          ? props.renderSourceGlyph(bound.binding)
          : <DefaultSourceGlyph binding={bound.binding} color={environmentTheme?.colors.secondaryText ?? DISCLOSURE_FALLBACK_INK} testID={`${testID}.source.glyph`} />}
        <View style={{ flexShrink: 1, minWidth: 0 }}>
          {renderText({ role: 'source', text, testID: `${testID}.source.text`, ...(sourceWrappedBelow || fit ? { numberOfLines: 2 } : {}) })}
        </View>
      </View>
    );
  } else {
    // A plain source leaves a narrow frame before the title truncates. A source that only repeats the title (a
    // widget still named after its source) is the same fact twice: the title says it once.
    const repeatsTitle = typeof props.source === 'string' && typeof props.title === 'string'
      && props.source.trim() === props.title.trim();
    const plain: ReactNode = repeatsTitle ? null
      : below || fit ? props.source : resolveHappierWidgetFrameSource({ widthPx, source: props.source });
    source = renderSlot(plain, 'source', `${testID}.source`, renderText, sourceWrappedBelow || fit ? 2 : undefined);
  }
  const heldBelow = below && props.sourceHeld === true && isEmptySlot(source);
  if (heldBelow)
    source = (
      <View testID={`${testID}.source.held`} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
        {renderText({ role: 'source', text: '\u00a0', testID: `${testID}.source.heldText` })}
      </View>
    );
  const meta = below ? props.meta
    : resolveHappierWidgetFrameMeta({ widthPx, meta: props.meta, ...(props.compactMeta === undefined ? {} : { compactMeta: props.compactMeta }) });
  const hairline =
    props.dividerColor === undefined
      ? null
      : {
          borderTopWidth: StyleSheet.hairlineWidth,
          borderTopColor: props.dividerColor,
        };
  // A frame with nothing to say in its header (an untitled widget group) has no header row: its
  // body starts at the frame's edge, so it is exactly as tall as what it holds.
  const headerless =
    isEmptySlot(props.title) &&
    !props.mark &&
    !props.leading &&
    !props.meta &&
    !props.accessory &&
    !props.disclosure;
  const compact = !plain && isEmptySlot(source) && isEmptySlot(props.children)
    && isEmptySlot(props.facts) && isEmptySlot(props.footer) && isEmptySlot(props.accessory) && isEmptySlot(meta);
  // An item card stacks its title under an identity row (mark top-left, right slot top-right). A widget card, or
  // an item with no mark, keeps one line: its title beside the mark and the right slot at its end.
  const stacked = item && !previewItem && !compact && Boolean(props.mark || props.leading || props.disclosure);
  const identityRowPx = HAPPIER_WIDGET_FRAME_METRICS.identityRowPx;
  // A card's one-line header stands its title on the card's inset, as far down as in (owner 2026-11-11): the mark
  // and the controls keep their identity-row boxes but centre on the title's first line instead of growing it.
  const onTitleLine = !plain && !stacked && !previewItem && (!row || metaBelow);
  // A name beside the title is whole or not there: "Con…" says nothing (Visual Check p369). It wraps onto a second line
  // this one-line block does not show, so the title never gives way to it.
  const sourceYields = !below && !fit && !isEmptySlot(source) && typeof props.source === 'string' && typeof props.title === 'string';
  const titleLineSlack = Math.max(0, (identityRowPx - Number(HAPPIER_PAGE_TEXT.sectionTitle.lineHeight)) / 2);
  const plainStackedPadding = plain && below ? HAPPIER_WIDGET_FRAME_METRICS.plainStackedHeaderPaddingPx : 0;
  // A phone caption wrapped under the whole header keeps the room a caption placed below has under it,
  // so it never sits on the body's first row; its title stays on the line it holds unwrapped (USAGE-DESIGN-R4-1208).
  const plainBottomPadding = plain && sourceWrappedBelow ? HAPPIER_WIDGET_FRAME_METRICS.plainStackedHeaderPaddingPx : plainStackedPadding;
  // With no disclosure, leading slot or mark there is no identity to draw: its empty slot must not add the
  // header gap, so the title keeps the frame's own inset (plain: the page column's edge).
  // A plain header is a section label: it draws no mark (the label names the widget), only its controls.
  const mark = plain ? null : props.mark;
  const unmarked = !mark && !props.leading && !props.disclosure;

  return (
    <HappierMaterialSurface materialRole={plain ? undefined : 'card'} gradient={plain ? null : props.gradient} renderMaterialSurface={props.renderMaterialSurface}
      testID={testID}
      {...(readsWidth ? { onLayout } : {})}
      accessibilityLabel={props.accessibilityLabel}
      style={[
        { minWidth: 0, position: 'relative' },
        plain ? hairline : props.cardStyle,
        plain
          ? null
          : {
              borderRadius: HAPPIER_WIDGET_FRAME_METRICS.cardRadiusPx,
              overflow: 'hidden',
            },
        props.fill ? { flexGrow: 1 } : null,
      ]}
    >
      {props.openTarget || props.onOpen ? <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
        {props.openTarget ?? (props.onOpen ? <HappierPressable testID={`${testID}:open`} accessibilityLabel={props.accessibilityLabel ?? (typeof props.title === 'string' ? props.title : undefined)}
          accessibilityRole="button" onPress={props.onOpen} style={StyleSheet.absoluteFill} /> : null)}
      </View> : null}
      <HappierDisclosure
        expanded={props.disclosure?.collapsed !== true}
        onExpandedChange={(expanded) =>
          props.disclosure?.onCollapsedChange(!expanded)
        }
        keepMounted
        style={{ flexGrow: 1, minWidth: 0, pointerEvents: 'box-none' }}
        // The disclosure's body wrappers are boxes, not targets: a press on the frame's empty room reaches the
        // open target beneath (its own, or a Collection card's), while the body's own content keeps its hits.
        bodyStyle={{ flexGrow: 1, minWidth: 0, pointerEvents: 'box-none' }}
        showDivider={false}
        reducedMotion={props.reducedMotion ?? true}
        motion={props.disclosureMotion ?? HAPPIER_INSTANT_DISCLOSURE_MOTION}
        header={
          headerless ? null : <View
            pointerEvents="box-none"
            testID={`${testID}.header`}
            style={{
              flexDirection: stacked ? 'column-reverse' : 'row',
              ...(metaBelow || sourceWrappedBelow ? { flexWrap: 'wrap' } as const : {}),
              ...(sourceWrappedBelow ? { rowGap: 1 } : {}),
              alignItems: stacked ? 'stretch' : previewItem || onTitleLine ? 'flex-start' : 'center',
              gap: stacked ? HAPPIER_WIDGET_FRAME_METRICS.cardTitleGapPx : HAPPIER_WIDGET_FRAME_METRICS.headerGapPx,
              minHeight: plain ? HAPPIER_WIDGET_FRAME_METRICS.plainHeaderMinHeightPx : HAPPIER_WIDGET_FRAME_METRICS.headerMinHeightPx,
              paddingLeft: inset,
              paddingRight: plain ? 0 : inset,
              paddingTop: plain ? plainStackedPadding : row ? HAPPIER_WIDGET_FRAME_METRICS.rowInsetYPx : inset,
              // A card's facts line keeps its own gap above it; the card's inset closes the card below. Under a
              // preview band the title block and its foot are one identity: the header's own small gap parts them.
              paddingBottom: plain ? plainBottomPadding
                : !isEmptySlot(props.facts) && isEmptySlot(props.children)
                  ? (previewItem ? HAPPIER_WIDGET_FRAME_METRICS.headerGapPx : HAPPIER_WIDGET_FRAME_METRICS.cardFactsGapPx)
                : row ? HAPPIER_WIDGET_FRAME_METRICS.rowInsetYPx : inset,
            }}
          >
            {/* The identity and trailing controls keep one parent in both layouts. An item card's identity row
                sits above its full-width title; a widget card and plain keep the same slots on one line. */}
            {/* Omit absent slots: retaining empty display:none nodes can violate Yoga child ownership on native. */}
            {unmarked ? null : <View pointerEvents="box-none" style={{ flexDirection: 'row', alignItems: 'center',
              ...(stacked ? { position: 'absolute', left: inset, top: inset, minHeight: identityRowPx } as const : {}),
              ...(onTitleLine ? { minHeight: identityRowPx, marginVertical: -titleLineSlack,
                ...(compact && (props.mark || props.leading || props.disclosure) ? { marginRight: HAPPIER_WIDGET_FRAME_METRICS.headerGapPx } : {}) } : {}),
              flexShrink: 0, gap: HAPPIER_WIDGET_FRAME_METRICS.headerGapPx }}>
            {props.disclosure ? (
              <HappierPressable
                testID={`${testID}.disclosure`}
                onPress={() =>
                  props.disclosure?.onCollapsedChange(
                    !props.disclosure.collapsed,
                  )
                }
                expanded={!props.disclosure.collapsed}
                accessibilityLabel={
                  props.disclosure.collapsed
                    ? props.disclosure.expandLabel
                    : props.disclosure.collapseLabel
                }
                style={(state) => [
                  DISCLOSURE_BOX_STYLE,
                  happierFocusRingStyle({
                    visible: state.focused,
                    color: disclosureColors.focus,
                  }),
                ]}
              >
                {(state) => (
                  <HappierDisclosureChevron
                    expanded={disclosureExpanded}
                    color={
                      state.hovered || state.focused
                        ? disclosureColors.glyphActive
                        : disclosureColors.glyph
                    }
                    reducedMotion={props.reducedMotion}
                  />
                )}
              </HappierPressable>
            ) : null}
            {props.leading ?? null}
            {mark ? (
              <View pointerEvents="none"
                style={{ alignItems: 'center', justifyContent: 'center' }}
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
              >
                {mark}
              </View>
            ) : null}
            </View>}
            <View
              pointerEvents="box-none"
              testID={`${testID}.titleBlock`}
              style={
                below
                  ? { flexDirection: 'column', ...(stacked ? {} : { flex: 1 }), minWidth: 0, gap: stacked ? HAPPIER_WIDGET_FRAME_METRICS.cardDescriptionGapPx : 1,
                      // A plain title line is as tall as its ⋯ whether or not the ⋯ is mounted or shown yet, so the
                      // source beneath never moves when the controls arrive or appear (lab kitstates: nothing moves).
                      ...(plain ? { minHeight: HAPPIER_WIDGET_FRAME_METRICS.plainHeaderMinHeightPx, justifyContent: 'center' } as const : {}) }
                  : {
                      flexDirection: 'row',
                      alignItems: fit ? 'baseline' : 'center',
                      // Fitting, a source too long for the title's line wraps whole beneath it, never cut mid-word.
                      ...(fit ? { flexWrap: 'wrap', columnGap: HAPPIER_WIDGET_FRAME_METRICS.headerGapPx, rowGap: 1 } as const
                        : sourceYields ? { flexWrap: 'wrap', columnGap: HAPPIER_WIDGET_FRAME_METRICS.headerGapPx,
                          height: Math.ceil(Number(HAPPIER_PAGE_TEXT.sectionTitle.lineHeight) * textScale), overflow: 'hidden' } as const
                        : { gap: HAPPIER_WIDGET_FRAME_METRICS.headerGapPx }),
                      flex: 1,
                      minWidth: 0,
                    }
              }
            >
              <View
                pointerEvents={typeof props.title === 'string' || typeof props.title === 'number' ? 'none' : 'box-none'}
                style={{
                  flexShrink: below || fit ? 1 : 0,
                  minWidth: 0,
                  maxWidth: '100%',
                }}
              >
                {renderSlot(
                  props.title,
                  'title',
                  `${testID}.title`,
                  renderText,
                  metaBelow && !sourceYields ? HAPPIER_WIDGET_FRAME_METRICS.rowTitleLines : props.titleLines,
                  props.frameStyle,
                )}
              </View>
              {source && !sourceWrappedBelow ? (
                <View key={fit ? `fit:${widthPx}` : 'inline'}
                  pointerEvents={typeof props.source === 'string' || typeof props.source === 'number' || isHappierWidgetFrameSourceDescriptor(props.source) ? 'none' : 'box-none'}
                  {...(fit ? { testID: `${testID}.sourceSlot`, onLayout: onFitSourceLayout } : {})}
                  style={{ flexShrink: sourceYields ? 0 : 1, minWidth: 0 }}>{source}</View>
              ) : null}
            </View>
            {!compact && (!plain || meta || props.accessory) ? <View pointerEvents="box-none" style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end',
              flexShrink: 0,
              // A stacked card's right slot shares the identity row's line: it stops short of the mark's box and its
              // words give way there, so a long state never draws over the mark.
              ...(stacked ? { paddingLeft: identityRowPx + HAPPIER_WIDGET_FRAME_METRICS.headerGapPx, minWidth: 0 } : {}),
              ...(!plain && !previewItem && (!row || metaBelow) ? { minHeight: identityRowPx } : {}),
              ...(onTitleLine ? { marginVertical: -titleLineSlack } : {}),
              // An item card with nothing in the slot keeps its height but gives its gap back: a title line's own end
              // (a card's time) reaches the card's inset.
              ...(item && !stacked && !meta && isEmptySlot(props.accessory) ? { marginLeft: -HAPPIER_WIDGET_FRAME_METRICS.headerGapPx } : {}) }}>
              <View pointerEvents="box-none"
                style={{ flexDirection: 'row', alignItems: 'center', flexShrink: 1, minWidth: 0 }}>
                {meta && !metaBelow ? <View pointerEvents="auto" {...(measuresControls ? { onLayout: onRowMetaLayout } : {})} style={{ flexShrink: 0 }}>{meta}</View> : null}
                {/* The slot is a box around its controls, not a target: words in it (a card's reason) pass a press on.
                    A card keeps the box with no controls in it, so it takes no gap then: the meta ends on the content edge. */}
                {!plain || props.accessory ? <View key="accessory" pointerEvents="box-none" {...(measuresControls ? { onLayout: onRowAccessoryLayout } : {})}
                  style={props.accessoryPlacement === 'overlay'
                  ? ACCESSORY_OVERLAY_STYLE : { flexShrink: 1, minWidth: 0,
                    ...(meta && !metaBelow && !isEmptySlot(props.accessory) ? { marginLeft: HAPPIER_WIDGET_FRAME_METRICS.headerGapPx } : {}) }}>{props.accessory ?? null}</View> : null}
              </View>
            </View> : null}
            {/* On a line of its own the meta's names shorten before they leave the card. */}
            {metaBelow && meta ? <View pointerEvents="box-none" style={{ width: '100%', flexDirection: 'row' }}>
              <View pointerEvents="auto" onLayout={onRowMetaLayout} style={{ flexShrink: 1, minWidth: 0 }}>{meta}</View>
            </View> : null}
            {sourceWrappedBelow && source ? <View pointerEvents="box-none" style={{ width: '100%', minWidth: 0 }}>{source}</View> : null}
          </View>
        }
      >
        {!props.summary || !summaryGeometry ? null : <View testID={`${testID}.summary`} style={{ paddingHorizontal: inset }}>
          {props.summary.content}
          {summaryGeometry.rule > 0 ? <View testID={`${testID}.summary.hairline`}
            style={{ marginTop: summaryGeometry.above, marginBottom: summaryGeometry.below, height: summaryGeometry.rule,
              backgroundColor: props.summary.dividerColor ?? props.dividerColor }} /> : null}
        </View>}
        {isEmptySlot(props.children) ? null : <View
          pointerEvents="box-none"
          testID={`${testID}.body`}
          style={[
            {
              flexGrow: 1,
              minWidth: 0,
              paddingLeft: inset,
              paddingRight: inset,
              paddingBottom: plain
                ? HAPPIER_WIDGET_FRAME_METRICS.plainBodyBottomInsetPx
                : HAPPIER_WIDGET_FRAME_METRICS.bodyBottomInsetPx,
            },
            props.bodyStyle,
          ]}
        >
          <HappierBodyEdgeContext.Provider value><WidgetHeadingLevel.Provider value={isEmptySlot(props.title) ? headingLevel : 3}>{props.children}</WidgetHeadingLevel.Provider></HappierBodyEdgeContext.Provider>
        </View>}
        {props.facts || props.footer ? (
          <View
            pointerEvents="box-none"
            testID={`${testID}.footer`}
            style={[
              {
                flexDirection: 'row',
                alignItems: 'center',
                // A card's facts stand at its foot, so cards sharing a grid row keep one facts baseline.
                ...(plain ? { minHeight: HAPPIER_WIDGET_FRAME_METRICS.plainFooterMinHeightPx } : { marginTop: 'auto', paddingHorizontal: inset, paddingBottom: inset, flexWrap: 'wrap', gap: HAPPIER_WIDGET_FRAME_METRICS.headerGapPx }),
              },
              plain ? { marginTop: -HAPPIER_WIDGET_FRAME_METRICS.plainFooterOverlapPx, paddingBottom: HAPPIER_WIDGET_FRAME_METRICS.plainFooterOverlapPx } : null,
            ]}
          >
            {renderSlot(props.facts, 'source', `${testID}.facts`, renderText)}
            {props.footer}
          </View>
        ) : null}
      </HappierDisclosure>
      {props.overlay ?? null}
    </HappierMaterialSurface>
  );
}
