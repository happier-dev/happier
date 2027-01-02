import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Platform, ScrollView, View } from 'react-native';
import { HappierChevron } from '../presentation/collection/DisclosureChevron.js';
import { useOptionalPluginUiPresentationHost } from '../presentationHost/context.js';
import { PluginUiScrollActivityProvider, useOptionalPluginUiScrollActivityTracker, type PluginUiScrollActivityTracker } from '../presentationHost/scrollActivity.js';
import { useCollectionScrollView } from '../presentation/collection/collectionScrollView.js';
import { usePageWindow } from '../presentation/collection/pageCollectionVirtualizer.js';
import { placementHeightAt, placementOffsetAt, useCellPlacement } from '../presentation/collection/pageCellPlacement.js';

import {
  resolveHappierUiPalette,
  useHappierUiAccessibility,
  useHappierUiTheme,
  useOptionalHappierUiPalette,
  useOptionalHappierUiTypography,
} from '../environment/context.js';
import type { HappierTypeRole } from '../environment/types.js';
import type { HappierCollectionKey, HappierCollectionSection } from '../presentation/collection/collectionModel.js';
import { resolveHappierCollectionGridRows } from '../presentation/collection/collectionModel.js';
import { useHappierPrecisePointer } from '../presentation/interaction/precisePointer.js';
import { HappierCardActionsCornerContext, HappierCardFillsCellContext, HappierCardSelectionRingContext, HappierCollectionRowActionsAtRestContext } from '../presentation/collection/CollectionList.js';
import { HAPPIER_COLLECTION_GRID_MIN_CARD_WIDTH_PX, resolveHappierCollectionGridGeometry } from '../presentation/collection/collectionTable.js';
import { useHappierCollectionViewport, type HappierCollectionModel, type HappierCollectionViewport } from '../presentation/collection/useCollection.js';
import { HappierSkeletonBlock, HappierSkeletonTitle } from '../presentation/feedback/Skeleton.js';
import { HAPPIER_ROW_CONTENT_POINTER_EVENTS, HappierListSection } from '../presentation/collection/List.js';
import { HappierSegmentedChoice } from '../presentation/form/SegmentedChoice.js';
import { HappierPressable } from '../presentation/interaction/Pressable.js';
import { Button } from './Button.js';
import { DropTarget } from './EntityDragDrop.js';
import { HAPPIER_PAGE_METRICS } from '../presentation/layout/pageMetrics.js';
import { useHappierColumnEdgeRemainder } from '../presentation/layout/columnEdge.js';
import { HAPPIER_WIDGET_FRAME_METRICS, HappierWidgetFrame } from '../presentation/layout/WidgetFrame.js';
import type { HappierFocusable, HappierLayoutChangeEvent, HappierPortableStyle, HappierStyleProp } from '../presentation/portableTypes.js';
import { HappierText } from '../presentation/text/Text.js';
import { resolveHappierToneTextColor } from '../presentation/semantics.js';
import { HAPPIER_WORK_STATUS_SEMANTIC_TONE, softenHappierWorkColor } from '../presentation/work/workStatus.js';
import { resolveHappierTypeRoleStyle } from '../presentation/text/typeRole.js';
import { scaleTextStyleMetrics } from '../presentation/text/textStyleScale.js';
import type { CollectionAnatomy, CollectionGroupAction, CollectionProps } from './Collection.js';
import { ListItemOverlayActions, ListItemTrailingValue, useHappierListRowHovered } from '../presentation/collection/ListItemFrame.js';
import { List, ListItemSelectionContext, listItemOffersSelect, useRowFocusRequest, type ItemProps } from './List.js';
import { activateListItem, useListMultiSelectionRow, type ListMultiSelectionStore } from './ListMultiSelection.js';
import { renderCollectionItemDestination } from './collectionItemDestination.js';
import { ListCollectionControlContext, type ListCollectionControl } from './listCollectionControl.js';
import { usePluginTranslation } from './PluginUiProvider.js';

/**
 * The Collection's card presentations (COLLECTION.md §3, §6, §10.1): `board` draws one column of cards per group of
 * the one axis, and `grid` draws cards in responsive columns under optional shelves. Both draw the caller's one item
 * anatomy; consumers never write a card renderer. Opening a card goes through the model to the Collection's one
 * detail (the host details pane beside the cards, or the pushed page).
 */

type Theme = ReturnType<typeof useHappierUiTheme>;
type Typography = ReturnType<typeof useOptionalHappierUiTypography>;

/** One role's exact line height at the reader's text size: the Collection's geometry is arithmetic over these. */
export function readCollectionLineHeight(role: HappierTypeRole, theme: Theme, typography: Typography, textScale: number): number {
  const style = scaleTextStyleMetrics(resolveHappierTypeRoleStyle(role, theme, typography), textScale) as HappierPortableStyle;
  const value = (style as Readonly<{ lineHeight?: unknown }>).lineHeight;
  return typeof value === 'number' ? Math.ceil(value) : 20;
}

/** Deliberate card/track dimensions, not spacing steps. Insets and gaps follow the reader's theme below. */
const CARD = Object.freeze({
  /** The identity mark's box, independent of the spacing rhythm. */
  markSize: 32,
  /**
   * The preview band's height on a card of the default width: about seven preview lines, enough to recognise the
   * item at a glance. A narrower card (two across a phone) keeps the same proportion, so it shows a short preview.
   */
  previewHeight: 128,
  // Compact tracks still leave room for the mark, a readable title and the card insets.
  boardColumnMinWidth: 160,
  /** The default narrowest grid card; one column at a 390 pt phone. */
  gridMinCardWidth: HAPPIER_COLLECTION_GRID_MIN_CARD_WIDTH_PX,
  /** Two cards across a phone are under this width: beside its ⋯ a name needs two lines, and the row keeps room for them. */
  twoLineTitleBelow: 200,
  /** The list row's transparent focus-ring edge (1 each side) around the card's own edge. */
  rowLayerEdge: 2 * HAPPIER_PAGE_METRICS.cardFocusEdgePx,
});
/** A card that is its picture: the words under it, close to it and on its edge (`CollectionAnatomy.card.picture`). */
const PICTURE = Object.freeze({ gap: 8, inset: 2 });
/** A dense Board (lab agents-at-work s=7, `.cls .clh .ac`): many small cards between hairlines. */
const DENSE = Object.freeze({
  firstColumnMinWidth: 232, columnMinWidth: 196, firstColumnWeight: 1.25,
  /** Where empty columns stand narrow, the full ones share what is left. A narrower Board scrolls sideways instead. */
  sharedColumnMinWidth: 180, emptyColumnMinWidth: 112, emptyColumnWeight: 0.35,
  headerHeight: 44, headerInsetX: 14, markGap: 8,
  columnInsetX: 10,
  /** Seven between two cards, with the row's transparent focus edge. */
  cardGap: 7 - 2 * HAPPIER_PAGE_METRICS.cardFocusEdgePx, cardRadius: 11, cardInsetX: 11, cardInsetTop: 9, cardInsetBottom: 10, factsGap: 6,
});
const GUTTER = HAPPIER_PAGE_METRICS.sheetInsetPx;
/**
 * The grid's side gutter: the page sheet edge less what the page's column already draws, as a list's sheets take it
 * (UISYS-RHYTHM: a plugin column draws 8, so cards stand on 16 and shelf titles on 20, never 24 and 28).
 */
function useGridGutterPx(): number {
  return useHappierColumnEdgeRemainder(GUTTER);
}
/** A stacked Board's group title stands a small step inside its cards' edge (lab `.group-head`). */
const STACKED_HEADER_INSET = 8;
/** Cards sit the card gap apart, across a row and between rows (DESIGN.md → one card). */
const CARD_GAP = HAPPIER_PAGE_METRICS.cardGapPx;
const RADIUS = HAPPIER_PAGE_METRICS.sheetRadiusPx;

/** One spacing owner for both measured card heights and the insets that draw them. */
function useCardLayout() {
  const { spacing } = useHappierUiTheme();
  return useMemo(() => {
    // The card sits between the page's regular steps: roomy inside, compact between cards.
    const padding = HAPPIER_PAGE_METRICS.cardPaddingPx;
    const gap = HAPPIER_PAGE_METRICS.cardGapPx;
    const boardCardInsetX = gap;
    const boardCardInsetY = spacing.xsmall;
    return {
      padding, gap, boardCardInsetX, boardCardInsetY,
      lineStyle: { ...lineStyle, gap: spacing.small },
      boardRowStyle: { ...boardRowStyle, paddingHorizontal: GUTTER - boardCardInsetX },
      boardRowScrollStyle: { ...boardRowScrollStyle, paddingHorizontal: GUTTER - boardCardInsetX },
      boardListContentStyle: { gap: 0, paddingBottom: padding },
      boardItemStyle: { paddingHorizontal: boardCardInsetX, paddingVertical: boardCardInsetY },
      stackedHeaderStyle: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.small, paddingTop: spacing.xsmall, paddingBottom: spacing.xsmall } satisfies HappierPortableStyle,
      columnHeaderStyle: { gap: spacing.xsmall / 2, paddingHorizontal: boardCardInsetX, paddingTop: padding, paddingBottom: gap },
      // The phone pager stands on the cards' own edge, so a track wider than the column scrolls out at the edge the
      // whole page shares (lab `.pager`), never at an inset of its own.
      pagerStyle: { paddingVertical: gap },
      shelfHeaderStyle: { ...shelfHeaderStyle, gap: spacing.medium },
    };
  }, [spacing]);
}

export type CollectionCardsProps<Item> = Readonly<{
  presentation: 'board' | 'grid';
  selection?: CollectionProps<Item>['selection'];
  useRowActions?: CollectionProps<Item>['useRowActions'];
  useRowItem?: CollectionProps<Item>['useRowItem'];
  tabStopKey: string | null;
  eligibleKeys: readonly string[];
  model: HappierCollectionModel<Item>;
  anatomy: CollectionAnatomy<Item>;
  accessibilityLabel: string;
  /** The measured width the cards lay out in; `null` before the first measurement. */
  width: number | null;
  /** The measured height on screen, which a loading grid's skeleton fills; `null` before the first measurement. */
  height?: number | null;
  /** Both panes do not fit: the board pages its columns (a phone). */
  narrow: boolean;
  boardLayout?: CollectionProps<Item>['boardLayout'];
  /** The item whose detail is on screen, marked selected. */
  selectedKey: HappierCollectionKey | null;
  /** Move focus to this card (a new object is a new request), e.g. after its detail closes. */
  focusRequest: Readonly<{ key: HappierCollectionKey }> | null;
  onFocusedKeyChange: (key: HappierCollectionKey, viewport?: HappierCollectionViewport) => void;
  /** The narrowest card: the grid's columns follow the measured width, and a board's columns never draw narrower. */
  minCardWidth?: number;
  /** A one-column grid stacks its cards, or pages each group sideways (`CollectionProps.narrowGrid`). */
  narrowGrid?: 'stack' | 'page';
  /** A shelf's one header action, by group key. */
  groupAction?: (groupKey: string) => CollectionGroupAction | null;
  /** Items are still arriving: the grid holds its geometry with skeleton cards. */
  loading?: boolean;
  /** Rows of cards the caller knows are coming (a shelf's one row); the skeleton reserves exactly those. */
  loadingRows?: number;
  empty?: ReactNode;
  /** The grid scrolls with the page around it (the Collection's `scroll="page"`): it draws no scroller of its own. */
  pageScroll?: boolean;
  testID?: string;
}>;

type CardText = Readonly<{ title: number; description: number; meta: number; label: number }>;

function useCardText(): CardText {
  const theme = useHappierUiTheme();
  const typography = useOptionalHappierUiTypography();
  const { textScale } = useHappierUiAccessibility();
  return useMemo(() => ({
    // The roles the card draws (lab store `y:card`): a heading title, a body description, a meta facts line.
    title: readCollectionLineHeight('heading', theme, typography, textScale),
    description: readCollectionLineHeight('body', theme, typography, textScale),
    meta: readCollectionLineHeight('meta', theme, typography, textScale),
    label: readCollectionLineHeight('label', theme, typography, textScale),
  }), [textScale, theme, typography]);
}

function useCardColors() {
  const theme = useHappierUiTheme();
  const palette = useOptionalHappierUiPalette(theme) ?? resolveHappierUiPalette(theme);
  return { theme, palette };
}

function Slot(props: Readonly<{ value: ReactNode; tone?: 'secondary' | 'muted' }>): ReactElement | null {
  const value = props.value;
  if (value === null || value === undefined || value === false) return null;
  if (typeof value === 'string' || typeof value === 'number') {
    return (
      <HappierText variant="meta" tone={props.tone ?? 'secondary'} numberOfLines={1} tabularNumbers style={shrinkStyle}>
        {String(value)}
      </HappierText>
    );
  }
  return <>{value}</>;
}

/** At most four distinct marks in a card's right slot, then "+N" (DESIGN "the right slot says one thing"). */
const COLLECTION_CARD_MAX_MARKS = 4;

