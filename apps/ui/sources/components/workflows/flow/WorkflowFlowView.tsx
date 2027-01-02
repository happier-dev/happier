import * as React from 'react';
import { View } from 'react-native';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import type { WorkflowInvocationPathV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';

import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t, usePreferredLanguage } from '@/text';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import {
    workflowLifecycleAwaitsDecision,
    type WorkflowInvocationLifecycleContext,
} from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { useUnistyles } from 'react-native-unistyles';

import { formatHappierWorkMapNodeName, resolveHappierWorkMapNodePosition, type HappierWorkMapDensity, type HappierWorkMapSlot } from '@happier-dev/plugin-ui/presentation';
import { useWorkflowFlowLoopScope } from './useWorkflowFlowLoopScope';
import { useWorkflowFlowNodeSlots, workflowFlowStyles as styles } from './useWorkflowFlowNodeSlots';
import { WorkMapView } from '@/components/work/map/WorkMapView';
import { indexWorkflowReusedFlowNodes } from '../run/workflowInvocationStructure';

import {
    foldWorkflowFlowNotTaken,
    listWorkflowFlowNotTakenNodeIds,
    listWorkflowFlowUnreachedNodeIds,
    narrowWorkflowFlowToRunPath,
    resolveWorkflowFlowEditTarget,
    type WorkflowFlowEditTarget,
    type WorkflowFlowNode,
    type WorkflowFlowNodeRunState,
    type WorkflowFlowProjection,
} from './workflowFlowProjection';

/**
 * Flow: a derived reading mode, not a second editor and not a canvas.
 *
 * It renders through the one Work map renderer (`WorkMapView`); this file
 * supplies only the workflow words: structure and state announcements, run
 * state, occurrences and the Edit action.
 *
 * Narrow and wide layouts share one vertical outline with the same execution
 * rails, so a phone never has to pan a desktop canvas to read a prompt. The
 * accessible order is the linear DOM order, connectors are decorative and
 * motionless, and every node action has a non-drag equivalent.
 */

/**
 * Authoring on the canvas (the desktop editor): the editor supplies the (+) on every connection of a
 * list it owns, a configured fact beside a node's state, the step's grip, and the map's two ends. The map stays the one renderer; these are only its producer slots.
 */
export type WorkflowFlowCanvasEdit = Readonly<{
    /** Whether a node holds a block list this draft can add to (its connections get the editor's slot). */
    holdsList: (node: WorkflowFlowNode) => boolean;
    /** The block a node draws, handed to the hooks below so each card follows its own block only. */
    blockForNode: (node: WorkflowFlowNode) => WorkflowBlock | undefined;
    renderSlot: (slot: HappierWorkMapSlot) => React.ReactNode;
    renderLabel: (node: WorkflowFlowNode) => React.ReactNode | undefined;
    renderRowDecoration?: (node: WorkflowFlowNode) => React.ReactNode;
    onNodeKeyDown: (node: WorkflowFlowNode, key: string) => boolean;
    /** An authored fact read beside the node's run state (a configured retry), never in its place. */
    renderFact?: (node: WorkflowFlowNode, block: WorkflowBlock | undefined) => React.ReactNode;
    /** A line under a card's name the editor owns (what runs a step); `null` keeps the map's own line. */
    renderSubtitle?: (node: WorkflowFlowNode, block: WorkflowBlock | undefined) => React.ReactNode;
    /** Why a card's block can't run yet, under the card. */
    renderIssue?: (node: WorkflowFlowNode) => React.ReactNode;
    /** How a step that waits for a person is answered, inside its card (lab `edge-waiting`). `several`: others of its items ran too. */
    renderAnswer?: (node: WorkflowFlowNode, waiting: WorkflowFlowNodeRunState, several: boolean) => React.ReactNode;
    /** The card's ⋯ (Open, Rename, Duplicate, Delete), shown on the cards this draft owns. */
    renderMenu?: (node: WorkflowFlowNode, block: WorkflowBlock | undefined) => React.ReactNode;
    /** The node's mark as the editor holds it (the step's grip), around the map's own mark. */
    bindLeading?: (node: WorkflowFlowNode, leading: React.ReactNode, block: WorkflowBlock | undefined) => React.ReactNode;
    header: React.ReactNode;
    footer: React.ReactNode;
}>;

