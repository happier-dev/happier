import { Children, Fragment, isValidElement, useContext, useState, type ReactElement, type ReactNode } from 'react';
import {
  Platform,
  View,
  type ViewStyle,
} from 'react-native';

import type {
  HappierAccessibilityRole,
  HappierAccessibilityState,
  HappierGestureResponderEvent,
  HappierLayoutChangeEvent,
  HappierPortableStyle,
  HappierStyleProp,
  HappierTextHostProps,
} from '../portableTypes.js';
import {
  resolveHappierTypeScale,
  type HappierTypeRole,
} from '../text/typeScale.js';
import {
  HAPPIER_COLLECTION_LIST_METRICS,
  HappierListRowFollowedContext,
  HappierListRowPrecedesSelectedContext,
  HappierListRowRule,
  resolveHappierListRowRuleShown,
} from './CollectionList.js';
import { HAPPIER_PAGE_METRICS } from '../layout/pageMetrics.js';
import { HappierIconLabelGrowthContext, resolveHappierIconBesideLabelPx, useHappierRowTextGrowth } from '../text/hostFontScale.js';
import { useHappierMaterialColorResolver } from '../layout/Surface.js';

/**
 * A work row's content on a collection's plane (lab `clflat`): identity, title with its quiet context, and one
 * status slot at the end. Sessions, Runs, scheduled work and plugin work lists draw the same anatomy at one of
 * three densities; navigation, selection, gestures and menus stay with the row's owner (List.Item, a
 * Session row), which wraps this leaf through `renderContainer`.
 *
 * The row lies flat: no sheet, border or shadow. The open row's fill and the pointer's hover are the only
 * surfaces it takes, in the list's row shape, from the colours its host supplies.
 */
export type HappierCollectionRowDensity =
  | 'compact'
  | 'comfortable'
  | 'detailed';

const CONTENT_PADDING_PX =
  HAPPIER_COLLECTION_LIST_METRICS.contentInset -
  HAPPIER_COLLECTION_LIST_METRICS.rowInset;

/**
 * The one geometry owner of collection work rows, on the 4 px grid (owner, 2026-12-01). Compact is the dense pointer
 * row (32, lab `clflat`); comfortable and detailed are one and two detail-line pitches taller (52, 72), the heights a
 * compact row reaches with one or two detail lines, so a list mixing both reads one pitch; a
 * touch-first compact row (`touchCompact`) is the phone's flat list row: its row-title line in the same breathing
 * room, so it is only as tall as that line needs — never the finger's target, whose hit area reaches past the drawn
 * row invisibly (owner 11-10). Text scaling may grow a row.
 */