/** The marks a card's right slot draws, distinct and in order: the first four, and how many more there are. */
export function readCollectionCardMarks<Mark extends Readonly<{ key: string }>>(marks: readonly Mark[]): Readonly<{
  shown: readonly Mark[];
  more: number;
}> {
  const seen = new Set<string>();
  const distinct = marks.filter((mark) => (seen.has(mark.key) ? false : (seen.add(mark.key), true)));
  return { shown: distinct.slice(0, COLLECTION_CARD_MAX_MARKS), more: Math.max(0, distinct.length - COLLECTION_CARD_MAX_MARKS) };
}

function CollectionCardMarks(props: Readonly<{ marks: readonly Readonly<{ key: string; node: ReactNode }>[]; testID: string | undefined }>): ReactElement | null {
  const theme = useHappierUiTheme();
  const { shown, more } = readCollectionCardMarks(props.marks);
  if (shown.length === 0) return null;
  return (
    <View pointerEvents="none" style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing.xsmall, flexShrink: 0 }}>
      {shown.map((mark) => <View key={mark.key}>{mark.node}</View>)}
      {more > 0 ? (
        <HappierText variant="meta" tone="secondary" tabularNumbers
          {...(props.testID === undefined ? {} : { testID: `${props.testID}:marks-more` })}>{`+${more}`}</HappierText>
      ) : null}
    </View>
  );
}

/** The ring that marks the card whose detail is open: drawn over the edge, so the card never changes size. */
function SelectedRing(props: Readonly<{ color: string; testID?: string }>): ReactElement {
  return <View pointerEvents="none" testID={props.testID} style={[ringStyle, { borderColor: props.color }]} />;
}

// ---------------------------------------------------------------------------------------------------------------
// Board
// ---------------------------------------------------------------------------------------------------------------

/** A card's ⋯ waits for the pointer only where one can hover: under a finger, or where the page asks for it, it is always drawn. */
function useCardActionsAlwaysDrawn(): boolean {
  const asked = useContext(HappierCollectionRowActionsAtRestContext);
  return !useHappierPrecisePointer() || asked;
}

function BoardCard<Item>(props: Readonly<{ item: Item; anatomy: CollectionAnatomy<Item>; selected: boolean;
  /**
   * A board card (lab c7 board): its mark and title share one line, and the title is the item's identity ("Retry
   * idempotent payment intents on 409 conflicts"), so it takes two lines before it truncates. Its reason leads the
   * facts line beneath. A grid card keeps the catalog anatomy (mark row, one-line title, reason at the top right),
   * so a row of cards keeps one geometry.
   */
  board?: boolean;
  /** A stacked Board on a phone (`boardLayout: 'stackedFlat'`): no card, and a hairline to the next item where there is one. */
  flat?: 'divided' | 'last';
  /** The grid track's height for this card's edge, so a row's cards share one edge and one facts baseline. */
  minHeight?: number;
  /** A grid card's preview band height: the frame's edge wraps the band, and its header starts below it. */
  previewInset?: number;
  /** How many lines the title may take (one by default). */
  titleLines?: number;
  /** A grid card's frame takes its cell's height where the grid row stretches (web). */
  fillsCell?: boolean }>): ReactElement {
  const { item, anatomy } = props;
  const card = useCardLayout();
  const { palette } = useCardColors();
  const { textScale } = useHappierUiAccessibility();
  const testID = anatomy.testID?.(item);
  const description = anatomy.description?.(item) ?? null;
  const reason = anatomy.reason?.(item);
  const action = anatomy.action?.(item);
  const board = props.board === true;
  // A card under a preview band (lab artifacts A1): mark beside the title, where under it, kind and age at the foot.
  const previewCard = (props.previewInset ?? 0) > 0;
  const cardText = useCardText();
  const theme = useHappierUiTheme();
  // A name still arriving (`titlePending`) holds the loading rows' title bar on the card's title line.
  const pendingTitle = anatomy.titlePending?.(item) === true ? <HappierSkeletonTitle theme={theme} lineHeight={cardText.title}
    {...(testID === undefined ? {} : { testID: `${testID}:title-pending` })} /> : null;
  // A board card's mark centres on the title's first line, so a wrapped title keeps the mark beside its opening
  // words. A face card's mark (`markBesideTitle`) is its full identity box, the title centred beside it.
  const inlineMark = board || anatomy.card?.markBesideTitle === true;
  // No mark (a plugin that draws none for this item) holds no box: an empty one would indent the title line.
  const mark = anatomy.glyph(item);
  const boardMark = inlineMark && mark !== null && mark !== undefined && mark !== false
    ? <View style={[boardMarkStyle, board ? { height: cardText.title } : null]}>{mark}</View> : null;
  const footer = anatomy.card?.footer?.render(item);
  // On a board the reason moves to the facts line, so the top-right slot holds only the item's own control.
  const headerReason = board || previewCard ? undefined : reason;
  const age = anatomy.card?.facts ? null : anatomy.age?.(item);
  const actionsCorner = useContext(HappierCardActionsCornerContext);
  const swapsAge = board && actionsCorner !== null && anatomy.card?.headerRight === undefined && !present(action);
  // A ⋯ that is always drawn has its own place beside the age; else the two take turns in one.
  const actionsAtRest = useCardActionsAlwaysDrawn();
  // The right slot says one thing: the item's own state when it speaks, else the marks of what it brings together.
  const ownHeaderRight = anatomy.card?.headerRight?.(item);
  const headerRight = swapsAge ? !present(age) ? null : <ListItemTrailingValue><Slot value={age} tone="muted" /></ListItemTrailingValue>
    : present(ownHeaderRight) ? ownHeaderRight
    : anatomy.card?.marks ? <CollectionCardMarks marks={anatomy.card.marks(item)} testID={testID} />
    : anatomy.card?.headerRight ? ownHeaderRight : (
    present(headerReason) || present(action) ? <View pointerEvents="box-none" style={card.lineStyle}>
      <View pointerEvents="none" style={shrinkStyle}><Slot value={headerReason} /></View>
      {present(action) ? <View pointerEvents="auto" style={{ flexShrink: 0 }}>{action}</View> : null}
    </View> : null
  );
  // On a board the reason follows the card's place (lab c7 board: "payments-api #2481 · 18m", then the badge with
  // its state), so a wrapped facts line breaks before the badge rather than splitting the place from its card.
  // The top-right slot holds only the card's own control: a long state word there squeezed a narrow column's title.
  const boardReason = (board || previewCard) && present(reason) ? <Passive key="reason"><Slot value={reason} tone={previewCard ? 'muted' : undefined} /></Passive> : null;
  const place = anatomy.byline ? anatomy.byline(item) : anatomy.where?.(item);
  const placeUnderTitle = previewCard && !anatomy.card?.description && !hasDescription(description);
  const footerLine = anatomy.card?.footer?.placement === 'line';
  const factsFill = present(footer) && !footerLine;
  // Beside a footer control the facts take the line's remaining width and end in an ellipsis, so the control keeps
  // the facts' line instead of wrapping beneath them (lab session-orchestration G1, a phone's single column).
  const ownFacts = anatomy.card?.facts?.(item);
  const facts = anatomy.card?.facts ? [...(boardReason ? [boardReason] : []), ...(present(ownFacts) ? [<Passive key="facts" grow fill={factsFill}>{ownFacts}</Passive>] : [])] : [
    ...(placeUnderTitle ? [] : [place]).filter(present).map((value) => <Passive key="place" fill={factsFill}><Slot value={value} tone="muted" /></Passive>),
    ...(boardReason ? [boardReason] : []),
    ...[anatomy.signal?.(item), anatomy.agent?.(item), swapsAge ? null : age]
      .filter(present).map((value, index) => <Passive key={index} alignEnd={previewCard && index === 0}><Slot value={value} tone="muted" /></Passive>),
  ];
  const body = anatomy.card?.body;
  // Like a two-line list row, a card whose facts carry the byline says the designation there, not after the title.
  const titleSuffix = anatomy.byline === undefined ? anatomy.titleSuffix : undefined;
  return <HappierWidgetFrame frameStyle="card" placement="board" anatomy={previewCard ? 'previewItem' : 'item'} testID={testID === undefined ? undefined : `${testID}:chrome`}
    titleLines={props.titleLines}
    cardStyle={[boardCardStyle, { backgroundColor: palette.sheet, borderColor: palette.sheetBorder }, props.minHeight === undefined ? null : { minHeight: props.minHeight },
      props.flat ? flatCardStyle : null, props.previewInset ? { paddingTop: props.previewInset } : null, props.fillsCell && Platform.OS === 'web' ? CELL_FILL_STYLE : null]}
    mark={inlineMark ? undefined : mark} title={board && (titleSuffix || anatomy.titleMeta) ? <View pointerEvents="none" style={card.lineStyle}>
      {/* The meta stands at the title line's end, as in a list row; a long name shortens before it does. */}
      {boardMark}
      {pendingTitle ?? <HappierText variant="heading" tone="neutral" numberOfLines={1} accessibilityRole="header" style={shortenStyle}>{anatomy.title(item)}</HappierText>}
      <Slot value={titleSuffix?.(item)} />
      <View style={titleLineEndStyle}><Slot value={anatomy.titleMeta?.(item)} /></View>
    </View> : titleSuffix || anatomy.titleMeta ? <View pointerEvents="none" style={[card.lineStyle, { flexWrap: 'wrap' }]}>
      {boardMark}
      {pendingTitle ?? <HappierText variant="heading" tone="neutral">{anatomy.title(item)}</HappierText>}
      <Slot value={titleSuffix?.(item)} />
      <Slot value={anatomy.titleMeta?.(item)} />
    </View> : board ? <View pointerEvents="none" style={[card.lineStyle, { alignItems: 'flex-start' }]}>
      {boardMark}
      {pendingTitle ?? <HappierText variant="heading" tone="neutral" numberOfLines={2} accessibilityRole="header" style={shrinkStyle}>{anatomy.title(item)}</HappierText>}
    </View> : inlineMark ? <View pointerEvents="none" style={card.lineStyle}>
      {boardMark}
      {pendingTitle ?? <HappierText variant="heading" tone="neutral" numberOfLines={1} accessibilityRole="header" style={shrinkStyle}>{anatomy.title(item)}</HappierText>}
    </View> : pendingTitle ?? anatomy.title(item)}
    source={anatomy.card?.description ? <Passive>{anatomy.card.description(item)}</Passive>
      : hasDescription(description) ? <Passive><HappierText variant="body" tone="secondary" numberOfLines={2} testID={testID === undefined ? undefined : `${testID}:description`}>{description}</HappierText></Passive>
      : placeUnderTitle && present(place) ? <Passive><Slot value={place} tone="muted" /></Passive> : null}
    accessory={actionsCorner === null || (!present(headerRight) && actionsCorner.height === 0) ? headerRight : <View pointerEvents="box-none" style={swapsAge && !actionsAtRest
      ? { minWidth: actionsCorner.height, alignItems: 'flex-end' }
      : { paddingEnd: actionsCorner.height, minWidth: 0 }}>{headerRight}</View>}
    facts={Array.isArray(facts) && facts.length === 0 ? null : facts}
    footer={present(footer) ? <View pointerEvents={footerLine ? 'box-none' : 'auto'} style={footerLine ? footerLineStyle : footerControlStyle}>{footer}</View> : undefined}
    bodyStyle={body?.heightAtNormalText === undefined ? undefined : { minHeight: Math.ceil(body.heightAtNormalText * textScale) }}
    overlay={props.flat ? props.flat === 'last' ? null : <View pointerEvents="none" style={[flatDividerStyle, { backgroundColor: palette.rowDivider }]} />
      : props.selected ? <SelectedRing color={palette.selection} /> : null}
  >{body ? <View pointerEvents="none" style={passiveBodyStyle}>{body.render(item)}</View> : null}</HappierWidgetFrame>;
}

/**
 * A card's content that is not a control (title, description, body, facts) lets the pointer through to the open
 * target beneath it (`contentBesidePressable`), so pressing anywhere on the card opens it. The frame's own wrappers
 * are `box-none`, which hands pointer hits back to their children; this is what keeps those children passive.
 * Controls stay in `headerRight` and the card's actions corner, outside these slots (CollectionAnatomy.card).
 */
