import { sameWorkflowDefinitionAuthoringContentV1 } from '@happier-dev/protocol/workflows/workflowAuthoringEqualityV1';
import { normalizeWorkflowIngress } from '@happier-dev/protocol/workflows/workflowValidationV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { Modal } from '@/modal';
import { toWorkflowRunDefinition } from '@/sync/domains/workflows/workflowAuthoring';
import type { ReviewTestEditorTrial } from '@/sync/domains/workflows/workflowDefinitionDraftSeed';
import { t } from '@/text';

/** Both create writers use the same definition comparison and explicit untried decision. */
export async function reviewTestFirstSave(
    normalizedDefinition: WorkflowDefinitionV1,
    trial: ReviewTestEditorTrial,
    editorProof: WorkflowDefinitionV1 | null,
    interactive: boolean,
): Promise<boolean> {
    const candidate = toWorkflowRunDefinition(normalizedDefinition);
    for (const proof of [editorProof, trial.provenDefinition]) {
        if (proof === null) continue;
        // The editor saves normalized bindings, including empty paths omitted in the captured test.
        const normalized = normalizeWorkflowIngress(toWorkflowRunDefinition(proof));
        if (normalized.kind === 'parsed' && sameWorkflowDefinitionAuthoringContentV1(normalized.definition, candidate)) return true;
    }
    return interactive && await Modal.confirm(t('reviewTests.notTried'), t('reviewTests.tryFirst'), {
        confirmText: t('reviewTests.saveAnyway'), cancelText: t('common.cancel'),
    });
}
