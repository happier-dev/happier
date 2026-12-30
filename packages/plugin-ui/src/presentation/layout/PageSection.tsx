import {
  Children,
  Fragment,
  cloneElement,
  createContext,
  isValidElement,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';

import { useOptionalHappierUiTheme, useOptionalHappierUiTypography } from '../../environment/context.js';
import type { HappierUiTheme } from '../../environment/types.js';
import type { HappierLayoutChangeEvent, HappierPortableStyle, HappierStyleProp } from '../portableTypes.js';
import { useHappierCollectionDetailWidth } from '../collection/collectionLayout.js';
import { HappierText } from '../text/Text.js';
import { HAPPIER_PAGE_METRICS, isHappierSectionActionStacked } from './pageMetrics.js';
import { HAPPIER_PAGE_TEXT, resolveHappierPageTextStyle } from './pageText.js';
import { HappierMaterialSurface, useContainingHappierMaterialPlane, type HappierMaterialSurfaceRender } from './Surface.js';
import type { HappierSurfaceGradient } from './material.js';
import { HappierBodyEdgeContext } from './columnEdge.js';
import { HappierTextActionEdgeContext } from '../interaction/textActionEdge.js';
import { happierRaisedEdgeStyle, type HappierRaisedEdge } from './raisedEdge.js';

/**
 * The shape of a page section's sheet: the page radius and a hairline edge on
 * every side. The host's card edge (`HappierPageSheetColors.sheetEdge`: the lip
 * on one side of that hairline and the card's grounding) is laid over it.
 * Colours are the adapter's: Happier core's theme, or the palette. A function,
 * not a constant, so the platform's hairline is read at render rather than at
 * module load.
 */
export function happierPageSheetShape(): Readonly<{ borderRadius: number; borderWidth: number }> {
  return { borderRadius: HAPPIER_PAGE_METRICS.sheetRadiusPx, borderWidth: StyleSheet.hairlineWidth };
}

/**
 * A page section's sheet as drawn: its shape, ground, edge and host lip. A Collection inside the section
 * inherits this frame. Standalone page tables lie flat on the page (owner 2026-11-30).
 */
export function useHappierPageSheetFrameStyle(colors: HappierPageSheetColors | null): HappierPortableStyle | null {
  const plane = useContainingHappierMaterialPlane();
  const paint = plane?.openedOver ? null : plane?.sheetPaint;
  return useMemo(() => {
    if (colors === null) return null;
    const edge = paint && colors.sheetEdge ? { ...colors.sheetEdge, color: paint.lip } : colors.sheetEdge;
    return {
      ...happierPageSheetShape(),
      borderColor: paint?.border ?? colors.sheetBorder,
      backgroundColor: paint?.fill ?? colors.sheet,
      ...happierRaisedEdgeStyle(edge),
    };
  }, [colors, paint]);
}

/** The hairline between the rows of a page section's sheet. */
export function happierPageRowDividerWidth(): number {
  return StyleSheet.hairlineWidth;
}

/**
 * Where a row's hairline runs (P7-R2, the W3 frames): from the row's text edge — its inset plus, when the
 * row or its section reserves one, the leading column and its gap — to the sheet's trailing edge, so a
 * group separator (content width) still reads lighter than a row seam. A flat sheet (`framed: false`) has
 * no edge to run to: its hairline ends where the row's values and chevron end, its inset from the trailing
 * side. Logical start and end, so a right-to-left page mirrors it. Core page rows and the public list rows
 * both take it here.
 */
export function happierPageRowDividerInset(input: Readonly<{
  /** The row's own inset from the sheet's edge (`HappierPageSection.rowInsetPx`). */
  rowInsetPx: number;
  /** The leading column plus its gap before the text, or 0 when the row's text starts at its inset. */
  leadingPx?: number;
  /** `HappierPageSection.framed`: `false` for a flat sheet laid on the page or a pane. */
  framed?: boolean;
}>): Readonly<{ marginStart: number; marginEnd: number }> {
  return { marginStart: input.rowInsetPx + (input.leadingPx ?? 0), marginEnd: input.framed === false ? input.rowInsetPx : 0 };
}

export type HappierPageSectionTextRender = (input: Readonly<{
  role: 'sectionTitle' | 'sectionDescription';
  text: string;
}>) => ReactNode;

export type HappierPageSectionHeaderProps = Readonly<{
  /** The section's supplied count, shown beside its title. */
  count?: number | string;
  /** A string is drawn in the section-title step; an element is drawn as-is. */
  title?: ReactNode;
  /** What this section is about, read before its rows. */
  description?: ReactNode;
  /** A compact section-level action ("Check now", "Add"), aligned with the title. */
  action?: ReactNode;
  /**
   * `inline` (default) stacks under a description at narrow column widths.
   * `adaptive` also stacks under a title-only heading at narrow widths when the action is labelled.
   * `trailing` never moves: a quiet icon cluster (ⓘ, +) stays at the title line's end in a narrow
   * pane, and the title gives way.
   */
  actionLayout?: 'inline' | 'adaptive' | 'trailing';
  /** The enclosing page column's width, before this heading draws its own insets. */
  columnWidthPx?: number;
  /**
   * `page` (default): a page section's air above its title and before its sheet. `column`: a section of a
   * column or side pane (Session Info, Work, People), where headings stand close to their rows
   * (`sectionHeadingGapAbovePx` above, `sectionHeadingGapBelowPx` below), as a sidebar's section labels do.
   */
  rhythm?: 'page' | 'column';
  /**
   * From the section's own edge to its title — the sheet's inset plus the
   * heading's optical inset — so the title sits on the page title's line.
   */
  insetPx: number;
  /**
   * The line under a flat section's title and description, as wide as the content: without a sheet edge it is what
   * parts the title from its first row. The sheet edge's ink (`HappierPageSheetColors.sheetBorder`), so it reads longer
   * and stronger than the lines between rows. Never drawn without a title.
   */
  ruleColor?: string;
  /** How a string title or description is drawn (Happier core passes its own text owner). */
  renderText?: HappierPageSectionTextRender;
  style?: HappierStyleProp;
  testID?: string;
}>;

/**
 * A section title or description in the page-text step and its ink. The children may be rich: a
 * localized sentence around an inline code chip is set in the same description text.
 */
export function HappierPageSectionText(props: Readonly<{
  role: 'sectionTitle' | 'sectionDescription';
  children: ReactNode;
  /** The caller's explicit theme, for a component that is handed one; omitted, the environment's. */
  theme?: HappierUiTheme;
}>) {
  const environmentTheme = useOptionalHappierUiTheme();
  const theme = props.theme ?? environmentTheme;
  const typography = useOptionalHappierUiTypography();
  const title = props.role === 'sectionTitle';
  const color = theme ? (title ? theme.colors.text : theme.colors.secondaryText) : undefined;
  return (
    <HappierText
      accessibilityRole={title ? 'header' : undefined}
      // A section stands under its page's title (level 1), as Happier core's own section titles do.
      aria-level={title ? 2 : undefined}
      style={[
        resolveHappierPageTextStyle(props.role, typography),
        title ? null : { marginTop: 2 },
        color === undefined ? null : { color },
      ]}
    >
      {props.children}
    </HappierText>
  );
}

const renderDefaultSectionText: HappierPageSectionTextRender = (input) => (
  <HappierPageSectionText role={input.role}>{input.text}</HappierPageSectionText>
);

function renderSectionText(
  slot: ReactNode,
  role: 'sectionTitle' | 'sectionDescription',
  renderText: HappierPageSectionTextRender,
): ReactNode {
  if (slot === null || slot === undefined || slot === false || slot === '') return null;
  if (isValidElement(slot)) return slot;
  return renderText({ role, text: String(slot) });
}

/** Between a section's text and its action. */
const SECTION_ACTION_GAP_PX = 12;
const SECTION_COUNT_TITLE_STYLE = { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 8 } as const;

function PageSectionCount({ count }: Readonly<{ count: number | string }>) {
  const theme = useOptionalHappierUiTheme();
  const typography = useOptionalHappierUiTypography();
  return (
    <HappierText accessible={false} tabularNumbers style={[
      resolveHappierPageTextStyle('sectionTitle', typography),
      { fontWeight: '400' },
      theme ? { color: theme.colors.mutedText } : null,
    ]}>
      {String(count)}
    </HappierText>
  );
}

/**
 * A page section's heading: a sentence-case title with its description above
 * the rows, and an optional section action aligned with the title. The action
 * uses the enclosing column to place described sections on the first frame.
 * Title-only sections can fit the action against their measured title.
 *
 * Happier core's `ItemGroup` (page presentation) and the public plugin
 * `ItemGroup` both render it.
 */
export function HappierPageSectionHeader(props: HappierPageSectionHeaderProps) {
  const detailWidthPx = useHappierCollectionDetailWidth();
  const { width: windowWidthPx } = useWindowDimensions();
  const [headerWidthPx, setHeaderWidthPx] = useState<number | null>(null);
  const [actionWidthPx, setActionWidthPx] = useState<number | null>(null);
  const [titleWidthPx, setTitleWidthPx] = useState<number | null>(null);
  const hasAction = props.action !== null && props.action !== undefined && props.action !== false;
  const handleLayout = useCallback((event: HappierLayoutChangeEvent) => {
    const next = event.nativeEvent.layout.width;
    setHeaderWidthPx((current) => (current === next ? current : next));
  }, []);
  const handleActionLayout = useCallback((event: HappierLayoutChangeEvent) => {
    const next = event.nativeEvent.layout.width;
    setActionWidthPx((current) => (current === next ? current : next));
  }, []);
  const handleTitleLayout = useCallback((event: HappierLayoutChangeEvent) => {
    const next = event.nativeEvent.layout.width;
    setTitleWidthPx((current) => (current === next ? current : next));
  }, []);
  const renderText = props.renderText ?? renderDefaultSectionText;
  const hasTitle = props.title !== null && props.title !== undefined && props.title !== false && props.title !== '';
  const description = renderSectionText(props.description, 'sectionDescription', renderText);
  const hasDescription = description !== null;
  const measureFit = !hasDescription && props.actionLayout !== 'trailing';
  const columnWidthPx = props.columnWidthPx ?? detailWidthPx;
  // Nothing around a plugin's section in a side pane says how wide its place is, so the heading reads its own.
  const measureHeader = measureFit || (columnWidthPx == null && props.actionLayout !== 'trailing');
  const widthPx = hasDescription
    ? columnWidthPx ?? headerWidthPx ?? windowWidthPx
    : headerWidthPx;
  const stacked = hasAction && isHappierSectionActionStacked({
    headerWidthPx: widthPx === null ? null : widthPx - props.insetPx * 2,
    actionWidthPx,
    actionLayout: props.actionLayout,
    gapPx: SECTION_ACTION_GAP_PX,
    hasDescription,
    titleWidthPx,
  });
  return (
    <View
      testID={props.testID}
      // Title-only headings measure even when the action will arrive later.
      onLayout={measureHeader ? handleLayout : undefined}
      style={[
        {
          flexDirection: 'row',
          alignItems: 'flex-start',
          gap: SECTION_ACTION_GAP_PX,
          paddingTop: props.rhythm === 'column' ? HAPPIER_PAGE_METRICS.sectionHeadingGapAbovePx : HAPPIER_PAGE_METRICS.sectionGapPx,
          paddingBottom: props.rhythm === 'column' ? HAPPIER_PAGE_METRICS.sectionHeadingGapBelowPx : HAPPIER_PAGE_METRICS.sectionHeaderGapPx,
          paddingHorizontal: props.insetPx,
        },
        stacked ? { flexDirection: 'column', alignItems: 'flex-start', gap: 8 } : null,
        props.style,
      ]}
    >
      <View
        style={stacked
          // In a column `flex: 1` is a zero basis, which would collapse the text under the action.
          ? { flexGrow: 0, flexShrink: 0, flexBasis: 'auto', alignSelf: 'stretch' }
          : { flex: 1, minWidth: 0 }}
      >
        {hasTitle ? (
          // Sized to the title (up to the text column), so a short title is measured at its own width.
          <View onLayout={measureFit ? handleTitleLayout : undefined} style={[
            { alignSelf: 'flex-start', maxWidth: '100%' }, props.count === undefined ? null : SECTION_COUNT_TITLE_STYLE,
          ]}>
            {renderSectionText(props.title, 'sectionTitle', renderText)}
            {props.count === undefined ? null : <PageSectionCount count={props.count} />}
          </View>
        ) : null}
        {description}
      </View>
      {hasAction ? (
        <View
          onLayout={measureFit ? handleActionLayout : undefined}
          // Beside the text the action is centred on the title's line, so its label reads on the
          // title's line whatever the description below; its own box may reach past that line, both ways. A row, so
          // an action that may shrink gives way in width only: in a column it would shrink to the line and hang below.
          style={stacked || !hasTitle ? null
            : { height: HAPPIER_PAGE_TEXT.sectionTitle.lineHeight, flexDirection: 'row', alignItems: 'center' }}
        >
          {/* Stacked beneath the text, a plain action puts its label on the text's edge. */}
          <HappierTextActionEdgeContext.Provider value={stacked ? 'start' : null}>{props.action}</HappierTextActionEdgeContext.Provider>
        </View>
      ) : null}
      {props.ruleColor !== undefined && hasTitle ? (
        <View role="separator" style={{ position: 'absolute', bottom: 0, left: props.insetPx, right: props.insetPx, height: happierPageRowDividerWidth(), backgroundColor: props.ruleColor }} />
      ) : null}
    </View>
  );
}

export type HappierPageSection = Readonly<{
  /** The colour of the hairline between rows. */
  rowDividerColor: string;
  /**
   * From the sheet's edge to a row's content, on both sides: the page row inset on a page, or the
   * inset of the list a flat sheet sits in (a pane's rows). Rows, group sub-headings and group
   * separators all start and end here.
   */
  rowInsetPx: number;
  /**
   * The rows sit inside a drawn sheet (edge and fill), not laid flat on the page or a pane. A quiet
   * line that stands in for rows (an empty state, a section's one-line description) then takes a
   * row's vertical room so it doesn't touch the sheet's edge.
   */
  framed?: boolean;
  /** A section laid flat whose rows are divided: a list inside it draws them as a framed sheet's list does, touching and divided. */
  flushRows?: boolean;
  /**
   * An open section's rows and state lines reach this far past its edges, so their content stands on the heading while
   * their fills reach into the margin. Free content (words, cards, tables) stays on the section's edge. Absent: none.
   */
  rowBleedPx?: number;
}>;

/**
 * Present while rendering the rows of a page section's sheet. A row that reads
 * it takes the page row anatomy (row insets, the page row title and
 * description steps, a hairline from its text to the sheet's trailing edge).
 */
export const HappierPageSectionContext = createContext<HappierPageSection | null>(null);

export function useHappierPageSection(): HappierPageSection | null {
  return useContext(HappierPageSectionContext);
}

/**
 * The surface a page section takes when it does not choose one: its own card, or `flat`, open rows laid on the page.
 * The host provides the person's choice at its root and a nearer surface (a side pane) its own; app and plugin sections
 * read this one context. Without a provider a section draws its card.
 */
export const HappierPageSectionDefaultSurfaceContext = createContext<'sheet' | 'flat'>('sheet');

type DividerChildProps = Readonly<{ showDivider?: boolean }>;

function flattenSectionRows(children: ReactNode): ReactElement<DividerChildProps>[] {
  // React's map scopes returned row keys through fragments and retains the original
  // child slots. Packing rows before assigning keys remounts later authors when a
  // conditional status line appears, retiring their drafts and pending Actions.
  return Children.toArray(Children.map(children, (child) => {
    if (!isValidElement(child)) return null;
    return child.type === Fragment
      ? flattenSectionRows((child as ReactElement<{ children?: ReactNode }>).props.children)
      : child;
  })) as ReactElement<DividerChildProps>[];
}

/**
 * Put the page hairline between consecutive rows (never after the last), the
 * way a sheet draws them: each row keeps an explicit `showDivider={false}`.
 */
export function withHappierPageSectionDividers(children: ReactNode): ReactNode {
  const rows = flattenSectionRows(children);
  return rows.map((row, index) => cloneElement(row, {
    key: row.key ?? `page-section-row-${index}`,
    showDivider: index < rows.length - 1 && row.props.showDivider !== false,
  } as DividerChildProps & { key: string }));
}

/**
 * One group of a sheet's rows under an optional sub-heading (the event a set of triggers answers,
 * what a set of rows shares). The sheet draws one separator above every group but the first — lighter
 * than a row hairline and only as wide as the rows' content — so a group edge reads as a pause, not a
 * section edge. Row hairlines stay inside a group; its last row draws none.
 *
 * Only meaningful as a direct child (or inside a fragment) of {@link HappierPageSheet}; the header
 * is usually a `HappierCollectionListGroupLabel`, which takes the sub-heading step inside a sheet.
 */
export function HappierPageSheetGroup(props: HappierPageSheetGroupProps): ReactElement {
  return (
    <View testID={props.testID}>
      {props.header ?? null}
      {props.children}
    </View>
  );
}

export type HappierPageSheetGroupProps = Readonly<{
  /** The group's sub-heading, drawn before its rows. */
  header?: ReactNode;
  children?: ReactNode;
  testID?: string;
}>;

/**
 * The light, content-width pause between two {@link HappierPageSheetGroup}s on one sheet. A windowed page list draws
 * it before a group's sub-heading itself, so the pause is measured with the group it opens.
 */
export function HappierPageSheetGroupSeparator(props: Readonly<{ color: string; insetPx: number }>): ReactElement {
  return (
    <View
      role="separator"
      style={{
        height: happierPageRowDividerWidth(),
        backgroundColor: props.color,
        marginLeft: props.insetPx,
        marginRight: props.insetPx,
        marginTop: HAPPIER_PAGE_METRICS.groupSeparatorGapPx,
        marginBottom: HAPPIER_PAGE_METRICS.groupSeparatorGapPx,
      }}
    />
  );
}

function isSheetGroup(element: ReactElement): element is ReactElement<HappierPageSheetGroupProps> {
  return element.type === HappierPageSheetGroup;
}

/**
 * Sheet and edge colours (Happier core's theme, or the palette). `groupDivider` is the separator between
 * {@link HappierPageSheetGroup}s, lighter than `rowDivider`; `sheetEdge` is the host's card lip and grounding.
 */
export type HappierPageSheetColors = Readonly<{
  sheet: string;
  sheetBorder: string;
  sheetEdge?: HappierRaisedEdge;
  rowDivider: string;
  groupDivider: string;
}>;

export type HappierPageSheetProps = Readonly<{
  children?: ReactNode;
  colors: HappierPageSheetColors;
  gradient?: HappierSurfaceGradient | null;
  renderMaterialSurface?: HappierMaterialSurfaceRender;
  /**
   * `flat` and `none` lay the rows on the page with the same insets and no sheet. `flat` is the section the person
   * chose to see without its card, so a list inside it still reads as the section's rows; `none` is an author's open area.
   */
  surface?: 'sheet' | 'flat' | 'none';
  /**
   * From the sheet's edge to its rows' content, on both sides. Omitted, the page row inset. A flat
   * sheet in a pane passes the pane list's own inset, so its rows line up with the list's rows.
   */
  rowInsetPx?: number;
  /** See {@link HappierPageSection.rowBleedPx}. */
  rowBleedPx?: number | undefined;
  /**
   * `false` draws no hairline between rows: space, sub-headings and group separators carry the
   * structure (a flat sheet, where a lone rule between two rows reads as a stray line).
   */
  rowDividers?: boolean;
  style?: HappierStyleProp;
  testID?: string;
}>;

/**
 * A page section's body: the rows on one sheet, separated by hairlines that
 * run from the rows' text to the sheet's trailing edge, each row taking the page row anatomy. Rows may be
 * grouped ({@link HappierPageSheetGroup}); a light, content-width separator
 * then sits between groups.
 */
export function HappierPageSheet(props: HappierPageSheetProps) {
  const framed = props.surface !== 'none' && props.surface !== 'flat';
  const sheetStyle = useHappierPageSheetFrameStyle(framed ? props.colors : null);
  const rowDividerColor = props.colors.rowDivider;
  const rowInsetPx = props.rowInsetPx ?? HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx;
  const rowDividers = props.rowDividers !== false;
  const flushRows = props.surface === 'flat' && rowDividers;
  const { rowBleedPx } = props;
  const section = useMemo(() => ({ rowDividerColor, rowInsetPx, framed, flushRows, ...(rowBleedPx === undefined ? {} : { rowBleedPx }) }),
    [flushRows, framed, rowBleedPx, rowDividerColor, rowInsetPx]);
  const withRowDividers = (rows: ReactNode) => (rowDividers ? withHappierPageSectionDividers(rows) : withoutHappierPageSectionDividers(rows));
  const children = flattenSectionRows(props.children);
  const grouped = children.some(isSheetGroup);
  return (
    <HappierPageSectionContext.Provider value={section}>
      {/* A sheet inside a widget body draws its rows' own edge again. */}
      <HappierBodyEdgeContext.Provider value={false}>
      <HappierMaterialSurface testID={props.testID} materialRole={framed ? 'card' : undefined} gradient={framed ? props.gradient : null} renderMaterialSurface={props.renderMaterialSurface} style={[sheetStyle, props.style]}>
        {/* Normalize row keys once, whether or not a peer group is present. */}
        {children.map((child, index) => (isSheetGroup(child) ? (
              <Fragment key={child.key ?? `page-sheet-group-${index}`}>
                {index > 0 ? <HappierPageSheetGroupSeparator color={props.colors.groupDivider} insetPx={rowInsetPx} /> : null}
                {cloneElement(child, { children: withRowDividers(child.props.children) })}
              </Fragment>
            ) : cloneElement(child, {
              key: child.key ?? `page-sheet-row-${index}`,
              showDivider: !grouped && rowDividers && index < children.length - 1 && child.props.showDivider !== false,
            } as DividerChildProps & { key: string })))}
      </HappierMaterialSurface>
      </HappierBodyEdgeContext.Provider>
    </HappierPageSectionContext.Provider>
  );
}

function withoutHappierPageSectionDividers(children: ReactNode): ReactNode {
  return flattenSectionRows(children).map((row, index) => cloneElement(row, {
    key: row.key ?? `page-section-row-${index}`,
    showDivider: false,
  } as DividerChildProps & { key: string }));
}
