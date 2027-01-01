import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { HappierPressable, HAPPIER_PRESS_FEEDBACK_V1, type HappierPressableStyleState } from '@happier-dev/plugin-ui/presentation';

import { FieldValueText } from '@/components/ui/forms/FieldValueText';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { Text } from '@/components/ui/text/Text';
import { resolveWorkflowBodyConversationSummary } from '@/sync/domains/workflows/workflowAuthoring';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';

import { collectWorkflowBlockIds, createWorkflowBlockId, updateWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import {
    WORKFLOW_EVALUATOR_HISTORY_MODES,
    WORKFLOW_ITEM_EXECUTION_MODES,
    type WorkflowBlock,
    type WorkflowEvaluatorHistoryMode,
    type WorkflowItemExecutionMode,
    type WorkflowMaxIterationsV1,
    type WorkflowRepetition,
} from '@happier-dev/protocol/workflows/workflowV1';

import type { WorkflowBlockAction } from './WorkflowBlockActionsMenu';
import { WorkflowBlockConditionContext, WorkflowBlockHeading, type WorkflowBlockNameEditor } from './WorkflowBlockHeading';
import { resolveWorkflowConditionProse } from '../presentation/workflowConditionPresentation';
import { failurePolicyLabel, formatWorkflowLoopSentence, formatWorkflowLoopTurn } from '../presentation/workflowContainerSentences';
import { WorkflowConditionEditor } from './WorkflowConditionEditor';
import { WorkflowContainerBody, WorkflowContainerLane, WorkflowContainerOptionsControl, WorkflowSpineSegment } from './WorkflowContainerBody';
import { WorkflowFailurePolicyControl, WorkflowMaxConcurrentControl } from './WorkflowGroupEditor';
import { WORKFLOW_BLOCK_KIND_GLYPH } from '@/components/workflows/presentation/workflowBlockKindGlyph';
import { renderWorkflowCardFieldRow } from './workflowCardFieldRow';
import type { WorkflowDocumentStepSlots } from './workflowDocumentPresentation';
import { formatWorkflowTimeLimit, WorkflowNumberField } from './WorkflowNumberField';
import { WorkflowReferenceSentence, WorkflowValueReferenceEditor } from './WorkflowStepDataEditor';
import { useWorkflowDocumentGridStyles, workflowEditorStyles } from './workflowEditorStyles';
import { resolveWorkflowUnnamedHeading, workflowBlockReferenceLabel } from '@/sync/domains/workflows/workflowBlockLabel';

type LoopBlock = Extract<WorkflowBlock, Readonly<{ kind: 'loop' }>>;

const MODE_LABEL_KEYS = {
    count: 'workflows.loop.modeCount',
    items: 'workflows.loop.modeItems',
    until: 'workflows.loop.modeUntil',
    evaluate: 'workflows.loop.modeEvaluate',
} as const;
const MODES = ['count', 'items', 'until', 'evaluate'] as const satisfies readonly WorkflowRepetition['kind'][];
const HISTORY_LABEL_KEYS = {
    none: 'workflows.loop.historyNone',
    latest: 'workflows.loop.historyLatest',
    all: 'workflows.loop.historyAll',
} as const;

/** The canonical starting repetition for a mode; switching to the current mode keeps it. */
/**
 * Whether a loop's last lane ends on its own steps: an "Until" round and an "evaluate" continuation lane both end
 * with the turn line (`footer` below), so their lane's closing is not its end inserter.
 */
export function workflowLoopEndsOnItsSteps(repetition: WorkflowRepetition): boolean {
    return repetition.kind !== 'until' && repetition.kind !== 'evaluate';
}

export function repetitionForMode(
    kind: WorkflowRepetition['kind'],
    current: WorkflowRepetition,
    takenIds: ReadonlySet<string>,
): WorkflowRepetition {
    if (kind === current.kind) return current;
    switch (kind) {
        case 'count':
            return { kind: 'count', count: { kind: 'literal', value: 2 } };
        case 'items':
            // Current writers always emit item execution and failure policy
            // explicitly; only the documented legacy ingress may omit them.
            return {
                kind: 'items',
                items: { kind: 'literal', value: [] },
                execution: 'sequential',
                failurePolicy: 'fail_stop',
            };
        case 'until':
            return {
                kind: 'until',
                maxIterations: 3,
                stopWhen: { kind: 'exists', value: { kind: 'literal', value: true } },
            };
        case 'evaluate':
            return {
                kind: 'evaluate',
                maxIterations: 3,
                history: 'latest',
                evaluator: {
                    kind: 'step',
                    id: createWorkflowBlockId('evaluator', takenIds),
                    document: { text: '', references: [], attachments: [] },
                    input: [],
                    result: { kind: 'decision', decisions: ['continue', 'stop'] },
                },
            };
    }
}

function bindRepetitionChange(draft: WorkflowEditorDraft, blockId: string, onChange: (draft: WorkflowEditorDraft) => void) {
    return (next: (current: WorkflowRepetition) => WorkflowRepetition) => onChange(updateWorkflowBlock(
        draft, blockId, current => current.kind === 'loop' ? { ...current, repetition: next(current.repetition) } : current,
    ));
}

/**
 * A Repeat's options (Step options for a container, 04 §5.2): the mode, its
 * mode-specific rows, and the round guard. Every edit goes through the draft
 * owner; nothing here keeps a copy.
 */
export function WorkflowLoopOptions(props: Readonly<{
    draft: WorkflowEditorDraft;
    block: LoopBlock;
    onChange: (next: WorkflowEditorDraft) => void;
    testIDPrefix: string;
}>): React.ReactElement {
    const { draft, block, onChange } = props;
    const { theme } = useUnistyles();
    const idPrefix = `${props.testIDPrefix}-loop-${block.id}`;
    const repetition = block.repetition;
    const conversation = repetition.kind === 'items' ? resolveWorkflowBodyConversationSummary(draft, block) : null;
    const updateRepetition = bindRepetitionChange(draft, block.id, onChange);
    const setMaxIterations = (maxIterations: WorkflowMaxIterationsV1) => updateRepetition((current) => (
        current.kind === 'until' || current.kind === 'evaluate' ? { ...current, maxIterations } : current
    ));
    const numberInputNames = draft.inputs.filter((input) => input.valueType === 'number').map((input) => input.name);
    const pressStyle = (state: HappierPressableStyleState) => [
        workflowEditorStyles.actionTarget,
        state.pressed ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle } : null, focusRingStyle({ focused: state.focused, color: theme.colors.border.focus }),
    ];

    return (
        <ItemGroup>
            <SegmentedChoiceItem<WorkflowRepetition['kind']>
                title={t('workflows.loop.modeTitle')}
                value={repetition.kind}
                onChange={(kind) => updateRepetition((current) => repetitionForMode(kind, current, collectWorkflowBlockIds(draft)))}
                testIDPrefix={`${idPrefix}-mode`}
                options={MODES.map((kind) => ({ id: kind, label: t(MODE_LABEL_KEYS[kind]) }))}
            />

            {repetition.kind === 'count' ? (
                <SectionContentRow testID={`${idPrefix}-count-row`}>
                    <Text style={workflowEditorStyles.metaText}>{t('workflows.loop.count')}</Text>
                    <WorkflowValueReferenceEditor
                        reference={repetition.count}
                        index={0}
                        draft={draft}
                        stepId={block.id}
                        onChange={(count) => updateRepetition((current) => (current.kind === 'count' ? { ...current, count } : current))}
                        testIDPrefix={`${idPrefix}-count`}
                    />
                </SectionContentRow>
            ) : null}

            {repetition.kind === 'items' ? (
                <>
                    <SectionContentRow testID={`${idPrefix}-items-row`}>
                        <Text style={workflowEditorStyles.metaText}>{t('workflows.loop.items')}</Text>
                        <WorkflowValueReferenceEditor
                            reference={repetition.items}
                            index={0}
                            draft={draft}
                            stepId={block.id}
                            onChange={(items) => updateRepetition((current) => (current.kind === 'items' ? { ...current, items } : current))}
                            testIDPrefix={`${idPrefix}-items-source`}
                        />
                        <Text style={workflowEditorStyles.groupSummary}>{t('workflows.loop.emptyListCompletes')}</Text>
                    </SectionContentRow>
                    <SegmentedChoiceItem<WorkflowItemExecutionMode>
                        title={t('workflows.loop.modeItems')}
                        value={repetition.execution}
                        onChange={(execution) => updateRepetition((current) => {
                            if (current.kind !== 'items') return current;
                            // Concurrency is a parallel-only authored value; switching back to
                            // sequential drops it rather than leaving an inert number behind.
                            const { maxConcurrent, ...rest } = current;
                            return execution === 'parallel'
                                ? { ...rest, execution, ...(maxConcurrent === undefined ? {} : { maxConcurrent }) }
                                : { ...rest, execution };
                        })}
                        testIDPrefix={`${idPrefix}-items`}
                        options={WORKFLOW_ITEM_EXECUTION_MODES.map((execution) => ({
                            id: execution,
                            label: execution === 'sequential' ? t('workflows.loop.sequential') : t('workflows.loop.parallel'),
                        }))}
                    />
                    <WorkflowFailurePolicyControl
                        value={repetition.failurePolicy}
                        onChange={(failurePolicy) => updateRepetition((current) => (
                            current.kind === 'items' ? { ...current, failurePolicy } : current
                        ))}
                        testID={`${idPrefix}-failure-policy`}
                    />
                    {repetition.execution === 'parallel' ? (
                        <SectionContentRow testID={`${idPrefix}-max-concurrent-row`}>
                            <WorkflowMaxConcurrentControl
                                label={t('workflows.loop.maxConcurrentItems')}
                                value={repetition.maxConcurrent}
                                onChange={(maxConcurrent) => updateRepetition((current) => {
                                    if (current.kind !== 'items') return current;
                                    if (maxConcurrent !== undefined) return { ...current, maxConcurrent };
                                    const { maxConcurrent: _dropped, ...rest } = current;
                                    return rest;
                                })}
                                testID={`${idPrefix}-max-concurrent`}
                            />
                        </SectionContentRow>
                    ) : null}
                    {conversation && (
                        <SectionContentRow testID={`${idPrefix}-conversation-row`}>
                            <Text style={workflowEditorStyles.groupSummary}>
                                {t(conversation === 'separate' ? 'workflows.page.inspector.itemConversation'
                                    : 'workflows.conversation.sharedRun')}
                            </Text>
                        </SectionContentRow>
                    )}
                </>
            ) : null}

            {repetition.kind === 'until' || repetition.kind === 'evaluate' ? (
                <SectionContentRow testID={`${idPrefix}-max-iterations-row`}>
                    {typeof repetition.maxIterations === 'number' ? (
                        <View style={workflowEditorStyles.actionFieldRow}>
                            {/* The guard is required: clearing it leaves an unresolved
                                number the validator rejects rather than the previous value. */}
                            <WorkflowNumberField
                                label={t('workflows.loop.maxIterations')}
                                value={repetition.maxIterations}
                                onChange={(next) => setMaxIterations(next ?? Number.NaN)}
                                required
                                testID={`${idPrefix}-max-iterations`}
                            />
                            {numberInputNames.length === 0 ? null : (
                                <View style={workflowEditorStyles.metaRow}>
                                    {numberInputNames.map((name) => (
                                        <HappierPressable
                                            key={name}
                                            testID={`${idPrefix}-max-iterations-input-${name}`}
                                            accessibilityRole="button"
                                            accessibilityLabel={t('workflows.page.blocks.useInput', { name })}
                                            onPress={() => setMaxIterations({ kind: 'input', name })}
                                            style={pressStyle}
                                        >
                                            <Text style={workflowEditorStyles.metaAction}>{t('workflows.page.blocks.useInput', { name })}</Text>
                                        </HappierPressable>
                                    ))}
                                </View>
                            )}
                        </View>
                    ) : (
                        <View testID={`${idPrefix}-max-iterations-from-input`} style={workflowEditorStyles.metaRow}>
                            <Text style={workflowEditorStyles.metaText}>
                                {`${t('workflows.loop.maxIterations')} · ${t('workflows.page.blocks.fromInput', { name: repetition.maxIterations.name })}`}
                            </Text>
                            <HappierPressable
                                testID={`${idPrefix}-max-iterations-use-number`}
                                accessibilityRole="button"
                                accessibilityLabel={t('workflows.page.blocks.useNumber')}
                                onPress={() => setMaxIterations(Number.NaN)}
                                style={pressStyle}
                            >
                                <Text style={workflowEditorStyles.metaAction}>{t('workflows.page.blocks.useNumber')}</Text>
                            </HappierPressable>
                        </View>
                    )}
                </SectionContentRow>
            ) : null}

            {/* An authored time limit: without one the loop has none, and its tries end it. */}
            {repetition.kind === 'until' && repetition.maxElapsedMs !== undefined ? (
                <SectionContentRow testID={`${idPrefix}-max-elapsed-row`}>
                    {typeof repetition.maxElapsedMs === 'number' ? (
                        <WorkflowNumberField
                            label={t('workflows.editor.timeoutTitle')}
                            value={repetition.maxElapsedMs}
                            onChange={(value) => updateRepetition((current) => (
                                current.kind === 'until' ? { ...current, maxElapsedMs: value ?? Number.NaN } : current))}
                            format="duration"
                            required
                            testID={`${idPrefix}-max-elapsed`}
                        />
                    ) : (
                        <Text style={workflowEditorStyles.metaText}>
                            {`${t('workflows.editor.timeoutTitle')} · ${readLimit(repetition.maxElapsedMs, formatWorkflowTimeLimit)}`}
                        </Text>
                    )}
                </SectionContentRow>
            ) : null}

            {repetition.kind === 'until' ? (
                <SectionContentRow testID={`${idPrefix}-stop-condition-row`}>
                    <WorkflowConditionEditor
                        label={t('workflows.condition.stopWhen')}
                        condition={repetition.stopWhen}
                        draft={draft}
                        consumerBlockId={block.id}
                        // Evaluated after each round, inside the body scope.
                        continuation
                        required
                        onChange={(stopWhen) => {
                            if (stopWhen === undefined) return;
                            updateRepetition((current) => (current.kind === 'until' ? { ...current, stopWhen } : current));
                        }}
                        testIDPrefix={`${idPrefix}-stop-condition`}
                    />
                </SectionContentRow>
            ) : null}

            {repetition.kind === 'evaluate' ? (
                <SegmentedChoiceItem<WorkflowEvaluatorHistoryMode>
                    title={t('workflows.loop.historyTitle')}
                    subtitle={t('workflows.loop.historyExplain')}
                    value={repetition.history}
                    onChange={(history) => updateRepetition((current) => (current.kind === 'evaluate' ? { ...current, history } : current))}
                    testIDPrefix={`${idPrefix}-history`}
                    options={WORKFLOW_EVALUATOR_HISTORY_MODES.map((history) => ({ id: history, label: t(HISTORY_LABEL_KEYS[history]) }))}
                />
            ) : null}
        </ItemGroup>
    );
}

