import * as React from 'react';
import {
  Platform,
  ScrollView,
  StyleSheet as RNStyleSheet,
  useWindowDimensions,
  View,
  type ViewStyle,
  type LayoutChangeEvent,
  type TextInput,
} from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HAPPIER_CARRIED_SOURCE_OPACITY,
  type HappierWorkMapSlot,
} from '@happier-dev/plugin-ui/presentation';
import { applyWorkflowDefinitionEditsV1 } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import {
  walkWorkflowBlocks,
  workflowDefinitionInvocationBlocksV1,
  type WorkflowBlock,
  type WorkflowDefinitionV1,
} from '@happier-dev/protocol/workflows/workflowV1';

import type { EntityDragScopeV1 } from '@happier-dev/protocol/plugins/ui';

import type { AuthoringComposerScope } from '@/components/sessions/authoring/ScopedAuthoringComposer';
import {
  useEntityDragDomBinding,
  useEntityDragDropRuntime,
  useEntityDragSource,
  useEntityDragSourceState,
  useEntityDropDomBinding,
  useEntityDropTarget,
  useEntityDropTargetState,
  type EntityDragDropRuntime,
} from '@/components/ui/treeDragDrop';
import {
  readWindowBounds,
  toTreeDropMeasurableRef,
} from '@/components/ui/treeDragDrop/registry/measureWindowBounds';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { InlineTextField } from '@/components/ui/text/InlineTextField';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { Typography } from '@/constants/Typography';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { workflowBlockReferenceLabel } from '@/sync/domains/workflows/workflowBlockLabel';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';

import { WorkflowAddBlockMenu } from '../editor/WorkflowAddBlockMenu';
import { WorkflowAgentChangeTint } from '../editor/WorkflowAgentChangeTint';
import { addWorkflowEditorBlock } from '../editor/WorkflowBlockListEditor';
import {
  createWorkflowEditorReadable,
  useWorkflowEditorSelector,
  type WorkflowEditorDraftStore,
  type WorkflowEditorReadable,
} from '../editor/workflowEditorDraftStore';
import {
  canMoveWorkflowBlockToSlot,
  getWorkflowCanvasDraftIndex,
  resolveWorkflowCanvasNodeList,
  resolveWorkflowCanvasSlot,
} from './workflowCanvasSlots';
import { useWorkflowCanvasRunStates } from './useWorkflowCanvasRunStates';
import {
  WorkflowFlowView,
  type WorkflowFlowCanvasEdit,
} from './WorkflowFlowView';
import {
  resolveWorkflowFlowEditTarget,
  type WorkflowFlowEditTarget,
  type WorkflowFlowNode,
  type WorkflowFlowProjection,
} from './workflowFlowProjection';

/** Zoom moves in tenths between half and one and a half times the canvas's reading size. */
const ZOOM_STEP = 0.1;
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 1.5;
// The mark is where a step is held to drag it.
const GRAB_CURSOR_STYLE = (Platform.OS === 'web' ? { cursor: 'grab' } : {}) as ViewStyle;
const clampZoom = (value: number) =>
  Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(value * 10) / 10));

type Props = Readonly<{
  draftStore: WorkflowEditorDraftStore;
  projection: WorkflowFlowProjection;
  definition: WorkflowDefinitionV1;
  onChange: (
    next: WorkflowEditorDraft,
    label?: string,
    committed?: boolean,
  ) => void;
  onCommitChange?: () => void;
  selectedBlockId: string | null;
  highlightedBlockIds?: readonly string[];
  onSelectBlock: (blockId: string | null) => void;
  onEditStep: (target: WorkflowFlowEditTarget) => void;
  composerScope?: AuthoringComposerScope;
  currentWorkflowRef?: string | null;
  /** Every attached trigger, from the trigger owner (its sentence presentation). */
  triggers: React.ReactNode;
  /** The workflow's Result, from its owner in the canvas presentation. */
  result: React.ReactNode;
  /** The Run the canvas shows state for: the editor's one inspected-Run answer. */
  runId: string | null;
  runDefinition?: WorkflowDefinitionV1 | null;
  runFrozenChildren?: Readonly<Record<string, WorkflowDefinitionV1>> | undefined;
  runScope?: Parameters<typeof useWorkflowCanvasRunStates>[0]['scope'];
  /** The editor's Account for entity carries; without it a step moves only through Move. */
  dragScope?: EntityDragScopeV1 | null;
  testIDPrefix: string;
}>;

