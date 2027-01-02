import * as React from 'react';
import { workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import { View } from 'react-native';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet } from 'react-native-unistyles';

import { useDestinationVisibility } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { WorkflowLifecycleStatus } from '@/components/workflows/presentation/WorkflowLifecycleStatus';
import { workflowLifecycleAwaitsDecision } from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { WorkflowAgentDetail } from '@/components/workflows/presentation/WorkflowAgentDetail';
import { useRetainedWorkflowRunDetail } from '@/components/workflows/run/useOpenedWorkflowRunDetail';
import { workflowRunStyles } from '@/components/workflows/run/workflowRunStyles';
import type { WorkflowRunInvocationHistoryRead } from '@/components/workflows/run/useWorkflowRunInvocationHistory';
import { formatWorkflowOccurrenceLabel, projectWorkflowHeldActions, projectWorkflowInvocationStructure } from '@/components/workflows/run/workflowInvocationStructure';
import { resolveWorkflowFlowScopedNodeId } from '@/components/workflows/flow/workflowFlowProjection';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { WorkflowResultContractSchema, type WorkflowDefinitionV1, type WorkflowResultContract } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowInvocationPathV1, WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { findWorkflowBlockListRef } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useStorage } from '@/sync/domains/state/storageStore';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readWorkflowRunInvocationProgress } from '@/sync/domains/workflows/workflowInvocationReads';
import { createWorkflowInvocationRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { describeWorkflowActionInputFailure, describeWorkflowStepEnding, describeWorkflowStepStop, describeWorkflowResultContractFailure, formatWorkflowProblemMessage } from '@/components/workflows/presentation/workflowProblemPresentation';
import type { WorkflowRunInvocationFact, WorkflowRunInvocations } from '@/sync/store/domains/workflowRuns';
import { useHostActivelyViewedEffect } from '@/utils/runtime/useHostActivelyViewed';
import { findLast } from '@/utils/findLast';
import { t } from '@/text';

import type { WorkflowDocumentPresentation } from './workflowDocumentPresentation';

// One projection per changed fact map, shared by all step subscriptions. A leaf
// subscribes to its own retained fact reference, not to the whole run or editor.
type StepOccurrence = Readonly<{ fact: WorkflowRunInvocationFact; path: WorkflowInvocationPathV1; pathKey: string; label: string | undefined }>;
type BlockOccurrenceProjection = Readonly<{ occurrences: readonly StepOccurrence[]; byPathKey: ReadonlyMap<string, StepOccurrence> }>;
const EMPTY_OCCURRENCES: readonly StepOccurrence[] = [];
const projections = new WeakMap<WorkflowRunInvocations['factsById'], WeakMap<WorkflowDefinitionV1, ReadonlyMap<string, BlockOccurrenceProjection>>>();

function compareDecimalDescending(left: string, right: string): number {
    let li = 0;
    while (li < left.length - 1 && left.charCodeAt(li) === 48) li += 1;
    let ri = 0;
    while (ri < right.length - 1 && right.charCodeAt(ri) === 48) ri += 1;
    const lLen = left.length - li;
    const rLen = right.length - ri;
    if (lLen !== rLen) return rLen - lLen;
    for (let i = 0; i < lLen; i += 1) {
        const diff = right.charCodeAt(ri + i) - left.charCodeAt(li + i);
        if (diff !== 0) return diff;
    }
    return 0;
}

function selectWorkflowTestStepProjection(invocations: WorkflowRunInvocations | undefined, definition: WorkflowDefinitionV1, blockId: string): BlockOccurrenceProjection | undefined {
    if (!invocations) return undefined;
    let definitions = projections.get(invocations.factsById);
    if (!definitions) { definitions = new WeakMap(); projections.set(invocations.factsById, definitions); }
    let projection = definitions.get(definition);
    if (!projection) {
        const rawByBlock = new Map<string, StepOccurrence[]>();
        const facts = projectWorkflowHeldActions(Object.values(invocations.factsById));
        const progressByInvocationId = new Map<string, NonNullable<WorkflowRunInvocationFact['opened']>['progress']>();
        for (const fact of facts) {
            if (fact.opened?.index.contentRevision === fact.contentRevision) {
                progressByInvocationId.set(fact.id, fact.opened.progress);
            }
        }
        const structure = projectWorkflowInvocationStructure({ definition, invocations: facts, progressByInvocationId });
        for (const fact of facts) {
            const entry = structure.get(fact.id);
            const id = entry?.blockId;
            // The incumbent structure owner separates child workflow namespaces
            // and never guesses an ambiguous unopened conditional row.
            if (!id || id === '$root' || entry.isFrame || !entry.invocationPath || entry.nodeId !== resolveWorkflowFlowScopedNodeId(id, [])) continue;
            const occurrences = rawByBlock.get(id) ?? [];
            occurrences.push({ fact, path: entry.invocationPath, pathKey: JSON.stringify(entry.invocationPath),
                label: formatWorkflowOccurrenceLabel(entry.occurrence, null, 'repetition') });
            rawByBlock.set(id, occurrences);
        }
        const byBlock = new Map<string, BlockOccurrenceProjection>();
        for (const [entryBlockId, occurrences] of rawByBlock) {
            occurrences.sort((left, right) => {
                const seqCmp = left.fact.sequence === right.fact.sequence ? 0 : compareDecimalDescending(left.fact.sequence, right.fact.sequence);
                return seqCmp !== 0 ? seqCmp : right.fact.id.localeCompare(left.fact.id);
            });
            const byPathKey = new Map<string, StepOccurrence>();
            const deduped: StepOccurrence[] = [];
            for (const occurrence of occurrences) {
                if (byPathKey.has(occurrence.pathKey)) continue;
                byPathKey.set(occurrence.pathKey, occurrence);
                deduped.push(occurrence);
            }
            byBlock.set(entryBlockId, { occurrences: deduped, byPathKey });
        }
        projection = byBlock;
        definitions.set(definition, projection);
    }
    return projection.get(blockId);
}

function selectWorkflowTestStepOccurrences(invocations: WorkflowRunInvocations | undefined, definition: WorkflowDefinitionV1, blockId: string): readonly StepOccurrence[] {
    return selectWorkflowTestStepProjection(invocations, definition, blockId)?.occurrences ?? EMPTY_OCCURRENCES;
}

export function selectWorkflowTestStep(invocations: WorkflowRunInvocations | undefined, definition: WorkflowDefinitionV1, blockId: string): WorkflowRunInvocationFact | null {
    return selectWorkflowTestStepOccurrences(invocations, definition, blockId)[0]?.fact ?? null;
}

/** The steps of a Run that wait for a person, each with the occurrence that asks, as one comparable text. */
function selectWaitingWorkflowSteps(invocations: WorkflowRunInvocations | undefined, definition: WorkflowDefinitionV1): string {
    if (!invocations) return '';
    // Any block's read builds the whole Run's projection.
    selectWorkflowTestStepProjection(invocations, definition, '');
    const waiting: Array<readonly [string, string, string | null]> = [];
    for (const [blockId, { occurrences }] of projections.get(invocations.factsById)?.get(definition) ?? []) {
        const asking = findLast(occurrences, ({ fact }) => workflowLifecycleAwaitsDecision(fact.lifecycle));
        if (asking) waiting.push([blockId, asking.fact.id, occurrences.length > 1 ? asking.label ?? null : null]);
    }
    return waiting.length === 0 ? '' : JSON.stringify(waiting);
}

export function useWorkflowStepOccurrences(input: Readonly<{
    runId: string | null;
    definition: WorkflowDefinitionV1 | null;
    blockId: string;
    lifetime: ServerAccountScopeLifetime | null;
}>): readonly StepOccurrence[] {
    const { runId, definition, blockId, lifetime } = input;
    const key = runId === null || lifetime === null ? null : workflowRunStoreKey(runId, lifetime.scope);
    const subscriptionScope = React.useMemo(
        () => key === null ? undefined : ({ workflowRunInvocationsByRunId: [key] as const }),
        [key],
    );
    return useStorage(state => key === null || definition === null ? EMPTY_OCCURRENCES
        : selectWorkflowTestStepOccurrences(state.workflowRunInvocationsByRunId[key], definition, blockId), subscriptionScope);
}

type StepProps = Readonly<{ runId: string; blockId: string; definition: WorkflowDefinitionV1; lifetime?: ServerAccountScopeLifetime | null }>;

/** An unopened conditional ancestor owns the private branch choice. */
function selectWorkflowTestStepRead(
    invocations: WorkflowRunInvocations | undefined,
    definition: WorkflowDefinitionV1,
    blockId: string,
    missingOccurrenceScope?: WorkflowInvocationPathV1['scope'],
): WorkflowRunInvocationFact | null {
    let current = blockId;
    let scope = missingOccurrenceScope;
    let inspect = scope === undefined;
    for (;;) {
        if (inspect) {
            const projection = selectWorkflowTestStepProjection(invocations, definition, current);
            const fact = scope === undefined ? projection?.occurrences[0]?.fact
                : projection?.byPathKey.get(JSON.stringify({ blockId: current, scope }))?.fact;
            if (fact) return fact.opened?.index.contentRevision === fact.contentRevision ? null : fact;
        }
        const list = findWorkflowBlockListRef(definition, current);
        if (!list || list.kind === 'root' || list.kind === 'alwaysAtEnd' || list.kind === 'onRunFailure') return null;
        // Exact producers already tried their own path. Only an If body can
        // disambiguate a missing row, and it must be from the same occurrence.
        inspect = scope === undefined || list.kind === 'ifThen' || list.kind === 'ifOtherwise';
        if (list.kind === 'loopBody' || list.kind === 'parallelBranch') {
            current = list.kind === 'loopBody' ? list.loopId : list.parallelId;
            scope = scope?.slice(0, -1);
        } else if (list.kind === 'groupBody' || list.kind === 'groupAlways') current = list.groupId;
        else if (list.kind === 'stepFailure') current = list.stepId;
        else current = list.ifId;
    }
}

function WorkflowTestStepState(props: StepProps): React.ReactElement | null {
    const key = workflowRunStoreKey(props.runId, props.lifetime?.scope);
    const subscriptionScope = React.useMemo(
        () => ({ workflowRunInvocationsByRunId: [key] as const }),
        [key],
    );
    const fact = useStorage(
        (state) => selectWorkflowTestStep(state.workflowRunInvocationsByRunId[key], props.definition, props.blockId),
        subscriptionScope,
    );
    if (!fact) return null;
    return <WorkflowLifecycleStatus lifecycle={fact.lifecycle} blockKind={fact.opened?.progress.blockKind}
        testID={`workflow-editor-test-${props.blockId}-status`} />;
}

/**
 * A step's latest occurrence in one Run, opened while its host is viewed: the exact on-demand content read for
 * that occurrence alone. The in-place test results, the Step I/O Output pane and a waiting step's answer read through here.
 */
export function useWorkflowStepOccurrenceRead(props: Readonly<{
    runId: string | null;
    definition: WorkflowDefinitionV1 | null;
    blockId: string;
    readAttempt: number;
    onReadFailure: (error: unknown) => void;
    invocationId?: string | undefined;
    lifetime?: ServerAccountScopeLifetime | null | undefined;
}>): WorkflowRunInvocationFact | null {
    const activeLifetime = useActiveServerAccountScopeLifetime();
    const lifetime = props.lifetime === undefined ? activeLifetime : props.lifetime;
    const visible = useDestinationVisibility();
    const { runId, definition, blockId } = props;
    const key = runId === null || lifetime === null ? null : workflowRunStoreKey(runId, lifetime.scope);
    const subscriptionScope = React.useMemo(
        () => key === null ? undefined : ({ workflowRunInvocationsByRunId: [key] as const }),
        [key],
    );
    const fact = useStorage((state) => {
        const invocations = key === null ? undefined : state.workflowRunInvocationsByRunId[key];
        if (props.invocationId !== undefined) return invocations?.factsById[props.invocationId] ?? null;
        return definition === null ? null : selectWorkflowTestStep(invocations, definition, blockId);
    }, subscriptionScope);
    const read = useStorage((state) => key === null || definition === null || props.invocationId !== undefined ? null
        : selectWorkflowTestStepRead(state.workflowRunInvocationsByRunId[key], definition, blockId), subscriptionScope);
    const requestedFact = props.invocationId === undefined ? read
        : fact && fact.opened?.index.contentRevision !== fact.contentRevision ? fact : null;
    const invocationId = requestedFact?.id;
    const contentRevision = requestedFact?.contentRevision;
    useHostActivelyViewedEffect((activelyViewed) => {
        if (runId === null || !invocationId || !lifetime || !visible || !activelyViewed) return;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        void readWorkflowRunInvocationProgress({ runId, invocationId, accountLifetime: lifetime, signal: controller.signal })
            .catch(error => { if (!controller.signal.aborted && lifetime.isCurrent()) props.onReadFailure(error); });
        return () => { controller.abort(); retirement.dispose(); };
    }, [contentRevision, invocationId, lifetime, props.onReadFailure, props.readAttempt, runId, visible]);
    return fact;
}

function WorkflowTestStepOutput(props: StepProps & Readonly<{ serverId: string | null; readAttempt: number; onReadFailure: (error: unknown) => void }>): React.ReactElement | null {
    const router = useRouter();
    const fact = useWorkflowStepOccurrenceRead(props);
    if (!fact?.opened || fact.opened.index.contentRevision !== fact.contentRevision) return null;
    const progress = fact.opened.progress;
    const output = describeWorkflowStepEnding(progress) ?? (progress.result === undefined
        ? describeWorkflowResultContractFailure(progress.reason?.code) ?? describeWorkflowActionInputFailure(progress)
            ?? (progress.reason && describeWorkflowStepStop(progress.reason, null))
        : typeof progress.result === 'string' ? progress.result : JSON.stringify(progress.result));
    // The invocation index records creation and last update, not worker CPU
    // time. Say what is measured, including admission/waiting, without inventing
    // a clock or an execution-only duration the producer does not record.
    const seconds = Math.max(0, (Date.parse(fact.updatedAt) - Date.parse(fact.createdAt)) / 1000);
    return <View style={styles.output}>
        <Text style={styles.detail} testID={`workflow-editor-test-${props.blockId}-duration`}>
            {t('workflows.testRun.recordedDuration', { seconds })}
        </Text>
        {output === undefined ? null : <WorkflowAgentDetail text={output} detailTestID={`workflow-editor-test-${props.blockId}-output`} />}
        <HappierPressable accessibilityRole="button" testID={`workflow-editor-test-${props.blockId}-open`}
            style={({ pressed }) => [workflowRunStyles.actionTarget, pressed ? workflowRunStyles.pressed : null]}
            onPress={() => router.push(createWorkflowInvocationRoute(props.runId, fact.id, props.serverId) as never)}>
            <Text style={workflowRunStyles.quietAction}>{t('workflows.run.openStepDetails')}</Text>
        </HappierPressable>
    </View>;
}

export type WorkflowRunStepOutput = Readonly<{
    state: 'none' | 'loading' | 'ready' | 'failed';
    /** The occurrence's result value; absent when it ended without one. */
    output?: JsonValue;
    /** The result contract recorded with this occurrence. */
    resultContract?: WorkflowResultContract;
    /** The result as words: text as written, a value as JSON, or the reason it ended without one. */
    text?: string;
    /** The occurrence's lifecycle from the canonical index fact. */
    lifecycle?: WorkflowRunInvocationFact['lifecycle'];
    /** Preserved typed invocation failure/stop reason from opened progress. */
    reason?: NonNullable<WorkflowRunInvocationFact['opened']>['progress']['reason'];
    actionInputFailure?: string;
    /** Preserved token/cost usage from opened progress. */
    usage?: NonNullable<WorkflowRunInvocationFact['opened']>['progress']['usage'];
    /** Recorded wall-clock seconds between invocation creation and last update. */
    durationSeconds?: number;
    startedAtMs?: number;
    /** The recorded zero-based attempt from the exact selected invocation. */
    attempt?: string;
    failure?: unknown;
    retry: () => void;
}>;

/**
 * Pure projection from one opened invocation fact to `WorkflowRunStepOutput`, preserving
 * recorded duration, token usage, attempt number, and typed failure reason.
 */
export function projectWorkflowRunStepOutput(input: Readonly<{
    runId: string | null;
    fact: WorkflowRunInvocationFact | null;
    pending: boolean;
    failure: unknown;
    retry: () => void;
}>): WorkflowRunStepOutput {
    const { runId, fact, pending, failure, retry } = input;
    if (runId === null) return { state: 'none', retry };
    const progress = fact?.opened !== undefined && fact.opened.index.contentRevision === fact.contentRevision
        ? fact.opened.progress
        : null;
    if (progress !== null) {
        const resultContract = progress.resultContract === undefined ? undefined : WorkflowResultContractSchema.safeParse(progress.resultContract);
        const actionInputFailure = describeWorkflowActionInputFailure(progress) ?? describeWorkflowStepEnding(progress);
        const text = progress.result === undefined ? progress.reason?.message
            : typeof progress.result === 'string' ? progress.result : JSON.stringify(progress.result, null, 2);
        const createdMs = fact?.createdAt ? Date.parse(fact.createdAt) : Number.NaN;
        const updatedMs = fact?.updatedAt ? Date.parse(fact.updatedAt) : Number.NaN;
        const startedAtMs = fact?.lifecycle === 'running' && Number.isFinite(createdMs) ? createdMs : undefined;
        const durationSeconds = startedAtMs === undefined && Number.isFinite(createdMs) && Number.isFinite(updatedMs)
            ? Math.max(0, (updatedMs - createdMs) / 1000)
            : undefined;
        const attempt = fact?.attempt;
        return {
            state: 'ready',
            ...(progress.result === undefined ? {} : { output: progress.result }),
            ...(resultContract?.success ? { resultContract: resultContract.data } : {}),
            ...(text === undefined ? {} : { text }),
            ...(fact?.lifecycle ? { lifecycle: fact.lifecycle } : {}),
            ...(progress.reason !== undefined ? { reason: progress.reason } : {}),
            ...(actionInputFailure === null ? {} : { actionInputFailure }),
            ...(progress.usage !== undefined ? { usage: progress.usage } : {}),
            ...(startedAtMs !== undefined ? { startedAtMs } : {}),
            ...(durationSeconds !== undefined ? { durationSeconds } : {}),
            ...(attempt !== undefined ? { attempt } : {}),
            retry,
        };
    }
    if (failure !== null) return { state: 'failed', failure, retry };
    return { state: fact !== null || pending ? 'loading' : 'none', retry };
}

/**
 * Open one occurrence's output using the editor's shared bodyless invocation history.
 */
export function useWorkflowRunStepOutput(input: Readonly<{
    runId: string | null; definition: WorkflowDefinitionV1 | null; blockId: string;
    history: WorkflowRunInvocationHistoryRead; invocationId?: string | undefined; lifetime?: ServerAccountScopeLifetime | null | undefined;
}>): WorkflowRunStepOutput {
    const { runId, history } = input;
    const fact = useWorkflowStepOccurrenceRead({ ...input, readAttempt: history.attempt, onReadFailure: history.reportFailure });
    const { failure, pending, retry } = history;
    return React.useMemo(
        () => projectWorkflowRunStepOutput({ runId, fact, pending, failure, retry }),
        [failure, fact, pending, retry, runId],
    );
}

const EMPTY_PRODUCER_PROGRESS: ReadonlyMap<string, WorkflowProgressEnvelopeV1> = new Map();
const EMPTY_PRODUCER_FACTS: ReadonlyMap<string, WorkflowRunInvocationFact> = new Map();

function completedProducerLoop(invocations: WorkflowRunInvocations, fact: WorkflowRunInvocationFact): boolean {
    const iteration = fact.parentRecordId === null ? undefined : invocations.factsById[fact.parentRecordId];
    const loop = iteration?.parentRecordId ? invocations.factsById[iteration.parentRecordId] : undefined;
    return iteration?.lifecycle === 'completed' && loop?.lifecycle === 'completed';
}

export function workflowInputProducerVersion(fact: WorkflowRunInvocationFact | undefined): string | undefined {
    if (fact?.lifecycle === 'completed' || fact?.lifecycle === 'failed') return JSON.stringify([fact.id, fact.contentRevision, fact.lifecycle]);
    return undefined;
}

/** Observe the already-loaded facts for the inspected producers, without opening their progress. */
export function useWorkflowInputProducerVersions(
    runId: string | null,
    lifetime: ServerAccountScopeLifetime | null,
    paths: ReadonlyMap<string, Readonly<{ occurrencePath: WorkflowInvocationPathV1; requireCompletedLoop?: true }>>,
): ReadonlyMap<string, string> {
    const detail = useRetainedWorkflowRunDetail(runId, lifetime);
    const definition = detail?.definition;
    const key = runId === null || lifetime === null || paths.size === 0 ? null : workflowRunStoreKey(runId, lifetime.scope);
    const subscriptionScope = React.useMemo(
        () => ({ workflowRunInvocationsByRunId: key === null ? [] : [key] }),
        [key],
    );
    const fingerprint = useStorage(state => {
        if (key === null || !definition) return '[]';
        const invocations = state.workflowRunInvocationsByRunId[key];
        if (!invocations) return '[]';
        const versions: [string, string][] = [];
        for (const [pathKey, read] of paths) {
            const fact = selectWorkflowTestStepProjection(invocations, definition, read.occurrencePath.blockId)?.byPathKey.get(pathKey)?.fact;
            if (fact && read.requireCompletedLoop && !completedProducerLoop(invocations, fact)) continue;
            const version = workflowInputProducerVersion(fact);
            if (version !== undefined) versions.push([pathKey, version]);
        }
        return JSON.stringify(versions);
    }, subscriptionScope);
    return React.useMemo(() => new Map<string, string>(JSON.parse(fingerprint)), [fingerprint]);
}

export type ReadWorkflowInputProducer = (
    path: WorkflowInvocationPathV1,
    requireCompletedLoop?: true,
) => WorkflowProgressEnvelopeV1 | undefined;

type WorkflowInputProducerRead = Readonly<{
    enabled: boolean;
    runId: string | null;
    definition: WorkflowDefinitionV1 | null;
    history?: WorkflowRunInvocationHistoryRead | undefined;
    lifetime?: ServerAccountScopeLifetime | null | undefined;
    visitProducerPaths: (read: ReadWorkflowInputProducer) => void;
}>;

/**
 * Read the exact upstream invocation bodies for Input Values through the reader shared with Output.
 * Schema mode and the bodyless canvas never open these bodies.
 */
export function useWorkflowInputProducerProgress(input: WorkflowInputProducerRead): ReadonlyMap<string, WorkflowProgressEnvelopeV1> {
    return useWorkflowInputProducerReads(input).progress;
}

/** The same read with whether the Run's steps or a body are still being opened, for a consumer that acts on an absent result. */
export function useWorkflowInputProducerReads(input: WorkflowInputProducerRead): Readonly<{
    progress: ReadonlyMap<string, WorkflowProgressEnvelopeV1>;
    factsByPath: ReadonlyMap<string, WorkflowRunInvocationFact>;
    opening: boolean;
}> {
    const activeLifetime = useActiveServerAccountScopeLifetime();
    const lifetime = input.lifetime === undefined ? activeLifetime : input.lifetime;
    const visible = useDestinationVisibility();
    const { enabled, runId, definition, visitProducerPaths } = input;
    const readAttempt = input.history?.attempt ?? 0;
    const onReadFailure = input.history?.reportFailure;
    const key = enabled && runId !== null && lifetime !== null ? workflowRunStoreKey(runId, lifetime.scope) : null;
    const subscriptionScope = React.useMemo(
        () => key === null ? undefined : ({ workflowRunInvocationsByRunId: [key] as const }),
        [key],
    );
    const invocations = useStorage(
        (state) => key === null ? undefined : state.workflowRunInvocationsByRunId[key],
        subscriptionScope,
    );
    const matched = React.useMemo(() => {
        if (!enabled || definition === null || invocations === undefined) {
            return { progress: EMPTY_PRODUCER_PROGRESS, factsByPath: EMPTY_PRODUCER_FACTS, toOpen: [] as readonly Readonly<{ id: string; contentRevision: string }>[] };
        }
        const progress = new Map<string, WorkflowProgressEnvelopeV1>();
        const factsByPath = new Map<string, WorkflowRunInvocationFact>();
        const toOpen: Array<Readonly<{ id: string; contentRevision: string }>> = [];
        const seenOpen = new Set<string>();
        // A producer can supply the index of another read. Walk the visible references again
        // when an opened body becomes available so only the selected item's body is requested.
        visitProducerPaths((path, requireCompletedLoop) => {
            const key = JSON.stringify(path);
            const opened = progress.get(key);
            if (opened !== undefined) return opened;
            const blockProjection = selectWorkflowTestStepProjection(invocations, definition, path.blockId);
            const fact = blockProjection?.byPathKey.get(key)?.fact;
            if (fact && requireCompletedLoop && !completedProducerLoop(invocations, fact)) return undefined;
            if (fact) factsByPath.set(key, fact);
            if (fact?.opened && fact.opened.index.contentRevision === fact.contentRevision) {
                progress.set(key, fact.opened.progress);
                return fact.opened.progress;
            }
            const requested = fact ?? selectWorkflowTestStepRead(invocations, definition, path.blockId, path.scope);
            if (requested && !seenOpen.has(requested.id)) {
                seenOpen.add(requested.id);
                toOpen.push({ id: requested.id, contentRevision: requested.contentRevision });
            }
            return undefined;
        });
        return { progress, factsByPath, toOpen };
    }, [definition, enabled, invocations, visitProducerPaths]);

    const openSignature = matched.toOpen.map((item) => `${item.id}:${item.contentRevision}`).join('|');
    const toOpenRef = React.useRef(matched.toOpen);
    toOpenRef.current = matched.toOpen;

    useHostActivelyViewedEffect((activelyViewed) => {
        if (!enabled || runId === null || !lifetime || !visible || !activelyViewed || toOpenRef.current.length === 0) return;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        const invocationIds = toOpenRef.current.map(item => item.id);
        void readWorkflowRunInvocationProgress({ runId, invocationIds, accountLifetime: lifetime, signal: controller.signal })
            .catch(error => { if (!controller.signal.aborted && lifetime.isCurrent()) onReadFailure?.(error); });
        return () => { controller.abort(); retirement.dispose(); };
    }, [enabled, lifetime, onReadFailure, openSignature, readAttempt, runId, visible]);

    return { progress: matched.progress, factsByPath: matched.factsByPath, opening: invocations === undefined || matched.toOpen.length > 0 };
}

/** In-place results consume the same paged Action, fact store and Home wake as Run detail. */
export function useWorkflowTestRunPresentation(input: Readonly<{
    runId: string | null; definition: WorkflowDefinitionV1 | null; editable: boolean;
    history: WorkflowRunInvocationHistoryRead; lifetime: ServerAccountScopeLifetime | null;
    /** How a step that waits for a person is answered under its phone card (lab `edge-waiting` on a phone). */
    renderAnswer?: ((invocationId: string, itemLabel: string | undefined) => React.ReactNode) | undefined;
}>): WorkflowDocumentPresentation {
    const { lifetime, runId, definition, renderAnswer } = input;
    const key = runId === null || definition === null || renderAnswer === undefined ? null : workflowRunStoreKey(runId, lifetime?.scope);
    const subscriptionScope = React.useMemo(() => key === null ? undefined : ({ workflowRunInvocationsByRunId: [key] as const }), [key]);
    const waitingSteps = useStorage(state => key === null || definition === null ? ''
        : selectWaitingWorkflowSteps(state.workflowRunInvocationsByRunId[key], definition), subscriptionScope);
    const waiting = React.useMemo(() => new Map((waitingSteps === '' ? [] : JSON.parse(waitingSteps) as Array<[string, string, string | null]>)
        .map(([blockId, invocationId, item]) => [blockId, { invocationId, item: item ?? undefined }] as const)), [waitingSteps]);
    const { attempt: refresh, pending, failure, retry, reportFailure: setFailure } = input.history;

    return React.useMemo(() => ({
        editable: input.editable,
        ...(input.runId === null || input.definition === null ? {} : {
            note: <View style={styles.output}>
                <Text style={styles.detail}>{t('workflows.testRun.resultsNotice')}</Text>
                {failure !== null ? <SurfaceStateCard kind="error" size="line" title={formatWorkflowProblemMessage(failure)}
                    action={{ label: t('common.retry'), onPress: retry }} />
                    : pending ? <SurfaceStateCard kind="loading" size="line" title={t('workflows.testRun.loading')} /> : null}
            </View>,
            step: (blockId: string) => {
                const state = <WorkflowTestStepState runId={input.runId!} definition={input.definition!} blockId={blockId} lifetime={lifetime} />;
                const asks = waiting.get(blockId);
                return {
                state,
                ...(asks === undefined || renderAnswer === undefined ? {} : { cardFoot: <>{state}{renderAnswer(asks.invocationId, asks.item)}</> }),
                footer: <WorkflowTestStepOutput runId={input.runId!} definition={input.definition!} blockId={blockId} serverId={lifetime?.scope.serverId ?? null}
                    readAttempt={refresh} onReadFailure={setFailure} lifetime={lifetime} />,
                };
            },
        }),
    }), [failure, input.editable, input.runId, input.definition, lifetime, pending, refresh, renderAnswer, retry, setFailure, waiting]);
}

const styles = StyleSheet.create((theme) => ({
    output: { gap: theme.space.s8, flex: 1, minWidth: 0 },
    detail: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
}));
