import {
    createWorkflowRunUsageAccumulatorV1,
    isTerminalWorkflowInvocationLifecycleV1,
    type WorkflowContainerClosingV1,
    type WorkflowInvocationLifecycleV1,
    type WorkflowProgressEnvelopeV1,
    type WorkflowRunInvocationIndexV1,
    type WorkflowRunSummaryV1,
    type WorkflowUsageV1,
} from '@happier-dev/protocol/workflows/workflowProgressV1';
import {
    WorkflowGoalVerdictV1Schema,
    type WorkflowGoalConditionVerdictV1,
    type WorkflowGoalVerdictV1,
} from '@happier-dev/protocol/workflows/workflowGoalConditionsV1';
import { readWorkflowExperimentKeepDecisionV1, WorkflowExperimentConfirmationStatusV1Schema } from '@happier-dev/protocol/workflows/workflowExperimentV1';
import { WorkflowRevisionAddressedReadingV1Schema, type WorkflowAddressedReadingV1, type WorkflowRevisionAddressedReadingV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';
import type { ExperimentVisitorRecord } from './experimentVisitorRecord';
import { readExperimentVisitorRows, type ExperimentVisitorStop, type ExperimentVisitorWait } from './experimentVisitorRows';
import { compareInvocationOrder } from '@/sync/store/domains/workflowRuns';

type ExperimentBest = ExperimentReading['source']['invocation'];
type ExperimentLoop = 'trials' | 'compare-trials';
type ExperimentStepName = 'what-counts-now' | 'build' | 'measure' | 'evaluate' | 'ask-me';
type ExperimentState = 'queued' | 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled' | 'skipped' | 'outcome_uncertain';

export type ExperimentInvocation = Readonly<{
    index: WorkflowRunInvocationIndexV1;
    progress?: WorkflowProgressEnvelopeV1;
}>;

export type ExperimentReading = WorkflowRevisionAddressedReadingV1;

export type ExperimentConditionAnswer = Readonly<{
    id: string;
    address: ExperimentBest;
    result: WorkflowGoalConditionVerdictV1;
}>;

export type ExperimentStep = Readonly<{
    address: ExperimentBest;
    lifecycle: WorkflowInvocationLifecycleV1;
    input?: WorkflowProgressEnvelopeV1['input'];
    result?: WorkflowProgressEnvelopeV1['result'];
    reading?: ExperimentReading;
    reason?: WorkflowProgressEnvelopeV1['reason'];
    workspace?: WorkflowProgressEnvelopeV1['workspace'];
    execution?: WorkflowProgressEnvelopeV1['execution'];
    usage?: WorkflowUsageV1;
}>;

export type ExperimentAttempt = Readonly<{
    scope: Readonly<{ blockId: ExperimentLoop; index: number }>;
    state: ExperimentState;
    rule?: ExperimentStep;
    build?: ExperimentStep;
    measurement?: ExperimentStep;
    evaluation?: ExperimentStep;
    /** The settled try waits for the person, or was answered; an answer names the revision it read. */
    question?: ExperimentStep & Readonly<{ contentRevision: WorkflowRunInvocationIndexV1['contentRevision'] }>;
    readings: readonly ExperimentReading[];
    revision?: string;
    name?: string;
    conditions: readonly ExperimentConditionAnswer[];
    verdict?: WorkflowGoalVerdictV1;
    reason?: WorkflowProgressEnvelopeV1['reason'];
    usage?: WorkflowUsageV1;
    /** Coverage of the opened trial rows. Unknown dimensions are omitted from usage. */
    usageCoverage: 'partial' | 'complete';
}>;

export type ExperimentEndReason = WorkflowContainerClosingV1
    | NonNullable<WorkflowProgressEnvelopeV1['reason']>;

export type ExperimentConfirmation = ExperimentStep & Readonly<{
    status: 'held' | 'did_not_hold' | 'not_known';
    measurementSource?: 'independent' | 'agreed';
    /** The revision the evaluator tried to confirm. Fresh readings identify their own revision. */
    revision?: string;
    chosen?: ExperimentReading;
    reading?: ExperimentReading;
    chosenReadings: readonly ExperimentReading[];
    readings: readonly ExperimentReading[];
}>;

export type ExperimentRun = Readonly<{
    mode: 'improve' | 'compare';
    runId: string;
    state: WorkflowRunSummaryV1['state'];
    machineId: WorkflowRunSummaryV1['machineId'];
    /** The step that admitted what counts, before anything was measured. */
    rule?: ExperimentStep;
    /** When its tries began: the time for new ones counts from here. */
    triesBeganAtMs?: number;
    baseline?: ExperimentStep;
    baselineReadings: readonly ExperimentReading[];
    retainedBaseline?: Readonly<{ step: ExperimentStep; readings: readonly ExperimentReading[]; confirmationStatus?: ExperimentConfirmation['status'] }>;
    attempts: readonly ExperimentAttempt[];
    keptVersion: { status: 'pending' } | { status: 'kept'; revision: string; confirmationStatus?: ExperimentConfirmation['status'] } | { status: 'none' };
    best?: ExperimentBest;
    confirmation?: ExperimentConfirmation;
    endReason?: ExperimentEndReason;
    /** The step that gave this reason, where it is known. */
    endBlockId?: string;
    /** What it records about visitors, when the answer comes from them. */
    visitors?: ExperimentVisitorRecord;
    /** Where the question about them waits for its answer. */
    visitorAnswer?: ExperimentVisitorWait;
}>;

const attemptStates = {
    pending: 'queued',
    waiting_for_capacity: 'queued',
    admitting: 'running',
    running: 'running',
    waiting_for_approval: 'waiting',
    needs_attention: 'waiting',
    waiting_for_review: 'waiting',
    completed: 'completed',
    failed: 'failed',
    skipped: 'skipped',
    cancel_requested: 'running',
    cancelled: 'cancelled',
    outcome_uncertain: 'outcome_uncertain',
} satisfies Record<Exclude<WorkflowInvocationLifecycleV1, 'superseded'>, ExperimentState>;

type CurrentInvocation = Readonly<{
    index: WorkflowRunInvocationIndexV1 & { lifecycle: keyof typeof attemptStates };
    progress: WorkflowProgressEnvelopeV1;
}>;

type AttemptRows = {
    scope: ExperimentAttempt['scope'];
    frame?: CurrentInvocation;
    steps: Partial<Record<ExperimentStepName, CurrentInvocation>>;
    rows: CurrentInvocation[];
    latest: CurrentInvocation;
};

function isLoop(blockId: string): blockId is ExperimentLoop {
    return blockId === 'trials' || blockId === 'compare-trials';
}

function isStep(blockId: string): blockId is ExperimentStepName {
    return blockId === 'what-counts-now' || blockId === 'build' || blockId === 'measure' || blockId === 'evaluate' || blockId === 'ask-me';
}

function invocationAddress({ runId, id, attempt }: WorkflowRunInvocationIndexV1): ExperimentBest {
    return { runId, invocationRecordId: id, invocationAttempt: attempt };
}

function isWorkspaceReading(reading: WorkflowAddressedReadingV1): reading is ExperimentReading {
    return !('kind' in reading.source);
}

function reportedReading(row: CurrentInvocation): ExperimentReading | undefined {
    const reading = row.progress.reading;
    return isTerminalWorkflowInvocationLifecycleV1(row.index.lifecycle) && reading && isWorkspaceReading(reading) ? reading : undefined;
}

function readStep(row: CurrentInvocation | undefined): ExperimentStep | undefined {
    if (!row) return undefined;
    const { index, progress } = row;
    return {
        address: invocationAddress(index),
        lifecycle: index.lifecycle,
        // An Action keeps what it was given with its execution; a step keeps it on the row.
        input: progress.input ?? (progress.execution?.kind === 'action' ? progress.execution.input : undefined),
        ...(index.lifecycle === 'completed' ? { result: progress.result } : {}),
        reading: reportedReading(row),
        reason: progress.reason,
        workspace: progress.workspace,
        execution: progress.execution,
        usage: progress.usage,
    };
}

function jsonObject(value: unknown): Readonly<Record<string, unknown>> | undefined {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
        ? value as Readonly<Record<string, unknown>> : undefined;
}

function settledResult(row: CurrentInvocation | undefined) {
    return row?.index.lifecycle === 'completed' ? jsonObject(row.progress.result) : undefined;
}

function readVerdict(evaluation: CurrentInvocation, readings: readonly ExperimentReading[]) {
    const result = settledResult(evaluation);
    const candidates = jsonObject(result?.comparison)?.candidates;
    if (!Array.isArray(candidates)) return undefined;
    const ids = new Set(readings.map((item) => item.source.invocation.invocationRecordId));
    const candidate = candidates.find((item) => {
        const id = jsonObject(item)?.id;
        return typeof id === 'string' && ids.has(id);
    }) ?? (readings.length === 0 && candidates.length === 1 ? candidates[0] : undefined);
    return WorkflowGoalVerdictV1Schema.safeParse(jsonObject(candidate)?.absolute).data;
}

function readReadingList(value: unknown): readonly ExperimentReading[] | undefined {
    if (!Array.isArray(value)) return undefined;
    return value.flatMap((item) => {
        const reading = WorkflowRevisionAddressedReadingV1Schema.safeParse(item).data;
        return reading ? [reading] : [];
    });
}

function readComparedVersions(row: CurrentInvocation | undefined) {
    const result = settledResult(row);
    const byIndex = new Map<number, Readonly<{
        revision?: string;
        name?: string;
        readings: readonly ExperimentReading[];
        verdict?: WorkflowGoalVerdictV1;
    }>>();
    if (result?.mode !== 'compare' || !Array.isArray(result.candidates)) return byIndex;
    for (const item of result.candidates) {
        const candidate = jsonObject(item);
        if (!candidate || typeof candidate.index !== 'number') continue;
        byIndex.set(candidate.index, {
            revision: typeof candidate.revision === 'string' ? candidate.revision : undefined,
            name: typeof candidate.name === 'string' ? candidate.name : undefined,
            readings: readReadingList(candidate.readings) ?? [],
            verdict: WorkflowGoalVerdictV1Schema.safeParse(jsonObject(candidate.verdict)?.absolute).data,
        });
    }
    return byIndex;
}

function addSettledReadings(opened: readonly ExperimentReading[], settled: readonly ExperimentReading[]) {
    const key = ({ source: { invocation } }: ExperimentReading) =>
        JSON.stringify([invocation.runId, invocation.invocationRecordId, invocation.invocationAttempt]);
    const readings = new Map(opened.map((item) => [key(item), item]));
    for (const item of settled) {
        const address = key(item);
        if (!readings.has(address)) readings.set(address, item);
    }
    return [...readings.values()];
}

function readConfirmation(row: CurrentInvocation | undefined, rows: CurrentInvocation[]): ExperimentConfirmation | undefined {
    const opened = orderedReports(rows);
    const firstReport = !row && opened.length > 0 ? rows.find((candidate) => reportedReading(candidate)) : undefined;
    const step = readStep(row) ?? (firstReport && {
        address: invocationAddress(firstReport.index),
        lifecycle: firstReport.index.lifecycle,
    });
    if (!step) return undefined;
    const result = settledResult(row);
    const status = WorkflowExperimentConfirmationStatusV1Schema.safeParse(result?.status).data ?? 'not_known';
    const measurementSource = result?.measurementSource;
    const chosen = WorkflowRevisionAddressedReadingV1Schema.safeParse(result?.chosen).data;
    const reading = WorkflowRevisionAddressedReadingV1Schema.safeParse(result?.reading).data;
    const chosenReadings = readReadingList(result?.chosenReadings) ?? (chosen ? [chosen] : []);
    const revision = chosen?.source.revision ?? chosenReadings[0]?.source.revision;
    return {
        ...step,
        status,
        measurementSource: measurementSource === 'independent' || measurementSource === 'agreed' ? measurementSource : undefined,
        chosen,
        reading: reading ?? opened[0],
        ...(revision === undefined ? {} : { revision }),
        chosenReadings,
        readings: readReadingList(result?.readings) ?? (opened.length ? opened : reading ? [reading] : []),
    };
}

function newest(current: CurrentInvocation | undefined, row: CurrentInvocation): CurrentInvocation {
    return current && compareInvocationOrder(current.index, row.index) > 0 ? current : row;
}

function orderedReports(rows: CurrentInvocation[]) {
    rows.sort((left, right) => compareInvocationOrder(left.index, right.index));
    return rows.flatMap((row) => {
        const reading = reportedReading(row);
        return reading ? [reading] : [];
    });
}

function hasCompleteUsage(frame: CurrentInvocation | undefined, rows: readonly CurrentInvocation[]): boolean {
    if (!frame) return false;
    const childCounts = new Map<string, number>();
    for (const { index } of rows) {
        const parent = index.parentRecordId;
        if (parent) childCounts.set(parent, (childCounts.get(parent) ?? 0) + 1);
    }
    return [frame, ...rows].every(({ index, progress }) => {
        const { container } = progress;
        if (!container) return progress.blockKind === 'step';
        if (!isTerminalWorkflowInvocationLifecycleV1(index.lifecycle)) return false;
        const expected = container.kind === 'body' ? container.nextBlockOrdinal
            : container.kind === 'loop' ? container.nextMemberIndex : undefined;
        return expected === String(childCounts.get(index.id) ?? 0);
    });
}

/** Project only opened facts from the same authorized Workflow occurrence. */
export function projectExperimentRun(run: WorkflowRunSummaryV1, invocations: readonly ExperimentInvocation[], stop?: ExperimentVisitorStop): ExperimentRun {
    let rule: CurrentInvocation | undefined;
    let baseline: CurrentInvocation | undefined;
    let readBaseline: CurrentInvocation | undefined;
    let confirmation: CurrentInvocation | undefined;
    let finalResult: CurrentInvocation | undefined;
    let root: CurrentInvocation | undefined;
    let loop: CurrentInvocation | undefined;
    let compareEvaluation: CurrentInvocation | undefined;
    let mode: ExperimentRun['mode'] = 'improve';
    const baselineRows: CurrentInvocation[] = [];
    const retainedRows: CurrentInvocation[] = [];
    const confirmationRows: CurrentInvocation[] = [];
    const currentRows: CurrentInvocation[] = [];
    const byScope = new Map<string, AttemptRows>();

    for (const { index, progress } of invocations) {
        const { lifecycle } = index;
        if (!progress || index.runId !== run.id || lifecycle === 'superseded') continue;
        const row = { index: { ...index, lifecycle }, progress };
        const { blockId, scope } = progress.invocationPath;
        currentRows.push(row);
        // One starter holds both ways: the steps of the other way are recorded as skipped and say nothing about this Run.
        if (scope.length === 0 && lifecycle === 'skipped' && blockId !== '$root') continue;
        if (scope.length === 0) {
            if (blockId === 'baseline') {
                baseline = newest(baseline, row);
                baselineRows.push(row);
            }
            if (blockId === 'baseline-rule' || blockId === 'compare-rule') rule = newest(rule, row);
            if (blockId === 'read-baseline') readBaseline = newest(readBaseline, row);
            if (blockId === 'confirm') confirmation = newest(confirmation, row);
            if (blockId === 'experiment-result') finalResult = newest(finalResult, row);
            if (blockId === 'confirm-measure') confirmationRows.push(row);
            if (blockId === '$root') root = newest(root, row);
            if (isLoop(blockId)) loop = newest(loop, row);
            if (blockId === 'evaluate-compared') compareEvaluation = newest(compareEvaluation, row);
            if (blockId === 'compare-trials' || blockId === 'evaluate-compared') mode = 'compare';
            continue;
        }
        const coordinate = scope[0];
        if (coordinate?.kind !== 'iteration') continue;
        if (coordinate.blockId === 'baseline-repeats' && blockId === 'baseline') baselineRows.push(row);
        if (coordinate.blockId === 'retained-repeats' && blockId === 'retained') retainedRows.push(row);
        if (coordinate.blockId === 'confirmation-repeats') confirmationRows.push(row);
        if (!isLoop(coordinate.blockId)) continue;
        if (coordinate.blockId === 'compare-trials') mode = 'compare';

        const key = `${coordinate.blockId}:${coordinate.index}`;
        let attempt = byScope.get(key);
        if (!attempt) {
            attempt = { scope: { blockId: coordinate.blockId, index: coordinate.index }, steps: {}, rows: [], latest: row };
            byScope.set(key, attempt);
        }
        if (scope.length === 1 && blockId === coordinate.blockId && progress.frame?.ownerBlockId === blockId) {
            attempt.frame = newest(attempt.frame, row);
        } else {
            attempt.rows.push(row);
            if (scope.length === 1 && isStep(blockId)) attempt.steps[blockId] = newest(attempt.steps[blockId], row);
        }
        attempt.latest = newest(attempt.latest, row);
    }

    const comparedVersions = readComparedVersions(compareEvaluation);
    if (compareEvaluation) {
        for (const index of comparedVersions.keys()) {
            const key = `compare-trials:${index}`;
            if (!byScope.has(key)) {
                byScope.set(key, { scope: { blockId: 'compare-trials', index }, steps: {}, rows: [], latest: compareEvaluation });
            }
        }
    }
    const attempts: ExperimentAttempt[] = [];
    for (const { scope, frame, steps, rows, latest } of byScope.values()) {
        const evaluation = steps.evaluate ?? (scope.blockId === 'compare-trials' ? compareEvaluation : undefined);

        const openedReadings = orderedReports(rows);
        const compared = scope.blockId === 'compare-trials' ? comparedVersions.get(scope.index) : undefined;
        const readings = compared ? addSettledReadings(openedReadings, compared.readings) : openedReadings;
        const verdict = steps.evaluate ? readVerdict(steps.evaluate, readings) : compared?.verdict;
        const asked = steps['ask-me'];
        const question = readStep(asked);
        const usage = createWorkflowRunUsageAccumulatorV1();
        for (const row of rows) usage.add(row.progress);
        const settlement = frame?.index.lifecycle === 'running' && attemptStates[latest.index.lifecycle] === 'waiting'
            ? latest : frame ?? latest;
        attempts.push({
            scope,
            state: attemptStates[settlement.index.lifecycle],
            rule: readStep(steps['what-counts-now']),
            build: readStep(steps.build),
            measurement: readStep(steps.measure ?? rows.find(({ progress: { invocationPath: { blockId } } }) => blockId === 'measure' || blockId === 'compare-measure')),
            evaluation: readStep(evaluation),
            ...(asked && question && asked.index.lifecycle !== 'skipped' ? { question: { ...question, contentRevision: asked.index.contentRevision } } : {}),
            readings,
            revision: compared?.revision ?? readings[0]?.source.revision,
            name: compared?.name,
            conditions: verdict && evaluation ? verdict.conditions.map((result) => ({
                id: result.conditionId, address: invocationAddress(evaluation.index), result,
            })) : [],
            verdict,
            reason: settlement.progress.reason,
            usage: usage.read(),
            usageCoverage: hasCompleteUsage(frame, rows) ? 'complete' : 'partial',
        });
    }
    attempts.sort((left, right) => left.scope.blockId.localeCompare(right.scope.blockId) || left.scope.index - right.scope.index);

    const baselineReadings = baselineRows.length > 0 ? orderedReports(baselineRows)
        : comparedVersions.get(0)?.readings ?? [];
    const decision = readWorkflowExperimentKeepDecisionV1(settledResult(finalResult), settledResult(confirmation));
    const retained = readStep(retainedRows.find(row => row.index.lifecycle === 'failed') ?? retainedRows[0]);
    const starting = jsonObject(settledResult(readBaseline)?.starting);
    const previousConfirmation = WorkflowExperimentConfirmationStatusV1Schema.safeParse(jsonObject(starting?.incumbent)?.confirmationStatus).data;
    return {
        mode,
        runId: run.id,
        machineId: run.machineId,
        state: run.state,
        rule: readStep(rule),
        ...(loop?.progress.invocationPath.blockId === 'trials' ? { triesBeganAtMs: Date.parse(loop.index.createdAt) } : {}),
        baseline: readStep(baseline ?? baselineRows[0]),
        baselineReadings,
        ...(retained ? { retainedBaseline: { step: retained, readings: orderedReports(retainedRows),
            ...(previousConfirmation === undefined ? {} : { confirmationStatus: previousConfirmation }) } } : {}),
        attempts,
        keptVersion: decision?.status === 'kept'
            ? { status: 'kept', revision: decision.revision,
                ...(decision.confirmationStatus === undefined ? {} : { confirmationStatus: decision.confirmationStatus }) }
            : (decision ?? { status: 'pending' }),
        best: decision?.status === 'kept' ? decision.invocation : undefined,
        confirmation: readConfirmation(confirmation, confirmationRows),
        endReason: root?.progress.reason ?? loop?.progress.container?.closing
            ?? (run.errorCode ? { code: run.errorCode } : undefined),
        ...readExperimentVisitorRows(run, currentRows, stop),
    };
}
