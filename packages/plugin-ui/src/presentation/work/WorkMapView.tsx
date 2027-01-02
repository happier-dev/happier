import { Fragment, useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { StyleSheet, View, type ViewStyle } from 'react-native';

import { resolveHappierTreeConnector } from '../collection/treeConnector.js';
import { WorkMapGraphView } from './WorkMapGraphView.js';
import type { HappierWorkMapGraphEdge } from './workMapGraphLayout.js';
import { WorkMapItem } from './WorkMapItem.js';
import { createMapSelection, type MapSelection } from './mapSelection.js';
import type { HappierGestureResponderEvent, HappierLayoutChangeEvent, HappierStyleProp } from '../portableTypes.js';
import { formatHappierWorkMapNodeName, type HappierWorkMap, type HappierWorkMapNode } from './workMap.js';
import { createWorkMapSpineMeasure, WORK_MAP_SPINE, type WorkMapSpineExtent } from './workMapSpine.js';
import { HAPPIER_ICON_BUTTON_SIZE } from '../interaction/iconButtonChrome.js';
import { useHappierPrecisePointer } from '../interaction/precisePointer.js';
import { useHappierTextPresentation } from '../text/Text.js';
import { measureLongestWord } from './wordWidth.js';
import { resolveHappierWorkStatusWordColor, softenHappierWorkColor, type HappierWorkStatusTone } from './workStatus.js';
import {
  HAPPIER_WORK_TEXT,
  resolveHappierWorkHost,
  useHappierWorkTheme,
  type HappierWorkHost,
  type HappierWorkTextRole,
  type HappierWorkTheme,
} from './workTheme.js';

/**
 * The one Work map renderer (unified-work lab `map-M1`, `map-M2`): node cards joined by hairline
 * connectors. Work that happens one after another stacks down a rail; work that happens side by side
 * sits in lanes under a shared bus, and the lanes stack when they would be too narrow to read, so a
 * phone never pans a canvas. The accessible order is the DOM order; every connector is decorative.
 *
 * It draws exactly the map's declared structure. Producers supply the words and the grammar through
 * slots — the mark, the one quiet line, the status, the tone, and how a node presents itself and its
 * children (`presentNode`) — so the renderer never derives an edge, a lifecycle or a label.
 *
 * Extracted from Happier core's `apps/ui/sources/components/work/map/WorkMapView.tsx`, which now binds
 * this renderer to the app's theme and text owner.
 */

export type HappierWorkMapNodeAppearance =
  /** A bordered card: mark, title, one line, status. The default. */
  | 'card'
  /** A header row that owns what follows (a side-by-side group, a condition). */
  | 'group'
  /** A lane caption above its own stack (one branch of side-by-side work). */
  | 'lane'
  /** A tinted frame around its header and body (a loop). */
  | 'frame';

export type HappierWorkMapNodePresentation = Readonly<{
  appearance?: HappierWorkMapNodeAppearance;
  /** How the node's children sit: down a rail (default) or side by side in lanes. */
  childLayout?: 'sequence' | 'lanes';
  /** The state treatment (INT I3): a soft ring and tint only for needs-you or failed work. */
  tone?: HappierWorkStatusTone;
  /**
   * In the graph: the one card a view is about, those next to it, and those that step back while the others are read.
   * The lines follow: those of the strong card stand out, and beside cards that step back only the others' own.
   */
  emphasis?: 'strong' | 'near' | 'back';
  /** In the graph: its name in softer ink, for what has not begun or is over. */
  quiet?: boolean;
  /** In the graph: it lies on the quiet ground without an edge, beside the raised cards the view is about. */
  inset?: boolean;
  /** A quieter card for something that does not happen (a refused hand-off): same anatomy, softer ink. */
  muted?: boolean;
  /** The Run went through this frame (a failure path, an end card): its edge is stronger. */
  reached?: true;
  /** The node's number, read inline before its name in secondary ink ("1 Fetch release board"). */
  ordinal?: string;
  /**
   * The children are alternatives, and only one of them runs (an If's Yes and Otherwise): this word
   * ("or") sits between them on a dashed rule, and nothing joins them underneath.
   */
  alternatives?: string;
  /** A caption under the children saying how they rejoin ("All 3 lanes finish"), on a bar that closes the lanes. */
  join?: string;
  /**
   * `edit` mode: the children are a list the person edits, so each of its connections (and an empty
   * list's one place) carries the producer's `renderSlot`.
   */
  slots?: boolean;
  /**
   * The editable Canvas (`edit` on its spine): a handler that belongs to the card above it (a step's own
   * "If it fails") stands beside that card, joined to its right edge, instead of under it.
   */
  beside?: boolean;
  /** The editable Canvas: a frame that runs only when something failed, drawn on a rose ground under a rose heading. */
  failurePath?: boolean;
  /**
   * The editable Canvas: a root that runs once the run's steps are done (when it fails, always at the end).
   * These stand side by side after the map's footer, under this caption ("After the run"); a producer lists
   * them after the run's steps.
   */
  afterRun?: string;
  /** The editable Canvas: nothing runs after this node, so the lane it closes has no way on and rejoins nothing. */
  ends?: boolean;
}>;

/**
 * A connection of an editable list (`edit` mode): before its first item, between two, or after its last.
 * The producer decides what sits there (an insert control, a drop target) and what it means.
 */
export type HappierWorkMapSlot = Readonly<{
  /** The node whose children the slot sits among; `null` for the map's roots. */
  parentNodeId: string | null;
  /** 0 is before the first item and `count` after the last. */
  index: number;
  count: number;
}>;

export type HappierWorkMapDensity = 'regular' | 'compact';
export type HappierWorkMapMode = 'view' | 'compare' | 'edit';
export type HappierWorkMapNodeStatus = Readonly<{ label: string; tone?: HappierWorkStatusTone }>;

export type HappierWorkMapViewProps<TNode extends HappierWorkMapNode> = Readonly<{
  map: HappierWorkMap<TNode>;
  /** The host's presentation mode. Opening remains a separate caller-supplied action. */
  mode?: HappierWorkMapMode;
  /** Force lanes into a vertically ordered list when the host uses a phone layout. */
  /** The spine keeps its drawing width inside an authoring camera. Other maps fit their column. */
  layout?: 'map' | 'list' | 'intrinsic-spine' | 'graph';
  /**
   * How a graph takes its room. `scroll` (default) keeps every card at one width and moves sideways. `width` draws a few
   * cards without groups whole inside the given width: each name over its state, lines with arrows, across or going down.
   */
  graphFit?: 'scroll' | 'width';
  /** Graph dependencies by declared node identity. Horizontal placement comes from the caller's columns. */
  edges?: readonly HappierWorkMapGraphEdge[];
  openGroupIds?: ReadonlySet<string>;
  /** What stands over the loose cards when others have lines ("5 wait for no other"). */
  renderLooseNote?: (count: number) => ReactNode;
  onToggleGroup?: (nodeId: string) => void;
  onConnect?: (from: string, to: string) => void;
  onDisconnect?: (from: string, to: string) => void;
  refuse?: (from: string, to: string) => string | null;
  removeLabel?: string;
  /** Graph hosts can share their per-row selection and focus instead of creating parallel state. */
  selection?: Pick<MapSelection, 'isSelected' | 'subscribe'>;
  tabStopNodeId?: string | null;
  focusRequest?: Readonly<{ key: string }> | null;
  onFocusRequestHandled?: (request: Readonly<{ key: string }>) => void;
  onNodeFocus?: (nodeId: string) => void;
  accessibilityLabel?: string;
  /** A mounted graph card can subscribe to its caller's live row by node identity. */
  useNode?: (node: TNode) => TNode;
  /** Comparisons and other hosts supply status words keyed by the node's stable identity. */
  nodeStatus?: ReadonlyMap<string, HappierWorkMapNodeStatus>;
  selectedNodeId: string | null;
  testIDPrefix: string;
  /** The producer's accessible name for a node, including any structure and state words. */
  accessibilityLabelForNode: (node: TNode) => string;
  /** The status slot, trailing the label (a `HappierWorkStatusWord`, a glyph). */
  renderStatus?: (node: TNode) => ReactNode;
  /** The node's mark (an Agent mark, an avatar, a glyph), leading the card. */
  renderLeading?: (node: TNode, narrow?: boolean) => ReactNode;
  /** An inset decoration behind the contents of the row. It does not participate in row layout. */
  renderRowDecoration?: (node: TNode) => ReactNode;
  /** One quiet line under the label (engine · machine, "round 1 of up to 3"). */
  renderSubtitle?: (node: TNode) => ReactNode;
  /** The producer's grammar for this node; omitted means a card with its children down a rail. */
  presentNode?: (node: TNode) => HappierWorkMapNodePresentation;
  /** In a graph drawn whole: what stands at the end of a card that declares an `insideHeight`, such as how much it holds. */
  renderEnd?: (node: TNode) => ReactNode;
  /** In a graph drawn whole: what an open card holds under its name, as tall as its `insideHeight`. */
  renderInside?: (node: TNode) => ReactNode;
  /**
   * What a card holds under its row, inside its own edge: the question a step asks, with its answers. It stands beside
   * the card's press and never inside it. `null` leaves the card its row alone.
   */
  renderCardBody?: (node: TNode) => ReactNode;
  /** Content a node owns below its row and above its children. */
  renderDetail?: (node: TNode) => ReactNode;
  /**
   * `edit` only: what sits on a connection of the roots (a `sequence`) or of a node presented with
   * `slots`. Drawn centred on the rail; `null` leaves the connection plain.
   */
  renderSlot?: (slot: HappierWorkMapSlot) => ReactNode;
  /**
   * `edit` only: a node's title in place, such as a rename field. `undefined` keeps the title; while it
   * is shown the card does not open on press.
   */
  renderLabel?: (node: TNode) => ReactNode | undefined;
  /**
   * `edit` only: a node's own controls (its ⋯), drawn beside its press and never inside it. A pointer that can
   * hover reveals them; a finger sees them at rest.
   */
  renderControls?: (node: TNode) => ReactNode;
  /** Handle a key on a focused graph or editable spine node. Return true to consume it. */
  onNodeKeyDown?: (node: TNode, key: string, event: unknown) => boolean;
  isNodeDisabled?: (node: TNode) => boolean;
  /**
   * Opening forwards the node (and its open target); the press event lets callers restore focus.
   * Omitted, the map is read-only: its cards are not pressable and carry no button role.
   */
  onOpen?: (node: TNode, event: HappierGestureResponderEvent) => void;
  /** Rendered before the nodes, inside the map. */
  header?: ReactNode;
  /** Rendered after the nodes, inside the map. */
  footer?: ReactNode;
  /**
   * `sequence`: the roots happen one after another (a workflow's top-level steps), so a spine joins
   * each root to the next under its mark, as a lane joins its own steps. Omitted keeps roots unlinked:
   * a producer that does not know how its roots relate never suggests an order.
   */
  rootLayout?: 'sequence' | 'separate';
  /**
   * `compact` is the live mini-map a Work row carries under it (lab `.wm.sm`, `convo-W8full`):
   * smaller cards and marks, one-line labels, no subtitle line, the same structure and connectors.
   */
  density?: HappierWorkMapDensity;
  /** Omitted inside a mounted plugin surface: the environment's theme. */
  theme?: HappierWorkTheme;
  /** Omitted inside a mounted plugin surface: the environment's text. */
  host?: HappierWorkHost;
}>;

/**
 * A lane narrower than this stacks instead: side-by-side cards would truncate every title. Three
 * lanes fit a Work sidebar (lab `map-M2`), and stack on a phone (`phone-P5m`).
 * Recursive nesting spends this same budget before adding another horizontal inset.
 */
export const HAPPIER_WORK_MAP_LANE_MIN_WIDTH = 128;

/**
 * The connector geometry of each density. `markX` is where every connector meets a node: the centre
 * of its mark (card padding 10 + half a 28pt mark; compact 5 + half a 22pt mark). `cardCenterY` is half
 * a card's minimum height; a child's card starts `railIndent` in, leaving the rail and its tick room.
 */
type WorkMapGeometry = Readonly<{
  markX: number;
  cardCenterY: number;
  railIndent: number;
  /** Between a node's row and what it owns (its detail, its children). */
  itemGap: number;
  /** Between one step of a sequence and the next (lab `--wm-step`). */
  stepGap: number;
  connectorGap: number;
  mark: number;
  cardMinHeight: number;
  cardGap: number;
  cardPaddingVertical: number | null;
  cardPaddingRight: number;
  headerMinHeight: number;
  /** Where a frame's head starts; absent, its glyph centres on the rail that leaves from under it. */
  headerInset?: number;
  framePadding: number;
}>;

const GEOMETRY: Readonly<Record<HappierWorkMapDensity, WorkMapGeometry>> = {
  regular: {
    markX: 24, cardCenterY: 24, railIndent: 36, itemGap: 8, stepGap: 18, connectorGap: 10, mark: 28, cardMinHeight: 48,
    cardGap: 10, cardPaddingVertical: null, cardPaddingRight: 10, headerMinHeight: 32, framePadding: 10,
  },
  compact: {
    markX: 16, cardCenterY: 17, railIndent: 26, itemGap: 6, stepGap: 10, connectorGap: 8, mark: 22, cardMinHeight: 34,
    cardGap: 8, cardPaddingVertical: 4, cardPaddingRight: 9, headerMinHeight: 26, framePadding: 8,
  },
};
/**
 * An editable map (`edit` with slots) spaces its steps so each connection holds its control on the rail
 * (lab Workflow canvas: a + between every two cards). Every connector reads these, so rails stay joined.
 */
const EDIT_GEOMETRY: WorkMapGeometry = { ...GEOMETRY.regular, itemGap: 36, stepGap: 40 };
/** The editable Canvas on its spine: the lab's card height; frames draw their own connections, so no item gap. */
const SPINE_GEOMETRY: WorkMapGeometry = {
  ...EDIT_GEOMETRY, cardMinHeight: WORK_MAP_SPINE.cardMinHeight, cardCenterY: WORK_MAP_SPINE.cardMinHeight / 2, itemGap: 0,
  // No rail leaves a frame's head here, so its glyph starts on its cards' edge (lab `.wc-grp .gh`, `.eh`).
  headerInset: 0,
};
const LANE_GAP = 8;
/** The width of the dashed rule and its word between two alternatives. */
const ALTERNATIVE_RULE_WIDTH = 20;
const CARD_BORDER_WIDTH = 1;
/** A header or lane caption's glyph slot, at least; an ordinal before the glyph widens it. */
const GLYPH_MIN_WIDTH = 18;

const DEFAULT_PRESENTATION: HappierWorkMapNodePresentation = Object.freeze({});

/** The node and connector styles one density draws with, from the Work theme. */
function createWorkMapStyles(theme: HappierWorkTheme, density: HappierWorkMapDensity, g: WorkMapGeometry = GEOMETRY[density]) {
  const compact = density === 'compact';
  const { stroke: hairline, line: connector, elbow, elbowRadius } = resolveHappierTreeConnector(theme.colors.border, g.connectorGap);
  const cardEdge = {
    borderRadius: compact ? theme.radii.control : theme.radii.card,
    borderWidth: CARD_BORDER_WIDTH,
    borderColor: theme.colors.border,
    // The app's card ground, so on dark a card stands off the map it lies on (lab `--wc-node`).
    backgroundColor: theme.palette.sheet,
  };
  return StyleSheet.create({
    container: { gap: g.stepGap },
    item: { gap: g.itemGap, minWidth: 0 },
    card: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: g.cardGap,
      minHeight: g.cardMinHeight,
      paddingVertical: g.cardPaddingVertical ?? theme.spacing.small,
      paddingLeft: g.markX - g.mark / 2,
      paddingRight: g.cardPaddingRight,
      ...cardEdge,
    },
    cardFrame: cardEdge,
    // The frame draws the edge and the ground, so the row keeps the height it has alone.
    cardRowInFrame: { minHeight: g.cardMinHeight - 2 * CARD_BORDER_WIDTH, borderWidth: 0, backgroundColor: 'transparent' },
    // Under the name, past the mark, parted from the row by a hairline (lab `.wc-node .ask`).
    cardBody: {
      marginLeft: g.markX + g.mark / 2 + g.cardGap, marginRight: g.cardPaddingRight, marginBottom: theme.spacing.small,
      paddingTop: theme.spacing.small, borderTopWidth: hairline, borderTopColor: theme.colors.border,
    },
    // A header's glyph centres on the same line as a card's mark, so the rail leaves from under it.
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.small,
      minHeight: g.headerMinHeight,
      paddingLeft: g.headerInset ?? g.markX - 9,
      paddingRight: theme.spacing.xsmall,
      borderRadius: theme.radii.control,
    },
    // A header of two lines fills its height, so it keeps its own room before the frame's first content.
    headerRowDetailed: { paddingBottom: theme.spacing.small },
    laneCaption: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.xsmall,
      minHeight: 24,
      paddingHorizontal: theme.spacing.small,
      borderRadius: theme.radii.control,
    },
    frame: {
      padding: g.framePadding,
      borderRadius: compact ? theme.radii.inset : theme.radii.card,
      backgroundColor: theme.colors.inset,
    },
    // The mark column is at least one mark wide; a leading that also carries the step's ordinal chip
    // (a Run's map, numbered as the editor numbers it) widens it instead of running into the title.
    mark: { minWidth: g.mark, height: g.mark, alignItems: 'center', justifyContent: 'center' },
    // A frame caption's glyph slot widens the same way when the ordinal leads it (a Run's group step).
    glyph: { minWidth: GLYPH_MIN_WIDTH, alignItems: 'center', justifyContent: 'center' },
    copy: { flex: 1, minWidth: 0 },
    // A space's width, as between the number and the name at rest.
    labelEditorRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 4 },
    rowWrap: { flexWrap: 'wrap', alignContent: 'center' },
    subtitle: { marginTop: 1 },
    secondLine: { marginTop: 1, flexDirection: 'row', alignItems: 'center', gap: theme.spacing.small, minWidth: 0 },
    secondLineFact: { flex: 1, minWidth: 0 },
    // A card's controls sit in its top corner on the card's own paper, so a long name never shows through them.
    cardControls: {
      position: 'absolute', top: theme.spacing.xsmall, right: theme.spacing.xsmall,
      borderRadius: theme.radii.control, backgroundColor: theme.palette.sheet,
    },
    // Controls that are always shown (no hover to reveal them) keep their own room.
    cardWithControls: { paddingRight: g.cardPaddingRight + HAPPIER_ICON_BUTTON_SIZE },
    controlledRow: { flexDirection: 'row', alignItems: 'center', minWidth: 0 },
    controlledRowLead: { flexDirection: 'row-reverse', alignItems: 'center', minWidth: 0 },
    controlledRowPress: { flexGrow: 1, flexShrink: 1, minWidth: 0 },
    stackedStatus: { alignItems: 'stretch', marginTop: 2, minWidth: 0 },
    // The title keeps the room: a long state word truncates before the name does.
    trailingStatus: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.xsmall, flexShrink: 0, maxWidth: '45%', minWidth: 0 },
    rowSelected: { backgroundColor: theme.colors.selected },
    /** Contact feedback for a node press. */
    rowPressed: { backgroundColor: theme.colors.hover },
    cardMuted: { opacity: 0.6 },
    // Sequence: children down a hairline rail that leaves from under the owner's mark; each child
    // draws its own segment so the rail stops at the last child's tick.
    sequence: { paddingLeft: g.railIndent, gap: g.stepGap },
    sequenceItem: { minWidth: 0 },
    // The first child's rail rises through the owner's item gap; a later child's through the step gap.
    rail: { ...connector, left: g.markX - g.railIndent, top: -g.stepGap, bottom: 0, width: hairline },
    // The last child: the rail bends into its tick (one rounded elbow down and across to the card).
    railEnd: {
      ...elbow, left: g.markX - g.railIndent, top: -g.stepGap, height: g.stepGap + g.cardCenterY + hairline,
      width: g.railIndent - g.markX, borderLeftWidth: hairline, borderBottomWidth: hairline, borderBottomLeftRadius: elbowRadius,
    },
    railFirst: { top: -g.itemGap },
    railEndFirst: { top: -g.itemGap, height: g.itemGap + g.cardCenterY + hairline },
    tick: { ...connector, left: g.markX - g.railIndent, top: g.cardCenterY, width: g.railIndent - g.markX, height: hairline },
    laneStack: { gap: g.stepGap },
    // A spine between consecutive items of a sequence that is not indented (the roots, a lane's
    // stack): it leaves from under the previous card's mark and meets the next one's.
    spine: { ...connector, left: g.markX, top: -g.stepGap, height: g.stepGap, width: hairline },
    // Lanes: a bus under the owner, one stub down into each lane.
    lanes: { flexDirection: 'row', alignItems: 'flex-start', gap: LANE_GAP, paddingTop: g.connectorGap },
    lane: { flex: 1, minWidth: 0 },
    leadStub: { ...connector, left: g.markX, top: -g.itemGap, height: g.itemGap, width: hairline },
    // The bus runs across and bends down into the last lane; the first lane continues the lead stub straight.
    bus: {
      ...elbow, left: g.markX, top: 0, height: g.connectorGap,
      borderTopWidth: hairline, borderRightWidth: hairline, borderTopRightRadius: elbowRadius,
    },
    laneStub: { ...connector, left: g.markX, top: -g.connectorGap, height: g.connectorGap, width: hairline },
    // Joined lanes: each lane's rail runs on from under its last card to a bar that closes the lanes,
    // and the caption hangs under that bar on the spine that continues down.
    lanesJoined: { alignItems: 'stretch', paddingBottom: g.connectorGap },
    laneJoinRail: { flexGrow: 1, minHeight: g.connectorGap },
    laneJoinRailLine: { ...connector, left: g.markX, top: 0, bottom: -g.connectorGap, width: hairline },
    // The last lane's rail bends into the bar that closes the lanes.
    laneJoinRailLineLast: { bottom: 0 },
    joinBus: {
      ...elbow, left: g.markX, bottom: 0, height: g.connectorGap,
      borderBottomWidth: hairline, borderRightWidth: hairline, borderBottomRightRadius: elbowRadius,
    },
    join: { paddingTop: g.itemGap, paddingLeft: g.markX + theme.spacing.small, minHeight: g.headerMinHeight / 1.5 },
    // It rises through the item gap from the closing bar, so the spine stays joined under the lanes.
    joinRail: { ...connector, left: g.markX, top: -g.itemGap, bottom: 0, width: hairline },
    joinStacked: { paddingLeft: g.railIndent },
    // Alternatives: a dashed rule with the word in the middle, never a bar.
    alternativeRule: { width: ALTERNATIVE_RULE_WIDTH, alignSelf: 'stretch', alignItems: 'center', gap: theme.spacing.xsmall },
    alternativeDash: { flexGrow: 1, width: 0, borderLeftWidth: 1, borderStyle: 'dashed', borderColor: theme.colors.border },
    alternativeStacked: { paddingLeft: g.railIndent - g.markX + theme.spacing.small, paddingVertical: 2 },
    // A slot is a point on the rail: the producer's control centres on it and takes no room of its own. Its box has a
    // finger's size around that point, because Android hides what stands in a box without one from the screen reader.
    slot: { position: 'absolute', width: 44, height: 44, margin: -22, alignItems: 'center', justifyContent: 'center', overflow: 'visible', zIndex: 1 },
    // The connection after a list's last item: its gap, the rail running down into it.
    slotTrailing: { paddingBottom: g.stepGap },
    slotTrailingSpine: { ...connector, left: g.markX, bottom: g.stepGap / 2, height: g.stepGap / 2, width: hairline },
  });
}