function readLimit(value: WorkflowMaxIterationsV1, format: (value: number) => string): string {
    return typeof value === 'number' ? format(value) : t('workflows.page.blocks.fromInput', { name: value.name });
}

/** A Run's own limits for a Repeat, on the label track a step's limits stand on: a field where it is open, its value where it is not. */
export function WorkflowRunLoopLimits(props: Readonly<{
    draft: WorkflowEditorDraft;
    block: LoopBlock;
    onChange: (next: WorkflowEditorDraft) => void;
    testIDPrefix: string;
    openFields: NonNullable<WorkflowDocumentStepSlots['openFields']>;
}>): React.ReactElement | null {
    const { draft, block, onChange, openFields } = props;
    const { repetition } = block;
    if (repetition.kind !== 'until') return null;
    const { maxIterations, maxElapsedMs } = repetition;
    const idPrefix = `${props.testIDPrefix}-loop-${block.id}`;
    const change = (next: Readonly<{ maxIterations: number } | { maxElapsedMs: number }>) => bindRepetitionChange(draft, block.id, onChange)(
        current => current.kind === 'until' ? { ...current, ...next } : current);
    return <>
        {renderWorkflowCardFieldRow('maxIterations', t('workflows.loop.maxIterations'),
            openFields.has('maxIterations') && typeof maxIterations === 'number' ? (
                <WorkflowNumberField presentation="track" required label={t('workflows.loop.maxIterations')} value={maxIterations}
                    onChange={value => change({ maxIterations: value ?? Number.NaN })} testID={`${idPrefix}-max-iterations`} />
            ) : <FieldValueText testID={`${idPrefix}-max-iterations`}>{readLimit(maxIterations, String)}</FieldValueText>)}
        {maxElapsedMs === undefined ? null : renderWorkflowCardFieldRow('maxElapsedMs', t('workflows.editor.timeoutTitle'),
            openFields.has('maxElapsedMs') && typeof maxElapsedMs === 'number' ? (
                <WorkflowNumberField presentation="track" format="duration" required label={t('workflows.editor.timeoutTitle')} value={maxElapsedMs}
                    onChange={value => change({ maxElapsedMs: value ?? Number.NaN })} testID={`${idPrefix}-max-elapsed`} />
            ) : <FieldValueText testID={`${idPrefix}-max-elapsed`}>{readLimit(maxElapsedMs, formatWorkflowTimeLimit)}</FieldValueText>)}
    </>;
}

