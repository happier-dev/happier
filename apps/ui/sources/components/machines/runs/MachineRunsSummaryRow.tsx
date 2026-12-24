import * as React from 'react';

import { resolveExecutionRunTitle } from '@/components/sessions/runs/resolveExecutionRunTitle';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { resolveWorkStatusTone } from '@/components/work/status/resolveWorkStatusTone';
import { readWorkflowRunWorkStatusFacts } from '@/components/work/status/workflowWorkStatusFacts';
import { useWorkflowRunWindow } from '@/components/workflows/library/workflowLibraryReads';
import { formatWorkflowRunDisplayName, resolveWorkflowRunDisplayName } from '@/components/workflows/presentation/workflowRunDisplayName';
import { useMachineExecutionRuns } from '@/hooks/machine/useMachineExecutionRuns';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';

/** Work here's Runs row consumes the same reads as the full Runs page: the viewer's newest unfinished Workflow, then the Machine's runs. */
export const MachineRunsSummaryRow = React.memo(function MachineRunsSummaryRow(props: Readonly<{
    machineId: string;
    accountScope: ServerAccountScope | null;
    online: boolean | null;
    isServerSwitching: boolean;
    refreshKey?: unknown;
    accessRole?: string;
    onPress(): void;
}>) {
    const presented = useLayoutPresentationActive();
    const { state, runningRuns } = useMachineExecutionRuns({
        machineId: props.machineId, accountScope: props.accountScope,
        enabled: presented && props.online === true && !props.isServerSwitching,
        refreshKey: props.refreshKey, accessRole: props.accessRole,
    });
    const lifetime = useServerCredentialAccountScopeBinding(props.accountScope?.serverId).binding ?? null;
    const workflow = useWorkflowRunWindow(`machine:${props.machineId}`, { accountLifetime: lifetime, demanded: presented }).rows[0];
    const workflowSummary = workflow?.summary ? `${formatWorkflowRunDisplayName(resolveWorkflowRunDisplayName(workflow.metadata), workflow.summary.state)} · ${
        resolveWorkStatusTone({ kind: 'workflow_run', facts: readWorkflowRunWorkStatusFacts(workflow.summary) }).word}` : undefined;
    const latest = runningRuns.reduce<(typeof runningRuns)[number] | null>((latest, run) =>
        !latest || run.startedAtMs > latest.startedAtMs ? run : latest, null);
    const runSummary = latest
        ? `${t('localServices.pane.running', { count: runningRuns.length })} · ${resolveExecutionRunTitle(latest)}`
        : state.status === 'loaded' && !workflowSummary ? t('localServices.pane.nothingRunning') : undefined;
    const subtitle = [workflowSummary, runSummary, state.status === 'error' ? state.error : undefined].filter(Boolean).join(' · ') || undefined;
    return <Item testID="machine-work-here-runs" title={t('machineDetailPage.workHere.runs')}
        subtitle={subtitle} icon={<Icon name="play" />} showChevron onPress={props.onPress} />;
});
