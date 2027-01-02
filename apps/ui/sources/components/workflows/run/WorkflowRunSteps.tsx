import * as React from 'react';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import type { JsonValue} from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowDefinitionV1} from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowMaterializedLeafV1} from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { isWorkflowInvocationInAttentionV1, type WorkflowInvocationPathV1, type WorkflowProgressEnvelopeV1, type WorkflowRunInvocationIndexV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { walkWorkflowBlocks } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { workflowDefinitionInvocationBlocksV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { resolveWorkflowAcceptedStepSelectionV1, WorkflowStepSelectionErrorV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';

import { useWorkflowAuthoringComposerCustody } from '@/components/sessions/authoring/authoringComposerCustody';
import { resolveSessionAuthoringAgentId } from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';
import type { useRoleEnginePresentation } from '@/components/roles/catalog/useRoleEnginePresentation';
import { roleDisplayName } from '@/sync/domains/roles/roleCatalog';
import { readAuthoredSessionModelRef } from '@/sync/domains/teams/teamCredentialProviderModelSelection';
import { resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import { WorkflowBlockListEditor, type WorkflowDocumentPresentation } from '@/components/workflows/editor/WorkflowBlockListEditor';
import type { WorkflowDocumentStepSlots } from '@/components/workflows/editor/workflowDocumentPresentation';
import { WorkflowLifecycleStatus } from '@/components/workflows/presentation/WorkflowLifecycleStatus';
import { formatWorkflowInvocationElapsedLabel } from '@/components/workflows/presentation/workflowUsagePresentation';
import {
    describeWorkflowInvocationAttempt,
    describeWorkflowStatusBesideName,
    resolveCurrentWorkflowAttempt,
    workflowLifecycleAwaitsDecision,
    type WorkflowInvocationLifecycleContext,
    type WorkflowRecordedStatus,
} from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { isTerminalWorkflowInvocationLifecycle } from '@/components/work/status/resolveWorkStatusTone';
import { Text } from '@/components/ui/text/Text';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { buildWorkflowEditorDraftFromDefinition, type WorkflowDraftValidation } from '@/sync/domains/workflows/workflowAuthoring';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { resolveWorkflowFlowScopedNodeId, listWorkflowFlowNotTakenNodeIds, type WorkflowFlowProjection, type WorkflowFlowNodeRunState } from '@/components/workflows/flow/workflowFlowProjection';
import { readWorkflowActionFieldRequests } from '@/components/workflows/presentation/workflowActionFieldRequests';
import { useActionFieldOptionsForMachine } from '@/components/sessions/actions/useSessionActionFieldOptions';

import type { WorkflowInvocationStructureEntry } from './workflowInvocationStructure';
import { indexWorkflowReusedFlowNodes, isSameWorkflowOccurrence, readWorkflowLoopOccurrenceItem, walkWorkflowInvocationAncestry } from './workflowInvocationStructure';
import { workflowRunStyles as styles } from './workflowRunStyles';

type StepOccurrenceFact = Readonly<{
    invocation: WorkflowRunInvocationIndexV1;
    progress: WorkflowProgressEnvelopeV1 | undefined;
    label: string | null;
}>;

type StepPresentation = Readonly<{
    context: object;
    facts: readonly StepOccurrenceFact[];
    selectedInvocationId: string | null;
    displayedOccurrenceId: string | null;
    frameInputs: Readonly<Record<string, JsonValue>> | undefined;
    notTaken: boolean;
    reused: 'completed' | 'failed' | undefined;
    slots: WorkflowDocumentStepSlots;
}>;

const NO_OCCURRENCE_FACTS: readonly StepOccurrenceFact[] = [];
const NO_INVOCATIONS: readonly WorkflowRunInvocationIndexV1[] = [];
const EMPTY_WORKFLOW_PATH: readonly string[] = Object.freeze([]);
const ROOT_BLOCK_LIST = Object.freeze({ kind: 'root' as const });
const EMPTY_DROPDOWN_ITEMS: readonly never[] = Object.freeze([]);
const ignoreDocumentEdit = () => {};

export const WorkflowRunOccurrenceSelector = React.memo(function WorkflowRunOccurrenceSelector(props: Readonly<{
    recordedStatuses?: ReadonlyMap<string, WorkflowRecordedStatus>;
    invocationStatusContext?: WorkflowInvocationLifecycleContext;
    invocations: readonly WorkflowRunInvocationIndexV1[];
    selectedInvocationId: string | null;
    onSelectInvocation: (id: string) => void;
    label: (invocation: WorkflowRunInvocationIndexV1) => string;
    blockKind: string | null;
    progressById?: ReadonlyMap<string, WorkflowProgressEnvelopeV1>;
    testIDPrefix: string;
}>): React.ReactElement {
    const [open, setOpen] = React.useState(false);
    // Only project the full occurrence list (and per-row status JSX) while the menu is open.
    // When closed, DropdownMenu only needs the single selected item for the trigger label.
    const items = React.useMemo(() => {
        if (!open) {
            if (props.selectedInvocationId === null) return EMPTY_DROPDOWN_ITEMS;
            const selected = props.invocations.find((invocation) => invocation.id === props.selectedInvocationId);
            if (!selected) return EMPTY_DROPDOWN_ITEMS;
            return [{
                id: selected.id,
                testID: `${props.testIDPrefix}-occurrence-${selected.id}`,
                title: props.label(selected),
                checked: true,
            }];
        }
        return props.invocations.map((invocation) => {
            const elapsed = formatWorkflowInvocationElapsedLabel(props.progressById?.get(invocation.id)?.timing);
            return {
                id: invocation.id,
                testID: `${props.testIDPrefix}-occurrence-${invocation.id}`,
                title: props.label(invocation),
                checked: invocation.id === props.selectedInvocationId,
                rightElement: <>{elapsed === null ? null : <Text style={styles.provenance}>{elapsed}</Text>}
                    <WorkflowLifecycleStatus lifecycle={invocation.lifecycle} presentation={props.recordedStatuses?.get(invocation.id)} blockKind={props.blockKind} context={props.invocationStatusContext} chrome="plain" /></>,
            };
        });
    }, [open, props.blockKind, props.invocationStatusContext, props.invocations, props.label, props.progressById, props.recordedStatuses, props.selectedInvocationId, props.testIDPrefix]);
    return <DropdownMenu open={open} onOpenChange={setOpen} items={items}
        selectedId={props.selectedInvocationId}
        onSelect={(id) => { setOpen(false); props.onSelectInvocation(id); }}
        search
        trigger={({ toggle, selectedItem }) => <HappierPressable
            testID={`${props.testIDPrefix}-select-occurrence`} accessibilityRole="button"
            expanded={open} onPress={toggle}
            style={({ pressed }) => [styles.actionTarget, pressed ? styles.pressed : null]}>
            <Text style={styles.action}>{selectedItem?.title ?? t('workflows.run.selectOccurrence')}</Text>
        </HappierPressable>}
    />;
});

/**
 * What a step's footer link opens, in the words of what is there: a held step is reviewed, an agent
 * step is its conversation, a workflow call is its own run, and an Action or Wait its details.
 */
function describeWorkflowOpenWorkLabel(input: Readonly<{
    needsAttention: boolean;
    blockKind: string | null;
    selected: boolean;
}>): string {
    if (input.needsAttention) {
        return input.selected ? t('workflows.run.reviewing') : t('workflows.run.review');
    }
    if (input.blockKind === 'step') return t('workflows.run.openConversation');
    if (input.blockKind === 'workflow') return t('workflows.run.openChildRun');
    return t('workflows.run.openStepDetails');
}

const EMPTY_WORKFLOW_VALIDATION: WorkflowDraftValidation = Object.freeze({
    valid: true,
    normalizedDefinition: undefined,
    issues: Object.freeze([]),
    targetValidation: 'not_requested',
});

/** Frozen Run document, presented by the same recursive owner as authoring. */
export function WorkflowRunSteps(props: Readonly<{
    recordedStatuses?: ReadonlyMap<string, WorkflowRecordedStatus>;
    invocationStatusContext?: WorkflowInvocationLifecycleContext;
    runId: string;
    /** The Run owner's settled label for a leaf absent from complete history. */
    notStartedLabel?: string;
    /** Prior results a replay reused from its source Run; they have no occurrence in this Run. */
    reusedInvocations?: readonly WorkflowInvocationPathV1[];
    reusedFailures?: readonly WorkflowInvocationPathV1[];
    machineId: string | null;
    serverId?: string | null;
    definition: WorkflowDefinitionV1;
    flowProjection?: WorkflowFlowProjection;
    flowRunStates?: ReadonlyMap<string, readonly WorkflowFlowNodeRunState[]>;
    frozenChildren?: Readonly<Record<string, WorkflowDefinitionV1>>;
    materializedLeaves?: readonly WorkflowMaterializedLeafV1[];
    presentEngine: ReturnType<typeof useRoleEnginePresentation>;
    /** Who changed which of this Run's own steps while it went on, in words. */
    stepEdits?: ReadonlyMap<string, string>;
    /** The steps somebody took out of this Run while it went on; `stepEdits` says who. */
    leftOutSteps?: ReadonlySet<string>;
    inputs?: Readonly<Record<string, JsonValue>>;
    sessionDisplayLabelsById?: ReadonlyMap<string, string>;
    /** Accepted definition identity, distinct from this call site's occurrence path. */
    sourceKey?: string;
    workflowPath?: readonly string[];
    /**
     * Every attempt of the selected call that contains this document's invocation rows: what an earlier
     * attempt finished stays under it, and a Resume continues under the next one.
     */
    callInvocationIds?: readonly string[];
    invocations: readonly WorkflowRunInvocationIndexV1[];
    progressById?: ReadonlyMap<string, WorkflowProgressEnvelopeV1>;
    structure: ReadonlyMap<string, WorkflowInvocationStructureEntry>;
    selectedInvocationId: string | null;
    onSelectInvocation: (invocationId: string) => void;
    onSelectStep?: (invocationId: string) => void;
    occurrenceLabel: (entry: WorkflowInvocationStructureEntry) => string | null;
    testIDPrefix: string;
}>): React.ReactElement {
    const workflowPath = props.workflowPath ?? EMPTY_WORKFLOW_PATH;
    const scopeKey = resolveWorkflowFlowScopedNodeId('$root', workflowPath);
    const sourceKey = props.sourceKey ?? '$root';
    const { presentEngine } = props;
    const draft = React.useMemo(() => buildWorkflowEditorDraftFromDefinition({
        draftId: `run:${props.runId}:${scopeKey}`, name: '', definition: props.definition,
    }), [props.definition, props.runId, scopeKey]);
    const actionFieldRequests = React.useMemo(() => readWorkflowActionFieldRequests(draft), [draft]);
    const resolveActionFieldOptions = useActionFieldOptionsForMachine({ machineId: props.machineId,
        serverId: props.serverId ?? null, enabled: props.machineId !== null && actionFieldRequests.hasActionBlocks, requests: actionFieldRequests.requests });
    const reusedNodes = React.useMemo(() => indexWorkflowReusedFlowNodes(props.reusedInvocations, props.reusedFailures),
        [props.reusedInvocations, props.reusedFailures]);
    const notTaken = React.useMemo(() => props.flowProjection === undefined ? undefined
        : listWorkflowFlowNotTakenNodeIds(props.flowProjection, props.flowRunStates, { reusedNodes }),
    [props.flowProjection, props.flowRunStates, reusedNodes]);
    const acceptedByBlockId = React.useMemo(() => new Map(props.materializedLeaves
        ?.filter(leaf => leaf.sourceKey === sourceKey).map(leaf => [leaf.blockId, leaf])), [props.materializedLeaves, sourceKey]);
    const blocksById = React.useMemo(() => new Map(
        walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(props.definition)).map((block) => [block.id, block]),
    ), [props.definition]);
    const blockIds = React.useMemo(() => [...blocksById.keys()], [blocksById]);
    const custody = useWorkflowAuthoringComposerCustody({ draftId: draft.draftId, blockIds });
    const validation = EMPTY_WORKFLOW_VALIDATION;
    const preferredLanguage = usePreferredLanguage();
    const selectInvocation = useEventCallback(props.onSelectInvocation);
    const selectStep = useEventCallback(props.onSelectStep ?? props.onSelectInvocation);
    // A container consumes its descendants' live slots; a sibling does not.
    const ancestorsByBlock = React.useMemo(() => {
        const result = new Map<string, string[]>();
        for (const block of blocksById.values()) {
            for (const descendant of walkWorkflowBlocks([block])) {
                const ancestors = result.get(descendant.id) ?? [];
                ancestors.push(block.id);
                result.set(descendant.id, ancestors);
            }
        }
        return result;
    }, [blocksById]);
    const invocationById = React.useMemo(() => new Map(props.invocations.map(invocation => [invocation.id, invocation])), [props.invocations]);
    const selectedAncestry = React.useMemo(() => {
        const byNodeId = new Map<string, WorkflowRunInvocationIndexV1>();
        if (props.selectedInvocationId !== null) {
            for (const invocation of walkWorkflowInvocationAncestry(props.selectedInvocationId, invocationById)) {
                const entry = props.structure.get(invocation.id);
                if (entry?.blockId && entry.nodeId && !byNodeId.has(entry.nodeId)) byNodeId.set(entry.nodeId, invocation);
            }
        }
        return byNodeId;
    }, [invocationById, props.selectedInvocationId, props.structure]);
    const selectedEntry = props.selectedInvocationId === null ? undefined : props.structure.get(props.selectedInvocationId);
    const selectedBlockId = selectedEntry?.blockId && selectedEntry.nodeId === resolveWorkflowFlowScopedNodeId(selectedEntry.blockId, workflowPath)
        ? selectedEntry.blockId : null;
    const presentationContext = React.useMemo(() => ({}), [draft, acceptedByBlockId, props.frozenChildren,
        props.sessionDisplayLabelsById, presentEngine, props.invocationStatusContext,
        props.runId, props.machineId, props.serverId, props.testIDPrefix, props.notStartedLabel, props.recordedStatuses, props.stepEdits, props.leftOutSteps, sourceKey, preferredLanguage]);
    const [previousPresentations] = React.useState(() => ({ current: new Map<string, StepPresentation>() }));
    const { byBlock, factsByBlock } = React.useMemo(() => {
        const byBlock = new Map<string, WorkflowRunInvocationIndexV1[]>();
        const factsByBlock = new Map<string, StepOccurrenceFact[]>();
        for (const invocation of props.invocations) {
            const entry = props.structure.get(invocation.id);
            if (entry === undefined) continue;
            const path = entry.occurrence.filter(coordinate => coordinate.kind === 'workflow');
            const localBlockId = workflowPath.every((id, index) => path[index]?.blockId === id)
                ? path.length > workflowPath.length ? path[workflowPath.length]?.blockId : entry.blockId
                : null;
            const blockId = entry.blockId;
            const isLocalOccurrence = blockId !== null && blockId !== '$root'
                && entry.nodeId === resolveWorkflowFlowScopedNodeId(blockId, workflowPath);
            if (!isLocalOccurrence && localBlockId == null) continue;
            // Occurrence controls and row reuse consume facts from the same selected call.
            if (props.callInvocationIds !== undefined) {
                // A row stays while the history that names its call is still being read.
                let parentId = invocation.parentRecordId;
                for (const parent of walkWorkflowInvocationAncestry(parentId ?? '', invocationById)) {
                    if (parentId !== null && props.callInvocationIds.includes(parentId)) break;
                    parentId = parent.parentRecordId;
                }
                if (parentId === null || (!props.callInvocationIds.includes(parentId) && invocationById.has(parentId))) continue;
            }
            if (isLocalOccurrence) {
                const occurrences = byBlock.get(blockId) ?? [];
                occurrences.push(invocation);
                byBlock.set(blockId, occurrences);
            }
            if (localBlockId == null) continue;
            const fact = { invocation, progress: props.progressById?.get(invocation.id), label: props.occurrenceLabel(entry) };
            for (const ancestor of ancestorsByBlock.get(localBlockId) ?? []) {
                const facts = factsByBlock.get(ancestor) ?? [];
                facts.push(fact);
                factsByBlock.set(ancestor, facts);
            }
        }
        return { byBlock, factsByBlock };
    }, [ancestorsByBlock, invocationById, props.callInvocationIds, props.invocations, props.occurrenceLabel, props.progressById, props.structure, scopeKey]);
    const nextPresentations = new Map<string, StepPresentation>();
    const renderStep = (blockId: string): WorkflowDocumentStepSlots => {
            const facts = factsByBlock.get(blockId) ?? NO_OCCURRENCE_FACTS;
            const selectedInvocationId = facts.some(fact => fact.invocation.id === props.selectedInvocationId) ? props.selectedInvocationId : null;
            const nodeId = resolveWorkflowFlowScopedNodeId(blockId, workflowPath);
            const occurrences = byBlock.get(blockId) ?? NO_INVOCATIONS;
            const block = blocksById.get(blockId);
            const ancestor = selectedAncestry.get(nodeId);
            const selected = block?.kind === 'workflow' || ancestor?.id === props.selectedInvocationId
                ? ancestor : undefined;
            const only = occurrences.length === 1 ? occurrences[0]! : null;
            const sameOccurrence = (left: WorkflowRunInvocationIndexV1, right: WorkflowRunInvocationIndexV1) =>
                isSameWorkflowOccurrence(props.structure.get(left.id), props.structure.get(right.id));
            const displayedOccurrence = resolveCurrentWorkflowAttempt(occurrences, selected, sameOccurrence) ?? null;
            const displayedOccurrenceId = displayedOccurrence?.id ?? null;
            const blockNotTaken = notTaken?.has(nodeId) === true;
            const blockReused = reusedNodes.get(nodeId);
            const leaf = block?.kind === 'step' ? acceptedByBlockId.get(blockId) : undefined;
            const progress = displayedOccurrence === null ? undefined : props.progressById?.get(displayedOccurrence.id);
            const frameInputs = leaf && progress ? props.inputs : undefined;
            const previous = previousPresentations.current.get(blockId);
            if (previous?.context === presentationContext && previous.selectedInvocationId === selectedInvocationId
                && previous.displayedOccurrenceId === displayedOccurrenceId && previous.frameInputs === frameInputs
                && previous.notTaken === blockNotTaken && previous.reused === blockReused
                && previous.facts.length === facts.length && facts.every((fact, index) => {
                    const before = previous.facts[index]!;
                    return before.invocation === fact.invocation && before.progress === fact.progress && before.label === fact.label;
                })) {
                nextPresentations.set(blockId, previous);
                return previous.slots;
            }
            const child = block?.kind === 'workflow' ? props.frozenChildren?.[block.workflowRef] : undefined;
            // A first attempt is not worth naming; only a retry says which attempt it is.
            const label = (invocation: WorkflowRunInvocationIndexV1) => {
                const entry = props.structure.get(invocation.id);
                const attempt = describeWorkflowInvocationAttempt(invocation.attempt);
                return [entry ? props.occurrenceLabel(entry) : null, attempt.retried ? attempt.label : null].filter(Boolean).join(' · ')
                    || attempt.label;
            };
            const onlyEntry = only === null ? undefined : props.structure.get(only.id);
            const onlyAttempt = only === null ? null : describeWorkflowInvocationAttempt(only.attempt);
            const execution = progress?.execution;
            const sessionId = execution?.kind === 'session' || execution?.kind === 'session_ready' ? execution.sessionId : null;
            const participantChoices = leaf?.participantBindings?.selections;
            let exactSelection: WorkflowMaterializedLeafV1 | undefined;
            if (leaf && progress) {
                // Scope coordinates select the frozen item, not a roster position: admission
                // deduplicates choices, and the same participant may occur several times.
                let item: JsonValue | undefined;
                const scope = progress.invocationPath.scope;
                let localStart = scope.length;
                while (localStart > 0 && scope[localStart - 1]?.kind !== 'workflow') localStart -= 1;
                const localScope = scope.slice(localStart);
                for (const coordinate of localScope) {
                    if (coordinate.kind !== 'iteration') continue;
                    const owner = blocksById.get(coordinate.blockId);
                    if (owner?.kind !== 'loop' || owner.repetition.kind !== 'items') continue;
                    item = readWorkflowLoopOccurrenceItem({ loop: owner, index: coordinate.index, inputs: frameInputs, outerItem: item });
                }
                try { exactSelection = resolveWorkflowAcceptedStepSelectionV1(leaf, item, frameInputs); }
                catch (error) { if (!(error instanceof WorkflowStepSelectionErrorV1)) throw error; }
            }
            const choices: readonly Pick<WorkflowMaterializedLeafV1, 'selection' | 'participant' | 'role'>[] = exactSelection
                ? [exactSelection] : progress && (leaf?.participantBindings || leaf?.engineBindings || leaf?.sessionBindings)
                    ? [] : participantChoices ?? leaf?.engineBindings?.selections ?? (leaf ? [leaf] : []);
            const executionSessionLabel = sessionId === null ? undefined : props.sessionDisplayLabelsById?.get(sessionId);
            const identities = choices.map(choice => {
                const { agentTarget: target } = choice.selection;
                const modelId = readAuthoredSessionModelRef(choice.selection)?.modelId;
                const engine = target == null ? null : presentEngine({ agentTargetKey: resolveBackendTargetKeyV2(target),
                    ...(modelId === undefined ? {} : { modelId }) });
                const participant = choice.participant;
                const participantSessionLabel = participant?.kind === 'session'
                    ? (participant.session.serverId === props.serverId ? props.sessionDisplayLabelsById?.get(participant.session.sessionId) : undefined)
                        ?? t('session.collaboration.discussion.participants.session') : null;
                // A continued Session need not carry an Agent selection or a participant binding.
                // Its exact execution correspondence can still name the conversation that ran.
                const sessionLabel = participantSessionLabel ?? (choice.role === undefined && target == null ? executionSessionLabel : undefined);
                const roleName = choice.role ? roleDisplayName(choice.role) : undefined;
                const name = sessionLabel ?? roleName ?? engine?.label ?? t('workflows.input.unavailable');
                return { target, modelId, name,
                    label: sessionLabel ?? ([roleName, engine?.label].filter(Boolean).join(' · ') || name) };
            });
            const chosenSpeaker = identities.length === 0 ? executionSessionLabel : undefined;
            const enginePresentation = leaf === undefined ? undefined : {
                agentType: identities.length === 1 ? resolveSessionAuthoringAgentId({ agentTarget: identities[0]!.target }) ?? undefined : undefined,
                agentLabel: [...new Set(identities.map(identity => identity.name))].join(', ') || chosenSpeaker || t('workflows.input.unavailable'),
                engineLabel: [...new Set(identities.map(identity => identity.label))].join(', ') || chosenSpeaker || t('workflows.input.unavailable'),
                modelMode: identities.length === 1 ? identities[0]!.modelId : undefined,
            };
            const editLabel = props.stepEdits?.get(blockId);
            // Left out where it stands is what this step's state says; a piece that had begun it keeps its own state.
            const leftOut = editLabel !== undefined && props.leftOutSteps?.has(blockId) === true
                && occurrences.every(({ lifecycle }) => lifecycle === 'skipped');
            const edited = editLabel === undefined || leftOut ? undefined
                : <Text testID={`${props.testIDPrefix}-${blockId}-edited`} style={styles.provenance}>{editLabel}</Text>;
            const reason = displayedOccurrence === null ? undefined : props.recordedStatuses?.get(displayedOccurrence.id)?.reason;
            const notes = reason === undefined ? edited
                : <><Text testID={`${props.testIDPrefix}-${blockId}-reason`} style={styles.provenance}>{reason}</Text>{edited}</>;
            const elapsed = formatWorkflowInvocationElapsedLabel(progress?.timing);
            // The single occurrence opens from the step's footer, worded for what it opens (lab
            // run-A_steps "Open conversation", "Review"), instead of a bare "Attempt 1" line.
            const onlyNeedsYou = only !== null && props.invocationStatusContext?.inAttentionWindow !== false
                && isWorkflowInvocationInAttentionV1(only);
            const openWork = only === null ? null : <HappierPressable
                testID={`${props.testIDPrefix}-occurrence-${only.id}`}
                accessibilityRole="button"
                selected={only.id === props.selectedInvocationId}
                current={only.id === props.selectedInvocationId ? 'page' : undefined}
                onPress={() => selectStep(only.id)}
                style={({ pressed }) => [styles.actionTarget, pressed ? styles.pressed : null]}
            >
                <Text style={onlyNeedsYou ? styles.action : styles.quietAction}>{[
                    onlyEntry === undefined ? null : props.occurrenceLabel(onlyEntry),
                    onlyAttempt?.retried === true ? onlyAttempt.label : null,
                    describeWorkflowOpenWorkLabel({ needsAttention: onlyNeedsYou, blockKind: block?.kind ?? null, selected: only.id === props.selectedInvocationId }),
                ].filter(Boolean).join(' · ')}</Text>
            </HappierPressable>;
            const slots: WorkflowDocumentStepSlots = {
                ...(enginePresentation === undefined ? {} : { enginePresentation }),
                ...(block?.kind === 'workflow' ? { nestedDefinition: child ?? null } : {}),
                settled: displayedOccurrence !== null && isTerminalWorkflowInvocationLifecycle(displayedOccurrence.lifecycle),
                state: leftOut ? <Text testID={`${props.testIDPrefix}-${blockId}-left-out`} style={styles.provenance}>{editLabel}</Text>
                    : displayedOccurrence === null
                    ? blockNotTaken
                        ? <Text style={styles.provenance}>{t('workflows.map.notTaken')}</Text>
                        : blockReused !== undefined ? <>
                            {blockReused === 'failed' && <WorkflowLifecycleStatus lifecycle="failed" chrome="plain" />}
                            <Text style={styles.provenance}>{t('workflows.map.reused')}</Text>
                        </>
                        : occurrences.length === 0 && props.notStartedLabel !== undefined
                            ? <Text style={styles.provenance}>{props.notStartedLabel}</Text> : null
                    : <>
                    {elapsed === null ? null : <Text style={styles.provenance}>{elapsed}</Text>}
                    <WorkflowLifecycleStatus lifecycle={displayedOccurrence.lifecycle} blockKind={block?.kind ?? null} context={props.invocationStatusContext}
                        presentation={describeWorkflowStatusBesideName(props.recordedStatuses?.get(displayedOccurrence.id))}
                        markerOnly={!props.recordedStatuses?.has(displayedOccurrence.id) && props.invocationStatusContext?.inAttentionWindow !== false
                            && workflowLifecycleAwaitsDecision(displayedOccurrence.lifecycle)} />
                </>,
                occurrenceSelector: occurrences.length > 1 ? <WorkflowRunOccurrenceSelector
                    recordedStatuses={props.recordedStatuses}
                    invocations={occurrences} selectedInvocationId={selected?.id ?? null}
                    onSelectInvocation={selectInvocation} label={label} blockKind={block?.kind ?? null} testIDPrefix={`${props.testIDPrefix}-${blockId}`}
                    progressById={props.progressById}
                    invocationStatusContext={props.invocationStatusContext}
                /> : null,
                footer: child === undefined ? notes === undefined ? openWork : <>{notes}{openWork}</> : <>
                    {notes}
                    {openWork}
                    <WorkflowRunSteps
                        {...props} definition={child} sourceKey={block?.kind === 'workflow' ? block.workflowRef : sourceKey} workflowPath={[...workflowPath, blockId]}
                        callInvocationIds={selected === undefined ? props.callInvocationIds
                            : [selected.id, ...occurrences.filter(row => row.id !== selected.id && sameOccurrence(selected, row)).map(row => row.id)]}
                        stepEdits={undefined}
                        leftOutSteps={undefined}
                        inputs={progress?.container?.kind === 'body' ? progress.container.frameInputs : undefined}
                        testIDPrefix={`${props.testIDPrefix}-${blockId}`} />
                </>,
            };
            nextPresentations.set(blockId, { context: presentationContext, facts, selectedInvocationId, displayedOccurrenceId,
                frameInputs, notTaken: blockNotTaken, reused: blockReused, slots });
            return slots;
    };
    for (const blockId of blockIds) renderStep(blockId);
    previousPresentations.current = nextPresentations;
    const composerScope = React.useMemo(() => ({
        kind: 'machine' as const,
        machineId: props.machineId,
        ...(props.serverId ? { serverId: props.serverId } : {}),
    }), [props.machineId, props.serverId]);
    const presentationNote = React.useMemo(
        () => (workflowPath.length === 0 ? <Text style={styles.sectionLabel}>{t(props.stepEdits?.size ? 'workflows.run.stepsEdit.changedNote' : 'workflows.run.frozenVersion')}</Text> : null),
        [preferredLanguage, props.stepEdits, workflowPath.length],
    );
    const presentation = React.useMemo<WorkflowDocumentPresentation>(() => ({
        editable: false,
        note: presentationNote,
        step: blockId => previousPresentations.current.get(blockId)?.slots ?? null,
    }), [presentationContext, factsByBlock, notTaken, props.inputs, props.selectedInvocationId, presentationNote]);
    const selectBlock = useEventCallback((blockId: string | null) => {
        const occurrences = blockId === null ? NO_INVOCATIONS : byBlock.get(blockId) ?? NO_INVOCATIONS;
        const invocation = resolveCurrentWorkflowAttempt(occurrences, undefined,
            (left, right) => isSameWorkflowOccurrence(props.structure.get(left.id), props.structure.get(right.id)));
        if (invocation !== undefined) selectStep(invocation.id);
    });
    return <WorkflowBlockListEditor
        draft={draft} list={ROOT_BLOCK_LIST} blocks={draft.blocks} depth={0}
        selectedBlockId={selectedBlockId} validation={validation}
        composerScope={composerScope}
        composerCustody={custody}
        onChange={ignoreDocumentEdit} onCustomize={ignoreDocumentEdit}
        onSelect={selectBlock}
        presentation={presentation} testIDPrefix={props.testIDPrefix}
        resolveActionFieldOptions={resolveActionFieldOptions}
    />;
}