/** A slot's carry context: which Account carries, which draft is open, and this canvas's instance. */
type CanvasCarry = Readonly<{
  runtime: EntityDragDropRuntime;
  scope: EntityDragScopeV1;
  draftId: string;
  instance: string;
}>;

/** The step of this draft that a pointer is carrying, if any; one value, so carry frames do not render. */
function usePointerCarriedBlock(
  runtime: EntityDragDropRuntime,
  draftId: string,
): string | null {
  return React.useSyncExternalStore(
    runtime.subscribe,
    () => {
      const snapshot = runtime.getSnapshot();
      const item = snapshot.item;
      return snapshot.phase === 'carrying' &&
        item?.kind === 'workflow-block' &&
        item.draftId === draftId
        ? item.blockId
        : null;
    },
    () => null,
  );
}

/**
 * The desktop editor's Canvas (UD3): the one Work map in edit mode. Each connection of a list this
 * draft owns takes a block (+) or, while a step is dragged, the step itself; a pressed step opens in its editor;
 * a configured retry reads beside the step's run state. Every change is one draft edit through the
 * editor's own change path, so each is one Undo.
 */
export function WorkflowEditorCanvas(props: Props): React.ReactElement {
  const { theme } = useUnistyles();
  const { draftStore, projection, onChange, onSelectBlock, onEditStep, testIDPrefix } =
    props;
  const runStates = useWorkflowCanvasRunStates({
    runId: props.runId,
    definition: props.runDefinition ?? null,
    frozenChildren: props.runFrozenChildren,
    scope: props.runScope,
  });
  const [zoom, setZoom] = React.useState(1);
  const [renaming, setRenaming] = React.useState<string | null>(null);
  // A step is held by its card and dragged; the connections it can go to are each one draft edit. The List
  // keeps the press path (its Move up and down) for anyone not dragging.
  const runtime = useEntityDragDropRuntime();
  const instance = React.useId();
  const draftId = draftStore.get().draftId;
  const carryingNow = usePointerCarriedBlock(runtime, draftId);
  // Carrying state is consumed only by connection slots; keeping it in a readable store prevents
  // drag/Move transitions from invalidating `canvasEdit` or re-rendering any untouched node cards.
  const [carryingStore] = React.useState(() =>
    createWorkflowEditorReadable<string | null>(carryingNow),
  );
  carryingStore.stage(carryingNow);
  React.useLayoutEffect(() => {
    carryingStore.publish();
  });
  const dragScope = props.dragScope ?? null;
  const carry = React.useMemo(
    (): CanvasCarry | null =>
      dragScope === null ? null : { runtime, scope: dragScope, draftId, instance },
    [dragScope, draftId, instance, runtime],
  );
  const dropDom = useEntityDropDomBinding(carry === null ? undefined : runtime);
  const blocksById = React.useMemo(
    () =>
      new Map(
        walkWorkflowBlocks(
          workflowDefinitionInvocationBlocksV1(props.definition),
        ).map((block) => [block.id, block] as const),
      ),
    [props.definition],
  );
  // A node of this draft (not a child workflow's), so it can be renamed or moved here.
  const ownBlock = React.useCallback(
    (node: WorkflowFlowNode): WorkflowBlock | null =>
      node.nodeId === node.blockId && node.kind !== 'evaluator'
        ? (blocksById.get(node.blockId) ?? null)
        : null,
    [blocksById],
  );
  const highlightedIds = React.useMemo(
    () => props.highlightedBlockIds?.length ? new Set(props.highlightedBlockIds) : null,
    [props.highlightedBlockIds],
  );
  const renderRowDecoration = React.useCallback((node: WorkflowFlowNode) => (
    highlightedIds?.has(node.blockId) && ownBlock(node) !== null
      ? <WorkflowAgentChangeTint blockId={node.blockId} />
      : null
  ), [highlightedIds, ownBlock]);
  const handleRequestPromptFocus = useEventCallback((blockId: string) =>
    onEditStep({ kind: 'prompt', blockId }),
  );
  // A pressed card is opened, not only selected: the Step I/O overlay is the one way into a step (lab
  // `canvas-authoring` → `io-agent`), so the canvas draws no separate Edit action to press after it.
  const handleSelectNode = useEventCallback((nodeId: string) => {
    const target = resolveWorkflowFlowEditTarget(projection, nodeId);
    onSelectBlock(target?.blockId ?? nodeId);
    if (target !== null) onEditStep(target);
  });
  const onNodeKeyDown = React.useCallback((node: WorkflowFlowNode, key: string) => {
    if (key !== 'F2' || ownBlock(node) === null) return false;
    setRenaming(node.blockId);
    return true;
  }, [ownBlock]);
  const finishRename = useEventCallback(() => {
    setRenaming(null);
    props.onCommitChange?.();
  });
  const renderLabel = React.useCallback((node: WorkflowFlowNode) => {
    const block = node.blockId === renaming ? ownBlock(node) : null;
    if (block === null) return undefined;
    return <WorkflowCanvasRename block={block} testIDPrefix={testIDPrefix} onDone={finishRename}
      onChange={name => {
        const result = applyWorkflowDefinitionEditsV1(draftStore.get(), [{ kind: 'set_block_name', blockId: block.id, name }]);
        if (result.ok) onChange(result.draft, t('workflows.editor.history.renameStep'), false);
      }} />;
  }, [draftStore, finishRename, onChange, ownBlock, renaming, testIDPrefix]);
  const holdsList = React.useCallback(
    (node: WorkflowFlowNode) =>
      resolveWorkflowCanvasNodeList(projection, node) !== null,
    [projection],
  );
  const renderSlot = React.useCallback(
    (slot: HappierWorkMapSlot) => (
      <WorkflowCanvasSlot
        parentNodeId={slot.parentNodeId}
        index={slot.index}
        count={slot.count}
        carryingStore={carryingStore}
        carry={carry}
        draftStore={draftStore}
        projection={projection}
        onChange={onChange}
        onSelectBlock={onSelectBlock}
        // A step added here is written in its own editor, the one a card opens.
        requestPromptFocus={handleRequestPromptFocus}
        composerScope={props.composerScope}
        currentWorkflowRef={props.currentWorkflowRef}
        testIDPrefix={testIDPrefix}
      />
    ),
    [
      carry,
      carryingStore,
      draftStore,
      handleRequestPromptFocus,
      onChange,
      onSelectBlock,
      projection,
      props.composerScope,
      props.currentWorkflowRef,
      testIDPrefix,
    ],
  );
  const renderFact = React.useCallback(
    (node: WorkflowFlowNode) => {
      // A step's own error branch says how it ends (lab `.wc-grp.err .then`): the run stops, or goes on.
      if (node.kind === 'stepFailure' && node.nodeId === `${node.blockId}#onFailure`) {
        const owner = blocksById.get(node.blockId);
        const then = owner !== undefined && 'onFailure' in owner ? owner.onFailure?.then : undefined;
        return then === undefined ? null : (
          <StatusPill
            testID={`${testIDPrefix}-node-${node.nodeId}-then`}
            variant={then === 'stop' ? 'danger' : 'neutral'}
            hideDot
            size="compact"
            label={then === 'stop' ? t('workflows.sentence.thenStopRun') : t('workflows.sentence.thenContinue')}
          />
        );
      }
      const block = ownBlock(node);
      const attempts =
        block !== null && 'retry' in block
          ? block.retry?.maxAttempts
          : undefined;
      // "Retry ×N" is what is configured (N retries after the first attempt); a Run's own attempts
      // are its occurrences' facts ("Attempt 2 of 3"), never this chip.
      return attempts === undefined || attempts <= 1 ? null : (
        <StatusPill
          testID={`${testIDPrefix}-node-${node.nodeId}-retry`}
          variant="neutral"
          hideDot
          size="compact"
          label={t('workflows.canvas.retryCount', { count: attempts - 1 })}
        />
      );
    },
    [blocksById, ownBlock, testIDPrefix],
  );
  const bindLeading = React.useCallback(
    (node: WorkflowFlowNode, leading: React.ReactNode) => {
      const block = carry === null ? null : ownBlock(node);
      return carry === null || block === null ? leading : (
        <WorkflowCanvasGrip carry={carry} block={block} testIDPrefix={testIDPrefix}>
          {leading}
        </WorkflowCanvasGrip>
      );
    },
    [carry, ownBlock, testIDPrefix],
  );
  const canvasHeader = React.useMemo(
    () => (
      // The map holds the card's width: the Starts card heads the spine (lab `.wc-start`), or fills a narrow column.
      <SurfaceCard testID={`${testIDPrefix}-starts-when`} padding="md">
        <View style={styles.startsHead}>
          <Icon
            name="play-circle"
            size={ICON_SIZE.xs}
            color={theme.colors.text.secondary}
          />
          <Text accessibilityRole="header" style={styles.startsTitle}>
            {t('workflows.canvas.startsWhen')}
          </Text>
        </View>
        {props.triggers}
      </SurfaceCard>
    ),
    [props.triggers, testIDPrefix, theme.colors.text.secondary],
  );
  const canvasEdit = React.useMemo(
    (): WorkflowFlowCanvasEdit => ({
      holdsList,
      onNodeKeyDown,
      renderLabel,
      ...(highlightedIds === null ? {} : { renderRowDecoration }),
      renderSlot,
      renderFact,
      bindLeading,
      header: canvasHeader,
      footer: props.result,
    }),
    [
      bindLeading,
      canvasHeader,
      holdsList,
      highlightedIds,
      props.result,
      onNodeKeyDown,
      renderFact,
      renderLabel,
      renderRowDecoration,
      renderSlot,
    ],
  );

  // Memoizing the element itself lets React bail out of WorkflowFlowView on zoom/layout/carry updates
  // while keeping WorkflowFlowView a plain function component for callers and test findByType lookups.
  const flowMap = React.useMemo(
    () => (
      <WorkflowFlowView
        projection={projection}
        selectedNodeId={props.selectedBlockId}
        onSelectNode={handleSelectNode}
        onEditStep={props.onEditStep}
        {...(runStates === undefined ? {} : { runStates })}
        canvasEdit={canvasEdit}
        testIDPrefix={testIDPrefix}
      />
    ),
    [
      canvasEdit,
      handleSelectNode,
      projection,
      props.onEditStep,
      props.selectedBlockId,
      runStates,
      testIDPrefix,
    ],
  );

  // Zoom lays the map out at the width it will be drawn at, then scales it, so it always fits across
  // and its height is the drawn height: the page scrolls it like any document.
  const { height: windowHeight } = useWindowDimensions();
  const [width, setWidth] = React.useState<number | null>(null);
  const [mapHeight, setMapHeight] = React.useState<number | null>(null);
  const onFrameLayout = React.useCallback(
    (event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width),
    [],
  );
  const onMapLayout = React.useCallback(
    (event: LayoutChangeEvent) => setMapHeight(event.nativeEvent.layout.height),
    [],
  );
  const scaled = zoom !== 1 && width !== null;
  const scrollRef = React.useRef<ScrollView | null>(null);
  useCanvasPan(scrollRef);
  const fit = () =>
    setZoom(
      mapHeight === null
        ? 1
        : clampZoom(Math.min(1, (windowHeight * zoom) / mapHeight)),
    );

  const dotGridWebStyle = React.useMemo<ViewStyle | null>(() => {
    if (Platform.OS !== 'web') return null;
    const dotColor = theme.dark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.09)';
    return {
      backgroundImage: `radial-gradient(circle, ${dotColor} 1.1px, transparent 1.4px)`,
      backgroundSize: '20px 20px',
    } as unknown as ViewStyle;
  }, [theme.dark]);

  return (
    <View style={[styles.canvas, dotGridWebStyle]} testID={`${testIDPrefix}-canvas-surface`}>
      <ScrollView
        ref={scrollRef}
        style={styles.canvasScroll}
        contentContainerStyle={styles.canvasScrollContent}
        keyboardShouldPersistTaps="handled"
      >
        <View
          ref={dropDom}
          onLayout={onFrameLayout}
          style={[
            styles.frame,
            scaled && mapHeight !== null ? { height: mapHeight * zoom } : null,
          ]}
        >
          <View
            onLayout={onMapLayout}
            style={
              scaled
                ? {
                    width: width / zoom,
                    transform: [{ scale: zoom }],
                    transformOrigin: 'top left',
                  }
                : null
            }
          >
            {flowMap}
          </View>
        </View>
      </ScrollView>
      <View style={styles.toolbarLayer} pointerEvents="box-none" testID={`${testIDPrefix}-toolbar`}>
        <View style={styles.zoomPill}>
          <IconButton
            testID={`${testIDPrefix}-zoom-out`}
            iconName="minus"
            variant="plain"
            size={28}
            iconSize={ICON_SIZE.xs}
            accessibilityLabel={t('workflows.canvas.zoomOut')}
            tooltip={t('workflows.canvas.zoomOut')}
            disabled={zoom <= ZOOM_MIN}
            onPress={() => setZoom((value) => clampZoom(value - ZOOM_STEP))}
          />
          <Text testID={`${testIDPrefix}-zoom`} style={styles.zoomValue}>
            {t('workflows.canvas.zoom', { percent: Math.round(zoom * 100) })}
          </Text>
          <IconButton
            testID={`${testIDPrefix}-zoom-in`}
            iconName="plus"
            variant="plain"
            size={28}
            iconSize={ICON_SIZE.xs}
            accessibilityLabel={t('workflows.canvas.zoomIn')}
            tooltip={t('workflows.canvas.zoomIn')}
            disabled={zoom >= ZOOM_MAX}
            onPress={() => setZoom((value) => clampZoom(value + ZOOM_STEP))}
          />
          <View style={styles.pillDivider} />
          {/* The link sits at a sentence's start by default; in the pill it centres on the zoom readout's line. */}
          <View style={styles.fitAction}>
            <TextLinkButton
              testID={`${testIDPrefix}-zoom-fit`}
              label={t('workflows.canvas.fit')}
              tone="quiet"
              size="meta"
              icon="arrows-out"
              onPress={fit}
            />
          </View>
        </View>
      </View>
    </View>
  );
}

