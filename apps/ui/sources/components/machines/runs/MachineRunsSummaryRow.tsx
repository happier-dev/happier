import * as React from 'react';

import { resolveExecutionRunTitle } from '@/components/sessions/runs/resolveExecutionRunTitle';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { useMachineExecutionRuns } from '@/hooks/machine/useMachineExecutionRuns';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

/** Work here's Runs row consumes the same demanded inventory as the full Runs page. */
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
    const latest = runningRuns.reduce<(typeof runningRuns)[number] | null>((latest, run) =>
        !latest || run.startedAtMs > latest.startedAtMs ? run : latest, null);
    const runSummary = latest
        ? `${t('localServices.pane.running', { count: runningRuns.length })} · ${resolveExecutionRunTitle(latest)}`
        : state.status === 'loaded' ? t('localServices.pane.nothingRunning') : undefined;
    const subtitle = [runSummary, state.status === 'error' ? state.error : undefined].filter(Boolean).join(' · ') || undefined;
    return <Item testID="machine-work-here-runs" title={t('machineDetailPage.workHere.runs')}
        subtitle={subtitle} icon={<Icon name="play" />} showChevron onPress={props.onPress} />;
});
