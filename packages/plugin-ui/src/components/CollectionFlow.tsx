import { useCallback, useMemo, type ReactElement, type ReactNode } from 'react';

import { parseHappierListMultiSelectionRowSnapshot } from '../presentation/collection/multiSelection.js';
import type { HappierCollectionSection } from '../presentation/collection/collectionModel.js';
import type { HappierCollectionModel } from '../presentation/collection/useCollection.js';
import type { HappierGestureResponderEvent } from '../presentation/portableTypes.js';
import { HappierWorkMapView, type HappierWorkMapNodePresentation, type HappierWorkMapViewProps } from '../presentation/work/WorkMapView.js';
import type { HappierWorkStatusTone } from '../presentation/work/workStatus.js';
import { buildHappierWorkMap, type HappierWorkMapNode } from '../presentation/work/workMap.js';
import { projectWorkMapGraph } from '../presentation/work/workMapGraphLayout.js';
import type { CollectionAnatomy, CollectionProps } from './Collection.js';
import { activateListItem, type ListMultiSelectionStore } from './ListMultiSelection.js';

type MapOptions = Pick<HappierWorkMapViewProps<HappierWorkMapNode>,
  'graphFit' | 'edges' | 'openGroupIds' | 'renderLooseNote' | 'onToggleGroup' | 'onConnect' | 'onDisconnect' | 'refuse' | 'removeLabel'>;

export type CollectionFlowOptions<Item> = MapOptions & Readonly<{
  /** Declare placement by Collection item key. Groups disclose their children in place. */
  nodeForItem?: (item: Item) => Partial<Pick<HappierWorkMapNode, 'column' | 'loose' | 'parentNodeId' | 'group' | 'foot' | 'insideHeight'>>;
  /** The edge of an item that needs the reader or failed; everything else keeps the ordinary one. */
  toneOf?: (item: Item) => HappierWorkStatusTone;
  /** The one item the view is about, those next to it, and those that step back meanwhile. */
  emphasisOf?: (item: Item) => HappierWorkMapNodePresentation['emphasis'];
  /** Names in softer ink, for what has not begun or is over. */
  isQuiet?: (item: Item) => boolean;
  /** What lies on the quiet ground beside the raised cards the view is about. */
  isInset?: (item: Item) => boolean;
  /** The quiet note below a phase header or a task's waiting reason at narrow widths. */
  renderSubtitle?: (item: Item) => ReactNode;
  /** The line under a closed group that declares a `foot`, such as what in it needs the reader. */
  renderDetail?: (item: Item) => ReactNode;
  /** At the end of a card that opens in place (it declares an `insideHeight`), such as how much it holds. */
  renderEnd?: (item: Item) => ReactNode;
  /** What such a card holds while it is open. */
  renderInside?: (item: Item) => ReactNode;
}>;

const NO_OPEN_GROUPS: ReadonlySet<string> = new Set();

export function buildCollectionFlowMap<Item>(
  sections: readonly HappierCollectionSection<Item>[],
  keyOf: HappierCollectionModel<Item>['keyOf'],
  title: CollectionAnatomy<Item>['title'],
  nodeForItem: CollectionFlowOptions<Item>['nodeForItem'],
) {
  return buildHappierWorkMap({
    relationships: 'authored',
    nodes: sections.flatMap((section) => section.items.map((item) => {
      const placement = nodeForItem?.(item);
      return { ...placement, item, nodeId: keyOf(item), label: title(item), parentNodeId: placement?.parentNodeId ?? null };
    })),
  });
}

type FlowMap<Item> = ReturnType<typeof buildCollectionFlowMap<Item>>;
type FlowNode<Item> = FlowMap<Item>['nodes'][number];

export function projectCollectionFlow<Item>(map: FlowMap<Item>, openGroupIds: MapOptions['openGroupIds']) {
  return projectWorkMapGraph(map.nodes, openGroupIds ?? NO_OPEN_GROUPS);
}

