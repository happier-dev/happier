import { REVIEW_PREPARE_ROUND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { decodeLegacyReviewStartInput, ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import type {
    WorkflowDefinitionV1} from '@happier-dev/protocol/workflows/workflowV1';
import type {
    WorkflowRunAcceptedContextV1} from '@happier-dev/protocol/workflows/actionsV1';
import type {
    WorkflowRunSummaryV1} from '@happier-dev/protocol/workflows/workflowProgressV1';
import type {
    JsonValue,
} from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows';
import { projectWorkflowCaptureMetadata, type WorkflowCaptureMetadata } from './workflowCaptureMetadata';

import { projectAcceptedWorkflowRunTarget } from './projectAcceptedWorkflowRunTarget';
import { readWorkflowEditorDraftSeed, storeWorkflowEditorDraftSeed } from './workflowEditorDraftSeed';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { workflowDefinitionPromptTitle } from './workflowBlockLabel';
import { buildWorkflowReviewRecipe } from './workflowReviewRecipe';
import { prepareWorkflowRunStartV1, projectPrivateWorkflowCopyV1 } from '@happier-dev/protocol/workflows';

/**
 * An unsaved authored copy reviewed from a Run, for saving or fresh recovery.
 *
 * D4 resolves a missing workspace by **restoring** it and resuming the same
 * Run. When restoration is impossible there is exactly one truthful remaining
 * offer: open the accepted definition as a new Run the person reviews and
 * starts themselves. This seed carries that content; it admits nothing. The
 * predecessor Run keeps its own history, results and identity, and no completed
 * work is imported into the new one.
 *
 * Like the Schedule seed, it travels through the existing temporary-data store
 * so the route carries only an opaque id — never a prompt, reference or
 * accepted input value.
 */

export type WorkflowReviewedRunSeed = Readonly<WorkflowCaptureMetadata & {
    name: string;
    description?: string;
    /** The accepted host placement, so the new Run starts where the old one ran. */
    project: WorkflowProjectTargetV1;
    /** The accepted definition with root Agent-step runtime choices pinned for a fresh admission. */
    definition: WorkflowDefinitionV1;
    /** The accepted Run-scoped runtime choice, preserved rather than defaulted. */
    executionTarget: NonNullable<WorkflowRunAcceptedContextV1['executionTarget']>;
    /** The accepted declared inputs, so the review starts from what actually ran. */
    inputs: WorkflowRunAcceptedContextV1['inputs'];
    /** Review navigation only, never reusable definition content. */
    sourceRunId: string;
    /** Exact displayed Plan hold; navigation/admission intent, never saved definition content. */
    planReview?: Readonly<{
        /** Explicit changed-proposal admission identity, otherwise the original hold id is used. */
        runId?: string;
        invocationId: string;
        expectedContentRevision: string;
        value: JsonValue;
        completeReview: boolean;
        originSessionId?: string;
    }>;
    /** Recovery provenance only. Ordinary library copies do not supersede a Run. */
    supersededRunId?: string;
    /** The exact reason code that made in-place recovery impossible. */
    reasonCode?: string;
}>;

export function buildWorkflowReviewedRunSeed(params: Readonly<{
    run: WorkflowRunSummaryV1;
    definition: WorkflowDefinitionV1;
    acceptedContext: WorkflowRunAcceptedContextV1;
    reasonCode?: string;
}>): WorkflowReviewedRunSeed {
    const { workspaceTarget, executionTarget } = params.acceptedContext;
    if (workspaceTarget === null || executionTarget === null) throw new Error('workflow_run_has_no_machine_placement');
    const prepared = prepareWorkflowRunStartV1(params);
    return {
        name: params.acceptedContext.metadata?.title ?? workflowDefinitionPromptTitle(params.definition) ?? '',
        ...(params.acceptedContext.metadata?.description === undefined
            ? {} : { description: params.acceptedContext.metadata.description }),
        ...projectWorkflowCaptureMetadata(params.acceptedContext.metadata ?? undefined),
        project: projectAcceptedWorkflowRunTarget(workspaceTarget.project),
        definition: prepared.definition,
        executionTarget,
        inputs: prepared.inputs!,
        sourceRunId: params.run.id,
        ...(params.reasonCode === undefined ? {} : {
            supersededRunId: params.run.id,
            reasonCode: params.reasonCode,
        }),
    };
}

/** Saving a composed Review authors a fresh Review start. Run recovery uses the accepted graph. */
export function buildWorkflowSaveFromRunSeed(
    params: Parameters<typeof buildWorkflowReviewedRunSeed>[0],
    options?: Readonly<{ setupOnly: true }>,
): WorkflowReviewedRunSeed {
    const { captureProvenance: _capture, sessionCaptureProvenance: _session, ...seed } = buildWorkflowReviewedRunSeed(params);
    const copy = (content: Pick<WorkflowReviewedRunSeed, 'definition' | 'inputs'>): WorkflowReviewedRunSeed => ({
        ...seed, ...projectPrivateWorkflowCopyV1({ content, acceptedContext: params.acceptedContext, setupOnly: options?.setupOnly }),
    });
    if (options?.setupOnly) return copy(seed);
    const prepare = seed.definition.blocks[0];
    if (prepare?.kind !== 'action' || prepare.actionId !== REVIEW_PREPARE_ROUND_ACTION_ID_V1) return copy(seed);
    const reviewInput = prepare.input.reviewInput;
    if (reviewInput?.kind !== 'input' || reviewInput.path?.length) return copy(seed);
    const parsed = ReviewStartInputSchema.safeParse(decodeLegacyReviewStartInput(seed.inputs[reviewInput.name]));
    if (!parsed.success) return copy(seed);

    const { reviewRound: _round, reviewReviewerId: _reviewer, reviewRoundSettlement: _settlement,
        reviewRetryFromRunId: _retry, comparisonId, ...review } = parsed.data;
    // The selector can capture a fresh comparison. A comparison selected by ID alone remains explicit.
    const recipe = buildWorkflowReviewRecipe({ ...review,
        ...(comparisonId !== undefined && (review.source === undefined || prepare.input.comparison === undefined) ? { comparisonId } : {}),
    });
    return copy(recipe);
}

const WORKFLOW_REVIEWED_RUN_SEED_KIND = 'happier.workflow-reviewed-run-seed.v1' as const;

/** Returns the opaque route parameter for a reviewed new Run. */
export function storeWorkflowReviewedRunSeed(seed: WorkflowReviewedRunSeed, accountLifetime?: ServerAccountScopeLifetime | null): string {
    return storeWorkflowEditorDraftSeed(WORKFLOW_REVIEWED_RUN_SEED_KIND, seed, accountLifetime);
}

/**
 * Reads without consuming during render. The editor consumes after commit,
 * keeping initial render retries safe without permitting history reuse.
 */
export function readWorkflowReviewedRunSeed(dataId: string, scope?: ServerAccountScope | null): WorkflowReviewedRunSeed | null {
    return readWorkflowEditorDraftSeed(WORKFLOW_REVIEWED_RUN_SEED_KIND, dataId, scope);
}
