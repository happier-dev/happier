import type { WorkflowInvocationLifecycleV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';
import * as React from 'react';
import { View } from 'react-native';
import { HappierPressable, resolveHappierWorkflowMapNodePresentation, type HappierWorkMapNodePresentation } from '@happier-dev/plugin-ui/presentation';
import { HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE } from '@happier-dev/plugin-ui/environment';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { Text } from '@/components/ui/text/Text';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { ExecutionRunAgentMark } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { Typography } from '@/constants/Typography';
import { t, usePreferredLanguage } from '@/text';
import { WORKFLOW_BLOCK_KIND_GLYPH, workflowBlockGlyph } from '@/components/workflows/presentation/workflowBlockKindGlyph';
import { formatWorkflowAgentStatusLabel } from '@/components/workflows/presentation/workflowStatusLabel';
import { WorkflowLifecycleStatus } from '@/components/workflows/presentation/WorkflowLifecycleStatus';
import { MeterBar } from '@/components/ui/lists/MeterBar';
import { formatWorkflowInvocationElapsedLabel } from '@/components/workflows/presentation/workflowUsagePresentation';
import { describeWorkflowInvocationAttempt, describeWorkflowInvocationLifecycle, describeWorkflowStatusBesideName, resolveCurrentWorkflowAttempt, workflowLifecycleAwaitsDecision, type WorkflowInvocationLifecycleContext } from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { resolveWorkflowFlowOccurrenceStatus, type WorkflowFlowLoopItemFilter, type WorkflowFlowLoopView } from './workflowFlowLoopItems';
import { WorkflowFlowLoopItemSelector } from './WorkflowFlowLoopItemSelector';
import type { WorkflowFlowNode, WorkflowFlowNodeRunState } from './workflowFlowProjection';

/**
 * Text-labelled controls draw at the WCAG 2.2 pointer floor under every pointer; a finger reaches its
 * touch target through the `HappierPressable` hit area past this drawn box.
 */
const MINIMUM_TARGET_SIZE = HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE;

export const workflowFlowStyles = StyleSheet.create((theme) => ({
    actionTarget: {
        borderWidth: 1,
        borderColor: 'transparent',
        minHeight: MINIMUM_TARGET_SIZE,
        justifyContent: 'center',
    },
    // The map owns where a state sits: trailing on a full-width card, under the name in a narrow lane
    // (lab `run-A` lane cards), so these never push themselves to an edge.
    meta: {
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
    },
    metaTabular: {
        ...Typography.variant('meta'),
        ...Typography.tabular(),
        color: theme.colors.text.tertiary,
    },
    statusRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        // A sentence-long state wraps inside the card's status slot rather than overflowing it.
        flexShrink: 1,
        minWidth: 0,
    },
    whole: { flexShrink: 0 },
    /** Which item, how long and how it went share one line; what doesn't fit beside goes under, each of them whole. */
    facts: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s4, minWidth: 0, maxWidth: '100%' },
    fact: { minWidth: 0, maxWidth: '100%' },
    loopProgress: {
        gap: theme.space.s4,
        minWidth: 0,
    },
    occurrenceList: {
        gap: theme.space.s4,
        marginLeft: theme.space.s16,
    },
    // An item reads as a compact map row: its name leading, its state's mark on the trailing edge in
    // the same status presenter (and tone) the map's cards use, so a held item is amber like its card.
    occurrenceRow: {
        borderWidth: 1,
        borderColor: 'transparent',
        minHeight: MINIMUM_TARGET_SIZE,
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        paddingHorizontal: theme.space.s8,
        borderRadius: theme.borderRadius.md,
    },
    occurrenceLabel: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
        flexShrink: 1,
        minWidth: 0,
    },
    occurrenceState: {
        marginLeft: 'auto',
        flexShrink: 0,
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
    },
    occurrenceSelected: {
        backgroundColor: theme.colors.surface.selected,
    },
    /** The same pressed-overlay role the map's node rows use. */
    occurrencePressed: {
        backgroundColor: theme.colors.surface.pressedOverlay,
    },
    incomplete: {
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
    },
    editActionRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
    },
    editAction: {
        ...Typography.variant('label', 'semiBold'),
        color: theme.colors.button.secondary.tint,
    },
    /** The node's one quiet line: what it returns, or that it is the final output. */
    subtitle: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    leadingRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
    },
    markSlot: {
        alignItems: 'center',
        justifyContent: 'center',
    },
    /** The step's ordinal numbers the block as the editor does, set before its mark. */
    ordinal: {
        minWidth: theme.space.s16,
        paddingHorizontal: theme.space.s4,
        borderRadius: theme.borderRadius.md,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.border.default,
        alignItems: 'center',
    },
    ordinalText: {
        ...Typography.variant('micro', 'semiBold'),
        ...Typography.tabular(),
        color: theme.colors.text.secondary,
    },
}));

