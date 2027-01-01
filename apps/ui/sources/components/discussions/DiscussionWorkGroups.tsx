import * as React from 'react';
import { View } from 'react-native';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';
import { readDiscussionReturnedEditions, readDiscussionReturnedTask, readDiscussionReturnedTaskWords } from '@happier-dev/protocol/discussions/content';
import type { TriageEntryRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { buildTriageEntryRouteSegmentV1 } from '@happier-dev/triage-protocol/v1';
import { joinHappierFacts, resolvePieceGroup, WorkflowWaitSummary } from '@happier-dev/plugin-ui/presentation';
import { firstMarkdownProse } from '@happier-dev/protocol/messages/markdownPlainText';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { ReturnedEditionsCard } from '@/components/results/ReturnedEditionsCard';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { useSessionDisplayNameProjections } from '@/sync/domains/state/storage';
import { Item } from '@/components/ui/lists/Item';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { PageRowDensityProvider } from '@/components/ui/lists/useResolvedItemDensity';
import { useSurfaceStateSize } from '@/components/ui/surfaces/surfaceStateSize';
import { Typography } from '@/constants/Typography';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useClaimedTaskGroups } from '@/components/work/status/useClaimedTaskGroups';
import { describePieceGroup } from '@/components/work/status/workStatusBuckets';
import { projectWorkflowWaitsByRun } from '@/components/workflows/presentation/projectWorkflowWaitsByRun';
import { formatWorkflowRunDisplayName, resolveWorkflowRunDisplayName } from '@/components/workflows/presentation/workflowRunDisplayName';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { retryAccountTaskInventory } from '@/sync/ops/actions/accountTaskInventory';
import { createWorkflowInvocationRoute, createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { t } from '@/text';
import { useDiscussionSessionAgentIdProjection } from './discussionSessionLabel';
import { ParticipantAgentMark } from './DiscussionParticipantsPopover';
import { DiscussionLinkedQuestions } from './DiscussionLinkedQuestion';
import { DiscussionSavedMethodRow } from './DiscussionSavedMethodRow';
import { splitTaskResultLead } from './DiscussionTaskResult';
import { describeDiscussionWorkflowRun } from './DiscussionWorkflowRunRow';
import { useDiscussionSavedWorkflows } from './useDiscussionSavedWorkflows';
import type { useDiscussionWork } from './useDiscussionWork';
import type { DiscussionTaskSource } from './useDiscussionTaskSources';

type Work = ReturnType<typeof useDiscussionWork>;

/** Who leads a piece of linked work, at its row's end (lab agents-at-work-1227, 11-9). */
const LEADER_FACE_PX = 22;

/** What agents brought back here, and the work linked to this Discussion that this viewer may open. Empty groups aren't drawn. */
export const DiscussionWorkGroups = React.memo(function DiscussionWorkGroups(props: Readonly<{
    serverId: string;
    discussionId: string;
    accountLifetime: ServerAccountScopeLifetime;
    /** Saved methods are read only while these Details are on screen. */
    open: boolean;
    work: Work;
    messages: readonly DiscussionOpenedMessageV1[];
    resolveTaskSource: (entry: TriageEntryRefV1) => DiscussionTaskSource | null;
    onOpenTaskSource: (entry: TriageEntryRefV1) => void;
    onOpenMessage: (messageId: string) => void;
    /** The face of a person of this Discussion, where a person and not an agent has the work. */
    personFace?: (accountId: string, size?: number) => React.ReactNode;
    resolveAccountLabel?: (accountId: string) => string | null;
    /** The replies each Run published here. */
    publishedByRun?: ReadonlyMap<string, readonly string[]>;
}>) {
    const { work, serverId, discussionId } = props;
    const { theme } = useUnistyles();
    // On its own phone page a group's name is a heading; in the pane it stays a quiet label.
    const phone = useSurfaceStateSize() === 'phone';
    const titleStyle = phone ? styles.phoneTitle : undefined;
    const router = useRouter();
    const results = React.useMemo(() => props.messages.flatMap(message => {
        const task = readDiscussionReturnedTask(message);
        if (!task || !message.content || !('parts' in message.content)) return [];
        const words = readDiscussionReturnedTaskWords(message.content).parts.map(part => part.t === 'text' ? part.text : '').join('');
        return [{ id: message.id, title: splitTaskResultLead(words).lead ?? (firstMarkdownProse(words) || task.title), task: task.title, entryId: task.entry.entryId,
            editions: readDiscussionReturnedEditions(message.content) }];
    }).reverse(), [props.messages]);
    const mark = (name: IconName) => <Icon name={name} color={theme.colors.text.secondary} />;
    // The mark follows the Session that supplies the Task's status.
    const workers = React.useMemo(() => work.tasks.map(task => task.statusSessionAddress), [work.tasks]);
    const agentIds = useSessionDisplayNameProjections(
        React.useMemo(() => workers.filter(address => address !== null), [workers]), useDiscussionSessionAgentIdProjection());
    const agentOf = (index: number) => workers[index] ? agentIds[workers.slice(0, index).filter(address => address !== null).length] ?? null : null;
    const claims = React.useMemo(() => work.tasks.flatMap(task => task.state === 'started' && task.claimedSessionId
        ? [{ id: buildTriageEntryRouteSegmentV1(task.entry), sessionId: task.claimedSessionId }] : []), [work.tasks]);
    const taskGroups = useClaimedTaskGroups(serverId, claims);
    // Only a Session that waits for the person is opened for its question, once, under the first Task it works on.
    const taskSessions = React.useMemo(() => {
        const seen = new Set<string>();
        return work.tasks.map(task => task.sessions.flatMap(({ address }) => seen.has(address.sessionId) ? [] : (seen.add(address.sessionId), [address])));
    }, [work.tasks]);
    const asking = useClaimedTaskGroups(serverId, React.useMemo(() => taskSessions.flat().map(({ sessionId }) => ({ id: sessionId, sessionId })), [taskSessions]));
    const viewerId = props.accountLifetime.scope.accountId;
    const { managedRuns } = work;
    const reviewableRunIds = React.useMemo(() => new Set(work.workflowRuns.flatMap(run =>
        (managedRuns.callerAccessByRunId?.[run.id]?.canEdit ?? run.ownerAccountId === viewerId) ? [run.id] : [])),
    [managedRuns.callerAccessByRunId, viewerId, work.workflowRuns]);
    const waitTheme = usePluginUiTheme(theme);
    const waitsByRun = React.useMemo(() => projectWorkflowWaitsByRun(managedRuns.activeWaits), [managedRuns.activeWaits]);
    const runsFailed = managedRuns.phase === 'failed' || managedRuns.refreshFailed === true;
    const methods = useDiscussionSavedWorkflows({
        discussion: React.useMemo(() => ({ serverId, discussionId }), [serverId, discussionId]),
        accountLifetime: props.accountLifetime, open: props.open,
    });
    const methodsFailed = methods.status === 'failed' || methods.loadMoreFailed;
    const linked = work.tasks.length + work.workflowRuns.length + methods.rows.length;
    // Records, not settings: compact rows, and in the pane each group's name close to its rows (lab agents-at-work-1227, 11-9).
    return <ListPresentationProvider value="page" sectionRhythm={phone ? 'page' : 'column'}><PageRowDensityProvider value="compact">
        {results.length > 0 ? <ItemGroup titleRole="label" titleStyle={titleStyle} title={t('session.collaboration.discussion.work.results')}>
            <View style={styles.results}>{results.map(result => <ReturnedEditionsCard key={result.id} testID={`discussion-details-result-${result.id}`}
                serverId={serverId} editions={result.editions} title={result.title} task={result.task} onPress={() => props.onOpenMessage(result.id)} />)}</View>
        </ItemGroup> : null}
        {linked > 0 || work.status === 'unavailable' || methodsFailed || runsFailed ? <ItemGroup titleRole="label" titleStyle={titleStyle} title={t('session.collaboration.discussion.work.linked')}>
            {work.tasks.map((task, index) => {
                const canOpen = Boolean(props.resolveTaskSource(task.entry)?.href);
                const group = taskGroups.get(buildTriageEntryRouteSegmentV1(task.entry)) ?? resolvePieceGroup(task);
                const agentId = agentOf(index);
                const returned = results.some(result => result.entryId === task.entry.entryId);
                const personId = agentId ? undefined : task.responsibleAccountId;
                const leader = agentId ? resolveAgentCatalogTitle(agentId) : personId ? props.resolveAccountLabel?.(personId) : null;
                const subtitle = returned ? t('session.collaboration.discussion.work.resultThere') : group === null ? undefined : describePieceGroup(group);
                const questions = taskSessions[index]!.filter(({ sessionId }) => asking.get(sessionId) === 'needs_you');
                return <React.Fragment key={task.entry.entryId}><Item testID={`discussion-details-task-${task.entry.entryId}`} title={task.title} titleLines={2} contentAlign="center"
                    subtitle={subtitle} accessibilityLabel={[task.title, subtitle, leader].filter(Boolean).join(', ')}
                    icon={returned ? <Icon name="check-circle" color={theme.colors.state.success.foreground} /> : mark('check-square')}
                    rightElement={agentId ? <ParticipantAgentMark agentId={agentId} machineId={null} serverId={serverId} size={LEADER_FACE_PX} face />
                        : personId ? props.personFace?.(personId, LEADER_FACE_PX) : undefined}
                    onPress={canOpen ? () => props.onOpenTaskSource(task.entry) : undefined} showChevron={false} />
                    {questions.map(address => <DiscussionLinkedQuestions key={address.sessionId}
                        address={address} accountId={viewerId} namesSession={questions.length > 1} />)}
                </React.Fragment>;
            })}
            {methods.rows.map(method => <DiscussionSavedMethodRow key={method.definitionId} saved={method} icon={mark('tree-structure')}
                accountLifetime={props.accountLifetime} retryListing={methods.retry} reviewableRunIds={reviewableRunIds} />)}
            {work.workflowRuns.map(run => {
                const title = formatWorkflowRunDisplayName(resolveWorkflowRunDisplayName(managedRuns.metadataByRunId?.[run.id]));
                const canReview = reviewableRunIds.has(run.id);
                const subtitle = joinHappierFacts(...describeDiscussionWorkflowRun(run, props.publishedByRun?.get(run.id)?.length ?? 0, { canReview }).details);
                const waits = canReview ? waitsByRun.get(run.id) ?? [] : [];
                return <Item key={run.id} testID={`discussion-details-run-${run.id}`} title={title} titleLines={2} contentAlign="center"
                    subtitle={subtitle} icon={mark('tree-structure')}
                    accessibilityLabel={[title, subtitle, props.resolveAccountLabel?.(run.ownerAccountId)].filter(Boolean).join(', ')}
                    rightElement={props.personFace?.(run.ownerAccountId, LEADER_FACE_PX)}
                    {...(waits.length > 0 ? { bottomElement: waits.map(wait => <WorkflowWaitSummary key={wait.invocationId} wait={wait} theme={waitTheme}
                        actionLabel={t('workflows.run.review')} onOpen={() => router.push(createWorkflowInvocationRoute(run.id, wait.invocationId, serverId) as Href)} />),
                        bottomElementInset: 'text' as const, bottomElementOutsidePressable: true } : {})}
                    onPress={() => router.push(createWorkflowRunRoute(run.id, serverId) as Href)} showChevron={false} />;
            })}
            {work.status === 'unavailable' ? <Item testID="discussion-details-tasks-unavailable" title={t('session.collaboration.discussion.work.tasksUnavailable')}
                subtitle={t('workflows.retry')} onPress={() => { void retryAccountTaskInventory(props.accountLifetime); }} showChevron={false} /> : null}
            {runsFailed ? <Item testID="discussion-details-runs-unavailable" title={t('workflows.destination.history.loadFailedTitle')}
                subtitle={t('workflows.retry')} onPress={managedRuns.retry} showChevron={false} /> : null}
            {methodsFailed ? <Item testID="discussion-details-methods-unavailable" title={methods.failure?.title ?? t('workflows.loadFailedTitle')}
                subtitle={t('workflows.retry')} onPress={methods.retry} showChevron={false} /> : null}
        </ItemGroup> : null}
    </PageRowDensityProvider></ListPresentationProvider>;
});

const styles = StyleSheet.create((theme) => ({
    results: { gap: theme.space.s14, paddingHorizontal: theme.space.s16 },
    phoneTitle: { ...Typography.variant('body', 'semiBold'), color: theme.colors.text.primary },
}));
