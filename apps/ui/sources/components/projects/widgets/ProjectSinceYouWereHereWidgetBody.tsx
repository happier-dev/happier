import * as React from 'react';
import { useSessionListIdentityDisplay } from '@/components/sessions/shell/SessionListIdentity';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS, HAPPIER_WORK_PANE_METRICS } from '@happier-dev/plugin-ui/presentation';
import { readSessionManagerSessionIdV1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { artifactViewRoute } from '@/components/artifacts/artifactViewRoute';
import { resolveInboxItemPageRoute } from '@/components/inbox/inboxItemFocus';
import { decisionHistoryRoute } from '@/components/inbox/history/decisionHistoryRoute';
import { InboxRelativeTime } from '@/components/inbox/InboxRelativeTime';
import { InboxWorkRow } from '@/components/inbox/InboxWorkRow';
import { QuestionsLeftToYou } from '@/components/inbox/lead/QuestionsLeftToYou';
import { InboxWorkItemRow, type InboxFailureRepeat } from '@/components/inbox/workGroups/InboxWorkItemRow';
import { describeVisit, useLastProjectVisit } from '@/components/projects/overview/sinceYouWereHere/projectVisits';
import { useFailureRepeats } from '@/components/projects/overview/sinceYouWereHere/useFailureRepeats';
import { useProjectSinceYouWereHere, type ProjectSinceYouWereHereRow } from '@/components/projects/overview/sinceYouWereHere/useProjectSinceYouWereHere';
import { allResultsRoute } from '@/components/results/allResultsRoute';
import { readReturnedArtifactReference } from '@/components/results/returnedResult';
import { useAllowedActions } from '@/components/results/useAllowedActions';
import { useReturnedRunsRead } from '@/components/results/returnedRunName';
import { useReturnedItemOpener } from '@/components/results/useReturnedItemOpener';
import { useReturnedResults, type ReturnedResultsScope } from '@/components/results/useReturnedResults';
import { ResultSheet, ReturnedResults } from '@/components/results/ReturnedResults';
import { describeCameBackReview, newestCameBack, returnedDocumentOf, useProjectReviews } from '@/components/results/useFinishedReviews';
import { WaitingReviewCard } from '@/components/results/WaitingReviewCard';
import { KeptPagesSection } from '@/components/sessions/board/kept/KeptPagesGroup';
import { useKeptPages } from '@/components/sessions/board/kept/useKeptPages';
import { AllowedActionsGroup } from '@/components/sessions/companion/overview/AllowedActionsGroup';
import { OverviewGroup, OverviewRowCard } from '@/components/sessions/companion/overview/OverviewGroup';
import { resolveExecutionRunStatusPresentation } from '@/components/sessions/agents/presentation/sessionAgentActivityPresentation';
import { useConversationName } from '@/components/sessions/presentation/useConversationName';
import { ExecutionRunAgentMark } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { resolveExecutionRunAgentMarkId } from '@/components/sessions/runs/resolveExecutionRunBackendLabel';
import { resolveExecutionRunTitle } from '@/components/sessions/runs/resolveExecutionRunTitle';
import { WORKER_KIND_GLYPHS } from '@/components/sessions/work/workerKindGlyphs';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { describeWorkStatusBucket } from '@/components/work/status/workStatusBuckets';
import { useWidgetFrameBodyCaption } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { useWidgetFrameResourceActivity } from '@/components/widgets/frame/widgetFrameResourceActivity';
import { InboxWorkProjectionBoundary } from '@/hooks/inbox/useInboxWorkProjection';
import type { ProjectSurfaceTargetV1 } from '@/sync/domains/widgets/projectWidgetAreaContext';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

type ProjectResultsScope = Extract<ReturnedResultsScope, { kind: 'project' }>;

/** What one group shows here; the way beside its heading has the rest. */
const GROUP_ROWS = 3;
/** The Agent mark's tile, as in the Work rows. */
const RUN_MARK_SIZE = 28;

/**
 * "Since you were here": what a Project asks for when the person comes back, over all its Sessions and Runs. The
 * same order as a Session's Overview; every group is a view over its owner, and an empty one isn't drawn.
 */
export function ProjectSinceYouWereHereWidgetBody({ target, serverId, testID }: Readonly<{
    target: ProjectSurfaceTargetV1;
    serverId: string;
    testID: string;
}>) {
    const presented = useLayoutPresentationActive();
    const { checkout, projectKey } = target;
    const scope = React.useMemo((): ProjectResultsScope => ({ kind: 'project', serverId, projectKey }), [projectKey, serverId]);
    if (!checkout) return <SurfaceStateCard kind="loading" size="line" title={t('common.loading')} />;
    return (
        <InboxWorkProjectionBoundary enabled={presented}>
            <Groups workspaceRef={checkout} scope={scope} presented={presented} testID={testID} />
        </InboxWorkProjectionBoundary>
    );
}

function Groups({ workspaceRef, scope, presented, testID }: Readonly<{
    workspaceRef: WorkspaceRefV1;
    scope: ProjectResultsScope;
    presented: boolean;
    testID: string;
}>) {
    const router = useRouter();
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    const pictures = phone ? 'small' : 'regular';
    const { serverId } = scope;
    const { needsYou, didntWork, belongsToProject, sessionIds, loading, failedSources, retry } = useProjectSinceYouWereHere({ workspaceRef, enabled: presented });
    const waitingWork = React.useMemo(() => [{ items: needsYou.filter(row => 'kind' in row) }], [needsYou]);
    const results = useReturnedResults(scope, { enabled: presented, reuseCurrent: true, items: true });
    const navigate = React.useCallback((route: string) => { router.push(route as never); }, [router]);
    const shown = React.useMemo(() => results.rows.slice(0, GROUP_ROWS), [results.rows]);
    useReturnedRunsRead(shown, presented);
    const keptHere = React.useCallback((sessionId: string) => belongsToProject({ serverId, sessionId }), [belongsToProject, serverId]);
    const reviews = useProjectReviews({ serverId, projectKey: scope.projectKey, sessionIds, results: results.rows, enabled: presented, limit: GROUP_ROWS });
    const references = React.useMemo(() => shown.map(row => readReturnedArtifactReference(row.artifact, row.returnedVersion)), [shown]);
    const itemOf = useReturnedItemOpener(serverId, references);
    const items = React.useMemo(() => newestCameBack(shown.map((row, index) => ({
        key: row.key,
        testID: `${testID}.cameBack.${row.key}`,
        reference: references[index]!,
        cameBack: { at: row.returned.at, by: row.returned.by, to: { serverId: row.serverId, sessionId: row.returned.forSessionId ?? row.returned.by.sessionId ?? null } },
        review: describeCameBackReview(row, reviews.outcomes.get(row.key)),
        onOpen: () => {
            navigate(artifactViewRoute(row.key, { serverId: row.serverId, bodyVersion: row.returnedVersion }));
            return true;
        },
        ...itemOf(references[index]!),
    })), reviews.rounds.map(round => ({
        key: round.key,
        testID: `${testID}.cameBack.${round.key}`,
        reference: round.reference,
        documentId: returnedDocumentOf(shown, round),
        cameBack: { at: round.at, to: { serverId, sessionId: round.sessionId } },
        onOpen: () => {
            navigate(round.route);
            return true;
        },
    })), GROUP_ROWS), [itemOf, navigate, references, reviews.outcomes, reviews.rounds, serverId, shown, testID]);
    const allowedScope = React.useMemo(() => ({ kind: 'project' as const, serverId, sessionIds }), [serverId, sessionIds]);
    const allowedActions = useAllowedActions(allowedScope, { enabled: presented });
    const kept = useKeptPages({ serverId, belongs: keptHere, enabled: presented });
    const waiting = loading || !results.loaded || kept.loading || reviews.loading;
    useWidgetFrameResourceActivity(waiting);
    const failed = failedSources.length > 0 || results.failed || reviews.failed;
    const repeats = useFailureRepeats(didntWork, navigate, presented);
    const waitingCount = needsYou.length + reviews.waitingCount;
    // A Review counts as soon as the Home names it; its row comes once it is opened. No heading stands alone until then.
    const asks = waitingCount > GROUP_ROWS || needsYou.length + reviews.waiting.length > 0;
    const empty = waitingCount + repeats.rows.length + kept.entries.length + items.length === 0;
    const nothingDone = allowedActions.entries.length === 0 && !allowedActions.loading && !allowedActions.failed;
    const lastVisit = useLastProjectVisit(scope, presented);
    useWidgetFrameBodyCaption(lastVisit === null ? false : describeVisit(lastVisit, Date.now()));
    const [allFailures, showAllFailures] = React.useState(false);

    if (empty && waiting && !failed) return <SurfaceStateCard testID={`${testID}.empty`} size="line" kind="loading" title={t('common.loading')} />;
    const history = {
        testID: `${testID}.history`, label: t('inbox.work.history.open'),
        onPress: () => navigate(decisionHistoryRoute({ serverId, workspaceRefId: workspaceRef.id })),
    };
    const failures = allFailures ? repeats.rows : repeats.rows.slice(0, GROUP_ROWS);
    return (
        <View testID={testID} style={[styles.groups, phone && styles.groupsOnPhone]}>
            {asks ? (
                <OverviewGroup testID={`${testID}.needsYou`} title={describeWorkStatusBucket('needs_you')} history={history}>
                    {waitingCount > GROUP_ROWS ? (
                        // Many questions are answered in the Inbox: one card keeps what else happened in sight.
                        <OverviewRowCard><InboxWorkRow testID={`${testID}.needsYou.inbox`} mark={<Icon name="tray" size={18} />}
                            title={t('sessionCompanion.overview.waitInInbox', { count: waitingCount })} onPress={() => navigate('/inbox')}
                            trailingAccessory={<Icon name="caret-right" size={15} color={theme.colors.text.primary} />} /></OverviewRowCard>
                    ) : <><QuestionsLeftToYou serverId={serverId} groups={waitingWork}>{needsYou.map(row => <ResultSheet key={rowKey(row)}><WaitingRow row={row} serverId={serverId} navigate={navigate} /></ResultSheet>)}</QuestionsLeftToYou>
                        {reviews.waiting.map(review => <WaitingReviewCard key={review.key} review={review} testID={`${testID}.needsYou.${review.key}`} />)}</>}
                </OverviewGroup>
            ) : waiting || waitingCount > 0 || failedSources.length > 0 || reviews.failed || failures.length > 0 ? null : (
                // Said only once every source answered, and never above a failure. Earlier answers stay one press away.
                <OverviewGroup testID={`${testID}.empty`} title={t('sessionCompanion.overview.nothingNeedsYou')} history={history}>
                    {empty && !failed && nothingDone ? <Text variant="body" style={styles.quiet}>{lastVisit === null ? t('sessionCompanion.overview.nothingHappened')
                        : t('sessionCompanion.overview.nothingHappenedSince', { when: describeVisit(lastVisit, Date.now()) })}</Text> : null}
                </OverviewGroup>
            )}
            {failures.length > 0 ? (
                <OverviewGroup testID={`${testID}.didntWork`} title={t('sessionCompanion.overview.didntWork')} history={asks ? undefined : history}
                    all={failures.length < repeats.rows.length ? {
                        testID: `${testID}.didntWork.all`, label: t('sessionCompanion.overview.showAll', { count: repeats.rows.length }),
                        onPress: () => showAllFailures(true),
                    } : undefined}>
                    {failures.map(row => <OverviewRowCard key={rowKey(row)}><WaitingRow row={row} repeat={repeats.repeatOf(row)} serverId={serverId} navigate={navigate} /></OverviewRowCard>)}
                </OverviewGroup>
            ) : null}
            {kept.entries.length > 0 ? <KeptPagesSection pages={kept.entries} pictures={pictures} testID={`${testID}.kept`} /> : null}
            {items.length > 0 ? (
                <OverviewGroup testID={`${testID}.cameBack`} title={t('sessionCompanion.overview.cameBack')} all={{
                    testID: `${testID}.allResults`, label: t('sessionWork.allResults.title'),
                    onPress: () => navigate(allResultsRoute({ serverId, workspaceRefId: workspaceRef.id })),
                }}>
                    <ReturnedResults items={items} serverId={serverId} layout="cards" pictures={pictures} />
                </OverviewGroup>
            ) : null}
            {failed ? (
                // What could be read stays usable; only the rest is missing.
                <View style={styles.failed}>
                    <SurfaceStateCard testID={`${testID}.failed`} size="line" kind="error" title={t('projects.widgets.sinceYouWereHerePartly')}
                        action={{ label: t('common.retry'), onPress: () => { if (failedSources.length > 0) retry(); if (results.failed) results.retry(); if (reviews.failed) reviews.retry(); } }} />
                </View>
            ) : null}
            <AllowedActionsGroup actions={allowedActions} namesConversation testID={`${testID}.doneWithoutAsking`} />
        </View>
    );
}

function rowKey(row: ProjectSinceYouWereHereRow): string {
    return 'kind' in row ? row.key : `run:${row.run.runId}`;
}

/** The Inbox's own rows: a question is answered here with its card, everything else opens its place. */
function WaitingRow({ row, repeat, serverId, navigate }: Readonly<{ row: ProjectSinceYouWereHereRow; repeat?: InboxFailureRepeat; serverId: string; navigate: (route: string) => void }>) {
    const identityDisplay = useSessionListIdentityDisplay();
    const { theme } = useUnistyles();
    // Several conversations hand out the same work: the row names the one it belongs to.
    const candidate = 'kind' in row && row.kind === 'session' ? row.entry.candidate : null;
    const leadName = useConversationName(candidate?.address?.serverId ?? serverId,
        candidate && readSessionManagerSessionIdV1(candidate.presentationSource?.relations ?? candidate.session));
    if ('kind' in row) {
        return <InboxWorkItemRow item={row} reportsToTitle={leadName} spansHomes={false} workflowServerId={serverId} automationServerId={serverId}
            identityDisplay={identityDisplay} presentation="popover" placeInHeader repeat={repeat} navigate={navigate} settle={NOT_OFFERED} setReminder={NOT_OFFERED} />;
    }
    const { run, address } = row;
    const { workStatus } = resolveExecutionRunStatusPresentation(run);
    const itemID = `project-since.run.${run.runId}`;
    return <InboxWorkRow testID={itemID} narrow title={resolveExecutionRunTitle(run)} facts={[workStatus.word]}
        mark={<ExecutionRunAgentMark agentId={resolveExecutionRunAgentMarkId(run.backendTarget, theme)} iconName={WORKER_KIND_GLYPHS.execution_run} size={RUN_MARK_SIZE} />}
        time={<InboxRelativeTime timestamp={run.finishedAtMs ?? run.startedAtMs} />}
        onPress={() => navigate(resolveInboxItemPageRoute({ kind: 'execution_run', id: run.runId, ...address }))} />;
}

/** The compact row has no menu, so Settle and Snooze stay in the Inbox. */
const NOT_OFFERED = async () => {};

const styles = StyleSheet.create(theme => ({
    // Headings and cards start where the widget's own title starts, the first one close under it.
    groups: { marginTop: theme.space.s2 - HAPPIER_PAGE_METRICS.sectionHeadingGapAbovePx, marginHorizontal: -HAPPIER_WORK_PANE_METRICS.rowInsetPx },
    // The widget stands open there: its title has no card's room under it.
    groupsOnPhone: { marginTop: theme.space.s10 - HAPPIER_PAGE_METRICS.sectionHeadingGapAbovePx },
    quiet: { color: theme.colors.text.secondary },
    failed: { paddingHorizontal: HAPPIER_WORK_PANE_METRICS.rowInsetPx },
}));