/** Interactive canvas content keeps its own press and drag; the bare ground pans. */
const CANVAS_PAN_EXCLUDED = 'button, a, input, textarea, select, [role="button"], [role="link"], [draggable="true"], [contenteditable="true"]';

/**
 * Pressing and dragging the bare canvas ground moves the view (web): the scroll position follows the pointer,
 * so a tall or zoomed workflow is panned like a canvas rather than only scrolled. Cards, connections and
 * controls keep their own press and drag. Native platforms scroll by touch already.
 */
function useCanvasPan(scrollRef: React.RefObject<ScrollView | null>): void {
  React.useEffect(() => {
    if (Platform.OS !== 'web') return;
    const element = (scrollRef.current as unknown as { getScrollableNode?: () => HTMLElement | null } | null)
      ?.getScrollableNode?.() ?? null;
    if (element === null) return;
    let pan: { pointerId: number; x: number; y: number; left: number; top: number } | null = null;
    const down = (event: PointerEvent) => {
      if (event.button !== 0 || event.pointerType === 'touch') return;
      if (!(event.target instanceof Element) || event.target.closest(CANVAS_PAN_EXCLUDED) !== null) return;
      pan = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, left: element.scrollLeft, top: element.scrollTop };
      element.setPointerCapture(event.pointerId);
      element.style.cursor = 'grabbing';
    };
    const move = (event: PointerEvent) => {
      if (pan === null || event.pointerId !== pan.pointerId) return;
      element.scrollLeft = pan.left - (event.clientX - pan.x);
      element.scrollTop = pan.top - (event.clientY - pan.y);
    };
    const end = (event: PointerEvent) => {
      if (pan === null || event.pointerId !== pan.pointerId) return;
      pan = null;
      element.style.cursor = '';
      if (element.hasPointerCapture(event.pointerId)) element.releasePointerCapture(event.pointerId);
    };
    element.addEventListener('pointerdown', down);
    element.addEventListener('pointermove', move);
    element.addEventListener('pointerup', end);
    element.addEventListener('pointercancel', end);
    return () => {
      element.removeEventListener('pointerdown', down);
      element.removeEventListener('pointermove', move);
      element.removeEventListener('pointerup', end);
      element.removeEventListener('pointercancel', end);
    };
  }, [scrollRef]);
}