/** Leaf kinds that are numbered steps and carry a mark (lab `.wm-g`); containers are headers. */
const FLOW_MARKED_KINDS: ReadonlySet<WorkflowFlowNode['kind']> = new Set(['step', 'action', 'wait', 'workflow', 'code', 'finish', 'evaluator']);

/** A non-agent leaf's kind glyph: the one owner the editor's block headings and Add menu read. */
const FLOW_KIND_GLYPH: Readonly<Partial<Record<WorkflowFlowNode['kind'], IconName>>> = {
    action: WORKFLOW_BLOCK_KIND_GLYPH.action,
    wait: WORKFLOW_BLOCK_KIND_GLYPH.wait,
    workflow: WORKFLOW_BLOCK_KIND_GLYPH.workflow,
    code: WORKFLOW_BLOCK_KIND_GLYPH.code,
    finish: WORKFLOW_BLOCK_KIND_GLYPH.finish,
};

/** On the editable Canvas a container says what it is with its mark too (lab canvas-authoring); a failure path's is rose. */
const CANVAS_CONTAINER_GLYPH: Readonly<Partial<Record<WorkflowFlowNode['kind'], IconName>>> = {
    if: WORKFLOW_BLOCK_KIND_GLYPH.if,
    loop: WORKFLOW_BLOCK_KIND_GLYPH.loop,
    group: WORKFLOW_BLOCK_KIND_GLYPH.group,
    parallel: WORKFLOW_BLOCK_KIND_GLYPH.parallel,
    stepFailure: 'warning-circle',
    onRunFailure: 'warning-circle',
    alwaysAtEnd: 'broom',
};

/** The containers that are one block of the workflow, so the Canvas says when a Run never reached them. */
const CANVAS_BLOCK_FRAMES: ReadonlySet<WorkflowFlowNode['kind']> = new Set(['if', 'loop', 'group']);

const MAP_LABELS = {
    or: () => t('workflows.map.or'),
    allLanesFinish: (count: number) => t('workflows.map.allLanesFinish', { count }),
    afterTheRun: () => t('workflows.map.afterTheRun'),
};

/** A lane group states only how it ended; while it runs its lanes say what is happening. */
const PARALLEL_SETTLED_LIFECYCLES: ReadonlySet<WorkflowInvocationLifecycleV1> = new Set(['completed', 'failed', 'cancelled', 'outcome_uncertain', 'skipped', 'superseded']);

