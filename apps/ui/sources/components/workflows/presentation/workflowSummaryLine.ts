import type { WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';

import { lowerTriggerSentenceStart } from '@/components/workflows/triggers/lowerTriggerSentenceStart';
import { t } from '@/text';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { readWorkflowPromptPreview, workflowBlockReferenceLabel } from '@/sync/domains/workflows/workflowBlockLabel';

import { formatWorkflowConditionSentence, formatWorkflowStepGuard } from './workflowConditionPresentation';

const SEPARATOR = ' → ';

/**
 * The line under a workflow's title (owner 2026-11-15, lab round 1115 r16): when it runs, then each
 * top-level step in order — "Every weekday at 09:00 → find the cause → fix it → tell me". Generated
 * from the workflow on every read and never stored, so it can't disagree with the steps it names. A step that runs
 * only sometimes says when, and an If nobody named reads as its condition.
 */
export function formatWorkflowSummaryLine(draft: WorkflowEditorDraft, input: Readonly<{ trigger: string | null }>): string | null {
    const steps = draft.blocks.map((block) => {
        if (block.kind === 'if' && !block.name?.trim()) {
            return `${t('workflows.sentence.if')} ${formatWorkflowConditionSentence(draft, block.when)}`;
        }
        const part = readSummaryPart(block);
        return part === null || !('onlyWhen' in block) || block.onlyWhen === undefined
            ? part : `${part} ${formatWorkflowStepGuard(draft, block.onlyWhen)}`;
    }).filter((part): part is string => part !== null);
    const parts = [...(input.trigger === null ? [] : [input.trigger]), ...steps];
    if (steps.length === 0 || parts.length === 0) return null;
    return parts.map((part, index) => (index === 0 ? part : lowerTriggerSentenceStart(part))).join(SEPARATOR);
}

/**
 * A top-level block as this line names it mid-sentence ("find the cause"): the Sentence view's step chips
 * (round 1116c Q4). A step with nothing written yet reads by its kind ("agent step"). A chip names the
 * step, never its field values: a default destination and a chosen one read alike ("share the update"),
 * and the step's card says which (FIN-DESIGN-ACCEPT-10 P7).
 */
export function formatWorkflowSummaryStepName(block: WorkflowBlock): string {
    return lowerTriggerSentenceStart(readSummaryPart(block) ?? workflowBlockReferenceLabel(block));
}

/** A block by its name; an unnamed Agent step by its prompt's first sentence; an empty step says nothing. */
function readSummaryPart(block: WorkflowBlock): string | null {
    const name = block.name?.trim();
    if (name) return name;
    if (block.kind === 'step' || block.kind === 'wait') {
        return readWorkflowPromptPreview(block.document.text, 'firstSentence');
    }
    return workflowBlockReferenceLabel(block);
}
