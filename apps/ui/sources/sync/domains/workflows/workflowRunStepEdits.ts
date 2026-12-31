import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { rewriteWorkflowBlocks, walkWorkflowBlocks } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { projectWorkflowRunStepSettingsV1, readWorkflowRunStepSettingsV1 } from '@happier-dev/protocol/workflows/workflowRunRevisionV1';
import type { WorkflowRunEditedEngineV1, WorkflowRunStepSettingsV1 } from '@happier-dev/protocol/workflows/workflowRunStepSettingsV1';
import { workflowDefinitionInvocationBlocksV1, type WorkflowBlock, type WorkflowDefinitionV1, type WorkflowStep } from '@happier-dev/protocol/workflows/workflowV1';

const withoutUndefined = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const sameValue = (left: unknown, right: unknown): boolean =>
    pluginJsonValuesEqual(withoutUndefined({ value: left }), withoutUndefined({ value: right }));

/**
 * A running Run's steps with only the edits its update takes, and which steps those are. What a step is told goes
 * out as it was written, so the Run's owner decides about a mention or an attachment, not this screen.
 * `onto` puts them on another revision of the same Run: each setting this person changed, and nothing else of the step.
 */
export function projectWorkflowRunStepEdits(
    base: WorkflowDefinitionV1,
    edited: WorkflowDefinitionV1,
    onto: WorkflowDefinitionV1 = base,
): Readonly<{ definition: WorkflowDefinitionV1; blockIds: readonly string[] }> {
    const blocksById = (definition: WorkflowDefinitionV1) =>
        new Map(walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition)).map(block => [block.id, block]));
    const baseById = blocksById(base);
    const editedById = blocksById(edited);
    const blockIds: string[] = [];
    const definition = rewriteWorkflowBlocks(onto, (current): WorkflowBlock => {
        const prior = baseById.get(current.id);
        const next = editedById.get(current.id);
        if (prior === undefined || next === undefined) return current;
        const before = readWorkflowRunStepSettingsV1(prior);
        const after = readWorkflowRunStepSettingsV1(next, prior);
        const settings = readWorkflowRunStepSettingsV1(current);
        if (before === undefined || after === undefined || settings === undefined) return current;
        const changed = Object.fromEntries(Object.entries(after)
            .filter(([field, value]) => !sameValue(value, before[field as keyof typeof before])));
        const projected = projectWorkflowRunStepSettingsV1(current, { ...settings, ...changed } as WorkflowRunStepSettingsV1);
        const told = (block: WorkflowStep) => [block.document, block.input];
        const block = withoutUndefined(projected.kind === 'step' && current.kind === 'step' && prior.kind === 'step' && next.kind === 'step'
            ? { ...projected, ...(sameValue(told(next), told(prior)) ? { document: current.document, input: current.input }
                : { document: next.document, input: next.input }) } : projected);
        if (sameValue(current, block)) return current;
        blockIds.push(current.id);
        return block;
    });
    return { definition, blockIds };
}

export type WorkflowRunStepEngine = WorkflowRunEditedEngineV1;

/** The Agent, model and Role a running Run's update carries for one step. */
export function readWorkflowRunStepEngine(execution: WorkflowStep['execution']): WorkflowRunStepEngine {
    const { agentTarget, modelSelection, roleId } = execution ?? {};
    return withoutUndefined({ agentTarget, modelSelection, roleId });
}
