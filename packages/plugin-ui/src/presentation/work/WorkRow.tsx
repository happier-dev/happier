import { createContext, memo, useCallback, useContext, useReducer, useRef, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { HappierSpinner } from '../feedback/Spinner.js';
import { FACT_SEPARATOR, HappierFactLine, renderableHappierFacts } from './FactLine.js';
import { happierFocusRingStyle } from '../interaction/focusVisible.js';
import { HappierPressable, type HappierPressableProps } from '../interaction/Pressable.js';
import { HAPPIER_PRESS_FEEDBACK_V1 } from '../interaction/pressFeedback.js';
import { HAPPIER_PAGE_METRICS } from '../layout/pageMetrics.js';
import { HAPPIER_PAGE_TEXT } from '../layout/pageText.js';
import { happierPageRowDividerInset, happierPageRowDividerWidth, useHappierPageSection } from '../layout/PageSection.js';
import type { HappierLayoutChangeEvent, HappierPortableStyle, HappierStyleProp } from '../portableTypes.js';
import { resolveHappierWorkStatusWordColor, type HappierWorkStatusTone } from './workStatus.js';
import { HAPPIER_COLLECTION_LIST_METRICS } from '../collection/CollectionList.js';
import { resolveHappierRowDividerVisible } from '../collection/semantics.js';
import { HAPPIER_COLLECTION_ROW_METRICS, HappierCollectionRowMain } from '../collection/CollectionRowContent.js';
import {
  HAPPIER_WORK_PANE_METRICS,
  resolveHappierWorkHost,
  useHappierWorkTheme,
  type HappierWorkHost,
  type HappierWorkTextRole,
  type HappierWorkTheme,
} from './workTheme.js';
import { HAPPIER_WORK_MAP_LANE_MIN_WIDTH } from './WorkMapView.js';

/**
 * A Work row: one unit of agent work as every Work list draws it (unified-work lab `session-A`).
 *
 * - {@link HappierWorkRowShell} is the pressable shell every row in a Work pane shares — the hover,
 *   selected and keyboard-focus states and the indent of work under its lead — around whatever
 *   summary it draws.
 * - {@link HappierWorkSummary} is the identity leaf: the work's mark with its state in the corner (a
 *   live indicator while working, an amber dot while it waits on a person), the title, one quiet line
 *   of facts, and the owner's state word at the trailing edge. It is a LEAF: no surface, no padding,
 *   no press behaviour, so a row, a details card or a transcript reference each wrap it in their own
 *   geometry.
 *
 * A row carries no answer controls: a row that needs the person says so and opens where the request
 * is answered once.
 *
 * Extracted from Happier core's `WorkItemRow` (`WorkRowShell`) and `SessionAgentActivitySummary`,
 * which now bind these to the app's theme, text owner, Agent marks and activity spinner.
 */

/** Each nesting level of work under its lead. */
const LEVEL_INDENT_PX = 24;
/**
 * A Work summary sets the collection's comfortable row text (lab `clflat`). In the Work pane, a column, its mark takes
 * the column's glyph box and gap (the sidebar rows' 8 px from mark to title, owner 2026-12-01), so a Work row's title
 * stands on the pane's row edge with every other row there.
 */
const SUMMARY_DENSITY = 'comfortable' as const;
const MARK_SIZE_PX = HAPPIER_COLLECTION_LIST_METRICS.rowGlyphBox;
/** Between a row's mark and its text. */
const MARK_TEXT_GAP_PX = HAPPIER_COLLECTION_LIST_METRICS.rowGlyphGap;

const styles = StyleSheet.create({
  summary: { flexDirection: 'row', alignItems: 'flex-start', minWidth: 0 },
  heading: { flex: 1, minWidth: 0 },
  // The corner badge sits on the pane's paper so it reads as cut out of the mark.
  badge: {
    position: 'absolute',
    right: -3,
    bottom: -3,
    width: 13,
    height: 13,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
  },
  attentionDot: { width: 7, height: 7, borderRadius: 4 },
  // A title in two runs: the start gives way with its own ellipsis, the end stays whole.
  splitTitle: { flexDirection: 'row', minWidth: 0 },
  // A card's head (agents-at-work lab, story 9 `.en9n`): mark, title and time on one line, the sentence under them.
  cardHeadLine: { flexDirection: 'row', alignItems: 'center', gap: 10, minWidth: 0 },
  cardHeadSentence: { marginTop: 6 },
});

const ROW_PADDING_VERTICAL_PX = 8;
// Styles handed to the shared pressable and the host's text are portable styles.
const ROW_STYLE: HappierPortableStyle = {
  borderRadius: 10,
  borderWidth: HAPPIER_WORK_PANE_METRICS.rowRingPx,
  borderColor: 'transparent',
  paddingHorizontal: HAPPIER_WORK_PANE_METRICS.rowPaddingPx,
  paddingVertical: ROW_PADDING_VERTICAL_PX,
  minHeight: 52,
  justifyContent: 'center',
};
const BYLINE_STYLE: HappierPortableStyle = { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4, minWidth: 0 };
const BYLINE_TEXT_STYLE: HappierPortableStyle = { flexShrink: 1, minWidth: 0 };
const FACTS_ROW_STYLE: HappierPortableStyle = { flexDirection: 'row', alignItems: 'baseline', minWidth: 0 };
const FACTS_HEAD_STYLE: HappierPortableStyle = { flexShrink: 1, minWidth: 0 };
const FACTS_TAIL_STYLE: HappierPortableStyle = { flexShrink: 0 };
const TIME_STYLE: HappierPortableStyle = { flexShrink: 0, marginLeft: HAPPIER_COLLECTION_ROW_METRICS.trailingGap };
const TITLE_HEAD_STYLE: HappierPortableStyle = { flexShrink: 1, minWidth: 0 };
const TITLE_TAIL_STYLE: HappierPortableStyle = { flexShrink: 0, maxWidth: '100%' };
/** Keeps the word gap between the two runs of a split title; an ordinary space would collapse. */
const NON_BREAKING_SPACE = '\u00A0';
const TRAILING_STATE_STYLE: HappierPortableStyle = { flexShrink: 0, maxWidth: '50%', marginLeft: HAPPIER_COLLECTION_ROW_METRICS.trailingGap };
/**
 * A row with its own control (Review, Settle, ⋯): the control keeps the row's inset from the sheet's
 * edge and a row padding's breath after the row's meta, so it never sits flush on the edge (lab
 * `inbox-I1`, `inbox-I2`).
 */
/**
 * A row whose name would get less than a Work name's readable width beside its mark and controls (a phone
 * at a large text size) stacks: the mark and the row's controls share the first line, and the title and its
 * facts run under them at the row's full width, so a long name wraps between words instead of inside one.
 * The shell decides it once from its own measure; its summary reads the decision.
 */
const HappierWorkRowStackedContext = createContext(false);
const TRAILING_GROUP_STYLE = { flexDirection: 'row', alignItems: 'center', gap: HAPPIER_WORK_PANE_METRICS.rowPaddingPx } as const;
const TRAILING_ACCESSORY_ROW_STYLE = {
  flexDirection: 'row',
  alignItems: 'center',
  gap: HAPPIER_WORK_PANE_METRICS.rowPaddingPx,
  paddingRight: HAPPIER_WORK_PANE_METRICS.rowInsetPx,
} as const;

/**
 * How a Work row is sized: `pane` (the default) is the Work pane's compact live list; `page` is a page
 * made of Work rows (the Inbox, lab `inbox-I1`): the page row's text inset, height and type steps, so
 * the rows read at the scale of the page header and section titles around them. `inline` is one line
 * for a list inside a popover (lab session-orchestration `strip-S2-run`): a small mark, the title, its
 * facts after it on the same line, and the state at the trailing edge, so a handful of rows scan at once.
 */
export type HappierWorkRowDensity = 'pane' | 'page' | 'inline';

/** An `inline` row's mark, its gap to the title, and its height: one line of text with breathing room. */
const INLINE_MARK_PX = 16;
const INLINE_MARK_GAP_PX = 8;
const INLINE_ROW_STYLE: HappierPortableStyle = { minHeight: 32, paddingVertical: 4 };
const INLINE_SUMMARY_STYLE: HappierPortableStyle = { flexDirection: 'row', alignItems: 'center', minWidth: 0, gap: INLINE_MARK_GAP_PX };
const INLINE_MARK_STYLE: HappierPortableStyle = { width: INLINE_MARK_PX, height: INLINE_MARK_PX, alignItems: 'center', justifyContent: 'center' };
const INLINE_TEXT_STYLE: HappierPortableStyle = { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'baseline', gap: INLINE_MARK_GAP_PX };
/** The title stays whole before its facts give way; a very long title still leaves the facts a start. */
const INLINE_TITLE_STYLE: HappierPortableStyle = { flexShrink: 0, maxWidth: '70%' };
const INLINE_FACTS_STYLE: HappierPortableStyle = { flex: 1, minWidth: 0 };
const INLINE_INDICATOR_STYLE: HappierPortableStyle = { width: 13, alignItems: 'center', justifyContent: 'center', flexShrink: 0 };

/** A page row's text starts on the page sheet's row inset; its ring is part of that inset. */
const PAGE_ROW_PADDING_PX = HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx - HAPPIER_WORK_PANE_METRICS.rowRingPx;
/**
 * Where a page row's text column starts, from the row's outer edge (its ring, padding, mark and gap).
 * Content that belongs to a row and sits under it (an inline answer, a request preview) starts here,
 * so it reads as part of the row rather than as a block inside the sheet (lab `phone-P4`).
 */
export const HAPPIER_WORK_PAGE_ROW_METRICS = Object.freeze({
  // The page row's own column (22 + 14), so an Inbox title lands on the sheet's one edge (phone 68, not 74).
  textInsetPx: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx + HAPPIER_PAGE_METRICS.rowLeadingColumnPx + HAPPIER_PAGE_METRICS.rowLeadingGapPx,
  /** The row's trailing inset, matching its leading padding. */
  trailingInsetPx: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx,
});
/** Where a pane row's text column starts: the same mark-and-gap measure as a page row, on the pane's inset. */
const PANE_ROW_TEXT_INSET_PX = HAPPIER_WORK_PANE_METRICS.rowTitleInsetPx;
/**
 * Every page row holds a title and its one line, so a title-only row between described ones keeps their
 * height and the sheet reads as even rows (a description is what a row may lack, not a different row).
 */
const PAGE_ROW_MIN_HEIGHT_PX = Math.max(
  HAPPIER_PAGE_METRICS.rowMinHeightPx,
  HAPPIER_PAGE_TEXT.rowTitle.lineHeight + HAPPIER_PAGE_TEXT.rowDescription.lineHeight
    + 2 * (ROW_PADDING_VERTICAL_PX + HAPPIER_WORK_PANE_METRICS.rowRingPx),
);
const PAGE_ROW_STYLE: HappierPortableStyle = {
  paddingHorizontal: PAGE_ROW_PADDING_PX,
  minHeight: PAGE_ROW_MIN_HEIGHT_PX,
};
/**
 * The page row's date column (craft: meta in one right-aligned tabular column). It closes the row at the
 * sheet's edge, after the row's own control, so dates line up however wide each row's control is and the
 * controls share a right edge. The width holds a short date ("59m", "23h") at `pageRowTime`.
 */
const PAGE_META_COLUMN_STYLE: HappierPortableStyle = { minWidth: 30, alignItems: 'flex-end' };
const PAGE_TRAILING_ACCESSORY_ROW_STYLE = {
  ...TRAILING_ACCESSORY_ROW_STYLE,
  paddingRight: PAGE_ROW_PADDING_PX,
} as const;
/** A page row centres its mark on its two lines (lab `.uwr-ib-row`), keeping the 30pt identity slot. */
const PAGE_SUMMARY_STYLE = { alignItems: 'center' } as const;
const STACKED_SUMMARY_STYLE = { flexDirection: 'column', alignItems: 'flex-start' } as const;
const TEXT_ROLES = Object.freeze({
  pane: Object.freeze({ title: 'rowTitle', line: 'rowLine', time: 'rowTime', state: 'rowState' }),
  page: Object.freeze({ title: 'pageRowTitle', line: 'pageRowLine', time: 'pageRowTime', state: 'pageRowState' }),
  inline: Object.freeze({ title: 'rowTitle', line: 'rowLine', time: 'rowTime', state: 'rowState' }),
} as const satisfies Record<HappierWorkRowDensity, Readonly<Record<'title' | 'line' | 'time' | 'state', HappierWorkTextRole>>>);

export type HappierWorkRowShellProps = Readonly<{
  testID: string;
  accessibilityLabel: string;
  selected?: boolean;
  expanded?: HappierPressableProps['expanded'];
  controlRef?: HappierPressableProps['controlRef'];
  accessibilityActions?: HappierPressableProps['accessibilityActions'];
  onAccessibilityAction?: HappierPressableProps['onAccessibilityAction'];
  /** Independent row actions stay outside the navigation button's accessibility/event subtree. */
  trailingAccessory?: ReactNode;
  /**
   * Independent row actions set beneath the row's text (a phone's Deny / Allow once, lab coordination
   * `P4-Ap`) instead of beside it: aligned to the text column of a row that leads with a mark, closed by
   * the row's own padding, and outside the navigation button like {@link trailingAccessory}.
   */
  belowAccessory?: ReactNode;
  /**
   * A page row's date, in its own trailing column after {@link trailingAccessory}. `null` keeps the
   * column empty, for a row with no date among rows with one; omitted, the row has no column.
   */
  trailingMeta?: ReactNode;
  /** How deep under its lead the work sits; each level indents the row. */
  level?: number;
  /** `pane` (default), `page` or `inline`: see {@link HappierWorkRowDensity}. */
  density?: HappierWorkRowDensity;
  /**
   * A `page` row on a page sheet draws the sheet's full-width row hairline under it, as every page
   * row does; the sheet passes it (`withHappierPageSectionDividers`) and the last row draws none.
   */
  showDivider?: boolean;
  /**
   * The row draws two or more lines ({@link isHappierWorkSummaryMultiline} for a Work summary). A page row is ruled only
   * then: a one-line row parts from the next by its height (the one list-row rule, DESIGN.md).
   */
  multiline?: boolean;
  /**
   * The row is one item of a multi-selection the person is building: it reads as a checkbox with this
   * state (the selected fill shows the set), rather than as the item open beside the list.
   */
  checked?: boolean;
  /** The host draws the selected fill around more than this row (a request under it), so the row draws none. */
  hostFill?: boolean;
  onPress: HappierPressableProps['onPress'];
  onLongPress?: HappierPressableProps['onLongPress'];
  /** A selection owner's keys on the row (Space, Shift+Arrow, Escape); see `HappierPressable`. */
  onKeyDown?: HappierPressableProps['onKeyDown'];
  onFocusChange?: HappierPressableProps['onFocusChange'];
  onContextMenu?: HappierPressableProps['onContextMenu'];
  children: ReactNode;
  /** The mark, the text and the row's end stand beside each other at any width; the text is cut short instead of moving under them. */
  oneRow?: boolean;
  /** Omitted inside a mounted plugin surface: the environment's theme. */
  theme?: HappierWorkTheme;
  /** Omitted inside a mounted plugin surface: the environment's text. */
  host?: HappierWorkHost;
}>;

export const HappierWorkRowShell = memo(function HappierWorkRowShell(props: HappierWorkRowShellProps) {
  const theme = useHappierWorkTheme(props.theme);
  const { Text } = resolveHappierWorkHost(props.host);
  const hasMetaColumn = props.trailingMeta !== undefined;
  const hasTrailing = Boolean(props.trailingAccessory) || hasMetaColumn;
  const level = props.level ?? 0;
  const checkable = props.checked !== undefined;
  const selected = checkable ? props.checked === true : props.selected === true;
  const page = props.density === 'page';
  const inline = props.density === 'inline';
  const pageSection = useHappierPageSection();
  // The one list-row rule starts at the row's text column, as every page row's does (DESIGN.md; UI refinements O1):
  // the row inset, its mark column and any level's indent, to the sheet's trailing edge.
  const dividerInset = pageSection === null ? null : happierPageRowDividerInset({
    rowInsetPx: pageSection.rowInsetPx,
    leadingPx: HAPPIER_PAGE_METRICS.rowLeadingColumnPx + HAPPIER_PAGE_METRICS.rowLeadingGapPx + (props.level ?? 0) * LEVEL_INDENT_PX,
    framed: pageSection.framed,
  });
  const divider = page && pageSection !== null && dividerInset !== null
    && resolveHappierRowDividerVisible({ showDivider: props.showDivider, multiline: props.multiline, sectionRow: true }) ? (
    <View
      pointerEvents="none"
      style={{
        position: 'absolute',
        start: dividerInset.marginStart,
        end: dividerInset.marginEnd,
        bottom: 0,
        height: happierPageRowDividerWidth(),
        backgroundColor: pageSection.rowDividerColor,
      }}
    />
  ) : null;
  // A page row is selected as a whole, its own control included (lab `inbox-I1`): the fill spans the
  // row edge to edge under the sheet's hairlines, rather than stopping at the control.
  const rowSelected = page && selected;
  const fill = selected && !props.hostFill;
  const rowPadding = (page ? PAGE_ROW_PADDING_PX : HAPPIER_WORK_PANE_METRICS.rowPaddingPx) + HAPPIER_WORK_PANE_METRICS.rowRingPx;
  const markSpan = page ? HAPPIER_PAGE_METRICS.rowLeadingColumnPx + HAPPIER_PAGE_METRICS.rowLeadingGapPx
    : inline ? INLINE_MARK_PX + INLINE_MARK_GAP_PX : MARK_SIZE_PX + MARK_TEXT_GAP_PX;
  // The measured widths only decide whether the controls stack. They live in a ref, and the row
  // re-renders only when that decision flips: a list mounting many wide rows commits nothing more.
  const widths = useRef<{ row: number | null; trailing: number }>({ row: null, trailing: 0 });
  const resolveStacked = (row: number | null, trailingWidth: number) => {
    // One line by definition: an inline row truncates its facts rather than stacking.
    if (row === null || inline || props.oneRow) return false;
    const trailingSpan = hasTrailing
      ? trailingWidth + HAPPIER_WORK_PANE_METRICS.rowPaddingPx + (page ? PAGE_ROW_PADDING_PX : HAPPIER_WORK_PANE_METRICS.rowInsetPx) : 0;
    return row - level * LEVEL_INDENT_PX - 2 * rowPadding - markSpan - trailingSpan < HAPPIER_WORK_MAP_LANE_MIN_WIDTH;
  };
  const stacked = resolveStacked(widths.current.row, widths.current.trailing);
  const arrangement = useRef({ stacked, resolveStacked });
  arrangement.current = { stacked, resolveStacked };
  const [, relayout] = useReducer((count: number) => count + 1, 0);
  const measure = useCallback((next: Partial<{ row: number; trailing: number }>) => {
    widths.current = { ...widths.current, ...next };
    const { stacked: shown, resolveStacked: resolve } = arrangement.current;
    if (resolve(widths.current.row, widths.current.trailing) !== shown) relayout();
  }, []);
  const onRowLayout = useCallback((event: HappierLayoutChangeEvent) => {
    const next = Math.round(event.nativeEvent.layout.width);
    if (next > 0) measure({ row: next });
  }, [measure]);
  const onTrailingLayout = useCallback((event: HappierLayoutChangeEvent) => {
    measure({ trailing: Math.round(event.nativeEvent.layout.width) });
  }, [measure]);
  const trailing = hasTrailing ? (
    <View onLayout={onTrailingLayout} style={[TRAILING_GROUP_STYLE, stacked ? {
      // Stacked, the controls close the mark's line and the title runs under both.
      position: 'absolute', top: rowPadding - HAPPIER_WORK_PANE_METRICS.rowRingPx, right: page ? PAGE_ROW_PADDING_PX : HAPPIER_WORK_PANE_METRICS.rowInsetPx,
    } : null]}>
      {props.trailingAccessory}
      {hasMetaColumn ? (
        <View testID={`${props.testID}:meta`} style={PAGE_META_COLUMN_STYLE}>
          {props.trailingMeta ? (
            <Text role={TEXT_ROLES[page ? 'page' : 'pane'].time} style={{ color: theme.colors.mutedText }}>{props.trailingMeta}</Text>
          ) : null}
        </View>
      ) : null}
    </View>
  ) : null;
  return (
    <View onLayout={onRowLayout} style={[level > 0 ? { paddingLeft: level * LEVEL_INDENT_PX } : null,
      rowSelected && fill ? { backgroundColor: theme.colors.selected, borderRadius: ROW_STYLE.borderRadius } : null]}>
      <View style={hasTrailing && !stacked ? (page ? PAGE_TRAILING_ACCESSORY_ROW_STYLE : TRAILING_ACCESSORY_ROW_STYLE) : null}>
        <HappierPressable
          testID={props.testID}
          accessibilityRole={checkable ? 'checkbox' : 'button'}
          accessibilityLabel={props.accessibilityLabel}
          selected={checkable ? undefined : selected}
          checked={checkable ? selected : undefined}
          // A selected row is the item open beside the list: the page's current one, not a toggle's pressed state.
          current={selected && !checkable ? 'page' : undefined}
          expanded={props.expanded}
          controlRef={props.controlRef}
          accessibilityActions={props.accessibilityActions}
          onAccessibilityAction={props.onAccessibilityAction}
          onPress={props.onPress}
          onLongPress={props.onLongPress}
          onContextMenu={props.onContextMenu}
          onKeyDown={props.onKeyDown}
          onFocusChange={props.onFocusChange}
          style={({ hovered, focused, pressed }) => [
            ROW_STYLE,
            page ? PAGE_ROW_STYLE : null,
            inline ? INLINE_ROW_STYLE : null,
            hasTrailing && !stacked ? { flex: 1, minWidth: 0 } : null,
            // The open row already carries its fill; the hover paint would cover it.
            hovered && !rowSelected ? { backgroundColor: theme.colors.hover } : null,
            fill && !rowSelected ? { backgroundColor: theme.colors.selected } : null,
            // Inset, like every list row: cards clip what is drawn outside the row, and the next line stands right under it.
            happierFocusRingStyle({ visible: focused, color: theme.colors.focus, placement: 'inset' }),
            { opacity: pressed ? HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle : 1 },
          ]}
        >
          <HappierWorkRowStackedContext.Provider value={stacked}>{props.children}</HappierWorkRowStackedContext.Provider>
        </HappierPressable>
        {trailing}
      </View>
      {props.belowAccessory ? (
        <View
          testID={`${props.testID}:below`}
          style={{
            paddingLeft: page ? HAPPIER_WORK_PAGE_ROW_METRICS.textInsetPx : PANE_ROW_TEXT_INSET_PX,
            paddingRight: page ? HAPPIER_WORK_PAGE_ROW_METRICS.trailingInsetPx : HAPPIER_WORK_PANE_METRICS.rowInsetPx,
            paddingBottom: HAPPIER_WORK_PANE_METRICS.rowPaddingPx,
          }}
        >
          {props.belowAccessory}
        </View>
      ) : null}
      {divider}
    </View>
  );
});

/**
 * Where the work stands, as its mark's corner says it: `attention` (an amber dot), `live` (a live
 * indicator) or `finished` (nothing).
 */
export type HappierWorkSummaryPhase = 'attention' | 'live' | 'finished';

export type HappierWorkSummaryProps = Readonly<{
  title: string;
  /**
   * Where the title's distinguishing end starts, for rows named from one stem ("… child A",
   * "… child B"). When the row is too narrow, the start truncates and this end stays whole, so
   * sibling rows never read the same. Omitted, the title truncates at its end.
   */
  titleTailStart?: number | null;
  phase: HappierWorkSummaryPhase;
  /** The work's mark (an Agent mark, an avatar), drawn at 30pt. */
  mark: ReactNode;
  /** The corner's live indicator while `live`; omitted, the shared spinner; `null` leaves it out. */
  liveIndicator?: ReactNode;
  /**
   * The one quiet line, in order, joined by " · ". Lead with the fact that matters (what it needs
   * from the person, how long it has run); a `HappierWorkStatusWord` draws a fact in a state tone.
   */
  facts: readonly ReactNode[];
  /**
   * A last fact (a narrow row's age) that stays on the line, after " · ": when the facts are too long
   * for the line, they truncate before it does, like a title's tail.
   */
  factsTail?: ReactNode;
  /**
   * Who it involves, one muted line under the facts ("Ana asked you"); its avatar leads it. `asFacts`: the
   * line is what goes on, with the marks of who is on it, in the ink of the facts it stands in for.
   */
  byline?: Readonly<{ text: ReactNode; leading?: ReactNode; asFacts?: boolean }> | null;
  /** Nobody has begun it: its title steps back behind the rows that move. */
  quiet?: boolean;
  /** A short date at the trailing edge ("2h"); omitted while live. */
  trailingTime?: ReactNode;
  /** Something here has not been seen yet: the title reads strong (a Session row's unread weight) without an amber dot. */
  unread?: boolean;
  /** The title names a card of its own, as its neighbours' titles do: it reads strong whatever has been seen. */
  strongTitle?: boolean;
  /** The owner's state word at the trailing edge: the row then says where the work stands once. */
  trailingState?: Readonly<{ word: string; tone: HappierWorkStatusTone }> | null;
  /** The host's own status mark on the title line, in the column the time and the state word end in. */
  trailingMark?: ReactNode;
  accessibilityLabel: string;
  accessibilityLiveRegion?: 'none' | 'polite' | 'assertive';
  /** Prefix for this instance's test ids. */
  testID?: string;
  /** `pane` (default), `page` or `inline`: see {@link HappierWorkRowDensity}. Match the row shell's density. */
  density?: HappierWorkRowDensity;
  /**
   * Whether `attention` puts an amber dot in the mark's corner (default). A list whose every row needs
   * the person (the Inbox) already says so by being that list; its rows keep the strong title and
   * their state word, and leave the corner quiet.
   */
  attentionMark?: boolean;
  /**
   * How many lines the title may take (default 1). A phone's page row lets a long title wrap onto a
   * second line rather than cut the words that tell it from its siblings (lab `phone-P4`).
   */
  titleLines?: 1 | 2;
  /**
   * The summary heads a card that holds a picture under it: a larger title beside the mark with the time at the
   * card's edge, and the facts beneath from the mark's own edge. `phone` takes the smaller title.
   */
  cardHead?: 'wide' | 'phone';
  /** Let the facts wrap when they explain what a person can still do; their tail then takes its own line beneath them. */
  wrapFacts?: boolean;
  /** Omitted inside a mounted plugin surface: the environment's theme. */
  theme?: HappierWorkTheme;
  /** Omitted inside a mounted plugin surface: the environment's text. */
  host?: HappierWorkHost;
}>;

/** Whether a Work summary draws more than its title line: its facts or their tail, or its byline. A row's rule follows it. */
export function isHappierWorkSummaryMultiline(input: Readonly<Pick<HappierWorkSummaryProps, 'facts' | 'factsTail' | 'byline'>>): boolean {
  return renderableHappierFacts(input.facts).length > 0 || renderableHappierFacts([input.factsTail]).length > 0 || Boolean(input.byline);
}

export const HappierWorkSummary = memo(function HappierWorkSummary(props: HappierWorkSummaryProps) {
  const theme = useHappierWorkTheme(props.theme);
  const host = resolveHappierWorkHost(props.host);
  const { Text } = host;
  const { phase, testID } = props;
  const trailingState = props.trailingState ?? null;
  const trailingTime = props.trailingTime ?? '';
  const titleTailStart = props.titleTailStart ?? 0;
  const titleHead = titleTailStart > 0 ? props.title.slice(0, titleTailStart).trimEnd() : '';
  const titleTail = titleHead.length > 0 ? props.title.slice(titleTailStart) : '';
  const titleColor = { color: props.quiet === true ? theme.colors.secondaryText : theme.colors.text };
  const density = props.density ?? 'pane';
  const roles = props.cardHead === undefined ? TEXT_ROLES[density]
    : { ...TEXT_ROLES.page, title: props.cardHead === 'phone' ? 'cardHeadTitlePhone' : 'cardHeadTitle', line: 'cardHeadLine' } as const;
  const attentionMark = props.attentionMark !== false;
  const strongTitle = props.unread === true || props.strongTitle === true;
  // A stacked row's title has the row's full width: it wraps whole rather than stopping at a line count.
  const stacked = useContext(HappierWorkRowStackedContext);
  const titleLines = stacked ? undefined : props.titleLines ?? 1;
  const hasFacts = renderableHappierFacts(props.facts).length > 0;
  const hasTail = renderableHappierFacts([props.factsTail]).length > 0;
  // Beside a wrapped paragraph a tail would float at its first line.
  const tailBeneath = props.wrapFacts === true && hasFacts && hasTail;

  if (density === 'inline') {
    // One line: the mark stands plain, the title stays whole, its facts follow and give way first, and the
    // state closes the line where the eye runs down (an amber dot, the live indicator, or the owner's word).
    const indicator = phase === 'attention' && attentionMark ? (
      <View testID={testID ? `${testID}:attention-dot` : undefined} style={INLINE_INDICATOR_STYLE}>
        <View style={[styles.attentionDot, { backgroundColor: theme.colors.attention.foreground }]} />
      </View>
    ) : phase === 'live' && props.liveIndicator !== null ? (
      <View testID={testID ? `${testID}:live` : undefined} style={INLINE_INDICATOR_STYLE}>
        {props.liveIndicator ?? <HappierSpinner size={9} color={theme.colors.secondaryText} />}
      </View>
    ) : null;
    return (
      <View testID={testID} accessible accessibilityLabel={props.accessibilityLabel} accessibilityLiveRegion={props.accessibilityLiveRegion}
        style={INLINE_SUMMARY_STYLE}>
        {props.mark !== null && props.mark !== undefined ? <View style={INLINE_MARK_STYLE}>{props.mark}</View> : null}
        <View style={INLINE_TEXT_STYLE}>
          <Text role={roles.title} strong={strongTitle} numberOfLines={1}
            testID={testID ? `${testID}:title` : undefined} style={[INLINE_TITLE_STYLE, titleColor]}>
            {props.title}
          </Text>
          {hasFacts || hasTail ? (
            <HappierFactLine
              role={roles.line}
              testID={testID ? `${testID}:facts` : undefined}
              numberOfLines={1}
              style={[INLINE_FACTS_STYLE, { color: theme.colors.secondaryText }]}
              facts={hasTail ? [...props.facts, props.factsTail] : props.facts}
              theme={theme}
              host={host}
            />
          ) : null}
        </View>
        {trailingTime ? <Text role={roles.time} style={[TIME_STYLE, { color: theme.colors.mutedText }]}>{trailingTime}</Text> : null}
        {indicator ?? (trailingState ? (
          <HappierWorkStatusWord role={roles.state} tone={trailingState.tone} numberOfLines={1} style={TRAILING_STATE_STYLE}
            testID={testID ? `${testID}:state:label` : undefined} theme={theme} host={host}>
            {trailingState.word}
          </HappierWorkStatusWord>
        ) : null)}
      </View>
    );
  }

  const heading = (
    <View style={styles.heading}>
      {titleTail.length > 0 ? (
        <View style={styles.splitTitle}>
          <Text
            role={roles.title}
            strong={phase === 'attention' || strongTitle}
            numberOfLines={1}
            testID={testID ? `${testID}:title` : undefined}
            style={[TITLE_HEAD_STYLE, titleColor]}
          >
            {titleHead}
          </Text>
          <Text
            role={roles.title}
            strong={phase === 'attention' || strongTitle}
            numberOfLines={1}
            testID={testID ? `${testID}:title-tail` : undefined}
            style={[TITLE_TAIL_STYLE, titleColor]}
          >
            {NON_BREAKING_SPACE}
            {titleTail}
          </Text>
        </View>
      ) : (
        <Text role={roles.title} strong={phase === 'attention' || strongTitle} numberOfLines={titleLines}
          testID={testID ? `${testID}:title` : undefined} style={titleColor}>
          {props.title}
        </Text>
      )}
    </View>
  );
  const lines = (
    <>
      {hasFacts || hasTail ? (
        <View style={tailBeneath ? null : FACTS_ROW_STYLE}>
          {hasFacts ? (
            <HappierFactLine
              role={roles.line}
              testID={testID ? `${testID}:facts` : undefined}
              numberOfLines={props.wrapFacts ? undefined : 1}
              style={[FACTS_HEAD_STYLE, { color: theme.colors.secondaryText }]}
              facts={props.facts}
              theme={theme}
              host={host}
            />
          ) : null}
          {hasTail ? (
            <Text role={roles.line} style={[FACTS_TAIL_STYLE, { color: theme.colors.mutedText }]}>
              {hasFacts && !tailBeneath ? FACT_SEPARATOR : ''}{props.factsTail}
            </Text>
          ) : null}
        </View>
      ) : null}
      {props.byline ? (
        <View style={BYLINE_STYLE} testID={testID ? `${testID}:byline` : undefined}>
          {props.byline.leading ?? null}
          <Text role={roles.line} numberOfLines={1} style={[BYLINE_TEXT_STYLE, { color: props.byline.asFacts === true ? theme.colors.secondaryText : theme.colors.mutedText }]}>{props.byline.text}</Text>
        </View>
      ) : null}
    </>
  );
  const tail = (
    <>
      {trailingTime ? (
        <Text role={roles.time} style={[TIME_STYLE, { color: props.cardHead === undefined ? theme.colors.mutedText : theme.colors.secondaryText }]}>{trailingTime}</Text>
      ) : null}
      {trailingState ? (
        <HappierWorkStatusWord
          role={roles.state}
          tone={trailingState.tone}
          testID={testID ? `${testID}:state:label` : undefined}
          numberOfLines={1}
          style={TRAILING_STATE_STYLE}
          theme={theme}
          host={host}
        >
          {trailingState.word}
        </HappierWorkStatusWord>
      ) : null}
      {props.trailingMark}
    </>
  );

  if (props.cardHead !== undefined) {
    return (
      <View testID={testID} accessible accessibilityLabel={props.accessibilityLabel} accessibilityLiveRegion={props.accessibilityLiveRegion}>
        <View style={styles.cardHeadLine}>
          {props.mark}
          {heading}
          {tail}
        </View>
        {hasFacts || hasTail || props.byline ? <View style={styles.cardHeadSentence}>{lines}</View> : null}
      </View>
    );
  }

  return (
    <View testID={testID} accessible accessibilityLabel={props.accessibilityLabel} accessibilityLiveRegion={props.accessibilityLiveRegion}
      style={[styles.summary, density === 'page' ? PAGE_SUMMARY_STYLE : null, stacked ? STACKED_SUMMARY_STYLE : null]}>
      <HappierCollectionRowMain
        density={SUMMARY_DENSITY}
        stacked={stacked}
        identityColumn={density === 'page' ? 'page' : 'column'}
        identity={props.mark !== null && props.mark !== undefined ? (
          <>
            {props.mark}
            {phase === 'attention' && attentionMark ? (
              <View
                testID={testID ? `${testID}:attention-dot` : undefined}
                style={[styles.badge, { backgroundColor: theme.colors.surface }]}
              >
                <View style={[styles.attentionDot, { backgroundColor: theme.colors.attention.foreground }]} />
              </View>
            ) : phase === 'live' && props.liveIndicator !== null ? (
              <View testID={testID ? `${testID}:live` : undefined} style={[styles.badge, { backgroundColor: theme.colors.surface }]}>
                {props.liveIndicator ?? <HappierSpinner size={9} color={theme.colors.secondaryText} />}
              </View>
            ) : null}
          </>
        ) : null}
        title={heading}
      >
        {lines}
      </HappierCollectionRowMain>
      {tail}
    </View>
  );
});

/**
 * A state word in the one work-status treatment: quiet while healthy, strong and in the state's hue
 * when it needs the person (`attention`) or is in trouble (`danger`). Inside a fact line it inherits
 * the line's role; at a map node's trailing edge pass `rowState`.
 */
export function HappierWorkStatusWord(props: Readonly<{
  tone: HappierWorkStatusTone;
  children: ReactNode;
  role?: HappierWorkTextRole;
  numberOfLines?: number;
  /** Layout only (flex, width); the tone owns the colour and weight. */
  style?: HappierStyleProp;
  testID?: string;
  theme?: HappierWorkTheme;
  host?: HappierWorkHost;
}>) {
  const theme = useHappierWorkTheme(props.theme);
  const { Text } = resolveHappierWorkHost(props.host);
  const color = resolveHappierWorkStatusWordColor(props.tone, theme.colors);
  return (
    <Text
      role={props.role ?? 'rowLine'}
      strong={color !== null}
      style={[props.style, { color: color ?? theme.colors.secondaryText }]}
      {...(props.numberOfLines === undefined ? {} : { numberOfLines: props.numberOfLines })}
      {...(props.testID === undefined ? {} : { testID: props.testID })}
    >
      {props.children}
    </Text>
  );
}
