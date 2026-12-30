import * as React from 'react';
import { useSessionListIdentityDisplay } from '@/components/sessions/shell/SessionListIdentity';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_WIDGET_FRAME_METRICS, HAPPIER_WORK_PANE_METRICS } from '@happier-dev/plugin-ui/presentation';
import { readSessionManagerSessionIdV1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { artifactViewRoute } from '@/components/artifacts/artifactViewRoute';
import { resolveInboxItemPageRoute } from '@/components/inbox/inboxItemFocus';
import { InboxRelativeTime } from '@/components/inbox/InboxRelativeTime';
import { InboxWorkRow } from '@/components/inbox/InboxWorkRow';
import { InboxWorkItemRow } from '@/components/inbox/workGroups/InboxWorkItemRow';
import { useProjectSinceYouWereHere, type ProjectSinceYouWereHereRow } from '@/components/projects/overview/sinceYouWereHere/useProjectSinceYouWereHere';
import { allResultsRoute } from '@/components/results/allResultsRoute';
import { readReturnedArtifactReference } from '@/components/results/returnedResult';
import { useReturnedResults, type ReturnedResultsScope } from '@/components/results/useReturnedResults';
import { WhatCameBack, type WhatCameBackItem } from '@/components/results/WhatCameBack';
import { resolveExecutionRunStatusPresentation } from '@/components/sessions/agents/presentation/sessionAgentActivityPresentation';
import { useConversationName } from '@/components/sessions/presentation/useConversationName';
import { ExecutionRunAgentMark } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { resolveExecutionRunAgentMarkId } from '@/components/sessions/runs/resolveExecutionRunBackendLabel';
import { resolveExecutionRunTitle } from '@/components/sessions/runs/resolveExecutionRunTitle';
import { WORKER_KIND_GLYPHS } from '@/components/sessions/work/workerKindGlyphs';
import { WorkSection } from '@/components/sessions/work/WorkSection';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { describeWorkStatusBucket } from '@/components/work/status/workStatusBuckets';
import { useWidgetFrameResourceActivity } from '@/components/widgets/frame/widgetFrameResourceActivity';
import { InboxWorkProjectionBoundary } from '@/hooks/inbox/useInboxWorkProjection';
import type { ProjectSurfaceTargetV1 } from '@/sync/domains/widgets/projectWidgetAreaContext';
import { t } from '@/text';

/** The newest results stand here; "All results" beside the heading has the rest. */
const CAME_BACK_ROWS = 3;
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
    const scope = React.useMemo((): ReturnedResultsScope => ({ kind: 'project', serverId, projectKey }), [projectKey, serverId]);
    if (!checkout) return <SurfaceStateCard kind="loading" size="line" title={t('common.loading')} />;
    return (
        <InboxWorkProjectionBoundary enabled={presented}>
            <Groups workspaceRef={checkout} scope={scope} presented={presented} testID={testID} />
        </InboxWorkProjectionBoundary>
    );
}

