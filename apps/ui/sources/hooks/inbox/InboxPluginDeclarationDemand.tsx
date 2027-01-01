import * as React from 'react';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useMachinePresenceMembership } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { PRESENTED_PLUGIN_SLICE_SECTIONS, SESSION_INBOX_RESOURCE_PROJECTION_SECTIONS, slicePluginSections } from '@/sync/domains/plugins/ui/projectionSections';
import { usePluginUiProjectionCurrentness } from '@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { useAppShellMachinePresentationCoverage } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { subscribeCommittedAppShellPluginUiExecutionOriginCandidates } from '@/components/appShell/plugins/committedPluginUiProjection';

// Inbox discovers session-inbox providers from only `sessionInbox` Resource declarations
// and demands Action/UI slices only for plugins that actually declare `sessionInbox`,
// avoiding whole-catalogue Resource/Action/UI hydration for unrelated plugins.
const INBOX_DISCOVERY_SECTIONS = SESSION_INBOX_RESOURCE_PROJECTION_SECTIONS;

export function useInboxPluginDeclarationCoverage() {
    const lifetime = useActiveServerAccountScopeLifetime();
    const { onlineMachineIds } = useMachinePresenceMembership(lifetime?.scope.serverId ?? null, lifetime);
    return useAppShellMachinePresentationCoverage(lifetime, onlineMachineIds, INBOX_DISCOVERY_SECTIONS);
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
    const { pluginUiProjection } = usePluginUiProjectionCurrentness({ ...props, sections: INBOX_DISCOVERY_SECTIONS });
    const resources = pluginUiProjection?.resourcesById;
    const pluginIds = React.useMemo(() => [...new Set(Object.values(resources ?? {})
        .filter(resource => resource.sessionInbox).map(resource => resource.pluginId))].sort(), [resources]);
    const pluginIdsKey = React.useMemo(() => JSON.stringify(pluginIds), [pluginIds]);
    // AppShell publishes an Inbox source only from its plugin's selected origin; keep that selection demanded.
    React.useEffect(() => {
        const releases = (JSON.parse(pluginIdsKey) as string[])
            .map(pluginId => subscribeCommittedAppShellPluginUiExecutionOriginCandidates(pluginId, () => {}));
        return () => { for (const release of releases) release(); };
    }, [pluginIdsKey]);
    return <>{pluginIds.map(pluginId => <InboxPluginSliceDemand
        key={pluginId} machineId={props.machineId} serverId={props.serverId} pluginId={pluginId}
    />)}</>;
}

function InboxPluginSliceDemand(props: Readonly<{ machineId: string; serverId: string; pluginId: string }>) {
    const sections = React.useMemo(() => slicePluginSections(PRESENTED_PLUGIN_SLICE_SECTIONS, props.pluginId), [props.pluginId]);
    usePluginUiProjectionCurrentness({ machineId: props.machineId, serverId: props.serverId, sections });
    return null;
}
