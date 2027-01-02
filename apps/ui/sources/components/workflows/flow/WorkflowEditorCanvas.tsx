import { WEB_MENU_ROW_SELECTOR } from '@/keyboard/webFocusableElements';
import * as React from 'react';
import {
  Platform,
  ScrollView,
  StyleSheet as RNStyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
  type LayoutChangeEvent,
  type TextInput,
} from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import Animated from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HAPPIER_CARRIED_SOURCE_OPACITY,
  useHappierMaterialColorResolver,
  type HappierWorkMapSlot,
} from '@happier-dev/plugin-ui/presentation';
import { applyWorkflowDefinitionEditsV1, canMoveWorkflowBlockToSlot, getWorkflowDraftBlockIndex, type WorkflowBlockRemoval } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import {
  walkWorkflowBlocks,
  workflowDefinitionInvocationBlocksV1,
  type WorkflowBlock,
  type WorkflowDefinitionV1,
  type WorkflowStep,
} from '@happier-dev/protocol/workflows/workflowV1';

import type { EntityDragScopeV1 } from '@happier-dev/protocol/plugins/ui';

import { ExecutionRunAgentMark } from '@/components/sessions/runs/ExecutionRunAgentMark';
import type { AuthoringComposerScope } from '@/components/sessions/authoring/ScopedAuthoringComposer';
import type { SessionAuthoringControlFacts } from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';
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
import { useWheelZoom } from '@/components/ui/media/zoom/useWheelZoom';
import { useZoomableViewport, type ZoomableViewportPlace } from '@/components/ui/media/zoom/useZoomableViewport';
import { useNativeMultiTouchCancellation } from '@/components/ui/media/zoom/useNativeMultiTouchCancellation';
import type { ZoomSize } from '@/components/ui/media/zoom/zoomGeometry';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { PopoverScrollSourceProvider } from '@/components/ui/popover';
import { Text } from '@/components/ui/text/Text';
import { InlineTextField } from '@/components/ui/text/InlineTextField';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { Typography } from '@/constants/Typography';
import { workTextStyle } from '@/components/work/workTextStyle';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { workflowBlockCardName, workflowBlockCardSubtitle } from '@/sync/domains/workflows/workflowBlockLabel';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';
import { fadeThemeColor, parseThemeColor } from '@/theme/parseThemeColor';

import { WORKFLOW_BLOCK_KIND_GLYPH } from '../presentation/workflowBlockKindGlyph';
import { WorkflowAddBlockMenu } from '../editor/WorkflowAddBlockMenu';
import { WorkflowAgentChangeTint } from '../editor/WorkflowAgentChangeTint';
import { workflowEditorStyles } from '../editor/workflowEditorStyles';
import { addWorkflowEditorBlock } from '../editor/WorkflowBlockListEditor';
import type { WorkflowDocumentPresentation } from '../editor/workflowDocumentPresentation';
import { resolveWorkflowStepAgentId, useWorkflowStepEngineSummary, WorkflowRetryPill } from '../editor/WorkflowBlockSummary';
import { WorkflowFloatingBar } from '../editor/stepIo/WorkflowFloatingBar';
import { useWorkflowStepPaneCoveredPx, WorkflowOpenStepAnchor } from '../editor/stepIo/WorkflowStepPaneHost';
import { WorkflowBlockActionsMenu, type WorkflowBlockAction } from '../editor/WorkflowBlockActionsMenu';
import type { WorkflowSettingsPart } from '../editor/workflowSettingsReveal';
import {
  addWorkflowFailureStepsActions,
  copyWorkflowBlockYamlAction,
  duplicateWorkflowBlockAction,
  removeWorkflowBlockAction,
  type WorkflowBlockEditActionContext,
} from '../editor/workflowBlockEditActions';
import {
  createWorkflowEditorReadable,
  useWorkflowEditorSelector,
  type WorkflowEditorDraftStore,
  type WorkflowEditorReadable,
} from '../editor/workflowEditorDraftStore';
import {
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
  type WorkflowFlowNodeRunState,
  type WorkflowFlowProjection,
} from './workflowFlowProjection';

/** Zoom moves in tenths between half and one and a half times the canvas's reading size. */
const ZOOM_STEP = 0.1;
/** The Starts card (360) centred, with the zoom pill and its margin free on either side of it, and room below it. */
const ZOOM_FLOATS_FROM = { width: 780, height: 360 } as const;
/** What the floating zoom takes of the drawing's foot, with air above it. */
const ZOOM_CLEAR_PX = 64;
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 1.5;
// The mark is where a step is held to drag it.
const GRAB_CURSOR_STYLE = (Platform.OS === 'web' ? { cursor: 'grab' } : {}) as ViewStyle;
const clampZoom = (value: number) =>
  Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(value * 10) / 10));
/** Fit shows the whole map, so it may go below the smallest reading step; + leads back to the steps. */
const fitZoom = (available: number, mapHeight: number) =>
  Math.min(1, Math.max(0.01, Math.floor((available / mapHeight) * 100) / 100));