function Passive(props: Readonly<{ children: ReactNode; alignEnd?: boolean; grow?: boolean; fill?: boolean }>): ReactElement {
  return <View pointerEvents="none" style={props.alignEnd ? passiveEndSlotStyle : props.fill ? passiveFillSlotStyle
    : props.grow ? passiveGrowSlotStyle : passiveSlotStyle}>{props.children}</View>;
}
const passiveSlotStyle: HappierPortableStyle = { minWidth: 0, flexShrink: 1 };
const passiveEndSlotStyle: HappierPortableStyle = { ...passiveSlotStyle, marginLeft: 'auto' };
/** An anatomy's own facts node takes the foot's width, so it can set its own start and end (a workflow card's marks and strip). */
const passiveGrowSlotStyle: HappierPortableStyle = { ...passiveSlotStyle, flexGrow: 1 };
/** Facts sharing their line with a footer control: they take what the control leaves, never a line of their own. */
const passiveFillSlotStyle: HappierPortableStyle = { ...passiveGrowSlotStyle, flexBasis: 0, overflow: 'hidden' };
const boardMarkStyle: HappierPortableStyle = { justifyContent: 'center', flexShrink: 0 };
/** A card's own footer control ends its facts line, outside the open target beneath the card. */
const footerControlStyle: HappierPortableStyle = { marginLeft: 'auto', flexShrink: 0 };
/** A card's footer controls on a line of their own under its facts, from the text's own edge. */
const footerLineStyle: HappierPortableStyle = { width: '100%', flexDirection: 'row' };
/** Text at its own width that shortens when its line is full. */
const shortenStyle: HappierPortableStyle = { minWidth: 0, flexShrink: 1 };
const titleLineEndStyle: HappierPortableStyle = { marginLeft: 'auto', flexShrink: 0 };
const flatCardStyle: HappierPortableStyle = { backgroundColor: 'transparent', borderWidth: 0 };
const flatDividerStyle: HappierPortableStyle = { position: 'absolute', bottom: 0, left: HAPPIER_WIDGET_FRAME_METRICS.cardInsetPx,
  right: HAPPIER_WIDGET_FRAME_METRICS.cardInsetPx, height: 1 };
const passiveBodyStyle: HappierPortableStyle = { flexGrow: 1, minWidth: 0 };

/** A title's ink on a row and on a dense card. */
export const titleTone = <Item,>(anatomy: Readonly<{ titleQuiet?: boolean | ((item: Item) => boolean) }>, item: Item): 'secondary' | 'neutral' =>
  (typeof anatomy.titleQuiet === 'function' ? anatomy.titleQuiet(item) : anatomy.titleQuiet === true) ? 'secondary' : 'neutral';

/** A card that is its picture: the band alone has an edge, and the name and one line of facts stand under it on the page. */
function PictureCard<Item>(props: Readonly<{ item: Item; anatomy: CollectionAnatomy<Item>; previewHeight: number; minHeight?: number }>): ReactElement {
  const { item, anatomy } = props;
  const { palette } = useCardColors();
  const actionsCorner = useContext(HappierCardActionsCornerContext);
  const testID = anatomy.testID?.(item);
  const about = anatomy.card?.description?.(item) ?? anatomy.where?.(item);
  return <View {...(testID === undefined ? {} : { testID: `${testID}:chrome` })}
    style={[pictureCardStyle, { paddingTop: props.previewHeight + 2 + PICTURE.gap }, props.minHeight === undefined ? null : { minHeight: props.minHeight }]}>
    <View pointerEvents="none" style={[pictureEdgeStyle, { height: props.previewHeight + 2, borderColor: palette.sheetBorder }]} />
    <View pointerEvents="none" style={{ paddingEnd: actionsCorner?.height ?? 0 }}>
      <HappierText variant="body" emphasis="medium" tone={titleTone(anatomy, item)} numberOfLines={1} accessibilityRole="header" style={shrinkStyle}>{anatomy.title(item)}</HappierText>
    </View>
    {present(about) ? <Passive><Slot value={about} /></Passive> : null}
  </View>;
}
const pictureCardStyle: HappierPortableStyle = { paddingHorizontal: PICTURE.inset, minWidth: 0, pointerEvents: HAPPIER_ROW_CONTENT_POINTER_EVENTS };
const pictureEdgeStyle: HappierPortableStyle = { position: 'absolute', left: 0, right: 0, top: 0, borderWidth: 1, borderRadius: RADIUS - 1 };

/**
 * A dense Board's card: its title with the time at the end, and one quiet line of what is going on beneath.
 * A card with a control of its own has that at the title's end, and its time at the end of the line beneath.
 */
function DenseBoardCard<Item>(props: Readonly<{ item: Item; anatomy: CollectionAnatomy<Item>; selected: boolean; minHeight?: number }>): ReactElement {
  const { item, anatomy } = props;
  const { palette, theme } = useCardColors();
  const text = useCardText();
  const hovered = useHappierListRowHovered();
  const actionsCorner = useContext(HappierCardActionsCornerContext);
  const mark = anatomy.glyph(item);
  const actionsAtRest = useCardActionsAlwaysDrawn() && actionsCorner !== null;
  const age = (anatomy.card?.age ?? anatomy.age)?.(item);
  const headerRight = anatomy.card?.headerRight?.(item);
  const ownControl = present(headerRight);
  const facts = anatomy.card?.facts?.(item) ?? anatomy.description?.(item);
  const footer = anatomy.card?.footer?.render(item);
  const testID = anatomy.testID?.(item);
  const choice = anatomy.card?.choice?.(item) ?? null;
  const chosen = choice?.chosen === true;
  const checkAtRest = choice?.atRest === true;
  const onHovered = choice?.onHovered;
  const renderHelp = useOptionalPluginUiPresentationHost()?.renderPassiveControlTooltip;
  useEffect(() => { if (hovered) onHovered?.(); }, [hovered, onHovered]);
  const cardRef = useRef<View>(null);
  const help = hovered ? anatomy.card?.help?.(item) : undefined;
  const edgeColor = (anatomy.needsYou?.(item) ?? null) === null ? palette.sheetBorder
    : softenHappierWorkColor(theme.colors.attention, 0.55, palette.sheet) ?? palette.sheetBorder;
  const native = Platform.OS !== 'web';
  const title = <HappierText variant="body" emphasis="medium" tone={titleTone(anatomy, item)} numberOfLines={2} accessibilityRole="header"
    style={native ? undefined : denseNameStyle}>{anatomy.title(item)}</HappierText>;
  const card = <View ref={cardRef} {...(testID === undefined ? {} : { testID: `${testID}:chrome` })}
    style={[denseCardStyle, { backgroundColor: chosen ? palette.navigationSelected : hovered ? palette.navigationHover : palette.sheet, borderColor: edgeColor },
      props.minHeight === undefined ? null : { minHeight: props.minHeight }]}>
    <View pointerEvents={native ? HAPPIER_ROW_CONTENT_POINTER_EVENTS : undefined} style={[denseTitleStyle, actionsAtRest ? { paddingEnd: actionsCorner?.height } : checkAtRest && !ownControl ? { paddingEnd: 28 } : null]}>
      {present(mark) ? <View style={[boardMarkStyle, { height: text.description }]}>{mark}</View> : null}
      {native ? <View pointerEvents="none" style={denseNameStyle}>{title}</View> : title}
      {ownControl && choice !== null && (checkAtRest || chosen || hovered) ? <View style={checkAtRest ? denseCheckRoomAtRestStyle : denseCheckRoomStyle} /> : null}
      {!present(age) || ownControl ? null : <View style={[boardMarkStyle, { height: text.description }, choice !== null && !checkAtRest && (chosen || hovered) ? { opacity: 0 } : null]}>
        {actionsCorner === null ? <Slot value={age} /> : <ListItemTrailingValue><Slot value={age} /></ListItemTrailingValue>}
      </View>}
      {ownControl ? <View pointerEvents="box-none" style={[boardMarkStyle, { height: text.description, marginEnd: -6 }]}>{headerRight}</View> : null}
    </View>
    {!present(facts) && !(ownControl && present(age)) ? null : <View style={denseFactsStyle}>
      {typeof facts === 'string' ? <HappierText variant="meta" tone="secondary" numberOfLines={2} style={shrinkStyle}>{facts}</HappierText> : facts}
      {ownControl && present(age) ? <View style={titleLineEndStyle}><Slot value={age} /></View> : null}
    </View>}
    {!present(footer) ? null : <View style={denseFooterStyle}>{footer}</View>}
    {choice === null ? null : <View style={ownControl ? [denseCheckStyle, { right: checkAtRest ? 42 : 32 }] : denseCheckStyle}><ListItemOverlayActions held={chosen || checkAtRest} precisePointer>{choice.check}</ListItemOverlayActions></View>}
    {help === undefined ? null : renderHelp?.({ anchorRef: cardRef, label: help, activationKey: 'hovered', hovered })}
    {props.selected || chosen ? <View pointerEvents="none" style={[ringStyle, { borderRadius: DENSE.cardRadius + 1, borderColor: theme.colors.text, borderWidth: 1.5 }]} /> : null}
  </View>;
  if (anatomy.card?.stacked?.(item) !== true) return card;
  // The edges of the cards beneath it.
  const edge = [denseStackEdgeStyle, { backgroundColor: palette.sheet, borderColor: palette.sheetBorder }];
  return <View pointerEvents={native ? HAPPIER_ROW_CONTENT_POINTER_EVENTS : undefined} style={{ marginBottom: 9 }}>
    <View pointerEvents="none" style={[edge, { left: 4, right: 4, bottom: -7 }]} />
    <View pointerEvents="none" style={[edge, { left: 2, right: 2, bottom: -4 }]} />
    {card}
  </View>;
}
const denseStackEdgeStyle: HappierPortableStyle = { position: 'absolute', height: 20, borderWidth: 1, borderRadius: DENSE.cardRadius };
const denseCardStyle: HappierPortableStyle = { borderWidth: 1, borderRadius: DENSE.cardRadius, paddingHorizontal: DENSE.cardInsetX,
  paddingTop: DENSE.cardInsetTop, paddingBottom: DENSE.cardInsetBottom, gap: DENSE.factsGap, pointerEvents: HAPPIER_ROW_CONTENT_POINTER_EVENTS };
const denseFooterStyle: HappierPortableStyle = { flexDirection: 'row', paddingTop: 3, pointerEvents: HAPPIER_ROW_CONTENT_POINTER_EVENTS };
/** A column's name with its mark and count, about: only decides how narrow an empty column may get. */
const emptyColumnNameWidth = (title: string) => 84 + 7 * title.length;
/** A name wraps between its words; one word too long for the card ends in "…". */
const denseNameStyle: HappierPortableStyle = { flex: 1, minWidth: 0, ...(Platform.OS === 'web' ? { overflowWrap: 'normal', textOverflow: 'ellipsis' } as object : {}) };
const denseCheckStyle: HappierPortableStyle = { position: 'absolute', top: 7, right: 7 };
/** The name makes room for the check that stands before a card's own control. */
const denseCheckRoomStyle: HappierPortableStyle = { width: 18 };
const denseCheckRoomAtRestStyle: HappierPortableStyle = { width: 26 };
const denseItemStyle: HappierPortableStyle = { paddingHorizontal: DENSE.columnInsetX, paddingBottom: DENSE.cardGap };
const densePagedStyle: HappierPortableStyle = { flex: 1, minHeight: 0, marginHorizontal: -DENSE.columnInsetX };
const denseAboveStyle: HappierPortableStyle = { paddingHorizontal: DENSE.columnInsetX };
const denseTitleStyle: HappierPortableStyle = { flexDirection: 'row', alignItems: 'flex-start', gap: DENSE.markGap };
const denseFactsStyle: HappierPortableStyle = { flexDirection: 'row', alignItems: 'center', gap: 7, minWidth: 0 };

function BoardCardRow<Item>(props: Readonly<{
  item: Item;
  anatomy: CollectionAnatomy<Item>;
  selected: boolean;
  flat?: 'divided' | 'last';
  /** A stacked Board's own card inset, from its content's side to the page column's edge. */
  edge?: number;
  useRowActions?: CollectionProps<Item>['useRowActions'];
  useRowItem?: CollectionProps<Item>['useRowItem'];
}>): ReactElement {
  const host = useOptionalPluginUiPresentationHost();
  const card = useCardLayout();
  const cardText = useCardText();
  const { anatomy } = props;
  const dense = anatomy.card?.dense === true;
  const item = props.useRowItem?.(props.item) ?? props.item;
  const actions = props.useRowActions?.(item) ?? {};
  const selection = useContext(ListItemSelectionContext);
  // Row actions are the card's own corner control, not a sibling beside the card: they sit at the title line's
  // end inside the card's body (its top and side insets), revealed like a grid card's. The title stands on the
  // card's top inset (the frame centres its controls on that line), so the corner's box centres there too.
  const hasRowActions = ((actions.secondaryActions !== undefined && actions.secondaryActions.length > 0)
    || (selection !== null && listItemOffersSelect(selection))
    || (host?.renderDestinationRow !== undefined && anatomy.destination?.(item) != null));
  const actionsCorner = useMemo(() => hasRowActions ? {
    top: (dense ? DENSE.cardInsetTop : card.padding + card.boardItemStyle.paddingVertical) - (CARD.markSize - (dense ? cardText.description : cardText.title)) / 2,
    end: dense ? DENSE.cardInsetX + DENSE.columnInsetX : card.padding + card.boardItemStyle.paddingHorizontal,
    height: CARD.markSize,
  } : null, [card.padding, card.boardItemStyle.paddingHorizontal, card.boardItemStyle.paddingVertical, cardText.description, cardText.title, dense, hasRowActions]);
  const row: ReactElement<ItemProps> = <List.Item
    {...actions} density="compact" showDivider={false} accessoryOutsidePressable contentBesidePressable
    accessibilityLabel={anatomy.accessibilityLabel(item)}
    accessibilityHint={anatomy.accessibilityHint?.(item)}
    testID={anatomy.testID?.(item)} style={dense ? denseItemStyle : props.edge === undefined ? card.boardItemStyle : { ...card.boardItemStyle, paddingHorizontal: props.edge }}
  >{dense ? <DenseBoardCard item={item} anatomy={anatomy} selected={props.selected} />
    : <BoardCard item={item} anatomy={anatomy} selected={props.selected} board flat={props.flat} />}</List.Item>;
  const composed = <HappierCardActionsCornerContext.Provider value={actionsCorner}>{renderCollectionItemDestination(host, anatomy, item, row)}</HappierCardActionsCornerContext.Provider>;
  const above = dense ? anatomy.card?.above?.(item) : null;
  return <>{present(above) ? <View style={denseAboveStyle}>{above}</View> : null}{composed}</>;
}