const readCarrying = (value: string | null) => value;

/** One connection: a block (+), or, while a step is carried, the place it can go. */
const WorkflowCanvasSlot = React.memo(function WorkflowCanvasSlot(
  props: Readonly<{
    parentNodeId: string | null;
    index: number;
    count: number;
    carryingStore: WorkflowEditorReadable<string | null>;
    carry: CanvasCarry | null;
    draftStore: WorkflowEditorDraftStore;
    projection: WorkflowFlowProjection;
    onChange: Props['onChange'];
    onSelectBlock: (blockId: string | null) => void;
    requestPromptFocus: (blockId: string) => void;
    composerScope?: AuthoringComposerScope;
    currentWorkflowRef?: string | null;
    testIDPrefix: string;
  }>,
): React.ReactElement | null {
  const { parentNodeId, index, count, carryingStore, draftStore, projection } =
    props;
  const carrying = useWorkflowEditorSelector(carryingStore, readCarrying);
  const slot = React.useMemo<HappierWorkMapSlot>(
    () => ({ parentNodeId, index, count }),
    [parentNodeId, index, count],
  );
  const draft = draftStore.get();
  const place = resolveWorkflowCanvasSlot(draft, projection, slot);
  const testID = `${props.testIDPrefix}-slot-${parentNodeId ?? 'root'}-${index}`;
  const canMove = useEventCallback((blockId: string) => {
    const currentDraft = draftStore.get();
    const current = resolveWorkflowCanvasSlot(currentDraft, projection, slot);
    return (
      current !== null &&
      canMoveWorkflowBlockToSlot(currentDraft, blockId, current)
    );
  });
  const apply = useEventCallback((blockId: string) => {
    const currentDraft = draftStore.get();
    const current = resolveWorkflowCanvasSlot(currentDraft, projection, slot);
    if (current === null) return false;
    const result = applyWorkflowDefinitionEditsV1(currentDraft, [
      { kind: 'move_block', blockId, slot: current },
    ]);
    if (!result.ok) return false;
    props.onChange(result.draft, t('workflows.editor.history.moveStep'));
    props.onSelectBlock(blockId);
    return true;
  });
  const handleAdd = useEventCallback(
    (request: Parameters<typeof addWorkflowEditorBlock>[0]['request']) => {
      if (place === null) return;
      addWorkflowEditorBlock({
        draft: draftStore.get(),
        list: place.list,
        index: place.index,
        request,
        onChange: props.onChange,
        onSelect: props.onSelectBlock,
        requestPromptFocus: props.requestPromptFocus,
      });
    },
  );
  const handlePressMoveHere = useEventCallback(() => {
    if (carrying !== null) apply(carrying);
  });
  if (place === null) return null;
  // A place that would leave the step where it is, or inside itself, takes nothing.
  const content =
    carrying !== null ? (
      !canMoveWorkflowBlockToSlot(draft, carrying, place) ? null : (
        <WorkflowCanvasMoveHere testID={testID} onPress={handlePressMoveHere} />
      )
    ) : (
      <WorkflowAddBlockMenu
        variant="connection"
        testID={testID}
        scopeLabel={t('workflows.editor.addAccessibility')}
        {...(props.composerScope === undefined
          ? {}
          : { composerScope: props.composerScope })}
        {...(props.currentWorkflowRef === undefined
          ? {}
          : { currentWorkflowRef: props.currentWorkflowRef })}
        onAdd={handleAdd}
      />
    );
  if (content === null) return null;
  return props.carry === null ? (
    content
  ) : (
    <WorkflowCanvasDropTarget
      carry={props.carry}
      targetId={`${testID}:${props.carry.instance}`}
      draftStore={draftStore}
      canMove={canMove}
      apply={apply}
    >
      {content}
    </WorkflowCanvasDropTarget>
  );
});