type Props = Readonly<{
  draftStore: WorkflowEditorDraftStore;
  projection: WorkflowFlowProjection;
  definition: WorkflowDefinitionV1;
  onChange: WorkflowBlockEditActionContext['onChange'];
  onCommitChange?: () => void;
  /** The page's in-place Undo for a removal: the same owner the List reports its removals to. */
  onBlockRemoved?: (removal: WorkflowBlockRemoval) => void;
  selectedBlockId: string | null;
  highlightedBlockIds?: readonly string[];
  /** The step open in the pane over the Canvas's foot: its card stays in the part that is left. */
  openBlockId?: string | null;
  onSelectBlock: (blockId: string | null) => void;
  onEditStep: (target: WorkflowFlowEditTarget) => void;
  composerScope?: AuthoringComposerScope;
  currentWorkflowRef?: string | null;
  /** Every attached trigger, from the trigger owner (its sentence presentation). */
  triggers: React.ReactNode;
  /** Opens Workflow settings (its inputs, defaults and roles): the Starts card's footer (lab `.wc-start` foot). */
  onOpenSettings?: (part: WorkflowSettingsPart) => void;
  /** The workflow's Result, from its owner in the canvas presentation. */
  result: React.ReactNode;
  /** The Run the canvas shows state for: the editor's one inspected-Run answer. */
  runId: string | null;
  runTitle?: string;
  runContinuation?: React.ReactNode;
  /**
   * The Run is shown on purpose (a test, a debugged Run), with what a step it never reached says once it ended.
   * `onlyRun`: the drawing shows that Run and takes no new steps (a test while it runs, a debugged Run until Exit).
   */
  runShown?: Readonly<{ unreachedLabel?: string; onlyRun?: true }>;
  /** The room a bar floating over the top of the drawing takes from it. */
  topInsetPx?: number;
  runDefinition?: WorkflowDefinitionV1 | null;
  runFrozenChildren?: Readonly<Record<string, WorkflowDefinitionV1>> | undefined;
  runScope?: Parameters<typeof useWorkflowCanvasRunStates>[0]['scope'];
  runAccountLifetime?: Parameters<typeof useWorkflowCanvasRunStates>[0]['accountLifetime'];
  runHistory?: Pick<Parameters<typeof useWorkflowCanvasRunStates>[0], 'retryAttempt' | 'reportFailure'>;
  /** How a step that waits for a person is answered on its own card. Absent, a card only says it waits. */
  renderStepAnswer?: ((invocationId: string, itemLabel: string | undefined) => React.ReactNode) | undefined;
  /** The editor's Account for entity carries; without it a step moves only through Move. */
  dragScope?: EntityDragScopeV1 | null;
  onCopyBlockYaml?: (block: WorkflowBlock) => void;
  /** False for a workflow this person cannot change (read-only or built-in): the same map, with nothing that writes. */
  editable?: boolean;
  /** What the host still offers and says for a step of a map it can't write otherwise (`WorkflowDocumentPresentation.step`). */
  readStepSlots?: WorkflowDocumentPresentation['step'];
  /** The new steps such a map still takes between its own (`WorkflowDocumentPresentation.add`). */
  add?: WorkflowDocumentPresentation['add'];
  /** The steps such a map still lets go to another place (`WorkflowDocumentPresentation.move`). */
  move?: WorkflowDocumentPresentation['move'];
  touchViewport?: boolean;
  /** Keeps the place a phone's Canvas was left at while a step's page is open. */
  keptView?: React.RefObject<ZoomableViewportPlace | null>;
  /** The Agents and models a step's engine line names, as the List's step cards read them. */
  authoringFacts?: SessionAuthoringControlFacts;
  /** Each block's first issue in the List's words, once the page reveals issues. */
  issueTexts?: Readonly<Record<string, string>>;
  /** The page's Defaults repair owns the Agent prompt for these steps. */
  stepsMissingDefaultAgent?: Readonly<Record<string, true>>;
  testIDPrefix: string;
}>;

/** A slot's carry context: which Account carries, which draft is open, and this canvas's instance. */
type CanvasCarry = Readonly<{
  runtime: EntityDragDropRuntime;
  scope: EntityDragScopeV1;
  draftId: string;
  instance: string;
}>;

const subscribeToNoCarry = () => () => {};

