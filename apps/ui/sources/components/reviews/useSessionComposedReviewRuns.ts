import * as React from 'react';
import { REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1, type ReviewListItemV1 } from '@happier-dev/protocol/reviews/reviewListV1';

import { useStableValueBySignature } from '@/components/sessions/transcript/items/stableValueBySignature';
import type { SessionComposedReviewRun } from '@/components/sessions/transcript/turnGrouping/workflowTranscriptTurns';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';

import { useReviewListItems } from './useReviewList';

const NO_RUNS: readonly SessionComposedReviewRun[] = Object.freeze([]);

/**
 * The Workflow Runs of Reviews this Session started that compose their reviewers, read through the Review
 * owner's source-Session association. `review.start` runs one executable reviewer inside the Session, and that
 * Run publishes its own result card. A composed start runs every reviewer detached in its own Workflow
 * (`workflowRunId`), so the transcript places that Run's fold at the round's `sourceSessionSeq`. A
 * Workflow-created Review (`sourceKind: 'workflow'`) belongs to its Workflow's fold. One bounded list read
 * while the transcript is presented; pushed Review Artifact changes refresh it. A failed read places nothing,
 * and the next push or reopen recovers.
 */
export function useSessionComposedReviewRuns(params: Readonly<{
    sessionId: string;
    serverId: string | null | undefined;
    enabled: boolean;
}>): readonly SessionComposedReviewRun[] {
    const { binding } = useServerCredentialAccountScopeBinding(params.serverId ?? null);
    const scope = binding?.scope ?? null;
    const request = React.useMemo(() => ({ sourceSessionId: params.sessionId, sourceKind: 'direct' as const,
        limit: REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1 }), [params.sessionId]);
    const items = useReviewListItems(request, { scope, enabled: params.enabled && scope !== null });
    const runs = React.useMemo(() => selectComposedReviewRuns(items, params.sessionId), [items, params.sessionId]);
    // Equal lists keep one identity, so an equal push does not re-derive the transcript membership.
    return useStableValueBySignature(runs, runs.map(run => `${run.runId}@${run.sourceSessionSeq}`).join('\n'));
}

function selectComposedReviewRuns(items: readonly ReviewListItemV1[] | null | undefined, sessionId: string): readonly SessionComposedReviewRun[] {
    const runs: SessionComposedReviewRun[] = [];
    for (const item of items ?? []) {
        if (item.sourceSessionId !== sessionId || item.sourceKind !== 'direct') continue;
        if (typeof item.workflowRunId !== 'string' || typeof item.sourceSessionSeq !== 'number') continue;
        runs.push({ runId: item.workflowRunId, sourceSessionSeq: item.sourceSessionSeq });
    }
    return runs.length === 0 ? NO_RUNS : runs;
}
