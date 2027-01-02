import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Platform, ScrollView, StyleSheet, View, useWindowDimensions, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { Circle, Path } from 'react-native-svg';

import { useHappierCollectionRowFocus } from '../collection/rowFocus.js';
import { HappierDisclosureChevron } from '../collection/DisclosureChevron.js';
import { resolveHappierTreeConnector } from '../collection/treeConnector.js';
import { HappierDecorativeSvg } from '../content/DecorativeSvg.js';
import { HAPPIER_PAGE_METRICS } from '../layout/pageMetrics.js';
import { useHappierPrecisePointer } from '../interaction/precisePointer.js';
import type { HappierFocusable, HappierGestureResponderEvent, HappierLayoutChangeEvent } from '../portableTypes.js';
import { createMapSelection, type MapSelection } from './mapSelection.js';
import type { HappierWorkMapNode } from './workMap.js';
import { layoutFittedWorkMapGraph, layoutWorkMapGraph } from './workMapGraphLayout.js';
import { useWorkMapGraphEditing } from './useWorkMapGraphEditing.js';
import { WorkMapItem } from './WorkMapItem.js';
import type { HappierWorkMapViewProps, WorkMapStyles } from './WorkMapView.js';
import { resolveHappierWorkStatusWordColor } from './workStatus.js';
import type { HappierWorkHost, HappierWorkTheme } from './workTheme.js';

const NO_GROUPS: ReadonlySet<string> = new Set();

/** A closed card that opens in place stands on the edges of two more: there is something in it. */
const closedStackEdges = (ground: string, edge: string) => `0 4px 0 -1px ${ground}, 0 4px 0 0 ${edge}, 0 8px 0 -3px ${ground}, 0 8px 0 -2px ${edge}`;
const NO_EDGES = [] as const;
const EMPTY_NODE_PROJECTION = <TNode extends HappierWorkMapNode>(node: TNode) => node;
const CARD_WIDTH = 176;
const CARD_HEIGHT = 44;
const WINDOWED_CARD_COUNT = 60;
const GRAPH_INSET = 8;
/** Drawn whole, its lines carry the picture instead of standing behind a canvas of cards. */
const FITTED_LINE_WIDTH = 1.5;
const LOOSE_GAP = 46;
const LOOSE_NOTE_TOP = 18;
const LOOSE_COLUMN_GAP = 12;

type GraphLayout = ReturnType<typeof layoutWorkMapGraph>;
type CardGeometry = GraphLayout['cards'][number];
type MapFocusRequest = NonNullable<HappierWorkMapViewProps<HappierWorkMapNode>['focusRequest']>;
type CardInteraction<TNode extends HappierWorkMapNode> = Readonly<{
  focus: (nodeId: string, focused: boolean) => void;
  hover: (nodeId: string, hovered: boolean) => void;
  register: (nodeId: string, target: HappierFocusable | null) => void;
  keyDown: (node: TNode, key: string, event: unknown) => boolean;
}>;

function useCurrent<T>(value: T) {
  const ref = useRef(value);
  useLayoutEffect(() => { ref.current = value; }, [value]);
  return ref;
}

/** The line a closed group ends with, inset like the card's own content. */
const GROUP_FOOT_HEIGHT = 36;
/** A phase stands around the cards it holds: rounder and with more air than they are. */
const GROUP_INSET = 16;
const GROUP_ROW_STYLE = Object.freeze({ borderRadius: HAPPIER_PAGE_METRICS.sheetRadiusPx, paddingLeft: GROUP_INSET, paddingRight: GROUP_INSET });
const SPINE_DOT_RADIUS = 3;
const GROUP_FOOT_STYLE = Object.freeze({
  position: 'absolute' as const, left: GROUP_INSET, right: GROUP_INSET, bottom: 0, height: GROUP_FOOT_HEIGHT,
  flexDirection: 'row' as const, alignItems: 'center' as const, borderTopWidth: 1,
});

const STEPPED_BACK = 0.35;

const Card = memo(WorkMapGraphCard) as typeof WorkMapGraphCard;

