import { useRouter, type Href } from 'expo-router';

import { Item } from '@/components/ui/lists/Item';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createWorkflowRunListRowRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { t } from '@/text';
import { describeWorkflowRunState } from '../presentation/workflowLifecyclePresentation';
import { formatWorkflowRunDisplayName, resolveWorkflowRunDisplayName } from '../presentation/workflowRunDisplayName';
import { useOpenedWorkflowRunRow } from './useOpenedWorkflowRunRow';

/** The Task supplies the address; the viewer's live Run row supplies the name and state. */
export function WorkflowTaskTakeRun({ runId, accountLifetime }: Readonly<{
    runId: string;
    accountLifetime: ServerAccountScopeLifetime;
}>) {
    const router = useRouter();
    const { serverId, accountId } = accountLifetime.scope;
    const { row } = useOpenedWorkflowRunRow(runId, serverId, { includeUsage: false, accountLifetime });
    if (!row?.detail || !row.summary || !accountLifetime.isCurrent()) return null;

    const name = formatWorkflowRunDisplayName(resolveWorkflowRunDisplayName(row.metadata), row.summary.state);
    const status = describeWorkflowRunState(row.summary);
    return <Item testID="workflow-task-started-by" density="compact" showDivider={false}
        title={t('sessionsList.library.startedBy')} subtitle={`${name} · ${status.label}`}
        onPress={() => {
            if (accountLifetime.isCurrent()) router.push(createWorkflowRunListRowRoute(row, serverId, accountId) as Href);
        }} />;
}