type FlowNodeInputs = Readonly<{
    node: WorkflowFlowNode;
    structure: string;
    occurrences: readonly WorkflowFlowNodeRunState[];
    selectedInvocationId: string | null;
    invocationStatusContext: WorkflowInvocationLifecycleContext | undefined;
    hasRunStates: boolean;
    onSelectOccurrence: ((invocationId: string, event?: Parameters<React.ComponentProps<typeof HappierPressable>['onPress']>[0]) => void) | undefined;
    selectsOccurrence: boolean;
    agentMarkForNode: ((node: WorkflowFlowNode, markSize: number, block?: WorkflowBlock) => React.ReactNode | null) | undefined;
    compact: boolean;
    /** False when the enclosing card's header already states the Run's state: a step shows its mark alone. */
    stateWordShown: boolean;
    preview: boolean;
    notStartedLabel: string | undefined;
    /** The Run did not take the If alternative this node is, or sits in (`listWorkflowFlowNotTakenNodeIds`). */
    notTaken: boolean;
    /** Somebody took this step out of the Run while it went on (`WorkflowDocumentStepSlots.leftOut`). */
    leftOut?: boolean;
    /** The Run the editor shows on purpose never came here: the card steps back. */
    unreached: boolean;
    /** That Run came here: a failure path or an end card it went through is drawn stronger. */
    reached: boolean;
    reused: 'completed' | 'failed' | undefined;
    /** A loop's item selection; the node's occurrences are already scoped to the selected item. */
    loopView: WorkflowFlowLoopView | undefined;
    /** The selector names the item on show, so a step inside it doesn't repeat that name. */
    itemNamedBySelector: boolean;
    onSelectLoopItem: (loopNodeId: string, index: number) => void;
    onFilterLoopItems: (loopNodeId: string, filter: WorkflowFlowLoopItemFilter) => void;
    testIDPrefix: string;
    theme: Pick<ReturnType<typeof useUnistyles>['theme'], 'colors'>;
    /** Canvas edit hooks folded into per-node retention so untouched nodes keep identical prop references. */
    /** Whether the node holds an editable list; absent off the editable Canvas. */
    hasSlots?: boolean;
    /** The authored block the Canvas hooks below draw from; a changed block is what redraws its card. */
    block?: WorkflowBlock;
    bindLeading?: (node: WorkflowFlowNode, leading: React.ReactNode, block: WorkflowBlock | undefined) => React.ReactNode;
    renderFact?: (node: WorkflowFlowNode, block: WorkflowBlock | undefined) => React.ReactNode;
    /** The editable Canvas's own line under a node's name (what runs a step); `null` keeps the map's line. */
    renderSubtitle?: (node: WorkflowFlowNode, block: WorkflowBlock | undefined) => React.ReactNode;
    /** What stops this node's block from running, under its card on the editable Canvas. */
    renderIssue?: (node: WorkflowFlowNode) => React.ReactNode;
    /** How a step that waits for a person is answered, inside its card; given only to a node that waits. */
    renderAnswer?: (node: WorkflowFlowNode, waiting: WorkflowFlowNodeRunState, several: boolean) => React.ReactNode;
    /** The card's own ⋯ on the editable Canvas, beside the card's press. */
    renderMenu?: (node: WorkflowFlowNode, block: WorkflowBlock | undefined) => React.ReactNode;
}>;

/** Two rows of one node are attempts of the same step when they sit in the same items and rounds. */
function standsInSameRepetitions(left: WorkflowFlowNodeRunState, right: WorkflowFlowNodeRunState): boolean {
    const own = left.repetitions ?? [];
    const other = right.repetitions ?? [];
    return own.length === other.length && own.every((repetition, index) =>
        repetition.loopNodeId === other[index]?.loopNodeId && repetition.index === other[index]?.index);
}