/**
 * Repeat in the document (lab `editor-E1`): the heading carries the repeat
 * mark and, for a loop over a count or a list, the loop read as one sentence
 * ("For each issue in ↵ Gather changes · issues · 6 at a time") with its
 * references as tokens and its literals as words; the trailing select opens the
 * loop's options. The body hangs from the loop's rail (the same recursive block
 * list), and for "until a step says stop", the deciding step sits in its own
 * "After each round" lane. A loop that stops on a rule says so where the round
 * ends (lab round 1106 F1): "Again until … · at most 5 rounds" closes its last lane.
 */
export function WorkflowLoopEditor(props: Readonly<{
    draft: WorkflowEditorDraft;
    block: LoopBlock;
    ordinal: number;
    selected?: boolean;
    nameEditor?: WorkflowBlockNameEditor;
    actions: readonly WorkflowBlockAction[];
    /** Registers the block's heading as its focus target (blocks without a prompt). */
    focusRegistration?: (focus: (() => void) | null) => void;
    /** A reader's occurrence selector or state, in the heading line (04 §4.11). */
    headingAccessory?: React.ReactNode;
    headingFoot?: React.ReactNode;
    onSelect: () => void;
    /** Opens the loop's options; absent in a read-only document. */
    onOpenOptions?: (anchorRef: React.RefObject<View | null>) => void;
    renderBody: () => React.ReactNode;
    renderContinuation?: () => React.ReactNode;
    testIDPrefix: string;
}>): React.ReactElement {
    const grid = useWorkflowDocumentGridStyles();
    const { block, testIDPrefix } = props;
    const { theme } = useUnistyles();
    const displayName = workflowBlockReferenceLabel(block);
    const idPrefix = `${testIDPrefix}-loop-${block.id}`;
    const repetition = block.repetition;
    const stopWhen = repetition.kind === 'until' ? repetition.stopWhen : null;
    const sentence = formatWorkflowLoopSentence(props.draft, block);
    // The stop rule reads whole where the round ends, one sentence with every arm (owner 2026-11-15).
    const stopHeadline = stopWhen === null ? null : resolveWorkflowConditionProse(props.draft, stopWhen);
    const unnamed = resolveWorkflowUnnamedHeading(block);
    const turnSentence = formatWorkflowLoopTurn(props.draft, block, () => stopHeadline?.sentence ?? '');
    const turn = turnSentence === null ? null : (
        <View testID={`${idPrefix}-turn`} style={grid.laneTurn}>
            <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
                style={workflowEditorStyles.laneTurnMark}>
                <Icon name={WORKFLOW_BLOCK_KIND_GLYPH.loop} size={ICON_SIZE.xxs} color={theme.colors.text.tertiary} />
            </View>
            <Text testID={`${idPrefix}-sentence`} accessibilityLabel={turnSentence} style={workflowEditorStyles.metaText}>
                <WorkflowReferenceSentence draft={props.draft} sentence={turnSentence} references={stopHeadline?.references ?? []} />
            </Text>
        </View>
    );
    // A rule that closes the lane does not also lead the heading: an unnamed loop's heading is its kind.
    const headingMeta = turnSentence === null ? (
        <Text testID={`${idPrefix}-sentence`} accessibilityLabel={sentence}>
            <WorkflowReferenceSentence draft={props.draft} sentence={sentence}
                references={repetition.kind === 'count' ? [repetition.count] : repetition.kind === 'items' ? [repetition.items] : []} />
        </Text>
    ) : unnamed === 'sentence' ? t('workflows.editor.addLoop') : undefined;

    const optionsControl = (
        <WorkflowContainerOptionsControl
            {...(repetition.kind === 'items' ? { label: failurePolicyLabel(repetition.failurePolicy) } : {})}
            optionsLabel={t('workflows.page.inspector.options')}
            {...(props.onOpenOptions === undefined ? {} : { onOpenOptions: props.onOpenOptions })}
            testID={`${idPrefix}-summary`}
        />
    );
    return (
        <View testID={idPrefix} style={workflowEditorStyles.blockBody}>
            <WorkflowBlockHeading
                nameEditor={props.nameEditor}
                kindMark={<Icon name={WORKFLOW_BLOCK_KIND_GLYPH.loop} size={ICON_SIZE.xxs} />}
                ordinal={props.ordinal}
                selected={props.selected}
                unnamed={unnamed}
                {...(props.focusRegistration === undefined ? {} : { focusRegistration: props.focusRegistration })}
                displayName={displayName}
                meta={headingMeta}
                // A control with words wraps with the sentence; a bare caret keeps the heading's fixed slot,
                // so it never sits alone on a line (owner 2026-11-06, as the If does).
                {...(repetition.kind === 'items' ? { trailing: optionsControl } : {})}
                actions={props.actions}
                accessory={repetition.kind === 'items' ? props.headingAccessory : <>{props.headingAccessory}{optionsControl}</>}
                foot={props.headingFoot}
                onSelect={props.onSelect}
                testID={`${idPrefix}-label`}
                actionsTestID={`${idPrefix}-actions`}
            />

            <WorkflowContainerBody>
                {/* Each round is a lane that forks off the flow and joins back (lab round 1106 F1). */}
                <WorkflowContainerLane label={turnSentence === null ? t('workflows.editor.loopBody') : t('workflows.loop.eachRound')}
                    labelTestID={`${idPrefix}-body-label`} footer={repetition.kind === 'until' ? turn : undefined}>
                    {props.renderBody()}
                </WorkflowContainerLane>
                {repetition.kind === 'evaluate' ? (
                    <WorkflowContainerLane label={t('workflows.editor.continuation')} labelTestID={`${idPrefix}-continuation-label`} footer={turn}>
                        {/* The deciding step sits on its lane's grid like a listed block: ordinal in the gutter. */}
                        <View>
                            <WorkflowSpineSegment reach="end" />
                            <View style={grid.blockColumn}>
                                {/* The loop's own condition stands under its heading, never on its deciding step. */}
                                <WorkflowBlockConditionContext.Provider value={null}>{props.renderContinuation?.()}</WorkflowBlockConditionContext.Provider>
                            </View>
                        </View>
                    </WorkflowContainerLane>
                ) : null}
            </WorkflowContainerBody>
        </View>
    );
}