/** Where a dragged step can land: a small target centred on the connection, the same size as its (+). */
const WorkflowCanvasMoveHere = React.memo(function WorkflowCanvasMoveHere(
  props: Readonly<{ testID: string; onPress: () => void }>,
): React.ReactElement {
  return (
    <IconButton
      testID={props.testID}
      iconName="arrow-down"
      variant="outlined"
      size={22}
      iconSize={ICON_SIZE.xs}
      accessibilityLabel={t('workflows.canvas.moveHere')}
      tooltip={t('workflows.canvas.moveHere')}
      onPress={props.onPress}
    />
  );
});

/**
 * A connection as a place a held step can be dropped: only a step of this same draft, only where it
 * would move. The drop is the same one edit as Move here.
 */
const WorkflowCanvasDropTarget = React.memo(function WorkflowCanvasDropTarget(
  props: Readonly<{
    carry: CanvasCarry;
    targetId: string;
    draftStore: WorkflowEditorDraftStore;
    canMove: (blockId: string) => boolean;
    apply: (blockId: string) => boolean;
    children: React.ReactNode;
  }>,
): React.ReactElement {
  const { carry, targetId } = props;
  const host = React.useRef<unknown>(null);
  const hostRef = React.useCallback((node: unknown) => {
    host.current = node;
  }, []);
  const refused = (code: string, message: string) =>
    ({ status: 'refused', reason: { code, message } }) as const;
  useEntityDropTarget(carry.runtime, {
    id: targetId,
    scope: carry.scope,
    acceptedKinds: ['workflow-block'],
    getBounds: () => readWindowBounds(toTreeDropMeasurableRef(host.current)),
    resolve: ({ item }) => {
      if (item.kind !== 'workflow-block' || item.draftId !== carry.draftId) {
        return refused('workflow_block_other_draft', t('entityDragDrop.reasons.generic'));
      }
      const block = getWorkflowCanvasDraftIndex(props.draftStore.get()).blocksById.get(
        item.blockId,
      );
      if (block === undefined) return refused('workflow_block_gone', t('entityDragDrop.reasons.gone'));
      if (!props.canMove(item.blockId)) return refused('no-change', t('entityDragDrop.reasons.noChange'));
      return {
        status: 'allowed',
        effect: {
          actionId: 'workflows.editor.internal.moveBlock',
          input: { draftId: carry.draftId, blockId: item.blockId },
          preview: {
            verb: t('workflows.editor.history.moveStep'),
            target: workflowBlockReferenceLabel(block),
            glyph: 'move',
          },
        },
      };
    },
    execute: async (_effect, { item }) =>
      item.kind === 'workflow-block' && item.draftId === carry.draftId && props.apply(item.blockId)
        ? { status: 'applied' }
        : refused('workflow_block_gone', t('entityDragDrop.reasons.gone')),
  });
  const over = useEntityDropTargetState(carry.runtime, targetId)?.admission?.status === 'allowed';
  return (
    <View ref={hostRef as React.Ref<View>} style={over ? styles.dropOver : null}>
      {props.children}
    </View>
  );
});