/** The step of this draft that a pointer is carrying, if any; one value, so carry frames do not render. */
function usePointerCarriedBlock(
  runtime: EntityDragDropRuntime,
  draftId: string,
  enabled: boolean,
): string | null {
  return React.useSyncExternalStore(
    enabled ? runtime.subscribe : subscribeToNoCarry,
    () => {
      if (!enabled) return null;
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
 * The editor's Canvas (UD3): the one Work map in edit mode. Each connection of a list this
 * draft owns takes a block (+) or, while a step is dragged, the step itself; a pressed step opens in its editor;
 * a configured retry reads beside the step's run state. Every change is one draft edit through the
 * editor's own change path, so each is one Undo.
 */
/** The lab's beat between a click and the open, long enough for a double-click to rename instead. */
const DOUBLE_CLICK_WAIT_MS = 220;

export function WorkflowEditorCanvas(props: Props): React.ReactElement {
  const { theme } = useUnistyles();
  const { draftStore, projection, onChange, onSelectBlock, onEditStep, testIDPrefix } =
    props;
  const runStates = useWorkflowCanvasRunStates({
    runId: props.runId,
    definition: props.runDefinition ?? null,
    frozenChildren: props.runFrozenChildren,
    scope: props.runScope,
    accountLifetime: props.runAccountLifetime,
    ...props.runHistory,
  });
  const [renaming, setRenaming] = React.useState<string | null>(null);
  // A step is held by its card and dragged; the connections it can go to are each one draft edit. The List
  // keeps the press path (its Move up and down) for anyone not dragging.
  const runtime = useEntityDragDropRuntime();
  const instance = React.useId();
  const draftId = draftStore.get().draftId;
  const editable = props.editable !== false;
  const { move } = props;
  const touchViewport = (editable || move !== undefined) && props.touchViewport === true;
  const takesSteps = editable && props.runShown?.onlyRun !== true;
  const movesSteps = takesSteps || move !== undefined;
  const hasConnectionSlots = movesSteps || props.add !== undefined;
  const dragScope = movesSteps && !touchViewport ? (takesSteps ? props.dragScope : move?.dragScope) ?? null : null;
  const carryingNow = usePointerCarriedBlock(runtime, draftId, dragScope !== null);
  // Carrying state is consumed only by connection slots; keeping it in a readable store prevents
  // drag/Move transitions from invalidating `canvasEdit` or re-rendering any untouched node cards.
  const [carryingStore] = React.useState(() =>
    createWorkflowEditorReadable<string | null>(carryingNow),
  );
  if (!touchViewport) carryingStore.stage(carryingNow);
  React.useLayoutEffect(() => {
    carryingStore.publish();
  });
  const clearMove = React.useCallback(() => carryingStore.set(null), [carryingStore]);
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
  // Each card is handed its own block, so an edit redraws the cards it changed and no other.
  const blockForNode = React.useCallback((node: WorkflowFlowNode) => blocksById.get(node.blockId), [blocksById]);
  // A node of this draft (not a child workflow's), so it can be renamed or moved here; none on a read-only map.
  const isOwnNode = React.useCallback(
    (node: WorkflowFlowNode) => editable && node.nodeId === node.blockId && node.kind !== 'evaluator',
    [editable],
  );
  const ownBlock = React.useCallback(
    (node: WorkflowFlowNode): WorkflowBlock | null => isOwnNode(node) ? (blockForNode(node) ?? null) : null,
    [blockForNode, isOwnNode],
  );
  const highlightedIds = React.useMemo(
    () => props.highlightedBlockIds?.length ? new Set(props.highlightedBlockIds) : null,
    [props.highlightedBlockIds],
  );
  const openBlockId = props.openBlockId ?? null;
  const topClearPx = props.topInsetPx ?? 0;
  const renderRowDecoration = React.useCallback((node: WorkflowFlowNode) => (<>
    {highlightedIds?.has(node.blockId) && ownBlock(node) !== null
      ? <WorkflowAgentChangeTint blockId={node.blockId} onCard />
      : null}
    {node.nodeId === openBlockId ? <WorkflowOpenStepAnchor topClearPx={topClearPx} bottomClearPx={ZOOM_CLEAR_PX} /> : null}
  </>), [highlightedIds, openBlockId, ownBlock, topClearPx]);
  const handleRequestPromptFocus = useEventCallback((blockId: string) =>
    onEditStep({ kind: 'prompt', blockId }),
  );
  // A pressed card is opened, not only selected: the Step I/O overlay is the one way into a step (lab
  // `canvas-authoring` → `io-agent`), so the canvas draws no separate Edit action to press after it.
  const openNode = useEventCallback((nodeId: string) => {
    const target = resolveWorkflowFlowEditTarget(projection, nodeId);
    onSelectBlock(target?.blockId ?? nodeId);
    if (target !== null) onEditStep(target);
  });
  // A double-click renames a step in place (lab round 6b, `canvas-rename`), so a pointer's single click on a
  // step this draft can rename opens it a beat later; a key press or a press without a click count opens at once.
  const pendingOpen = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  React.useEffect(() => () => {
    if (pendingOpen.current !== null) clearTimeout(pendingOpen.current);
  }, []);
  const handleSelectNode = useEventCallback((nodeId: string, pointerClicks: number) => {
    if (pendingOpen.current !== null) clearTimeout(pendingOpen.current);
    pendingOpen.current = null;
    const node = projection.nodesById.get(nodeId);
    const renameable = !touchViewport && node !== undefined && ownBlock(node) !== null;
    if (renameable && pointerClicks >= 2) {
      onSelectBlock(nodeId);
      setRenaming(nodeId);
      return;
    }
    if (renameable && pointerClicks === 1) {
      pendingOpen.current = setTimeout(() => {
        pendingOpen.current = null;
        openNode(nodeId);
      }, DOUBLE_CLICK_WAIT_MS);
      return;
    }
    openNode(nodeId);
  });
  // The card's ⋯ (lab round 6b `canvas › rename › Card ⋯ menu`): Open, Rename, then the List's own Duplicate and
  // Delete, so a removal is the same one labelled edit the editor's Undo reverses.
  const renameFromMenu = useEventCallback((blockId: string) => {
    onSelectBlock(blockId);
    setRenaming(blockId);
  });
  const readDraftForMenu = useEventCallback(() => draftStore.get());
  const changeFromMenu: Props['onChange'] = useEventCallback((...change) => onChange(...change));
  const selectFromMenu = useEventCallback((blockId: string | null) => onSelectBlock(blockId));
  const reportRemoval = useEventCallback((removal: WorkflowBlockRemoval) => props.onBlockRemoved?.(removal));
  const cardEdit = React.useMemo((): WorkflowCanvasCardEdit => ({
    open: openNode,
    rename: renameFromMenu,
    move: touchViewport && takesSteps ? carryingStore.set : undefined,
    context: { readDraft: readDraftForMenu, onChange: changeFromMenu, onSelect: selectFromMenu, onBlockRemoved: reportRemoval },
    copyYaml: props.onCopyBlockYaml,
  }), [carryingStore, changeFromMenu, openNode, props.onCopyBlockYaml, readDraftForMenu, renameFromMenu, reportRemoval, selectFromMenu, takesSteps, touchViewport]);
  const { readStepSlots } = props;
  const renderMenu = React.useCallback((node: WorkflowFlowNode, block: WorkflowBlock | undefined) => {
    if (!editable && block !== undefined && node.nodeId === node.blockId) {
      const actions = readStepSlots?.(block.id)?.actions ?? [];
      return <WorkflowBlockActionsMenu blockLabel={workflowBlockCardName(block)}
        actions={touchViewport && move?.offers(block.id) === true ? [moveStepAction(block.id, carryingStore.set), ...actions] : actions}
        testID={`${testIDPrefix}-node-${node.nodeId}-actions`} />;
    }
    return block === undefined || !isOwnNode(node) ? null : (
      <WorkflowCanvasCardMenu block={block} edit={cardEdit} testID={`${testIDPrefix}-node-${node.nodeId}-actions`} />
    );
  }, [cardEdit, carryingStore, editable, isOwnNode, move, readStepSlots, testIDPrefix, touchViewport]);
  const leftOutSteps = React.useMemo(() => readStepSlots === undefined ? undefined
    : new Set([...blocksById.keys()].filter(blockId => readStepSlots(blockId)?.leftOut === true)), [blocksById, readStepSlots]);
  const onNodeKeyDown = useEventCallback((node: WorkflowFlowNode, key: string) => {
    if (key !== 'F2' || ownBlock(node) === null) return false;
    setRenaming(node.blockId);
    return true;
  });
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
      hasConnectionSlots && resolveWorkflowCanvasNodeList(projection, node) !== null,
    [hasConnectionSlots, projection],
  );
  const renderSlot = React.useCallback(
    // A read-only map, or one showing a Run, has no "+" between its steps.
    (slot: HappierWorkMapSlot) => !hasConnectionSlots ? null : (
      <WorkflowCanvasSlot
        parentNodeId={slot.parentNodeId}
        index={slot.index}
        count={slot.count}
        carryingStore={carryingStore}
        carry={carry}
        onMoveComplete={touchViewport ? clearMove : undefined}
        draftStore={draftStore}
        projection={projection}
        onChange={onChange}
        adds={takesSteps || props.add !== undefined}
        add={takesSteps ? undefined : props.add}
        takesMove={takesSteps ? undefined : move?.takes}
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
      clearMove,
      draftStore,
      hasConnectionSlots,
      takesSteps,
      move,
      props.add,
      handleRequestPromptFocus,
      onChange,
      onSelectBlock,
      projection,
      props.composerScope,
      props.currentWorkflowRef,
      testIDPrefix,
      touchViewport,
    ],
  );
  const renderFact = React.useCallback(
    (node: WorkflowFlowNode, block: WorkflowBlock | undefined) => {
      // A step's own error branch says how it ends (lab `.wc-grp.err .then`): the run stops, or goes on.
      if (node.kind === 'stepFailure' && node.nodeId === `${node.blockId}#onFailure`) {
        const then = block !== undefined && 'onFailure' in block ? block.onFailure?.then : undefined;
        return then === undefined ? null : (
          <StatusPill
            testID={`${testIDPrefix}-node-${node.nodeId}-then`}
            variant={then === 'stop' ? 'danger' : 'neutral'}
            size="compact"
            shape="capsule"
            leading={<Icon name={then === 'stop' ? 'stop' : 'arrow-right'} size={ICON_SIZE.xxs}
              color={then === 'stop' ? theme.colors.state.danger.textForeground : theme.colors.text.secondary} />}
            style={[styles.thenPill, then === 'stop' ? styles.thenPillStop : null]}
            label={then === 'stop' ? t('workflows.sentence.thenStopRun') : t('workflows.sentence.thenContinue')}
          />
        );
      }
      // A step this person just added to a Run, or moved in it, says that here, as its card in the List does.
      const own = node.nodeId === node.blockId ? readStepSlots?.(node.blockId) : undefined;
      if (own?.ownNew !== undefined || own?.moved === true) return own.state ?? null;
      return block === undefined || !isOwnNode(node) ? null : <WorkflowRetryPill block={block} testID={`${testIDPrefix}-node-${node.nodeId}-retry`} />;
    },
    [isOwnNode, readStepSlots, testIDPrefix, theme.colors.state.danger.textForeground, theme.colors.text.secondary],
  );
  // Under an Agent step's name, what runs it (lab `canvas-authoring` "Claude Code · Opus 5.5"), on a read-only map too.
  const authoringFacts = props.authoringFacts;
  const { defaults, roles, inputs } = props.definition;
  const agentMarkForNode = React.useCallback((node: WorkflowFlowNode, size: number, block?: WorkflowBlock) => {
    if (node.nodeId !== node.blockId || block?.kind !== 'step') return null;
    const agentId = resolveWorkflowStepAgentId(defaults, block, authoringFacts);
    return <ExecutionRunAgentMark agentId={agentId} iconName={WORKFLOW_BLOCK_KIND_GLYPH.step} size={size} />;
  }, [authoringFacts, defaults]);
  const stepsMissingDefaultAgent = props.stepsMissingDefaultAgent;
  const renderSubtitle = React.useCallback(
    (node: WorkflowFlowNode, block: WorkflowBlock | undefined) => {
      if (node.nodeId !== node.blockId) return null;
      if (block?.kind === 'step') {
        if (stepsMissingDefaultAgent?.[block.id] === true) return null;
        return (
          <WorkflowCanvasStepEngine step={block} defaults={defaults} workflowRoles={roles} workflowInputs={inputs} authoringFacts={authoringFacts}
            testID={`${testIDPrefix}-node-${node.nodeId}-engine`} />
        );
      }
      // An Action, a called workflow, a Wait, a Code step and a Finish say what they run, as the List's cards do.
      if (block?.kind !== 'action' && block?.kind !== 'workflow' && block?.kind !== 'wait' && block?.kind !== 'code' && block?.kind !== 'finish') return null;
      const line = workflowBlockCardSubtitle(block, node.label);
      return line === null ? null : (
        <Text testID={`${testIDPrefix}-node-${node.nodeId}-kind`} numberOfLines={1} style={styles.stepEngine}>{line}</Text>
      );
    },
    [authoringFacts, defaults, inputs, roles, stepsMissingDefaultAgent, testIDPrefix],
  );
  const issueTexts = props.issueTexts;
  const renderIssue = React.useCallback(
    (node: WorkflowFlowNode) => {
      const issue = node.nodeId === node.blockId ? issueTexts?.[node.blockId] : undefined;
      return issue === undefined ? null : (
        <Text testID={`${testIDPrefix}-node-${node.nodeId}-issue`} accessibilityRole="alert" style={styles.issue}>{issue}</Text>
      );
    },
    [issueTexts, testIDPrefix],
  );
  const { renderStepAnswer } = props;
  const renderAnswer = React.useCallback(
    (_node: WorkflowFlowNode, waiting: WorkflowFlowNodeRunState, several: boolean) =>
      renderStepAnswer?.(waiting.invocationId, several ? waiting.repetitions?.at(-1)?.label : undefined) ?? null,
    [renderStepAnswer],
  );
  const bindLeading = React.useCallback(
    (node: WorkflowFlowNode, leading: React.ReactNode, block: WorkflowBlock | undefined) => {
      const held = isOwnNode(node) || (node.nodeId === node.blockId && node.kind !== 'evaluator' && move?.offers(node.blockId) === true);
      return carry === null || block === undefined || !held ? leading : (
        <WorkflowCanvasGrip carry={carry} block={block} testIDPrefix={testIDPrefix}>
          {leading}
        </WorkflowCanvasGrip>
      );
    },
    [carry, isOwnNode, move, testIDPrefix],
  );
  const inputCount = props.definition.inputs?.length ?? 0;
  const roleCount = props.definition.roles?.length ?? 0;
  const { onOpenSettings } = props;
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
        {onOpenSettings === undefined ? null : (
          <View testID={`${testIDPrefix}-starts-settings`} style={styles.startsFoot}>
            {/* What every run starts with, one press from the settings that hold it. */}
            <TextLinkButton testID={`${testIDPrefix}-starts-inputs`} tone="quiet" size="meta" icon="brackets-curly"
              label={withCount(t('workflows.canvas.inputs'), inputCount)} onPress={() => onOpenSettings('inputs')} />
            <TextLinkButton testID={`${testIDPrefix}-starts-defaults`} tone="quiet" size="meta" icon="sliders-horizontal"
              label={t('workflows.canvas.defaults')} onPress={() => onOpenSettings('defaults')} />
            <TextLinkButton testID={`${testIDPrefix}-starts-roles`} tone="quiet" size="meta" icon="users"
              label={withCount(t('workflows.canvas.roles'), roleCount)} onPress={() => onOpenSettings('roles')} />
          </View>
        )}
      </SurfaceCard>
    ),
    [inputCount, onOpenSettings, props.triggers, roleCount, testIDPrefix, theme.colors.text.secondary],
  );
  const canvasEdit = React.useMemo(
    (): WorkflowFlowCanvasEdit => ({
      holdsList,
      blockForNode,
      onNodeKeyDown,
      renderLabel,
      ...(highlightedIds === null && openBlockId === null ? {} : { renderRowDecoration }),
      renderSlot,
      renderFact,
      renderSubtitle,
      renderIssue,
      renderAnswer,
      renderMenu,
      bindLeading,
      header: canvasHeader,
      footer: props.result,
    }),
    [
      bindLeading,
      blockForNode,
      canvasHeader,
      holdsList,
      highlightedIds,
      openBlockId,
      props.result,
      onNodeKeyDown,
      renderAnswer,
      renderFact,
      renderIssue,
      renderLabel,
      renderMenu,
      renderRowDecoration,
      renderSlot,
      renderSubtitle,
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
        agentMarkForNode={agentMarkForNode}
        canvasEdit={canvasEdit}
        quietsUnreached={props.runShown !== undefined}
        leftOutSteps={leftOutSteps}
        notStartedLabel={props.runShown?.unreachedLabel}
        intrinsicSpine={touchViewport}
        testIDPrefix={testIDPrefix}
      />
    ),
    [
      agentMarkForNode,
      canvasEdit,
      handleSelectNode,
      leftOutSteps,
      projection,
      props.onEditStep,
      props.runShown,
      props.selectedBlockId,
      runStates,
      testIDPrefix,
      touchViewport,
    ],
  );

  // The drawing's own ground, a half step from the page to the navigation plane, so white cards stand on it (lab `--wc-cv`).
  const materialColor = useHappierMaterialColorResolver();
  const { base } = theme.colors.surface;
  const { canvas: plane } = theme.colors.background;
  const ground = React.useMemo(() => {
    const [page, navigation] = [parseThemeColor(base), parseThemeColor(plane)];
    return materialColor(page === null || navigation === null ? base : page.mix(navigation, 0.55).rgb().string(), 'transparent');
  }, [base, materialColor, plane]);
  const dotGridWebStyle = React.useMemo<ViewStyle | null>(() => {
    if (Platform.OS !== 'web') return null;
    const dotColor = theme.dark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.09)';
    return {
      cursor: 'grab',
      backgroundImage: `radial-gradient(circle, ${dotColor} 1.1px, transparent 1.4px)`,
      backgroundSize: '20px 20px',
    } as unknown as ViewStyle;
  }, [theme.dark]);
  const viewportProps = {
    content: flowMap,
    style: [styles.canvas, { backgroundColor: ground }, dotGridWebStyle],
    testIDPrefix,
    runContinuation: props.runContinuation,
    topInsetPx: props.topInsetPx ?? 0,
    runTitle: editable && (runStates?.size ?? 0) > 0 ? props.runTitle : undefined,
  };
  return touchViewport ? (
    <WorkflowCanvasTouchViewport {...viewportProps} carryingStore={carryingStore} clearMove={clearMove}
      {...(props.keptView === undefined ? {} : { keptView: props.keptView })} />
  ) : (
    <WorkflowCanvasScrollViewport {...viewportProps} dropDom={dropDom} />
  );
}

