import * as React from 'react';
import { isPersonOnlyReviewRoundV1, type ReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { Modal } from '@/modal';
import { t } from '@/text';
import type { ReviewRoundReviewer } from '../reviewRoundReviewers';
import type { ReviewNewRoundReviewer } from './ReviewNewRoundDialog';

type Round = ReviewArtifactV1['rounds'][number];
type NativeRef = Extract<Round['runs'][number], { kind: 'execution' }>;
/** A reviewer being retried, using the same identity the opened Review names. */
export type ReviewRetriedReviewer = Pick<ReviewRoundReviewer, 'reviewerId' | 'name' | 'agentId'>;

/** Repeat the opened Review through its public Action, retaining mounted approval and Account custody. */
export function useReviewNewRound(input: Readonly<{
    scope: ServerAccountScope | null;
    record: ReviewArtifactV1 | null;
    canEdit: boolean;
    people: readonly ReviewNewRoundReviewer[];
}>) {
    const execution = useMountedActionExecution(input.canEdit ? input.scope : null);
    const previous = input.canEdit ? input.record?.rounds.at(-1) : undefined;
    const personOnly = previous !== undefined && isPersonOnlyReviewRoundV1(previous);
    const native = previous?.runs.find((run): run is NativeRef => run.kind === 'execution');
    const workflow = personOnly ? undefined : previous?.runs.find(run => run.kind === 'workflow');
    const available = input.canEdit && execution.ready && previous?.state !== 'running' && (personOnly || Boolean(native || workflow));
    const open = React.useCallback(async () => {
        if (!available || !input.record || !previous) return;
        if (workflow && execution.binding) {
            const { WorkflowReviewNewRoundDialog } = await import('./ReviewNewRoundDialogs');
            Modal.show({ component: WorkflowReviewNewRoundDialog, props: { previousRound: previous.ordinal,
                runId: workflow.runId, lifetime: execution.binding, execute: execution.execute } });
            return;
        }
        if (native && execution.binding) {
            const { NativeReviewNewRoundDialog } = await import('./ReviewNewRoundDialogs');
            Modal.show({ component: NativeReviewNewRoundDialog, props: { previousRound: previous.ordinal,
                reference: native, lifetime: execution.binding, execute: execution.execute, people: input.people } });
            return;
        }
        const { showReviewNewRoundDialog } = await import('./ReviewNewRoundDialog');
        showReviewNewRoundDialog({ previousRound: previous.ordinal, reviewers: input.people,
            onStart: async () => {
                const result = await execution.execute('review.new_round', { reviewId: input.record!.reviewId });
                return result.ok ? { ok: true } : { ok: false,
                    message: resolveActionExecutionErrorMessage(result, t('common.error')) };
            } });
    }, [available, execution.binding, execution.execute, input.people, input.record, native, previous, workflow]);
    // Retrying reviewers that didn't finish starts a new round of the same Workflow with only them (`review.new_round
    // { runId, reviewerIds }`); a round its Workflow did not run has no per-reviewer retry.
    const retryAvailable = available && Boolean(workflow);
    const retry = React.useCallback(async (reviewers: readonly ReviewRetriedReviewer[]) => {
        if (!retryAvailable || !previous || !workflow || !execution.binding || reviewers.length === 0) return;
        const { WorkflowReviewNewRoundDialog } = await import('./ReviewNewRoundDialogs');
        Modal.show({ component: WorkflowReviewNewRoundDialog, props: { previousRound: previous.ordinal, runId: workflow.runId,
            lifetime: execution.binding, execute: execution.execute, retried: reviewers,
            retriedEveryone: previous.reviewerIds.every(id => reviewers.some(reviewer => reviewer.reviewerId === id)) } });
    }, [execution.binding, execution.execute, previous, retryAvailable, workflow]);
    return { available, open, retry: retryAvailable ? retry : null, approval: execution.approval };
}