function createNodeSlots(props: FlowNodeInputs) {
    const { node, compact, selectsOccurrence, testIDPrefix, theme } = props;
    const quiet = compact || props.preview;
    const styles = workflowFlowStyles;
    const occurrences = props.occurrences;
    const runState = resolveCurrentWorkflowAttempt(occurrences,
        occurrences.find(state => state.invocationId === props.selectedInvocationId), standsInSameRepetitions);
    // Managed and observed activity keep their existing lifecycle label owners.
    const stateLabel = runState === undefined
        ? (node.observedStatus === undefined ? null : formatWorkflowAgentStatusLabel(node.observedStatus))
        : runState.statusPresentation?.label ?? describeWorkflowInvocationLifecycle(runState.lifecycle, { ...props.invocationStatusContext, blockKind: node.kind }).label;

    const reusedLabel = runState === undefined && props.reused !== undefined && !props.notTaken
        ? t('workflows.map.reused')
        : null;

    // Only where it took effect: a piece that had begun the step keeps its own state.
    const leftOutLabel = props.leftOut === true && occurrences.every(state => state.lifecycle === 'skipped')
        ? t('workflows.run.stepsEdit.leftOut') : null;

    return {
        accessibilityLabelForNode: (() => {
            const structure = props.structure;
            const label = reusedLabel !== null && props.reused === 'failed'
                ? [describeWorkflowInvocationLifecycle('failed').label, reusedLabel].join(' · ')
                : leftOutLabel ?? reusedLabel ?? stateLabel;
            return label === null ? structure : t('workflows.a11y.flowNode', { node: structure, state: label });
        })(),
        renderLeading: (() => {
            let leading: React.ReactNode = null;
            if (FLOW_MARKED_KINDS.has(node.kind)) {
                // On a Run the lifecycle owns the Wait's one state mark. Its authored
                // hand belongs in the editor; beside a completion check it contradicts it.
                const glyph = node.kind === 'wait' && props.hasRunStates && props.hasSlots === undefined
                    ? undefined : node.kind === 'wait' && props.block !== undefined ? workflowBlockGlyph(props.block) : FLOW_KIND_GLYPH[node.kind];
                // On the editable Canvas the number reads inline in the title (lab `canvas-authoring`), so the
                // name keeps its width beside the mark.
                const ordinal = quiet || node.observed || node.stepOrdinal === undefined || props.hasSlots !== undefined ? null : (
                    <View testID={`${testIDPrefix}-node-${node.nodeId}-ordinal`} style={styles.ordinal}>
                        <Text style={styles.ordinalText}>{node.stepOrdinal}</Text>
                    </View>
                );
                const markSize = compact ? 22 : 28;
                // The ordinal is set apart, ahead of the mark, so a logo drawn without a tile is never covered.
                leading = (
                    <View style={styles.leadingRow}>
                        {ordinal}
                        {/* A kind's glyph sits in the Agent mark's slot, so every row's name starts on one edge (WF-ACCEPT-1118B item 8). */}
                        {glyph !== undefined
                            ? <View style={[styles.markSlot, { width: markSize, height: markSize }]}>
                                <Icon name={glyph} size={compact ? ICON_SIZE.xs : ICON_SIZE.sm} color={theme.colors.text.secondary} />
                            </View>
                            : node.kind === 'wait' ? null
                                : props.agentMarkForNode?.(node, markSize, props.block) ?? <ExecutionRunAgentMark agentId={null} iconName={WORKFLOW_BLOCK_KIND_GLYPH.step} size={markSize} />}
                    </View>
                );
            }
            const containerGlyph = props.hasSlots === undefined ? undefined : CANVAS_CONTAINER_GLYPH[node.kind];
            if (containerGlyph !== undefined) {
                const failurePath = node.kind === 'stepFailure' || node.kind === 'onRunFailure';
                leading = <Icon name={containerGlyph} size={node.kind === 'parallel' ? ICON_SIZE.xxs : node.kind === 'stepFailure' ? ICON_SIZE.xs : ICON_SIZE.sm}
                    color={failurePath ? theme.colors.state.danger.textForeground : theme.colors.text.secondary} />;
            }
            return props.bindLeading === undefined ? leading : props.bindLeading(node, leading, props.block);
        })(),
        renderSubtitle: (() => {
            if (props.preview === true) return null;
            const own = props.renderSubtitle?.(node, props.block) ?? null;
            if (own !== null) return own;
            const line = node.finalOutput === true
                ? t('workflows.finalOutput.title')
                : node.returns === undefined ? null : t('workflows.page.blocks.returnsFields', { fields: node.returns.join(' · ') });
            return line === null ? null : <Text style={styles.subtitle} numberOfLines={1}>{line}</Text>;
        })(),
        presentNode: ((): HappierWorkMapNodePresentation => {
            const grammar = resolveHappierWorkflowMapNodePresentation(node, MAP_LABELS);
            const layout: HappierWorkMapNodePresentation = props.notTaken || props.unreached || leftOutLabel !== null ? { ...grammar, muted: true }
                : props.reached && (grammar.failurePath === true || grammar.afterRun !== undefined) ? { ...grammar, reached: true } : grammar;
            // INT I3: the ring and tint come from the shared status tone, never a local colour rule.
            const toneOf = (state: (typeof occurrences)[number]) => resolveWorkflowFlowOccurrenceStatus(state, node.kind, props.invocationStatusContext).tone;
            let presentation: HappierWorkMapNodePresentation;
            if (runState !== undefined) {
                presentation = { ...layout, tone: toneOf(runState) };
            } else {
                // A step run once per item with none selected: the node is the hold (07 §2.3 item 1), so an item
                // that waits for you rings it amber, else a failed item rings it rose; settled items stay neutral.
                const tones = occurrences.map(toneOf);
                const tone = tones.includes('attention') ? 'attention' : tones.includes('danger') ? 'danger' : undefined;
                presentation = tone === undefined ? layout : { ...layout, tone };
            }
            const numbered = props.hasSlots !== undefined && !quiet && !node.observed && node.stepOrdinal !== undefined
                && FLOW_MARKED_KINDS.has(node.kind) ? { ...presentation, ordinal: node.stepOrdinal } : presentation;
            return props.hasSlots === true ? { ...numbered, slots: true } : numbered;
        })(),
        renderStatus: (() => {
            const elapsed = formatWorkflowInvocationElapsedLabel(runState?.timing);
            // On the editor's Canvas a failed step says so, and which attempt it was, where its configured retry stood
            // (lab `run-debug`); the Run page says it once in its outcome.
            const failedHere = props.hasSlots !== undefined && FLOW_MARKED_KINDS.has(node.kind) && runState?.lifecycle === 'failed' && runState.statusPresentation?.named !== true;
            const attempt = failedHere && (runState.attempt ?? '0') !== '0' ? describeWorkflowInvocationAttempt(runState.attempt!).label : null;
            const fact = attempt === null ? props.renderFact?.(node, props.block)
                : <StatusPill testID={`${testIDPrefix}-node-${node.nodeId}-attempt`} variant="neutral" hideDot label={attempt} labelVariant="phrase" />;
            const namesItem = runState?.occurrenceLabel !== undefined && !props.itemNamedBySelector;
            // The alternative the Run did not take says so once, on its own caption; its steps stay quiet.
            const status = props.notTaken ? (
                node.kind === 'thenBranch' || node.kind === 'otherwiseBranch' ? (
                    <Text testID={`${testIDPrefix}-node-${node.nodeId}-not-taken`} style={styles.meta}>
                        {t('workflows.map.notTaken')}
                    </Text>
                ) : null
            ) : leftOutLabel !== null ? (
                <Text testID={`${testIDPrefix}-node-${node.nodeId}-left-out`} style={styles.meta}>{leftOutLabel}</Text>
            ) : (
                <View style={namesItem ? styles.facts : styles.fact}>
                    {/* No "no limit" line at rest: an unset limit is the healthy default, so the header stays quiet
                        (DESIGN: healthy state is quiet); the limit itself is set in the group's editor. */}
                    {!namesItem ? null : (
                        <Text style={styles.meta}>{runState.occurrenceLabel}</Text>
                    )}
                    {runState?.loopProgress !== undefined ? (
                        // A repeat-for-each reads as its progress (lab run-A `For each issue`): items done of
                        // all, how many at a time, and the bar; the items themselves carry their own states.
                        <View testID={`${testIDPrefix}-node-${node.nodeId}-loop-progress`} style={styles.loopProgress}>
                            <Text style={styles.metaTabular}>{[
                                `${runState.loopProgress.completed} / ${runState.loopProgress.total}`,
                                runState.loopProgress.maxConcurrent === undefined ? null
                                    : t('workflows.page.inspector.atATime', { count: runState.loopProgress.maxConcurrent }),
                            ].filter(Boolean).join(' \u00b7 ')}</Text>
                            <MeterBar tone="neutral" height={4} fillColor={theme.colors.text.secondary}
                                fillFraction={runState.loopProgress.total === 0 ? 0 : runState.loopProgress.completed / runState.loopProgress.total} />
                        </View>
                    ) : runState !== undefined ? (
                        <View style={styles.statusRow}>
                            {elapsed === null ? null : <Text numberOfLines={1} style={[styles.metaTabular, styles.whole]}>{elapsed}</Text>}
                            {/* Healthy finished work is quiet: its mark alone; the node's name says the word. A failed
                                step is its rose mark too, since the Run's outcome already says "Failed" (once per surface,
                                WAVE-ACCEPT-1117C). Lanes that are still going speak for themselves, so their group adds no
                                word of its own (DESIGN-17 R7; lab run-A shows none). */}
                            {node.kind === 'parallel' && (props.hasSlots !== undefined || !PARALLEL_SETTLED_LIFECYCLES.has(runState.lifecycle)) ? null : <WorkflowLifecycleStatus
                                testID={`${testIDPrefix}-node-${node.nodeId}-state`}
                                lifecycle={runState.lifecycle}
                                presentation={describeWorkflowStatusBesideName(runState.statusPresentation)}
                                blockKind={node.kind}
                                context={props.invocationStatusContext}
                                chrome={failedHere ? 'pill' : 'plain'}
                                markerOnly={!failedHere && (!props.stateWordShown || runState.statusPresentation?.named !== true && (runState.lifecycle === 'completed' || runState.lifecycle === 'failed'
                                    // The Canvas card that waits for a person says so (lab `edge-waiting`).
                                    || props.hasSlots === undefined && workflowLifecycleAwaitsDecision(runState.lifecycle)))}
                            />}
                        </View>
                    ) : reusedLabel !== null ? (
                        <View style={styles.statusRow}>
                            {props.reused === 'failed' && <WorkflowLifecycleStatus lifecycle="failed" chrome="plain" />}
                            <Text testID={`${testIDPrefix}-node-${node.nodeId}-reused`} style={styles.meta}>{reusedLabel}</Text>
                        </View>
                    ) : stateLabel === null ? (props.notStartedLabel !== undefined && props.hasRunStates && (FLOW_MARKED_KINDS.has(node.kind) || props.hasSlots !== undefined && CANVAS_BLOCK_FRAMES.has(node.kind)) && !node.observed && occurrences.length === 0
                        ? <Text testID={`${testIDPrefix}-node-${node.nodeId}-not-started`} style={styles.meta}>{props.notStartedLabel}</Text> : null) : (
                        <Text testID={`${testIDPrefix}-node-${node.nodeId}-state`} style={styles.meta}>
                            {stateLabel}
                        </Text>
                    )}
                </View>
            );
            return fact === undefined || fact === null
                ? status : <View style={styles.statusRow}>{fact}{status}</View>;
        })(),
        renderControls: props.renderMenu?.(node, props.block) ?? null,
        renderCardBody: (() => {
            const waiting = props.renderAnswer === undefined ? undefined
                : [...(runState === undefined ? [] : [runState]), ...occurrences].find(state => workflowLifecycleAwaitsDecision(state.lifecycle));
            return waiting === undefined ? null : props.renderAnswer?.(node, waiting, occurrences.length > 1) ?? null;
        })(),
        renderDetail: (() => {
            const issue = props.renderIssue?.(node) ?? null;
            if (issue !== null) return issue;
            if (props.loopView !== undefined && props.loopView.items.length > 1) {
                return (
                    <WorkflowFlowLoopItemSelector
                        loopNodeId={node.nodeId}
                        view={props.loopView}
                        invocationStatusContext={props.invocationStatusContext}
                        onSelectItem={props.onSelectLoopItem}
                        onFilterItems={props.onFilterLoopItems}
                        testIDPrefix={testIDPrefix}
                    />
                );
            }
            const reason = runState?.statusPresentation?.reason === undefined ? null
                : <Text testID={`${testIDPrefix}-node-${node.nodeId}-reason`} style={styles.meta}>{runState.statusPresentation.reason}</Text>;
            if (!selectsOccurrence || occurrences.length <= 1) return reason;
            const retried = occurrences.some((occurrence) => (occurrence.attempt ?? '0') !== '0');
            const list = (
                <View
                    testID={`${testIDPrefix}-node-${node.nodeId}-occurrences`}
                    accessibilityRole="list"
                    accessibilityLabel={node.label}
                    style={styles.occurrenceList}
                >
                    {occurrences.map((occurrence) => {
                        const occurrenceSelected = occurrence.invocationId === props.selectedInvocationId;
                        const elapsed = formatWorkflowInvocationElapsedLabel(occurrence.timing);
                        const occurrenceState = occurrence.statusPresentation?.label ?? describeWorkflowInvocationLifecycle(occurrence.lifecycle, { ...props.invocationStatusContext, blockKind: node.kind }).label;
                        // Attempts are named only where a retry exists to tell apart; otherwise the
                        // first attempt is implied and "Attempt 1" on every item is noise.
                        const attempt = occurrence.attempt ?? '0';
                        const name = [occurrence.occurrenceLabel,
                            retried ? describeWorkflowInvocationAttempt(attempt).label : undefined,
                        ].filter(Boolean).join(' \u00b7 ');
                        const label = [name, occurrenceState].filter(Boolean).join(' \u00b7 ');
                        return (
                            <View
                                key={occurrence.invocationId}
                                testID={`${testIDPrefix}-node-${node.nodeId}-occurrence-item-${occurrence.invocationId}`}
                                role="listitem"
                            >
                                <HappierPressable
                                    testID={`${testIDPrefix}-node-${node.nodeId}-occurrence-${occurrence.invocationId}`}
                                    accessibilityRole="button"
                                    selected={occurrenceSelected}
                                    current={occurrenceSelected ? 'page' : undefined}
                                    accessibilityLabel={t('workflows.a11y.flowNode', { node: node.label, state: label })}
                                    onPress={(event) => props.onSelectOccurrence?.(occurrence.invocationId, event)}
                                    style={({ pressed, focused }) => [
                                        styles.occurrenceRow,
                                        occurrenceSelected ? styles.occurrenceSelected : null,
                                        pressed ? styles.occurrencePressed : null,
                                        focusRingStyle({ focused, color: theme.colors.border.focus }),
                                    ]}
                                >
                                    <Text style={styles.occurrenceLabel} numberOfLines={1}>{name}</Text>
                                    <View style={styles.occurrenceState}>
                                        {elapsed !== null ? (
                                            <Text numberOfLines={1} style={[styles.metaTabular, styles.whole]}>{elapsed}</Text>
                                        ) : null}
                                        <WorkflowLifecycleStatus
                                            testID={`${testIDPrefix}-node-${node.nodeId}-occurrence-${occurrence.invocationId}-state`}
                                            lifecycle={occurrence.lifecycle}
                                            presentation={occurrence.statusPresentation}
                                            blockKind={node.kind}
                                            context={props.invocationStatusContext}
                                            chrome="plain"
                                            // The mark alone: in a lane the state's words would take the
                                            // row from the item's own name (DESIGN-15 R2); the card above
                                            // and the row's label already say it.
                                            markerOnly={occurrence.statusPresentation?.named !== true}
                                        />
                                    </View>
                                </HappierPressable>
                            </View>
                        );
                    })}
                </View>
            );
            return reason === null ? list : <>{reason}{list}</>;
        })(),
    };
}