function BoardColumn<Item>(props: Readonly<{
  section: HappierCollectionSection<Item>;
  selection?: CollectionProps<Item>['selection'];
  useRowActions?: CollectionProps<Item>['useRowActions'];
  useRowItem?: CollectionProps<Item>['useRowItem'];
  tabStopKey: string | null;
  eligibleKeys: readonly string[];
  columnKey: string;
  model: HappierCollectionModel<Item>;
  anatomy: CollectionAnatomy<Item>;
  label: string;
  selectedKey: HappierCollectionKey | null;
  focusRequest: Readonly<{ key: string }> | undefined;
  onFocusedKeyChange: (key: HappierCollectionKey, viewport?: HappierCollectionViewport) => void;
  style: HappierStyleProp;
  showHeader: boolean;
  pageScroll?: boolean;
  /** The page goes on right below this Board, so its columns keep no room under their last card. */
  inPage?: boolean;
  /** Groups under one another: the header names what the group shares beside its title ("Tomorrow  Wed, Dec 3"). */
  stacked?: 'cards' | 'flat';
  /** From a stacked Board's content to the page column's own edge, where its cards stand. */
  edge?: number;
  /** Present only when this column shares its containing page's physical scroller. */
  pageWidth?: number | null;
  testID?: string;
}>): ReactElement {
  const { section, model, anatomy, selectedKey, pageWidth } = props;
  const card = useCardLayout();
  const text = useCardText();
  const { textScale } = useHappierUiAccessibility();
  // List measures the actual card on mount. Its initial placement uses the card's text bands, insets and borders.
  const frame = HAPPIER_WIDGET_FRAME_METRICS;
  const dense = anatomy.card?.dense === true;
  const rowHeight = dense ? DENSE.cardGap + 2 + DENSE.cardInsetTop + DENSE.cardInsetBottom + 2 * text.description + DENSE.factsGap + text.meta : 2 * (card.boardCardInsetY + frame.cardInsetPx + 1) + 2 * text.title
    + (anatomy.description === undefined && anatomy.card?.description === undefined ? 0 : frame.cardDescriptionGapPx + 2 * text.description)
    + (anatomy.card?.body?.heightAtNormalText ?? 0) * textScale
    + (anatomy.byline === undefined && anatomy.where === undefined && anatomy.reason === undefined && anatomy.signal === undefined
      && anatomy.agent === undefined && anatomy.age === undefined && anatomy.card?.facts === undefined && anatomy.card?.footer === undefined
      ? 0 : frame.cardFactsGapPx + Math.max(text.meta, (anatomy.card?.footer?.heightAtNormalText ?? 0) * textScale));
  const pageVirtualization = useMemo(() => pageWidth === undefined ? undefined : {
    rowHeight: () => rowHeight, defaultRowHeight: rowHeight, headerHeight: 0, width: pageWidth,
  }, [pageWidth, rowHeight]);
  const keyOf = model.keyOf;
  const open = model.actions.open;
  const single = props.selection?.single;
  const choose = useCallback((key: string) => {
    if (single !== undefined && key !== single.value) single.onValueChange(key);
  }, [single?.value, single?.onValueChange]);
  const { viewport, scrollRequest } = useHappierCollectionViewport(model, 'board', props.columnKey);
  const observeFocus = useCallback((key: string) => props.onFocusedKeyChange(key, viewport), [props.onFocusedKeyChange, viewport]);
  const selected = selectedKey !== null && section.items.some((item) => keyOf(item) === selectedKey) ? selectedKey : null;
  const flat = props.stacked === 'flat';
  const lastItem = section.items[section.items.length - 1];
  const lastKey = flat && lastItem !== undefined ? keyOf(lastItem) : null;
  const renderItem = useCallback((item: Item) => <BoardCardRow item={item} anatomy={anatomy}
    selected={keyOf(item) === selected} {...(flat ? { flat: keyOf(item) === lastKey ? 'last' as const : 'divided' as const } : {})} {...(props.edge === undefined ? {} : { edge: props.edge })} useRowActions={props.useRowActions} useRowItem={props.useRowItem} />, [anatomy, flat, props.edge, keyOf, lastKey, props.useRowActions, props.useRowItem, selected]);
  const control = useMemo<ListCollectionControl>(() => ({
    ownsSelectionRows: true,
    hideChrome: true,
    ...(single === undefined ? {} : { collectionRole: 'group' as const }),
    pageScroll: props.pageScroll,
    pageVirtualization,
    scroll: { offsetRef: viewport.offsetRef, request: scrollRequest },
    focus: { key: model.focusKey, tabStopKey: props.tabStopKey, request: model.focusRequest,
      onRequestHandled: model.actions.consumeFocusRequest,
      onKey: (key, from, event) => model.actions.navigate({ key, from, event, presentation: 'board',
        store: props.selection?.multiple?.store, eligibleKeys: props.eligibleKeys,
        ...(single === undefined ? {} : { onValueChange: choose }) }) },
  }), [choose, model, pageVirtualization, props.eligibleKeys, props.pageScroll, props.selection?.multiple?.store, props.tabStopKey, scrollRequest, single === undefined, viewport]);
  const group = section.group;
  const content = <>
      {!props.showHeader || group === null || group.title === '' ? null : (
        props.stacked ? <View style={[card.stackedHeaderStyle, { paddingHorizontal: STACKED_HEADER_INSET + (flat ? HAPPIER_WIDGET_FRAME_METRICS.cardInsetPx : props.edge ?? card.boardCardInsetX) }]}>
          <HappierText variant="label" tone="secondary" numberOfLines={1} style={shortenStyle}>{group.title}</HappierText>
          {/* What the group shares says more than its tally ("Next week  Thu, Dec 10"); a group without it says its own count, or else its items. */}
          {group.description === undefined
            ? <HappierText variant="label" tone={HAPPIER_WORK_STATUS_SEMANTIC_TONE[group.tone ?? 'neutral'] === 'neutral' ? 'muted' : HAPPIER_WORK_STATUS_SEMANTIC_TONE[group.tone ?? 'neutral']}
              tabularNumbers>{String(group.count ?? section.items.length)}</HappierText>
            : <HappierText variant="meta" tone="secondary" numberOfLines={1} style={shortenStyle}>{group.description}</HappierText>}
        </View> : <View style={dense ? denseHeaderStyle : card.columnHeaderStyle}>
          <View style={dense ? denseHeaderLineStyle : card.lineStyle}>
            {group.mark ?? null}
            <HappierText variant={dense ? 'body' : 'label'} {...(dense ? { numberOfLines: 1 } : {})}
              tone={section.items.length > 0 || present(group.lead) ? HAPPIER_WORK_STATUS_SEMANTIC_TONE[group.tone ?? 'neutral'] : dense ? 'secondary' : HAPPIER_WORK_STATUS_SEMANTIC_TONE.neutral}
              style={[dense && section.items.length === 0 && !present(group.lead) ? null : titleStyle, { flexShrink: 1 }]}>{group.title}</HappierText>
            <HappierText variant={dense ? 'body' : 'meta'} tone={dense ? 'secondary' : 'muted'} tabularNumbers>{String(group.count ?? section.items.length)}</HappierText>
            {!dense || group.description === undefined ? null : <HappierText variant="body" tone="secondary" numberOfLines={1} style={{ flexShrink: 1 }}>{group.description}</HappierText>}
          </View>
          {dense || group.description === undefined ? null : (
            <HappierText variant="meta" tone="muted" numberOfLines={2}>{group.description}</HappierText>
          )}
        </View>
      )}
      {/* An empty column says so by its header's count ("Needs you 0"); only a dense Board's caller adds a line. */}
      {dense && section.items.length === 0 && group?.emptyStatement !== undefined && !present(group.lead) ? <HappierText variant="body" tone="secondary"
        style={denseEmptyStyle}>{group.emptyStatement}</HappierText> : null}
      {dense && group !== null && present(group.lead) ? <View style={denseLeadStyle}>{group.lead}</View> : null}
      <View style={props.pageScroll ? undefined : fillStyle}>
        <ListCollectionControlContext.Provider value={control}>
          <List<Item>
            accessibilityLabel={props.label}
            accessibilityPattern="grid"
            density="compact"
            contentContainerStyle={props.stacked ? undefined : dense ? props.pageScroll || props.inPage ? densePageListContentStyle : denseListContentStyle : card.boardListContentStyle}
            items={section.items}
            keyForItem={keyOf}
            renderItem={renderItem}
            selection={single === undefined ? {
              isItemActivatable: props.selection?.isItemActivatable,
              multiple: props.selection?.multiple,
              selectedKey: selected,
              onSelectedKeyChange: open,
              onFocusedKeyChange: observeFocus,
              ...(props.focusRequest === undefined ? {} : { focusRequest: props.focusRequest }),
            } : { single, isItemActivatable: props.selection?.isItemActivatable, onFocusedKeyChange: observeFocus }}
          />
        </ListCollectionControlContext.Provider>
      </View>
    </>;
  return <View style={props.style} testID={props.testID}>
    {group?.membership?.kind === 'assignable'
      ? <DropTarget {...group.membership.target} style={fillStyle}>{content}</DropTarget>
      : content}
  </View>;
}

/** Shares a Board's width by weight; no column gets narrower than its least, and without room for that the Board scrolls. */
function shareBoardWidth(available: number, columns: readonly Readonly<{ min: number; weight: number }>[]): readonly number[] {
  const fixed = new Set<number>();
  for (;;) {
    const room = available - [...fixed].reduce((sum, index) => sum + columns[index]!.min, 0);
    const weights = columns.reduce((sum, column, index) => fixed.has(index) ? sum : sum + column.weight, 0);
    const widths = columns.map((column, index) => fixed.has(index) ? column.min : room * column.weight / weights);
    const short = widths.findIndex((width, index) => !fixed.has(index) && width < columns[index]!.min);
    if (short < 0) return widths;
    fixed.add(short);
  }
}