export type WorkMapStyles = ReturnType<typeof createWorkMapStyles>;

export function HappierWorkMapView<TNode extends HappierWorkMapNode>(props: HappierWorkMapViewProps<TNode>): ReactElement {
  return props.layout === 'graph' ? <GraphWorkMapView {...props} /> : <StructuredWorkMapView {...props} />;
}

function GraphWorkMapView<TNode extends HappierWorkMapNode>(props: HappierWorkMapViewProps<TNode>): ReactElement {
  const theme = useHappierWorkTheme(props.theme);
  const { Text } = resolveHappierWorkHost(props.host);
  const styles = useMemo(() => createWorkMapStyles(theme, 'compact'), [theme]);
  return <WorkMapGraphView view={props} styles={styles} theme={theme} Text={Text} />;
}

function StructuredWorkMapView<TNode extends HappierWorkMapNode>(props: HappierWorkMapViewProps<TNode>): ReactElement {
  const { testIDPrefix } = props;
  const theme = useHappierWorkTheme(props.theme);
  const host = resolveHappierWorkHost(props.host);
  const { Text } = host;
  const density = props.density ?? 'regular';
  const compact = density === 'compact';
  const mode = props.mode ?? 'view';
  const list = props.layout === 'list';
  const controlsOnHover = useHappierPrecisePointer();
  const editing = mode === 'edit' && props.renderSlot !== undefined && !compact;
  const [width, setWidth] = useState<number | null>(null);
  const onLayout = useCallback((event: HappierLayoutChangeEvent) => {
    const next = Math.round(event.nativeEvent.layout.width);
    setWidth((current) => (current === next ? current : next));
  }, []);
  // The editable Canvas stands every list on one centred spine (lab `canvas-authoring`) while the map's own
  // width holds that drawing; a narrower map keeps the outline, whose lanes stack.
  const spineMeasure = useMemo(() => editing && !list && props.rootLayout === 'sequence' && props.map.relationships === 'authored'
    ? createWorkMapSpineMeasure(props.map, props.presentNode)
    : null, [editing, list, props.rootLayout, props.map, props.presentNode]);
  const spineRoots = useMemo(() => spineMeasure?.roots(props.map.rootNodeIds) ?? null, [spineMeasure, props.map.rootNodeIds]);
  const spineHalf = spineRoots?.half ?? null;
  const intrinsicWidth = props.layout === 'intrinsic-spine' && spineHalf !== null ? 2 * spineHalf : null;
  const spine = spineHalf !== null && (intrinsicWidth !== null || width === null || 2 * spineHalf <= width);
  const g = spine ? SPINE_GEOMETRY : editing ? EDIT_GEOMETRY : GEOMETRY[density];
  // A lane card's name keeps its mark beside it while it has the width the narrowest lane gives a name beside
  // one mark (lab map-M1 wraps "Retry states and copy" there, QA-DESIGN-R2 M1). The width is measured in text:
  // at a larger text size the name needs proportionally more before it drops under its mark. Where
  // its longest word needs more than that, it drops as well, so a word never clips beside an ordinal and Agent mark.
  const { metricScale } = useHappierTextPresentation({ ...(host.textScale === undefined ? {} : { textScale: host.textScale }) });
  const laneCardCopyFloor = (HAPPIER_WORK_MAP_LANE_MIN_WIDTH - (g.markX - g.mark / 2 + g.cardPaddingRight + 2 * CARD_BORDER_WIDTH)
    - g.mark - g.cardGap) * metricScale;
  const styles = useMemo(() => createWorkMapStyles(theme, density, g), [theme, density, g]);
  // One slot element per connection; null keeps the rail plain.
  const slotPoint = (key: string, element: ReactNode, position: ViewStyle): ReactNode => element === null || element === undefined ? null : (
    <View key={`slot:${key}`} pointerEvents="box-none" style={[styles.slot, position]}>{element}</View>
  );
  const [selection] = useState(() => createMapSelection(props.selectedNodeId));
  useLayoutEffect(() => { selection.select(props.selectedNodeId); }, [selection, props.selectedNodeId]);
  const openRef = useRef(props.onOpen);
  useLayoutEffect(() => { openRef.current = props.onOpen; }, [props.onOpen]);
  const openNode = useCallback((node: TNode, event: HappierGestureResponderEvent) => openRef.current?.(node, event), []);
  // Lanes sit side by side only when every lane still holds its deepest card at a readable width after
  // the frames and rails inside it take their room; otherwise they stack, judged by the map's own
  // measured width (a docked pane narrows it as much as a phone does), never by the device.
  const lanesFit = (childNodeIds: readonly string[], availableWidth: number | null, gutter: number) => {
    if (availableWidth === null) return true;
    const laneWidth = (availableWidth - gutter * (childNodeIds.length - 1)) / childNodeIds.length;
    return childNodeIds.every(nodeId => laneWidth >= (neededWidthByNodeId.get(nodeId) ?? HAPPIER_WORK_MAP_LANE_MIN_WIDTH));
  };
  // Reserve connector space for the actual remaining structure, not an arbitrary depth ceiling.
  // At extreme depth the hairlines can share a compact gutter; no level or edge disappears.
  const insetLevelsByNodeId = useMemo(() => {
    const levels = new Map<string, number>();
    const pending = props.map.rootNodeIds.map(nodeId => ({ nodeId, visited: false }));
    while (pending.length > 0) {
      const entry = pending.pop()!;
      const node = props.map.nodesById.get(entry.nodeId);
      if (node === undefined) continue;
      if (!entry.visited) {
        pending.push({ nodeId: entry.nodeId, visited: true });
        for (const nodeId of node.childNodeIds) pending.push({ nodeId, visited: false });
        continue;
      }
      const childLevels = node.childNodeIds.reduce((deepest, nodeId) => Math.max(deepest, levels.get(nodeId) ?? 0), 0);
      const indented = node.childNodeIds.length > 0 && props.presentNode?.(node).appearance !== 'lane';
      levels.set(entry.nodeId, childLevels + (indented ? 1 : 0));
    }
    return levels;
  }, [props.map, props.presentNode]);

  // A name wraps between its words, never inside one, so its longest word is the least width it can have.
  const wordWidthByNodeId = useMemo(() => {
    const fontSize = HAPPIER_WORK_TEXT[compact ? 'mapLabelCompact' : 'mapLabel'].fontSize * metricScale;
    return new Map(props.map.nodes.map(node => [node.nodeId, measureLongestWord(node.label, fontSize)]));
  }, [compact, metricScale, props.map]);

  // The narrowest a node still reads at: its own longest word and the lane floor, or its widest path down with
  // each frame's padding and each rail indent along it.
  const neededWidthByNodeId = useMemo(() => {
    const needed = new Map<string, number>();
    const visit = (nodeId: string): number => {
      const known = needed.get(nodeId);
      if (known !== undefined) return known;
      const node = props.map.nodesById.get(nodeId);
      if (node === undefined) return HAPPIER_WORK_MAP_LANE_MIN_WIDTH;
      needed.set(nodeId, HAPPIER_WORK_MAP_LANE_MIN_WIDTH);
      const presentation = props.presentNode?.(node) ?? DEFAULT_PRESENTATION;
      const appearance = presentation.appearance ?? 'card';
      const padding = appearance === 'frame' ? 2 * g.framePadding : 0;
      // Lanes inside a lane stack there, on a rail as well.
      const indent = appearance !== 'lane' && node.childNodeIds.length > 0 ? g.railIndent : 0;
      const own = Math.max(HAPPIER_WORK_MAP_LANE_MIN_WIDTH,
        (wordWidthByNodeId.get(nodeId) ?? 0) + g.markX - g.mark / 2 + g.cardPaddingRight + 2 * CARD_BORDER_WIDTH);
      const width = padding + node.childNodeIds.reduce((widest, childNodeId) => Math.max(widest, indent + visit(childNodeId)), own);
      needed.set(nodeId, width);
      return width;
    };
    for (const nodeId of props.map.nodesById.keys()) visit(nodeId);
    return needed;
  }, [g, props.map, props.presentNode, wordWidthByNodeId]);

  /** The producer's grammar for a node, with a comparison's state tone over it. */
  const presentationFor = (node: TNode): HappierWorkMapNodePresentation => {
    const grammar = props.presentNode?.(node) ?? DEFAULT_PRESENTATION;
    const tone = props.nodeStatus?.get(node.nodeId)?.tone;
    return tone === undefined ? grammar : { ...grammar, tone };
  };
  /** An editable list's connections, 0 (before the first item) to count (after the last). */
  const slotsFor = (node: TNode, presentation: HappierWorkMapNodePresentation): readonly ReactNode[] | null => {
    const count = node.childNodeIds.length;
    return editing && presentation.slots === true
      ? Array.from({ length: count + 1 }, (_, index) => props.renderSlot!({ parentNodeId: node.nodeId, index, count }) ?? null)
      : null;
  };
  /** One node's row (a card, a heading, a lane caption, a frame) with what it owns under it. */
  const nodeItem = (node: TNode, placement: Readonly<{
    presentation: HappierWorkMapNodePresentation;
    /** The row's width, its padding and border included; null until the map is measured. */
    rowWidth: number | null;
    inLane?: boolean;
    compressed?: boolean;
    framePadding?: number;
    scale?: number;
    rootSequencePosition?: number;
    frameStyle?: ViewStyle | readonly (ViewStyle | null)[];
    labelColor?: string;
    labelRole?: HappierWorkTextRole;
    rowStyle?: HappierStyleProp;
    hidesLabelDetail?: boolean;
    controlsLead?: boolean;
    children?: ReactNode;
    joinCaption?: ReactNode;
  }>): ReactElement => {
    const { presentation, rowWidth } = placement;
    const inLane = placement.inLane === true;
    const status = props.nodeStatus?.get(node.nodeId);
    const appearance = presentation.appearance ?? 'card';
    const readOnly = props.onOpen === undefined;
    const disabled = readOnly || props.isNodeDisabled?.(node) === true;
    const detailRole = compact ? 'mapDetailCompact' : 'mapDetail';
    const controls = editing ? props.renderControls?.(node) ?? null : null;
    const rowPadding = appearance === 'card'
      ? g.markX - g.mark / 2 + g.cardPaddingRight + 2 * CARD_BORDER_WIDTH
        + (controls === null || controlsOnHover ? 0 : HAPPIER_ICON_BUTTON_SIZE)
      : appearance === 'lane' ? 2 * theme.spacing.small : g.markX - 9 + theme.spacing.xsmall;
    // The row's own padding and border are this renderer's; the leading slot's width is the producer's,
    // and the row reads it as drawn (`WorkMapItem`) to decide whether the name keeps its readable width.
    const copyRoom = rowWidth === null ? null : Math.max(0, rowWidth - rowPadding);
    const leadingGap = appearance === 'card' ? g.cardGap : appearance === 'lane' ? theme.spacing.xsmall : theme.spacing.small;
    // A compact map keeps each node to its title and state (lab `.wm.sm` hides the second line), and so
    // does a lane: its card is narrow, so the fact line would only truncate (lab `map-M2`). Stacked
    // lanes (a phone, `phone-P5m`) are full width again and keep it.
    const subtitle = compact || inLane ? null : props.renderSubtitle?.(node) ?? null;
    return (
      <WorkMapItem
        key={node.nodeId}
        node={node}
        presentation={presentation}
        selection={selection}
        readOnly={readOnly}
        disabled={disabled}
        accessibilityLabel={status === undefined ? props.accessibilityLabelForNode(node)
          : `${props.accessibilityLabelForNode(node)}, ${status.label}`}
        onOpen={openNode}
        theme={theme}
        Text={Text}
        styles={styles}
        testIDPrefix={testIDPrefix}
        compact={compact}
        inLane={inLane}
        compressed={placement.compressed === true}
        copyRoom={copyRoom}
        // A frame on the spine is a card wide: its short heading keeps its fact beside it (lab `.wc-grp.err .eh`).
        // Its longest word stays whole beside the mark, or the name drops under it.
        copyFloor={Math.max(appearance === 'card' || (spine && appearance === 'frame')
          ? laneCardCopyFloor : HAPPIER_WORK_MAP_LANE_MIN_WIDTH, appearance === 'card' ? wordWidthByNodeId.get(node.nodeId) ?? 0 : 0)}
        besideStatusCopyFloor={HAPPIER_WORK_MAP_LANE_MIN_WIDTH}
        leadingGap={leadingGap}
        leadingMinWidth={appearance === 'card' ? g.mark : GLYPH_MIN_WIDTH}
        framePadding={placement.framePadding ?? 0}
        scale={placement.scale ?? 1}
        rootSequencePosition={placement.rootSequencePosition}
        frameStyle={placement.frameStyle}
        labelColor={placement.labelColor}
        labelRole={placement.labelRole}
        rowStyle={placement.rowStyle}
        hidesLabelDetail={placement.hidesLabelDetail}
        controlsLead={placement.controlsLead}
        leading={props.renderLeading?.(node) ?? null}
        rowDecoration={props.renderRowDecoration?.(node)}
        labelEditor={editing ? props.renderLabel?.(node) : undefined}
        onNodeKeyDown={editing ? props.onNodeKeyDown : undefined}
        controls={controls}
        controlsOnHover={controlsOnHover}
        // On the spine a card or frame holds its fact on a second line (lab `canvas-authoring`); a caption at a bus keeps one line.
        detailBelow={spine && (appearance === 'card' || appearance === 'frame')}
        subtitle={subtitle}
        status={status === undefined ? props.renderStatus?.(node) : (
          <Text role={detailRole} strong={status.tone !== undefined && status.tone !== 'neutral'}
            style={{ color: resolveHappierWorkStatusWordColor(status.tone ?? 'neutral', theme.colors) ?? theme.colors.secondaryText }}>
            {status.label}
          </Text>
        )}
        detail={props.renderDetail?.(node)}
        cardBody={props.renderCardBody?.(node) ?? null}
        children={placement.children ?? null}
        joinCaption={placement.joinCaption}
      />
    );
  };

  // Visits in depth-first declared order, so reading order and connectors match.
  const renderNode = (nodeId: string, inLane = false, availableWidth = width, compressed = false, rootSequencePosition?: number): ReactElement | null => {
    const node = props.map.nodesById.get(nodeId);
    if (node === undefined) return null;
    const presentation = presentationFor(node);
    const appearance = presentation.appearance ?? 'card';
    // Keep the approved anatomy while it fits alongside the remaining hairlines. Thereafter spend
    // half the spare budget here and leave half for deeper levels: progressively smaller insets,
    // never a flattened branch. Frame padding and its rail compress together, preserving grouping.
    const ordinaryPadding = appearance === 'frame' ? g.framePadding : 0;
    const ordinaryIndent = appearance !== 'lane' && node.childNodeIds.length > 0 ? g.railIndent : 0;
    const ordinaryInset = 2 * ordinaryPadding + ordinaryIndent;
    const levels = insetLevelsByNodeId.get(nodeId) ?? 0;
    const budget = availableWidth === null ? null : Math.max(0, availableWidth - HAPPIER_WORK_MAP_LANE_MIN_WIDTH);
    const minimumInset = budget === null || levels === 0 ? 0 : Math.min(StyleSheet.hairlineWidth, budget / levels);
    const scale = budget === null || ordinaryInset === 0
      || ordinaryInset + minimumInset * Math.max(0, levels - 1) <= budget
      ? 1
      : (minimumInset + Math.max(0, budget - minimumInset * levels) / 2) / ordinaryInset;
    const framePadding = ordinaryPadding * scale;
    const rowWidth = availableWidth === null ? null : availableWidth - 2 * framePadding;
    const indent = ordinaryIndent * scale;
    const railGeometry = scale === 1 ? null : { left: (g.markX - g.railIndent) * scale };
    const compressedNode = compressed || scale < 1;
    const alternatives = presentation.alternatives;
    const join = presentation.join;
    // Between two alternatives sits their dashed rule, so each gap holds it as well as the lane gaps.
    const laneGutter = alternatives === undefined ? LANE_GAP : 2 * LANE_GAP + ALTERNATIVE_RULE_WIDTH;
    const lanes = !list && presentation.childLayout === 'lanes'
      && node.childNodeIds.length > 1
      && lanesFit(node.childNodeIds, rowWidth, laneGutter);
    const detailRole = compact ? 'mapDetailCompact' : 'mapDetail';
    const alternativeWord = (key: string, stacked: boolean) => alternatives === undefined ? null : (
      <View key={`or:${key}`} testID={`${testIDPrefix}-or-${key}`} style={stacked ? styles.alternativeStacked : styles.alternativeRule}>
        {stacked ? null : <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.alternativeDash} />}
        <Text role={detailRole} style={{ color: theme.colors.mutedText }}>{alternatives}</Text>
        {stacked ? null : <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.alternativeDash} />}
      </View>
    );
    const count = node.childNodeIds.length;
    const slots = slotsFor(node, presentation);
    const stackRail = appearance === 'lane' ? g.markX : railGeometry?.left ?? g.markX - g.railIndent;
    const trailingSlot = slots?.[count] ?? null;

    const children = count === 0 ? (slots === null || slots[0] === null ? null : (
      // An empty list keeps its one place to add, inline under its owner.
      <View testID={`${testIDPrefix}-group-${node.nodeId}`} style={appearance === 'lane' ? styles.laneStack : styles.sequence}>
        {slots[0]}
      </View>
    )) : lanes ? (
      <WorkMapLanes
        testID={`${testIDPrefix}-group-${node.nodeId}`}
        accessibilityLabel={formatHappierWorkMapNodeName(node)}
        count={node.childNodeIds.length}
        density={density}
        styles={styles}
        bus={alternatives === undefined}
        joined={join !== undefined}
      >
        {node.childNodeIds.flatMap((childNodeId, index) => [
          index === 0 ? null : alternativeWord(childNodeId, false),
          <View key={childNodeId} style={styles.lane}>
            {/* The last lane's stub is the bus's own elbow. */}
            {alternatives === undefined && index < count - 1 ? (
              <View
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                style={styles.laneStub}
              />
            ) : null}
            {renderNode(childNodeId, true, rowWidth === null ? null : (rowWidth - laneGutter * (node.childNodeIds.length - 1)) / node.childNodeIds.length, compressedNode)}
            {join === undefined ? null : (
              <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.laneJoinRail}>
                <View style={[styles.laneJoinRailLine, index === count - 1 ? styles.laneJoinRailLineLast : null]} />
              </View>
            )}
          </View>,
        ])}
      </WorkMapLanes>
    ) : (
      <View
        testID={`${testIDPrefix}-group-${node.nodeId}`}
        accessibilityRole="list"
        accessibilityLabel={formatHappierWorkMapNodeName(node)}
        style={appearance === 'lane' ? styles.laneStack : [styles.sequence, scale === 1 ? null : { paddingLeft: indent }]}
      >
        {node.childNodeIds.map((childNodeId, index) => {
          const last = index === count - 1;
          // After the last item the rail runs on to its trailing connection instead of ending at the tick.
          const trailing = last && trailingSlot !== null;
          return (
          <View key={childNodeId} style={[appearance === 'lane' ? null : styles.sequenceItem, trailing ? styles.slotTrailing : null]}>
            {index === 0 ? null : alternativeWord(childNodeId, true)}
            {appearance === 'lane' ? (index === 0 ? null : <WorkMapSpine style={styles.spine} />) : (
              <>
                <View
                  testID={`${testIDPrefix}-rail-${childNodeId}`}
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                  style={[last && !trailing
                    ? [styles.railEnd, index === 0 ? styles.railEndFirst : null, scale === 1 ? null : { width: (g.railIndent - g.markX) * scale }]
                    : [styles.rail, index === 0 ? styles.railFirst : null, trailing ? { bottom: g.stepGap / 2 } : null], railGeometry]}
                />
                {/* The last child's elbow already turns into its card; the others branch off the running rail. */}
                {last && !trailing ? null : (
                  <View
                    accessibilityElementsHidden
                    importantForAccessibility="no-hide-descendants"
                    style={[styles.tick, scale === 1 ? null : { ...railGeometry, width: (g.railIndent - g.markX) * scale }]}
                  />
                )}
              </>
            )}
            {slotPoint(`${node.nodeId}:${index}`, slots?.[index], { left: stackRail, top: -(index === 0 ? g.itemGap : g.stepGap) / 2 })}
            {renderNode(childNodeId, inLane, rowWidth === null ? null : rowWidth - indent, compressedNode)}
            {trailing && appearance === 'lane' ? <WorkMapSpine style={styles.slotTrailingSpine} /> : null}
            {trailing ? slotPoint(`${node.nodeId}:${count}`, trailingSlot, { left: stackRail, bottom: g.stepGap / 2 }) : null}
          </View>
          );
        })}
      </View>
    );

    const joinCaption = join === undefined || children === null ? null : (
      <View testID={`${testIDPrefix}-join-${node.nodeId}`} style={lanes ? styles.join : [styles.join, styles.joinStacked]}>
        {lanes ? <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.joinRail} /> : null}
        <Text role={detailRole} style={{ color: theme.colors.secondaryText }}>{join}</Text>
      </View>
    );

    return nodeItem(node, {
      presentation, rowWidth, inLane, compressed: compressedNode, framePadding, scale, rootSequencePosition, children, joinCaption,
    });
  };

  /** Connections use the producer's root indices even when the handlers render after the footer. */
  const renderRootSlot = (index: number) =>
    props.renderSlot!({ parentNodeId: null, index, count: props.map.rootNodeIds.length }) ?? null;
  const renderEditableRoots = (): ReactNode => {
    const steps = spineRoots?.steps ?? props.map.rootNodeIds.map((nodeId, index) => ({ nodeId, index }));
    if (steps.length === 0) return renderRootSlot(0);
    const lastIndex = steps[steps.length - 1]!.index + 1;
    const tail = renderRootSlot(lastIndex);
    const hasHeader = props.header !== undefined && props.header !== null;
    return steps.map(({ nodeId, index }, position) => {
      const slot = renderRootSlot(index);
      const trailing = position === steps.length - 1 && tail !== null;
      const leading = position === 0 && hasHeader && slot !== null;
      return (
        <View key={nodeId} style={trailing ? styles.slotTrailing : null}>
          {leading ? <WorkMapSpine style={styles.spine} /> : null}
          {position === 0 && !leading ? null : slotPoint(`root:${index}`, slot, { left: g.markX, top: -g.stepGap / 2 })}
          {renderNode(nodeId, false, width, false, position)}
          {trailing ? <WorkMapSpine style={styles.slotTrailingSpine} /> : null}
          {trailing ? slotPoint(`root:${lastIndex}`, tail, { left: g.markX, bottom: g.stepGap / 2 }) : null}
        </View>
      );
    });
  };

  // ── The editable Canvas on its spine (lab `canvas-authoring`) ──────────────────────────────────────
  const S = WORK_MAP_SPINE;
  const spineStyles = useMemo(() => createWorkMapSpineStyles(theme), [theme]);
  const presentationOfId = (nodeId: string): HappierWorkMapNodePresentation => {
    const node = props.map.nodesById.get(nodeId);
    return node === undefined ? DEFAULT_PRESENTATION : presentationFor(node);
  };
  /** A vertical line at `x`, decorative. */
  const spineLine = (x: number, position: ViewStyle, line: ViewStyle = spineStyles.line): ReactNode => (
    <WorkMapSpine style={{ ...line, left: x - SPINE_STROKE / 2, width: SPINE_STROKE, ...position }} />
  );
  /** One connection of a list: its stretch of the spine, and the producer's slot at its point. */
  const spineConnection = (key: string, x: number, height: number, slot: ReactNode, slotY: number,
    drawing: Readonly<{ line?: ViewStyle; stopsAtSlot?: boolean }> = {}): ReactElement => (
    <View key={`connection:${key}`} style={{ height }}>
      {spineLine(x, drawing.stopsAtSlot === true ? { top: 0, height: slotY } : { top: 0, bottom: 0 }, drawing.line)}
      {slotPoint(key, slot, { left: x, top: slotY })}
    </View>
  );
  const SPINE_LEAD = { height: S.frameLead, slotY: S.frameLead / 2 };
  const SPINE_TRAIL = { height: S.trail, slotY: S.trail / 2 };
  // Inside a frame nothing follows the last place to add, so the line stops there.
  const SPINE_FRAME_TRAIL = { height: S.frameTrail, slotY: S.frameTrailSlot, stopsAtSlot: true };
  const SPINE_BESIDE_TRAIL = { height: S.besideTrail, slotY: S.frameTrailSlot, stopsAtSlot: true };

  /** A list on one spine at `extent.l`: each item hangs on it, a connection (and its slot) between each two. */
  const renderSpineColumn = (key: string, label: string | null, nodeIds: readonly string[], extent: WorkMapSpineExtent,
    slots: readonly ReactNode[] | null, ends: Readonly<{
      lead?: Readonly<{ height: number; slotY: number }>;
      trail?: Readonly<{ height: number; slotY: number; always?: boolean; stopsAtSlot?: boolean }>;
      /** The list's own line in place of the map's ink (an error branch's rose). */
      line?: ViewStyle;
    }>): ReactElement => {
    const count = nodeIds.length;
    const x = extent.l;
    const drawing = ends.line === undefined ? {} : { line: ends.line };
    if (count === 0) {
      const place = slots?.[0] ?? null;
      return (
        <View key={key} testID={`${testIDPrefix}-group-${key}`} style={{ width: extent.l + extent.r }}>
          {place === null ? <View style={{ height: S.emptyHeight }}>{spineLine(x, { top: 0, bottom: 0 })}</View> : (
            // An empty list keeps its one place to add, a card's size on the spine (lab `.wc-slot`).
            <View style={[spineStyles.empty, { marginLeft: x - S.card / 2, width: S.card }]}>{place}</View>
          )}
        </View>
      );
    }
    const trailingSlot = slots?.[count] ?? null;
    return (
      <View key={key} testID={`${testIDPrefix}-group-${key}`} style={{ width: extent.l + extent.r }}
        {...(label === null ? {} : { accessibilityRole: 'list' as const, accessibilityLabel: label })}>
        {ends.lead ? spineConnection(`${key}:0`, x, ends.lead.height, slots?.[0] ?? null, ends.lead.slotY, drawing) : null}
        {nodeIds.map((nodeId, index) => {
          const measured = spineMeasure!.node(nodeId);
          return (
            <Fragment key={nodeId}>
              {index === 0 ? null : spineConnection(`${key}:${index}`, x, S.gap, slots?.[index] ?? null, S.gap / 2, drawing)}
              <View style={{ marginLeft: x - measured.l, width: measured.l + measured.r }}>{renderSpineNode(nodeId, measured)}</View>
            </Fragment>
          );
        })}
        {ends.trail && (trailingSlot !== null || ends.trail.always === true)
          ? spineConnection(`${key}:${count}`, x, ends.trail.height, trailingSlot, ends.trail.slotY,
            { ...drawing, stopsAtSlot: ends.trail.stopsAtSlot === true })
          : null}
      </View>
    );
  };

  /** A frame's own ground, and how a shown Run left it: gone through it is stronger, never reached it is quiet. */
  const spineRunFrame = (presentation: HappierWorkMapNodePresentation): readonly (ViewStyle | null)[] => [
    presentation.failurePath !== true ? null : presentation.muted === true ? spineStyles.failureFrameQuiet : spineStyles.failureFrame,
    presentation.reached !== true ? null : presentation.failurePath === true ? spineStyles.failureFrameReached : spineStyles.frameReached,
  ];

  /** A step's own handler beside it: a frame on its own spine (lab `.wc-grp.err`). */
  const renderSpineBeside = (nodeId: string): ReactElement | null => {
    const node = props.map.nodesById.get(nodeId);
    if (node === undefined) return null;
    const presentation = presentationFor(node);
    const frameWidth = spineMeasure!.besideWidth(nodeId);
    return (
      <View key={nodeId} style={{ width: frameWidth }}>
        {nodeItem(node, {
          presentation,
          rowWidth: frameWidth - 2,
          labelRole: 'mapHeadingCompact',
          rowStyle: spineStyles.besideHead,
          frameStyle: [styles.frame, spineStyles.besideFrame, ...spineRunFrame(presentation)],
          ...(presentation.failurePath === true ? { labelColor: theme.colors.danger.textForeground ?? theme.colors.danger.foreground } : {}),
          // Its heading leads straight into its first step (lab `.wc-grp.err`): the place to add is after each.
          children: (
            <View style={spineStyles.besideBody}>
              {renderSpineColumn(node.nodeId, formatHappierWorkMapNodeName(node), node.childNodeIds,
                spineMeasure!.column(node.childNodeIds), slotsFor(node, presentation),
                { trail: SPINE_BESIDE_TRAIL, ...(presentation.failurePath === true ? { line: spineStyles.failureLine } : {}) })}
            </View>
          ),
        })}
      </View>
    );
  };

  /** Side-by-side lanes (or a condition's alternatives) as columns under one bus, rejoined by a bar. */
  const renderSpineLanes = (node: TNode, presentation: HappierWorkMapNodePresentation, extent: WorkMapSpineExtent): ReactElement => {
    const { extents: laneExtents, total } = spineMeasure!.lanes(node.nodeId);
    const question = presentation.alternatives !== undefined;
    const blockLeft = extent.l - total / 2;
    const laneXs: number[] = [];
    let cursor = 0;
    for (const laneExtent of laneExtents) {
      laneXs.push(cursor + laneExtent.l);
      cursor += laneExtent.l + laneExtent.r + S.laneGap;
    }
    // The bus runs from the outermost lane on each side to the spine it hangs from; an outer lane turns its corner.
    const parentX = total / 2;
    const radius = S.elbow;
    const busOf = (xs: readonly number[]) => {
      const firstX = Math.min(parentX, ...xs);
      const lastX = Math.max(parentX, ...xs);
      const leftTurns = firstX < parentX - 0.5;
      const rightTurns = lastX > parentX + 0.5;
      return { firstX, lastX, leftTurns, rightTurns,
        turns: (x: number) => (leftTurns && x === firstX) || (rightTurns && x === lastX) };
    };
    const head = busOf(laneXs);
    // A lane that ends the run never reaches the bar under the lanes.
    const goesOn = node.childNodeIds.map((laneNodeId) => {
      const lane = props.map.nodesById.get(laneNodeId);
      const lastNodeId = lane?.childNodeIds[lane.childNodeIds.length - 1];
      return lastNodeId === undefined || presentationOfId(lastNodeId).ends !== true;
    });
    const rejoin = busOf(laneXs.filter((_, index) => goesOn[index]));
    const bar = ({ firstX, lastX, leftTurns, rightTurns }: ReturnType<typeof busOf>, offset: number, edge: 'top' | 'bottom'): ReactNode => {
      const barLeft = leftTurns ? firstX + radius : parentX;
      const barRight = rightTurns ? lastX - radius : parentX;
      return (
        <>
          {barRight > barLeft ? <WorkMapSpine style={{ ...spineStyles.line, left: offset + barLeft, width: barRight - barLeft, height: SPINE_STROKE, [edge]: 0 }} /> : null}
          {leftTurns ? <WorkMapSpine style={{
            ...spineStyles.elbow, left: offset + firstX - SPINE_STROKE / 2, [edge]: 0, width: radius, height: radius,
            borderLeftWidth: SPINE_STROKE, [edge === 'top' ? 'borderTopWidth' : 'borderBottomWidth']: SPINE_STROKE,
            [edge === 'top' ? 'borderTopLeftRadius' : 'borderBottomLeftRadius']: radius,
          }} /> : null}
          {rightTurns ? <WorkMapSpine style={{
            ...spineStyles.elbow, left: offset + lastX - radius + SPINE_STROKE / 2, [edge]: 0, width: radius, height: radius,
            borderRightWidth: SPINE_STROKE, [edge === 'top' ? 'borderTopWidth' : 'borderBottomWidth']: SPINE_STROKE,
            [edge === 'top' ? 'borderTopRightRadius' : 'borderBottomRightRadius']: radius,
          }} /> : null}
        </>
      );
    };
    return (
      <View>
        {question ? (
          <View style={{ marginLeft: extent.l - S.card / 2, width: S.card }}>
            {nodeItem(node, { presentation: { ...presentation, appearance: 'card' }, rowWidth: S.card })}
          </View>
        ) : null}
        {spineConnection(`${node.nodeId}:head`, extent.l, question ? S.conditionHead : S.head, null, 0)}
        <View
          testID={`${testIDPrefix}-group-${node.nodeId}`}
          accessibilityRole="list"
          accessibilityLabel={formatHappierWorkMapNodeName(node)}
          style={[spineStyles.lanes, { marginLeft: blockLeft, width: total }]}
        >
          {bar(head, 0, 'top')}
          {/* Side by side names itself left of the first lane's line (lab `.wc-lbl.par`), over that lane's own card. */}
          {question ? null : (
            <View pointerEvents="box-none" style={[spineStyles.busLabel, { right: total - laneXs[0]! + S.labelGap }]}>
              {nodeItem(node, { presentation, rowWidth: null, labelRole: 'mapSpineAlternative', labelColor: theme.colors.secondaryText,
                rowStyle: spineStyles.busPill, hidesLabelDetail: true, controlsLead: true })}
            </View>
          )}
          {node.childNodeIds.map((laneNodeId, index) => {
            const laneNode = props.map.nodesById.get(laneNodeId);
            if (laneNode === undefined) return null;
            const laneExtent = laneExtents[index]!;
            const lanePresentation = presentationFor(laneNode);
            const captioned = (lanePresentation.appearance ?? 'card') === 'lane';
            const laneSlots = captioned ? slotsFor(laneNode, lanePresentation) : null;
            const laneChildren = laneNode.childNodeIds;
            return (
              <View key={laneNodeId} style={{ width: laneExtent.l + laneExtent.r }}>
                <View style={{ minHeight: S.drop }}>
                  {spineLine(laneExtent.l, { top: head.turns(laneXs[index]!) ? radius : 0, bottom: 0 })}
                  {captioned ? (
                    <View style={[spineStyles.laneLabel, { marginLeft: laneExtent.l + S.labelGap - theme.spacing.small, maxWidth: laneExtent.r + S.laneGap / 2 }]}>
                      {nodeItem(laneNode, { presentation: lanePresentation, rowWidth: null, inLane: true,
                        ...(question ? { labelRole: 'mapSpineAlternative' } : { labelRole: 'mapSpineLane', labelColor: theme.colors.text }) })}
                    </View>
                  ) : null}
                  {captioned && laneChildren.length > 0 ? slotPoint(`${laneNodeId}:0`, laneSlots?.[0] ?? null, { left: laneExtent.l, top: S.drop / 2 + 4 }) : null}
                </View>
                {captioned
                  ? renderSpineColumn(laneNodeId, null, laneChildren, laneExtent, laneSlots, goesOn[index] ? { trail: SPINE_TRAIL } : {})
                  : renderSpineNode(laneNodeId, laneExtent)}
                {goesOn[index] ? <View style={spineStyles.laneRest}>{spineLine(laneExtent.l, { top: 0, bottom: 0 })}</View> : null}
              </View>
            );
          })}
        </View>
        <View style={{ height: S.join }}>
          {laneXs.map((laneX, index) => (
            goesOn[index] ? <Fragment key={index}>{spineLine(blockLeft + laneX, { top: 0, bottom: rejoin.turns(laneX) ? radius : 0 })}</Fragment> : null
          ))}
          {bar(rejoin, blockLeft, 'bottom')}
        </View>
      </View>
    );
  };

  /** One node on its spine, `extent` wide with the spine at `extent.l`. */
  function renderSpineNode(nodeId: string, extent: WorkMapSpineExtent): ReactElement | null {
    const node = props.map.nodesById.get(nodeId);
    if (node === undefined) return null;
    const presentation = presentationFor(node);
    const appearance = presentation.appearance ?? 'card';
    const label = formatHappierWorkMapNodeName(node);
    if (presentation.childLayout === 'lanes' && node.childNodeIds.length > 0) return renderSpineLanes(node, presentation, extent);
    if (appearance === 'frame') {
      return nodeItem(node, {
        presentation,
        // The heading stands over the frame's steps: a frame that branches wide would lead with it off a phone's screen.
        rowWidth: S.card,
        rowStyle: { marginLeft: extent.l - S.framePadding - S.card / 2, width: S.card },
        frameStyle: [styles.frame, spineStyles.frame, ...spineRunFrame(presentation)],
        // A step's frame (a loop) holds a place before its first step; what runs after the run leads straight in.
        children: renderSpineColumn(node.nodeId, label, node.childNodeIds,
          { l: extent.l - S.framePadding, r: extent.r - S.framePadding }, slotsFor(node, presentation),
          presentation.afterRun === undefined ? { lead: SPINE_LEAD, trail: SPINE_FRAME_TRAIL } : { trail: SPINE_FRAME_TRAIL }),
      });
    }
    if (appearance === 'lane') {
      return renderSpineColumn(node.nodeId, label, node.childNodeIds, extent, slotsFor(node, presentation), { trail: SPINE_TRAIL });
    }
    const beside = node.childNodeIds.filter((childNodeId) => presentationOfId(childNodeId).beside === true);
    const below = node.childNodeIds.filter((childNodeId) => presentationOfId(childNodeId).beside !== true);
    const card = nodeItem(node, { presentation, rowWidth: S.card });
    if (beside.length === 0 && below.length === 0) {
      return <View style={{ marginLeft: extent.l - S.card / 2, width: S.card }}>{card}</View>;
    }
    return (
      <View>
        <View style={[spineStyles.besideRow, { marginLeft: extent.l - S.card / 2 }]}>
          {/* The spine runs on behind the card while its handler beside it is the taller. */}
          {beside.length > 0 ? spineLine(S.card / 2, { top: S.cardMinHeight / 2, bottom: 0 }) : null}
          <View style={{ width: S.card }}>{card}</View>
          {beside.length > 0 ? (
            <>
              <View style={{ width: S.besideGap, height: S.cardMinHeight }}>
                <WorkMapSpine style={{ ...spineStyles.failureLine, left: 0, right: 0, top: (S.cardMinHeight - SPINE_STROKE) / 2, height: SPINE_STROKE }} />
              </View>
              {/* The handler's heading meets the line from the card's middle. */}
              <View style={{ marginTop: (S.cardMinHeight - S.besideHead) / 2, gap: S.gap / 2 }}>
                {beside.map(renderSpineBeside)}
              </View>
            </>
          ) : null}
        </View>
        {below.length > 0 ? (
          <>
            {spineConnection(`${node.nodeId}:below`, extent.l, S.gap, null, 0)}
            {renderSpineColumn(`${node.nodeId}:below`, label, below, extent, null, {})}
          </>
        ) : null}
      </View>
    );
  }

  /** The run's steps down the spine; each connection carries the roots' slot at its place among all the roots. */
  const renderSpineRoots = (): ReactElement => {
    const { steps, half } = spineRoots!;
    const slots = steps.map(({ index }) => renderRootSlot(index));
    slots.push(renderRootSlot(steps.length === 0 ? 0 : steps[steps.length - 1]!.index + 1));
    const hasHeader = props.header !== undefined && props.header !== null;
    return renderSpineColumn('root', null, steps.map(({ nodeId }) => nodeId), { l: half, r: half }, slots, {
      ...(hasHeader ? { lead: { height: S.gap, slotY: S.gap / 2 } } : {}),
      trail: { height: S.rootTrail, slotY: S.rootTrail / 2 - 2, always: true },
    });
  };

  /** What runs after the run stays under one captioned rule at either width. */
  const renderAfterRun = (): ReactElement | null => {
    if (spineRoots === null) return null;
    const { afterRun, afterRunTotal } = spineRoots;
    const first = afterRun[0];
    if (first === undefined) return null;
    const caption = presentationOfId(first.nodeId).afterRun ?? '';
    const detailRole = compact ? 'mapDetailCompact' : 'mapDetail';
    return (
      <View testID={`${testIDPrefix}-after-run`} accessibilityRole="list" accessibilityLabel={caption}
        style={[spineStyles.afterRun, spine ? { width: afterRunTotal } : null]}>
        <View style={spineStyles.afterRunRule}>
          <WorkMapSpine style={spineStyles.afterRunLine} />
          <Text role={spine ? 'mapSpineCaption' : detailRole} style={{ color: theme.colors.mutedText }}>{caption}</Text>
          <WorkMapSpine style={spineStyles.afterRunLine} />
        </View>
        <View style={spine ? spineStyles.afterRunFrames : styles.container}>
          {afterRun.map(({ nodeId, width: frameWidth }) => spine ? (
            <View key={nodeId} style={{ width: frameWidth }}>{renderSpineNode(nodeId, { l: frameWidth / 2, r: frameWidth / 2 })}</View>
          ) : renderNode(nodeId))}
        </View>
      </View>
    );
  };

  return (
    <View testID={testIDPrefix} accessibilityRole="list"
      style={spine ? [styles.container, spineStyles.map, intrinsicWidth === null ? null : { width: intrinsicWidth }] : styles.container}
      onLayout={intrinsicWidth === null ? onLayout : undefined}
      {...{ dataSet: { mode, layout: list ? 'list' : spine ? 'spine' : 'map' } }}>
      {/* On the spine the header keeps the run frame's width, so the spine leaves from under its middle; stacked, it
          fills the column its cards fill. One holder in both, so crossing between them never remounts it. */}
      {props.header === undefined || props.header === null ? null
        : <View style={spine ? spineStyles.header : null}>{props.header}</View>}
      {spine ? renderSpineRoots() : props.rootLayout === 'sequence' && props.map.relationships === 'authored'
        ? editing ? renderEditableRoots() : props.map.rootNodeIds.map((rootNodeId, index) => renderNode(rootNodeId, false, width, false, index))
        : props.map.rootNodeIds.map((rootNodeId) => renderNode(rootNodeId))}
      {props.footer}
      {renderAfterRun()}
    </View>
  );
}

