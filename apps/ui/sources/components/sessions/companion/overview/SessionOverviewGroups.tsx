import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { readSessionPresentationStateWorkStatusV1 } from '@happier-dev/protocol/sessions/awareness/presentationV1';
import { HAPPIER_WIDGET_FRAME_METRICS, HAPPIER_WORK_PANE_METRICS } from '@happier-dev/plugin-ui/presentation';

import { useDestinationPaneScopeId } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { decisionHistoryRoute } from '@/components/inbox/history/decisionHistoryRoute';
import { artifactViewRoute } from '@/components/artifacts/artifactViewRoute';
import { allResultsRoute } from '@/components/results/allResultsRoute';
import { readReturnedArtifactReference } from '@/components/results/returnedResult';
import { useReturnedItemOpener } from '@/components/results/useReturnedItemOpener';
import { useReturnedResults, type ReturnedResultsScope } from '@/components/results/useReturnedResults';
import { ResultSheet, ReturnedResults } from '@/components/results/ReturnedResults';
import { useAllowedActions } from '@/components/results/useAllowedActions';
import { describeCameBackReview, newestCameBack, returnedDocumentOf, useSessionReviews, type PlacedReviews } from '@/components/results/useFinishedReviews';
import { WaitingReviewCard } from '@/components/results/WaitingReviewCard';
import { KeptPagesGroup } from '@/components/sessions/board/kept/KeptPagesGroup';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { useSessionWorkSources, type SessionWorkSources } from '@/components/sessions/work/sessionWorkSources';
import { useSessionWorkOpeners } from '@/components/sessions/work/useSessionWorkOpeners';
import { useWorkReportContentDemand } from '@/components/sessions/work/useWorkReportContentDemand';
import { readWorkerQuestionTarget } from '@/components/sessions/work/workerQuestionChoice';
import { WorkItemRow } from '@/components/sessions/work/WorkItemRow';
import { WorkNeedsYouCard } from '@/components/sessions/work/WorkNeedsYouCard';
import { resolveWorkTitleTailStarts, type WorkItem } from '@/components/sessions/work/workProjection';
import { QuestionSendGroup } from '@/components/tools/renderers/workflow/QuestionSendGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { describeWorkStatusBucket } from '@/components/work/status/workStatusBuckets';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { Session } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';

import { SessionSummaryApprovals, SessionSummaryAsk, type SessionSummaryDestinationHandlers } from '../summary/SessionSummaryCard';
import type { SessionSummaryCardModel } from '../summary/sessionSummaryProjection';
import { AllowedActionsGroup } from './AllowedActionsGroup';
import { OverviewGroup } from './OverviewGroup';
import { useSessionOverviewGroups } from './overviewWorkGroups';

/** The newest results stand here; "All results" beside the heading has the rest. */
const CAME_BACK_ROWS = 5;

type SessionOverviewGroupsProps = Readonly<{
    address: SessionAddress;
    session: Session;
    /** The Session's own facts, held by the page around these groups. */
    summary: SessionSummaryCardModel;
    summaryDestinations?: SessionSummaryDestinationHandlers;
    /** Overview is on screen after the conversation: only then does anything here read. */
    demanded: boolean;
    testID: string;
}>;

/**
 * What the person comes back for, in one fixed order above their own items: what needs them, what didn't work, what
 * they keep here, what came back, what is in progress, what was done without asking. Every group is a view over its owner; an empty one isn't drawn.
 */