function WorkMapGraphCard<TNode extends HappierWorkMapNode>(props: Readonly<{
  geometry: CardGeometry;
  node: TNode;
  expanded: boolean | undefined;
  narrow: boolean;
  view: HappierWorkMapViewProps<TNode>;
  selection: Pick<MapSelection, 'isSelected' | 'subscribe'>;
  interaction: CardInteraction<TNode>;
  styles: WorkMapStyles;
  theme: HappierWorkTheme;
  Text: HappierWorkHost['Text'];
  tabStop: boolean;
  targetColor: string | undefined;
  renderConnectionHandle: (nodeId: string) => ReactNode;
}>): ReactElement {
  const { geometry, expanded, narrow, view, theme, Text, interaction, node: sourceNode } = props;
  const useNode = view.useNode ?? EMPTY_NODE_PROJECTION<TNode>;
  const node = useNode(sourceNode);
  const group = expanded !== undefined;
  const status = view.nodeStatus?.get(node.nodeId);
  const grammar = view.presentNode?.(node);
  const label = view.accessibilityLabelForNode(node);
  const fitted = view.graphFit === 'width';
  const onOpen = (item: TNode, event: HappierGestureResponderEvent) => {
    if (group) view.onToggleGroup?.(item.nodeId);
    else view.onOpen?.(item, event);
  };
  const button = group ? view.onToggleGroup !== undefined : view.onOpen !== undefined;
  const slot = (content: ReactNode) => {
    if (typeof content !== 'string' && typeof content !== 'number') return content;
    return <Text role="mapDetailCompact" numberOfLines={1} style={{ color: theme.colors.secondaryText }}>{content}</Text>;
  };
  const trailing = status === undefined ? slot(view.renderStatus?.(node)) : (
    <Text role="mapDetailCompact" style={{ color: resolveHappierWorkStatusWordColor(status.tone ?? 'neutral', theme.colors) ?? theme.colors.secondaryText }}>
      {status.label}
    </Text>
  );
  const foot = expanded === false && node.foot === true ? slot(view.renderDetail?.(node)) : null;
  const inside = fitted && geometry.insideHeight ? view.renderInside?.(node) : null;
  const note = group || narrow ? slot(view.renderSubtitle?.(node)) : null;
  return (
    <View style={{ position: 'absolute', left: geometry.x, top: geometry.y, width: geometry.width, height: geometry.height, ...(grammar?.emphasis === 'back' ? { opacity: STEPPED_BACK } : {}) }}>
      <WorkMapItem
        node={node}
        presentation={{ ...grammar, appearance: 'card', tone: status?.tone ?? grammar?.tone }}
        selection={props.selection}
        readOnly={!button}
        disabled={view.isNodeDisabled?.(node) === true}
        accessibilityLabel={status === undefined ? label : `${label}, ${status.label}`}
        onOpen={onOpen}
        theme={theme}
        Text={Text}
        styles={props.styles}
        testIDPrefix={view.testIDPrefix}
        compact
        inLane={false}
        compressed={fitted}
        copyRoom={null}
        leadingGap={0}
        leadingMinWidth={0}
        copyFloor={0}
        besideStatusCopyFloor={0}
        framePadding={0}
        scale={1}
        rootSequencePosition={undefined}
        leading={view.renderLeading?.(node, narrow) ?? (group && button
          ? <HappierDisclosureChevron expanded={expanded} color={theme.colors.secondaryText} size={12} /> : null)}
        rowDecoration={view.renderRowDecoration?.(node)}
        {...(group ? { labelRole: 'mapGroupHeading' as const, rowStyle: GROUP_ROW_STYLE } : fitted ? { labelRole: 'mapLabel' as const } : {})}
        {...(grammar?.quiet === true ? { labelColor: theme.colors.secondaryText } : {})}
        controls={null}
        controlsOnHover={false}
        detailBelow={false}
        subtitle={note}
        status={trailing}
        detail={null}
        children={null}
        graph={{
          height: geometry.height,
          ...(geometry.labelLines === undefined ? {} : { labelLines: geometry.labelLines }),
          ...(fitted && grammar?.inset !== true ? { raised: true } : {}),
          ...(foot == null ? {} : { footHeight: GROUP_FOOT_HEIGHT }),
          ...(inside == null ? {} : { footHeight: geometry.insideHeight }),
          ...(fitted && node.insideHeight !== undefined ? { end: view.renderEnd?.(node) } : {}),
          expanded: fitted && node.insideHeight !== undefined ? node.insideHeight > 0 : expanded,
          tabIndex: props.tabStop ? 0 : -1,
          ring: props.targetColor !== undefined ? `0 0 0 2px ${props.targetColor}` : grammar?.emphasis === 'strong' ? `0 0 0 2px ${theme.colors.text}`
            : grammar?.emphasis === 'near' ? `0 0 0 1.5px ${theme.colors.secondaryText}`
            : fitted && node.insideHeight === 0 ? closedStackEdges(theme.colors.surface, theme.palette.controlBorder) : undefined,
          onFocusChange: (focused) => interaction.focus(node.nodeId, focused),
          onHoverChange: (hovered) => interaction.hover(node.nodeId, hovered),
          controlRef: (target) => interaction.register(node.nodeId, target),
        }}
        onNodeKeyDown={interaction.keyDown}
      />
      {foot == null ? null : (
        <View pointerEvents="none" style={[GROUP_FOOT_STYLE, { borderTopColor: theme.colors.border }]}>{foot}</View>
      )}
      {inside == null ? null : (
        <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: geometry.insideHeight }}>{inside}</View>
      )}
      {group ? null : props.renderConnectionHandle(node.nodeId)}
    </View>
  );
}

