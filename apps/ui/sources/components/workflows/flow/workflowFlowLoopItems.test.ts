import { describe, expect, it } from 'vitest';

import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { WorkflowProgressEnvelopeV1Schema, type WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { createWorkflowInvocationIndexFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';

import { projectWorkflowFlow, type WorkflowFlowNodeRunState } from './workflowFlowProjection';
import { projectWorkflowRunItems, resolveWorkflowFlowLoopScope, type WorkflowFlowLoopItemStatus } from './workflowFlowLoopItems';

function step(id: string) {
    return { kind: 'step' as const, id, document: { text: id, references: [], attachments: [] }, input: [], result: { kind: 'text' as const } };
}

function loop(id: string, body: unknown[]) {
    return { kind: 'loop' as const, id, repetition: { kind: 'items' as const, items: { kind: 'literal' as const, value: [] }, execution: 'parallel' as const, failurePolicy: 'collect_outcomes' as const }, body };
}

function definition(blocks: unknown[]): WorkflowDefinitionV1 {
    return { version: 1, inputs: [], defaults: {}, blocks } as unknown as WorkflowDefinitionV1;
}

const OUTER = definition([loop('issues', [step('fix'), step('note')])]);

type Lifecycle = WorkflowFlowNodeRunState['lifecycle'];

function state(nodeId: string, index: number, lifecycle: Lifecycle, attempt = '0'): WorkflowFlowNodeRunState {
    return { nodeId, invocationId: `${nodeId}-${index}-${attempt}`, lifecycle, attempt,
        repetitions: [{ loopNodeId: 'issues', index, label: `Issue ${index + 1}` }] };
}

function statesOf(...states: readonly WorkflowFlowNodeRunState[]): ReadonlyMap<string, readonly WorkflowFlowNodeRunState[]> {
    const byNode = new Map<string, WorkflowFlowNodeRunState[]>();
    for (const entry of states) byNode.set(entry.nodeId, [...(byNode.get(entry.nodeId) ?? []), entry]);
    return byNode;
}

const classify = (entry: WorkflowFlowNodeRunState): WorkflowFlowLoopItemStatus => {
    if (entry.lifecycle === 'waiting_for_review') return 'needsYou';
    if (entry.lifecycle === 'failed') return 'failed';
    if (entry.lifecycle === 'running') return 'running';
    return null;
};

function resolve(runStates: ReadonlyMap<string, readonly WorkflowFlowNodeRunState[]>, options: Readonly<{
    projection?: ReturnType<typeof projectWorkflowFlow>;
    picks?: ReadonlyMap<string, number>;
    filters?: ReadonlyMap<string, 'all' | 'needsYou' | 'running' | 'failed'>;
}> = {}) {
    return resolveWorkflowFlowLoopScope({
        projection: options.projection ?? projectWorkflowFlow(OUTER),
        runStates,
        picks: options.picks ?? new Map(),
        filters: options.filters ?? new Map(),
        classify,
    });
}

describe('resolveWorkflowFlowLoopScope', () => {
    it('lists the items the Run already has and swaps the body to the selected item', () => {
        const scope = resolve(statesOf(
            state('fix', 0, 'completed'), state('fix', 1, 'completed'), state('fix', 2, 'running'),
            state('note', 1, 'completed'),
        ), { picks: new Map([['issues', 1]]) });

        expect(scope.loops.get('issues')?.items.map(item => item.label)).toEqual(['Issue 1', 'Issue 2', 'Issue 3']);
        expect(scope.loops.get('issues')?.selectedIndex).toBe(1);
        expect(scope.runStates.get('fix')?.map(entry => entry.invocationId)).toEqual(['fix-1-0']);
        expect(scope.runStates.get('note')?.map(entry => entry.invocationId)).toEqual(['note-1-0']);
    });

    it('starts on the item that needs the person most, then a failure, then running work, then the first', () => {
        const needsYou = statesOf(state('fix', 0, 'completed'), state('fix', 1, 'failed'), state('fix', 2, 'running'), state('note', 3, 'waiting_for_review'));
        expect(resolve(needsYou).loops.get('issues')?.selectedIndex).toBe(3);
        const failed = statesOf(state('fix', 0, 'completed'), state('fix', 1, 'running'), state('fix', 2, 'failed'));
        expect(resolve(failed).loops.get('issues')?.selectedIndex).toBe(2);
        const running = statesOf(state('fix', 0, 'completed'), state('fix', 1, 'running'));
        expect(resolve(running).loops.get('issues')?.selectedIndex).toBe(1);
        const settled = statesOf(state('fix', 0, 'completed'), state('fix', 1, 'completed'));
        expect(resolve(settled).loops.get('issues')?.selectedIndex).toBe(0);
    });

    it('rolls an item up from the latest attempt, so a retried failure no longer reads as failed', () => {
        const scope = resolve(statesOf(state('fix', 0, 'failed', '0'), state('fix', 0, 'running', '1'), state('fix', 1, 'completed')));
        expect(scope.loops.get('issues')?.items[0]?.status).toBe('running');
        expect(scope.loops.get('issues')?.counts).toEqual({ needsYou: 0, running: 1, failed: 0 });
    });

    it('narrows the choices to a status, moves off an item the filter excludes, and keeps counts of every item', () => {
        const runStates = statesOf(state('fix', 0, 'waiting_for_review'), state('fix', 1, 'running'), state('fix', 2, 'running'), state('fix', 3, 'completed'));
        const scope = resolve(runStates, { picks: new Map([['issues', 3]]), filters: new Map([['issues', 'running']]) });
        const view = scope.loops.get('issues')!;
        expect(view.filter).toBe('running');
        expect(view.visibleItems.map(item => item.index)).toEqual([1, 2]);
        expect(view.selectedIndex).toBe(1);
        expect(view.counts).toEqual({ needsYou: 1, running: 2, failed: 0 });
        expect(scope.runStates.get('fix')?.map(entry => entry.invocationId)).toEqual(['fix-1-0']);
    });

    it('shows every item again once a filter has nothing left, and stays on the item the person chose', () => {
        const scope = resolve(statesOf(state('fix', 0, 'completed'), state('fix', 1, 'completed')), {
            picks: new Map([['issues', 1]]), filters: new Map([['issues', 'needsYou']]),
        });
        const view = scope.loops.get('issues')!;
        expect(view.filter).toBe('all');
        expect(view.visibleItems).toHaveLength(2);
        expect(view.selectedIndex).toBe(1);
    });

    it('scopes a nested loop to the outer item, listing only what ran there', () => {
        const projection = projectWorkflowFlow(definition([loop('outer', [loop('inner', [step('leaf')])])]));
        const leaf = (outer: number, inner: number): WorkflowFlowNodeRunState => ({
            nodeId: 'leaf', invocationId: `leaf-${outer}-${inner}`, lifecycle: 'completed', attempt: '0',
            repetitions: [{ loopNodeId: 'outer', index: outer, label: `O${outer}` }, { loopNodeId: 'inner', index: inner, label: `I${inner}` }],
        });
        const scope = resolve(statesOf(leaf(0, 0), leaf(0, 1), leaf(1, 5)), { projection, picks: new Map([['outer', 1]]) });
        expect(scope.loops.get('inner')?.items.map(item => item.index)).toEqual([5]);
        expect(scope.runStates.get('leaf')?.map(entry => entry.invocationId)).toEqual(['leaf-1-5']);
    });

    it('leaves occurrences that sit in no loop untouched', () => {
        const before: WorkflowFlowNodeRunState = { nodeId: 'fix', invocationId: 'once', lifecycle: 'running', attempt: '0' };
        const scope = resolve(new Map([['fix', [before]]]));
        expect(scope.runStates.get('fix')).toEqual([before]);
        expect(scope.loops.size).toBe(0);
    });
});

describe('projectWorkflowRunItems', () => {
    function row(id: string, parentRecordId: string | null, memberOrdinal: string, lifecycle: Lifecycle, attempt = '0') {
        return createWorkflowInvocationIndexFixture({ id, parentRecordId, memberOrdinal, lifecycle, attempt });
    }

    const root = row('root', null, '0', 'running');
    const listStep = row('list', root.id, '0', 'completed');
    const repeated = row('loop', root.id, '1', 'running');
    const failed = row('item-7', repeated.id, '7', 'failed');
    const canceled = row('item-9', repeated.id, '9', 'cancelled');
    const failedStep = row('exact-failure', failed.id, '0', 'failed');
    const retry = row('exact-retry', failed.id, '0', 'running', '1');

    function open(index: ReturnType<typeof row>, fields: Omit<WorkflowProgressEnvelopeV1, 'kind' | 'attempt' | 'logicalInvocationRecordId'>) {
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            attempt: index.attempt, logicalInvocationRecordId: index.id, ...fields });
        return [index.id, { index, progress }] as const;
    }

    function itemScope(index: number) {
        return [{ kind: 'iteration' as const, blockId: 'issues', index }];
    }

    const loopPage = [
        open(repeated, { blockKind: 'loop', invocationPath: { blockId: 'issues', scope: [] }, container: {
            kind: 'loop', mode: 'items', source: { kind: 'result', recordId: listStep.id, path: [] },
            nextMemberIndex: '10', nextBodyBlockOrdinal: '0', itemCount: '240',
        } }),
        open(failed, { blockKind: 'loop', invocationPath: { blockId: 'issues', scope: itemScope(7) },
            frame: { ownerBlockId: 'issues', source: { kind: 'item', index: '7', displayLabel: 'Safe item title' } } }),
        open(canceled, { blockKind: 'loop', invocationPath: { blockId: 'issues', scope: itemScope(9) },
            frame: { ownerBlockId: 'issues', source: { kind: 'item', index: '9' } } }),
    ];
    const failurePage = open(failedStep, { blockKind: 'step', invocationPath: { blockId: 'fix', scope: itemScope(7) },
        execution: { kind: 'session_ready', sessionId: 'failed-worker' } });
    const retryPage = open(retry, { blockKind: 'step', invocationPath: { blockId: 'fix', scope: itemScope(7) },
        previousAttemptRecordId: failedStep.id,
        execution: { kind: 'session_ready', sessionId: 'retry-worker' } });

    it('uses the recorded total, leaves unread items unknown and opens the exact current step', () => {
        const beforeRetry = [root, listStep, repeated, failed, canceled, failedStep];
        const groups = projectWorkflowRunItems({ invocations: beforeRetry,
            invocationEvidenceById: new Map([...loopPage, failurePage]), canInspectExecution: true });
        expect(groups).toEqual([expect.objectContaining({ total: 240, unknownCount: 238, completedCount: 0, items: [
            expect.objectContaining({ index: 7, path: { blockId: 'issues', scope: itemScope(7) }, label: 'Safe item title',
                lifecycle: 'failed', invocationId: 'exact-failure', workerRefs: [{ kind: 'session', sessionId: 'failed-worker' }] }),
            expect.objectContaining({ index: 9, lifecycle: 'cancelled', label: null }),
        ] })]);

        const afterRetry = [...beforeRetry, retry];
        const afterEvidence = new Map([...loopPage, failurePage, retryPage]);
        expect(projectWorkflowRunItems({ invocations: afterRetry, invocationEvidenceById: afterEvidence,
            canInspectExecution: true })[0]?.items[0]).toMatchObject({ invocationId: 'exact-retry', workerRefs: [{ kind: 'session', sessionId: 'retry-worker' }] });
        expect(projectWorkflowRunItems({ invocations: afterRetry, invocationEvidenceById: afterEvidence,
            canInspectExecution: false })[0]?.items[0]?.workerRefs).toEqual([]);
        const revisedFrame = { ...failed, contentRevision: '1' };
        expect(projectWorkflowRunItems({ invocations: [root, listStep, repeated, revisedFrame, canceled, failedStep, retry],
            invocationEvidenceById: afterEvidence, canInspectExecution: true })[0]).toMatchObject({
            total: 240, unknownCount: 239, items: [expect.objectContaining({ index: 9 })],
        });
    });

    it('does not make Items for a Run with no recorded item loop', () => {
        expect(projectWorkflowRunItems({ invocations: [root, listStep], invocationEvidenceById: new Map(),
            canInspectExecution: true })).toEqual([]);
    });
});
