import * as React from 'react';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { buildAcceptedReviewFindingsForVerifyV1 } from '@happier-dev/protocol/reviews/reviewFindingsApplyInputV1';
import { projectReviewFindingRoots } from '@/components/reviews/finding/reviewFindingRoots';
import { formatReviewFindingLocation } from '@/components/sessions/reviews/findings/reviewFindingPresentation';
import { useReviewComments } from '@/components/sessions/reviews/findings/useReviewRunComments';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';
import type { ApprovalFieldsPresentation, ApprovalFieldsRequest } from './approvalFieldRows';

/** What applying a Review would hand over: each accepted finding by its title and place, first among the facts. */
export function ReviewApplyApprovalFields(props: Readonly<{
    request: ApprovalFieldsRequest;
    presentation: ApprovalFieldsPresentation;
    serverId: string | null;
    children: (presentation: ApprovalFieldsPresentation) => React.ReactNode;
}>) {
    const { reviewId, commentIds } = readRecord(props.request.actionArgs);
    const { binding } = useServerCredentialAccountScopeBinding(props.serverId);
    const { comments, status } = useReviewComments({ scope: binding?.scope ?? null,
        reviewId: typeof reviewId === 'string' ? reviewId : null, enabled: binding !== null });
    const value = React.useMemo(() => {
        if (typeof reviewId !== 'string') return null;
        if (status === 'idle' || status === 'loading' && comments.length === 0) return t('common.loading');
        const { rows } = projectReviewFindingRoots(reviewId, comments);
        const accepted = buildAcceptedReviewFindingsForVerifyV1(
            rows.map(({ finding, comment }) => ({ runId: comment.runId ?? comment.id, findings: [{ ...finding, id: comment.findingId ?? comment.id, comment }] })),
            comments, Array.isArray(commentIds) ? commentIds : undefined);
        return accepted.map(finding => joinHappierFacts(finding.title, formatReviewFindingLocation(finding))).join('\n') || null;
    }, [commentIds, comments, reviewId, status]);
    const presentation = React.useMemo(() => value === null ? props.presentation : { ...props.presentation, rows: [
        { kind: 'value' as const, path: 'acceptedFindings', title: t('runPage.review.findings'), value }, ...props.presentation.rows,
    ] }, [props.presentation, value]);
    return props.children(presentation);
}