export const HAPPIER_COLLECTION_ROW_METRICS = Object.freeze({
  height: Object.freeze({
    compact: 32,
    comfortable: 52,
    detailed: 72,
    // The phone's flat row: its title line with a little air, closer than a sheet row (owner 1250 #03: too spread).
    touchCompact: 32,
    /**
     * A sidebar's own one-line row (the session list's Sessions and Runs, its destinations, its folder trees): the
     * column's one row pitch (`HAPPIER_COLLECTION_LIST_METRICS.rowMinHeight`), so every sidebar row shares it. Its lined
     * rows keep the detail-line pitch.
     */
    sidebar: HAPPIER_COLLECTION_LIST_METRICS.rowMinHeight,
  }),
  /** The leading identity column and the mark inside it. */
  identity: Object.freeze({
    // The column's glyph box, so a work row's title starts on the same line as every navigation row's and group
    // label's beside it (owner, 2026-12-01: one set of sidebar lines).
    compact: Object.freeze({ slotSize: HAPPIER_COLLECTION_LIST_METRICS.rowGlyphBox, markSize: HAPPIER_COLLECTION_LIST_METRICS.rowGlyph }),
    comfortable: Object.freeze({ slotSize: 30, markSize: 23 }),
    detailed: Object.freeze({ slotSize: 48, markSize: 37 }),
    // A phone row's identity column is the page row's leading column, so its title shares one edge with group
    // labels, navigation rows and sheet rows (owner 1250 #05: one icon column, one icon→text gap).
    touchCompact: Object.freeze({ slotSize: HAPPIER_PAGE_METRICS.rowLeadingColumnPx, markSize: 16 }),
  }),
  /** The row's own horizontal padding, inside the column gutter; compact lands its glyph on the text edge. */
  padding: Object.freeze({
    compact: CONTENT_PADDING_PX,
    comfortable: CONTENT_PADDING_PX,
    detailed: 16,
  }),
  /** Identity column → title. */
  contentGap: Object.freeze({
    compact: HAPPIER_COLLECTION_LIST_METRICS.rowGlyphGap,
    comfortable: 12,
    detailed: 14,
  }),
  titleGap: 6,
  trailingGap: 8,
  /** The status slot yields before the title does, so two rows never collapse to the same clipped title. */
  trailingMaxShare: 0.4,
  /** The slot's share when a count stands beside the status: both keep their width and the title gives way. */
  trailingWithCountMaxShare: 0.8,
  /** A status glyph stays legible when its word yields to the title. */
  trailingMinPx: 16,
  /** The status slot's glyph column (lab `clstatus`). */
  statusSlotPx: 14,
  /** A row action's drawn square and the gap between actions (the hover actions at the row's end). */
  actionPx: 24,
  actionGap: 2,
  /** Where the row's actions stand over the title's tail on the web, the title fades out over this far. */
  actionFadePx: 12,
  radius: HAPPIER_COLLECTION_LIST_METRICS.rowRadius,
  /**
   * Detail lines under the title line (lab ideas-1118-shell scene 7): each a meta line at least this tall (a 12 px
   * progress ring beside meta text), one `gap` below the line before it. The row closes under the last as it does
   * under its title line alone, so each line adds exactly one pitch (32, 52, 72 at 100% text). A line's parts (a
   * branch, a pull request, its changes) stand `itemGap` apart, the title line's own rhythm, so they never touch.
   */
  detailLine: Object.freeze({ minHeight: 18, gap: 2, itemGap: 8, role: 'meta' as const }),
});

const TITLE_ROLES: Readonly<
  Record<HappierCollectionRowDensity | 'touchCompact', HappierTypeRole>
> = Object.freeze({
  detailed: 'label',
  comfortable: 'label',
  compact: 'body',
  touchCompact: 'label',
});
const LINE_ROLES: Readonly<
  Record<HappierCollectionRowDensity, HappierTypeRole>
> = Object.freeze({
  detailed: 'meta',
  comfortable: 'micro',
  compact: 'micro',
});

export type HappierCollectionRowTextMetrics = Readonly<{
  fontSize: number;
  lineHeight: number;
  letterSpacing: number;
}>;

function roleMetrics(
  role: HappierTypeRole,
  platform: string,
): HappierCollectionRowTextMetrics {
  const step = resolveHappierTypeScale(role, platform);
  return {
    fontSize: step.fontSize,
    lineHeight: step.lineHeight,
    letterSpacing: step.letterSpacing,
  };
}

/** The title's size at a density (weight and face stay the host text owner's). */
export function resolveHappierCollectionRowTitleMetrics(
  density: HappierCollectionRowDensity,
  platform: string,
  touchCompact = false,
): HappierCollectionRowTextMetrics {
  return roleMetrics(
    TITLE_ROLES[
      density === 'compact' && touchCompact ? 'touchCompact' : density
    ],
    platform,
  );
}

/** The quiet line's (and status word's) size at a density; a touch compact row keeps it readable (meta). */
export function resolveHappierCollectionRowLineMetrics(
  density: HappierCollectionRowDensity,
  platform: string,
  touchCompact = false,
): HappierCollectionRowTextMetrics {
  return roleMetrics(
    density === 'compact' && touchCompact ? 'meta' : LINE_ROLES[density],
    platform,
  );
}

