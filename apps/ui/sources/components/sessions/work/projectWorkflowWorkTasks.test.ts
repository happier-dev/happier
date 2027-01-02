import { expect, it } from 'vitest';

import { PLAN_SHARED_WORKFLOW_PIECES_INPUT_V1 } from '@happier-dev/protocol/messages/structured/planOutputV1';
import { WorkflowProgressEnvelopeV1Schema, type WorkflowInvocationLifecycleV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { planSharedWorkflowInputs } from '@/components/sessions/plans/planSharedWorkflow';
import { projectWorkflowFlow } from '@/components/workflows/flow/workflowFlowProjection';
import { projectWorkflowFlowRunStates, projectWorkflowInvocationStructure } from '@/components/workflows/run/workflowInvocationStructure';
import { createWorkflowDefinitionFixture, createWorkflowInvocationIndexFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';

import { projectPlanWorkflowWorkTasks, projectWorkflowUndoneTaskIds } from './projectWorkflowWorkTasks';

it('projects each saved plan Task from its own loop progress and releases only undone pieces', () => {
    const runId = 'plan-run';
    const sessionId = 'plan-session';
    const pieceIds = ['first', 'second', 'third', 'fourth'];
    const definition = createWorkflowDefinitionFixture({
        inputs: [{ name: PLAN_SHARED_WORKFLOW_PIECES_INPUT_V1, valueType: 'json', required: false,
            default: pieceIds.map(id => ({ id, title: id })) }],
        blocks: [{
            id: 'pieces-loop', kind: 'loop', repetition: { kind: 'items', execution: 'parallel',
                items: { kind: 'input', name: PLAN_SHARED_WORKFLOW_PIECES_INPUT_V1 }, failurePolicy: 'collect_outcomes' },
            body: [{ id: 'write', kind: 'step', document: { text: 'Write the piece', references: [], attachments: [] },
                input: [], result: { kind: 'text' } }],
        }],
    });
    const acceptedInputs = planSharedWorkflowInputs(definition, pieceIds.map(planTaskId => ({ planTaskId, taskId: `task-${planTaskId}` })));
    const invocation = (order: number, item: number, frame: boolean, lifecycle: WorkflowInvocationLifecycleV1) => {
        const index = createWorkflowInvocationIndexFixture({
            id: frame ? `frame-${item}` : `write-${item}`, runId, parentRecordId: frame ? 'loop' : `frame-${item}`,
            memberOrdinal: frame ? String(item) : '0', sequence: String(order), lifecycle,
        });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({
            kind: 'happier.workflow-progress.v1', logicalInvocationRecordId: index.id, attempt: index.attempt,
            blockKind: frame ? 'loop' : 'step',
            invocationPath: { blockId: frame ? 'pieces-loop' : 'write', scope: [{ kind: 'iteration', blockId: 'pieces-loop', index: item }] },
            ...(frame ? { frame: { ownerBlockId: 'pieces-loop', source: { kind: 'item', index: String(item) } } } : {}),
            ...(!frame && (lifecycle === 'running' || lifecycle === 'completed') ? { execution: { kind: 'session_ready', sessionId: `worker-${item}` } } : {}),
            ...(!frame && lifecycle === 'completed' ? { result: 'The first piece is ready.' } : {}),
        });
        return { index, progress };
    };
    const opened = [
        invocation(0, 0, true, 'completed'), invocation(1, 0, false, 'completed'),
        invocation(2, 1, true, 'running'), invocation(3, 1, false, 'running'),
        invocation(4, 2, true, 'failed'), invocation(5, 2, false, 'failed'),
        invocation(6, 3, true, 'running'), invocation(7, 3, false, 'skipped'),
    ];
    const invocations = opened.map(({ index }) => index);
    const evidence = new Map(opened.map(value => [value.index.id, value]));
    const projection = projectWorkflowFlow(definition);
    const structure = projectWorkflowInvocationStructure({ definition, invocations, invocationEvidenceById: evidence });
    const runStates = projectWorkflowFlowRunStates({ invocations, structure, projection });
    const flow = { definition, acceptedInputs, projection, runStates, runState: 'running' as const, evidence };

    expect(projectPlanWorkflowWorkTasks(runId, sessionId, flow)).toEqual([
        { taskId: 'task-first', state: 'returned', work: { state: 'returned', attempt: { sessionId, runId }, report: 'The first piece is ready.' } },
        { taskId: 'task-second', state: 'working' },
        { taskId: 'task-third', state: 'failed' },
        { taskId: 'task-fourth', state: 'waiting' },
    ]);
    const undone = projectWorkflowUndoneTaskIds(runId, sessionId, { ...flow, runState: 'cancelled' });
    expect(undone.filter(taskId => pieceIds.some(id => taskId === `task-${id}`)))
        .toEqual(['task-second', 'task-third', 'task-fourth']);
});
