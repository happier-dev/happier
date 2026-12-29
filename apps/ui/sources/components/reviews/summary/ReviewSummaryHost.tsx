import * as React from 'react';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { HomeReachabilityGate } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import { useReviewDetail } from '../useReviewDetail';
import { ReviewReadFailure } from '../ReviewReadFailure';
import { projectReviewGlance } from '../detail/reviewGlance';
import { reviewRoundCrew } from '../reviewRoundReviewers';
import { ReviewSummary, type ReviewSummaryProps } from './ReviewSummary';

/** One opened embedded Review; metadata and comments keep their existing Account-bound readers. */
export function ReviewSummaryHost(props: Readonly<{
    reviewId: string;
    scope?: ServerAccountScope | null;
    subject?: string | null;
    rows?: ReviewSummaryProps['rows'];
    transcriptGlance?: ReviewSummaryProps['glance'];
    more?: ReviewSummaryProps['more'];
    reviewers?: ReviewSummaryProps['reviewers'];
    onOpenReview?: () => void;
    footerAction?: ReviewSummaryProps['footerAction'];
    workflowFailureCode?: string | null;
    workflowTranscript?: boolean;
    /** Where the running reviewers' own tools are, from the host that knows their runs. */
    progress?: readonly string[];
}>): React.ReactElement {
    const detail = useReviewDetail(props.reviewId, { scope: props.scope });
    // Only the opened Review says who works on it, and only a running one is named after them.
    const running = detail.data?.review.state === 'running' ? detail.data : null;
    useReviewDetail(props.reviewId, { scope: props.scope, enabled: running !== null, includeRecord: true });
    const runningRound = running?.record?.rounds.find(round => round.ordinal === running.review.currentRoundOrdinal);
    const readingCrew = running !== null && running.record === undefined && !detail.error;
    const metadataGlance = readingCrew ? null : projectReviewGlance(undefined, detail.data?.review ?? null,
        { ...(runningRound ? { crew: reviewRoundCrew(runningRound) } : {}), needsYou: detail.data?.human.needsYou, workflowFailureCode: props.workflowFailureCode,
            workflowTranscript: props.workflowTranscript, progress: props.progress });
    const glance = metadataGlance ?? (detail.error ? props.transcriptGlance : undefined);
    const relevantServerIds = detail.scope ? [detail.scope.serverId] : [];
    if (!glance) return <HomeReachabilityGate variant="line" relevantServerIds={relevantServerIds}>
        {detail.error ? <ReviewReadFailure failure={detail.error} onRetry={detail.refresh} serverId={detail.scope?.serverId} />
            : <SurfaceStateCard kind="loading" title={t('common.loading')} />}
    </HomeReachabilityGate>;
    return <>
        <ReviewSummary subject={props.subject ?? null} glance={glance} rows={props.rows ?? []}
            more={props.more} reviewers={props.reviewers ?? []}
            {...(props.onOpenReview ? { onOpenReview: props.onOpenReview } : {})} footerAction={props.footerAction} />
        <HomeReachabilityGate variant="line" presentation="inline" relevantServerIds={relevantServerIds}>
            {detail.error ? <ReviewReadFailure testID="review-summary:retry" size={metadataGlance ? 'line' : undefined}
                failure={detail.error} onRetry={detail.refresh} serverId={detail.scope?.serverId} /> : null}
        </HomeReachabilityGate>
    </>;
}
