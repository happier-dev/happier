import { createContext, isValidElement, useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { themeSurfaceDataSet } from '@happier-dev/plugin-sdk/ui/theme-surfaces';
import { Dimensions, Platform, Text, View } from 'react-native';

import { useOptionalHappierUiPalette, useOptionalHappierUiTheme, useOptionalHappierUiTypography } from '../../environment/context.js';
import { HAPPIER_SKELETON_BAR, HappierSkeletonBlock } from '../feedback/Skeleton.js';
import type { HappierFocusable, HappierLayoutChangeEvent, HappierStyleProp } from '../portableTypes.js';
import { HappierMiddleEllipsisText, HappierPageHeaderMetaId, HappierPageHeaderMetaIdAnchor, type HappierPageHeaderMetaIdCopy } from './PageHeaderMetaId.js';
import { HappierText, useHappierTextPresentation } from '../text/Text.js';
import { useHappierLayoutTextAlign } from '../text/layoutTextAlign.js';
import { useHappierCollectionDetailWidth, useHappierCollectionLayout } from '../collection/collectionLayout.js';
import { HAPPIER_PAGE_METRICS, isHappierPageRowNarrow, resolveHappierPageBackMeasuringLine, resolveHappierPageBackPlacement } from './pageMetrics.js';
import { HappierPageHeaderFlushTopContext, HappierShellTitleRowContext, resolveHappierTitleRowInsetPx } from './shellTitleRow.js';
import { HAPPIER_PAGE_TEXT, resolveHappierPageTextStyle, type HappierPageTextRole } from './pageText.js';
import { HAPPIER_SPACE_STEPS } from '../../environment/spacing.js';
import { useHappierColumnEdgeRemainder } from './columnEdge.js';
import { formatHappierPageCount, HappierPageCountLine, type HappierPageCountPart } from './PageCountLine.js';
import { HappierPressable } from '../interaction/Pressable.js';
import { happierFocusRingStyle } from '../interaction/focusVisible.js';
import { HappierStatusDot } from '../status/StatusDot.js';
import { HAPPIER_TONE_COLOR_TOKEN, resolveHappierToneTextColor } from '../semantics.js';
import { HAPPIER_COLLECTION_LIST_METRICS } from '../collection/CollectionList.js';

/** One fact on a page header's meta line: "@handle", "Personal Home", "End-to-end encrypted". */
export type HappierPageHeaderMetaFact = Readonly<{
  key: string;
  text: string;
  /** A small glyph before the text, already themed by the caller (a lock for encryption). */
  icon?: ReactNode;
  /**
   * The fact needs the reader (`attention`) or says something failed (`danger`): its words in that ink after the
   * tone's dot ("● Review requested"). Every other fact stays quiet.
   */
  tone?: 'attention' | 'danger';
  /** The fact is an address, path or id: drawn in the mono face. */
  mono?: boolean;
  /** The fact is a choice: the caller's own control stands in its place on the line, no taller than the line's text. */
  control?: ReactNode;
  /**
   * The fact is still being read: a quiet bar as wide as `text` (a representative value, such as a role's name) holds
   * its place, so the facts after it stand where they will stand when it arrives.
   */
  pending?: boolean;
  testID?: string;
  /**
   * The fact leads to the thing it names (the session a Run came from): the fact itself is the
   * link, so the page never repeats it as a separate line. `accessibilityLabel` says where it goes.
   */
  onPress?: () => void;
  accessibilityLabel?: string;
  /**
   * Plain words before a link fact's link ("Server:" before "vps-1 · looked after by Happier Cloud"): they name the
   * fact and stay outside the link, so only the thing it leads to is underlined.
   */
  prefix?: string;
}>;

/**
 * Where the surrounding navigation's back control is drawn. The header decides
 * the placement (gutter or title row) from its measured pane; the adapter
 * renders its own control with the style the header asks for.
 */
export type HappierPageHeaderBackRender = (style: HappierStyleProp) => ReactNode;

export type HappierPageHeaderProps = Readonly<{
  /**
   * The page title. A string is drawn in the page-title step against the
   * environment theme; an element (Happier core's own `Text`) is drawn as-is.
   */
  title: ReactNode;
  /** Whether the title is drawn. `false` when navigation chrome already shows it (the purpose line stays). */
  showTitle?: boolean;
  /**
   * Where the thing sits among its siblings, on one quiet line over the title ("High · 3 of 6" over a pushed
   * finding). Drawn only with the title.
   */
  kicker?: string;
  /**
   * Navigation leaves the page's name to the page (a phone tab's top level, or a pushed phone page whose bar holds
   * only Back and the page's controls, as a Project's): it draws the large title. Every other
   * page, and any entity with a `leading` mark, draws the page title. This is the whole rule (DESIGN.md "One title
   * rule"); hosts state this fact and pages never choose a title size.
   */
  largeTitle?: boolean;
  /** The title stands right under navigation chrome that holds its way back (a pushed detail on a phone). */
  underChrome?: boolean;
  /** An inline mark after the title, such as a release-channel badge. */
  titleAccessory?: ReactNode;
  /** One sentence saying what the page is for (string or element, as for `title`). */
  description?: ReactNode;
  /** Identity details under the description (an identifier to copy, a version and machine). */
  details?: ReactNode;
  /** Identity details stay with the title by default; page-wide summaries follow the whole title row. */
  detailsPlacement?: 'identity' | 'column';
  /** Entity headers on a compact measured pane: mark, centered identity, then wrapping controls. */
  compactPresentation?: 'centered';
  /**
   * The distinguishing facts of the thing the page is about, on one quiet line
   * (wrapping when narrow), after `details`. An empty list keeps the line's
   * place while the facts load.
   */
  meta?: readonly HappierPageHeaderMetaFact[];
  /** The minimum number of fact lines to keep in a narrow column while values open. */
  reserveNarrowMetaLines?: number;
  /** A leading identity mark (entity logo, avatar). */
  leading?: ReactNode;
  /**
   * `identity` (default): the mark leads the whole identity block. `title`: only the mark and the title form the
   * icon row, the mark on the title's line; the description, details and facts start on the column's text edge
   * under them (a catalog listing, owner 2026-11-11).
   */
  markSpan?: 'identity' | 'title';
  /** At most one primary page action plus context controls (e.g. a machine chip). */
  actions?: ReactNode;
  /**
   * `wrap` (default): stack under the identity in a narrow column. In a wider column, prefer the
   * title row and wrap controls beneath if they would squeeze the title.
   * `inline`: controls stay on the title row, pushed to its end, and the description sits under the
   * title beside them (an editor header with a status line under the actions).
   * `hang`: `inline`, with the mark and the controls hanging from the title's line, and the
   * description, details and facts running beneath both at the identity's full width (an entity page
   * whose sentence is long). With a title-only mark, controls stack below the full-width identity
   * on narrow columns.
   * `shrink`: `hang`'s geometry for a collection page whose controls are a chooser and a few icons (R8): the
   * title keeps its own width and the controls stay on its line at any width, giving up width themselves (a
   * chooser truncates its name) rather than wrapping beneath it.
   */
  actionsLayout?: 'wrap' | 'inline' | 'hang' | 'shrink';
  /**
   * The actions are only the page's overflow "⋯". Where Back takes its own line above the title (a narrow page), "⋯"
   * ends that line, as a phone's navigation bar draws it, instead of standing on a row of its own under the title.
   */
  overflowOnly?: boolean;
  /**
   * The control of the page's top trailing corner (a phone's assistant launcher). It ends the actions; where those
   * stack under the title and Back has its own line above it, it ends that line instead of wrapping under the actions.
   */
  corner?: ReactNode;
  /** How the default text owner copies a mono meta fact; without it the fact is plain mono text. */
  metaIdCopy?: HappierPageHeaderMetaIdCopy;
  /**
   * A status line under the actions ("Unsaved changes · Save · Ready"). It is the actions' own row:
   * as wide as the actions above it, wrapping within them and ending on their edge, so its changing
   * words never take width from the title. Without actions (a phone's navigation bar took them) it has
   * no row to hang from and takes its own line under the summary, so it stands in one place whatever the
   * title's width. The slot reserves two normal text lines so a one-to-two-line readout does not move
   * the document beneath it.
   */
  status?: ReactNode;
  /**
   * The page's count line from its owner's reported counts ("12 apps · 3 failing"), last in the header: each
   * part already says its number in words; absent or empty parts drop out, and no part means no line.
   */
  count?: readonly HappierPageCountPart[];
  /** The counts are still being read: the line keeps its place, empty, so nothing moves when they arrive. */
  countPending?: boolean;
  /** The surrounding navigation's back control, when there is one. */
  renderBack?: HappierPageHeaderBackRender | null;
  /** Back names where it leads: its words need the line above the title, however much room the gutter has. */
  backAboveTitle?: boolean;
  /**
   * Added to the page's text inset on the leading side only: the title, its lines and the controls start this much
   * further in, on the edge of content that hangs beside a mark column (a workflow's steps on a phone). Absent: 0.
   */
  contentInsetPx?: number;
  /**
   * The page's content column width. The header centres itself in it, and the
   * back control sits in the gutter left of it when the pane leaves room.
   * Absent, the column is the pane.
   */
  columnMaxWidthPx?: number;
  /** The containing page frame's outer width, including its inset, for header and Back placement. */
  initialFrameWidthPx?: number;
  /**
   * How a string slot is drawn. Happier core supplies its own text owner (its
   * font families and text scaling); absent, the shared text owner draws each
   * page text step against the environment theme and host typography.
   */
  renderText?: HappierPageHeaderTextRender;
  /**
   * Wraps a part of the header in place without changing its layout, for an entrance that moves the identity
   * (`mark`, `title`) and fades what supports it (`supporting`: the lines under the title, and the actions).
   */
  wrapPart?: HappierPageHeaderPartWrapper;
  testID?: string;
}>;

export type HappierPageHeaderPartWrapper = (part: 'mark' | 'title' | 'supporting', node: ReactNode) => ReactNode;

export type HappierPageHeaderTextRender = (input: Readonly<{
  role: HappierPageTextRole;
  text: string;
  /** The page title: announced as the page's heading. */
  header: boolean;
  /** A meta fact that is an address, path or id: the host's mono face. */
  mono?: boolean;
  /** A meta fact that needs the reader or failed: its words in that tone's ink. */
  tone?: 'attention' | 'danger';
  /** A link fact's words: underlined in their own ink. */
  link?: boolean;
}>) => ReactNode;

/** The app text host renders the accessory in the same text flow as the heading. */
export const HappierPageHeaderInlineTitleContext = createContext<
  ((input: Parameters<HappierPageHeaderTextRender>[0], inlineEnd: ReactNode) => ReactNode) | null
>(null);

const inlineTitleAccessoryStyle = { marginStart: 8, verticalAlign: 'middle' } as const;

/** Package-private binding from the public PageHeader adapter; not an author physical-ref prop. */
export const HappierPageHeadingBindingContext = createContext<((target: HappierFocusable | null) => void) | undefined>(undefined);

function useDefaultPageTextRender(metaIdCopy: HappierPageHeaderMetaIdCopy | undefined): HappierPageHeaderTextRender {
  const headingRef = useContext(HappierPageHeadingBindingContext);
  const theme = useOptionalHappierUiTheme();
  const typography = useOptionalHappierUiTypography();
  // The header's words start on the page's edge, beside their mark (`useHappierLayoutTextAlign`).
  const align = useHappierLayoutTextAlign();
  return useCallback((input) => {
    const color = theme === null
      ? undefined
      : input.tone !== undefined ? resolveHappierToneTextColor(theme, input.tone)
      : input.header ? theme.colors.text : theme.colors.secondaryText;
    if (input.mono && metaIdCopy) {
      const words = [resolveHappierPageTextStyle('meta', typography), color === undefined ? null : { color }];
      const mono = theme?.typography.code.fontFamily ? { fontFamily: theme.typography.code.fontFamily } : null;
      return <HappierPageHeaderMetaId value={input.text} {...metaIdCopy} host={{
        renderValue: (value) => <HappierMiddleEllipsisText value={value} style={[...words, mono]} />,
        renderCopied: (label) => <HappierText style={words}>{label}</HappierText>,
        renderAnchor: (anchor) => <HappierPageHeaderMetaIdAnchor {...anchor} />,
      }} />;
    }
    return (
      <HappierText
        ref={input.header ? headingRef : undefined}
        tabIndex={input.header && headingRef ? -1 : undefined}
        accessibilityRole={input.header ? 'header' : undefined}
        style={[
          resolveHappierPageTextStyle(input.role, typography),
          align,
          input.link ? { textDecorationLine: 'underline' } : null,
          input.mono && theme?.typography.code.fontFamily ? { fontFamily: theme.typography.code.fontFamily } : null,
          color === undefined ? null : { color },
        ]}
      >
        {input.text}
      </HappierText>
    );
  }, [align, headingRef, metaIdCopy, theme, typography]);
}

function renderPageText(
  slot: ReactNode,
  role: HappierPageTextRole,
  renderText: HappierPageHeaderTextRender,
  header = false,
): ReactNode {
  if (slot === null || slot === undefined || slot === false || slot === '') return null;
  if (isValidElement(slot)) return slot;
  return renderText({ role, text: String(slot), header });
}

/**
 * The header of a full configuration or detail page — title, one-line purpose,
 * optional leading mark, identity details, meta line and actions — for Happier
 * core pages and plugin pages alike. It aligns with the section headings of the
 * page sections below it (`HAPPIER_PAGE_METRICS`).
 *
 * Phones recompose rather than shrink: when the title cannot keep a readable
 * width beside the actions, the actions wrap beneath it.
 */
export function HappierPageHeader(props: HappierPageHeaderProps) {
  const defaultRenderText = useDefaultPageTextRender(props.metaIdCopy);
  const { metricScale } = useHappierTextPresentation({});
  const renderText = props.renderText ?? defaultRenderText;
  const renderInlineTitle = useContext(HappierPageHeaderInlineTitleContext);
  const showTitle = props.showTitle !== false;
  // An empty list of facts is no facts: the header draws no meta line and keeps no gap for one.
  const meta = props.meta !== undefined && props.meta.length > 0 ? props.meta : undefined;
  // Inside a column that already draws part of the edge (a detail's body), the title keeps the text edge.
  const textInsetPx = useHappierColumnEdgeRemainder(HAPPIER_PAGE_METRICS.pageTextInsetPx);
  const contentInsetPx = props.contentInsetPx ?? 0;
  const renderBack = props.renderBack ?? null;
  const showsBack = showTitle && renderBack !== null;
  const collectionLayout = useHappierCollectionLayout();
  const onShellTitleRow = useContext(HappierShellTitleRowContext);
  const flushTop = useContext(HappierPageHeaderFlushTopContext);
  const collectionMode = collectionLayout?.mode ?? null;
  const detailWidthPx = useHappierCollectionDetailWidth();
  // The header's own width decides compact identity layout. For an unframed
  // header outside a split, the box also spans the available pane. Measure it
  // even before a route supplies its Back control.
  const [measuredWidthPx, setMeasuredWidthPx] = useState<number | null>(null);
  const handleLayout = useCallback((event: HappierLayoutChangeEvent) => {
    const widthPx = event.nativeEvent.layout.width;
    setMeasuredWidthPx((current) => (current === widthPx ? current : widthPx));
  }, []);

  // An entity header whose actions cannot share the title's line moves them, as one group, after the
  // whole identity (mark, title and meta), never between the title and its facts (DESIGN-15 R1). The
  // split column's width at which they wrapped is remembered; only a wider column tries the line again.
  const [splitWidthPx, setSplitWidthPx] = useState<number | null>(null);
  const [identityHeightPx, setIdentityHeightPx] = useState(0);
  // A title-only mark row puts the purpose and facts under the whole row; wrapped controls start beneath them.
  const [textBelowRowHeightPx, setTextBelowRowHeightPx] = useState(0);
  const handleTextBelowRowLayout = useCallback((event: HappierLayoutChangeEvent) => {
    const { height } = event.nativeEvent.layout;
    setTextBelowRowHeightPx(current => current === height ? current : height);
  }, []);
  const [leadingHeightPx, setLeadingHeightPx] = useState(0);
  const [actionsHeightPx, setActionsHeightPx] = useState(0);
  const [actionsWrapWidthPx, setActionsWrapWidthPx] = useState<number | null>(null);
  const [actionsNaturalWidthPx, setActionsNaturalWidthPx] = useState(0);
  const splitWidthRef = useRef<number | null>(null);
  // Sizes, not positions: a web layout event reports a box that resized, never one that only moved, so
  // the wrap is read from the shared line growing taller than its tallest item.
  const lineHeightsRef = useRef<{ line?: number; title?: number; actions?: number }>({});
  const naturalWidthsRef = useRef<{ key: unknown; title: number; actions: number }>({ key: undefined, title: 0, actions: 0 });
  const checkActionsWrap = useCallback(() => {
    // Once both widths are known the prediction below decides; the line's height is the fallback.
    if (naturalWidthsRef.current.title > 0 && naturalWidthsRef.current.actions > 0) return;
    const { line, title, actions } = lineHeightsRef.current;
    const widthPx = splitWidthRef.current;
    if (line === undefined || title === undefined || actions === undefined || widthPx === null) return;
    if (line <= Math.max(title, actions) + 1) return;
    // Every box is measured afresh when the actions return to the line.
    lineHeightsRef.current = {};
    setActionsWrapWidthPx(widthPx);
  }, []);
  // The title's and the actions' own widths, as wide as either has been seen, decide the line as soon as
  // the column's width is known: a column that narrows (a details pane opening) moves the actions in the
  // same layout pass as everything else on the page, not one settle later (DESIGN-16 D3). Until both are
  // known, the line's measured height decides instead.
  // A renamed title is measured afresh; an element title (a new object every render) keeps its width.
  const titleKey = typeof props.title === 'string' ? props.title : null;
  if (naturalWidthsRef.current.key !== titleKey) naturalWidthsRef.current = { key: titleKey, title: 0, actions: naturalWidthsRef.current.actions };
  const predictActionsWrap = useCallback((widthPx: number) => {
    const { title, actions } = naturalWidthsRef.current;
    if (title <= 0 || actions <= 0) return;
    // The widest column that cannot hold both on one line. A flex-wrap line wraps by each item's own
    // width before shrinking it, so a title is only ever measured narrower than itself when it alone
    // fills the column, which already says the actions cannot share it.
    const wrapWidthPx = Math.ceil(title + HAPPIER_PAGE_METRICS.pageHeaderColumnGapPx + actions) - 1;
    setActionsWrapWidthPx(wrapWidthPx);
    if (widthPx <= wrapWidthPx) lineHeightsRef.current = {};
  }, []);
  const handleTitleNaturalLayout = useCallback((event: HappierLayoutChangeEvent) => {
    naturalWidthsRef.current.title = Math.max(naturalWidthsRef.current.title, event.nativeEvent.layout.width);
    if (splitWidthRef.current !== null) predictActionsWrap(splitWidthRef.current);
  }, [predictActionsWrap]);
  const handleActionsNaturalLayout = useCallback((event: HappierLayoutChangeEvent) => {
    const { height } = event.nativeEvent.layout;
    setActionsHeightPx(current => current === height ? current : height);
    naturalWidthsRef.current.actions = Math.max(naturalWidthsRef.current.actions, event.nativeEvent.layout.width);
    // Hanging is decided by the actions drawn now: controls that left (a phone bar took Deploy) free the name's line.
    const currentWidthPx = event.nativeEvent.layout.width;
    setActionsNaturalWidthPx(current => current === currentWidthPx ? current : currentWidthPx);
    if (splitWidthRef.current !== null) predictActionsWrap(splitWidthRef.current);
  }, [predictActionsWrap]);
  // Layout events arrive in no fixed order: whichever of the column, title and actions lands last decides.
  const handleSplitLayout = useCallback((event: HappierLayoutChangeEvent) => {
    const { width: widthPx, height } = event.nativeEvent.layout;
    splitWidthRef.current = widthPx;
    setSplitWidthPx((current) => (current === widthPx ? current : widthPx));
    setIdentityHeightPx(current => current === height ? current : height);
    predictActionsWrap(widthPx);
    checkActionsWrap();
  }, [checkActionsWrap, predictActionsWrap]);
  const handleTitleLineLayout = useCallback((event: HappierLayoutChangeEvent) => {
    lineHeightsRef.current.line = event.nativeEvent.layout.height;
    checkActionsWrap();
  }, [checkActionsWrap]);
  const handleTitleBoxLayout = useCallback((event: HappierLayoutChangeEvent) => {
    lineHeightsRef.current.title = event.nativeEvent.layout.height;
    checkActionsWrap();
  }, [checkActionsWrap]);
  const handleLineActionsLayout = useCallback((event: HappierLayoutChangeEvent) => {
    lineHeightsRef.current.actions = event.nativeEvent.layout.height;
    checkActionsWrap();
  }, [checkActionsWrap]);
  const handleLeadingLayout = useCallback((event: HappierLayoutChangeEvent) => {
    const { height } = event.nativeEvent.layout;
    setLeadingHeightPx(current => current === height ? current : height);
  }, []);

  const hasCount = props.countPending === true || (props.count !== undefined && formatHappierPageCount(props.count) !== null);
  if (!showTitle && !props.description && !props.actions && !props.corner && !props.status && !props.details && !meta && !hasCount) return null;

  const columnMaxWidthPx = props.columnMaxWidthPx ?? Number.POSITIVE_INFINITY;
  const frameWidthPx = props.initialFrameWidthPx ?? detailWidthPx;
  const centeredWidthPx = frameWidthPx ?? measuredWidthPx;
  const centered = props.compactPresentation === 'centered' && centeredWidthPx !== null
    && centeredWidthPx < HAPPIER_PAGE_METRICS.rowStackBelowWidthPx;
  const knownContentWidthPx = Math.min(frameWidthPx ?? Dimensions.get('window').width, columnMaxWidthPx)
    - textInsetPx * 2 - contentInsetPx;
  const narrowColumn = isHappierPageRowNarrow(knownContentWidthPx);
  const wrapActions = props.actionsLayout === undefined || props.actionsLayout === 'wrap';
  // A hanging title-only mark has full-width supporting lines. On a narrow column its actions
  // follow those lines from the start. Other hanging layouts keep their title-line controls.
  const stackActions = showTitle && !centered && narrowColumn
    && (wrapActions || (props.actionsLayout === 'hang' && props.markSpan === 'title'));
  // Hanging keeps the controls on the name's line only while the name keeps its column; past that they
  // take the wrap rule's place after the whole identity, because a controls-only line loses the page's name.
  const hangLeavesNoName = splitWidthPx !== null && actionsNaturalWidthPx > 0
    && splitWidthPx - HAPPIER_PAGE_METRICS.pageHeaderColumnGapPx - actionsNaturalWidthPx < HAPPIER_PAGE_METRICS.sectionTextMinWidthPx;
  const shrinkActions = !centered && props.actionsLayout === 'shrink';
  const hangIdentity = !centered && (props.actionsLayout === 'hang' || shrinkActions);
  // Shrinking controls never leave the name's line: they give up their own width instead.
  const hangsFromTitle = hangIdentity && !stackActions && (shrinkActions || !hangLeavesNoName);
  const inlineActions = hangsFromTitle || (!centered && props.actionsLayout === 'inline');
  // The mark keeps to the title's row; what supports the title runs under both, from the column's edge.
  const markOnTitleRow = props.markSpan === 'title' && Boolean(props.leading) && showTitle && !centered;
  const backPlacement = props.backAboveTitle && showsBack ? 'above-title' : resolveHappierPageBackPlacement({
    paneWidthPx: props.initialFrameWidthPx ?? detailWidthPx ?? measuredWidthPx, columnMaxWidthPx, backShown: showsBack,
  });

  // In the gutter the arrow is outside the flow, anchored to what sits on the
  // content's left edge (the mark, else the text), so that keeps its place and
  // the arrow sits level with it. Where the gutter cannot hold it, it takes its
  // own line above the title. Until the pane is measured it is mounted unseen
  // where it will most likely land (the line, beside a collection's list; the
  // gutter elsewhere), so nothing moves on arrival.
  const measuring = showsBack && backPlacement === null;
  const measuringOnLine = measuring && resolveHappierPageBackMeasuringLine({ backShown: showsBack, collectionMode, detailWidthPx });
  const titleRole = props.largeTitle === true && !props.leading ? 'heroTitle' : 'pageTitle';
  const titleLineHeight = HAPPIER_PAGE_TEXT[titleRole].lineHeight;
  const backOnLine = Boolean(renderBack) && !centered && (backPlacement === 'above-title' || measuringOnLine);
  const actionsOnBackLine = props.overflowOnly === true && Boolean(props.actions) && backOnLine;
  const cornerOnBackLine = Boolean(props.corner) && backOnLine && (stackActions || actionsOnBackLine);
  const actions = actionsOnBackLine ? undefined
    : props.corner && !cornerOnBackLine ? <>{props.actions}{props.corner}</> : props.actions;
  const backLine = renderBack && backOnLine ? (
    <View
      testID={props.testID ? `${props.testID}-back-line` : undefined}
      style={[
        { flexDirection: 'row', alignItems: 'center', height: HAPPIER_PAGE_METRICS.backControlSizePx, marginBottom: HAPPIER_PAGE_METRICS.pageHeaderLineGapPx },
        measuring ? { opacity: 0 } : null,
      ]}
    >
      {renderBack({})}
      {/* Everything that ends the line stands side by side on it, as in the title's actions row (D6-7). */}
      {actionsOnBackLine || cornerOnBackLine ? <View style={{ marginLeft: 'auto', flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        {actionsOnBackLine ? props.actions : null}{cornerOnBackLine ? props.corner : null}
      </View> : null}
    </View>
  ) : null;
  const gutterBack = renderBack && (backPlacement === 'gutter' || (measuring && !measuringOnLine)) ? (
    <View
      testID={props.testID ? `${props.testID}-back-gutter` : undefined}
      style={[
        {
          position: 'absolute',
          right: '100%',
          marginRight: HAPPIER_PAGE_METRICS.backGutterGapPx,
          justifyContent: 'center',
        },
        props.leading ? { top: 0, bottom: 0 } : { top: 0, height: titleLineHeight },
        measuring ? { opacity: 0 } : null,
      ]}
    >
      {renderBack({ marginLeft: 0 })}
    </View>
  ) : null;

  const wrapPart = props.wrapPart ?? null;
  // Web can put the accessory in the title's text flow and center each line independently.
  // Native paragraphs group their descendants for accessibility, so the native accessory stays a sibling.
  const inlineTitle = showTitle && Platform.OS === 'web' && centered && renderInlineTitle &&
    props.titleAccessory && typeof props.title === 'string' && props.title
    ? renderInlineTitle({ role: titleRole, text: props.title, header: true }, <>
      {/* The word joiner keeps the action beside the last word. */}
      <Text>{'\u2060'}</Text>
      <View style={inlineTitleAccessoryStyle}>{props.titleAccessory}</View>
    </>)
    : null;
  const renderedTitle = showTitle ? inlineTitle ?? renderPageText(props.title, titleRole, renderText, true) : null;
  const title = renderedTitle && wrapPart ? wrapPart('title', renderedTitle) : renderedTitle;
  const titleLine = title && props.titleAccessory && !inlineTitle ? (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <View style={{ flexShrink: 1, minWidth: 0 }}>{title}</View>
      {props.titleAccessory}
    </View>
  ) : title;
  // The purpose sits directly under the title: the title's own line box is the air between them, so title and
  // purpose read as one block and whatever comes after (tabs, chips, the count) starts a group of its own
  // (OWNER-UI-1115B A1: a line gap here read as more space than the step to the controls).
  const titleToDescriptionGapPx = 0;
  // Reserve the normal two-line readout before its words change. Longer/scaled content can still grow instead of being clipped.
  const statusReserveStyle = { minHeight: HAPPIER_PAGE_TEXT.meta.lineHeight * metricScale * 2 + HAPPIER_PAGE_METRICS.pageHeaderLineGapPx };
  // A status with no actions has no actions row to sit under: it closes the identity's text instead (FIN-DESIGN-ACCEPT-4 A).
  const statusUnderIdentity = Boolean(props.status) && !actions && !centered;
  const textBelowTitleContent = (
    <>
      {props.description ? (
        <View style={showTitle ? { marginTop: titleToDescriptionGapPx } : undefined}>
          {renderPageText(props.description, 'pageDescription', renderText)}
        </View>
      ) : null}
      {props.details && props.detailsPlacement !== 'column' ? (
        // The first line under the title takes the title's rhythm; a line under the purpose takes the line gap.
        <View style={{ marginTop: props.description ? HAPPIER_PAGE_METRICS.pageHeaderLineGapPx : titleToDescriptionGapPx }}>{props.details}</View>
      ) : null}
      {meta ? (
        <PageHeaderMetaLine
          testID={props.testID ? `${props.testID}-meta` : undefined}
          facts={meta}
          renderText={renderText}
          centered={centered}
          minHeight={narrowColumn && props.reserveNarrowMetaLines !== undefined
            ? HAPPIER_PAGE_TEXT.meta.lineHeight * metricScale * props.reserveNarrowMetaLines
            : undefined}
          // An entity's facts directly under its name read as its subtitle (OWNER-UI round 2, item 4): only a line
          // already under a purpose keeps the line gap, and a large phone title under its bar (lab Tasks at 390).
          spaced={!props.details && (Boolean(props.description) || props.underChrome === true)}
        />
      ) : null}
      {statusUnderIdentity ? (
        <View style={[{ marginTop: HAPPIER_PAGE_METRICS.pageHeaderLineGapPx, alignItems: 'flex-start' }, statusReserveStyle]}>
          {props.status}
        </View>
      ) : null}
    </>
  );
  const textBelowTitle = wrapPart ? wrapPart('supporting', textBelowTitleContent) : textBelowTitleContent;
  // Every title line is the same line, with controls or without, so a header's actions (however late they arrive)
  // never move the title or what sits under it.
  const splitTitleLine = showTitle && !centered && !inlineActions;
  // Hanging controls hang from that same line: the title is centred on their control-height line, so it sits on the
  // shell title row with them instead of at its own line's top (SHELL-ACCEPT-1117 #7).
  const titleOnControlLine = splitTitleLine || (showTitle && hangsFromTitle);
  const measureSplit = splitTitleLine && !stackActions;
  const stackInTitleColumn = stackActions && !markOnTitleRow;
  // Hanging controls hang from the name's line; where the column is too narrow for that, they take the line right under
  // it, and the purpose and facts run beneath them as they run beneath both on a wide column. Those lines are the ones
  // whose words arrive late (a Machine's health and roles), so nothing that lands later ever sits above the controls.
  const actionsLeadSupporting = stackActions && props.actionsLayout === 'hang';
  const hasSupporting = Boolean(props.description) || Boolean(props.details && props.detailsPlacement !== 'column') || meta !== undefined;
  // Only actions still drawn wrap beneath: a remembered wrap never reserves room for actions that left
  // (a phone's navigation chrome takes Save and Cancel when the window narrows).
  const actionsBelowIdentity = measureSplit && Boolean(actions)
    && actionsWrapWidthPx !== null && splitWidthPx !== null && splitWidthPx <= actionsWrapWidthPx;
  const columnContentWidthPx = measuredWidthPx === null ? splitWidthPx
    : Math.max(0, Math.min(measuredWidthPx, columnMaxWidthPx) - textInsetPx * 2 - contentInsetPx);
  // A mark sharing the identity's row consumes this part of the column. If it wraps onto its own
  // row, the identity already spans the column and the wrapped actions need no horizontal escape.
  const leadingInsetPx = props.leading && columnContentWidthPx !== null && splitWidthPx !== null
    ? Math.max(0, columnContentWidthPx - splitWidthPx) : 0;
  const sharedLeadingHeightPx = leadingInsetPx > 0 ? leadingHeightPx : 0;
  const identityOffsetTopPx = Math.max(0, sharedLeadingHeightPx - identityHeightPx) / 2;
  const wrappedActionsTopPx = Math.max(sharedLeadingHeightPx, identityHeightPx) - identityOffsetTopPx + 12
    + (markOnTitleRow ? textBelowRowHeightPx : 0);
  const wrappedActionsWidthPx = splitWidthPx === null ? undefined : splitWidthPx + leadingInsetPx;
  const actionsContent = actions ? (
            <View
              onLayout={measureSplit || hangsFromTitle ? (event: HappierLayoutChangeEvent) => {
                handleActionsNaturalLayout(event);
                if (measureSplit && !actionsBelowIdentity) handleLineActionsLayout(event);
              } : undefined}
              style={{
                flexShrink: inlineActions && !shrinkActions ? 0 : 1,
                maxWidth: '100%',
                ...(shrinkActions ? { minWidth: 0 } : null),
                alignItems: centered ? 'center' : inlineActions ? 'flex-end' : 'stretch',
                rowGap: HAPPIER_PAGE_METRICS.pageHeaderLineGapPx,
              }}
            >
              {actions ? (
                // Controls wider than the whole column (large text in a narrow document) wrap within it, ending on
                // the actions' edge, rather than drawing past it; shrinking controls give up width instead.
                <View style={{ flexDirection: 'row', flexWrap: shrinkActions ? 'nowrap' : 'wrap', alignItems: 'center', justifyContent: centered ? 'center' : inlineActions ? 'flex-end' : 'flex-start', gap: 8, maxWidth: '100%', ...(shrinkActions ? { flexShrink: 1, minWidth: 0 } : null) }}>
                  {actions}
                </View>
              ) : null}
              {props.status && !statusUnderIdentity ? (
                // Zero intrinsic width, then the actions' width: the status wraps under them and never
                // widens the group the title shares its row with.
                <View style={[{ width: 0, minWidth: '100%', alignItems: 'flex-end' }, statusReserveStyle]}>
                  {props.status}
                </View>
              ) : null}
            </View>
          ) : null;
  const actionsBlock = actionsContent && wrapPart ? wrapPart('supporting', actionsContent) : actionsContent;

  // The kicker names what the page is over its title. Beside a mark it leads the title's own column, so the mark
  // stands level with the kicker, title and facts as one identity (lab session-orchestration G2: "Bot template").
  const kickerInColumn = Boolean(props.leading) && !centered;
  const kicker = props.kicker && showTitle ? (
    <View testID={props.testID ? `${props.testID}-kicker` : undefined}>
      {renderText({ role: 'meta', text: props.kicker, header: false })}
    </View>
  ) : null;
  return (
    <View
      testID={props.testID}
      {...{ dataSet: themeSurfaceDataSet('page-header', 'root', 'default') }}
      onLayout={handleLayout}
      style={{ alignItems: 'center' }}
    >
      <View
        style={{
          width: '100%',
          maxWidth: props.columnMaxWidthPx,
          paddingHorizontal: textInsetPx,
          ...(contentInsetPx > 0 ? { paddingLeft: textInsetPx + contentInsetPx } : null),
          // When navigation chrome already shows the title, the purpose line takes the title's place
          // right under that chrome instead of leaving the title's room empty above it. A page heading a desktop
          // shell pane, or a detail beside a collection's list, puts its title line (a control's height) on the
          // shell's one title row, level with the rail's first icon and every column title (owner 2026-11-10).
          // Elsewhere (a phone's body title, a window without the shell) the page keeps the page's top.
          // A large title hangs from the phone bar that left it the name, as close as the purpose line would; so does a
          // pushed detail's title under the bar that holds its way back.
          paddingTop: flushTop && showTitle ? 0 : !showTitle || props.largeTitle === true || props.underChrome === true
            ? HAPPIER_PAGE_METRICS.pageHeaderUnderChromePaddingTopPx
            : onShellTitleRow || collectionLayout?.detailBeside === true
              ? resolveHappierTitleRowInsetPx(HAPPIER_PAGE_METRICS.controlHeightPx)
              : HAPPIER_PAGE_METRICS.pageHeaderPaddingTopPx,
          paddingBottom: HAPPIER_PAGE_METRICS.pageHeaderPaddingBottomPx,
        }}
      >
        {backLine}
        {kicker && !kickerInColumn ? kicker : null}
        <View
          testID={props.testID ? `${props.testID}-title-row` : undefined}
          {...{ dataSet: themeSurfaceDataSet('page-header', 'title-row', 'default') }}
          // Inline actions (and the status line under them) hang from the title's top edge, so a status
          // that wraps to another line never re-centres, and so moves, the identity beside it.
          style={{ position: 'relative', flexDirection: centered ? 'column' : 'row', flexWrap: centered ? 'nowrap' : 'wrap', alignItems: inlineActions || hangIdentity ? 'flex-start' : 'center', columnGap: HAPPIER_PAGE_METRICS.pageHeaderMarkGapPx, rowGap: 12 }}
        >
          {renderBack && centered && backPlacement === 'above-title'
            // A compact centred identity keeps back at the pane's top-left corner.
            ? <View style={{ position: 'absolute', left: 0, top: 0 }}>{renderBack({})}</View>
            : null}
          {props.leading ? (
            <View
              onLayout={stackActions ? undefined : handleLeadingLayout}
              // Hanging, the mark hangs from the title's line: centred on it, its overflow inside the header's padding.
              style={[{ flexShrink: 0, position: 'relative' }, hangIdentity && showTitle ? { height: hangsFromTitle ? Math.max(titleLineHeight, HAPPIER_PAGE_METRICS.controlHeightPx) : titleLineHeight, justifyContent: 'center' } : null]}
            >
              {wrapPart ? wrapPart('mark', props.leading) : props.leading}
              {gutterBack}
            </View>
          ) : null}
          <View
            onLayout={measureSplit || hangsFromTitle ? handleSplitLayout : undefined}
            style={{ flexGrow: centered ? 0 : 1, flexShrink: 1, flexBasis: centered ? 'auto' : HAPPIER_PAGE_METRICS.sectionTextMinWidthPx, minWidth: 0, ...(centered ? { width: '100%', alignItems: 'center' } : {}) }}
          >
              {kicker && kickerInColumn ? kicker : null}
              <View
                onLayout={measureSplit && !actionsBelowIdentity ? handleTitleLineLayout : undefined}
                // Hanging, the controls stay on the title's line at any width and the title wraps beside them, so
                // they never land between the title and its facts (a narrow column beside a companion).
                style={{ position: 'relative', flexDirection: centered || stackInTitleColumn ? 'column' : 'row',
                  flexWrap: centered || hangsFromTitle || stackInTitleColumn ? 'nowrap' : 'wrap',
                  alignItems: stackInTitleColumn ? 'stretch' : inlineActions && !shrinkActions ? 'flex-start' : 'center',
                  columnGap: HAPPIER_PAGE_METRICS.pageHeaderColumnGapPx, rowGap: stackInTitleColumn ? 0 : 12,
                  ...(centered ? { width: '100%' } : {}) }}
              >
                {/* The title's own measured width decides the line: when it and the actions don't fit
                    side by side, the actions wrap beneath it instead of squeezing a short name onto two
                    lines (DESIGN-14 D5). A title wider than the row still wraps within it. */}
                <View
                  onLayout={measureSplit && !actionsBelowIdentity ? handleTitleBoxLayout : undefined}
                  style={{ position: 'relative', flexGrow: centered ? 0 : 1, flexShrink: shrinkActions ? 0 : 1, flexBasis: splitTitleLine || centered || shrinkActions ? 'auto' : hangsFromTitle ? 0 : HAPPIER_PAGE_METRICS.sectionTextMinWidthPx, minWidth: 0, ...(centered ? { width: '100%', alignItems: 'center' } : {}), ...(titleOnControlLine ? { minHeight: HAPPIER_PAGE_METRICS.controlHeightPx, justifyContent: 'center' } : {}) }}
                >
                  {props.leading ? null : gutterBack}
                  {/* One wrapper at every layout: switching between inline and wrapped controls (a phone
                      recomposing) keeps the title's element, so an editable name keeps focus and caret. */}
                  <View onLayout={measureSplit ? handleTitleNaturalLayout : undefined}
                    style={splitTitleLine ? { alignSelf: 'flex-start', maxWidth: '100%' } : undefined}>{titleLine}</View>
                  {splitTitleLine || hangsFromTitle || markOnTitleRow ? null : textBelowTitle}
                </View>
                {stackInTitleColumn && !actionsLeadSupporting ? <View key="supporting">{textBelowTitle}</View> : null}
                {actionsBlock && !(stackActions && markOnTitleRow) ? (
                  <View
                    key="actions"
                    testID={(actionsBelowIdentity || stackActions) && props.testID ? `${props.testID}-actions-below` : undefined}
                    style={[
                      { flexShrink: inlineActions && !shrinkActions ? 0 : 1, maxWidth: '100%', ...(shrinkActions ? { minWidth: 0 } : null) },
                      // The title keeps the text edge; its controls end on the sheets' and fields' edge under them.
                      centered || actionsBelowIdentity || stackActions ? null : { marginRight: -Math.max(0, textInsetPx - HAPPIER_PAGE_METRICS.sheetInsetPx) },
                      actionsBelowIdentity ? {
                        position: 'absolute',
                        left: -leadingInsetPx,
                        top: wrappedActionsTopPx,
                        width: wrappedActionsWidthPx,
                        maxWidth: wrappedActionsWidthPx ?? '100%',
                        flexDirection: 'row',
                      } : stackInTitleColumn ? { marginTop: 12, alignSelf: 'flex-start' } : inlineActions ? { marginLeft: 'auto' } : null,
                    ]}
                  >
                    {actionsBlock}
                  </View>
                ) : null}
                {stackInTitleColumn && actionsLeadSupporting ? <View key="supporting" style={actionsBlock && hasSupporting ? { marginTop: 12 } : null}>{textBelowTitle}</View> : null}
              </View>
              {(splitTitleLine || hangsFromTitle) && !markOnTitleRow && !stackInTitleColumn ? textBelowTitle : null}
          </View>
        </View>
        {stackActions && markOnTitleRow && actionsBlock && actionsLeadSupporting ? (
          <View key="actions-below" testID={props.testID ? `${props.testID}-actions-below` : undefined} style={{ marginTop: 12, alignSelf: 'flex-start', maxWidth: '100%' }}>
            {actionsBlock}
          </View>
        ) : null}
        {markOnTitleRow ? (
          <View key="supporting" testID={props.testID ? `${props.testID}-supporting` : undefined} onLayout={stackActions ? undefined : handleTextBelowRowLayout}
            style={actionsLeadSupporting && actionsBlock && hasSupporting ? { marginTop: 12 } : undefined}>{textBelowTitle}</View>
        ) : null}
        {stackActions && markOnTitleRow && actionsBlock && !actionsLeadSupporting ? (
          <View key="actions-below" testID={props.testID ? `${props.testID}-actions-below` : undefined} style={{ marginTop: 12, alignSelf: 'flex-start', maxWidth: '100%' }}>
            {actionsBlock}
          </View>
        ) : null}
        {/* The controls keep their title-line parent even while drawn below the whole identity row.
            This empty row reserves exactly their measured height without mounting a second control. */}
        {actionsBelowIdentity ? <View testID={props.testID ? `${props.testID}-actions-reserve` : undefined} pointerEvents="none" style={{ height: actionsHeightPx, marginTop: 12 }} /> : null}
        {props.details && props.detailsPlacement === 'column' ? <View style={{ marginTop: HAPPIER_PAGE_METRICS.pageHeaderLineGapPx }}>{props.details}</View> : null}
        {hasCount ? (
          <View style={{ marginTop: HAPPIER_PAGE_METRICS.pageHeaderLineGapPx }}>
            <HappierPageCountLine parts={props.count ?? []} {...(props.countPending === true ? { pending: true } : {})}
              {...(props.testID === undefined ? {} : { testID: `${props.testID}:count` })} />
          </View>
        ) : null}
      </View>
    </View>
  );
}

/**
 * The meta line. Each separator closes the fact before it, so a wrapped line never starts with "·";
 * a separator that ends up closing a line keeps its width (the wrap does not move) but is not drawn,
 * so no line ends with a dangling "·" either.
 */
function PageHeaderMetaLine(props: Readonly<{
  testID?: string;
  facts: readonly HappierPageHeaderMetaFact[];
  renderText: HappierPageHeaderTextRender;
  centered: boolean;
  minHeight?: number;
  /** Directly under the description or title; an identifier row above is already padded by its button. */
  spaced: boolean;
}>) {
  const theme = useOptionalHappierUiTheme();
  const focusColor = theme?.colors.focus;
  const palette = useOptionalHappierUiPalette();
  const skeletonColor = palette?.skeleton ?? theme?.colors.control ?? 'transparent';
  // Each fact's vertical centre in the line; facts on one wrapped row share it.
  const [centres, setCentres] = useState<Readonly<Record<string, number>>>({});
  // Each fact's own width and the room the line has, to balance a wrapped line (review N9: a Machine header left
  // "CLI 0.3.0" alone on its second row). A fact reports only when its own size changes; nothing remounts for this.
  const [widths, setWidths] = useState<Readonly<Record<string, number>>>({});
  const [room, setRoom] = useState(0);
  const lineRef = useRef<View>(null);
  const measureFact = (key: string) => (event: HappierLayoutChangeEvent) => {
    const { y, height, width } = event.nativeEvent.layout;
    const centre = y + height / 2;
    setWidths((current) => (current[key] === width ? current : { ...current, [key]: width }));
    if (separated && Platform.OS !== 'web') {
      setCentres((current) => (current[key] === centre ? current : { ...current, [key]: centre }));
    }
  };
  // Facts that each carry their own glyph (a machine's presence, OS, cores, memory, uptime) read as a row of
  // instruments (machine-surfaces-1204 header): the glyph parts them, so no "·" is drawn and the gap is wider. A wrapped
  // line starts on the first glyph's edge.
  const glyphed = props.facts.length > 1 && props.facts.every((fact) => fact.icon != null);
  // Only a drawn separator needs the line's geometry; without one, flex wrap alone places the facts.
  const separated = props.facts.length > 1 && !glyphed;
  const textRole = 'meta';
  const columnGap = glyphed ? HAPPIER_SPACE_STEPS.s16 : 6;
  const balancedWidth = balanceWrappedLine(props.facts.map((fact) => widths[fact.key]), room, columnGap);
  // On web a fact can move to another row without changing size or firing onLayout.
  // Read its position after the line wraps, keeping the interactive fact mounted.
  useLayoutEffect(() => {
    const line: unknown = lineRef.current;
    if (Platform.OS !== 'web' || !separated || typeof HTMLElement === 'undefined' || !(line instanceof HTMLElement)) return;
    const next: Record<string, number> = {};
    props.facts.forEach((fact, index) => {
      const node = line.children[index];
      if (node instanceof HTMLElement) next[fact.key] = node.offsetTop + node.offsetHeight / 2;
    });
    setCentres(current => Object.keys(current).length === Object.keys(next).length
      && props.facts.every(fact => current[fact.key] === next[fact.key]) ? current : next);
  }, [balancedWidth, props.facts, room, separated, widths]);
  const endsLine = (index: number) => {
    const here = centres[props.facts[index]!.key];
    const next = centres[props.facts[index + 1]!.key];
    return here !== undefined && next !== undefined && next - here > HAPPIER_PAGE_TEXT.meta.lineHeight / 2;
  };
  return (
    // The line's room is read here, outside the line, so balancing it never feeds back into what it measures.
    <View
      style={props.centered ? { alignItems: 'center' } : undefined}
      onLayout={props.facts.length > 1 ? (event: HappierLayoutChangeEvent) => {
        const width = Math.round(event.nativeEvent.layout.width);
        setRoom((current) => (current === width ? current : width));
      } : undefined}
    >
    <View
      ref={lineRef}
      testID={props.testID}
      style={[
        { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: props.centered ? 'center' : 'flex-start',
          columnGap, ...(glyphed ? { rowGap: HAPPIER_SPACE_STEPS.s4 } : null),
          minHeight: props.minHeight ?? HAPPIER_PAGE_TEXT[textRole].lineHeight,
          ...(props.minHeight === undefined ? null : { alignContent: 'flex-start' }) },
        balancedWidth === undefined ? null : { maxWidth: balancedWidth },
        props.spaced ? { marginTop: HAPPIER_PAGE_METRICS.pageHeaderLineGapPx } : null,
      ]}
    >
      {props.facts.map((fact, index) => (
        // A fact and the separator that closes it wrap as one group: the fact's words never break
        // across lines, so a line never ends on a lone "·" after half a fact.
        <View key={fact.key} testID={fact.testID}
          onLayout={props.facts.length > 1 ? measureFact(fact.key) : undefined} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0, maxWidth: '100%' }}>
          {fact.control !== undefined ? fact.control : fact.pending === true ? (
            <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ position: 'relative', flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              {glyphed ? fact.icon : null}
              <View style={{ opacity: 0 }}>
                {props.renderText({ role: textRole, text: fact.text, header: false, ...(fact.mono ? { mono: true } : {}) })}
              </View>
              <View style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, justifyContent: 'center' }}>
                <HappierSkeletonBlock color={skeletonColor} width="100%" height={HAPPIER_SKELETON_BAR.height} radius={HAPPIER_SKELETON_BAR.radius} />
              </View>
            </View>
          ) : fact.onPress === undefined ? <>
            {fact.tone === undefined || theme === null ? null
              : <HappierStatusDot color={theme.colors[HAPPIER_TONE_COLOR_TOKEN[fact.tone]]} size={HAPPIER_COLLECTION_LIST_METRICS.troubleDotSize} />}
            {fact.icon ?? null}
            {props.renderText({ role: textRole, text: fact.text, header: false, ...(fact.mono ? { mono: true } : {}),
              ...(fact.tone === undefined ? {} : { tone: fact.tone }) })}
          </> : (
            <>
            {fact.prefix ? props.renderText({ role: textRole, text: fact.prefix, header: false }) : null}
            <HappierPressable
              accessibilityRole="link"
              {...(fact.accessibilityLabel === undefined ? {} : { accessibilityLabel: fact.accessibilityLabel })}
              onPress={fact.onPress}
              style={(state) => [
                { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 },
                happierFocusRingStyle({ visible: state.focused && focusColor !== undefined, color: focusColor ?? '' }),
                state.pressed || state.hovered ? { opacity: 0.7 } : null,
              ]}
            >
              {fact.icon ?? null}
              {props.renderText({ role: textRole, text: fact.text, header: false, link: true, ...(fact.mono ? { mono: true } : {}) })}
            </HappierPressable>
            </>
          )}
          {separated && index < props.facts.length - 1 ? (
            <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden style={endsLine(index) ? { opacity: 0 } : undefined}>
              {props.renderText({ role: 'meta', text: '·', header: false })}
            </View>
          ) : null}
        </View>
      ))}
    </View>
    </View>
  );
}

/** How many rows facts of these widths fill at this line width, each row filled before the next starts. */
function countWrappedRows(widths: readonly number[], lineWidth: number, gap: number): number {
  let rows = 1;
  let x = 0;
  for (const width of widths) {
    if (x > 0 && x + gap + width > lineWidth) { rows += 1; x = width; } else x = x > 0 ? x + gap + width : width;
  }
  return rows;
}

/**
 * The narrowest width that still wraps the facts into as few rows as the full line does, so its rows come out even
 * (text-wrap: balance for a facts line) and the last fact never stands alone. Undefined while a width is unknown or
 * everything fits on one row.
 */
function balanceWrappedLine(widths: readonly (number | undefined)[], room: number, gap: number): number | undefined {
  if (room <= 0 || widths.length < 2 || widths.some((width) => width === undefined)) return undefined;
  const known = widths as readonly number[];
  const rows = countWrappedRows(known, room, gap);
  if (rows < 2) return undefined;
  let low = Math.max(...known);
  let high = room;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (countWrappedRows(known, middle, gap) <= rows) high = middle; else low = middle;
  }
  // One pixel of slack so a fractional text width on the platform never wraps the balanced row again.
  return Math.min(room, high + 1);
}
