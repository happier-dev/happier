import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { completeFixedInputFields, isFixedInputField } from '@happier-dev/protocol/inputs/inputFieldRuntime';
import { readInputPredicatePaths } from '@happier-dev/protocol/inputs/inputPredicates';
import { getWorkflowDraftBlockIndex, updateWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { WorkflowActionLeafV1 } from '@happier-dev/protocol/workflows/workflowLeafV1';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import type { WorkflowActionSpec } from '../presentation/workflowActionCatalog';

export type ReadWorkflowActionInputHints = (actionId: string) => WorkflowActionSpec['inputHints'];

function completeActionInput(block: WorkflowActionLeafV1, hints: WorkflowActionSpec['inputHints']): WorkflowActionLeafV1 {
    const fixed = hints?.fields.filter(field => field.defaultValue !== undefined && isFixedInputField(field));
    if (!fixed?.length) return block;
    const entries = Object.entries(block.input);
    const literals = Object.fromEntries(entries.flatMap(([key, binding]) => binding.kind === 'literal' ? [[key, binding.value]] : []));
    const dynamic = new Set(entries.filter(([, binding]) => binding.kind !== 'literal').map(([key]) => key));
    const applicable = fixed.filter(field => {
        if (field.path.includes('.') && dynamic.has(field.path.split('.')[0]!)) return false;
        return !readInputPredicatePaths(field.requiredWhen).some(path => dynamic.has(path.split('.')[0]!));
    });
    const completed = completeFixedInputFields(applicable, literals);
    if (completed === literals) return block;
    const input = { ...block.input };
    for (const [key, value] of Object.entries(completed)) {
        if (value !== literals[key]) input[key] = { kind: 'literal', value: StrictJsonValueSchema.parse(value) };
    }
    for (const key of Object.keys(literals)) {
        if (!Object.hasOwn(completed, key)) delete input[key];
    }
    return { ...block, input };
}

/** The authored draft used by Save, Export and Run now carries the Action's fixed operands. */
export function completeWorkflowActionInputs(
    draft: WorkflowEditorDraft,
    readHints: ReadWorkflowActionInputHints,
    previous?: WorkflowEditorDraft,
): WorkflowEditorDraft {
    const priorBlocks = previous && getWorkflowDraftBlockIndex(previous).blocksById;
    let completed = draft;
    for (const block of getWorkflowDraftBlockIndex(draft).blocksById.values()) {
        if (block.kind !== 'action') continue;
        const prior = priorBlocks?.get(block.id);
        if (prior?.kind === 'action' && prior.actionId === block.actionId && prior.input === block.input) continue;
        const updated = completeActionInput(block, readHints(block.actionId));
        if (updated !== block) completed = updateWorkflowBlock(completed, block.id, () => updated);
    }
    return completed;
}