function readPointerClicks(event: unknown): number {
    const detail = (event as { nativeEvent?: { detail?: unknown } } | undefined)?.nativeEvent?.detail;
    return typeof detail === 'number' ? detail : 0;
}

/**
 * The structural context a node's accessible name has to carry.
 *
 * Rails are decorative and hidden, so indentation alone communicates nothing
 * to a reader: a nested outline was heard as one flat run of buttons with no
 * way to tell which container a step belonged to or how many siblings it had.
 * Both sentences already exist as localized announcement copy.
 */
function describeNodeStructure(
    projection: WorkflowFlowProjection,
    node: WorkflowFlowNode,
): string {
    const { position, total, parent } = resolveHappierWorkMapNodePosition(projection, node);
    const positioned = t('workflows.a11y.stepContext', { block: formatHappierWorkMapNodeName(node), position, total });
    return parent === null
        ? positioned
        : t('workflows.a11y.groupContext', { group: formatHappierWorkMapNodeName(parent), block: positioned });
}

const EMPTY_OCCURRENCES: readonly WorkflowFlowNodeRunState[] = Object.freeze([]);
const EMPTY_NODE_IDS: ReadonlySet<string> = new Set();

export function WorkflowFlowView(props: Readonly<{
    invocationStatusContext?: WorkflowInvocationLifecycleContext;
    projection: WorkflowFlowProjection;
    selectedNodeId: string | null;
    /** `pointerClicks`: a pointer click's count on web (2 on a double-click); a key press or a press without one reads 0. */
    onSelectNode?: (nodeId: string, pointerClicks: number) => void;
    /**
     * Present only for an authored definition; observed activity has no
     * editable target. The target is the projection's answer, so a branch
     * frame reveals its owning group rather than an id no editor has.
     */
    onEditStep?: (target: WorkflowFlowEditTarget) => void;
    runStates?: ReadonlyMap<string, readonly WorkflowFlowNodeRunState[]>;
    reusedInvocations?: readonly WorkflowInvocationPathV1[];
    reusedFailures?: readonly WorkflowInvocationPathV1[];
    selectedInvocationId?: string | null;
    /** The press event travels so the caller can return focus to this node later. */
    onSelectOccurrence?: (invocationId: string, event?: Parameters<React.ComponentProps<typeof HappierPressable>['onPress']>[0]) => void;
    onSelectStep?: (invocationId: string, event?: Parameters<React.ComponentProps<typeof HappierPressable>['onPress']>[0]) => void;
    testIDPrefix?: string;
    /** `compact`: the live mini-map under a Work row — structure and state only. */
    density?: HappierWorkMapDensity;
    /**
     * The card around a compact map already says the Run's state in its header (a Review round card): each
     * step keeps its state mark and spoken name but not the visible word, so the state is said once.
     */
    runStateInHeader?: boolean;
    /**
     * A workflow's shape with nothing to run (an example tile, lab `nav-N3`): the map's own type and
     * lane captions, without ordinals, result lines or run facts. Its size is the caller's `density`.
     */
    preview?: boolean;
    /**
     * A live Run's map says what has not begun ("Not started", lab `run-A`): the label for an executable step
     * that has no occurrence yet. Omitted for a settled Run and for authoring/preview maps.
     */
    notStartedLabel?: string;
    /** The steps somebody took out of this Run while it went on. */
    leftOutSteps?: ReadonlySet<string>;
    /** The editor's Canvas shows this Run on purpose (a test, a debugged Run): what it never reached steps back. */
    quietsUnreached?: boolean;
    /** The Run succeeded: its map folds the failure-only work it never needed. */
    runSucceeded?: boolean;
    /** The Agent mark of a step's accepted selection, when the caller knows it; else a neutral mark. */
    agentMarkForNode?: (node: WorkflowFlowNode, markSize: number, block?: WorkflowBlock) => React.ReactNode | null;
    /** Canvas authoring; its owner opens the selected step itself, so the map draws no Edit action. */
    canvasEdit?: WorkflowFlowCanvasEdit;
    /** The authoring viewport scales the drawing without reflowing it. */
    intrinsicSpine?: boolean;
    previewLayout?: 'list';
}>): React.ReactElement {
    const testIDPrefix = props.testIDPrefix ?? 'workflow-flow';
    const { theme } = useUnistyles();
    const language = usePreferredLanguage();
    // Slots consume colours, whose identity survives Unistyles' per-render outer Proxy.
    const nodeTheme = React.useMemo(() => ({ colors: theme.colors }), [theme.colors]);
    const compact = props.density === 'compact';
    const canvasEdit = compact ? undefined : props.canvasEdit;
    const editTarget = props.onEditStep === undefined || props.selectedNodeId === null || canvasEdit !== undefined
        ? null
        : resolveWorkflowFlowEditTarget(props.projection, props.selectedNodeId);
    const editLabel = editTarget?.kind === 'prompt' ? t('workflows.a11y.editStep') : t('workflows.a11y.editBlock');
    const selectsOccurrence = props.onSelectOccurrence !== undefined;

    // A Run's loop draws one item at a time; compact and preview maps keep every occurrence.
    const loopScope = useWorkflowFlowLoopScope({
        enabled: selectsOccurrence && !compact && props.preview !== true,
        projection: props.projection,
        runStates: props.runStates,
        selectedInvocationId: props.selectedInvocationId ?? null,
        invocationStatusContext: props.invocationStatusContext,
        onSelectOccurrence: props.onSelectStep ?? props.onSelectOccurrence,
    });
    const runStates = loopScope.runStates;
    const reusedNodes = React.useMemo(() =>
        indexWorkflowReusedFlowNodes(props.reusedInvocations, props.reusedFailures, loopId => loopScope.loops.get(loopId)?.selectedIndex),
    [loopScope.loops, props.reusedInvocations, props.reusedFailures]);
    // Authoring edits the definition, so an editable Canvas draws every defined path whatever the inspected Run took.
    const foldsRunPath = canvasEdit === undefined;
    const notTaken = React.useMemo(() => foldsRunPath
        ? listWorkflowFlowNotTakenNodeIds(props.projection, runStates, { runSucceeded: props.runSucceeded === true, reusedNodes })
        : EMPTY_NODE_IDS, [foldsRunPath, props.projection, runStates, props.runSucceeded, reusedNodes]);
    const unreached = React.useMemo(() => props.quietsUnreached === true && runStates !== undefined
        ? listWorkflowFlowUnreachedNodeIds(props.projection, runStates) : EMPTY_NODE_IDS, [props.quietsUnreached, props.projection, runStates]);
    // A Run's map keeps the "Not taken" caption on the path it did not take and folds its steps (DESIGN-REVIEW-DEPLOY-2).
    // A card's small map draws only the path itself.
    const projection = React.useMemo(() => foldWorkflowFlowNotTaken(compact && props.preview !== true && runStates !== undefined
        ? narrowWorkflowFlowToRunPath(props.projection, notTaken, runStates) : props.projection, notTaken),
    [compact, props.preview, props.projection, runStates, notTaken]);
    // Structural a11y strings depend only on the folded projection and locale — never on selection or live status ticks.
    const structureByNodeId = React.useMemo(() => {
        void language;
        const map = new Map<string, string>();
        for (const node of projection.nodes) {
            map.set(node.nodeId, describeNodeStructure(projection, node));
        }
        return map;
    }, [projection, language]);

    const canvasHoldsList = canvasEdit?.holdsList;
    const canvasBlockForNode = canvasEdit?.blockForNode;
    const canvasBindLeading = canvasEdit?.bindLeading;
    const canvasRenderFact = canvasEdit?.renderFact;
    const canvasRenderSubtitle = canvasEdit?.renderSubtitle;
    const canvasRenderIssue = canvasEdit?.renderIssue;
    const canvasRenderAnswer = canvasEdit?.renderAnswer;
    const canvasRenderMenu = canvasEdit?.renderMenu;

    const slotInputs = React.useMemo(() => projection.nodes.map(node => {
        const occurrences = runStates?.get(node.nodeId) ?? EMPTY_OCCURRENCES;
        return {
            node,
            structure: structureByNodeId.get(node.nodeId)!,
            occurrences,
            selectedInvocationId: occurrences.some(state => state.invocationId === props.selectedInvocationId)
                ? props.selectedInvocationId ?? null : null,
            invocationStatusContext: props.invocationStatusContext,
            hasRunStates: runStates !== undefined,
            reused: reusedNodes.get(node.nodeId),
            selectsOccurrence,
            onSelectOccurrence: occurrences.length > 1 ? props.onSelectOccurrence : undefined,
            agentMarkForNode: props.agentMarkForNode,
            compact,
            stateWordShown: !(compact && props.runStateInHeader === true),
            preview: props.preview === true,
            notStartedLabel: props.notStartedLabel,
            notTaken: notTaken.has(node.nodeId),
            leftOut: props.leftOutSteps?.has(node.nodeId) === true,
            unreached: unreached.has(node.nodeId) && !reusedNodes.has(node.nodeId),
            reached: props.quietsUnreached === true && runStates !== undefined && !unreached.has(node.nodeId),
            loopView: node.kind === 'loop' ? loopScope.loops.get(node.nodeId) : undefined,
            itemNamedBySelector: occurrences.some(state => state.repetitions?.some(repetition =>
                (loopScope.loops.get(repetition.loopNodeId)?.items.length ?? 0) > 1) === true),
            onSelectLoopItem: loopScope.selectItem,
            onFilterLoopItems: loopScope.filterItems,
            testIDPrefix,
            theme: nodeTheme,
            hasSlots: canvasHoldsList?.(node),
            block: canvasBlockForNode?.(node),
            bindLeading: canvasBindLeading,
            renderFact: canvasRenderFact,
            renderSubtitle: canvasRenderSubtitle,
            renderIssue: canvasRenderIssue,
            renderAnswer: occurrences.some(state => workflowLifecycleAwaitsDecision(state.lifecycle)) ? canvasRenderAnswer : undefined,
            renderMenu: canvasRenderMenu,
        };
    }), [
        projection,
        structureByNodeId,
        runStates,
        reusedNodes,
        props.selectedInvocationId,
        props.invocationStatusContext,
        selectsOccurrence,
        props.onSelectOccurrence,
        props.agentMarkForNode,
        compact,
        props.runStateInHeader,
        props.preview,
        props.notStartedLabel,
        props.quietsUnreached,
        props.leftOutSteps,
        notTaken,
        unreached,
        loopScope.loops,
        loopScope.selectItem,
        loopScope.filterItems,
        testIDPrefix,
        nodeTheme,
        canvasHoldsList,
        canvasBlockForNode,
        canvasBindLeading,
        canvasRenderFact,
        canvasRenderSubtitle,
        canvasRenderIssue,
        canvasRenderAnswer,
        canvasRenderMenu,
    ]);
    const nodeSlots = useWorkflowFlowNodeSlots(slotInputs);

    const accessibilityLabelForNode = React.useCallback(
        (node: WorkflowFlowNode) => nodeSlots.get(node.nodeId)!.accessibilityLabelForNode,
        [nodeSlots],
    );
    const renderLeading = React.useCallback(
        (node: WorkflowFlowNode) => nodeSlots.get(node.nodeId)!.renderLeading,
        [nodeSlots],
    );
    const renderSubtitle = React.useCallback(
        (node: WorkflowFlowNode) => nodeSlots.get(node.nodeId)!.renderSubtitle,
        [nodeSlots],
    );
    const presentNode = React.useCallback(
        (node: WorkflowFlowNode) => nodeSlots.get(node.nodeId)!.presentNode,
        [nodeSlots],
    );
    const renderStatus = React.useCallback(
        (node: WorkflowFlowNode) => nodeSlots.get(node.nodeId)!.renderStatus,
        [nodeSlots],
    );
    const renderControls = React.useCallback(
        (node: WorkflowFlowNode) => nodeSlots.get(node.nodeId)!.renderControls,
        [nodeSlots],
    );
    const renderDetail = React.useCallback(
        (node: WorkflowFlowNode) => nodeSlots.get(node.nodeId)!.renderDetail,
        [nodeSlots],
    );
    const renderCardBody = React.useCallback(
        (node: WorkflowFlowNode) => nodeSlots.get(node.nodeId)!.renderCardBody,
        [nodeSlots],
    );
    const isNodeDisabled = React.useCallback(
        (node: WorkflowFlowNode) => selectsOccurrence && (runStates?.get(node.nodeId)?.length ?? 0) !== 1,
        [runStates, selectsOccurrence],
    );
    const handleOpen = useEventCallback(
        (node: WorkflowFlowNode, event: Parameters<React.ComponentProps<typeof HappierPressable>['onPress']>[0]) => {
            if (selectsOccurrence) {
                const occurrences = runStates?.get(node.nodeId) ?? EMPTY_OCCURRENCES;
                const onlyOccurrence = occurrences[0];
                if (occurrences.length === 1 && onlyOccurrence !== undefined) {
                    (props.onSelectStep ?? props.onSelectOccurrence)?.(onlyOccurrence.invocationId, event);
                }
                return;
            }
            props.onSelectNode?.(node.nodeId, readPointerClicks(event));
        },
    );
    const onOpen = !selectsOccurrence && props.onSelectNode === undefined ? undefined : handleOpen;

    return (
        <WorkMapView<WorkflowFlowNode>
            map={projection}
            layout={props.previewLayout ?? (props.intrinsicSpine ? 'intrinsic-spine' : undefined)}
            mode={props.onEditStep === undefined ? 'view' : 'edit'}
            selectedNodeId={props.selectedNodeId}
            testIDPrefix={testIDPrefix}
            {...(props.density === undefined ? {} : { density: props.density })}
            {...(canvasEdit === undefined ? {} : {
                renderSlot: canvasEdit.renderSlot, renderLabel: canvasEdit.renderLabel, onNodeKeyDown: canvasEdit.onNodeKeyDown,
                renderControls, renderCardBody,
                ...(canvasEdit.renderRowDecoration === undefined ? {} : { renderRowDecoration: canvasEdit.renderRowDecoration }),
            })}
            header={canvasEdit !== undefined ? canvasEdit.header : projection.relationships === 'unknown' && !compact ? (
                <Text testID={`${testIDPrefix}-observed-note`} style={styles.incomplete}>
                    {t('workflows.run.observedActivityBody')}
                </Text>
            ) : null}
            accessibilityLabelForNode={accessibilityLabelForNode}
            // A definition's top-level blocks run one after another; observed activity proves no order.
            rootLayout={projection.source === 'definition' ? 'sequence' : 'separate'}
            renderLeading={renderLeading}
            renderSubtitle={renderSubtitle}
            presentNode={presentNode}
            isNodeDisabled={isNodeDisabled}
            onOpen={onOpen}
            renderStatus={renderStatus}
            renderDetail={renderDetail}
            footer={canvasEdit !== undefined ? canvasEdit.footer : editTarget === null ? null : (
                <HappierPressable
                    testID={`${testIDPrefix}-edit-step`}
                    accessibilityRole="button"
                    accessibilityLabel={editLabel}
                    onPress={() => props.onEditStep?.(editTarget)}
                    style={({ focused, pressed }) => [styles.actionTarget,
                        pressed ? styles.occurrencePressed : null,
                        focusRingStyle({ focused, color: theme.colors.border.focus })]}
                >
                    {/* An action, not a heading: its mark says it opens the selected step (WF-ACCEPT-1118B item 8). */}
                    <View style={styles.editActionRow}>
                        <Icon name="pencil-simple" size={ICON_SIZE.xs} color={theme.colors.button.secondary.tint} />
                        <Text style={styles.editAction}>{editLabel}</Text>
                    </View>
                </HappierPressable>
            )}
        />
    );
}