/** The spine's connector width (lab `.wc-edges path`): stronger than a card's edge, since the lines carry the flow. */
const SPINE_STROKE = 1.5;

/** The editable Canvas's spine styles: its connectors, frames, empty places and labels at the bus. */
function createWorkMapSpineStyles(theme: HappierWorkTheme) {
  const S = WORK_MAP_SPINE;
  const failure = theme.colors.danger.foreground;
  // The connections carry the flow, so they read stronger than a card's edge (lab `--wc-edge`).
  const ink = softenHappierWorkColor(theme.colors.text, 0.22) ?? theme.colors.border;
  return {
    map: { alignItems: 'center', gap: 0 } satisfies ViewStyle,
    header: { width: '100%', maxWidth: S.runFrame } satisfies ViewStyle,
    line: { position: 'absolute', backgroundColor: ink } satisfies ViewStyle,
    elbow: { position: 'absolute', borderColor: ink } satisfies ViewStyle,
    failureLine: { position: 'absolute', backgroundColor: softenHappierWorkColor(failure, 0.7) ?? failure } satisfies ViewStyle,
    // The frame's edge takes its share of the padding, so its cards keep the measured width.
    frame: { padding: S.framePadding - 1, borderWidth: 1, borderColor: theme.colors.border } satisfies ViewStyle,
    besideFrame: { padding: 0, paddingBottom: S.besidePadding - 1, borderWidth: 1, borderColor: theme.colors.border } satisfies ViewStyle,
    besideBody: { marginLeft: S.besidePadding - 1 } satisfies ViewStyle,
    besideHead: { minHeight: S.besideHead, paddingLeft: S.besidePadding - 1, paddingRight: theme.spacing.small } satisfies ViewStyle,
    // A failure path's own ground (lab `.wc-grp.err`): rose at a whisper, its edge a little stronger.
    failureFrame: {
      backgroundColor: softenHappierWorkColor(failure, 0.04) ?? theme.colors.danger.background,
      borderColor: softenHappierWorkColor(failure, 0.22) ?? theme.colors.danger.border,
    } satisfies ViewStyle,
    failureFrameQuiet: {
      backgroundColor: softenHappierWorkColor(failure, 0.02) ?? theme.colors.danger.background,
      borderColor: softenHappierWorkColor(failure, 0.12) ?? theme.colors.danger.border,
    } satisfies ViewStyle,
    failureFrameReached: { borderColor: softenHappierWorkColor(failure, 0.45) ?? theme.colors.danger.border } satisfies ViewStyle,
    frameReached: { borderColor: ink } satisfies ViewStyle,
    besideRow: { flexDirection: 'row', alignItems: 'flex-start' } satisfies ViewStyle,
    empty: {
      height: S.emptyHeight, alignItems: 'center', justifyContent: 'center', borderRadius: theme.radii.card,
      borderWidth: 1, borderStyle: 'dashed', borderColor: ink,
    } satisfies ViewStyle,
    lanes: { flexDirection: 'row', alignItems: 'stretch', gap: S.laneGap } satisfies ViewStyle,
    laneLabel: { alignSelf: 'flex-start' } satisfies ViewStyle,
    laneRest: { flexGrow: 1, minHeight: 0 } satisfies ViewStyle,
    // Anchored at its end and as wide as its card at least, so its words never wrap.
    busLabel: { position: 'absolute', top: 1, width: S.card, flexDirection: 'row', justifyContent: 'flex-end' } satisfies ViewStyle,
    busPill: {
      minHeight: 22, gap: theme.spacing.xsmall, paddingLeft: 6, paddingRight: theme.spacing.small, borderRadius: 11,
      borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.palette.sheet,
    } satisfies ViewStyle,
    afterRun: { marginTop: S.afterRunLead, gap: S.afterRunGap } satisfies ViewStyle,
    afterRunRule: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.small } satisfies ViewStyle,
    afterRunLine: { flexGrow: 1, flexBasis: 0, height: SPINE_STROKE, backgroundColor: theme.colors.border } satisfies ViewStyle,
    afterRunFrames: { flexDirection: 'row', alignItems: 'flex-start', gap: S.laneGap } satisfies ViewStyle,
  };
}

