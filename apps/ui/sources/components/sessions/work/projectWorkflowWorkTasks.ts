import { projectWorkerTaskReturnV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import type { WorkflowInvocationPathV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { readWorkflowReturnedResultTextV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import { isTerminalWorkflowRunState } from '@/components/work/status/resolveWorkStatusTone';
import { listWorkflowFlowNotTakenNodeIds, listWorkflowFlowUnreachedNodeIds, type WorkflowFlowNode } from '@/components/workflows/flow/workflowFlowProjection';
import type { readSessionManagedWorkflowRunFlow } from '@/components/workflows/run/useContextManagedWorkflowRuns';
import { projectWorkflowItemInvocationEvidence, type WorkflowInvocationOpenedEvidence } from '@/components/workflows/run/workflowInvocationStructure';

import { readWorkPieceKey } from './workPieces';
import type { WorkTaskSavePart, WorkTaskSaveRun } from './workTasksToSave';

type ReadFlow = Awaited<ReturnType<typeof readSessionManagedWorkflowRunFlow>>;
type Scope = WorkflowInvocationPathV1['scope'];
type SavedState = Pick<WorkTaskSavePart, 'group' | 'work' | 'endedAttempt'>;

function readSavedState(opened: WorkflowInvocationOpenedEvidence | undefined, sessionId: string, runId: string, upcoming: SavedState): SavedState {
    if (!opened) return upcoming;
    const { index, progress } = opened;
    const worker = projectWorkflowItemInvocationEvidence(index, opened, true)?.workerRef;
    const attempt = worker?.kind === 'session' ? { sessionId: worker.sessionId } : { sessionId, runId: worker?.runId ?? runId };
    switch (index.lifecycle) {
        case 'pending':
        case 'waiting_for_capacity':
            if (!worker) return upcoming;
            break;
        case 'completed':
        case 'waiting_for_review': {
            if (index.lifecycle === 'waiting_for_review' && progress.result === undefined) break;
            const result = readWorkflowReturnedResultTextV1(progress.result) ?? JSON.stringify(progress.result);
            return { group: 'ready_for_review', work: { state: 'returned', attempt, ...projectWorkerTaskReturnV1({ result }) } };
        }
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
    const { projection, runState, runStates, evidence } = flow;
    const notTaken = listWorkflowFlowNotTakenNodeIds(projection, runStates, { runSucceeded: runState === 'succeeded' });
    // The parent Run can still dispatch a step before it has a worker of its own.
    const upcoming: SavedState = isTerminalWorkflowRunState(runState)
        ? { group: 'can_start' }
        : { group: 'waiting', work: { state: 'working', attempt: { sessionId, runId } } };
    const unreached = listWorkflowFlowUnreachedNodeIds(projection, runStates);
    const parts: WorkTaskSavePart[] = [];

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

        let latest: WorkflowInvocationOpenedEvidence | undefined;
        for (const state of runStates.get(node.nodeId) ?? []) {
            if (state.lifecycle === 'superseded') continue;
            const opened = evidence.get(state.invocationId);
            if (opened && (!latest || BigInt(opened.index.sequence) > BigInt(latest.index.sequence))) latest = opened;
        }
        if (latest?.index.lifecycle === 'skipped') return prerequisites;

        // A loop or branch choice stays one authored part as its runtime children materialize.
        // Never key it or any authored step by its current physical attempt.
        const key = readWorkPieceKey({ kind: 'workflow_item', runId, path: { blockId: node.blockId, scope } });
        parts.push({
            key, title: node.label, ...(prerequisites.length ? { blockedBy: [...prerequisites] } : {}),
            ...readSavedState(latest, sessionId, runId, upcoming),
        });
        for (const id of node.childNodeIds) {
            const handler = projection.nodesById.get(id);
            if (handler?.kind === 'stepFailure' && !unreached.has(id)) saveList(handler.childNodeIds, prerequisites, scope);
        }
        return [key];
    }

    saveList(projection.rootNodeIds, [], []);
    return parts;
}
