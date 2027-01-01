import * as React from 'react';
import { View } from 'react-native';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';
import { readDiscussionReturnedTask, readDiscussionReturnedTaskWords } from '@happier-dev/protocol/discussions/content';
import type { TriageEntryRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { buildTriageEntryRouteSegmentV1 } from '@happier-dev/triage-protocol/v1';
import { resolvePieceGroup } from '@happier-dev/plugin-ui/presentation';
import { firstMarkdownProse } from '@happier-dev/protocol/messages/markdownPlainText';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { Text } from '@/components/ui/text/Text';
import { useSessionDisplayNameProjections } from '@/sync/domains/state/storage';
import { Item } from '@/components/ui/lists/Item';
import { useSurfaceStateSize } from '@/components/ui/surfaces/surfaceStateSize';
import { Typography } from '@/constants/Typography';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import type { ItemAction } from '@/components/ui/lists/itemActions';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { useClaimedTaskGroups } from '@/components/work/status/useClaimedTaskGroups';
import { describePieceGroup } from '@/components/work/status/workStatusBuckets';
import { describeWorkflowRunState } from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { formatWorkflowRunDisplayName, resolveWorkflowRunDisplayName } from '@/components/workflows/presentation/workflowRunDisplayName';
import { formatWorkflowProblemMessage } from '@/components/workflows/presentation/workflowProblemPresentation';
import { readNextScheduledRunRefreshAtMs } from '@/components/workflows/triggers/formatTriggerSummary';
import { useSessionListRuntimeDeadlineNowMs } from '@/hooks/session/sessionListRuntimeClock';
import { Modal } from '@/modal';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { t } from '@/text';
import { useDiscussionSessionAgentIdProjection } from './discussionSessionLabel';
import { ParticipantAgentMark } from './DiscussionParticipantsPopover';
import { splitTaskResultLead } from './DiscussionTaskResult';
import { useDiscussionSavedWorkflows } from './useDiscussionSavedWorkflows';
import type { useDiscussionWork } from './useDiscussionWork';
import type { DiscussionTaskSource } from './useDiscussionTaskSources';

type Work = ReturnType<typeof useDiscussionWork>;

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
}>) {
    const { work, serverId, discussionId } = props;
    const { theme } = useUnistyles();
    // On its own phone page a group's name is a heading; in the pane it stays a quiet label.
    const titleStyle = useSurfaceStateSize() === 'phone' ? styles.phoneTitle : undefined;
    const router = useRouter();
    const results = React.useMemo(() => props.messages.flatMap(message => {
        const task = readDiscussionReturnedTask(message);
        if (!task || !message.content || !('parts' in message.content)) return [];
        const words = readDiscussionReturnedTaskWords(message.content).parts.map(part => part.t === 'text' ? part.text : '').join('');
        return [{ id: message.id, title: splitTaskResultLead(words).lead ?? (firstMarkdownProse(words) || task.title), task: task.title, entryId: task.entry.entryId }];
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
    const methods = useDiscussionSavedWorkflows({
        discussion: React.useMemo(() => ({ serverId, discussionId }), [serverId, discussionId]),
        accountLifetime: props.accountLifetime, open: props.open,
    });
    const methodsFailed = methods.status === 'failed' || methods.loadMoreFailed;
    const linked = work.tasks.length + work.workflowRuns.length + methods.rows.length;
    return <>
        {results.length > 0 ? <ItemGroup titleRole="label" titleStyle={titleStyle} title={t('session.collaboration.discussion.work.results')}>
            <View style={styles.results}>{results.map(result => <SurfaceCard key={result.id} testID={`discussion-details-result-${result.id}`}
                style={styles.result} onPress={() => props.onOpenMessage(result.id)}>
                <Text variant="heading" numberOfLines={4}>{result.title}</Text>
                <Text variant="meta" numberOfLines={1} style={styles.quiet}>{result.task}</Text>
            </SurfaceCard>)}</View>
        </ItemGroup> : null}
        {linked > 0 || work.status === 'unavailable' || methodsFailed ? <ItemGroup titleRole="label" titleStyle={titleStyle} title={t('session.collaboration.discussion.work.linked')}>
            {work.tasks.map((task, index) => {
                const canOpen = Boolean(props.resolveTaskSource(task.entry)?.href);
                const group = taskGroups.get(buildTriageEntryRouteSegmentV1(task.entry)) ?? resolvePieceGroup(task);
                const agentId = agentOf(index);
                const returned = results.some(result => result.entryId === task.entry.entryId);
                return <Item key={task.entry.entryId} testID={`discussion-details-task-${task.entry.entryId}`} title={task.title} titleLines={2}
                    subtitle={returned ? t('session.collaboration.discussion.work.resultThere') : group === null ? undefined : describePieceGroup(group)}
                    icon={returned ? <Icon name="check-circle" color={theme.colors.state.success.foreground} /> : mark('check-square')}
                    rightElement={agentId ? <ParticipantAgentMark agentId={agentId} machineId={null} serverId={serverId} size={ICON_SIZE.sm} /> : undefined}
                    onPress={canOpen ? () => props.onOpenTaskSource(task.entry) : undefined} showChevron={false} />;
            })}
            {methods.rows.map(method => <SavedMethodRow key={method.definitionId} method={method} icon={mark('tree-structure')}
                onOpen={() => router.push(method.href as Href)} />)}
            {work.workflowRuns.map(run => <Item key={run.id} testID={`discussion-details-run-${run.id}`}
                title={formatWorkflowRunDisplayName(resolveWorkflowRunDisplayName(work.managedRuns.metadataByRunId?.[run.id]))} titleLines={2}
                subtitle={describeWorkflowRunState(run).label} icon={mark('tree-structure')}
                onPress={() => router.push(createWorkflowRunRoute(run.id, serverId) as Href)} />)}
            {work.status === 'unavailable' ? <Item testID="discussion-details-tasks-unavailable" title={t('session.collaboration.discussion.work.tasksUnavailable')}
                mode="info" showChevron={false} /> : null}
            {methodsFailed ? <Item testID="discussion-details-methods-unavailable" title={methods.failure?.title ?? t('workflows.loadFailedTitle')}
                subtitle={t('workflows.retry')} onPress={methods.retry} showChevron={false} /> : null}
        </ItemGroup> : null}
    </>;
});

/** A method saved from this Discussion. Its ⋯ is the one of the Workflows list: turn it off or on, and take the link away. */
function SavedMethodRow({ method, icon, onOpen }: Readonly<{
    method: ReturnType<typeof useDiscussionSavedWorkflows>['rows'][number];
    icon: React.ReactElement;
    onOpen: () => void;
}>) {
    const { toggle, unlink, title, nextRunAt } = method;
    const readNextRefresh = React.useCallback((nowMs: number) => readNextScheduledRunRefreshAtMs(nextRunAt, nowMs), [nextRunAt]);
    const nowMs = useSessionListRuntimeDeadlineNowMs(readNextRefresh, nextRunAt !== null);
    const [unlinking, setUnlinking] = React.useState(false);
    const actions: ItemAction[] = [
        ...(toggle ? [{ id: 'toggle', title: t(toggle.labelKey), icon: toggle.off ? 'play' as const : 'pause' as const,
            disabled: toggle.busy, onPress: () => { void toggle.run(); } }] : []),
        ...(unlink ? [{ id: 'unlink', title: t('workflows.triggers.row.unlink'), icon: 'link-break' as const, disabled: unlinking, onPress: () => {
            setUnlinking(true);
            void unlink().catch(error => { void Modal.alert(t('common.error'), formatWorkflowProblemMessage(error)); })
                .finally(() => setUnlinking(false));
        } }] : []),
    ];
    return <Item testID={`discussion-details-method-${method.definitionId}`} title={title} titleLines={2}
        subtitle={method.describe(nowMs)} subtitleLines={2} icon={icon}
        onPress={onOpen} showChevron={false}
        {...(actions.length > 0 ? { rightElementOutsidePressable: true, rightElement: <ItemRowActions title={title} actions={actions} overflowOnly
            overflowTriggerTestID={`discussion-details-method-menu-${method.definitionId}`}
            overflowTriggerAccessibilityLabel={t('workflows.destination.rowMenu.accessibility')} /> } : {})} />;
}

const styles = StyleSheet.create((theme) => ({
    results: { gap: theme.space.s8, paddingHorizontal: theme.space.s16 },
    result: { gap: theme.space.s4 },
    phoneTitle: { ...Typography.default('semiBold'), color: theme.colors.text.primary },
    quiet: { color: theme.colors.text.secondary },
}));