/** A decorative connector: hidden from assistive technology, which reads the DOM order instead. */
function WorkMapSpine(props: Readonly<{ style: ViewStyle }>) {
  return <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={props.style} />;
}

/** Side-by-side lanes under one bus: the bus runs from the first lane's stub to the last one's. */
function WorkMapLanes(props: Readonly<{
  testID: string;
  accessibilityLabel: string;
  count: number;
  density: HappierWorkMapDensity;
  styles: WorkMapStyles;
  /** The bar the lanes hang from; alternatives hang from none. */
  bus: boolean;
  /** A second bar under the lanes, where they rejoin. */
  joined: boolean;
  children: ReactNode;
}>) {
  const { styles } = props;
  const { markX } = GEOMETRY[props.density];
  const [width, setWidth] = useState(0);
  const laneWidth = props.count > 0 ? (width - LANE_GAP * (props.count - 1)) / props.count : 0;
  return (
    <View
      testID={props.testID}
      accessibilityRole="list"
      accessibilityLabel={props.accessibilityLabel}
      style={[styles.lanes, props.joined ? styles.lanesJoined : null]}
      onLayout={(event) => {
        const next = Math.round(event.nativeEvent.layout.width);
        setWidth((current) => (current === next ? current : next));
      }}
    >
      {props.bus ? (
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={styles.leadStub}
        />
      ) : null}
      {props.bus && width > 0 ? (
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[styles.bus, { right: Math.max(0, laneWidth - markX) }]}
        />
      ) : null}
      {props.joined && width > 0 ? (
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[styles.joinBus, { right: Math.max(0, laneWidth - markX) }]}
        />
      ) : null}
      {props.children}
    </View>
  );
}
