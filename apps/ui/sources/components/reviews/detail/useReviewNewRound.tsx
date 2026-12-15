import * as React from 'react';
import { isPersonOnlyReviewRoundV1, type ReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ReviewNewRoundRefusalV1Schema, type ReviewNewRoundRefusalV1, type ReviewNewRoundScopeV1 } from '@happier-dev/protocol/reviews/reviewNewRoundScopeV1';
import type { WorkflowInvocationDetailV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useWorkflowInlineRunInvocations } from '@/components/workflows/run/useWorkflowInlineRunControls';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { Modal } from '@/modal';
import type { ReviewRoundReviewer } from '../reviewRoundReviewers';
import type { ReviewNewRoundReviewer } from './ReviewNewRoundDialog';

type Round = ReviewArtifactV1['rounds'][number];
type NativeRef = Extract<Round['runs'][number], { kind: 'execution' }>;
/** A reviewer being retried, using the same identity the opened Review names. */
export type ReviewRetriedReviewer = Pick<ReviewRoundReviewer, 'reviewerId' | 'name' | 'agentId'>;

export function projectReviewNewRoundWorkflowResult(invocations: readonly WorkflowInvocationDetailV1[]):
    Readonly<{ refusal: ReviewNewRoundRefusalV1 | null }> | null {
    const prepare = invocations.find(({ progress }) => progress.invocationPath.blockId === 'prepare'
        && progress.invocationPath.scope.length === 0);
    if (prepare?.index.lifecycle === 'failed') {
        const reason = prepare.progress.reason;
        const refusal = ReviewNewRoundRefusalV1Schema.safeParse(reason?.failureCause?.errorCode ?? reason?.code);
        return { refusal: refusal.success ? refusal.data : null };
    }
    if (prepare?.index.lifecycle === 'completed' || prepare?.index.lifecycle === 'cancelled'
        || invocations.some(({ index }) => index.parentRecordId === null && index.lifecycle === 'cancelled')) {
        return { refusal: null };
    }
    return null;
}

function ReviewNewRoundWorkflowResult(props: Readonly<{
    runId: string;
    lifetime: ServerAccountScopeLifetime;
    onSettled: (refusal: ReviewNewRoundRefusalV1 | null) => void;
}>) {
    const { runId, lifetime, onSettled } = props;
    const { byRunId } = useWorkflowInlineRunInvocations({ runIds: [runId], accountLifetime: lifetime, enabled: true });
    const invocations = byRunId.get(runId);
    React.useEffect(() => {
        const result = invocations && projectReviewNewRoundWorkflowResult(invocations);
        if (result && lifetime.isCurrent()) onSettled(result.refusal);
    }, [invocations, lifetime, onSettled]);
    return null;
}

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
    const [rangeAttempt, setRangeAttempt] = React.useState<Readonly<{
        lifetime: ServerAccountScopeLifetime;
        reviewId: string;
        roundOrdinal: number;
        outcome: { runId: string } | { refusal: ReviewNewRoundRefusalV1 };
    }> | null>(null);
    const activeRange = rangeAttempt && rangeAttempt.lifetime === execution.binding
        && rangeAttempt.reviewId === input.record?.reviewId && rangeAttempt.roundOrdinal === previous?.ordinal ? rangeAttempt : null;
    const open = React.useCallback(async (scope?: ReviewNewRoundScopeV1) => {
        if (!available || !input.record || !previous || activeRange && 'runId' in activeRange.outcome) return;
        const rangeOption = scope === undefined ? {} : { scope };
        const attempt = scope === 'new_commits' && execution.binding
            ? { lifetime: execution.binding, reviewId: input.record.reviewId, roundOrdinal: previous.ordinal } : undefined;
        const onRangeRefusal = attempt ? (refusal: ReviewNewRoundRefusalV1) => setRangeAttempt({ ...attempt, outcome: { refusal } }) : undefined;
        if (workflow && execution.binding) {
            const { WorkflowReviewNewRoundDialog } = await import('./ReviewNewRoundDialogs');
            Modal.show({ component: WorkflowReviewNewRoundDialog, props: { previousRound: previous.ordinal,
                ...rangeOption, onRangeRefusal,
                onRangeWorkflowStarted: attempt ? runId => setRangeAttempt({ ...attempt, outcome: { runId } }) : undefined,
                runId: workflow.runId, lifetime: execution.binding, execute: execution.execute } });
            return;
        }
        if (native && execution.binding) {
            const { NativeReviewNewRoundDialog } = await import('./ReviewNewRoundDialogs');
            Modal.show({ component: NativeReviewNewRoundDialog, props: { previousRound: previous.ordinal,
                ...rangeOption, onRangeRefusal,
                reference: native, lifetime: execution.binding, execute: execution.execute, people: input.people } });
            return;
        }
        const { projectReviewNewRoundStart, showReviewNewRoundDialog } = await import('./ReviewNewRoundDialog');
        showReviewNewRoundDialog({ previousRound: previous.ordinal, reviewers: input.people,
            onStart: async () => {
                const result = await execution.execute('review.new_round', { reviewId: input.record!.reviewId, ...rangeOption });
                return projectReviewNewRoundStart(result, onRangeRefusal);
            } });
    }, [activeRange, available, execution.binding, execution.execute, input.people, input.record, native, previous, workflow]);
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
    const baselineHead = previous?.state === 'completed' || previous?.state === 'partial' ? previous.reviewedHead : undefined;
    const pendingRange = activeRange && 'runId' in activeRange.outcome ? activeRange.outcome : null;
    const rangeRefusal = activeRange && 'refusal' in activeRange.outcome ? activeRange.outcome.refusal : null;
    const rangeWorkflowResult = pendingRange && activeRange ? <ReviewNewRoundWorkflowResult key={pendingRange.runId}
        runId={pendingRange.runId} lifetime={activeRange.lifetime} onSettled={refusal => {
            setRangeAttempt(attempt => attempt === activeRange ? refusal ? { ...attempt, outcome: { refusal } } : null : attempt);
        }} /> : null;
    return { available, open, baselineHead, rangeRefusal, rangeWorkflowResult, rangePending: pendingRange !== null,
        retry: retryAvailable ? retry : null, approval: execution.approval };
}