/**
 * A step of this draft held by its card: the carry names the step, the drop is the canvas's. On web the whole card is
 * the native drag source (the browser tells a press from a drag), so a step moves from wherever it is held.
 */
/** The card that draws a step: the node's pressable row around its mark (web DOM only). */
function readCardElement(node: unknown): unknown {
  if (Platform.OS !== 'web' || typeof node !== 'object' || node === null) return null;
  const parent = (node as { parentElement?: { closest?: (selector: string) => unknown } | null }).parentElement;
  return typeof parent?.closest === 'function' ? parent.closest('[role="button"]') : null;
}

const WorkflowCanvasGrip = React.memo(function WorkflowCanvasGrip(
  props: Readonly<{
    carry: CanvasCarry;
    block: WorkflowBlock;
    testIDPrefix: string;
    children: React.ReactNode;
  }>,
): React.ReactElement {
  const { carry, block } = props;
  const sourceId = `${props.testIDPrefix}-grip-${block.id}:${carry.instance}`;
  const label = workflowBlockReferenceLabel(block);
  const host = React.useRef<unknown>(null);
  useEntityDragSource(carry.runtime, {
    id: sourceId,
    scope: carry.scope,
    getItem: () => ({
      kind: 'workflow-block',
      scope: carry.scope,
      draftId: carry.draftId,
      blockId: block.id,
    }),
    isCurrent: () => true,
    describe: () => ({ title: label }),
    getBounds: () => readWindowBounds(toTreeDropMeasurableRef(host.current)),
  });
  const dragDom = useEntityDragDomBinding({
    runtime: carry.runtime,
    sourceId,
    enabled: true,
    describe: () => label,
  });
  const hostRef = React.useCallback(
    (node: unknown) => {
      host.current = node;
      dragDom(readCardElement(node) ?? node);
    },
    [dragDom],
  );
  const { active } = useEntityDragSourceState(carry.runtime, sourceId);
  return (
    <View
      ref={hostRef as React.Ref<View>}
      testID={`${props.testIDPrefix}-grip-${block.id}`}
      style={[GRAB_CURSOR_STYLE, active ? styles.gripCarried : null]}
    >
      {props.children}
    </View>
  );
});