type CanvasViewportProps = Readonly<{
  content: React.ReactNode;
  style: StyleProp<ViewStyle>;
  testIDPrefix: string;
  runTitle: string | undefined;
  topInsetPx: number;
  runContinuation?: React.ReactNode;
}>;

function WorkflowCanvasScrollViewport({
  content, style, testIDPrefix, runTitle, runContinuation, topInsetPx, dropDom,
}: CanvasViewportProps & Readonly<{ dropDom: React.Ref<View> }>): React.ReactElement {
  const [zoom, setZoom] = React.useState(1);
  // Zoom lays the map out at the width it will be drawn at, then scales it, so it always fits across
  // and its height is the drawn height: the page scrolls it like any document.
  const [viewportHeight, setViewportHeight] = React.useState<number | null>(null);
  const [width, setWidth] = React.useState<number | null>(null);
  const [mapHeight, setMapHeight] = React.useState<number | null>(null);
  const [floats, setFloats] = React.useState(false);
  const onViewportLayout = React.useCallback(
    (event: LayoutChangeEvent) => {
      setViewportHeight(event.nativeEvent.layout.height);
      setFloats(event.nativeEvent.layout.width >= ZOOM_FLOATS_FROM.width && event.nativeEvent.layout.height >= ZOOM_FLOATS_FROM.height);
    },
    [],
  );
  // The zoom floats over the drawing (lab `.wc-zoom`) while it stays clear of the card that heads it; a narrower pane, or
  // a Run's own words beside it, gives it a row of its own.
  const zoomFloats = floats && runTitle === undefined && !runContinuation;
  const { paddingTop: ownTop, paddingBottom } = zoomFloats ? styles.canvasUnderZoom : styles.canvasScrollContent;
  const paddingTop = ownTop + topInsetPx;
  // An open step lies over the drawing's foot: the drawing scrolls clear of it, and the zoom and Fit keep to what is left.
  const coveredPx = useWorkflowStepPaneCoveredPx();
  const contentCoveredPx = zoomFloats ? coveredPx : 0;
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
  const cancelNativePresses = useNativeMultiTouchCancellation(true);
  const fit = () => {
    if (viewportHeight === null || mapHeight === null || mapHeight === 0) {
      setZoom(1);
    } else {
      const availableHeight = viewportHeight - paddingTop - paddingBottom - contentCoveredPx;
      setZoom(fitZoom(availableHeight, mapHeight));
    }
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  };
  const frame = (
    <View
      ref={dropDom}
      onLayout={onFrameLayout}
      style={[
        styles.frame,
        scaled && mapHeight !== null ? [styles.frameScaled, { height: mapHeight * zoom }] : null,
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
        {content}
      </View>
    </View>
  );

  return (
    <View style={[style, coveredPx > 0 && !zoomFloats ? { paddingBottom: coveredPx } : null]} testID={`${testIDPrefix}-canvas-surface`}>
      <PopoverScrollSourceProvider scrollSourceRef={scrollRef}>
      <ScrollView
        ref={scrollRef}
        testID={`${testIDPrefix}-viewport`}
        style={styles.canvasScroll}
        onLayout={onViewportLayout}
        // Dragging the ground and the wheel move it, as any canvas; a scrollbar would say it is a page.
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[styles.canvasScrollContent, zoomFloats ? styles.canvasUnderZoom : null, topInsetPx === 0 ? null : { paddingTop },
          contentCoveredPx === 0 ? null : { paddingBottom: paddingBottom + contentCoveredPx }]}
        keyboardShouldPersistTaps="handled"
      >
        {cancelNativePresses ? <GestureDetector gesture={cancelNativePresses}>{frame}</GestureDetector> : frame}
      </ScrollView>
      </PopoverScrollSourceProvider>
      <View style={zoomFloats ? [styles.floatingToolbar, contentCoveredPx === 0 ? null : { bottom: styles.floatingToolbar.bottom + contentCoveredPx }] : styles.scrollToolbar} pointerEvents="box-none" testID={`${testIDPrefix}-toolbar`}>
        <WorkflowCanvasZoomControls testIDPrefix={testIDPrefix} zoom={zoom} fit={fit} runTitle={runTitle}
          zoomOut={() => setZoom(value => clampZoom(value - ZOOM_STEP))}
          zoomIn={() => setZoom(value => clampZoom(value + ZOOM_STEP))}
          readingSize={() => setZoom(1)}
        />
        {runContinuation}
      </View>
    </View>
  );
}

function useMeasuredSize(): readonly [ZoomSize, (event: LayoutChangeEvent) => void] {
  const [size, setSize] = React.useState<ZoomSize>({ width: 0, height: 0 });
  const measure = React.useCallback(({ nativeEvent: { layout: { width, height } } }: LayoutChangeEvent) => {
    setSize(current => current.width === width && current.height === height ? current : { width, height });
  }, []);
  return [size, measure];
}

function WorkflowCanvasTouchViewport({
  content, style, testIDPrefix, runTitle, runContinuation, carryingStore, clearMove, keptView,
}: CanvasViewportProps & Readonly<{
  carryingStore: WorkflowEditorReadable<string | null>;
  clearMove: () => void;
  keptView?: React.RefObject<ZoomableViewportPlace | null>;
}>): React.ReactElement {
  const [viewportSize, measureViewport] = useMeasuredSize();
  const [imageSize, measureDrawing] = useMeasuredSize();
  const camera = useZoomableViewport({
    viewportSize, imageSize, interactiveContent: true, keptView,
    // Cards are laid out in logical points, independently of display density.
    devicePixelRatio: 1,
  });
  // A plain wheel moves along the steps at every size; Ctrl or a trackpad pinch zooms.
  useWheelZoom(camera.interactiveContentRef, { ...camera.wheelHandlers, plainWheel: () => 'pan' });
  return (
    <View style={style} testID={`${testIDPrefix}-canvas-surface`}>
      <GestureDetector gesture={camera.gesture}>
        <View ref={camera.interactiveContentRef} style={styles.touchViewport}
          testID={`${testIDPrefix}-viewport`} onLayout={measureViewport}>
          <View testID={`${testIDPrefix}-drawing`} onLayout={measureDrawing} style={styles.drawing}>
            <Animated.View style={camera.contentStyle}>{content}</Animated.View>
          </View>
        </View>
      </GestureDetector>
      <View style={styles.touchToolbar} testID={`${testIDPrefix}-toolbar`}>
        <WorkflowCanvasZoomControls testIDPrefix={testIDPrefix} fit={camera.fit} zoomIn={camera.zoomIn} zoomOut={camera.zoomOut} />
        <WorkflowCanvasMoveCancel carryingStore={carryingStore} onCancel={clearMove} testIDPrefix={testIDPrefix} />
        {runContinuation}
      </View>
      {runTitle === undefined ? null : (
        <Text testID={`${testIDPrefix}-run-provenance`} numberOfLines={1} style={[styles.stepEngine, styles.touchProvenance]}>
          {t('workflows.canvas.runProvenance', { run: runTitle })}
        </Text>
      )}
    </View>
  );
}

function WorkflowCanvasZoomControls({
  testIDPrefix, zoom, fit, zoomOut, zoomIn, readingSize, runTitle,
}: Readonly<{
  testIDPrefix: string;
  zoom?: number;
  fit: () => void;
  zoomOut: () => void;
  zoomIn: () => void;
  readingSize?: () => void;
  runTitle?: string | undefined;
}>): React.ReactElement {
  // The touch Canvas has no readout; its buttons are sized for a finger.
  const buttonSize = zoom === undefined ? 44 : 28;
  const percent = zoom === undefined ? null : t('workflows.canvas.zoom', { percent: Math.round(zoom * 100) });
  return (
    <WorkflowFloatingBar radius={999} style={[styles.zoomPill, zoom === undefined ? styles.zoomPillTouch : null]}>
      <IconButton
        testID={`${testIDPrefix}-zoom-out`}
        iconName="minus"
        variant="plain"
        size={buttonSize}
        iconSize={ICON_SIZE.xs}
        accessibilityLabel={t('workflows.canvas.zoomOut')}
        tooltip={t('workflows.canvas.zoomOut')}
        disabled={zoom !== undefined && zoom <= ZOOM_MIN}
        onPress={zoomOut}
      />
      {percent === null || readingSize === undefined ? null : (
        <View style={styles.zoomValue}>
          <TextLinkButton
            testID={`${testIDPrefix}-zoom`}
            label={percent}
            accessibilityLabel={`${percent}, ${t('files.viewer.actualSize')}`}
            tone="quiet"
            size="meta"
            onPress={readingSize}
          />
        </View>
      )}
      <IconButton
        testID={`${testIDPrefix}-zoom-in`}
        iconName="plus"
        variant="plain"
        size={buttonSize}
        iconSize={ICON_SIZE.xs}
        accessibilityLabel={t('workflows.canvas.zoomIn')}
        tooltip={t('workflows.canvas.zoomIn')}
        disabled={zoom !== undefined && zoom >= ZOOM_MAX}
        onPress={zoomIn}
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
      {runTitle === undefined ? null : (
        <>
          <View style={styles.pillDivider} />
          <Text testID={`${testIDPrefix}-run-provenance`} style={styles.stepEngine}>
            {t('workflows.canvas.runProvenance', { run: runTitle })}
          </Text>
        </>
      )}
    </WorkflowFloatingBar>
  );
}

/** Interactive canvas content keeps its own press and drag; the bare ground pans. */
const CANVAS_PAN_EXCLUDED = `button, a, input, textarea, select, [role="button"], [role="link"], [role="radio"], [role="switch"], [role="tab"], [role="combobox"], ${WEB_MENU_ROW_SELECTOR}, [draggable="true"], [contenteditable="true"]`;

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

function WorkflowCanvasMoveCancel({ carryingStore, onCancel, testIDPrefix }: Readonly<{
  carryingStore: WorkflowEditorReadable<string | null>;
  onCancel: () => void;
  testIDPrefix: string;
}>): React.ReactElement | null {
  const carrying = useWorkflowEditorSelector(carryingStore, readCarrying);
  return carrying === null ? null : (
    <View style={styles.fitAction}>
      <TextLinkButton testID={`${testIDPrefix}-move-cancel`} label={t('common.cancel')} onPress={onCancel} />
    </View>
  );
}

/** One connection: a block (+), or, while a step is carried, the place it can go. */
const WorkflowCanvasSlot = React.memo(function WorkflowCanvasSlot(
  props: Readonly<{
    parentNodeId: string | null;
    index: number;
    count: number;
    carryingStore: WorkflowEditorReadable<string | null>;
    carry: CanvasCarry | null;
    onMoveComplete: (() => void) | undefined;
    draftStore: WorkflowEditorDraftStore;
    projection: WorkflowFlowProjection;
    onChange: Props['onChange'];
    /** Whether a new step may come here at all; while one is carried, only `takesMove` decides. */
    adds: boolean;
    add: Props['add'];
    takesMove: NonNullable<Props['move']>['takes'] | undefined;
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
  const readMoved = (blockId: string) => {
    const currentDraft = draftStore.get();
    const current = resolveWorkflowCanvasSlot(currentDraft, projection, slot);
    if (current === null || !canMoveWorkflowBlockToSlot(currentDraft, blockId, current)) return null;
    const result = applyWorkflowDefinitionEditsV1(currentDraft, [
      { kind: 'move_block', blockId, slot: current },
    ]);
    return result.ok && props.takesMove?.(result.draft, blockId) !== false ? result.draft : null;
  };
  // Every connection answers this while a step is carried. Only a Run has to see the moved draft for it.
  const takesBlock = (blockId: string) => {
    if (props.takesMove !== undefined) return readMoved(blockId) !== null;
    const currentDraft = draftStore.get();
    const current = resolveWorkflowCanvasSlot(currentDraft, projection, slot);
    return current !== null && canMoveWorkflowBlockToSlot(currentDraft, blockId, current);
  };
  const canMove = useEventCallback(takesBlock);
  const apply = useEventCallback((blockId: string) => {
    const moved = readMoved(blockId);
    if (moved === null) return false;
    props.onChange(moved, t('workflows.editor.history.moveStep'), undefined, { kind: 'reordered', blockId });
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
    if (carrying !== null && apply(carrying)) props.onMoveComplete?.();
  });
  if (place === null) return null;
  const addsHere = props.adds && props.add?.takes(place.list, place.index) !== false;
  // A place that would leave the step where it is, or inside itself, takes nothing.
  const content =
    carrying !== null ? (
      !takesBlock(carrying) ? null : (
        <WorkflowCanvasMoveHere testID={testID} onPress={handlePressMoveHere} />
      )
    ) : !addsHere ? null : (
      <WorkflowAddBlockMenu
        // An empty list's one place to add says so in words (lab `.wc-slot`); between steps the + is enough.
        variant={count === 0 ? 'place' : 'connection'}
        offers={props.add?.offers}
        onFailurePath={parentNodeId !== null && projection.nodesById.get(parentNodeId)?.kind === 'stepFailure'}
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
  // A place that takes no new step still takes one that is dragged to it.
  if (content === null && (carrying !== null || props.carry === null || props.takesMove === undefined)) return null;
  return props.carry === null ? (
    content
  ) : (
    <WorkflowCanvasDropTarget
      carry={props.carry}
      targetId={`${testID}:${props.carry.instance}`}
      draftStore={draftStore}
      canMove={canMove}
      apply={apply}
      testID={testID}
      empty={count === 0}
      carrying={carrying !== null}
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
    testID: string;
    /** An empty list's one place, which says in words what it takes. */
    empty: boolean;
    /** A step is held: the connection is a place for it. */
    carrying: boolean;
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
    getBounds: () => reachAround(readWindowBounds(toTreeDropMeasurableRef(host.current))),
    resolve: ({ item }) => {
      if (item.kind !== 'workflow-block' || item.draftId !== carry.draftId) {
        return refused('workflow_block_other_draft', t('entityDragDrop.reasons.generic'));
      }
      const block = getWorkflowDraftBlockIndex(props.draftStore.get()).blocksById.get(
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
            target: workflowBlockCardName(block),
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
    <View ref={hostRef as React.Ref<View>} style={over && props.empty ? styles.dropFillsPlace : null}>
      {props.carrying
        ? <WorkflowCanvasDropPlace testID={props.testID} over={over} empty={props.empty} />
        : props.children}
    </View>
  );
});

/**
 * The connection's (+) while a step is carried. The one that would take it opens into the words "Drop here";
 * the others step back (lab `.wc-plus.hot`, `.wc-slot.hot`).
 */
const WorkflowCanvasDropPlace = React.memo(function WorkflowCanvasDropPlace(
  props: Readonly<{ testID: string; over: boolean; empty: boolean }>,
): React.ReactElement {
  const { theme } = useUnistyles();
  const words = props.over ? t('workflows.canvas.dropHere') : props.empty ? t('workflows.page.blocks.paletteTitle') : null;
  return (
    <View testID={props.testID} style={[props.empty ? workflowEditorStyles.placeAdd : workflowEditorStyles.connectionAdd,
      words === null || props.empty ? null : styles.dropWords, props.over ? styles.dropOver : props.empty ? null : styles.dropResting,
      props.over && props.empty ? styles.dropOverPlace : null]}>
      <Icon name="plus" size={props.empty ? ICON_SIZE.xs : ICON_SIZE.xxs}
        color={props.over ? theme.colors.text.primary : theme.colors.text.secondary} />
      {words === null ? null : (
        <Text numberOfLines={1} style={[props.empty ? workflowEditorStyles.emptyPlaceLabel : workflowEditorStyles.placeAddLabel, props.over ? styles.dropOverLabel : null]}>{words}</Text>
      )}
    </View>
  );
});

/** A held step is caught near its place, not only on the small (+): beside it as far as the opened place, half a step gap above and below. */
function reachAround(bounds: ReturnType<typeof readWindowBounds>): ReturnType<typeof readWindowBounds> {
  if (bounds === null) return null;
  const x = bounds.height * 4;
  const y = bounds.height * 0.9;
  return { x: bounds.x + bounds.width / 2 - x, y: bounds.y - y, width: 2 * x, height: bounds.height + 2 * y };
}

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
  const label = workflowBlockCardName(block);
  const subtitle = block.kind === 'step' ? null : workflowBlockCardSubtitle(block, label);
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
    // The carried card is the step's own: its mark, its name, what it runs.
    describe: () => ({ title: label, ...(subtitle === null ? {} : { subtitle }), renderMark: () => props.children }),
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
  // The whole card is what is carried, and the map draws it, so the map's card element is the one that fades.
  React.useLayoutEffect(() => {
    const card = active ? readCardElement(host.current) as Readonly<{ style?: { opacity: string } }> | null : null;
    if (!card?.style) return undefined;
    const { style } = card;
    style.opacity = String(HAPPIER_CARRIED_SOURCE_OPACITY);
    return () => { style.opacity = ''; };
  }, [active]);
  return (
    <View
      ref={hostRef as React.Ref<View>}
      testID={`${props.testIDPrefix}-grip-${block.id}`}
      style={GRAB_CURSOR_STYLE}
    >
      {props.children}
    </View>
  );
});

type WorkflowCanvasCardEdit = Readonly<{
  open: (blockId: string) => void;
  rename: (blockId: string) => void;
  move: ((blockId: string) => void) | undefined;
  context: WorkflowBlockEditActionContext;
  copyYaml: ((block: WorkflowBlock) => void) | undefined;
}>;

/** A phone's way to move a step on the Canvas: it is taken up here and put down at a connection. */
const moveStepAction = (blockId: string, move: (blockId: string) => void): WorkflowBlockAction =>
  ({ id: 'move', label: t('workflows.editor.history.moveStep'), icon: 'arrows-out', onSelect: () => move(blockId) });

/** A card's ⋯ on the editable Canvas; its actions are built when it renders, from the canvas's stable handlers. */
const WorkflowCanvasCardMenu = React.memo(function WorkflowCanvasCardMenu(props: Readonly<{
  block: WorkflowBlock;
  edit: WorkflowCanvasCardEdit;
  testID: string;
}>): React.ReactElement | null {
  const { block, edit } = props;
  const { move } = edit;
  const actions: readonly WorkflowBlockAction[] = [
    { id: 'open', label: t('common.open'), icon: 'sliders-horizontal', onSelect: () => edit.open(block.id) },
    // F2 renames the focused card (the Canvas's own key handler).
    { id: 'rename', label: t('common.rename'), icon: 'pencil-simple', shortcut: 'F2', onSelect: () => edit.rename(block.id) },
    ...(move === undefined ? [] : [moveStepAction(block.id, move)]),
    { ...duplicateWorkflowBlockAction(edit.context, block), icon: 'copy' },
    ...(edit.copyYaml ? [{ ...copyWorkflowBlockYamlAction(edit.copyYaml, block), icon: 'file-text' as const }] : []),
    ...addWorkflowFailureStepsActions(edit.context, block).map(action => ({ ...action, icon: 'warning-circle' as const })),
    { ...removeWorkflowBlockAction(edit.context, block), icon: 'trash' },
  ];
  return <WorkflowBlockActionsMenu blockLabel={workflowBlockCardName(block)} actions={actions} testID={props.testID} />;
});

/** What runs a step, read from the engine owner the List's step card reads, in the card's one subtitle line. */
function WorkflowCanvasStepEngine(props: Readonly<{
  step: WorkflowStep;
  defaults: WorkflowDefinitionV1['defaults'];
  workflowRoles: WorkflowDefinitionV1['roles'];
  workflowInputs: WorkflowDefinitionV1['inputs'];
  authoringFacts: SessionAuthoringControlFacts | undefined;
  testID: string;
}>): React.ReactElement {
  const engine = useWorkflowStepEngineSummary({
    step: props.step,
    defaults: props.defaults,
    workflowRoles: props.workflowRoles,
    workflowInputs: props.workflowInputs,
    ...(props.authoringFacts === undefined ? {} : { authoringFacts: props.authoringFacts }),
  });
  return <Text testID={props.testID} numberOfLines={1} style={styles.stepEngine}>{engine}</Text>;
}

function WorkflowCanvasRename(props: Readonly<{
  block: WorkflowBlock;
  onChange: (name: string) => void;
  onDone: () => void;
  testIDPrefix: string;
}>): React.ReactElement {
  const controlRef = React.useRef<TextInput | null>(null);
  // The name starts selected, so typing replaces it and the card shows it is being edited (lab `canvas-rename`).
  React.useEffect(() => {
    const field: (TextInput & Readonly<{ select?: () => void }>) | null = controlRef.current;
    field?.focus();
    field?.select?.();
  }, []);
  const label = workflowBlockCardName(props.block);
  return <InlineTextField style={styles.renameField} placeholderTone="ink" editor={{
    value: props.block.name ?? '', placeholder: label, controlRef,
    accessibilityLabel: `${t('workflows.editor.rename')} · ${label}`,
    onChangeText: props.onChange, onCommit: props.onDone,
    testID: `${props.testIDPrefix}-rename-${props.block.id}`,
  }} />;
}

const styles = StyleSheet.create((theme) => ({
  // The card label's own step (`mapLabel`), so renaming in place keeps the card's height.
  renameField: { ...workTextStyle('mapLabel'), color: theme.colors.text.primary, flex: 1 },
  canvas: {
    flex: 1,
    minHeight: 0,
    position: 'relative',
    overflow: 'hidden',
  },
  touchViewport: {
    flex: 1,
    minHeight: 0,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  drawing: { flexShrink: 0 },
  touchToolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: theme.space.s8,
    paddingHorizontal: theme.space.s16,
    paddingVertical: theme.space.s8,
  },
  touchProvenance: {
    paddingHorizontal: theme.space.s16,
    paddingBottom: theme.space.s8,
  },
  canvasScroll: {
    flex: 1,
    minHeight: 0,
  },
  canvasScrollContent: {
    flexGrow: 1,
    alignItems: 'center',
    paddingTop: theme.space.s8,
    paddingHorizontal: theme.space.s24,
    paddingBottom: theme.space.s24,
  },
  // With room for the zoom to float, the drawing stands apart from the header and its last step scrolls clear of the zoom.
  canvasUnderZoom: { paddingTop: theme.space.s40, paddingBottom: theme.space.s16 + ZOOM_CLEAR_PX },
  floatingToolbar: { position: 'absolute', left: theme.space.s16, bottom: theme.space.s16 },
  // How an error branch ends (lab `.wc-grp.err .then`).
  thenPill: { minHeight: 22, borderWidth: 1, borderColor: theme.colors.border.divider, backgroundColor: theme.colors.surface.base },
  thenPillStop: {
    borderColor: fadeThemeColor(theme.colors.state.danger.foreground, 0.25),
  },
  // The zoom controls' own row. Fit measures only the scroll area above it.
  scrollToolbar: {
    flexShrink: 0,
    paddingHorizontal: theme.space.s16,
    paddingBottom: theme.space.s8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space.s8,
  },
  // A floating instrument over the canvas (lab `.wc-zoom`): the floating material's paint, rim and lift
  // come from its owner; the pill is round.
  zoomPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s4,
    height: 36,
    paddingLeft: theme.space.s4,
    paddingRight: theme.space.s12,
  },
  zoomPillTouch: { height: 44 },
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
  issue: { ...Typography.variant('meta'), color: theme.colors.text.destructive, marginTop: theme.space.s4 },
  stepEngine: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
  },
  zoomValue: {
    alignSelf: 'stretch',
    minWidth: 42,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // The whole canvas: the map stands its steps on one centred spine at the lab's card width, so lanes and a
  // step's own error branch have the room beside it (lab `canvas-authoring`).
  frame: { width: '100%' },
  // A zoomed map keeps its unscaled layout box, which must not widen the page; at rest a selected card's ring may pass the edge.
  frameScaled: { overflow: 'hidden' },
  dropResting: { opacity: 0.55 },
  dropWords: { flexDirection: 'row', gap: theme.space.s6, minWidth: 132, width: 'auto', paddingHorizontal: theme.space.s12 },
  dropOver: {
    borderWidth: 1.5,
    borderColor: fadeThemeColor(theme.colors.text.primary, 0.62),
    backgroundColor: theme.colors.surface.pressed,
  },
  // An empty list's whole place takes the step: solid, over the dashed edge the map draws (lab `.wc-slot.hot`).
  dropFillsPlace: { position: 'absolute', top: -1, right: -1, bottom: -1, left: -1 },
  dropOverPlace: {
    flexGrow: 1,
    justifyContent: 'center',
    borderRadius: theme.borderRadius.lg,
    backgroundColor: fadeThemeColor(theme.colors.text.primary, 0.06),
  },
  dropOverLabel: { color: theme.colors.text.primary },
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
  startsFoot: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: theme.space.s16,
    marginTop: theme.space.s8,
    paddingTop: theme.space.s8,
    borderTopWidth: RNStyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.divider,
  },
}));

/** A footer link's count (Inputs 3), left off while there is none. */
function withCount(label: string, count: number): string {
  return count === 0 ? label : `${label} ${count}`;
}
