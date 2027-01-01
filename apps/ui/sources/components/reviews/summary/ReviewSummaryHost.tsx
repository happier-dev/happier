import * as React from 'react';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { HomeReachabilityGate } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import { useReviewDetail } from '../useReviewDetail';
import { ReviewReadFailure } from '../ReviewReadFailure';
import { useSharePrincipalNames } from '@/components/sharing/sharePrincipalNames';
import { projectReviewGlance } from '../detail/reviewGlance';
import { awaitedPrincipals, presentRequiredPeopleWaiting } from '../detail/reviewRequiredPeople';
import { ReviewerSignInLink } from '../ReviewerSignInLink';
import { projectReviewRoundReviewers, reviewRosterOf, reviewRoundCrew, reviewRoundFailureReason } from '../reviewRoundReviewers';
import { useReviewRoundSignInRoutes } from '../useReviewRoundSignInRoutes';
import { ReviewSummary, type ReviewSummaryProps } from './ReviewSummary';

/** One opened embedded Review; metadata and comments keep their existing Account-bound readers. */
export function ReviewSummaryHost(props: Readonly<{
    reviewId: string;
    scope?: ServerAccountScope | null;
    subject?: string | null;
    rows?: ReviewSummaryProps['rows'];
    transcriptGlance?: ReviewSummaryProps['glance'];
    /** How the Review's fixes and rounds ended, from the host that knows their Run; it speaks before the counts. */
    settledGlance?: ReviewSummaryProps['glance'];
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
    // Only the opened Review says who works on a running round, and why a failed one stopped.
    const told = detail.data?.review.state === 'running' || detail.data?.review.state === 'failed' ? detail.data : null;
    useReviewDetail(props.reviewId, { scope: props.scope, enabled: told !== null, includeRecord: true });
    const round = told?.record?.rounds.find(item => item.ordinal === told.review.currentRoundOrdinal);
    const reviewers = round?.state === 'failed' ? projectReviewRoundReviewers(round, undefined, reviewRosterOf(told?.record?.rounds ?? [])) : undefined;
    const signInRoute = useReviewRoundSignInRoutes(props.reviewId, round, reviewers, detail.lifetime).values().next().value;
    const readingRecord = told !== null && told.record === undefined && !detail.error;
    const awaited = awaitedPrincipals(detail.data?.human);
    const { names } = useSharePrincipalNames(awaited.length > 0 ? awaited : null, detail.scope?.serverId ?? null);
    const metadataGlance = readingRecord ? null : projectReviewGlance(undefined, detail.data?.review ?? null,
        { ...(round ? { crew: reviewRoundCrew(round) } : {}), failureReason: reviewRoundFailureReason(reviewers), needsYou: detail.data?.human.needsYou,
            waitingFor: presentRequiredPeopleWaiting(detail.data?.human, names), workflowFailureCode: props.workflowFailureCode,
            workflowTranscript: props.workflowTranscript, progress: props.progress });
    const glance = props.settledGlance ?? metadataGlance ?? (detail.error ? props.transcriptGlance : undefined);
    const relevantServerIds = detail.scope ? [detail.scope.serverId] : [];
    if (!glance) return <HomeReachabilityGate variant="line" relevantServerIds={relevantServerIds}>
        {detail.error ? <ReviewReadFailure failure={detail.error} onRetry={detail.refresh} serverId={detail.scope?.serverId} />
            : <SurfaceStateCard kind="loading" title={t('common.loading')} />}
    </HomeReachabilityGate>;
    return <>
        <ReviewSummary subject={props.subject ?? null} glance={glance} rows={props.rows ?? []}
            more={props.more} reviewers={props.reviewers ?? []}
            {...(props.onOpenReview ? { onOpenReview: props.onOpenReview } : {})} footerAction={signInRoute ? <>
                <ReviewerSignInLink testID="review-summary:sign-in" route={signInRoute} />{props.footerAction}
            </> : props.footerAction} />
        <HomeReachabilityGate variant="line" presentation="inline" relevantServerIds={relevantServerIds}>
            {detail.error ? <ReviewReadFailure testID="review-summary:retry" size={metadataGlance ? 'line' : undefined}
                failure={detail.error} onRetry={detail.refresh} serverId={detail.scope?.serverId} /> : null}
        </HomeReachabilityGate>
    </>;
}