function Groups({ workspaceRef, scope, presented, testID }: Readonly<{
    workspaceRef: WorkspaceRefV1;
    scope: ReturnedResultsScope;
    presented: boolean;
    testID: string;
}>) {
    const router = useRouter();
    const { serverId } = scope;
    const { needsYou, didntWork, loading, failedSources, retry } = useProjectSinceYouWereHere({ workspaceRef, enabled: presented });
    const results = useReturnedResults(scope, { enabled: presented, reuseCurrent: true });
    const navigate = React.useCallback((route: string) => { router.push(route as never); }, [router]);
    const items = React.useMemo(() => results.rows.slice(0, CAME_BACK_ROWS).map((row): WhatCameBackItem => ({
        key: row.key,
        testID: `${testID}.cameBack.${row.key}`,
        reference: readReturnedArtifactReference(row.artifact, row.returnedVersion),
        cameBack: { at: row.returned.at, to: { serverId: row.serverId, sessionId: row.returned.forSessionId ?? row.returned.by.sessionId ?? null } },
        onOpen: () => {
            navigate(artifactViewRoute(row.key, { serverId: row.serverId, bodyVersion: row.returnedVersion }));
            return true;
        },
    })), [navigate, results.rows, testID]);
    const waiting = loading || !results.loaded;
    useWidgetFrameResourceActivity(waiting);
    const failed = failedSources.length > 0 || results.failed;
    const empty = needsYou.length + didntWork.length + items.length === 0;
    const rowOf = (row: ProjectSinceYouWereHereRow) => <WaitingRow key={rowKey(row)} row={row} serverId={serverId} navigate={navigate} />;

    if (empty && !failed) {
        return <SurfaceStateCard testID={`${testID}.empty`} size="line" kind={waiting ? 'loading' : 'empty'}
            title={waiting ? t('common.loading') : t('projects.widgets.nothingSinceYouWereHere')} />;
    }
    return (
        <View testID={testID} style={styles.groups}>
            {needsYou.length > 0 ? (
                <WorkSection testID={`${testID}.needsYou`} title={describeWorkStatusBucket('needs_you')} count={needsYou.length} countMode="attention">
                    {needsYou.map(rowOf)}
                </WorkSection>
            ) : null}
            {didntWork.length > 0 ? (
                <WorkSection testID={`${testID}.didntWork`} title={t('sessionCompanion.overview.didntWork')} count={didntWork.length} countMode="quiet">
                    {didntWork.map(rowOf)}
                </WorkSection>
            ) : null}
            {items.length > 0 ? (
                <WorkSection testID={`${testID}.cameBack`} title={t('sessionCompanion.overview.cameBack')} count={results.rows.length} countMode="quiet"
                    action={<TextLinkButton testID={`${testID}.allResults`} label={t('sessionWork.allResults.title')} size="meta"
                        onPress={() => navigate(allResultsRoute({ serverId, workspaceRefId: workspaceRef.id }))} />}>
                    <WhatCameBack items={items} serverId={serverId} />
                </WorkSection>
            ) : null}
            {failed ? (
                // What could be read stays usable; only the rest is missing.
                <View style={styles.failed}>
                    <SurfaceStateCard testID={`${testID}.failed`} size="line" kind="error" title={t('projects.widgets.sinceYouWereHerePartly')}
                        action={{ label: t('common.retry'), onPress: () => { if (failedSources.length > 0) retry(); if (results.failed) results.retry(); } }} />
                </View>
            ) : null}
        </View>
    );
}

function rowKey(row: ProjectSinceYouWereHereRow): string {
    return 'kind' in row ? row.key : `run:${row.run.runId}`;
}

/** The Inbox's own rows: a question is answered here with its card, everything else opens its place. */
function WaitingRow({ row, serverId, navigate }: Readonly<{ row: ProjectSinceYouWereHereRow; serverId: string; navigate: (route: string) => void }>) {
    const identityDisplay = useSessionListIdentityDisplay();
    const { theme } = useUnistyles();
    // Several conversations hand out the same work: the row names the one it belongs to.
    const candidate = 'kind' in row && row.kind === 'session' ? row.entry.candidate : null;
    const leadName = useConversationName(candidate?.address?.serverId ?? serverId,
        candidate && readSessionManagerSessionIdV1(candidate.presentationSource?.relations ?? candidate.session));
    if ('kind' in row) {
        return <InboxWorkItemRow item={row} reportsToTitle={leadName} spansHomes={false} workflowServerId={serverId} automationServerId={serverId}
            identityDisplay={identityDisplay} presentation="popover" placeInHeader navigate={navigate} settle={NOT_OFFERED} setReminder={NOT_OFFERED} />;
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
    // Headings and rows start where the widget's own title starts; a sheet reaches past it.
    groups: { gap: theme.space.s8, marginHorizontal: HAPPIER_WIDGET_FRAME_METRICS.plainInsetPx - HAPPIER_WORK_PANE_METRICS.rowInsetPx },
    failed: { paddingHorizontal: HAPPIER_WORK_PANE_METRICS.rowInsetPx },
}));
