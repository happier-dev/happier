import { listWorkflowActionFieldReferencesV1 } from '@happier-dev/protocol/workflows/workflowActionTextV1';
import { findWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';
import type { ComposerEditorReference } from '@/components/ui/forms/composerEditor/composerEditorTypes';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { readWorkflowStepRunsIn, workflowIssuesForBlock, workflowStepWritesIntoExistingSession, type WorkflowDraftValidation, type WorkflowStepRunsIn } from '@/sync/domains/workflows/workflowAuthoring';
import { workflowBlockReferenceLabel } from '@/sync/domains/workflows/workflowBlockLabel';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { formatWorkflowValueReference } from '../presentation/workflowValuePresentation';
import { resolveWorkflowConditionProse, type WorkflowConditionProse } from '../presentation/workflowConditionPresentation';
import { collectWorkflowFieldIssueTexts, formatWorkflowIssueText } from './workflowIssueText';
import { listWorkflowStepTrailingInputIndexes } from './WorkflowStepDataEditor';
import { resolveWorkflowPromptReferenceStates } from './workflowPromptSuggestions';

export type WorkflowActionRowPresentation = Readonly<{
    referenceLabels: Readonly<Record<string, readonly string[]>>;
    fieldIssues: Readonly<Record<string, string>>;
    /** The Only when line's sentence and tokens: an unselected Action re-renders only when it changes. */
    condition: WorkflowConditionProse | null;
    conditionReferenceLabels: readonly string[];
}>;

/** Publish only the reference words and revealed issues this Action actually reads. */
export function projectWorkflowActionRowPresentation(
    draft: WorkflowEditorDraft,
    block: Extract<WorkflowBlock, { kind: 'action' }>,
    validation: WorkflowDraftValidation,
    revealIssues: boolean,
    previous?: WorkflowActionRowPresentation,
): WorkflowActionRowPresentation {
    const referenceLabels = Object.fromEntries(Object.entries(block.input).map(([field, binding]) => [field,
        listWorkflowActionFieldReferencesV1(binding).map(reference =>
            reference.kind === 'origin_session_id' ? '' : formatWorkflowValueReference(draft, reference, field)),
    ]));
    const fieldIssues = collectWorkflowFieldIssueTexts(revealIssues ? workflowIssuesForBlock(validation, block.id, draft) : [], draft);
    const condition = block.onlyWhen === undefined ? null : resolveWorkflowConditionProse(draft, block.onlyWhen);
    const conditionReferenceLabels = condition === null ? [] : condition.references.map(reference => formatWorkflowValueReference(draft, reference));
    return retainDeep(previous, { referenceLabels, fieldIssues, condition, conditionReferenceLabels });
}

export type WorkflowStepRowPresentation = Readonly<{
    defaults: WorkflowEditorDraft['defaults'];
    roles: WorkflowEditorDraft['roles'];
    inputs: WorkflowEditorDraft['inputs'];
    conversationProducerLabel: string | null;
    workspaceProducerLabel: string | null;
    runsIn: WorkflowStepRunsIn;
    writesIntoExistingSession: boolean;
    issues: readonly Readonly<{ key: string; text: string }>[];
    referenceStates: readonly (readonly [string, NonNullable<ComposerEditorReference['state']>])[];
    trailingReferenceLabels: readonly Readonly<{ index: number; label: string }>[];
    condition: WorkflowConditionProse | null;
    conditionReferenceLabels: readonly string[];
}>;

function blockLabelOf(draft: WorkflowEditorDraft, blockId: string): string {
    const block = findWorkflowBlock(draft, blockId);
    return block === null ? blockId : workflowBlockReferenceLabel(block);
}

/** Publish only the cross-workflow facts an unselected Step reads so sibling edits retain identity. */
export function projectWorkflowStepRowPresentation(
    draft: WorkflowEditorDraft,
    block: Extract<WorkflowBlock, { kind: 'step' }>,
    validation: WorkflowDraftValidation,
    previous?: WorkflowStepRowPresentation,
): WorkflowStepRowPresentation {
    const conversation = block.execution?.conversation;
    const conversationProducerLabel = conversation?.kind === 'from_step' ? blockLabelOf(draft, conversation.producer.blockId) : null;
    const workspace = block.execution?.workspace;
    const workspaceProducerId = workspace?.kind === 'from_step' ? workspace.producer.blockId
        : workspace?.kind === 'new_worktree' && workspace.source.kind === 'step' ? workspace.source.producer.blockId : null;
    const workspaceProducerLabel = workspaceProducerId === null ? null : blockLabelOf(draft, workspaceProducerId);
    const blockIssues = workflowIssuesForBlock(validation, block.id, draft);
    const issues = blockIssues.map((issue) => ({ key: `${issue.code}:${issue.path}`, text: formatWorkflowIssueText(issue, draft) }));
    const statesMap = resolveWorkflowPromptReferenceStates(block, blockIssues);
    const referenceStates = statesMap === undefined ? [] : [...statesMap.entries()];
    const trailingReferenceLabels = listWorkflowStepTrailingInputIndexes(block).map((index) => ({
        index,
        label: formatWorkflowValueReference(draft, block.input[index]!),
    }));
    const condition = block.onlyWhen === undefined ? null : resolveWorkflowConditionProse(draft, block.onlyWhen);
    const conditionReferenceLabels = condition === null ? [] : condition.references.map(reference => formatWorkflowValueReference(draft, reference));
    return retainDeep(previous, {
        defaults: draft.defaults,
        roles: draft.roles,
        inputs: draft.inputs,
        conversationProducerLabel,
        workspaceProducerLabel,
        runsIn: readWorkflowStepRunsIn(draft, block),
        writesIntoExistingSession: workflowStepWritesIntoExistingSession(draft, block),
        issues,
        referenceStates,
        trailingReferenceLabels,
        condition,
        conditionReferenceLabels,
    });
}
