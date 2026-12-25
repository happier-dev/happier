import * as React from 'react';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useMachinePresenceMembership } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { usePluginUiProjectionCurrentness } from '@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { useAppShellMachinePresentationCoverage } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { subscribeCommittedAppShellPluginUiExecutionOriginCandidates } from '@/components/appShell/plugins/committedPluginUiProjection';

const INBOX_PROJECTION_SECTIONS = ['resourcesById', 'actionsById', 'familiesById.pluginUi'] as const;

export function useInboxPluginDeclarationCoverage() {
    const lifetime = useActiveServerAccountScopeLifetime();
    const { onlineMachineIds } = useMachinePresenceMembership(lifetime?.scope.serverId ?? null, lifetime);
    return useAppShellMachinePresentationCoverage(lifetime, onlineMachineIds, INBOX_PROJECTION_SECTIONS);
}

/** A mounted Inbox acquires declarations; AppShell observes and publishes the same admitted cache. */
export function InboxPluginDeclarationDemand() {
    const presented = useLayoutPresentationActive();
    return presented ? <PresentedInboxPluginDeclarations /> : null;
}

function PresentedInboxPluginDeclarations() {
    const lifetime = useActiveServerAccountScopeLifetime();
    const serverId = lifetime?.scope.serverId ?? null;
    const { onlineMachineIds } = useMachinePresenceMembership(serverId, lifetime);
    return lifetime ? <>{onlineMachineIds.map(machineId => <MachineDeclarationDemand
        key={machineId} machineId={machineId} serverId={lifetime.scope.serverId}
    />)}</> : null;
}

function MachineDeclarationDemand(props: Readonly<{ machineId: string; serverId: string }>) {
    const { pluginUiProjection } = usePluginUiProjectionCurrentness({ ...props, sections: INBOX_PROJECTION_SECTIONS });
    const resources = pluginUiProjection?.resourcesById;
    const pluginIds = React.useMemo(() => JSON.stringify([...new Set(Object.values(resources ?? {})
        .filter(resource => resource.sessionInbox).map(resource => resource.pluginId))].sort()), [resources]);
    // AppShell publishes an Inbox source only from its plugin's selected origin; keep that selection demanded.
    React.useEffect(() => {
        const releases = (JSON.parse(pluginIds) as string[])
            .map(pluginId => subscribeCommittedAppShellPluginUiExecutionOriginCandidates(pluginId, () => {}));
        return () => { for (const release of releases) release(); };
    }, [pluginIds]);
    return null;
}