type FlowNodeSlots = ReturnType<typeof createNodeSlots>;
type RetainedFlowNodeSlots = FlowNodeSlots & Readonly<{
    inputs: FlowNodeInputs;
    language: ReturnType<typeof usePreferredLanguage>;
}>;

const FLOW_NODE_INPUT_KEYS: readonly (keyof FlowNodeInputs)[] = [
    'node',
    'structure',
    'occurrences',
    'selectedInvocationId',
    'invocationStatusContext',
    'hasRunStates',
    'onSelectOccurrence',
    'selectsOccurrence',
    'agentMarkForNode',
    'compact',
    'stateWordShown',
    'preview',
    'notStartedLabel',
    'notTaken',
    'leftOut',
    'unreached',
    'reached',
    'reused',
    'loopView',
    'itemNamedBySelector',
    'onSelectLoopItem',
    'onFilterLoopItems',
    'testIDPrefix',
    'theme',
    'hasSlots',
    'block',
    'bindLeading',
    'renderFact',
    'renderSubtitle',
    'renderIssue',
    'renderAnswer',
    'renderMenu',
];

/** Retain each node's presentation, rather than coupling every row to the Run's whole state map. */
export function useWorkflowFlowNodeSlots(inputs: readonly FlowNodeInputs[]): ReadonlyMap<string, FlowNodeSlots> {
    const language = usePreferredLanguage();
    const [previous] = React.useState(() => ({ current: new Map<string, RetainedFlowNodeSlots>() }));
    const lastInputs = React.useRef<readonly FlowNodeInputs[] | null>(null);
    const lastLanguage = React.useRef<ReturnType<typeof usePreferredLanguage> | undefined>(undefined);
    if (lastInputs.current === inputs && lastLanguage.current === language) {
        return previous.current;
    }
    const next = new Map<string, RetainedFlowNodeSlots>();
    let allSame = previous.current.size === inputs.length;
    for (const input of inputs) {
        const existing = previous.current.get(input.node.nodeId);
        if (
            existing !== undefined
            && existing.language === language
            && FLOW_NODE_INPUT_KEYS.every((key) => Object.is(existing.inputs[key], input[key]))
        ) {
            next.set(input.node.nodeId, existing);
            continue;
        }
        const retained: FlowNodeInputs = {
            ...input,
            node: retainDeep(existing?.inputs.node, input.node),
            occurrences: retainDeep(existing?.inputs.occurrences, input.occurrences),
            loopView: retainDeep(existing?.inputs.loopView, input.loopView),
            invocationStatusContext: retainDeep(existing?.inputs.invocationStatusContext, input.invocationStatusContext),
        };
        const unchanged = existing !== undefined
            && existing.language === language
            && FLOW_NODE_INPUT_KEYS.every((key) => Object.is(existing.inputs[key], retained[key]));
        if (unchanged) {
            next.set(input.node.nodeId, existing);
        } else {
            allSame = false;
            next.set(input.node.nodeId, { ...createNodeSlots(retained), inputs: retained, language });
        }
    }
    const result = allSame ? previous.current : next;
    previous.current = result;
    lastInputs.current = inputs;
    lastLanguage.current = language;
    return result;
}