export const SessionOverviewGroups = React.memo(function SessionOverviewGroups(props: SessionOverviewGroupsProps) {
    const { address, testID } = props;
    const router = useRouter();
    const { needsYou, didntWork, ongoing } = useSessionOverviewGroups(address);
    const sources = useSessionWorkSources();
    const work = sources?.sessionId === address.sessionId && sources.serverId === address.serverId ? sources : null;
    const reported = React.useMemo(() => [...needsYou, ...didntWork], [didntWork, needsYou]);
    useWorkReportContentDemand(reported, address.serverId, props.demanded, true);
    const { openItem } = useOverviewOpeners(address, work);
    const { summary } = props;
    const approvals = summary.rows.find(row => row.kind === 'approvals')?.count ?? 0;
    const ownAsks = summary.needsYou ? 1 + summary.needsYou.moreCount : 0;
    const scope = React.useMemo((): ReturnedResultsScope => ({ kind: 'session', ...address }), [address]);
    const results = useReturnedResults(scope, { enabled: props.demanded, reuseCurrent: true, items: true });
    const reviews = useSessionReviews(address, { results: results.rows, enabled: props.demanded, limit: CAME_BACK_ROWS });
    // A reviewer's Run ends before the Home has its answer, which may ask the person.
    const answerOnItsWay = work?.projection.backgroundRuns.some(item => item.open.kind === 'agent_activity' && item.open.runId !== null
        && !ongoing.includes(item) && reviews.runs.get(item.open.runId)?.open === true) === true;
    const allowedScope = React.useMemo(() => ({ kind: 'session' as const, ...address }), [address]);
    const allowedActions = useAllowedActions(allowedScope, { enabled: props.demanded });
    const waiting = needsYou.length + approvals + ownAsks + reviews.waiting.length;
    const runsUnavailable = work?.managedRuns.refreshFailed;
    // Said only once the Reviews and the runs answered ("idle": this Home has none to ask for): an unread one may hold a question. The
    // Session's own status can know of a question before its words are read.
    const sessionWaits = summary.status !== null && readSessionPresentationStateWorkStatusV1(summary.status.state).bucket === 'needs_you';
    const nothingWaits = waiting === 0 && !sessionWaits && results.loaded && reviews.known && reviews.waitingCount === 0 && !answerOnItsWay && !runsUnavailable && (work?.managedRuns.phase === 'loaded' || work?.managedRuns.phase === 'idle');
    // A Run that reviews carries its Review's own title, and says that it is a Review.
    const reviewItems = React.useMemo(() => new Map([...didntWork, ...ongoing].flatMap((item): [WorkItem, WorkItem][] => {
        const title = item.open.kind === 'agent_activity' && item.open.runId ? reviews.runs.get(item.open.runId)?.title : null;
        return title ? [[item, { ...item, title, facts: [t('runPage.intentTitles.review')] }]] : [];
    })), [didntWork, ongoing, reviews.runs]);
    const tailStarts = React.useMemo(() => {
        const items = [...needsYou, ...didntWork, ...ongoing];
        const starts = resolveWorkTitleTailStarts(items.map(item => (reviewItems.get(item) ?? item).title));
        return new Map(items.map((item, index) => [item.key, starts[index] ?? undefined] as const));
    }, [didntWork, needsYou, ongoing, reviewItems]);
    const cardOf = (item: WorkItem, underDidntWork?: boolean) => (
        <ResultSheet key={item.key}><View style={styles.row}><WorkItemRow item={reviewItems.get(item) ?? item} flat underDidntWork={underDidntWork} titleTailStart={tailStarts.get(item.key)} onOpen={openItem} /></View></ResultSheet>
    );

    // Earlier answers stay one press away, on whichever group comes first. A failure is never under a line that reassures.
    const history = { testID: `${testID}-history`, label: t('inbox.work.history.open'), onPress: () => router.push(decisionHistoryRoute(address) as never) };

    return (
        <View testID={testID} style={styles.groups}>
            {waiting > 0 ? (
                <OverviewGroup testID={`${testID}-needs-you`} title={describeWorkStatusBucket('needs_you')} history={history}>
                    {summary.needsYou ? (
                        <SessionSummaryAsk ask={summary.needsYou} session={props.session} serverId={address.serverId} readOnly={false} testID={testID} />
                    ) : null}
                    <SessionSummaryApprovals model={summary} destinations={props.summaryDestinations} testID={testID} />
                    {needsYou.map((item, index) => {
                        const target = readWorkerQuestionTarget(item, address);
                        // Blocked work has no question to answer here: its row opens where it can go on.
                        return target
                            ? <QuestionSendGroup key={item.key}><WorkNeedsYouCard item={item} {...target} onOpen={openItem} onPage
                                // One question at a time stands open, so what else happened stays in sight.
                                startsFolded={index > 0 || ownAsks > 0} /></QuestionSendGroup>
                            : cardOf(item);
                    })}
                    {reviews.waiting.map(review => <WaitingReviewCard key={review.key} review={review} testID={`${testID}-needs-you:${review.key}`} />)}
                </OverviewGroup>
            ) : nothingWaits && didntWork.length === 0 ? <OverviewGroup testID={`${testID}-nothing-waits`} title={t('sessionCompanion.overview.nothingNeedsYou')} history={history} /> : null}
            {didntWork.length > 0 ? (
                <OverviewGroup testID={`${testID}-didnt-work`} title={t('sessionCompanion.overview.didntWork')} history={waiting > 0 ? undefined : history}>
                    {didntWork.map(item => cardOf(item, true))}
                </OverviewGroup>
            ) : null}
            <KeptPagesGroup serverId={address.serverId} sessionId={address.sessionId} enabled={props.demanded} pictures="small" testID={`${testID}-kept`} />
            <CameBackGroup address={address} results={results} reviews={reviews} testID={`${testID}-came-back`} />
            {ongoing.length > 0 || runsUnavailable ? (
                <OverviewGroup testID={`${testID}-in-progress`} title={t('inbox.actionOperations.sections.inProgress')}>
                    {ongoing.map(item => cardOf(item))}
                    {runsUnavailable && work ? (
                        <SurfaceStateCard testID={`${testID}-runs-unavailable`} size="line" kind="error" title={t('common.unavailable')}
                            action={{ label: t('common.retry'), onPress: work.managedRuns.retry }} />
                    ) : null}
                </OverviewGroup>
            ) : null}
            <AllowedActionsGroup actions={allowedActions} testID={`${testID}-done-without-asking`} />
        </View>
    );
});

