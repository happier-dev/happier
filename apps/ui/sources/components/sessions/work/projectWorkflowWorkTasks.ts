import { savedWorkTaskIdV1 } from '@happier-dev/protocol/todos/todoPlanSaveV1';
import { projectWorkerTaskReturnV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import type { WorkflowInvocationLifecycleV1, WorkflowInvocationPathV1, WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { readWorkflowReturnedResultTextV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import { readPlanSharedWorkflowPieces } from '@/components/sessions/plans/planSharedWorkflow';
import { isTerminalWorkflowRunState } from '@/components/work/status/resolveWorkStatusTone';
import { listWorkflowFlowNotTakenNodeIds, listWorkflowFlowUnreachedNodeIds, type WorkflowFlowNode } from '@/components/workflows/flow/workflowFlowProjection';
import type { readSessionManagedWorkflowRunFlow } from '@/components/workflows/run/useContextManagedWorkflowRuns';
import { projectWorkflowItemInvocationEvidence, type WorkflowInvocationOpenedEvidence } from '@/components/workflows/run/workflowInvocationStructure';

import { readWorkPieceKey } from './workPieces';
import type { WorkTaskSavePart, WorkTaskSaveRun } from './workTasksToSave';

type ReadFlow = Awaited<ReturnType<typeof readSessionManagedWorkflowRunFlow>>;
type Scope = WorkflowInvocationPathV1['scope'];
type SavedState = Pick<WorkTaskSavePart, 'group' | 'work' | 'endedAttempt'>;
type WorkflowWorkActivity = 'waiting' | 'working' | 'needs_you' | 'failed' | 'returned';
type WorkflowWorkObservation = { taskId: string; state: WorkflowWorkActivity };
const WAITING: SavedState = { group: 'waiting' };

function readWorkActivity(opened: WorkflowInvocationOpenedEvidence | undefined, saved: SavedState): WorkflowWorkActivity {
    if (saved.work?.state === 'returned') return 'returned';
    if (opened?.index.lifecycle === 'failed') return 'failed';
    if (saved.group === 'needs_you' || saved.group === 'working') return saved.group;
    return 'waiting';
}

function isWorkflowWorkReturned(lifecycle: WorkflowInvocationLifecycleV1, progress: WorkflowProgressEnvelopeV1): boolean {
    return lifecycle === 'completed' || (lifecycle === 'waiting_for_review' && progress.result !== undefined);
}

function readSavedState(opened: WorkflowInvocationOpenedEvidence | undefined, sessionId: string, runId: string, upcoming: SavedState): SavedState {
    if (!opened) return upcoming;
    const { index, progress } = opened;
    const worker = projectWorkflowItemInvocationEvidence(index, opened, true)?.workerRef;
    const attempt = worker?.kind === 'session' ? { sessionId: worker.sessionId } : { sessionId, runId: worker?.runId ?? runId };
    if (isWorkflowWorkReturned(index.lifecycle, progress)) {
        const result = readWorkflowReturnedResultTextV1(progress.result) ?? JSON.stringify(progress.result);
        return { group: 'ready_for_review', work: { state: 'returned', attempt, ...projectWorkerTaskReturnV1({ result }) } };
    }
    switch (index.lifecycle) {
        case 'skipped':
            return upcoming;
        case 'pending':
        case 'waiting_for_capacity':
            if (!worker) return upcoming;
            break;
        case 'failed':
        case 'cancelled':
            return { group: 'waiting', endedAttempt: attempt };
        case 'waiting_for_approval':
        case 'needs_attention':
            return { group: 'needs_you', work: { state: 'working', attempt } };
    }
    return { group: 'working', work: { state: 'working', attempt } };
}

/** Turn the mini-map's authored order and correlated states into one Task graph. */
export function projectWorkflowWorkTasks({ runId }: WorkTaskSaveRun, sessionId: string, flow: ReadFlow): readonly WorkTaskSavePart[] {
    return projectWorkflowTaskParts(runId, sessionId, flow, 'save');
}

/** Only an authored Task address with no recorded return can be given back. */
export function projectWorkflowUndoneTaskIds(runId: string, sessionId: string, flow: ReadFlow): string[] {
    const undone = projectWorkflowTaskParts(runId, sessionId, flow, 'release');
    for (const piece of projectPlanWorkflowWorkTasks(runId, sessionId, flow)) {
        if (piece.work?.state !== 'returned') undone.push(piece.taskId);
    }
    return undone;
}

export function projectPlanWorkflowWorkTasks(runId: string, sessionId: string, flow: ReadFlow) {
    if (!flow.definition) return [];
    const latestByPath = readLatestWorkflowWorkByPath(runId, flow.evidence.values());
    const byIteration = new Map<string, WorkflowInvocationOpenedEvidence[]>();
    for (const opened of latestByPath.values()) {
        const iteration = opened.progress.invocationPath.scope[0];
        if (iteration?.kind !== 'iteration') continue;
        const key = readWorkPieceKey({ kind: 'workflow_item', runId, path: { blockId: iteration.blockId, scope: [iteration] } });
        const steps = byIteration.get(key) ?? [];
        steps.push(opened);
        byIteration.set(key, steps);
    }
    const attempt = { sessionId, runId };
    return readPlanSharedWorkflowPieces(flow.definition, flow.acceptedInputs).map(({ taskId, path }) => {
        const key = readWorkPieceKey({ kind: 'workflow_item', runId, path });
        const iteration = latestByPath.get(key);
        const steps = byIteration.get(key) ?? [];
        const observed = readSavedState(iteration, sessionId, runId, WAITING);
        if (observed.work?.state === 'returned') {
            const finished = steps.filter(({ index, progress }) => index.lifecycle === 'completed' && progress.result !== undefined)
                .reduce<WorkflowInvocationOpenedEvidence | undefined>((latest, step) =>
                    !latest || BigInt(step.index.sequence) > BigInt(latest.index.sequence) ? step : latest, undefined);
            const work = iteration?.progress.result === undefined && finished
                ? readSavedState(finished, sessionId, runId, WAITING).work : observed.work;
            return { taskId, state: 'returned' as const, work: work?.state === 'returned' ? { ...work, attempt } : undefined };
        }
        const current = steps.filter(step => step !== iteration).map(step =>
            readWorkActivity(step, readSavedState(step, sessionId, runId, WAITING)));
        const state = readWorkActivity(iteration, observed);
        if (state === 'failed' || state === 'needs_you') return { taskId, state };
        if (current.includes('needs_you')) return { taskId, state: 'needs_you' as const };
        const dispatched = current.some(status => status !== 'waiting');
        return { taskId, state: dispatched ? 'working' as const : 'waiting' as const };
    });
}

export function projectWorkflowWorkActivity(runId: string, sessionId: string, flow: ReadFlow): WorkflowWorkObservation[] {
    return projectWorkflowTaskParts(runId, sessionId, flow, 'observe');
}

function projectWorkflowTaskParts(runId: string, sessionId: string, flow: ReadFlow, purpose: 'observe'): WorkflowWorkObservation[];
function projectWorkflowTaskParts(runId: string, sessionId: string, flow: ReadFlow, purpose: 'save'): WorkTaskSavePart[];
function projectWorkflowTaskParts(runId: string, sessionId: string, flow: ReadFlow, purpose: 'release'): string[];
function projectWorkflowTaskParts(runId: string, sessionId: string, flow: ReadFlow, purpose: 'save' | 'release' | 'observe') {
    const { projection, runState, runStates, evidence } = flow;
    const notTaken = listWorkflowFlowNotTakenNodeIds(projection, runStates, { runSucceeded: runState === 'succeeded' });
    // The parent Run can still dispatch a step before it has a worker of its own.
    const upcoming: SavedState = isTerminalWorkflowRunState(runState)
        ? { group: 'can_start' }
        : { group: 'waiting', work: { state: 'working', attempt: { sessionId, runId } } };
    const unreached = listWorkflowFlowUnreachedNodeIds(projection, runStates);
    const parts: WorkTaskSavePart[] = [];
    const observations: WorkflowWorkObservation[] = [];
    const undoneTaskIds: string[] = [];
    const latestByPath = readLatestWorkflowWorkByPath(runId, evidence.values());

    function saveList(nodeIds: readonly string[], prerequisites: readonly string[], scope: Scope): readonly string[] {
        let tails = prerequisites;
        for (const id of nodeIds) {
            const node = projection.nodesById.get(id);
            if (!node || notTaken.has(id)) continue;
            tails = saveNode(node, tails, scope);
            if (node.endsRun) break;
        }
        return tails;
    }

    function saveNode(node: WorkflowFlowNode, prerequisites: readonly string[], scope: Scope): readonly string[] {
        switch (node.kind) {
            case 'parallel': {
                const tails = node.childNodeIds.flatMap(id => {
                    const branch = projection.nodesById.get(id);
                    return branch ? saveList(branch.childNodeIds, prerequisites, [
                        ...scope, { kind: 'branch', blockId: node.blockId, branchId: branch.blockId },
                    ]) : [];
                });
                return tails.length ? [...new Set(tails)] : prerequisites;
            }
            case 'onRunFailure':
                if (unreached.has(node.nodeId)) return prerequisites;
                // A failure handler the Run took also precedes its final cleanup.
                return saveList(node.childNodeIds, prerequisites, scope);
            case 'group':
            case 'groupAlways':
            case 'alwaysAtEnd':
                return saveList(node.childNodeIds, prerequisites, scope);
        }

        // A loop or branch choice stays one authored part as its runtime children materialize.
        // Never key it or any authored step by its current physical attempt.
        const key = readWorkPieceKey({ kind: 'workflow_item', runId, path: { blockId: node.blockId, scope } });
        const latest = latestByPath.get(key);
        if (purpose === 'release') {
            if (!latest || !isWorkflowWorkReturned(latest.index.lifecycle, latest.progress)) {
                undoneTaskIds.push(savedWorkTaskIdV1(sessionId, key));
            }
        } else if (purpose === 'observe') {
            observations.push({ taskId: savedWorkTaskIdV1(sessionId, key),
                state: readWorkActivity(latest, readSavedState(latest, sessionId, runId, WAITING)) });
        } else {
            if (latest?.index.lifecycle === 'skipped') return prerequisites;
            parts.push({
                key, title: node.label, ...(prerequisites.length ? { blockedBy: [...prerequisites] } : {}),
                ...readSavedState(latest, sessionId, runId, upcoming),
            });
        }
        for (const id of node.childNodeIds) {
            const handler = projection.nodesById.get(id);
            if (handler?.kind === 'stepFailure' && !unreached.has(id)) saveList(handler.childNodeIds, prerequisites, scope);
        }
        return [key];
    }

    saveList(projection.rootNodeIds, [], []);
    if (purpose === 'observe') return observations;
    return purpose === 'save' ? parts : undoneTaskIds;
}

/** A physical retry or repetition cannot become a second authored Task. */
function readLatestWorkflowWorkByPath(runId: string, evidence: Iterable<WorkflowInvocationOpenedEvidence>) {
    const latest = new Map<string, WorkflowInvocationOpenedEvidence>();
    for (const opened of evidence) {
        if (opened.index.lifecycle === 'superseded') continue;
        const key = readWorkPieceKey({ kind: 'workflow_item', runId, path: opened.progress.invocationPath });
        const previous = latest.get(key);
        if (!previous || BigInt(opened.index.sequence) > BigInt(previous.index.sequence)) latest.set(key, opened);
    }
    return latest;
}