export function resolveHappierCollectionRowIdentityMetrics(
  density: HappierCollectionRowDensity,
  touchCompact = false,
  /** How far the row's text has grown: the mark stands beside the title, so it and its column grow with it. */
  textGrowth = 1,
): Readonly<{ slotSize: number; markSize: number }> {
  const resting = density === 'compact' && touchCompact
    ? HAPPIER_COLLECTION_ROW_METRICS.identity.touchCompact
    : HAPPIER_COLLECTION_ROW_METRICS.identity[density];
  return textGrowth > 1 ? {
    slotSize: resolveHappierIconBesideLabelPx(resting.slotSize, textGrowth),
    markSize: resolveHappierIconBesideLabelPx(resting.markSize, textGrowth),
  } : resting;
}

export function resolveHappierCollectionRowHeight(
  density: HappierCollectionRowDensity,
  touchCompact = false,
  sidebar = false,
): number {
  const H = HAPPIER_COLLECTION_ROW_METRICS.height;
  if (density === 'compact' && touchCompact) return H.touchCompact;
  // A sidebar row is the content row less the one-line difference, so each detail line still adds one pitch.
  return sidebar && !touchCompact ? H[density] - (H.compact - H.sidebar) : H[density];
}

/** One detail line of a work row: its text at the start, one compact detail (a count, a pull request) at the end. */
export type HappierCollectionRowDetailLine = Readonly<{ key: string; start?: ReactNode; end?: ReactNode }>;

export type HappierCollectionRowContentProps = Readonly<{
  density: HappierCollectionRowDensity;
  /** A compact row drawn for a finger (a phone): the readable touch height and mark. */
  touchCompact?: boolean;
  /** A sidebar's own row (the session list, its trees): the sidebar row height (`height.sidebar`). */
  sidebar?: boolean;
  /** The host's text scale; above 1.1 the row may grow instead of clipping. */
  textScale?: number;
  selected?: boolean;
  /** The pointer rests on the row (fine pointers only; the row's owner tracks it). */
  hovered?: boolean;
  /**
   * The host's fills for the open row and the pointer's hover, on the plane under the row, and the open row's top
   * light (`selectedRim`, a box-shadow the host draws on dark; absent where rows stay flat).
   */
  fills: Readonly<{ selected: string; hover: string; selectedRim?: string | null }>;
  /**
   * The ink of the one list-row rule: the row draws it under itself, from its text column, while its list says another
   * row follows (`HappierListRowFollowedContext`) and neither it nor the next row is filled.
   */
  separator?: Readonly<{ color: string }> | null;
  /** Independent leading controls, outside navigation (the reports disclosure, a depth gutter). */
  leading?: ReactNode;
  identity?: ReactNode;
  /** The title line: the title, then its quiet context and qualifiers. */
  title: ReactNode;
  /** Lines under the title (comfortable and detailed rows). */
  children?: ReactNode;
  /**
   * Detail lines under the title line, from the row's leading edge (the mark's edge, lab ideas-1118-shell scene 7 and
   * the round-3 phone rows): each line's text at its start and at most one compact detail at its end, which sits under
   * the status slot at the row's end. A row is as tall as what it has to say: the title line keeps its one-line place
   * and the row grows by one line per entry, so an empty list is a one-line row. A row that can have lines passes the
   * list even when it is empty, so a line coming or going never remounts the press target or the status slot. The lines
   * are drawn over the press target, which stays the row's one target; they are hidden from assistive technology, so
   * the row's owner names their facts in its accessible label.
   */
  lines?: ReadonlyArray<HappierCollectionRowDetailLine> | null;
  /** The status slot and any independent controls at the row's end; never a child of the press target. */
  trailing?: ReactNode;
  /**
   * The trailing slot moves beneath the text, onto the title's edge, and the row grows to hold it: a narrow page row
   * whose status would otherwise squeeze the title below its label column (the page row rule,
   * `isHappierPageRowAccessoryStacked`, which the row's owner measures and decides).
   */
  trailingBeneath?: boolean;
  /**
   * The row's text wraps rather than ellipsizes (a narrow page row whose owner lets its name and lines read whole), so
   * the row grows to hold them instead of keeping its one-line height and overlapping its neighbours.
   */
  wraps?: boolean;
  /** A count stands beside the status in the trailing slot, so the slot may take more of the row. */
  trailingHoldsCount?: boolean;
  trailingProps?: Pick<HappierTextHostProps,
    | 'accessible' | 'accessibilityLabel' | 'accessibilityHint'
    | 'accessibilityElementsHidden' | 'accessibilityLiveRegion'
    | 'importantForAccessibility' | 'nativeID' | 'onLayout' | 'testID'
  > & Readonly<{
    accessibilityRole?: HappierAccessibilityRole;
    accessibilityState?: HappierAccessibilityState;
    onPointerEnter?(event: HappierGestureResponderEvent): void;
    onPointerLeave?(event: HappierGestureResponderEvent): void;
  }>;
  /**
   * While the row is engaged (pointer on it, keyboard focus inside it, one of its menus open): its actions. They
   * replace the resting trailing content at the row's far end, standing over the title's tail, which fades out
   * under them on the web. The resting content keeps its box, hidden, so the title never reflows (owner
   * 2026-11-11). `actionCount` sizes the band from the shared action metrics. With `keepRestingControl`,
   * the band sits before the resting control, which stays visible and in place.
   */
  engagedTrailing?: Readonly<{ node: ReactNode; actionCount: number; keepRestingControl?: boolean }> | null;
  /**
   * The row's owner supplies its press target around the identity and text (a Pressable, a link); static
   * previews omit it. The trailing slot stays its sibling: on the web a button renders a `<button>`, and the
   * trailing controls are buttons of their own.
   */
  renderContainer?: (content: ReactNode, style: PressTargetStyle) => ReactElement;
  /** Measures the whole row, the trailing slot included. */
  onLayout?(event: HappierLayoutChangeEvent): void;
  style?: HappierStyleProp;
}>;

