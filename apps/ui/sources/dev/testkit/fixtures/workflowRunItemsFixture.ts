import { WorkflowProgressEnvelopeV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowInvocationLifecycleV1, WorkflowRunInvocationIndexV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import type { WorkflowInvocationOpenedEvidence } from '@/components/workflows/run/workflowInvocationStructure';

import { createWorkflowDefinitionFixture, createWorkflowInvocationIndexFixture, createWorkflowRunSummaryFixture } from './workflowRunFixtures';

const KINDS = ['Espresso cup', 'Latte cup', 'Salad bowl', 'Mixing bowl', 'Dinner plate', 'Dessert plate', 'Cake stand', 'Milk jug', 'Tall vase', 'Candle holder', 'Salt shaker', 'Napkin ring'];
const COLOURS = ['moss', 'sea', 'plum', 'chalk', 'rose'];

/**
 * A Run that goes over the pieces of a shop: `states` in item order (an item past its end has no record yet),
 * with every loaded row's own schema-parsed record.
 */
export function createWorkflowRunItemsFixture(params: Readonly<{
    total: number;
    states: readonly WorkflowInvocationLifecycleV1[];
    runState?: Parameters<typeof createWorkflowRunSummaryFixture>[0] extends { state?: infer S } | undefined ? S : never;
}>) {
    const text = (value: string) => ({ text: value, references: [], attachments: [] });
    const step = (id: string, name: string) => ({ kind: 'step' as const, id, name, document: text(name), input: [], result: { kind: 'text' as const } });
    const definition = createWorkflowDefinitionFixture({ blocks: [{
        kind: 'loop', id: 'pieces', name: 'Every piece of the shop',
        repetition: { kind: 'items', items: { kind: 'literal', value: [] }, execution: 'parallel', failurePolicy: 'collect_outcomes' },
        body: [step('write', 'Write the page'), step('check', 'Check it')],
    }] });
    const run = createWorkflowRunSummaryFixture({ id: 'run-items', state: params.runState ?? 'running',
        availability: { pause: true, cancel: true } });
    const invocations: WorkflowRunInvocationIndexV1[] = [];
    const invocationEvidenceById = new Map<string, WorkflowInvocationOpenedEvidence>();
    const add = (id: string, parentRecordId: string | null, memberOrdinal: number, lifecycle: WorkflowInvocationLifecycleV1, fields: object) => {
        const index = { ...createWorkflowInvocationIndexFixture({ id, parentRecordId, memberOrdinal: String(memberOrdinal),
            sequence: String(invocations.length), lifecycle }), runId: run.id };
        invocations.push(index);
        invocationEvidenceById.set(id, { index, progress: WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            attempt: index.attempt, logicalInvocationRecordId: id, ...fields }) });
    };
    add('root', null, 0, 'running', { blockKind: 'root', invocationPath: { blockId: '$root', scope: [] } });
    add('loop', 'root', 0, 'running', { blockKind: 'loop', invocationPath: { blockId: 'pieces', scope: [] }, container: {
        kind: 'loop', mode: 'items', source: { kind: 'result', recordId: 'root', path: [] },
        nextMemberIndex: String(params.states.length), nextBodyBlockOrdinal: '0', itemCount: String(params.total) } });
    params.states.forEach((state, index) => {
        const scope = [{ kind: 'iteration' as const, blockId: 'pieces', index }];
        const waits = state === 'waiting_for_review';
        add(`item-${index}`, 'loop', index, waits ? 'running' : state, { blockKind: 'loop', invocationPath: { blockId: 'pieces', scope },
            frame: { ownerBlockId: 'pieces', source: { kind: 'item', index: String(index),
                displayLabel: `${KINDS[Math.floor(index / COLOURS.length) % KINDS.length]}, ${COLOURS[index % COLOURS.length]}` } } });
        if (state === 'pending') return;
        const second = waits || state === 'completed' || index % 2 === 0;
        add(`item-${index}-write`, `item-${index}`, 0, second ? 'completed' : state, { blockKind: 'step', invocationPath: { blockId: 'write', scope } });
        if (second) add(`item-${index}-check`, `item-${index}`, 1, state, { blockKind: 'step', invocationPath: { blockId: 'check', scope } });
    });
    return { definition, run, invocations, invocationEvidenceById };
}
