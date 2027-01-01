import { WorkflowRunGetResultV1Schema, type WorkflowRunEditorV1, type WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { walkWorkflowBlocks, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { createWorkflowRunSummaryFixture } from './workflowRunFixtures';

type Available = Extract<WorkflowRunEditorV1, { kind: 'available' }>;

/** What a Run that is going on answers about its own steps, through the canonical result schema. */
export function createWorkflowRunStepsFixture(input: Readonly<{
    runId: string;
    title: string;
    revision: number;
    definition: WorkflowDefinitionV1;
    /** How many pieces a change still reaches at each step the Run takes changes for. */
    remaining?: Readonly<Record<string, number | null>>;
    /** Every engine a second person may pick for the step. */
    held?: Readonly<Record<string, Available['steps'][number]['heldEngines']>>;
    ownerAccountId?: string;
    unavailable?: Extract<WorkflowRunEditorV1, { kind: 'unavailable' }>['reason'];
    history?: WorkflowRunGetResultV1['definitionRevisionHistory'];
}>): WorkflowRunGetResultV1 {
    const { definition, revision } = input;
    const steps: Available['steps'] = Object.entries(input.remaining ?? {}).map(([blockId, remainingPieces]) => ({
        blockId, remainingPieces, fields: ['instructions', 'engine', 'timeLimit', 'retryLimit'],
        ...(input.held?.[blockId] === undefined ? {} : { heldEngines: input.held[blockId] }),
    }));
    // A Repeat that stops on a rule takes new tries, and a new time limit where it has one.
    for (const block of walkWorkflowBlocks(definition.blocks)) {
        if (block.kind !== 'loop' || block.repetition.kind !== 'until') continue;
        const { maxIterations, maxElapsedMs } = block.repetition;
        if (typeof maxIterations !== 'number' || (maxElapsedMs !== undefined && typeof maxElapsedMs !== 'number')) continue;
        steps.push({ blockId: block.id, remainingPieces: null, fields: maxElapsedMs === undefined ? ['maxIterations'] : ['maxIterations', 'maxElapsedMs'],
            loopLimits: { maxIterations, ...(maxElapsedMs === undefined ? {} : { maxElapsedMs }) } });
    }
    return WorkflowRunGetResultV1Schema.parse({
        run: createWorkflowRunSummaryFixture({ id: input.runId, revision,
            ...(input.unavailable === 'ineligible_state' ? { state: 'succeeded' as const, finishedAt: '2026-09-08T10:40:00.000Z' } : { state: 'running' as const }),
            ...(input.ownerAccountId === undefined ? {} : { ownerAccountId: input.ownerAccountId }) }),
        callerAccess: { canEdit: input.unavailable !== 'run_access_denied' },
        definition, authoredDefinition: definition, displayMetadata: { title: input.title },
        acceptedContext: { startedBy: 'user', source: { kind: 'inline' }, inputs: {}, machineId: 'machine-1', executionTarget: { kind: 'detached_run' },
            materializedLeaves: [], frozenChildren: {}, origin: { kind: 'direct' },
            workspaceTarget: { project: { machineId: 'machine-1', directory: '/Users/nora/website', checkoutRootPath: '/Users/nora/website' } } },
        checkpoint: null,
        ...(input.history === undefined ? {} : { definitionRevisionHistory: input.history }),
        editor: input.unavailable === undefined ? { kind: 'available', revision, definition, steps } : { kind: 'unavailable', reason: input.unavailable },
    });
}