export function CollectionFlow<Item>(props: Readonly<{
  map: FlowMap<Item>;
  options?: CollectionFlowOptions<Item>;
  model: HappierCollectionModel<Item>;
  anatomy: CollectionAnatomy<Item>;
  accessibilityLabel: string;
  selectedKey: string | null;
  tabStopKey: string | null;
  navigationKeys: readonly string[];
  navigationKeyIndexByKey: ReadonlyMap<string, number>;
  onFocusedKeyChange: (key: string) => void;
  single: NonNullable<CollectionProps<Item>['selection']>['single'];
  multipleStore: ListMultiSelectionStore | null;
  useRowItem: CollectionProps<Item>['useRowItem'];
  empty?: ReactNode;
  testID?: string;
}>): ReactElement {
  const { anatomy, map, model, multipleStore, onFocusedKeyChange, options, single, useRowItem } = props;
  const { focusRequest, selectionStore } = model;
  const { consumeFocusRequest, navigate, open } = model.actions;
  const setChoice = single?.onValueChange;
  const choice = single?.value;

  const selection = useMemo(() => multipleStore === null ? undefined : {
    isSelected: (key: string) => parseHappierListMultiSelectionRowSnapshot(multipleStore.getRowSnapshot(key)).isSelected,
    subscribe: (key: string, listener: () => void) => multipleStore.subscribeRow?.(key, listener) ?? multipleStore.subscribe(listener),
  }, [multipleStore]);
  const observeFocus = useCallback((key: string) => {
    if (multipleStore !== selectionStore) multipleStore?.setFocusedKey(key);
    onFocusedKeyChange(key);
  }, [multipleStore, onFocusedKeyChange, selectionStore]);
  const choose = useCallback((key: string) => {
    const node = map.nodesById.get(key);
    if (key !== choice && node !== undefined && !node.group) setChoice?.(key);
  }, [choice, map.nodesById, setChoice]);
  const onOpen = useCallback((node: FlowNode<Item>, event: HappierGestureResponderEvent) => {
    if (setChoice !== undefined) {
      observeFocus(node.nodeId);
      choose(node.nodeId);
    } else {
      activateListItem({ key: node.nodeId, event, store: multipleStore, focus: observeFocus, open });
    }
  }, [choose, multipleStore, observeFocus, open, setChoice]);
  const onNodeKeyDown = useCallback((node: FlowNode<Item>, key: string, event: unknown) => {
    // Let a phase's disclosure handle activation, even in a selectable Collection.
    if (node.group && (key === 'Enter' || key === ' ' || key === 'Spacebar')) return false;
    return navigate({
      key, from: node.nodeId, event, presentation: 'flow', store: multipleStore, eligibleKeys: props.navigationKeys,
      ...(setChoice === undefined ? {} : { onValueChange: choose }),
    });
  }, [choose, multipleStore, navigate, props.navigationKeys, setChoice]);

  const { title, accessibilityLabel, glyph, titleMeta, signal } = anatomy;
  const useNode = useCallback((node: FlowNode<Item>) => {
    const item = useRowItem?.(node.item) ?? node.item;
    return item === node.item ? node : { ...node, item, label: title(item) };
  }, [title, useRowItem]);
  const accessibilityLabelForNode = useCallback((node: FlowNode<Item>) => accessibilityLabel(node.item), [accessibilityLabel]);
  const isNodeDisabled = useCallback((node: FlowNode<Item>) => !props.navigationKeyIndexByKey.has(node.nodeId), [props.navigationKeyIndexByKey]);
  const renderLeading = useCallback((node: FlowNode<Item>, narrow?: boolean) =>
    glyph(node.item, narrow === undefined ? undefined : { fieldColumns: false, narrow }), [glyph]);
  const renderStatus = useCallback((node: FlowNode<Item>) => titleMeta?.(node.item) ?? signal?.(node.item), [signal, titleMeta]);
  const { emphasisOf, isInset, isQuiet, toneOf } = options ?? {};
  const presentNode = useMemo(() => toneOf === undefined && emphasisOf === undefined && isQuiet === undefined && isInset === undefined ? undefined
    : (node: FlowNode<Item>) => ({ tone: toneOf?.(node.item), emphasis: emphasisOf?.(node.item), quiet: isQuiet?.(node.item), inset: isInset?.(node.item) }), [emphasisOf, isInset, isQuiet, toneOf]);
  const renderSubtitle = useCallback((node: FlowNode<Item>) => options?.renderSubtitle?.(node.item), [options?.renderSubtitle]);
  const renderDetail = useCallback((node: FlowNode<Item>) => options?.renderDetail?.(node.item), [options?.renderDetail]);
  const renderEnd = useCallback((node: FlowNode<Item>) => options?.renderEnd?.(node.item), [options?.renderEnd]);
  const renderInside = useCallback((node: FlowNode<Item>) => options?.renderInside?.(node.item), [options?.renderInside]);

  if (map.nodes.length === 0) return <>{props.empty}</>;
  return (
    <HappierWorkMapView
      layout="graph"
      map={map}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityLabelForNode={accessibilityLabelForNode}
      testIDPrefix={props.testID === undefined ? 'collection-flow' : `${props.testID}:flow`}
      selectedNodeId={props.selectedKey}
      selection={selection}
      tabStopNodeId={props.tabStopKey}
      focusRequest={focusRequest}
      onFocusRequestHandled={consumeFocusRequest}
      onNodeFocus={observeFocus}
      onNodeKeyDown={onNodeKeyDown}
      isNodeDisabled={isNodeDisabled}
      onOpen={onOpen}
      useNode={useRowItem === undefined ? undefined : useNode}
      {...(presentNode === undefined ? {} : { presentNode })}
      renderLeading={renderLeading}
      renderStatus={renderStatus}
      renderSubtitle={renderSubtitle}
      renderDetail={renderDetail}
      renderEnd={renderEnd}
      renderInside={renderInside}
      graphFit={options?.graphFit}
      edges={options?.edges}
      openGroupIds={options?.openGroupIds}
      renderLooseNote={options?.renderLooseNote}
      onToggleGroup={options?.onToggleGroup}
      onConnect={options?.onConnect}
      onDisconnect={options?.onDisconnect}
      refuse={options?.refuse}
      removeLabel={options?.removeLabel}
    />
  );
}