export function WorkMapGraphView<TNode extends HappierWorkMapNode>({ view, styles, theme, Text }: Readonly<{
  view: HappierWorkMapViewProps<TNode>;
  styles: WorkMapStyles;
  theme: HappierWorkTheme;
  Text: HappierWorkHost['Text'];
}>): ReactElement {
  const { map, testIDPrefix } = view;
  const openGroups = view.openGroupIds ?? NO_GROUPS;
  const window = useWindowDimensions();
  const [measuredWidth, setMeasuredWidth] = useState<number>();
  const onLayout = useCallback((event: HappierLayoutChangeEvent) => {
    const next = Math.round(event.nativeEvent.layout.width);
    if (next > 0) setMeasuredWidth(next);
  }, []);
  const frameWidth = measuredWidth ?? window.width;
  const web = Platform.OS === 'web';
  const fitted = view.graphFit === 'width';
  const narrow = !fitted && (!web || (window.width || frameWidth) < 2 * CARD_WIDTH + 56);
  const precisePointer = useHappierPrecisePointer();
  const edges = view.edges ?? NO_EDGES;
  const cardWidth = narrow ? Math.max(CARD_WIDTH, frameWidth - 2 * GRAPH_INSET) : CARD_WIDTH;
  const layout = useMemo(() => fitted ? layoutFittedWorkMapGraph(map.nodes, edges, frameWidth) : layoutWorkMapGraph(
    narrow ? map.nodes.map((node) => ({ ...node, column: 0 })) : map.nodes,
    narrow ? NO_EDGES : edges,
    openGroups,
    {
      cardWidth,
      cardHeight: narrow ? 64 : CARD_HEIGHT,
      columnGap: 44,
      rowGap: narrow ? 6 : 8,
      groupGap: 34,
      looseGap: LOOSE_GAP,
      looseColumnGap: LOOSE_COLUMN_GAP,
      groupWidth: narrow ? cardWidth : 344,
      groupHeight: 68,
      groupFootHeight: GROUP_FOOT_HEIGHT,
      groupHeaderHeight: 64,
      groupBodyGap: 12,
      visibleWidth: Math.max(cardWidth, frameWidth - 2 * GRAPH_INSET),
    },
  ), [cardWidth, edges, fitted, frameWidth, map.nodes, narrow, openGroups]);
  // Phases already stand in order on their spine. A line that ends at a phase card says only that something in it
  // is waited for, so it shows with the card that is pointed at and never crosses the open phase at rest.
  const taskLines = useMemo(() => layout.lines.filter(({ from, to }) =>
    !map.nodesById.get(from)?.group && !map.nodesById.get(to)?.group), [layout.lines, map.nodesById]);
  const cardsById = useMemo(() => new Map(layout.cards.map((card) => [card.nodeId, card])), [layout.cards]);
  const [ownedSelection] = useState(() => createMapSelection(view.selectedNodeId));
  useLayoutEffect(() => ownedSelection.select(view.selectedNodeId), [ownedSelection, view.selectedNodeId]);
  const externalSelection = view.selection;
  const selection = useMemo(() => externalSelection === undefined ? ownedSelection : {
    isSelected: (nodeId: string) => ownedSelection.isSelected(nodeId) || externalSelection.isSelected(nodeId),
    subscribe(nodeId: string, listener: () => void) {
      const stopOwned = ownedSelection.subscribe(nodeId, listener);
      const stopExternal = externalSelection.subscribe(nodeId, listener);
      return () => { stopOwned(); stopExternal(); };
    },
  }, [ownedSelection, externalSelection]);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [pendingFocus, setPendingFocus] = useState<string | null>(null);
  const rowFocus = useHappierCollectionRowFocus();
  const canvasRef = useRef<HTMLElement | null>(null);
  const handledRequest = useRef<MapFocusRequest | null>(null);
  const viewRef = useCurrent(view);
  const [offset, setOffset] = useState({ left: 0, top: 0 });

  const nearestVisibleId = useCallback((id: string | null | undefined) =>
    id == null ? null : layout.visibleIdByNodeId.get(id) ?? null, [layout.visibleIdByNodeId]);
  const focusCard = useCallback((nodeId: string) => {
    rowFocus.request(nodeId, () => {
      if (rowFocus.targetForKey(nodeId) === undefined) setPendingFocus(nodeId);
    });
  }, [rowFocus]);
  const focusRequest = view.focusRequest ?? null;
  const requestedId = nearestVisibleId(focusRequest?.key);
  useLayoutEffect(() => {
    const recovery = focusedId === null || cardsById.has(focusedId) ? null : nearestVisibleId(focusedId);
    const requested = focusRequest !== null && handledRequest.current !== focusRequest ? requestedId : null;
    const target = requested ?? recovery ?? pendingFocus;
    if (target === null || !cardsById.has(target)) return;
    focusCard(target);
    if (pendingFocus !== null && rowFocus.targetForKey(target) !== undefined) setPendingFocus(null);
    if (requested === target && focusRequest !== null && rowFocus.targetForKey(target) !== undefined) {
      handledRequest.current = focusRequest;
      viewRef.current.onFocusRequestHandled?.(focusRequest);
    }
  }, [cardsById, focusCard, focusedId, focusRequest, nearestVisibleId, pendingFocus, requestedId, rowFocus, viewRef]);

  const { stroke } = resolveHappierTreeConnector(theme.colors.border);
  const enabledCards = useMemo(() => layout.cards.filter(({ nodeId }) => {
    const node = map.nodesById.get(nodeId);
    return node !== undefined && !view.isNodeDisabled?.(node);
  }), [layout.cards, map.nodesById, view.isNodeDisabled]);
  const editorCards = useMemo(() => enabledCards.filter(({ nodeId }) => !map.nodesById.get(nodeId)?.group),
    [enabledCards, map.nodesById]);
  const { accessibilityLabelForNode } = view;
  const labelForNode = useCallback((nodeId: string) => {
    const node = map.nodesById.get(nodeId);
    return node === undefined ? undefined : accessibilityLabelForNode(node);
  }, [map.nodesById, accessibilityLabelForNode]);
  const hovered = nearestVisibleId(hoveredId);
  const focused = nearestVisibleId(focusedId);
  const { presentNode, renderLooseNote } = view;
  const { allLines, arrows, strongLines, stepped } = useMemo(() => {
    const emphasisOf = (id: string) => presentNode?.(map.nodesById.get(id)!).emphasis;
    const stepped = layout.cards.some(({ nodeId }) => emphasisOf(nodeId) === 'back');
    const stands = ({ from, to }: (typeof taskLines)[number]) => stepped
      ? emphasisOf(from) !== 'back' && emphasisOf(to) !== 'back' : emphasisOf(from) === 'strong';
    const paths = (lines: typeof taskLines) => lines.map((line) => line.path).join(' ');
    return { stepped, strongLines: paths(taskLines.filter(stands)), allLines: paths(taskLines.filter(line => !stands(line))),
      arrows: taskLines.map((line) => line.arrow ?? '').join('') };
  }, [layout.cards, map.nodesById, presentNode, taskLines]);
  const activeLines = useMemo(() => hovered === null && focused === null ? '' : layout.lines
    .filter(({ from, to }) => from === hovered || from === focused || to === hovered || to === focused)
    .map((line) => line.path).join(' '), [focused, hovered, layout.lines]);
  // One two-dimensional window. Pins keep the actual focused card and its
  // requested destination mounted when a keyboard move crosses the window.
  const cards = useMemo(() => {
    if (fitted || layout.cards.length <= WINDOWED_CARD_COUNT) return layout.cards;
    const extraX = CARD_WIDTH;
    const extraY = CARD_HEIGHT * 2;
    return layout.cards.filter((card) =>
      card.nodeId === focusedId || card.nodeId === pendingFocus || card.nodeId === requestedId
      || (card.x + card.width >= offset.left - extraX && card.x <= offset.left + frameWidth + extraX
        && card.y + card.height >= offset.top - extraY && card.y <= offset.top + window.height + extraY));
  }, [fitted, focusedId, frameWidth, layout.cards, offset, pendingFocus, requestedId, window.height]);

  const enabledIds = useMemo(() => new Set(enabledCards.map(({ nodeId }) => nodeId)), [enabledCards]);
  const preferredTabStop = nearestVisibleId(view.tabStopNodeId ?? focusedId ?? view.selectedNodeId);
  const tabStop = preferredTabStop !== null && enabledIds.has(preferredTabStop)
    && cards.some(({ nodeId }) => nodeId === preferredTabStop) ? preferredTabStop
    : cards.find(({ nodeId }) => enabledIds.has(nodeId))?.nodeId;

  const editor = useWorkMapGraphEditing({
    cards: editorCards,
    allCards: enabledCards,
    lines: taskLines,
    canvasRef,
    canvasSize: layout,
    precisePointer: precisePointer && !narrow,
    testIDPrefix,
    connectorColor: theme.colors.secondaryText, Text,
    theme,
    labelForNode,
    ...(web && !narrow && view.onConnect !== undefined ? { onConnect: view.onConnect } : {}),
    ...(web && !narrow && view.onDisconnect !== undefined ? { onDisconnect: view.onDisconnect } : {}),
    ...(view.refuse === undefined ? {} : { refuse: view.refuse }),
    ...(view.removeLabel === undefined ? {} : { removeLabel: view.removeLabel }),
    focusCard,
    tabStop,
  });
  const editorRef = useCurrent(editor);
  const interaction = useMemo<CardInteraction<TNode>>(() => ({
    focus(nodeId, focused) {
      setFocusedId((current) => focused ? nodeId : current === nodeId ? null : current);
      if (!focused) return;
      editorRef.current.onCardFocus();
      viewRef.current.onNodeFocus?.(nodeId);
    },
    hover(nodeId, hovered) {
      setHoveredId((current) => hovered ? nodeId : current === nodeId ? null : current);
    },
    register: rowFocus.register,
    keyDown(node, key, event) {
      return editorRef.current.onCardKeyDown(node.nodeId, key)
        || viewRef.current.onNodeKeyDown?.(node, key, event) === true
        || editorRef.current.moveFocusFrom(node.nodeId, key);
    },
  }), [editorRef, rowFocus, viewRef]);

  const setScrollOffset = (left: number, top: number) => {
    setOffset((current) => current.left === left && current.top === top ? current : { left, top });
  };
  const renderCards = cards.map((geometry) => {
    const node = map.nodesById.get(geometry.nodeId);
    if (node === undefined) return null;
    return (
      <Card
        key={node.nodeId}
        node={node}
        geometry={geometry}
        expanded={node.group === true ? openGroups.has(node.nodeId) : undefined}
        narrow={narrow}
        view={view}
        selection={selection}
        interaction={interaction}
        styles={styles}
        theme={theme}
        Text={Text}
        tabStop={tabStop === node.nodeId}
        targetColor={editor.target?.nodeId === node.nodeId
          ? editor.target.reason === null ? theme.colors.text : theme.colors.danger.foreground : undefined}
        renderConnectionHandle={editor.renderConnectionHandle}
      />
    );
  });

  const looseNotes = renderLooseNote === undefined ? null : layout.looseNotes.map(({ x, y, count }) => (
    <View key={y} style={{ position: 'absolute', left: x, top: y + LOOSE_NOTE_TOP }}>{renderLooseNote(count)}</View>
  ));

  return (
    <View testID={testIDPrefix} onLayout={onLayout} style={[styles.container, localStyles.frame]}
      accessibilityLabel={view.accessibilityLabel}
      {...{ dataSet: { mode: view.mode ?? 'view', layout: 'graph' } }}>
      {view.header}
      {web ? (
        <div style={{ minWidth: 0 }}>
          <div
            data-testid={`${testIDPrefix}-graph-scroll`}
            style={fitted ? { minWidth: 0 } : { overflow: 'auto', maxHeight: window.height, minWidth: 0, padding: GRAPH_INSET }}
            onScroll={(event) => setScrollOffset(event.currentTarget.scrollLeft, event.currentTarget.scrollTop)}
          >
            <div
              ref={(element) => { canvasRef.current = element; }}
              data-testid={`${testIDPrefix}-graph-canvas`}
              role="list"
              style={{ position: 'relative', width: layout.width, height: layout.height, marginInline: 'auto' }}
              {...editor.canvasPointerProps}
            >
              <svg width={layout.width} height={layout.height} focusable="false"
                style={{ position: 'absolute', inset: 0, overflow: 'visible', pointerEvents: 'none' }}>
                <g aria-hidden="true" fill="none" stroke={theme.colors.border} strokeWidth={stroke}>
                  <path d={layout.spinePath} />
                  <path d={allLines} stroke={theme.colors.secondaryText} opacity={stepped ? 0.12 : hovered === null && focused === null ? fitted ? 1 : 0.4 : 0.2}
                    strokeWidth={fitted ? FITTED_LINE_WIDTH : undefined} />
                  {arrows === '' ? null : <path data-testid={`${testIDPrefix}-graph-arrows`} d={arrows} fill={theme.colors.secondaryText} stroke="none" />}
                  {strongLines === '' ? null : <path d={strongLines} stroke={stepped ? theme.colors.text : theme.colors.secondaryText} strokeWidth={stepped ? 2 : 1.5} />}
                  {activeLines !== '' ? <path d={activeLines} stroke={theme.colors.secondaryText} /> : null}
                  {editor.selectedEdgePath === null ? null : <path d={editor.selectedEdgePath} stroke={theme.colors.text} />}
                  {editor.livePath}
                </g>
                <g aria-hidden="true" fill={theme.colors.secondaryText}>
                  {layout.spineDots.map(({ x, y }) => <circle key={y} cx={x} cy={y} r={SPINE_DOT_RADIUS} />)}
                </g>
                {editor.edgeHitPaths}
              </svg>
              {renderCards}
              {looseNotes}
              {editor.edgeRemoveControl}
            </div>
          </div>
          {editor.refusalNote}
        </div>
      ) : (
        <ScrollView
          nestedScrollEnabled
          scrollEnabled={!fitted}
          style={fitted ? localStyles.whole : { maxHeight: window.height }}
          contentContainerStyle={fitted ? null : localStyles.scrollContent}
          onScroll={(event: NativeSyntheticEvent<NativeScrollEvent>) => setScrollOffset(0, event.nativeEvent.contentOffset.y)}
          scrollEventThrottle={16}
        >
          <View testID={`${testIDPrefix}-graph-canvas`} accessibilityRole="list" style={{ width: layout.width, height: layout.height }}>
            <View pointerEvents="none" style={StyleSheet.absoluteFill}>
              <HappierDecorativeSvg width={layout.width} height={layout.height}>
                <Path d={layout.spinePath} fill="none" stroke={theme.colors.border} strokeWidth={stroke} />
                {fitted ? <>
                  <Path d={allLines} fill="none" stroke={theme.colors.secondaryText} strokeWidth={FITTED_LINE_WIDTH} />
                  <Path d={arrows} fill={theme.colors.secondaryText} />
                </> : null}
                {layout.spineDots.map(({ x, y }) => <Circle key={y} cx={x} cy={y} r={SPINE_DOT_RADIUS} fill={theme.colors.secondaryText} />)}
              </HappierDecorativeSvg>
            </View>
            {renderCards}
            {looseNotes}
          </View>
        </ScrollView>
      )}
      {view.footer}
    </View>
  );
}

const localStyles = StyleSheet.create({
  frame: { minWidth: 0, alignSelf: 'stretch' },
  whole: { overflow: 'visible' },
  scrollContent: { padding: GRAPH_INSET, alignItems: 'center' },
});
