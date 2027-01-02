import { createContext, isValidElement, useContext, useRef, useState, type ReactNode } from 'react';
import { Platform, StyleSheet, View, type ViewStyle } from 'react-native';

import { HAPPIER_PAGE_METRICS } from '../layout/pageMetrics.js';
import { useHappierPageSection } from '../layout/PageSection.js';
import { useHappierSectionContent } from '../layout/sectionContent.js';
import { HappierBodyEdgeContext, useHappierColumnEdgePx, useHappierColumnEdgeRemainder } from '../layout/columnEdge.js';
import { HAPPIER_COLLECTION_LIST_METRICS, useHappierCollectionListRow } from '../collection/CollectionList.js';
import { HappierText } from '../text/Text.js';
import { HAPPIER_TYPE_SCALE } from '../text/typeScale.js';
import { HAPPIER_BALANCED_TEXT_WRAP } from '../text/balancedTextWrap.js';
import type { HappierTone } from '../semantics.js';
import { HAPPIER_MENU_ROW_METRICS } from '../interaction/Menu.js';
import { HappierDisclosureToggle, type HappierDisclosureToggleProps } from '../collection/DisclosureToggle.js';
import { useHappierMaterialColorResolver } from '../layout/Surface.js';

export type HappierSurfaceStateKind = 'empty' | 'loading' | 'success' | 'error' | 'warning' | 'unavailable' | 'denied';

/** A failure kind selects one semantic glyph, in a card and a line alike, resolved by the icon adapter. */
export function resolveHappierStateFailureGlyph(kind: HappierSurfaceStateKind) {
  if (kind === 'error') return 'failure' as const;
  if (kind === 'unavailable') return 'unavailable' as const;
  if (kind === 'denied') return 'denied' as const;
  return undefined;
}

/**
 * The one tint of a state line's glyph: rose for a failure and amber for a warning (DESIGN: amber needs you, rose
 * failed); everything else is muted. A card keeps its glyph calm; its words carry the trouble.
 */
export function resolveHappierStateLineGlyphTone(kind: HappierSurfaceStateKind): HappierTone {
  if (kind === 'error') return 'danger';
  if (kind === 'warning') return 'warning';
  return 'muted';
}

/** Static cards stay quiet; the lifecycle caller owns the urgency of a transition. */
export function resolveHappierStateAnnouncement(semantics?: 'status' | 'alert') {
  return {
    accessibilityRole: semantics === 'alert' ? 'alert' as const : semantics === 'status' ? 'text' as const : undefined,
    accessibilityLiveRegion: semantics === 'alert' ? 'assertive' as const : semantics === 'status' ? 'polite' as const : undefined,
    role: semantics,
    'aria-live': semantics === 'alert' ? 'assertive' as const : semantics === 'status' ? 'polite' as const : undefined,
  };
}

/**
 * How the container around a sized state is sized: `fill` (a pane or page, the default) has room to spare, so the
 * state sits a little above its centre (`liftPx`); `content` (a popover or window that shrink-wraps the state) has
 * none, so the lift would only read as slack below it; `compact` (a card holding one row of body) has less than the
 * sized state takes, so the state keeps to its content and draws its scene at `thumb`. The container declares it; the frame decides the lift. A page
 * section's sheet always shrink-wraps, so a state in one needs no declaration.
 */
export const HappierSurfaceStateFit = createContext<'fill' | 'content' | 'compact'>('fill');
/** Inside a `start` frame the frame owns the state's vertical room; the tile draws none of its own (page variant). */
const HappierSurfaceStateStartFrame = createContext(false);

/**
 * The frame fills the room its container has, and is as tall as its words where the container only wraps it. In a
 * browser `flex: 1` does both. Native layout reads it as a base height of 0, so under a page header, in a column with
 * no height of its own, the words got no height and the action lay over them.
 */
const SURFACE_STATE_FRAME_ROOM: ViewStyle = Platform.OS === 'web'
  ? { flex: 1 }
  : { flexGrow: 1, flexShrink: 1, flexBasis: 'auto' };