function CollectionBoard<Item>(props: CollectionCardsProps<Item>): ReactElement {
  const { model } = props;
  const card = useCardLayout();
  const { theme, palette } = useCardColors();
  const translate = usePluginTranslation();
  const { textScale, reducedMotion } = useHappierUiAccessibility();
  const sections = model.sections;
  const narrow = props.boardLayout === undefined && props.narrow;
  const flat = props.boardLayout === 'stackedFlat';
  const stacked = flat || props.boardLayout === 'stacked';
  const boardViewport = model.viewport('board');
  // A Board that scrolls itself stands its cards on the edge its own search and filters stand on; one in a page keeps the page's.
  const stackedEdge = flat ? 0 : props.pageScroll ? undefined : card.gap - (GUTTER - card.boardCardInsetX) - HAPPIER_PAGE_METRICS.cardFocusEdgePx;
  const stackedScroll = useRef<ScrollView | null>(null);
  const horizontalScroll = useRef<ScrollView | null>(null);
  // A caller's narrowest card sets the track (the card plus its insets); otherwise the compact track.
  const dense = props.anatomy.card?.dense === true;
  const minColumn = dense ? DENSE.columnMinWidth * textScale : props.minCardWidth === undefined ? CARD.boardColumnMinWidth * textScale
    : props.minCardWidth * textScale + 2 * card.boardCardInsetX;
  // Empty and populated buckets keep the same track, so arrivals never resize their neighbours, unless the Board asked
  // for narrow empty columns: then all its groups fit beside each other.
  const emptyNarrow = dense && props.anatomy.card?.emptyNarrow === true;
  const availableWidth = props.width === null ? null : Math.max(0, props.width - 2 * (GUTTER - card.boardCardInsetX));
  const tracks = sections.map((section, index) => emptyNarrow
    ? section.items.length > 0 ? { min: DENSE.sharedColumnMinWidth * textScale, weight: 1 }
      : { min: Math.max(DENSE.emptyColumnMinWidth, emptyColumnNameWidth(section.group?.title ?? '')) * textScale, weight: DENSE.emptyColumnWeight }
    : dense && index === 0 ? { min: DENSE.firstColumnMinWidth * textScale, weight: DENSE.firstColumnWeight } : { min: minColumn, weight: 1 });
  const fits = availableWidth === null || tracks.reduce((sum, track) => sum + track.min, 0) <= availableWidth;
  const columnWidths = availableWidth === null ? null : shareBoardWidth(availableWidth, tracks);
  useLayoutEffect(() => {
    if (!fits && !narrow && !stacked) horizontalScroll.current?.scrollTo({ x: boardViewport.horizontalOffsetRef.current, animated: false });
    if (!props.pageScroll) stackedScroll.current?.scrollTo({ y: boardViewport.offsetRef.current, animated: false });
  }, [boardViewport, fits, narrow, props.pageScroll, stacked]);
  const columnKeys = useMemo(() => sections.map((section, index) => section.group?.key ?? `collection-${index}`), [sections]);
  const page = model.boardColumnKey;
  // A reader's explicit choice wins even when that column is empty. Until
  // they choose, land where the rows are, including after the first load.
  const pageKey = page !== null && columnKeys.includes(page) ? page
    : columnKeys[sections.findIndex(section => section.items.length > 0)] ?? columnKeys[0] ?? null;
  const focusRequest = props.focusRequest ?? model.focusRequest;
  // A board that does not fit scrolls sideways to show one whole column, edge and focus ring included; the
  // nearest edge moves, and a column already on screen stays put.
  const revealColumn = (column: number) => {
    if (fits || narrow || stacked || column < 0 || columnWidths === null || props.width === null) return;
    const edge = GUTTER - card.boardCardInsetX;
    const start = columnWidths.slice(0, column).reduce((sum, width) => sum + width, edge);
    const end = start + columnWidths[column]!;
    const offset = boardViewport.horizontalOffsetRef.current;
    const next = start - edge < offset ? Math.max(0, start - edge)
      : end + edge > offset + props.width ? end + edge - props.width : offset;
    if (next === offset) return;
    boardViewport.horizontalOffsetRef.current = next;
    horizontalScroll.current?.scrollTo({ x: next, animated: !reducedMotion });
  };
  // The open card stays on screen when its detail narrows the board (the host's pane opens beside it): its column
  // comes into view once per open or width change, never on data refresh.
  const openColumn = props.selectedKey === null ? -1
    : sections.findIndex(section => section.items.some(item => model.keyOf(item) === props.selectedKey));
  useEffect(() => {
    revealColumn(openColumn);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openColumn, fits, columnWidths?.[openColumn], props.width]);
  useEffect(() => {
    if (focusRequest === null) return;
    const column = sections.findIndex(section => section.items.some(item => model.keyOf(item) === focusRequest.key));
    const key = columnKeys[column];
    if (key !== undefined) model.actions.showColumn(key);
    // Keyboard focus moving across columns brings the focused card's column into view.
    revealColumn(column);
    // A request moves the page once; refreshing data must not undo a reader's pager choice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRequest]);

  const eligibleKeySet = useMemo(() => (narrow ? new Set(props.eligibleKeys) : null), [narrow, props.eligibleKeys]);
  if (model.keys.length === 0 && props.empty !== undefined) return <View style={fillStyle}>{props.empty}</View>;

  const resolveNarrowTabStopKey = (section: HappierCollectionSection<Item>, columnKey: string): HappierCollectionKey | null => {
    const anchor = model.viewport('board', columnKey).anchorRef.current;
    let firstEligible: HappierCollectionKey | null = null;
    for (let i = 0; i < section.items.length; i += 1) {
      const key = model.keyOf(section.items[i]!);
      if (key === props.tabStopKey) return props.tabStopKey;
      if (eligibleKeySet?.has(key)) {
        if (key === anchor) return key;
        if (firstEligible === null) firstEligible = key;
      }
    }
    return firstEligible;
  };
  const columnFor = (section: HappierCollectionSection<Item>, index: number, style: HappierStyleProp, showHeader: boolean) => {
    const columnKey = columnKeys[index]!;
    return (
      <BoardColumn
        key={columnKey}
        section={section}
        columnKey={columnKey}
        model={model}
        anatomy={props.anatomy}
        label={section.group?.title || props.accessibilityLabel}
        selectedKey={props.selectedKey}
        focusRequest={focusRequest !== null && section.items.some(item => model.keyOf(item) === focusRequest.key) ? focusRequest : undefined}
        selection={props.selection}
        useRowActions={props.useRowActions}
        useRowItem={props.useRowItem}
        eligibleKeys={props.eligibleKeys}
        tabStopKey={narrow ? resolveNarrowTabStopKey(section, columnKey) : props.tabStopKey}
        onFocusedKeyChange={props.onFocusedKeyChange}
        style={style}
        showHeader={showHeader}
        pageScroll={stacked}
        inPage={props.pageScroll}
        {...(stacked ? { stacked: flat ? 'flat' as const : 'cards' as const, ...(stackedEdge === undefined ? {} : { edge: stackedEdge }) } : {})}
        pageWidth={stacked && props.pageScroll ? availableWidth : undefined}
        {...(props.testID === undefined ? {} : { testID: `${props.testID}:column:${columnKey}` })}
      />
    );
  };

  if (stacked) return <ScrollView ref={stackedScroll} scrollEnabled={!props.pageScroll} style={props.pageScroll ? undefined : fillStyle} contentContainerStyle={{ gap: card.gap,
    paddingVertical: card.padding, paddingHorizontal: flat ? GUTTER - HAPPIER_WIDGET_FRAME_METRICS.cardInsetPx : GUTTER - card.boardCardInsetX }}
    scrollEventThrottle={16} onScroll={props.pageScroll ? undefined : event => { boardViewport.offsetRef.current = event.nativeEvent.contentOffset.y; }}>
    {sections.map((section, index) => columnFor(section, index, {}, true))}
  </ScrollView>;

  // Keep the active column mounted when the host companion changes the available width.
  // A phone pages the columns: one column at a time, chosen by name and count.
  const index = pageKey === null ? -1 : columnKeys.indexOf(pageKey);
  const section = index < 0 ? undefined : sections[index];
  const scrollsSideways = !narrow && !fits;
  const columns = narrow
    ? (section === undefined ? [] : [columnFor(section, index, dense ? densePagedStyle : fillStyle, sections.length < 2)])
    : sections.map((candidate, candidateIndex) => columnFor(candidate, candidateIndex, [
      columnWidths === null ? { flex: 1, minWidth: 0 } : { width: columnWidths[candidateIndex]!, flexShrink: 0 },
      dense && candidateIndex > 0 ? { borderLeftWidth: 1, borderLeftColor: palette.rowDivider } : null,
    ], true));
  return (
    <View style={fillStyle}>
      {narrow && sections.length >= 2 ? (
        <View style={card.pagerStyle}>
          <HappierSegmentedChoice
            accessibilityLabel={translate('happier.plugin-ui.collection.board.columns', 'Columns')}
            scrollable
            segments={sections.map((candidate, candidateIndex) => ({
              key: columnKeys[candidateIndex]!,
              label: `${candidate.group?.title ?? ''} ${candidate.group?.count ?? candidate.items.length}`,
              selected: candidateIndex === index,
              disabled: false,
            }))}
            onSelect={(next) => { const key = columnKeys[next]; if (key !== undefined) model.actions.showColumn(key); }}
            colors={{
              // A dense Board's columns are plain pills, as its filters are; a second track under those would read as one more view switch.
              ...(dense ? { track: 'transparent', thumb: theme.colors.control } : {
                track: palette.segmentTrack,
                thumb: palette.segmentThumb,
                thumbLift: palette.segmentThumbLift,
              }),
              label: theme.colors.secondaryText,
              activeLabel: dense ? resolveHappierToneTextColor(theme, HAPPIER_WORK_STATUS_SEMANTIC_TONE[section?.group?.tone ?? 'neutral']) : theme.colors.text,
              focusRing: theme.colors.focus,
            }}
            {...(props.testID === undefined ? {} : { testID: `${props.testID}:pager` })}
          />
        </View>
      ) : null}
      {/* Columns that fit stand in it as in a plain View: nothing is cut at its edge, and on the web, where a switched
          off scroller takes every touch, a finger still scrolls the page through it. */}
      <ScrollView ref={horizontalScroll} horizontal scrollEnabled={scrollsSideways || Platform.OS === 'web'} style={scrollsSideways ? fillStyle : boardFitStyle}
        contentContainerStyle={narrow ? fillStyle : fits ? card.boardRowStyle : card.boardRowScrollStyle}
        scrollEventThrottle={16}
        onScroll={scrollsSideways ? event => { boardViewport.horizontalOffsetRef.current = event.nativeEvent.contentOffset.x; } : undefined}>
        {columns}
      </ScrollView>
    </View>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Grid
// ---------------------------------------------------------------------------------------------------------------

type GridGeometry = Readonly<{
  /**
   * A card with no description and no footer content is a compact tile (R-APP-14): mark and title on one
   * row, its `where` quiet on that row's end, one row's height plus the card padding.
   */
  compact: boolean;
  columns: number;
  cardWidth: number;
  cardHeight: number;
  /** One card per row: no row peers to align with, so the card follows its content (no reserved bands). */
  fitContent?: boolean;
  /** One row that pages sideways (`narrowGrid: 'page'`): the cards keep their own width. */
  paged?: boolean;
  /** Zero when the anatomy draws no preview band. */
  previewHeight: number;
  /** A narrow preview card's name takes two lines; every card keeps their room, so a row stays one height. */
  titleLines?: 2;
}>;

/** Which of a card's optional slots this grid keeps: those at least one of its cards fills (every card keeps them). */
type GridSlots = Readonly<{ description: boolean; facts: boolean; body: boolean; headerRight: boolean; preview: boolean;
  /** The card's own footer control's height at normal text (`card.footer`), or 0. */
  footer: number;
  /** The mark stands on the title's line (`card.markBesideTitle`): no identity row above the title. */
  markBesideTitle: boolean;
  /** A preview card's `where` line under its title: kept only when a card says where it came from. */
  place: boolean }>;

function present(value: ReactNode): boolean {
  return value !== null && value !== undefined && value !== false;
}

function hasDescription(value: string | null | undefined): value is string {
  return value !== null && value !== undefined && value !== '';
}

function useGridSlots<Item>(model: HappierCollectionModel<Item>, anatomy: CollectionAnatomy<Item>): GridSlots {
  return useMemo(() => {
    const items = model.sections.flatMap((section) => section.items);
    if (items.length === 0) {
      // Nothing to read yet (loading): hold the anatomy's declared shape, so the skeleton matches what arrives.
      return {
        description: anatomy.description !== undefined || anatomy.card?.description !== undefined,
        facts: anatomy.card?.facts !== undefined || anatomy.where !== undefined || anatomy.age !== undefined,
        body: anatomy.card?.body !== undefined,
        headerRight: anatomy.card?.headerRight !== undefined || anatomy.card?.marks !== undefined
          || anatomy.reason !== undefined || anatomy.action !== undefined,
        preview: anatomy.preview !== undefined,
        place: anatomy.where !== undefined || anatomy.byline !== undefined,
        footer: anatomy.card?.footer?.heightAtNormalText ?? 0,
        markBesideTitle: anatomy.card?.markBesideTitle === true,
      };
    }
    return readGridSlots(items, anatomy);
  }, [anatomy, model.sections]);
}

/** Optional content determines each track's minimum; bodies and text can grow beyond it. */
function readGridSlots<Item>(items: readonly Item[], anatomy: CollectionAnatomy<Item>): GridSlots {
  let description = anatomy.card?.description !== undefined;
  let facts = false;
  let headerRight = false;
  let place = false;
  for (const item of items) {
    if (!place && (present(anatomy.where?.(item)) || present(anatomy.byline?.(item)))) place = true;
    if (!description && hasDescription(anatomy.description?.(item))) description = true;
    if (!facts && (present(anatomy.card?.facts?.(item)) || present(anatomy.where?.(item)) || present(anatomy.byline?.(item)) || present(anatomy.age?.(item)) || present(anatomy.agent?.(item)) || present(anatomy.signal?.(item)))) facts = true;
    if (!headerRight && (present(anatomy.card?.headerRight?.(item)) || (anatomy.card?.marks?.(item).length ?? 0) > 0
      || present(anatomy.reason?.(item)) || present(anatomy.action?.(item)))) headerRight = true;
  }
  return { description, facts: facts || anatomy.card?.footer !== undefined, headerRight, body: anatomy.card?.body !== undefined,
    preview: anatomy.preview !== undefined, place, footer: anatomy.card?.footer?.heightAtNormalText ?? 0,
    markBesideTitle: anatomy.card?.markBesideTitle === true };
}

/**
 * The grid's card geometry for a set of bands. Exact per text size, never measured per card. The grid's
 * columns come from its whole-grid bands; each shelf sizes its cards from its own (a shelf where no card
 * has a description or a footer drops that band), so heights stay equal within a shelf.
 */
function useGridGeometryResolver(width: number | null, minCardWidth: number, contentHeightAtNormalText: number | null,
  previewAspectRatio?: number, dense = false, picture = false): (slots: GridSlots) => GridGeometry {
  const card = useCardLayout();
  const text = useCardText();
  const { textScale } = useHappierUiAccessibility();
  const gutter = useGridGutterPx();
  return useCallback((slots: GridSlots): GridGeometry => {
    const inner = Math.max(0, (width ?? 0) - 2 * gutter);
    const { columns, cardWidth } = resolveHappierCollectionGridGeometry({ width: inner, minCardWidth: minCardWidth * textScale, gap: CARD_GAP });
    if (dense) return { compact: false, columns, cardWidth, previewHeight: 0, fitContent: columns === 1,
      cardHeight: CARD.rowLayerEdge + 2 + DENSE.cardInsetTop + DENSE.cardInsetBottom + 2 * text.description + DENSE.factsGap + text.meta };
    const previewHeight = !slots.preview ? 0 : previewAspectRatio ? Math.round(cardWidth / previewAspectRatio)
      : Math.min(CARD.previewHeight, Math.round(cardWidth * CARD.previewHeight / (CARD.gridMinCardWidth * textScale)));
    // The arithmetic of what the one frame draws (WidgetFrame card): its border, insets, identity row and gaps.
    const F = HAPPIER_WIDGET_FRAME_METRICS;
    if (!slots.description && !slots.facts && !slots.body && !slots.headerRight && previewHeight === 0) {
      // One line: the frame centres the mark on the title's line, so the line is the title's.
      return { compact: true, columns, cardWidth, cardHeight: CARD.rowLayerEdge + 2 + 2 * card.padding + text.title,
        previewHeight };
    }
    if (previewHeight > 0 && picture) {
      return { compact: false, columns, cardWidth, previewHeight, fitContent: columns === 1,
        cardHeight: CARD.rowLayerEdge + 2 + previewHeight + PICTURE.gap + text.description + text.meta };
    }
    if (previewHeight > 0) {
      // The band, the title beside the mark over its `where` line (reserved while any card has one), then the foot.
      const titleLines = columns > 1 && cardWidth < CARD.twoLineTitleBelow * textScale ? 2 : 1;
      const cardHeight = CARD.rowLayerEdge + 2 + previewHeight + card.padding + titleLines * text.title + (slots.place ? F.previewPlaceGapPx + text.meta : 0)
        + (slots.facts ? F.headerGapPx + text.meta + card.padding : card.padding);
      return { compact: false, columns, cardWidth, cardHeight, previewHeight, fitContent: columns === 1, ...(titleLines === 2 ? { titleLines } : {}) };
    }
    const content = contentHeightAtNormalText === null ? 0 : Math.ceil(contentHeightAtNormalText * textScale);
    // A face card's mark shares the title's line; a catalog card's stands on its own identity row above the title.
    const identity = slots.markBesideTitle ? Math.max(CARD.markSize, text.title) : CARD.markSize + F.cardTitleGapPx + text.title;
    // A footer control (Make my own) is taller than the facts' text: their shared line takes the control's height.
    const factsLine = Math.max(text.meta, Math.ceil(slots.footer * textScale));
    const cardHeight = CARD.rowLayerEdge + 2 + card.padding + identity + previewHeight
      + (slots.description ? F.cardDescriptionGapPx + 2 * text.description : 0)
      + (slots.body ? card.padding + content + F.bodyBottomInsetPx : 0)
      + (slots.facts ? (slots.body ? 0 : F.cardFactsGapPx) + factsLine + card.padding : slots.body ? 0 : card.padding);
    return { compact: false, columns, cardWidth, cardHeight, previewHeight,
      fitContent: columns === 1 };
  }, [card, contentHeightAtNormalText, dense, gutter, minCardWidth, picture, previewAspectRatio, text, textScale, width]);
}

const EMPTY_GRID_ROW_ACTIONS: Readonly<Record<string, never>> = Object.freeze({});

function GridCardView<Item>(props: Readonly<{
  item: Item;
  itemKey: string;
  anatomy: CollectionAnatomy<Item>;
  geometry: GridGeometry;
  selected: boolean;
  tabStop: boolean;
  onOpen: (key: string) => void;
  onFocus: (key: string) => void;
  onKey: (key: string, from: string, event: unknown) => boolean;
  /** The grid's card count (its grid row extent). Never the model: a new object on every render. */
  count: number;
  /**
   * This card's resolved selection facts. Never the caller's `selection` object, which a consumer may
   * rebuild on every render: a memoized card would then re-render with every one.
   */
  activatable: boolean;
  selectable: boolean;
  multipleStore: ListMultiSelectionStore | null;
  singleChoice: boolean;
  unavailableReason?: string | null;
  useRowActions?: CollectionProps<Item>['useRowActions'];
  useRowItem?: CollectionProps<Item>['useRowItem'];
  rowIndex: number;
  /** Remaining cells in this logical row, kept as layout space without reparenting keyed cards. */
  rowEndSpace: number;
  register: (key: string, target: HappierFocusable | null) => void;
  /** A windowed grid's content-sized card reports its drawn height, so the page window places the lines below it. */
  onHeight?: (key: string, height: number) => void;
}>): ReactElement {
  const host = useOptionalPluginUiPresentationHost();
  const cardLayout = useCardLayout();
  const cardText = useCardText();
  const { itemKey, anatomy, geometry } = props;
  const item = props.useRowItem?.(props.item) ?? props.item;
  const { palette } = useCardColors();
  const testID = anatomy.testID?.(item);
  const register = props.register;
  const onKey = props.onKey;
  const onFocus = props.onFocus;
  const multi = useListMultiSelectionRow(itemKey);
  const cardSelected = props.multipleStore !== null ? multi.isSelected : props.selected;
  const actions = props.useRowActions?.(item) ?? EMPTY_GRID_ROW_ACTIONS;
  const { activatable, selectable, singleChoice, onOpen, multipleStore, rowIndex, count, tabStop, unavailableReason } = props;
  // Row actions sit at the title line's end (the line reserves their width), not beside the card's body.
  // A host destination can add its own row actions (open in a new tab), so a destination card reserves the place too.
  const hasRowActions = ((actions.secondaryActions !== undefined && actions.secondaryActions.length > 0)
    || listItemOffersSelect({ activatable, multiSelectable: selectable })
    || (host?.renderDestinationRow !== undefined && anatomy.destination?.(item) != null));
  // Under a band there is no identity row: the corner centres on the title's own line instead.
  const picture = geometry.previewHeight > 0 && anatomy.card?.picture === true;
  const actionsTop = picture
    ? CARD.rowLayerEdge / 2 + geometry.previewHeight + 2 + PICTURE.gap - (CARD.markSize - cardText.description) / 2
    : geometry.previewHeight > 0
    ? geometry.previewHeight + cardLayout.padding - (CARD.markSize - cardText.title) / 2 : cardLayout.padding;
  const actionsCorner = useMemo(() => hasRowActions ? {
    top: actionsTop,
    end: picture ? 0 : cardLayout.padding, height: CARD.markSize,
  } : null, [actionsTop, cardLayout.padding, hasRowActions, picture]);
  const select = useCallback((event?: import('../presentation/portableTypes.js').HappierGestureResponderEvent): 'handled' | 'open' => {
    if (singleChoice) {
      onFocus(itemKey);
      onOpen(itemKey);
      return 'handled';
    }
    return activateListItem({ key: itemKey, event, store: multipleStore,
      focus: onFocus, open: onOpen });
  }, [itemKey, multipleStore, onFocus, onOpen, singleChoice]);
  const selectionContext = useMemo(() => ({
    itemKey, multiSelectable: selectable, selected: cardSelected,
    activatable, select, positionInSet: rowIndex + 1, setSize: count,
    roving: {
      isTabStop: tabStop,
      register: (target: HappierFocusable | null) => register(itemKey, target),
      onFocus: () => onFocus(itemKey),
      onKeyDown: (key: string, event: unknown) => onKey(key, itemKey, event),
    },
    accessibilityPattern: (singleChoice ? 'radiogroup' : 'grid') as 'radiogroup' | 'grid',
    unavailableReason,
    rowIndex,
    rowCount: count,
  }), [activatable, cardSelected, count, itemKey, onFocus, onKey, register, rowIndex, select, selectable, singleChoice, tabStop, unavailableReason]);
  // The open card stays in view while the grid re-flows around a pane opening beside it (a new column count moves
  // every card). Web hosts only: a native View has no `scrollIntoView`, and a card already in view does not move.
  const cardRef = useRef<View>(null);
  const selectedForReveal = props.selected;
  useEffect(() => {
    if (selectedForReveal) revealNearest(cardRef.current);
  }, [selectedForReveal, geometry.cardWidth]);
  const row: ReactElement<ItemProps> = (
    <List.Item {...actions} showDivider={false} density="compact" accessoryOutsidePressable contentBesidePressable
      accessibilityLabel={anatomy.accessibilityLabel(item)} accessibilityHint={anatomy.accessibilityHint?.(item)}
      // Sized by its content (the card's minHeight keeps a row's cards equal): a growing child of a wrapped grid row
      // takes the whole grid's height under React Native's Yoga errata, and every card stretched to it on iOS.
      testID={testID} style={GRID_CARD_ITEM_STYLE}
    >
      {anatomy.card?.dense ? <DenseBoardCard item={item} anatomy={anatomy} selected={false}
        minHeight={geometry.fitContent ? undefined : geometry.cardHeight - CARD.rowLayerEdge} />
        : picture ? <PictureCard item={item} anatomy={anatomy} previewHeight={geometry.previewHeight}
          {...(geometry.fitContent ? {} : { minHeight: geometry.cardHeight - CARD.rowLayerEdge })} />
        : <BoardCard item={item} anatomy={anatomy} selected={false} previewInset={geometry.previewHeight} titleLines={geometry.titleLines} fillsCell
          minHeight={geometry.fitContent ? undefined : geometry.cardHeight - CARD.rowLayerEdge} />}
    </List.Item>
  );
  const card = (
    <View
      ref={cardRef}
      style={[gridCardStyle, { width: geometry.cardWidth, marginEnd: props.rowEndSpace, ...(geometry.fitContent ? {} : { minHeight: geometry.cardHeight }) }]}
      testID={testID === undefined ? undefined : `${testID}:card`}
      {...(props.onHeight === undefined ? {} : { onLayout: (event: HappierLayoutChangeEvent) => props.onHeight!(itemKey, event.nativeEvent.layout.height) })}
    >
      <ListItemSelectionContext.Provider value={selectionContext}>
        <HappierCardSelectionRingContext.Provider value>
          <HappierCardFillsCellContext.Provider value>
            <HappierCardActionsCornerContext.Provider value={actionsCorner}>
              {renderCollectionItemDestination(host, anatomy, item, row)}
            </HappierCardActionsCornerContext.Provider>
          </HappierCardFillsCellContext.Provider>
        </HappierCardSelectionRingContext.Provider>
      </ListItemSelectionContext.Provider>
      {geometry.previewHeight === 0 ? null : (
        // Anchor the edge-to-edge band to the card, not the padded metadata inside List.Item.
        <View
          pointerEvents="none"
          style={[gridPreviewStyle, {
            height: geometry.previewHeight,
            borderTopLeftRadius: RADIUS - 2,
            borderTopRightRadius: RADIUS - 2,
            ...(picture ? { borderBottomLeftRadius: RADIUS - 2, borderBottomRightRadius: RADIUS - 2, borderBottomWidth: 0 } : {}),
            // On the card's own material (lab A1): a second fill made the foot under it read as a slab.
            borderBottomColor: palette.rowDivider,
          }]}
          {...(testID === undefined ? {} : { testID: `${testID}:preview` })}
        >
          {anatomy.preview?.(item)}
        </View>
      )}
      {/* The ring is the card's one selection mark, for the open card and for each card in a bulk set. */}
      {props.selected || cardSelected ? <SelectedRing color={palette.selection} {...(testID === undefined ? {} : { testID: `${testID}:selected` })} /> : null}
    </View>
  );
  return card;
}

/**
 * One card re-renders only when its own facts change (its item, selection, tab stop, geometry): opening an
 * item or moving focus commits the two cards involved, not the whole grid.
 */
const GridCard = memo(GridCardView) as typeof GridCardView;

function CollectionGrid<Item>(props: CollectionCardsProps<Item>): ReactElement {
  const { model, anatomy } = props;
  const card = useCardLayout();
  const { theme, palette } = useCardColors();
  const { viewport, scrollRequest } = useHappierCollectionViewport(model, 'grid');
  // A scrollbar that takes room leaves the cards less than the measured width; a hidden pane reports none at all.
  const [scrolledWidth, setScrolledWidth] = useState(0);
  const width = props.width === null || scrolledWidth <= 0 ? props.width : Math.min(props.width, scrolledWidth);
  const resolveGeometry = useGridGeometryResolver(width, props.minCardWidth ?? CARD.gridMinCardWidth,
    anatomy.card?.body?.heightAtNormalText ?? null, anatomy.previewAspectRatio, anatomy.card?.dense, anatomy.card?.picture);
  const gridSlots = useGridSlots(model, anatomy);
  const { textScale } = useHappierUiAccessibility();
  const gutter = useGridGutterPx();
  const inner = width === null ? null : width - 2 * gutter;
  const longestGroup = Math.max(0, ...model.sections.map((section) => section.items.length));
  // A lone card has nothing to page to: it stacks like any one-column grid.
  const pageWidth = props.narrowGrid === 'page' && inner !== null && (longestGroup > 1 || props.loading === true)
    ? Math.min((props.minCardWidth ?? CARD.gridMinCardWidth) * textScale, inner - CARD_GAP - gutter) : null;
  const resolvePageableGeometry = useCallback((slots: GridSlots): GridGeometry => {
    const resolved = resolveGeometry(slots);
    // A paging shelf: the cards stand in one row at its card width and share the row's height.
    return pageWidth === null || resolved.columns > 1 ? resolved
      : { ...resolved, cardWidth: pageWidth, fitContent: false, paged: true };
  }, [pageWidth, resolveGeometry]);
  const { description, facts, body, headerRight, preview, place, footer, markBesideTitle } = gridSlots;
  const geometry = useMemo(() => resolvePageableGeometry({ description, facts, body, headerRight, preview, place, footer, markBesideTitle }),
    [description, facts, body, headerRight, preview, place, footer, markBesideTitle, resolvePageableGeometry]);
  const paged = geometry.paged === true;
  // A paged row holds its whole group; the keyboard walks it with ← and →.
  const rowColumns = paged ? Math.max(1, longestGroup) : geometry.columns;
  // Each grid row's own bands (R-APP-10, R-APP-14): cards in a row share its tallest card's height, and a
  // row where no card has a description or footer content drops that band (all compact tiles).
  // A compact tile starts its own row rather than stretching beside described cards (R-APP-14); the
  // keyboard walks the same rows.
  const gridRows = useMemo(() => resolveHappierCollectionGridRows({
    sections: model.sections.map((section) => section.items),
    columns: rowColumns,
    compact: (item) => {
      const slots = readGridSlots([item], anatomy);
      return !slots.description && !slots.facts && !slots.body && !slots.headerRight && !slots.preview;
    },
  }), [anatomy, rowColumns, model.sections]);
  const rowGeometries = useMemo(() => gridRows.map((rows) => rows.map((row) => {
    const slots = readGridSlots(row, anatomy);
    return slots.description === gridSlots.description && slots.facts === gridSlots.facts && slots.headerRight === gridSlots.headerRight
      && slots.place === gridSlots.place ? geometry : resolvePageableGeometry(slots);
  })), [anatomy, geometry, gridRows, gridSlots, resolvePageableGeometry]);
  const keyOf = model.keyOf;
  const gridRowKeys = useMemo(() => gridRows.flatMap((rows) => rows.map((row) => row.map(keyOf))), [gridRows, keyOf]);
  const keys = useMemo(() => model.sections.flatMap((section) => section.items.map(keyOf)), [keyOf, model.sections]);
  const rowIndices = useMemo(() => new Map(keys.map((key, index) => [key, index])), [keys]);
  // The last known card count, which the skeleton holds while the items are arriving again.
  const lastKnownCount = useRef(0);
  if (keys.length > 0) lastKnownCount.current = keys.length;

  const tabStopKey = props.tabStopKey;
  const physicalRequest = useRowFocusRequest();
  const register = physicalRequest.register;
  const authorFocus = props.onFocusedKeyChange;
  const single = props.selection?.single;
  const singleRef = useRef(single);
  singleRef.current = single;
  const openRow = model.actions.open;
  const chooseOrOpen = useCallback((key: string) => {
    const choice = singleRef.current;
    if (choice === undefined) openRow(key);
    else if (choice.value !== key) choice.onValueChange(key);
  }, [openRow]);
  const onFocus = useCallback((key: string) => {
    physicalRequest.abandon();
    authorFocus(key);
  }, [authorFocus, physicalRequest]);
  const navigationInput = {
    navigate: model.actions.navigate, presentation: 'grid' as const, columns: rowColumns, gridRows: gridRowKeys,
    store: props.selection?.multiple?.store, eligibleKeys: props.eligibleKeys,
    ...(single === undefined ? {} : { onValueChange: chooseOrOpen }),
  };
  const navigation = useRef(navigationInput);
  navigation.current = navigationInput;
  const onKey = useCallback((key: string, from: string, event: unknown): boolean => {
    const { navigate, ...input } = navigation.current;
    return navigate({ ...input, key, from, event });
  }, []);
  const focusRequest = props.focusRequest ?? model.focusRequest;
  useEffect(() => {
    if (focusRequest === null) return;
    if (!keys.includes(focusRequest.key)) return;
    physicalRequest.request(focusRequest.key);
    model.actions.consumeFocusRequest(focusRequest);
    // The physical adapter retains an unmounted target request until that target registers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRequest, physicalRequest]);

  if (props.loading === true && keys.length === 0) {
    // The last known count, else the rows the caller knows are coming, else as many rows as fill what is on
    // screen (the table's skeleton rule).
    const rowsOnScreen = props.loadingRows !== undefined
      ? Math.max(1, props.loadingRows)
      : props.height === null || props.height === undefined
        ? 1
        : Math.max(1, Math.ceil(props.height / (geometry.cardHeight + CARD_GAP)));
    const count = lastKnownCount.current > 0 ? lastKnownCount.current : geometry.columns * rowsOnScreen;
    // A paging shelf reserves its one row, the next card's edge showing as it will.
    const perRow = paged ? count : geometry.columns;
    const rows: number[][] = [];
    for (let index = 0; index < count; index += 1) {
      if (index % perRow === 0) rows.push([]);
      rows[rows.length - 1]!.push(index);
    }
    // A group the caller keeps while its first window loads (`retainEmpty`) keeps its heading over the skeleton, as the
    // table and list do, with no count until its cards arrive.
    const loadingShelf = model.sections.find((section) => section.group !== null && section.group.title !== '')?.group ?? null;
    return (
      <GridScroller onContentWidth={setScrolledWidth} paged={paged} singleChoice={single !== undefined} pageScroll={props.pageScroll === true} viewport={viewport} request={scrollRequest} accessibilityLabel={props.accessibilityLabel}>
        {loadingShelf === null ? null : (
          <View style={card.shelfHeaderStyle}
            {...(props.testID === undefined ? {} : { testID: `${props.testID}:shelf:${loadingShelf.key}` })}>
            <View style={shrinkStyle}>
              <HappierListSection title={loadingShelf.title} titleRole={props.pageScroll === true ? 'section' : 'micro'}
                {...(loadingShelf.description === undefined ? {} : { description: loadingShelf.description })} />
            </View>
          </View>
        )}
        {rows.map((row, rowIndex) => (
          <View key={rowIndex} style={paged ? [gridRowStyle, pagedSkeletonRowStyle, { marginRight: -gutter }] : gridRowStyle}>
            {row.map((index) => (
              <HappierSkeletonBlock
                key={index}
                color={palette.skeleton ?? theme.colors.control}
                width={geometry.cardWidth}
                height={geometry.cardHeight}
                radius={RADIUS}
                {...(props.testID === undefined ? {} : { testID: `${props.testID}:skeleton-card` })}
              />
            ))}
          </View>
        ))}
      </GridScroller>
    );
  }
  if (keys.length === 0 && props.empty !== undefined) return <View style={props.pageScroll === true ? null : fillStyle}>{props.empty}</View>;

  const selectedKey = props.selectedKey;
  return (
    <GridScroller onContentWidth={setScrolledWidth} paged={paged} singleChoice={single !== undefined} pageScroll={props.pageScroll === true} viewport={viewport} request={scrollRequest} accessibilityLabel={props.accessibilityLabel}>
      {(tracker) => inner === null ? null : model.sections.map((section, sectionIndex) => {
        const group = section.group;
        const shelf = group !== null && group.title !== '';
        const groupAction = shelf ? props.groupAction?.(group.key) ?? null : null;
        const rows = gridRows[sectionIndex] ?? [];
        const renderCard = (row: readonly Item[], rowIndex: number, item: Item, itemIndex: number, onHeight?: (key: string, height: number) => void): ReactElement => {
          const key = keyOf(item);
          const rowGeometry = rowGeometries[sectionIndex]?.[rowIndex] ?? geometry;
          return (
            <GridCard
              key={key}
              item={item}
              itemKey={key}
              anatomy={anatomy}
              geometry={rowGeometry}
              count={keys.length}
              activatable={props.selection?.isItemActivatable?.(item) !== false && single?.isItemSelectable?.(item) !== false}
              selectable={props.selection?.multiple !== undefined && props.selection.multiple.isItemSelectable?.(item) !== false}
              multipleStore={props.selection?.multiple?.store ?? null}
              singleChoice={single !== undefined}
              unavailableReason={single?.unavailableReason?.(item)}
              useRowActions={props.useRowActions}
              useRowItem={props.useRowItem}
              rowIndex={rowIndices.get(key)!}
              rowEndSpace={!paged && itemIndex === row.length - 1 ? (geometry.columns - row.length) * (geometry.cardWidth + CARD_GAP) : 0}
              selected={key === selectedKey}
              tabStop={key === tabStopKey}
              onOpen={chooseOrOpen}
              onFocus={onFocus}
              onKey={onKey}
              register={register}
              {...(onHeight === undefined || !rowGeometry.fitContent ? {} : { onHeight })}
            />
          );
        };
        return (
          <View
            key={group?.key ?? `collection-${sectionIndex}`}
            role={shelf ? 'group' : undefined}
            aria-label={shelf ? group.title : undefined}
            style={shelfStyle}
            {...(props.testID === undefined || !shelf ? {} : { testID: `${props.testID}:shelf:${group.key}` })}
          >
            {!shelf ? null : (
              <View style={card.shelfHeaderStyle}>
                {/* The same group label a list draws (its name, its count, what its cards share), not a heading of
                    its own: Cards and Table read one grouping (Workflows acceptance fix 7). */}
                <View style={shrinkStyle}>
                  {/* A page-sized grid's shelf heads a page section: the page's section title in primary ink (UI refinements
                      11-20, Store fix 8); a grid inside a pane or card keeps the dense group label. */}
                  {/* A shelf whose header ends in its "All N ›" says its number there once, as a directory's section does. */}
                  <HappierListSection title={group.title} {...(groupAction?.kind === 'link' ? {} : { count: group.count ?? section.items.length })}
                    titleRole={props.pageScroll === true ? 'section' : 'micro'}
                    {...(group.description === undefined ? {} : { description: group.description })} />
                </View>
                <CollectionGroupActionButton
                  action={groupAction}
                  groupKey={group.key}
                  groupTitle={group.title}
                  {...(props.testID === undefined ? {} : { testID: props.testID })}
                />
              </View>
            )}
            {!paged && tracker !== null ? (
              <PageWindowedGridRow
                tracker={tracker}
                rows={rows}
                keyOf={keyOf}
                cardWidth={geometry.cardWidth}
                rowGeometries={rowGeometries[sectionIndex]!}
                pinnedKeys={[tabStopKey, selectedKey, focusRequest?.key ?? null]}
                revealKey={focusRequest?.key ?? null}
                renderCard={(item, rowIndex, itemIndex, onHeight) => renderCard(rows[rowIndex]!, rowIndex, item, itemIndex, onHeight)}
                {...(props.testID === undefined ? {} : { testID: `${props.testID}:grid-row` })}
              />
            ) : (
            <GridRow paged={paged} snapInterval={geometry.cardWidth + CARD_GAP}
              {...(props.testID === undefined ? {} : { testID: `${props.testID}:grid-row` })}>
            {rows.flatMap((row, rowIndex) => row.map((item, itemIndex) => renderCard(row, rowIndex, item, itemIndex)))}
            </GridRow>
            )}
          </View>
        );
      })}
    </GridScroller>
  );
}

/**
 * A group's cards wrapped into the grid's columns, drawn only where its lines are near the page's window (the page
 * List's rule, `usePageWindow`): each run of far lines stands as one spacer of their exact height, so the page keeps
 * its length and scroll position. Every drawn card stays a child of this one row, so a re-flow (a pane opening beside
 * the grid) moves cards without remounting them. The open card, the tab stop and a focus target stay drawn wherever
 * they are; a focus target out of the window is scrolled to.
 */
function PageWindowedGridRow<Item>(props: Readonly<{
  tracker: PluginUiScrollActivityTracker;
  rows: readonly (readonly Item[])[];
  keyOf: (item: Item) => string;
  /** The current card width: a content-sized card's measured height belongs to it. */
  cardWidth: number;
  /** A line's height before its cards are drawn: the grid's exact card geometry. */
  rowGeometries: readonly GridGeometry[];
  pinnedKeys: readonly (string | null)[];
  revealKey: string | null;
  renderCard: (item: Item, rowIndex: number, itemIndex: number, onHeight: (key: string, height: number) => void) => ReactElement;
  testID?: string;
}>): ReactElement {
  const { rows, keyOf, rowGeometries, cardWidth, tracker } = props;
  // Only a fit-content one-column line reports a height. The first card's key identifies the line,
  // and a measurement belongs to that card at this width.
  const heights = useMemo(() => new Map<string, number>(), [cardWidth]);
  const pendingMeasurements = useMemo(() => new Map<number, number>(), [cardWidth]);
  const [measurementRevision, setMeasurementRevision] = useState(0);
  const cells = useMemo(() => rows.map((row, rowIndex) => ({
    key: keyOf(row[0]!),
    declaredHeight: rowGeometries[rowIndex]!.cardHeight + CARD_GAP,
    acceptsMeasurement: rowGeometries[rowIndex]!.fitContent === true,
  })), [keyOf, rowGeometries, rows]);
  // Resolve pins and the focus target without searching the rows.
  const lineOfKey = useMemo(() => {
    const index = new Map<string, number>();
    rows.forEach((row, rowIndex) => { for (const item of row) index.set(keyOf(item), rowIndex); });
    return index;
  }, [rows, keyOf]);
  const placement = useCellPlacement(cells, heights, pendingMeasurements, measurementRevision);
  const onHeight = useCallback((key: string, height: number) => {
    const line = lineOfKey.get(key);
    if (height <= 0 || line === undefined || cells[line]?.key !== key || !cells[line].acceptsMeasurement) return;
    const advance = height + CARD_GAP;
    if (heights.get(key) === advance) return;
    heights.set(key, advance);
    pendingMeasurements.set(line, advance);
    setMeasurementRevision(revision => revision + 1);
  }, [cells, heights, lineOfKey, pendingMeasurements]);
  const offsetAt = (line: number) => placementOffsetAt(placement, line);
  const heightAt = (line: number) => placementHeightAt(placement, line) - CARD_GAP;
  const { root, span, measure, range: [firstNear, lastNear] } = usePageWindow(tracker, cells.length, offsetAt, heightAt);
  const lineOf = (key: string | null) => key === null ? -1 : lineOfKey.get(key) ?? -1;
  const pinnedLines = props.pinnedKeys.map(lineOf).filter(index => index >= 0);
  const revealLine = lineOf(props.revealKey);
  useLayoutEffect(() => {
    if (revealLine < 0 || span === null) return;
    const viewport = tracker.getWindow();
    if (viewport === null) return;
    const top = span.top + offsetAt(revealLine);
    if (top + heightAt(revealLine) >= viewport.top && top <= viewport.bottom) return;
    tracker.scrollToOffset?.(Math.max(0, top));
    // Only a new focus target asks for the page to move; scrolling never re-reveals it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.revealKey, span !== null]);

  const content: ReactNode[] = [];
  // The near lines from the ordered line offsets, plus the pinned ones; each run of far lines between stands as one spacer.
  const drawnLines: number[] = [];
  for (let rowIndex = firstNear; rowIndex <= lastNear; rowIndex += 1) drawnLines.push(rowIndex);
  for (const rowIndex of pinnedLines) if (rowIndex < firstNear || rowIndex > lastNear) drawnLines.push(rowIndex);
  const drawn = [...new Set(drawnLines)].sort((left, right) => left - right);
  const spacer = (from: number, end: number) => {
    const height = offsetAt(end - 1) + heightAt(end - 1) - offsetAt(from);
    content.push(
      <View key={`gap:${cells[from]!.key}`} aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
        style={{ width: '100%', height }} />,
    );
  };
  let next = 0;
  for (const rowIndex of drawn) {
    if (rowIndex > next) spacer(next, rowIndex);
    rows[rowIndex]!.forEach((item, itemIndex) => content.push(props.renderCard(item, rowIndex, itemIndex, onHeight)));
    next = rowIndex + 1;
  }
  if (next < rows.length) spacer(next, rows.length);
  return (
    <View ref={root} onLayout={() => { void measure(); }} style={[gridRowStyle, GRID_ROW_WRAP_STYLE]}
      {...(props.testID === undefined ? {} : { testID: props.testID })}>
      {content}
    </View>
  );
}

/**
 * A group's cards: wrapped into the grid's columns, or, on a paging shelf, one row that scrolls sideways and
 * settles on a card's start. The row runs out to the page edge so the next card's edge shows; the web pages by
 * each card's snap point, native by the card interval.
 */
function GridRow(props: Readonly<{ paged: boolean; snapInterval: number; testID?: string; children?: ReactNode }>): ReactElement {
  const gutter = useGridGutterPx();
  if (!props.paged) {
    // On the web each wrapped line stretches its cards to the tallest (lab nav-N3, QA-DESIGN-R2 G1). Native keeps
    // `flex-start`: Yoga's wrapped-row erratum stretches a growing child to the whole grid's height.
    return <View style={[gridRowStyle, GRID_ROW_WRAP_STYLE]} {...(props.testID === undefined ? {} : { testID: props.testID })}>{props.children}</View>;
  }
  return (
    <ScrollView horizontal pagingEnabled snapToInterval={props.snapInterval} snapToAlignment="start"
      decelerationRate="fast" showsHorizontalScrollIndicator={false}
      style={[pagedRowStyle, { marginRight: -gutter }]} contentContainerStyle={[gridRowStyle, { paddingRight: gutter }]}
      {...(props.testID === undefined ? {} : { testID: props.testID })}>
      {props.children}
    </ScrollView>
  );
}

/** The grid's own scroller, or, where the grid scrolls with its page, just its content box. */
function GridScroller(props: Readonly<{
  singleChoice?: boolean;
  pageScroll: boolean;
  paged: boolean;
  viewport: HappierCollectionViewport;
  request: Readonly<{ offset: number }>;
  accessibilityLabel: string;
  /** The width its own scroller leaves the cards. */
  onContentWidth: (width: number) => void;
  children?: ReactNode | ((tracker: PluginUiScrollActivityTracker | null) => ReactNode);
}>): ReactElement {
  const pageTracker = useOptionalPluginUiScrollActivityTracker();
  const { scroll, tracker, onScroll } = useCollectionScrollView(!props.pageScroll, !props.pageScroll && !props.paged, props.viewport, props.request);
  const windowTracker = props.pageScroll ? pageTracker : tracker;
  const children = typeof props.children === 'function' ? props.children(windowTracker) : props.children;
  const gutter = useGridGutterPx();
  const content = <View role={props.singleChoice ? 'radiogroup' : 'grid'} accessibilityLabel={props.accessibilityLabel}
    style={[gridContentStyle, { paddingHorizontal: gutter }]}>{children}</View>;
  return props.pageScroll ? content
    : <ScrollView ref={scroll} style={gridScrollerStyle} scrollEventThrottle={16} onScroll={onScroll} onLayout={tracker?.onLayout}
        onContentSizeChange={(width, height) => { tracker?.onContentSizeChange(width, height); props.onContentWidth(width); }}>
        {tracker === null ? content : <PluginUiScrollActivityProvider tracker={tracker}>{content}</PluginUiScrollActivityProvider>}
      </ScrollView>;
}

/** A group header's one action ("See all"), named with its group for assistive technology. */
/** A group link's onward caret: the same step "All jobs ›" and every destination title action draw. */
const GROUP_LINK_CHEVRON_PX = 14;
const groupLinkStyle: HappierPortableStyle = { flexDirection: 'row', alignItems: 'center', gap: 4 };

export function CollectionGroupActionButton(props: Readonly<{
  action: CollectionGroupAction | null;
  groupKey: string;
  groupTitle: string;
  testID?: string;
}>): ReactElement | null {
  const theme = useHappierUiTheme();
  const action = props.action;
  if (action === null) return null;
  if (action.kind === 'operation') {
    return (
      <Button
        variant="secondary"
        size="small"
        title={action.label}
        accessibilityLabel={`${action.label}, ${props.groupTitle}`}
        onPress={action.onPress}
        {...(props.testID === undefined ? {} : { testID: `${props.testID}:group:${props.groupKey}:action` })}
      />
    );
  }
  return (
    <HappierPressable
      accessibilityRole="button"
      accessibilityLabel={`${action.label}, ${props.groupTitle}`}
      onPress={action.onPress}
      {...(props.testID === undefined ? {} : { testID: `${props.testID}:group:${props.groupKey}:action` })}
      style={(state) => ({ opacity: state.pressed ? 0.6 : 1 })}
    >
      <View style={groupLinkStyle}>
        <HappierText variant="meta" tone="secondary">{action.label}</HappierText>
        <HappierChevron direction="right" color={theme.colors.secondaryText} size={GROUP_LINK_CHEVRON_PX} />
      </View>
    </HappierPressable>
  );
}


export function CollectionCards<Item>(props: CollectionCardsProps<Item>): ReactElement {
  return props.presentation === 'board' ? <View role={props.selection?.single === undefined ? undefined : 'radiogroup'}
    accessibilityLabel={props.selection?.single === undefined ? undefined : props.accessibilityLabel} style={fillStyle}>
    <CollectionBoard {...props} />
  </View> : <CollectionGrid {...props} />;
}

type RevealTarget = Readonly<{ scrollIntoView?: (options: Readonly<{ block: 'nearest' }>) => void }>;

function revealNearest(node: unknown): void {
  (node as RevealTarget | null)?.scrollIntoView?.({ block: 'nearest' });
}

const denseHeaderStyle: HappierPortableStyle = { minHeight: DENSE.headerHeight, justifyContent: 'center', paddingHorizontal: DENSE.headerInsetX };
const denseHeaderLineStyle: HappierPortableStyle = { flexDirection: 'row', alignItems: 'center', gap: DENSE.markGap, minWidth: 0 };
const denseLeadStyle: HappierPortableStyle = { paddingHorizontal: DENSE.columnInsetX, paddingBottom: 12 };
const denseEmptyStyle: HappierPortableStyle = { paddingHorizontal: DENSE.headerInsetX + 2, paddingVertical: 6 };
const densePageListContentStyle: HappierPortableStyle = { gap: 0, paddingBottom: 7 };
const denseListContentStyle: HappierPortableStyle = { gap: 0, paddingBottom: 96 };
const fillStyle: HappierPortableStyle = { flex: 1, minWidth: 0, minHeight: 0 };
/** The scrollbar's room is kept on the web, so cards never change size, and its need, as it comes and goes. */
const gridScrollerStyle = { ...fillStyle, ...(Platform.OS === 'web' ? { scrollbarGutter: 'stable' } : {}) } as HappierPortableStyle;
const shrinkStyle: HappierPortableStyle = { flex: 1, minWidth: 0, flexShrink: 1 };
const lineStyle: HappierPortableStyle = { flexDirection: 'row', alignItems: 'center', minWidth: 0 };
const titleStyle: HappierPortableStyle = { fontWeight: '600' };
const ringStyle: HappierPortableStyle = {
  position: 'absolute',
  top: -1,
  left: -1,
  right: -1,
  bottom: -1,
  borderWidth: 2,
  borderRadius: RADIUS + 1,
};
const boardRowStyle: HappierPortableStyle = { flex: 1, flexDirection: 'row', minWidth: 0, minHeight: 0 };
const boardFitStyle: HappierPortableStyle = { ...fillStyle, overflow: 'visible' };
const boardRowScrollStyle: HappierPortableStyle = { flexGrow: 1, flexDirection: 'row' };
const boardCardStyle: HappierPortableStyle = { borderWidth: 1, borderRadius: RADIUS, overflow: 'visible', pointerEvents: HAPPIER_ROW_CONTENT_POINTER_EVENTS };
const gridContentStyle: HappierPortableStyle = { padding: GUTTER, gap: HAPPIER_PAGE_METRICS.sectionGapPx };
const shelfStyle: HappierPortableStyle = { gap: GUTTER };
const shelfHeaderStyle: HappierPortableStyle = { flexDirection: 'row', alignItems: 'flex-end', paddingHorizontal: HAPPIER_PAGE_METRICS.headingOpticalInsetPx };
// Row peers start on one edge. A card taller than its track (a body has no clipping cap) must not centre its shorter
// neighbours' frames, which sit inside rows that centre their content, or leave their selection ring around empty room.
const gridRowStyle: HappierPortableStyle = { flexDirection: 'row', alignItems: 'flex-start', gap: CARD_GAP };// A paging shelf runs out through the grid's end gutter to the page edge, its last card ending on the gutter.
const pagedRowStyle: HappierPortableStyle = { flexGrow: 0 };
const pagedSkeletonRowStyle: HappierPortableStyle = { overflow: 'hidden' };
const gridCardStyle: HappierPortableStyle = { borderRadius: RADIUS };
const GRID_CARD_ITEM_STYLE = Platform.OS === 'web'
  ? { padding: 0, borderRadius: RADIUS - 1, height: '100%' } as const : { padding: 0, borderRadius: RADIUS - 1 } as const;
const GRID_ROW_WRAP_STYLE: HappierPortableStyle = Platform.OS === 'web' ? { flexWrap: 'wrap', alignItems: 'stretch' } : { flexWrap: 'wrap' };
const CELL_FILL_STYLE: HappierPortableStyle = { height: '100%' };
// Inside the row layer's ring and the frame's 1 px edge, so the band reads as the card's top and the edge runs
// around it (its corners are `RADIUS - 2`, concentric with the frame).
const PREVIEW_INSET = CARD.rowLayerEdge / 2 + 1;
const gridPreviewStyle: HappierPortableStyle = {
  position: 'absolute',
  left: PREVIEW_INSET,
  right: PREVIEW_INSET,
  top: PREVIEW_INSET,
  overflow: 'hidden',
  borderBottomWidth: 1,
};
