import * as React from 'react';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { buildAcceptedReviewFindingsForVerifyV1 } from '@happier-dev/protocol/reviews/reviewFindingsApplyInputV1';
import { reviewTriageNeedsDecisionV1 } from '@happier-dev/protocol/reviews/reviewTriageStatus';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { projectReviewFindingRoots } from '@/components/reviews/finding/reviewFindingRoots';
import { formatReviewFindingLocation } from '@/components/sessions/reviews/findings/reviewFindingPresentation';
import { useReviewComments } from '@/components/sessions/reviews/findings/useReviewRunComments';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';
import { artifactResourceRoute } from '@/utils/url/resourceRoute';
import type { ApprovalFieldRow, ApprovalFieldsPresentation, ApprovalFieldsRequest } from './approvalFieldRows';

/**
 * What applying a Review would hand over: each accepted finding by its title and place, first among the facts. Findings
 * nobody has decided yet follow, with the way to choose them: approving hands over only what is accepted by then.
 */
export function ReviewApplyApprovalFields(props: Readonly<{
    request: ApprovalFieldsRequest;
    presentation: ApprovalFieldsPresentation;
    serverId: string | null;
    onPage: boolean;
    children: (presentation: ApprovalFieldsPresentation) => React.ReactNode;
}>) {
    const router = useRouter();
    const { reviewId, commentIds } = readRecord(props.request.actionArgs);
    const { binding } = useServerCredentialAccountScopeBinding(props.serverId);
    const { comments, status, cursor, loadMoreFailed } = useReviewComments({ scope: binding?.scope ?? null,
        reviewId: typeof reviewId === 'string' ? reviewId : null, enabled: binding !== null, loadAll: true });
    const facts = React.useMemo((): readonly ApprovalFieldRow[] => {
        if (typeof reviewId !== 'string') return [];
        const row = (path: string, title: string, value: string, note?: string): ApprovalFieldRow =>
            ({ kind: 'value', path, title, value, lead: true, ...(note ? { note } : {}) });
        if (status === 'failed' || loadMoreFailed) {
            return [row('acceptedFindings', t('runPage.review.findings'), t('common.requestFailed'))];
        }
        if (status !== 'loaded' || cursor != null) {
            return [row('acceptedFindings', t('runPage.review.findings'), t('common.loading'))];
        }
        const { rows } = projectReviewFindingRoots(reviewId, comments);
        const selected = Array.isArray(commentIds) ? commentIds : undefined;
        const name = (finding: Parameters<typeof formatReviewFindingLocation>[0] & Readonly<{ title: string }>) =>
            joinHappierFacts(finding.title, formatReviewFindingLocation(finding));
        const accepted = buildAcceptedReviewFindingsForVerifyV1(
            rows.map(({ finding, comment }) => ({ runId: comment.runId ?? comment.id, findings: [{ ...finding, id: comment.findingId ?? comment.id, comment }] })),
            comments, selected);
        const undecided = rows.filter(({ comment }) => (!selected || selected.includes(comment.id))
            && reviewTriageNeedsDecisionV1(comment.reviewTriageStatus, comment.state, Boolean(comment.tombstone)));
        return [
            ...(accepted.length ? [row('acceptedFindings', t('runPage.review.findings'), accepted.map(name).join('\n'))] : []),
            ...(undecided.length ? [row('undecidedFindings', t('reviewWalkthrough.detail.glanceToDecide', { count: undecided.length }),
                undecided.map(({ finding }) => name(finding)).join('\n'),
                t('reviewWalkthrough.detail.applyChooseFirst', { choice: t('session.reviewFindings.status.accept') }))] : []),
        ];
    }, [commentIds, comments, cursor, loadMoreFailed, reviewId, status]);
    const presentation = React.useMemo(() => facts.length === 0 ? props.presentation
        : { ...props.presentation, rows: [...facts, ...props.presentation.rows] }, [facts, props.presentation]);
    const openReview = typeof reviewId === 'string' && facts.some(fact => fact.path === 'undecidedFindings')
        ? <TextLinkButton testID="approvals.review-open" size="row" tone="strong" label={t('reviewWalkthrough.detail.openReview')}
            onPress={() => router.push(artifactResourceRoute({ kind: 'artifact', artifactId: reviewId }, props.serverId ?? undefined) as never)} /> : null;
    return <>
        {props.children(presentation)}
        {openReview && props.onPage ? <ItemGroup><SectionContentRow>{openReview}</SectionContentRow></ItemGroup> : openReview}
    </>;
}