const M = HAPPIER_COLLECTION_ROW_METRICS;
const rowBase: ViewStyle = {
  flexDirection: 'row',
  alignItems: 'center',
  borderRadius: M.radius,
};
const identityBase: ViewStyle = {
  position: 'relative',
  alignItems: 'center',
  justifyContent: 'center',
};
const contentBase: ViewStyle = {
  flex: 1,
  justifyContent: 'center',
  minWidth: 0,
};
const titleRow: ViewStyle = {
  flexDirection: 'row',
  alignItems: 'center',
  marginBottom: 1,
  gap: M.titleGap,
  minWidth: 0,
};
const titleRowWithDetailLines: ViewStyle = { ...titleRow, marginBottom: 0 };
const titleColumn: ViewStyle = { flex: 1 };
const trailingBase: ViewStyle = {
  marginLeft: M.trailingGap,
  flexDirection: 'row',
  alignItems: 'center',
  justifyContent: 'flex-end',
  flexShrink: 1,
  minWidth: 0,
  maxWidth: `${M.trailingMaxShare * 100}%`,
  // The row's height, so the engaged actions centre on the row wherever the resting content sits.
  alignSelf: 'stretch',
};
const trailingWithCount: ViewStyle = { ...trailingBase, maxWidth: `${M.trailingWithCountMaxShare * 100}%` };
/** Beneath the text: its own line on the title's edge, as wide as it needs. */
const trailingBeneathBase: ViewStyle = {
  flexDirection: 'row',
  alignItems: 'center',
  alignSelf: 'flex-start',
  maxWidth: '100%',
  minWidth: 0,
  marginTop: M.titleGap,
};
const beneathLine: ViewStyle = { flexDirection: 'row', alignItems: 'center', minWidth: 0 };
/** A row with detail lines grows with them: its lines' pitch, not the density's fixed height. */
const linedRow: ViewStyle = { alignItems: 'flex-start' };
const linedBody: ViewStyle = { flex: 1, flexDirection: 'row', alignItems: 'flex-start', minWidth: 0 };
const linedTrailing: ViewStyle = { alignSelf: 'flex-start' };
const linedLines: ViewStyle = { position: 'absolute', left: 0, right: 0, bottom: 0 };
const detailLineRow: ViewStyle = { flexDirection: 'row', alignItems: 'center', minWidth: 0 };
const detailLineStart: ViewStyle = { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', columnGap: M.detailLine.itemGap, overflow: 'hidden' };
const detailLineEnd: ViewStyle = { flexShrink: 0, marginLeft: M.trailingGap, flexDirection: 'row', alignItems: 'center' };
const restingTrailing: ViewStyle = {
  flexDirection: 'row',
  alignItems: 'center',
  justifyContent: 'flex-end',
  flexShrink: 1,
  minWidth: 0,
};
const restingTrailingHidden: ViewStyle = { ...restingTrailing, opacity: 0 };
const engagedTrailingBand: ViewStyle = {
  position: 'absolute',
  right: 0,
  top: 0,
  bottom: 0,
  flexDirection: 'row',
  alignItems: 'center',
  gap: M.actionGap,
};

const engagedTrailingBesideControl: ViewStyle = { ...engagedTrailingBand, right: '100%', marginRight: M.actionGap };

/** The width of `count` row actions side by side. */
function resolveActionBandPx(count: number): number {
  return count <= 0 ? 0 : count * M.actionPx + (count - 1) * M.actionGap;
}

/**
 * On the web the press target's end fades out under the engaged actions (a fade, not a painted backdrop: a
 * glass row's translucent fill would let the title show through a backdrop). The fade covers the part of the
 * band that extends past the trailing gap into the title.
 */
function engagedPressTargetStyle(actionCount: number, keepRestingControl: boolean): PressTargetStyle {
  const bandOverhang = resolveActionBandPx(actionCount) + (keepRestingControl ? M.actionGap : -M.statusSlotPx);
  const covered = Math.max(0, bandOverhang - M.trailingGap);
  return { ...pressTarget, ...resolveHappierRowEndFadeStyle(covered) };
}

/**
 * The web fade an engaged row's press target takes under the actions that stand over its end: clear for
 * `coveredPx`, then fading back in over the actions' fade. Every row whose actions overlay its end on hover
 * (work rows, column navigation rows) fades through this one mask.
 */
export function resolveHappierRowEndFadeStyle(coveredPx: number): Readonly<{ maskImage: string; WebkitMaskImage: string }> {
  const mask = `linear-gradient(to left, transparent ${coveredPx}px, #000 ${coveredPx + M.actionFadePx}px)`;
  return { maskImage: mask, WebkitMaskImage: mask };
}
const pressTarget = {
  flex: 1,
  minWidth: 0,
  alignSelf: 'stretch',
  flexDirection: 'row',
  alignItems: 'center',
} as const satisfies HappierPortableStyle;
/** What the owner's press target lays its content out with; a row with detail lines adds the air around them. */
type PressTargetStyle = typeof pressTarget & Readonly<{ paddingTop?: number; paddingBottom?: number; minHeight?: number }>;

export type HappierCollectionRowMainProps = Readonly<{
  density: HappierCollectionRowDensity;
  touchCompact?: boolean;
  identity?: ReactNode;
  /**
   * `page`: a row on a page sheet (the Inbox's Work rows) takes the page row's leading column and gap, so its
   * title shares the sheet's one edge (phone 68) with every `Item` row; the mark sits centred on the glyph axis.
   * `column`: a row in a column or side pane (the Work pane's rows) takes the column's glyph box and gap, the
   * sidebar's 8 px from mark to title, so its title shares the column's row edge with every other row there; the box
   * holds the title's first line and the mark centres in it (a larger mark overhangs evenly, unseen).
   */
  identityColumn?: 'density' | 'page' | 'column';
  /** The title line: the title, then its quiet context and qualifiers. */
  title: ReactNode;
  /** Lines under the title. */
  children?: ReactNode;
  /**
   * The text column runs under the identity at the row's full width instead of beside it (a narrow row at a
   * large text size, where the column beside the mark could not hold a name). The parent lays the row out as a column.
   */
  stacked?: boolean;
}>;

/** A stacked row's text under its identity: the full width, one title gap below the mark. */
const STACKED_CONTENT_STYLE = { flex: 0, alignSelf: 'stretch', marginTop: M.titleGap } as const;

const PAGE_IDENTITY_COLUMN_STYLE = {
  width: HAPPIER_PAGE_METRICS.rowLeadingColumnPx,
  height: HAPPIER_COLLECTION_ROW_METRICS.identity.comfortable.slotSize,
} as const;
const PAGE_CONTENT_GAP_STYLE = { marginLeft: HAPPIER_PAGE_METRICS.rowLeadingGapPx } as const;
const COLUMN_IDENTITY_COLUMN_STYLE = {
  width: HAPPIER_COLLECTION_LIST_METRICS.rowGlyphBox,
  height: HAPPIER_COLLECTION_LIST_METRICS.rowGlyphBox,
} as const;
const COLUMN_CONTENT_GAP_STYLE = { marginLeft: HAPPIER_COLLECTION_LIST_METRICS.rowGlyphGap } as const;

/**
 * The slot layout every work row shares: the identity column at the density's size, then the text column
 * (the title line, then the lines under it) after the density's gap. {@link HappierCollectionRowContent}
 * frames it as a collection row; a Work summary (`HappierWorkSummary`) sets it inside its own row shell.
 * It brings no frame, press target or alignment of its own; its parent row decides those.
 */
export function HappierCollectionRowMain(
  props: HappierCollectionRowMainProps,
): ReactElement {
  return renderCollectionRowMain(props, titleRow);
}

function renderCollectionRowMain(
  props: HappierCollectionRowMainProps,
  titleStyle: ViewStyle,
  textGrowth = 1,
): ReactElement {
  const touchCompact =
    props.touchCompact === true && props.density === 'compact';
  const identity = resolveHappierCollectionRowIdentityMetrics(
    props.density,
    touchCompact,
    textGrowth,
  );
  const page = props.identityColumn === 'page';
  const column = props.identityColumn === 'column';
  const columnStyle = props.stacked === true ? STACKED_CONTENT_STYLE
    : props.identity != null
      ? page ? PAGE_CONTENT_GAP_STYLE : column ? COLUMN_CONTENT_GAP_STYLE : { marginLeft: M.contentGap[props.density] }
      : null;
  return (
    <>
      {props.identity != null ? (
        <View
          style={[
            identityBase,
            page ? PAGE_IDENTITY_COLUMN_STYLE : column ? COLUMN_IDENTITY_COLUMN_STYLE : { width: identity.slotSize, height: identity.slotSize },
            // Stacked, the mark's line also holds the row's trailing control, so it keeps the slot's full height.
            column && props.stacked === true ? { height: identity.slotSize } : null,
          ]}
        >
          <HappierIconLabelGrowthContext.Provider value={textGrowth}>{props.identity}</HappierIconLabelGrowthContext.Provider>
        </View>
      ) : null}
      {props.children == null ? (
        // The title line alone is its own text column.
        <View style={[titleStyle, titleColumn, columnStyle]}>{props.title}</View>
      ) : (
        <View style={[contentBase, columnStyle]}>
          <View style={titleStyle}>{props.title}</View>
          {props.children}
        </View>
      )}
    </>
  );
}

export function HappierCollectionRowContent(
  props: HappierCollectionRowContentProps,
): ReactElement {
  const touchCompact =
    props.touchCompact === true && props.density === 'compact';
  const height = resolveHappierCollectionRowHeight(props.density, touchCompact, props.sidebar === true);
  // Reserve the same room as the label draws at, including native system scaling where the label delegates it.
  const growth = useHappierRowTextGrowth(props.textScale);
  const beneath = props.trailingBeneath === true;
  const wraps = props.wraps === true;
  const grows = growth > 1.1 || beneath || wraps;
  // Fills resolve through the plane's material, so a glass sidebar keeps its coat under the row's chip.
  const paintColor = useHappierMaterialColorResolver();
  const fill =
    props.selected === true
      ? props.fills.selected
      : props.hovered === true
        ? props.fills.hover
        : undefined;
  const rowStyle = [
    rowBase,
    { paddingHorizontal: M.padding[props.density] },
    grows
      ? { minHeight: Math.ceil(height * growth) }
      : { height },
    beneath
      ? { flexDirection: 'column', alignItems: 'stretch', justifyContent: 'center', paddingVertical: M.padding[props.density] } as const
      : wraps ? { paddingVertical: M.padding[props.density] } : null,
    fill ? { backgroundColor: paintColor(fill) } : null,
    props.selected === true && props.fills.selectedRim ? { boxShadow: props.fills.selectedRim } : null,
    props.style,
  ];
  const lines = !beneath && !wraps && props.lines ? props.lines : null;
  const content = renderCollectionRowMain({
    density: props.density,
    touchCompact,
    identity: props.identity,
    title: props.title,
    children: props.children,
  }, lines ? titleRowWithDetailLines : titleRow, growth);
  // Its own control can hold focus (a Session's request peek). Keyboard focus there engages the row, but the
  // status stays: hiding it would leave focus on a control that is invisible and out of the accessibility tree.
  const [restingFocused, setRestingFocused] = useState(false);
  const keepRestingControl = props.engagedTrailing?.keepRestingControl === true;
  const engaged = restingFocused && !keepRestingControl ? null : props.engagedTrailing ?? null;
  const hideResting = engaged != null && !keepRestingControl;
  const containerStyle = engaged && !beneath && Platform.OS === 'web'
    ? engagedPressTargetStyle(engaged.actionCount, keepRestingControl) : pressTarget;
  const restingTestID = props.trailingProps?.testID ? `${props.trailingProps.testID}:rest` : undefined;
  const trailingStyle = props.trailingHoldsCount === true ? trailingWithCount : trailingBase;
  const trailingContent = (
    <>
      <View
        testID={restingTestID}
        style={hideResting ? restingTrailingHidden : restingTrailing}
        aria-hidden={hideResting ? true : undefined}
        accessibilityElementsHidden={hideResting ? true : undefined}
        importantForAccessibility={hideResting ? 'no-hide-descendants' : undefined}
        onFocus={Platform.OS === 'web' ? () => setRestingFocused(true) : undefined}
        onBlur={Platform.OS === 'web' ? () => setRestingFocused(false) : undefined}
      >
        {props.trailing}
      </View>
      {engaged ? <View style={keepRestingControl ? engagedTrailingBesideControl : engagedTrailingBand}>{engaged.node}</View> : null}
    </>
  );
  const main = props.renderContainer
    ? props.renderContainer(content, containerStyle)
    : content;
  // Beneath, the slot starts where the title does: past the identity column, when there is one.
  const titleEdge = props.identity != null
    ? resolveHappierCollectionRowIdentityMetrics(props.density, touchCompact, growth).slotSize + M.contentGap[props.density]
    : 0;
  if (lines) {
    // The title line keeps the one-line row's place (same top inset); each detail line adds its pitch below it.
    const scale = growth;
    const identitySlot = props.identity != null ? resolveHappierCollectionRowIdentityMetrics(props.density, touchCompact, growth).slotSize : 0;
    const titleLinePx = Math.max(identitySlot,
      Math.ceil(resolveHappierCollectionRowTitleMetrics(props.density, Platform.OS, touchCompact).lineHeight * scale));
    const linePx = Math.max(M.detailLine.minHeight, Math.ceil(resolveHappierTypeScale(M.detailLine.role, Platform.OS).lineHeight * scale));
    const linesPx = lines.length * (linePx + M.detailLine.gap);
    const topPad = Math.max(0, Math.floor((height - titleLinePx) / 2));
    const bottomPad = Math.max(0, height - titleLinePx - topPad);
    // The title line is at least one line tall and grows when large text wraps the title; the detail lines take a
    // reserved band under it, so they always start below the title as drawn (B1-LISTS-REVIEW-1120 F1).
    // The air above and below the title line lies inside the press target, so a row with no lines is the one-line
    // row's height and its target is the whole row (owner 2026-12-10: a 30 px pitch with a target of at least 28).
    const linedStyle = { ...containerStyle, paddingTop: topPad, paddingBottom: bottomPad + linesPx,
      minHeight: topPad + titleLinePx + bottomPad + linesPx };
    const linedMain = props.renderContainer
      ? props.renderContainer(content, linedStyle)
      : <View style={linedStyle}>{content}</View>;
    return (
      <View
        style={[rowBase, linedRow, {
          paddingHorizontal: M.padding[props.density],
        }, fill ? { backgroundColor: paintColor(fill) } : null, props.style]}
        onLayout={props.onLayout}
      >
        {props.leading}
        {/* The press target spans every line; the status slot stays on the title line. */}
        <View style={linedBody}>
          {linedMain}
          <View {...props.trailingProps} style={[trailingStyle, linedTrailing, { height: titleLinePx, marginTop: topPad }]}>
            {trailingContent}
          </View>
          {lines.length > 0 ? <View
            pointerEvents="none"
            aria-hidden
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[linedLines, { height: linesPx, bottom: bottomPad }]}
          >
            {lines.map((line) => (
              <View key={line.key} style={[detailLineRow, { height: linePx, marginTop: M.detailLine.gap }]}>
                <View style={detailLineStart}>{line.start}</View>
                {line.end != null ? <View style={detailLineEnd}>{line.end}</View> : null}
              </View>
            ))}
          </View> : null}
        </View>
        {props.separator ? (
          <CollectionRowContentRule
            // Lines run from the leading edge, so the rule does too; a row with no line parts by spacing.
            startPx={lines.length > 0 ? M.padding[props.density] : M.padding[props.density] + titleEdge}
            color={props.separator.color}
            multiline={lines.length > 0}
            selected={props.selected === true}
            hovered={props.hovered === true}
          />
        ) : null}
      </View>
    );
  }
  return (
    <View style={rowStyle} onLayout={props.onLayout}>
      {beneath ? <View style={beneathLine}>{props.leading}{main}</View> : <>{props.leading}{main}</>}
      <View {...props.trailingProps} style={beneath ? [trailingBeneathBase, { marginLeft: titleEdge }] : trailingStyle}>
        {trailingContent}
      </View>
      {props.separator ? (
        <CollectionRowContentRule
          startPx={M.padding[props.density] + titleEdge}
          color={props.separator.color}
          // A line actually drawn under the title; a row that is its title line alone parts by spacing.
          multiline={drawsLineUnderTitle(props.children)}
          selected={props.selected === true}
          hovered={props.hovered === true}
        />
      ) : null}
    </View>
  );
}

/** Whether the lines slot renders anything: a fragment of nulls (a narrow row's empty lines) draws no second line. */
function drawsLineUnderTitle(node: ReactNode): boolean {
  return Children.toArray(node).some((child) => !isValidElement(child) || child.type !== Fragment
    || drawsLineUnderTitle((child.props as { children?: ReactNode }).children));
}

function CollectionRowContentRule(props: Readonly<{ startPx: number; color: string; multiline: boolean; selected: boolean; hovered: boolean }>): ReactElement | null {
  const followed = useContext(HappierListRowFollowedContext);
  const precedesSelected = useContext(HappierListRowPrecedesSelectedContext);
  return resolveHappierListRowRuleShown({ followed, multiline: props.multiline, selected: props.selected, precedesSelected, hovered: props.hovered })
    ? <HappierListRowRule startPx={props.startPx} color={props.color} /> : null;
}
