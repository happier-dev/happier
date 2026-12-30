import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';

import { randomUUID } from '@/platform/randomUUID';
import { buildWorkflowEditorDraftFromDefinition } from '@/sync/domains/workflows/workflowAuthoring';
import { buildWorkflowReviewRecipe } from '@/sync/domains/workflows/workflowReviewRecipe';
import type { WorkflowDefinitionDraftSeed } from '@/sync/domains/workflows/workflowDefinitionDraftSeed';

import { compileReviewLauncherInput } from './reviewLauncherSelection';

/** Keep the current recipe as one editable Action; runtime admission still owns its execution graph. */
export function buildReviewStartWorkflowDraftSeed(params: Readonly<{
    input: Record<string, unknown>;
    costConsents?: readonly Readonly<{ stepIndex: number; reviewerIndex: number; consent: Readonly<{ optionKey: string }> }>[];
    instructions: string;
    sourceSession: Readonly<{ serverId: string; sessionId: string }> | null;
    name: string;
    project: WorkflowDefinitionDraftSeed['project'];
    executionTarget: NonNullable<WorkflowDefinitionDraftSeed['executionTarget']>;
}>): WorkflowDefinitionDraftSeed {
    const input = ReviewStartInputSchema.parse(compileReviewLauncherInput(params.input, params.instructions, params.sourceSession));
    const recipe = buildWorkflowReviewRecipe(input);
    const draft = buildWorkflowEditorDraftFromDefinition({ draftId: randomUUID(), name: params.name, definition: recipe.definition });
    return { name: params.name, draft, ...(input.sourceSession ? { inputValues: recipe.inputs } : {}),
        executionTarget: params.executionTarget, ...(params.project ? { project: params.project } : {}) };
}
