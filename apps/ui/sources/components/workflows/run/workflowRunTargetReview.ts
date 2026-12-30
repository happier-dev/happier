import { workflowDefinitionInvocationBlocksV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowMaterializedLeafV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { walkWorkflowBlocks } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import {
    readWorkflowEngineChoiceV1,
    resolveWorkflowStepSelectionV1,
    WorkflowStepSelectionErrorV1,
    type WorkflowRoleSelectionContextV1,
} from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import { t } from '@/text';

type WorkflowRunTargetReview = Pick<WorkflowMaterializedLeafV1, 'sourceKey' | 'blockId' | 'executionTarget'>;

export function formatWorkflowRunTargetReviewSummary(
    review: readonly WorkflowRunTargetReview[],
    executionTarget?: WorkflowRunTargetReview['executionTarget'],
): string {
    const kind = executionTarget?.kind ?? 'session';
    const label = kind === 'detached_run'
        ? t('workflows.page.sections.aBackgroundRun') : t('workflows.page.sections.aSession');
    const count = review.reduce((total, leaf) => total + Number(leaf.executionTarget.kind !== kind), 0);
    return count === 0 ? label : `${label} · ${t('workflows.start.targetsOwn', { count })}`;
}

/** Fresh Starts review known step targets; repeats review their accepted targets. */
export function projectWorkflowRunTargetReview(params: Readonly<{
    definition?: WorkflowDefinitionV1;
    roleSelection?: WorkflowRoleSelectionContextV1;
    executionTarget?: WorkflowRunTargetReview['executionTarget'];
    materializedLeaves?: readonly WorkflowMaterializedLeafV1[];
}>): readonly WorkflowRunTargetReview[] {
    if (params.materializedLeaves !== undefined) return params.materializedLeaves;
    const { definition } = params;
    if (!definition) return [];
    return walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition)).flatMap(block => {
        if (block.kind === 'step' && params.roleSelection) {
            const engine = readWorkflowEngineChoiceV1(definition.defaults, block.execution);
            if (engine && 'roleId' in engine) {
                try {
                    const { executionTarget } = resolveWorkflowStepSelectionV1({
                        defaults: definition.defaults, step: block.execution,
                        roleSelection: params.roleSelection, runExecutionTarget: params.executionTarget,
                    });
                    return executionTarget ? [{ sourceKey: '$root', blockId: block.id, executionTarget }] : [];
                } catch (error) {
                    if (!(error instanceof WorkflowStepSelectionErrorV1)) throw error;
                    // Placement with unavailable Role or conversation data remains for admission.
                    return [];
                }
            }
        }
        switch (block.kind) {
            case 'step':
            case 'action':
            case 'workflow':
            case 'wait':
                return block.execution?.executionTarget
                    ? [{ sourceKey: '$root', blockId: block.id, executionTarget: block.execution.executionTarget }]
                    : [];
            default:
                return [];
        }
    });
}