function WorkflowCanvasRename(props: Readonly<{
  block: WorkflowBlock;
  onChange: (name: string) => void;
  onDone: () => void;
  testIDPrefix: string;
}>): React.ReactElement {
  const controlRef = React.useRef<TextInput | null>(null);
  React.useEffect(() => { controlRef.current?.focus(); }, []);
  const label = workflowBlockReferenceLabel(props.block);
  return <InlineTextField style={styles.renameField} placeholderTone="ink" editor={{
    value: props.block.name ?? '', placeholder: label, controlRef,
    accessibilityLabel: `${t('workflows.editor.rename')} · ${label}`,
    onChangeText: props.onChange, onCommit: props.onDone,
    testID: `${props.testIDPrefix}-rename-${props.block.id}`,
  }} />;
}

const styles = StyleSheet.create((theme) => ({
  renameField: { ...Typography.variant('label', 'semiBold'), color: theme.colors.text.primary, flex: 1 },
  canvas: {
    flex: 1,
    minHeight: 0,
    position: 'relative',
    overflow: 'hidden',
    backgroundColor: theme.colors.surface.canvas,
  },
  canvasScroll: {
    flex: 1,
    minHeight: 0,
  },
  canvasScrollContent: {
    flexGrow: 1,
    alignItems: 'center',
    paddingTop: theme.space.s24,
    paddingHorizontal: theme.space.s24,
    paddingBottom: 80,
  },
  toolbarLayer: {
    position: 'absolute',
    left: theme.space.s16,
    right: theme.space.s16,
    bottom: theme.space.s16,
    zIndex: 6,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space.s8,
  },
  // A flat instrument on the canvas ground (lab `canvas-authoring`): one hairline, no lift.
  zoomPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s4,
    height: 36,
    paddingLeft: theme.space.s4,
    paddingRight: theme.space.s12,
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface.elevated,
    borderWidth: 1,
    borderColor: theme.colors.border.default,
  },
  fitAction: {
    alignSelf: 'stretch',
    justifyContent: 'center',
  },
  pillDivider: {
    width: RNStyleSheet.hairlineWidth,
    height: 16,
    backgroundColor: theme.colors.border.default,
    marginHorizontal: theme.space.s4,
  },
  zoomValue: {
    ...Typography.variant('meta', 'semiBold'),
    color: theme.colors.text.secondary,
    fontVariant: ['tabular-nums'],
    minWidth: 42,
    textAlign: 'center',
  },
  // The whole canvas: the map stands its steps on one centred spine at the lab's card width, so lanes and a
  // step's own error branch have the room beside it (lab `canvas-authoring`).
  frame: {
    overflow: 'hidden',
    width: '100%',
  },
  gripCarried: { opacity: HAPPIER_CARRIED_SOURCE_OPACITY },
  dropOver: {
    borderRadius: theme.borderRadius.sm,
    backgroundColor: theme.colors.surface.selected,
  },
  startsHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
    marginBottom: theme.space.s8,
  },
  startsTitle: {
    ...Typography.variant('label', 'semiBold'),
    color: theme.colors.text.primary,
  },
}));