/** The container owns placement; adapters supply themed content, never a second frame. */
export function HappierSurfaceStateFrame(props: Readonly<{
  size?: HappierStateSize;
  /**
   * `start`: under a page's own header and tabs the state stands where the first section would be (the page
   * variant, `HAPPIER_EMPTY_STATE_FRAME.page`), never floated in the middle of a tall page. Default `center`.
   */
  placement?: 'center' | 'start';
  testID?: string;
  accessibilitySemantics?: 'status' | 'alert';
  children: ReactNode;
}>) {
  const metrics = props.size ? HAPPIER_STATE_SIZE_METRICS[props.size] : null;
  const inHostSection = useHappierSectionContent();
  const inSection = useHappierPageSection() !== null || inHostSection;
  const fit = useContext(HappierSurfaceStateFit);
  const lift = fit !== 'fill' || inSection ? 0 : metrics?.liftPx ?? 0;
  const padding = fit === 'compact' ? 0 : 24;
  const start = props.placement === 'start';
  const horizontalPadding = useHappierColumnEdgeRemainder(HAPPIER_PAGE_METRICS.pageTextInsetPx);
  return (
    <View testID={props.testID} {...resolveHappierStateAnnouncement(props.accessibilitySemantics)} style={start
      ? { ...SURFACE_STATE_FRAME_ROOM, alignItems: 'center', justifyContent: 'flex-start', paddingHorizontal: horizontalPadding,
          paddingTop: HAPPIER_EMPTY_STATE_FRAME.page.paddingTop, paddingBottom: HAPPIER_EMPTY_STATE_FRAME.page.paddingBottom }
      : metrics
      ? { ...SURFACE_STATE_FRAME_ROOM, alignItems: 'center', justifyContent: 'center', paddingHorizontal: horizontalPadding, paddingTop: padding, paddingBottom: padding + lift }
      : { ...SURFACE_STATE_FRAME_ROOM, alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <HappierSurfaceStateStartFrame.Provider value={start}>
      <View testID={props.testID ? `${props.testID}-card` : undefined} style={metrics
        ? { width: '100%', alignItems: 'center', maxWidth: start ? undefined : metrics.measurePx }
        // Unsized, the card still takes its frame's width up to the measure: a centred card with no width
        // shrink-wraps, and on iOS its words then lay out at their natural width past the screen's edges.
        : { width: '100%', maxWidth: start ? undefined : 560, alignSelf: 'center', padding: start ? 0 : 24 }}>
        {props.children}
      </View>
      </HappierSurfaceStateStartFrame.Provider>
    </View>
  );
}

/**
 * The room a freshness line's words ask for before its recoveries move under them: enough for a short
 * reason on one or two lines.
 */
const LINE_TEXT_BASIS_PX = 180;
/**
 * The room a state line's sentence keeps beside its recoveries. On a phone a lone "Retry" still fits beside a
 * readable sentence, also in a section's sheet with its glyph column (DESIGN-ACCEPT-4 M2: 260 put it beneath there),
 * while a pair ("Retry · Details") would squeeze it to three lines, so the pair moves beneath,
 * on the sentence's edge (phones recompose: only a short value stays right of its words). A menu's line keeps the
 * shorter room: its rows are narrow by design and its recovery stays on the row.
 */
const STATE_LINE_TEXT_BASIS_PX = 220;

/**
 * The one in-list state line (lab 0 "N"): one compact sentence, glyph and inline recovery; diagnostic
 * detail never enters a list line. Happier core's `EmptyState layout="line"` and the plugin line states
 * both draw this, binding only their own text and glyphs. The glyph keeps the size its binding gives it:
 * a line's quiet ring or warning never grows into a row glyph.
 */
export function HappierStateLine(props: Readonly<{
  testID?: string;
  icon?: ReactNode;
  children: ReactNode;
  action?: ReactNode;
  /** Opened detail of the line (a failure's code), on the next line at the sentence's edge. */
  below?: ReactNode;
  /**
   * `trailing` (default): the recovery on the line's end, the sentence wrapping beside it. `below`: a failure
   * that carries Details is a small block, so its actions form one row under the sentence, on its edge
   * (owner 11-08), and the opened code follows them. `after`: the way forward follows its sentence, on the
   * same line while both fit and beneath the words when the sentence needs the row, never at the far end of a
   * wide column (WAVE-ACCEPT-1117C: "Show all kinds" floated ~460 px from its sentence). `end`: a door-width notice's
   * one round recovery (first-open notices): flush on the line's far end and centred on the whole text block, never
   * moved beneath it, so a title and its second line read beside one button.
   */
  actionPlacement?: 'trailing' | 'below' | 'after' | 'end';
  /** The sentence's line height, so the glyph centres on its first line; absent, the line text's. */
  textLineHeightPx?: number;
  accessibilitySemantics?: 'status' | 'alert';
  /**
   * `menu`: the line sits among a transient menu's rows, so it takes the menu row's height, inset and
   * glyph column, and its sentence starts on the options' label edge. `catalog`: it sits among described
   * catalog records (an Add dialog's list), so its glyph takes their mark column and the sentence their titles' edge.
   */
  density?: 'menu' | 'catalog';
}>) {
  const metrics = HAPPIER_STATE_LINE_METRICS;
  const menu = props.density === 'menu';
  // In a page section's sheet the line stands on the rows' edge (the sheet's row inset), not the
  // collection column's text inset.
  const pageSection = useHappierPageSection();
  // Loose in a page or detail column (no sheet around it) it stands on the column's text edge, under the
  // titles, rather than the collection's inset.
  const columnEdgePx = useHappierColumnEdgePx();
  // In a body that draws its own content edge (a widget body) the line stands on that edge.
  const onBodyEdge = useContext(HappierBodyEdgeContext);
  // Among a collection list's rows the line takes their glyph box and inset. Anywhere else with no row edge of its
  // own (loose on a page, beside the page's titles) there are no rows to align with: it stands on the page's text
  // edge, its glyph on that edge (OWNER-UI-1115B A2).
  const inCollectionList = useHappierCollectionListRow();
  const loosePage = !menu && props.density !== 'catalog' && !onBodyEdge && !pageSection && !inCollectionList;
  // The glyph sits in the leading column of the rows around it, so the sentence starts on their titles'
  // edge: a menu's icon box, a page section's leading column, or a collection row's glyph box. A body that
  // draws its own edge has no glyph column, so there the glyph itself stands on that edge.
  const glyphColumn = menu
    ? { boxPx: HAPPIER_MENU_ROW_METRICS.iconBoxSizePx, gapPx: HAPPIER_MENU_ROW_METRICS.iconMarginRightPx }
    : props.density === 'catalog'
      ? { boxPx: HAPPIER_COLLECTION_LIST_METRICS.catalogRow.markBox, gapPx: HAPPIER_COLLECTION_LIST_METRICS.catalogRow.markGap }
    : onBodyEdge || loosePage
      ? { boxPx: metrics.glyphPx, gapPx: metrics.gapPx }
    : pageSection
      ? { boxPx: HAPPIER_PAGE_METRICS.rowLeadingColumnPx, gapPx: HAPPIER_PAGE_METRICS.rowLeadingGapPx }
      : { boxPx: HAPPIER_COLLECTION_LIST_METRICS.rowGlyphBox, gapPx: HAPPIER_COLLECTION_LIST_METRICS.rowGlyphGap };
  const sentenceEdgePx = props.icon ? glyphColumn.boxPx + glyphColumn.gapPx : 0;
  const actionsBelow = props.actionPlacement === 'below';
  const actionsAfter = props.actionPlacement === 'after' && props.action != null;
  const actionsEnd = props.actionPlacement === 'end' && props.action != null;
  return (
    <View testID={props.testID} {...resolveHappierStateAnnouncement(props.accessibilitySemantics)} style={{
      minHeight: menu ? HAPPIER_MENU_ROW_METRICS.minHeightPx : metrics.minHeightPx,
      ...(pageSection?.rowBleedPx && !menu && !onBodyEdge ? { marginHorizontal: -pageSection.rowBleedPx } : {}),
      // A menu row stands inset in its list and then pads its content, so a line among them sits on that same edge.
      paddingHorizontal: menu
        ? HAPPIER_MENU_ROW_METRICS.paddingHorizontalPx
        : onBodyEdge
          ? 0
          : pageSection?.rowInsetPx
          ?? (columnEdgePx > 0 || loosePage ? Math.max(0, HAPPIER_PAGE_METRICS.pageTextInsetPx - columnEdgePx) : metrics.paddingHorizontalPx),
      paddingVertical: metrics.paddingVerticalPx,
      // One line that wraps its sentence, never its parts: the glyph and the recovery stay beside the
      // text in a narrow column instead of stacking above and below it.
      flexDirection: 'row',
      // The recovery stays on the line's trailing edge and the sentence wraps beside it (owner 11-06: Retry
      // belongs on the right of its error). Only a column too narrow for a readable sentence beside it puts
      // the recovery under the words.
      flexWrap: actionsEnd ? 'nowrap' : 'wrap',
      alignItems: 'center',
      gap: metrics.gapPx,
    }}>
      {/* The glyph and its sentence wrap as one unit, so a narrow column never leaves the glyph alone above the text.
          The glyph stands on the sentence's first line, never centred on a wrapped paragraph. */}
      <View style={{
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: glyphColumn.gapPx,
        flexShrink: 1,
        minWidth: 0,
        // The sentence takes the room the recovery leaves and wraps there; it moves the recovery beneath only
        // when that room is narrower than a readable sentence.
        ...(props.action && !actionsAfter ? actionsBelow ? { flexBasis: '100%' } : actionsEnd ? { flexGrow: 1, flexBasis: 0 }
          : { flexGrow: 1, flexBasis: menu ? LINE_TEXT_BASIS_PX : STATE_LINE_TEXT_BASIS_PX } : {}),
      }}>
        {props.icon ? <View style={{ flexShrink: 0, width: glyphColumn.boxPx, height: props.textLineHeightPx ?? metrics.text.lineHeight, alignItems: 'center', justifyContent: 'center' }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">{props.icon}</View> : null}
        {actionsAfter ? (
          // The words and their way forward wrap as one run: side by side while they fit, the action beneath on the
          // sentence's edge once the sentence takes the row.
          <View style={{ flexShrink: 1, minWidth: 0, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: metrics.gapPx }}>
            <View style={{ flexShrink: 1, minWidth: 0 }}>{props.children}</View>
            {/* At least one text line tall, so the run stays on the sentence's first line and the glyph stays centred on
                it; a floor, not a height, so a large system text size grows the recovery instead of clipping it. */}
            <View style={{ flexShrink: 0, minHeight: props.textLineHeightPx ?? metrics.text.lineHeight, justifyContent: 'center' }}>{props.action}</View>
          </View>
        ) : <View style={{ flexShrink: 1, minWidth: 0 }}>{props.children}</View>}
      </View>
      {/* Beside the sentence the growing sentence leaves it at the line's end; moved beneath, it starts on the
          sentence's edge, under the words it recovers, rather than alone at the far end of its own row. */}
      {/* On the trailing edge the recovery stands on the sentence's first line, like the glyph, never centred on a
          wrapped paragraph (LABPARITY-ACCEPT-B-1118 fix 11): a box one text line tall centres it there. */}
      {actionsEnd ? <View style={{ flexShrink: 0, alignSelf: 'center' }}>{props.action}</View> : null}
      {props.action && !actionsAfter && !actionsEnd ? <View style={actionsBelow ? { flexBasis: '100%', paddingLeft: sentenceEdgePx } : {
        flexShrink: 0, marginLeft: sentenceEdgePx, alignSelf: 'flex-start',
        minHeight: props.textLineHeightPx ?? metrics.text.lineHeight, justifyContent: 'center',
      }}>{props.action}</View> : null}
      {props.below ? <View style={{ flexBasis: '100%', paddingLeft: sentenceEdgePx }}>{props.below}</View> : null}
    </View>
  );
}

/**
 * A state's diagnostic, folded behind the shared in-place disclosure ("› Details"). The open bit is local; the code
 * appears in place. The caret, label text and code are host bindings; the toggle is {@link HappierDisclosureToggle}.
 */
export function HappierStateDetails(props: Readonly<{
  testID?: string;
  markerTestID?: string;
  label: string;
  details: string;
  /** The compact caret for the open state (the host's caret, or the drawn chevron without a host). */
  renderCaret: (open: boolean) => ReactNode;
  /** The label in the host's meta text; absent, the environment's. */
  renderLabel?: (label: string) => ReactNode;
  focusColor?: string;
  renderDetails?: (details: string) => ReactNode;
  /** Bind the existing disclosure intent without moving its open state into the adapter. */
  renderToggle?: (props: HappierDisclosureToggleProps) => ReactNode;
  /** `start` for a state that stands on a left edge (an inline state): the disclosure joins that edge. */
  align?: 'start' | 'center';
}>) {
  const start = props.align === 'start';
  const [open, setOpen] = useState(false);
  const toggleProps: HappierDisclosureToggleProps = {
    testID: props.testID ? `${props.testID}-details-toggle` : undefined,
    label: props.label,
    open,
    onPress: () => setOpen(value => !value),
    caret: props.renderCaret(open),
    renderLabel: props.renderLabel,
    focusColor: props.focusColor,
    align: start ? 'start' : 'center',
    // The action above owns the gap: the toggle's hit area never reaches back into it.
    hitReach: { top: 0 },
  };
  return (
  <View testID={props.markerTestID} style={{ alignItems: start ? 'flex-start' : 'center', marginTop: start ? 4 : 12, gap: 6 }}>
    {props.renderToggle ? props.renderToggle(toggleProps) : <HappierDisclosureToggle {...toggleProps} />}
    {open ? props.renderDetails?.(props.details) ?? <HappierText testID={props.testID ? `${props.testID}-details-code` : undefined} variant="code" tone="secondary" selectable style={{ textAlign: 'center' }}>{props.details}</HappierText> : null}
  </View>
  );
}

/** Shared retained-content line; each adapter binds its palette, text and recovery control. */
export function HappierFreshnessLine(props: Readonly<{
  testID?: string;
  busy?: boolean;
  colors: Readonly<{ background: string; border: string }>;
  icon: ReactNode;
  children: ReactNode;
  action?: ReactNode;
  /**
   * The line sits on a sheet or card that already draws the surface (a widget body): it is one plain
   * line on that sheet, aligned with its content, never a filled strip boxed inside it.
   */
  onSheet?: boolean;
  /**
   * `line` (default): the strip under a surface's header. `chip`: the same facts as one inline status at a
   * header's or tab bar's end ("● Live", "As of 10:42 · Retry"), sized to its words, with no strip.
   * `inline`: a page header's facts line, as tall as its words; the recovery follows the sentence and wraps with it.
   */
  presentation?: 'line' | 'chip' | 'inline';
  /** Chip only: a quiet clause before the glyph ("Sampled only while you're looking"). */
  lead?: ReactNode;
  /**
   * `line` only: the recoveries start their own line beneath the words, on the words' edge, whatever room is left
   * beside them (a phone's line with more than one action, VISUAL-344 N2).
   */
  actionsBeneath?: boolean;
}>) {
  const metrics = HAPPIER_FRESHNESS_LINE_METRICS;
  const paintColor = useHappierMaterialColorResolver();
  const chip = props.presentation === 'chip';
  const inline = props.presentation === 'inline';
  const plain = chip || inline || props.onSheet === true;
  const pageSection = useHappierPageSection();
  return (
    <View testID={props.testID} accessibilityRole="text" accessibilityLiveRegion="polite" role="status" aria-live="polite" aria-busy={props.busy || undefined} style={{
      // The line is a quiet box among the list's boxes (owner 2026-11-11, phone 01): on the rows' inset in a page
      // section, else on the list's box edge (its search field's), a header gap clear of its neighbours; never a
      // full-bleed band with hard edges.
      ...(plain ? null : {
        marginHorizontal: pageSection ? pageSection.rowInsetPx : HAPPIER_COLLECTION_LIST_METRICS.toolsInset,
        marginVertical: HAPPIER_COLLECTION_LIST_METRICS.headerGap,
        borderRadius: HAPPIER_COLLECTION_LIST_METRICS.rowRadius,
        borderWidth: StyleSheet.hairlineWidth,
      }),
      flexDirection: 'row',
      alignItems: 'center',
      gap: chip ? metrics.chip.gapPx : metrics.gapPx,
      minHeight: inline ? undefined : chip ? metrics.chip.minHeightPx : metrics.minHeightPx,
      flexShrink: chip ? 1 : undefined,
      minWidth: chip ? 0 : undefined,
      paddingLeft: plain ? 0 : metrics.paddingStartPx,
      paddingRight: plain ? 0 : metrics.paddingEndPx,
      paddingVertical: chip || inline ? 0 : metrics.paddingVerticalPx,
      backgroundColor: plain ? 'transparent' : paintColor(props.colors.background),
      borderColor: props.colors.border,
      // A line whose recoveries no longer fit beside its words moves them beneath (time over reason over
      // actions), never squeezing the sentence to an ellipsis. A page header's facts line (`inline`) is one row:
      // its words shrink to one line and its recovery stays beside them, so the header never grows (R139).
      flexWrap: chip || inline ? undefined : 'wrap',
    }}>
      {chip ? props.lead ?? null : null}
      {inline ? (
        <>
          {props.icon}
          <View style={{ flexShrink: 1, minWidth: 0 }}>{props.children}</View>
          {props.action ? <View style={{ flexShrink: 0 }}>{props.action}</View> : null}
        </>
      ) : chip ? (
        <>
          {props.icon}
          <View style={{ flexShrink: 1, minWidth: 0 }}>{props.children}</View>
          {props.action ?? null}
        </>
      ) : (
        <>
          {/* The glyph sits on the first line of the words, never centred on a block that stacked to several lines. */}
          <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: metrics.gapPx, flexGrow: 1, flexShrink: 1, minWidth: 0,
            flexBasis: props.action ? LINE_TEXT_BASIS_PX : 'auto' }}>
            <View style={{ height: metrics.text.lineHeight, justifyContent: 'center' }}>{props.icon}</View>
            <View style={{ flex: 1, minWidth: 0 }}>{props.children}</View>
          </View>
          {props.action ? <View style={props.actionsBeneath
            ? { flexBasis: '100%', paddingLeft: metrics.glyphPx + metrics.gapPx }
            : { flexShrink: 0, marginLeft: 'auto' }}>{props.action}</View> : null}
        </>
      )}
    </View>
  );
}

/**
 * The words of a freshness line as two clauses (L4, FB1o): "As of 14:02 · MacBook Pro isn't answering"
 * on one line when both fit, otherwise the time over the reason. The dot belongs to the line, not to the
 * reason: it rides the end of the first clause and is not drawn once the reason starts a line of its own
 * (it keeps its width, so hiding it never re-flows the clauses). Each realm binds its own text.
 */
export function HappierFreshnessClauses(props: Readonly<{
  asOf: ReactNode | null;
  reason: ReactNode | null;
  separator: (hidden: boolean) => ReactNode;
}>) {
  const [stacked, setStacked] = useState(false);
  // On the web a box reports only when its size changes, and a reason pushed to the next line keeps its size. The
  // block's own height always changes when the two stop or start sharing a line.
  const heights = useRef<{ block: number | null; first: number | null; reason: number | null }>({ block: null, first: null, reason: null });
  const measure = (box: 'block' | 'first' | 'reason', height: number) => {
    heights.current[box] = height;
    const { block, first, reason } = heights.current;
    if (block === null || first === null || reason === null) return;
    const next = block > Math.max(first, reason) + 1;
    setStacked((current) => current === next ? current : next);
  };
  if (props.asOf === null || props.reason === null) return <>{props.asOf ?? props.reason}</>;
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', minWidth: 0 }}
      onLayout={(event) => measure('block', event.nativeEvent.layout.height)}>
      <View style={{ flexDirection: 'row', alignItems: 'baseline', flexShrink: 0 }}
        onLayout={(event) => measure('first', event.nativeEvent.layout.height)}>
        {props.asOf}
        {props.separator(stacked)}
      </View>
      <View style={{ flexShrink: 1, minWidth: 0 }} onLayout={(event) => measure('reason', event.nativeEvent.layout.height)}>
        {props.reason}
      </View>
    </View>
  );
}

/**
 * The single implementation owner for Happier's centered informational state
 * (UI-T27) — the shape behind "nothing here yet", "still loading" and "that
 * failed".
 *
 * Extracted from `apps/ui/sources/components/ui/lists/CenteredInfoTile.tsx` and
 * `apps/ui/sources/components/ui/empty/EmptyState.tsx`, whose measured layout it
 * preserves exactly: the full-width centered column, the 32/16 padding pair, the
 * 520pt readable measure, and the action slot's 16pt offset.
 *
 * **Typography stays with its owner.** A slot given a rendered element is
 * rendered as-is, so Happier core keeps supplying Unistyles typography through
 * its own `Text` adapter — which is what keeps the `uiFontScale` local setting
 * applying (§3.10.8). A slot given a plain string is rendered through the shared
 * {@link HappierText} against the environment theme, which is what a plugin
 * surface — with no Unistyles — needs.
 */
const INFO_STATE_MEASURE = 520;
const INFO_STATE_VERTICAL_PADDING = 32;
const INFO_STATE_HORIZONTAL_PADDING = 16;
const INFO_STATE_TITLE_GAP = 6;
const INFO_STATE_ACTION_GAP = 16;

/**
 * Set by an unsized {@link HappierInfoState} with an action: the state pads itself as one block, so its
 * tile draws no vertical padding and the action sits one action gap under the copy, not under a padded
 * tile (lab p5 files: Try again 16 below the reason).
 */
const InfoStateFramesTile = createContext(false);

/**
 * The container a state sits in (pane-states lab 0). One composition, stepped by container so every
 * surface stops hand-sizing its states:
 *
 * - `pane`: the 340 right-sidebar pane — measure 272, centred a little above the middle.
 * - `details`: the details drawer — measure 380, one step larger.
 * - `page`: an app page's content column — measure 440, larger glyph and title.
 * - `phone`: a phone pane or pushed route — measure 320, larger copy, full-width actions.
 *
 * `undefined` keeps the legacy centred column (520 measure) for consumers outside a sized container.
 */
export type HappierStateSize = 'pane' | 'details' | 'page' | 'phone';

type HappierStateSizeMetrics = Readonly<{
  /** Readable measure of the title and copy. */
  measurePx: number;
  glyphPx: number;
  /** Space between the glyph and the title. */
  glyphGapPx: number;
  title: Readonly<{ fontSize: number; lineHeight: number }>;
  body: Readonly<{ fontSize: number; lineHeight: number }>;
  /** Space between the title and the copy. */
  bodyGapPx: number;
  /** Space between the copy and the actions. */
  actionGapPx: number;
  /** Space above the quiet lines under the actions (How it works, a note, a live line). */
  quietGapPx: number;
  quiet: Readonly<{ fontSize: number; lineHeight: number }>;
  /** Extra room under the state so it sits a little above the container's middle. */
  liftPx: number;
  /** Phones stretch the actions to the column's width. */
  fullWidthActions: boolean;
}>;

export const HAPPIER_STATE_SIZE_METRICS: Readonly<Record<HappierStateSize, HappierStateSizeMetrics>> = Object.freeze({
  pane: Object.freeze({
    measurePx: 272,
    glyphPx: 26,
    glyphGapPx: 14,
    title: Object.freeze({ fontSize: 15, lineHeight: 20 }),
    body: Object.freeze({ fontSize: 13, lineHeight: 19 }),
    bodyGapPx: 5,
    actionGapPx: 16,
    quietGapPx: 12,
    quiet: Object.freeze({ fontSize: 12, lineHeight: 17 }),
    liftPx: 40,
    fullWidthActions: false,
  }),
  details: Object.freeze({
    measurePx: 380,
    glyphPx: 26,
    glyphGapPx: 14,
    title: Object.freeze({ fontSize: 17, lineHeight: 22 }),
    body: Object.freeze({ fontSize: 13.5, lineHeight: 20 }),
    bodyGapPx: 5,
    actionGapPx: 16,
    quietGapPx: 12,
    quiet: Object.freeze({ fontSize: 12, lineHeight: 17 }),
    liftPx: 40,
    fullWidthActions: false,
  }),
  page: Object.freeze({
    measurePx: 440,
    glyphPx: 30,
    glyphGapPx: 18,
    title: Object.freeze({ fontSize: 20, lineHeight: 26 }),
    body: Object.freeze({ fontSize: 14, lineHeight: 21 }),
    bodyGapPx: 7,
    actionGapPx: 20,
    quietGapPx: 12,
    quiet: Object.freeze({ fontSize: 12, lineHeight: 17 }),
    liftPx: 96,
    fullWidthActions: false,
  }),
  phone: Object.freeze({
    measurePx: 320,
    glyphPx: 28,
    glyphGapPx: 14,
    title: Object.freeze({ fontSize: 19, lineHeight: 25 }),
    body: Object.freeze({ fontSize: 15, lineHeight: 21 }),
    bodyGapPx: 6,
    actionGapPx: 20,
    quietGapPx: 12,
    quiet: Object.freeze({ fontSize: 13, lineHeight: 18 }),
    liftPx: 40,
    fullWidthActions: true,
  }),
});

/**
 * The freshness line of stale content (pane-states lab 0, "Stale"): last-known content stays at full
 * strength and one quiet line under the header says as of when, why, and offers Retry. It never sits
 * over an empty body — a surface that never loaded is loading or failed, not stale.
 */
export const HAPPIER_FRESHNESS_LINE_METRICS = Object.freeze({
  minHeightPx: 32,
  paddingStartPx: 16,
  paddingEndPx: 12,
  /** Block padding: a stacked line keeps air above and below; one line still makes the 32 pt minimum. */
  paddingVerticalPx: 6,
  gapPx: 8,
  /** The column rows' own glyph, so a notice among them sits on their icon column (owner 2026-12-10). */
  glyphPx: HAPPIER_COLLECTION_LIST_METRICS.rowGlyph,
  text: Object.freeze({ fontSize: 12, lineHeight: 16 }),
  /** The inline chip (resources lab `.rs-live`): a 6 pt dot or the 13 pt glyph, then the words, 6 pt apart. */
  chip: Object.freeze({ minHeightPx: 24, gapPx: 6, dotPx: 6 }),
});

/**
 * The in-list line (lab 0, "N"): one quiet line on the rows' edge — glyph, one sentence, an inline
 * link. A section keeps its title and this line; it is never removed because it is empty or failed.
 */
export const HAPPIER_STATE_LINE_METRICS = Object.freeze({
  minHeightPx: 32,
  paddingHorizontalPx: HAPPIER_COLLECTION_LIST_METRICS.contentInset,
  /** The meta step's line plus this air on each side makes the 32 pt line (DR4 D7: on the type and spacing scales). */
  paddingVerticalPx: 8,
  gapPx: 8,
  glyphPx: 14,
  text: Object.freeze({ fontSize: HAPPIER_TYPE_SCALE.meta.fontSize, lineHeight: HAPPIER_TYPE_SCALE.meta.lineHeight }),
});

export type HappierInfoTileProps = Readonly<{
  /** Leading glyph, already themed by the caller. */
  icon?: ReactNode;
  title?: ReactNode;
  description?: ReactNode;
  /** Semantic colour for string slots. Ignored for slots the caller renders itself. */
  tone?: HappierTone;
  /** A wait is not an event: its words read as one quiet body line, never with a heading's weight (lab `es-kit` K0). */
  quietTitle?: boolean;
  paddingHorizontal?: number;
  /** Overrides the column's vertical padding (a framed page state supplies its own). */
  paddingVertical?: number;
  /** The container's size step; sets the readable measure. */
  size?: HappierStateSize;
  /** An unsized state's type: a page state's hero headline and intro (`HAPPIER_EMPTY_STATE_FRAME.pageType`). */
  type?: HappierInfoTileType;
}>;

export type HappierInfoTileType = Readonly<{
  title: Readonly<{ fontSize: number; lineHeight: number; letterSpacing: number }>;
  body: Readonly<{ fontSize: number; lineHeight: number; letterSpacing: number }>;
}>;

export type HappierInfoStateProps = Readonly<{
  /** The informational body — normally a {@link HappierInfoTile}. */
  children?: ReactNode;
  /** Call-to-action rendered below the body. */
  action?: ReactNode;
  testID?: string;
  actionTestID?: string;
  accessibilityRole?: 'alert';
  accessibilityLiveRegion?: 'none' | 'polite' | 'assertive';
  busy?: boolean;
  /** The container's size step; sets the measure and the action slot's offset. */
  size?: HappierStateSize;
}>;

function renderSlot(
  slot: ReactNode,
  semantic: Readonly<{
    variant: 'heading' | 'meta' | 'body';
    tone: HappierTone;
    gap: number;
    /** A sized state's type step (`HAPPIER_STATE_SIZE_METRICS`); unsized keeps the variant's own. */
    type?: Readonly<{ fontSize: number; lineHeight: number }>;
  }>,
): ReactNode {
  if (slot === null || slot === undefined || slot === false || slot === '') return null;
  if (isValidElement(slot)) return slot;

  return (
    <HappierText
      variant={semantic.variant}
      tone={semantic.tone}
      style={{ textAlign: 'center', marginBottom: semantic.gap, ...semantic.type, ...HAPPIER_BALANCED_TEXT_WRAP }}
    >
      {slot}
    </HappierText>
  );
}

/**
 * The centered icon / title / description column.
 *
 * Happier core's `CenteredInfoTile` is this component; so is the body of every
 * plugin loading, empty and error state.
 */
export function HappierInfoTile({
  icon,
  title,
  description,
  tone,
  quietTitle,
  paddingHorizontal,
  paddingVertical,
  size,
  type,
}: HappierInfoTileProps) {
  const measure = size ? HAPPIER_STATE_SIZE_METRICS[size].measurePx : INFO_STATE_MEASURE;
  const framed = useContext(InfoStateFramesTile);
  const startFrame = useContext(HappierSurfaceStateStartFrame);
  return (
    <View
      style={{
        width: '100%',
        alignItems: 'center',
        // A sized state is placed by its container (`SurfaceStateCard`), so it draws no padding of its own.
        paddingVertical: paddingVertical ?? (size || framed ? 0 : INFO_STATE_VERTICAL_PADDING),
        paddingHorizontal: paddingHorizontal ?? (size || startFrame ? 0 : INFO_STATE_HORIZONTAL_PADDING),
      }}
    >
      {icon}
      <View style={{ width: '100%', maxWidth: startFrame ? undefined : measure }}>
        {renderSlot(title, {
          variant: quietTitle ? 'body' : 'heading',
          tone: tone ?? (quietTitle ? 'secondary' : 'neutral'),
          gap: size ? HAPPIER_STATE_SIZE_METRICS[size].bodyGapPx : INFO_STATE_TITLE_GAP,
          type: size ? HAPPIER_STATE_SIZE_METRICS[size][quietTitle ? 'body' : 'title'] : type?.[quietTitle ? 'body' : 'title'],
        })}
        {renderSlot(description, {
          variant: 'meta',
          tone: 'secondary',
          gap: 0,
          type: size ? HAPPIER_STATE_SIZE_METRICS[size].body : type?.body,
        })}
      </View>
    </View>
  );
}

/**
 * A {@link HappierInfoTile} plus the call-to-action slot beneath it.
 *
 * Happier core's `EmptyState` is this component wrapped around
 * `CenteredInfoTile`; the plugin adapters wrap it around a `HappierInfoTile`.
 * Keeping the tile a child rather than a prop is what lets core keep its own
 * tile adapter — which six other core surfaces already render — instead of
 * acquiring a second one.
 */
export function HappierInfoState({
  children,
  action,
  testID,
  actionTestID,
  accessibilityRole,
  accessibilityLiveRegion,
  busy,
  size,
}: HappierInfoStateProps) {
  const metrics = size ? HAPPIER_STATE_SIZE_METRICS[size] : null;
  const hasAction = action !== null && action !== undefined;
  // Unsized: the padding wraps copy and action together, never the copy alone; a `start` frame owns that room itself.
  const frames = hasAction && !size;
  const startFrame = useContext(HappierSurfaceStateStartFrame);
  return (
    <View
      testID={testID}
      role={accessibilityRole}
      accessibilityRole={accessibilityRole}
      accessibilityLiveRegion={accessibilityLiveRegion}
      accessibilityState={busy === true ? { busy: true } : undefined}
      aria-live={accessibilityLiveRegion === 'none' ? 'off' : accessibilityLiveRegion}
      aria-busy={busy || undefined}
      style={{ width: '100%', alignItems: 'center', paddingVertical: frames && !startFrame ? INFO_STATE_VERTICAL_PADDING : 0 }}
    >
      <InfoStateFramesTile.Provider value={frames}>{children}</InfoStateFramesTile.Provider>
      {hasAction ? (
        <View
          testID={actionTestID}
          style={{
            width: '100%',
            maxWidth: startFrame ? undefined : metrics?.measurePx ?? INFO_STATE_MEASURE,
            alignItems: metrics?.fullWidthActions ? 'stretch' : 'center',
            marginTop: metrics?.actionGapPx ?? INFO_STATE_ACTION_GAP,
          }}
        >
          {action}
        </View>
      ) : null}
    </View>
  );
}

/**
 * The frames of an empty state, shared by Happier core's `EmptyState` and the
 * public plugin `EmptyState` (colours are the adapter's).
 *
 * - `page`: a whole page or pane with nothing in it sits in the content column
 *   on the sheets' edges, with room above and below, so it reads as the page's
 *   content rather than a card dropped on it.
 * - `add`: the dashed outline of an invitation to add the first item — only for
 *   adding; `pageAdd` / `centeredAdd` are its spacing in each layout.
 */
export const HAPPIER_EMPTY_STATE_FRAME = Object.freeze({
  /**
   * The page variant (lab E1): on the sheets' edges, one section gap under whatever precedes it,
   * where the first section would be — never floated in the middle of a tall page. The tile inside
   * draws no padding of its own (`pageTilePaddingVertical`); these are the state's 36 / 28 / 30.
   */
  page: Object.freeze({
    marginHorizontal: HAPPIER_PAGE_METRICS.sheetInsetPx,
    marginTop: HAPPIER_PAGE_METRICS.sectionGapPx,
    borderRadius: HAPPIER_PAGE_METRICS.sheetRadiusPx,
    paddingTop: 36,
    paddingHorizontal: 12,
    paddingBottom: 30,
  }),
  pageTilePaddingVertical: 0,
  /**
   * A page state's headline and intro: the page's hero in the title role over one body line (lab E1, Design
   * Home first run), never a section heading's weight. Core and plugin page states read this one step.
   */
  pageType: Object.freeze({
    title: Object.freeze({ fontSize: HAPPIER_TYPE_SCALE.title.fontSize, lineHeight: HAPPIER_TYPE_SCALE.title.lineHeight,
      letterSpacing: HAPPIER_TYPE_SCALE.title.letterSpacing }),
    body: Object.freeze({ fontSize: HAPPIER_TYPE_SCALE.body.fontSize, lineHeight: HAPPIER_TYPE_SCALE.body.lineHeight,
      letterSpacing: HAPPIER_TYPE_SCALE.body.letterSpacing }),
  }),
  /**
   * Only an invitation to add (`variant="add"`: "No pools yet" → New pool) draws the dashed hairline:
   * dashed means "add something here". "All caught up", informational and offline states do not.
   */
  pageAdd: Object.freeze({
    borderWidth: 1,
    borderStyle: 'dashed' as const,
  }),
  centeredAdd: Object.freeze({ paddingBottom: 24 }),
  add: Object.freeze({
    borderWidth: 1,
    borderStyle: 'dashed' as const,
    borderRadius: HAPPIER_PAGE_METRICS.sheetRadiusPx,
  }),
  /** Why the viewer cannot take the state's action, in the action's place. */
  unavailableReason: Object.freeze({
    fontSize: 13,
    lineHeight: 18,
    textAlign: 'center' as const,
    maxWidth: 360,
  }),
});
