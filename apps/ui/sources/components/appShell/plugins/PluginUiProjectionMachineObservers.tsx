import * as React from 'react';
import { usePluginUiProjectionCurrentness, usePluginUiProjectionObservers,
    type PluginUiProjectionCurrentness } from '@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { AppShellPluginProjectionTarget, AppShellPluginUiProjectionPublication } from './appShellPluginUiProjectionPublication';

export function PluginUiProjectionMachineObservers(props: Readonly<{
    serverId: string | null;
    accountLifetime: ServerAccountScopeLifetime | null;
    targets: readonly AppShellPluginProjectionTarget[];
    publication: AppShellPluginUiProjectionPublication;
    addressed?: boolean;
}>) {
    const { accountLifetime, addressed, publication, serverId, targets } = props;
    const { attached, coldReports } = usePluginUiProjectionObservers(serverId, targets, addressed ? accountLifetime : undefined);
    React.useLayoutEffect(() => {
        for (const report of coldReports) {
            if (report.machineId) publication.publishMachineCurrentness(report.machineId, accountLifetime, report);
        }
    }, [accountLifetime, coldReports, publication]);
    return <>{attached.map(target => <AppShellPluginUiMachineProjection
        key={JSON.stringify([accountLifetime?.scope.serverId, accountLifetime?.scope.accountId, target.serverId, target.machineId])}
        {...target} addressed={addressed} accountLifetime={accountLifetime} onCurrentness={publication.publishMachineCurrentness} />)}</>;
}

/**
 * One eligible machine's plugin-UI projection, published into the app-scope
 * union.
 *
 * Per-machine currentness — reconnect epochs, daemon state versions, projection
 * invalidation revisions and executable authority — stays owned by
 * `usePluginUiProjectionCurrentness`. A Machine attaches this reader once
 * its projection answer or retained model can affect the union.
 */
const AppShellPluginUiMachineProjection = React.memo(function AppShellPluginUiMachineProjection(props: Readonly<{
    machineId: string;
    serverId: string | null;
    accountLifetime: ServerAccountScopeLifetime | null;
    addressed?: boolean;
    onCurrentness: (
        machineId: string,
        accountLifetime: ServerAccountScopeLifetime | null,
        currentness: PluginUiProjectionCurrentness,
    ) => void;
}>): null {
    const currentness = usePluginUiProjectionCurrentness({
        machineId: props.machineId,
        serverId: props.serverId,
        accountLifetime: props.addressed ? props.accountLifetime : undefined,
        load: false,
    });
    const { accountLifetime, machineId, onCurrentness } = props;
    // Publish retained presentation before paint, so the first rail fit uses
    // the same catalog as its mounted currentness readers.
    React.useLayoutEffect(() => {
        onCurrentness(machineId, accountLifetime, currentness);
    }, [accountLifetime, currentness, machineId, onCurrentness]);
    return null;
});
