import * as React from 'react';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';
import { readDiscussionReturnedTask, readDiscussionReturnedTaskWords } from '@happier-dev/protocol/discussions/content';
import type { TriageEntryRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { firstMarkdownProse } from '@happier-dev/protocol/messages/markdownPlainText';
import { useUnistyles } from 'react-native-unistyles';

import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { describeWorkflowRunState } from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { formatWorkflowRunDisplayName, resolveWorkflowRunDisplayName } from '@/components/workflows/presentation/workflowRunDisplayName';
import { createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { t } from '@/text';
import type { useDiscussionWork } from './useDiscussionWork';
import type { DiscussionTaskSource } from './useDiscussionTaskSources';

type Work = ReturnType<typeof useDiscussionWork>;

function describeTaskState(state: Work['tasks'][number]['state']): string {
    switch (state) {
        case 'started': return t('workStatus.task.working');
        case 'ready_for_review': return t('workStatus.task.ready_for_review');
        case 'completed': return t('workStatus.task.done');
        case 'canceled': return t('workStatus.task.canceled');
        default: return t('workStatus.task.can_start');
    }
}

/** What agents brought back here, and the work linked to this Discussion that this viewer may open. Empty groups aren't drawn. */
export const DiscussionWorkGroups = React.memo(function DiscussionWorkGroups(props: Readonly<{
    serverId: string;
    work: Work;
    messages: readonly DiscussionOpenedMessageV1[];
    resolveTaskSource: (entry: TriageEntryRefV1) => DiscussionTaskSource | null;
    onOpenTaskSource: (entry: TriageEntryRefV1) => void;
    onOpenMessage: (messageId: string) => void;
}>) {
    const { work, serverId } = props;
    const { theme } = useUnistyles();
    const router = useRouter();
    const results = React.useMemo(() => props.messages.flatMap(message => {
        const task = readDiscussionReturnedTask(message);
        if (!task || !message.content || !('parts' in message.content)) return [];
        const words = readDiscussionReturnedTaskWords(message.content).parts.map(part => part.t === 'text' ? part.text : '').join('');
        return [{ id: message.id, title: firstMarkdownProse(words) || task.title, task: task.title }];
    }).reverse(), [props.messages]);
    const mark = (name: IconName) => <Icon name={name} color={theme.colors.text.secondary} />;
    const linked = work.tasks.length + work.workflowRuns.length;
    return <>
        {results.length > 0 ? <ItemGroup title={t('session.collaboration.discussion.work.results')}>
            {results.map(result => <Item key={result.id} testID={`discussion-details-result-${result.id}`} title={result.title} titleLines={2}
                subtitle={result.task} icon={mark('file-text')} onPress={() => props.onOpenMessage(result.id)} />)}
        </ItemGroup> : null}
        {linked > 0 || work.status === 'unavailable' ? <ItemGroup title={t('session.collaboration.discussion.work.linked')}>
            {work.tasks.map(task => {
                const canOpen = Boolean(props.resolveTaskSource(task.entry)?.href);
                return <Item key={task.entry.entryId} testID={`discussion-details-task-${task.entry.entryId}`} title={task.title} titleLines={2}
                    subtitle={describeTaskState(task.state)} icon={mark('check-square')}
                    onPress={canOpen ? () => props.onOpenTaskSource(task.entry) : undefined} showChevron={canOpen} />;
            })}
            {work.workflowRuns.map(run => <Item key={run.id} testID={`discussion-details-run-${run.id}`}
                title={formatWorkflowRunDisplayName(resolveWorkflowRunDisplayName(work.managedRuns.metadataByRunId?.[run.id]))} titleLines={2}
                subtitle={describeWorkflowRunState(run).label} icon={mark('flow-arrow')}
                onPress={() => router.push(createWorkflowRunRoute(run.id, serverId) as Href)} />)}
            {work.status === 'unavailable' ? <Item testID="discussion-details-tasks-unavailable" title={t('session.collaboration.discussion.work.tasksUnavailable')}
                mode="info" showChevron={false} /> : null}
        </ItemGroup> : null}
    </>;
});
