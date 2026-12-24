import * as React from 'react';

import { WorkflowRunItemBody } from '@/components/sessions/shell/row/WorkflowRunItemBody';
import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useWorkflowRunWindow } from '@/components/workflows/library/workflowLibraryReads';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

/**
 * The viewer's own Workflow Runs that are not finished on this Machine, each opening its Run. The Home
 * answers, so they show while the Machine is offline too. Absent while there are none; other people's
 * Runs stay in the Machine manager's section below.
 */
export const MachineOwnWorkflowRunsSection = React.memo(function MachineOwnWorkflowRunsSection(props: Readonly<{
    machineId: string;
    serverId: string;
    lifetime: ServerAccountScopeLifetime | null;
}>) {
    const presented = useLayoutPresentationActive();
    const read = useWorkflowRunWindow(`machine:${props.machineId}`, { accountLifetime: props.lifetime, demanded: presented });
    if (read.runIds.length === 0) return null;
    return <ItemGroup testID="machine-own-workflow-runs" title={t('workflows.title')}>
        {read.runIds.map(runId => <WorkflowRunItemBody key={runId} kind="workflow_run" runId={runId} serverId={props.serverId}
            accountLifetime={props.lifetime} presentation="work" />)}
        {read.hasMore ? <ToolbarButton testID="machine-own-workflow-runs-more" label={t('workflows.destination.history.loadMore')}
            hitReach={0} disabled={read.loadingMore} onPress={read.loadMore} /> : null}
    </ItemGroup>;
});