function useOverviewOpeners(address: SessionAddress, work: SessionWorkSources | null) {
    const scopeId = useDestinationPaneScopeId(createSessionPaneScopeId(address.sessionId, address.serverId));
    return useSessionWorkOpeners({
        sessionId: address.sessionId, serverId: address.serverId, scopeId,
        subagents: work?.agentActivity.subagents ?? [], agentActivity: work?.agentActivity ?? null,
    });
}

/** Kept results and finished Reviews of this conversation, newest first, each opening the edition or round that is meant. */
function CameBackGroup({ address, results, reviews, testID }: Readonly<{
    address: SessionAddress; results: ReturnType<typeof useReturnedResults>; reviews: PlacedReviews; testID: string;
}>) {
    const router = useRouter();
    const { rows, failed, retry } = results;
    const references = React.useMemo(() => rows.slice(0, CAME_BACK_ROWS).map(row => readReturnedArtifactReference(row.artifact, row.returnedVersion)), [rows]);
    const itemOf = useReturnedItemOpener(address.serverId, references);
    const items = React.useMemo(() => newestCameBack(rows.slice(0, CAME_BACK_ROWS).map((row, index) => ({
        key: row.key,
        testID: `${testID}:${row.key}`,
        reference: references[index]!,
        cameBack: { at: row.returned.at },
        review: describeCameBackReview(row, reviews.outcomes.get(row.key)),
        onOpen: () => {
            router.push(artifactViewRoute(row.key, { serverId: row.serverId, bodyVersion: row.returnedVersion }) as never);
            return true;
        },
        ...itemOf(references[index]!),
    })), reviews.rounds.map(round => ({
        key: round.key,
        testID: `${testID}:${round.key}`,
        reference: round.reference,
        documentId: returnedDocumentOf(rows, round),
        cameBack: { at: round.at },
        onOpen: () => {
            router.push(round.route as never);
            return true;
        },
    })), CAME_BACK_ROWS), [itemOf, references, reviews.outcomes, reviews.rounds, router, rows, testID]);
    const missing = failed || reviews.failed;
    if (items.length === 0 && !missing) return null;
    return (
        <OverviewGroup testID={testID} title={t('sessionCompanion.overview.cameBack')} all={items.length > 0 ? {
            testID: `${testID}-all`, label: t('sessionWork.allResults.title'), onPress: () => router.push(allResultsRoute(address) as never),
        } : undefined}>
            {items.length > 0 ? <ReturnedResults items={items} serverId={address.serverId} layout="cards" pictures="small" /> : null}
            {missing ? (
                <SurfaceStateCard testID={`${testID}-failed`} size="line" kind="error" title={t('sessionWork.allResults.failedTitle')}
                    action={{ label: t('common.retry'), onPress: () => { if (failed) retry(); if (reviews.failed) reviews.retry(); } }} />
            ) : null}
        </OverviewGroup>
    );
}

const styles = StyleSheet.create(theme => ({
    // Headings and rows start where the page's own text starts; a sheet reaches past it, as on every page.
    // The person's own items follow at the distance the groups keep from each other.
    groups: {
        marginHorizontal: HAPPIER_WIDGET_FRAME_METRICS.plainInsetPx - HAPPIER_WORK_PANE_METRICS.rowInsetPx,
        paddingBottom: theme.space.s10,
    },
    // A pane's row on its own card keeps the card's edge from its words.
    row: { padding: theme.space.s4 },
}));
