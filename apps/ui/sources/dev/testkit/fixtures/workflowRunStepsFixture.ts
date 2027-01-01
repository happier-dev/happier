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
    /** What the Run was started with, where it left steps out since: those, and how many pieces that still counts for. */
    authored?: WorkflowDefinitionV1;
    omitted?: Available['omittedSteps'];
    /** What began the Run; a person unless the scene says otherwise. */
    startedBy?: WorkflowRunGetResultV1['run']['startedBy'];
}>): WorkflowRunGetResultV1 {
    const { definition, revision } = input;
    const blocks = new Map(walkWorkflowBlocks(definition.blocks).map(block => [block.id, block]));
    const steps: Available['steps'] = Object.entries(input.remaining ?? {}).filter(([blockId]) => blocks.has(blockId)).map(([blockId, remainingPieces]) => ({
        blockId, remainingPieces, fields: blocks.get(blockId)?.kind === 'wait' ? [] : ['instructions', 'engine', 'timeLimit', 'retryLimit'],
        ...(input.held?.[blockId] === undefined ? {} : { heldEngines: input.held[blockId] }),
    }));
    // A Repeat that stops on a rule takes new tries, and a new time limit where it has one.
    for (const block of blocks.values()) {
        if (block.kind !== 'loop' || block.repetition.kind !== 'until') continue;
        const { maxIterations, maxElapsedMs } = block.repetition;
        if (typeof maxIterations !== 'number' || (maxElapsedMs !== undefined && typeof maxElapsedMs !== 'number')) continue;
        steps.push({ blockId: block.id, remainingPieces: null, fields: maxElapsedMs === undefined ? ['maxIterations'] : ['maxIterations', 'maxElapsedMs'],
            loopLimits: { maxIterations, ...(maxElapsedMs === undefined ? {} : { maxElapsedMs }) } });
    }
    return WorkflowRunGetResultV1Schema.parse({
        run: createWorkflowRunSummaryFixture({ id: input.runId, revision,
            ...(input.unavailable === 'ineligible_state' ? { state: 'succeeded' as const, finishedAt: '2026-09-08T10:40:00.000Z' } : { state: 'running' as const }),
            ...(input.startedBy === undefined ? {} : { startedBy: input.startedBy }),
            ...(input.ownerAccountId === undefined ? {} : { ownerAccountId: input.ownerAccountId }) }),
        callerAccess: { canEdit: input.unavailable !== 'run_access_denied' },
        definition: input.authored ?? definition, authoredDefinition: input.authored ?? definition, displayMetadata: { title: input.title },
        acceptedContext: { startedBy: input.startedBy ?? 'user', source: { kind: 'inline' }, inputs: {}, machineId: 'machine-1', executionTarget: { kind: 'detached_run' },
            materializedLeaves: [], frozenChildren: {}, origin: { kind: 'direct' },
            workspaceTarget: { project: { machineId: 'machine-1', directory: '/Users/nora/website', checkoutRootPath: '/Users/nora/website' } } },
        checkpoint: null,
        ...(input.history === undefined ? {} : { definitionRevisionHistory: input.history }),
        editor: input.unavailable === undefined ? { kind: 'available', revision, definition, steps, ...(input.omitted === undefined ? {} : { omittedSteps: input.omitted }) } : { kind: 'unavailable', reason: input.unavailable },
    });
}
