import * as React from 'react';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { configuredExternalSessionSourceSettingsKeys } from '@happier-dev/protocol/plugins/backendExternalSessionSourceInstances';

import { DAEMON_AGENT_CATALOG_SECTIONS } from '@/agents/backendCatalog/agentCatalogSections';
import type { DaemonMergedProjectionInputs } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { AGENT_SCOPED_PLUGIN_SETTINGS_SECTIONS } from '@/agents/registry/agentScopedPluginSettingsDeclarations';
import { useAgentScopedPluginSettingsSnapshot } from '@/agents/registry/useAgentScopedPluginSettingsSnapshot';
import { selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';

export const EXTERNAL_SESSION_BROWSE_PROJECTION_SECTIONS = [...new Set([
    ...DAEMON_AGENT_CATALOG_SECTIONS,
    ...AGENT_SCOPED_PLUGIN_SETTINGS_SECTIONS,
])];

export function useExternalSessionBrowseSettings(params: Readonly<{
    agentId?: string | null;
    machineId?: string | null;
    serverId?: string | null;
    projectionInputs: DaemonMergedProjectionInputs | null | undefined;
}>) {
    const presented = useLayoutPresentationActive();
    const sources = params.agentId
        ? params.projectionInputs?.pluginProjectionV2?.agentsById[params.agentId]?.externalSessions?.sources
        : undefined;
    const accountFieldIds = React.useMemo(() => configuredExternalSessionSourceSettingsKeys(sources ?? []), [sources]);
    const accountLifetime = useActiveServerAccountScopeLifetime(presented && accountFieldIds.length > 0);
    const serverId = params.serverId ?? accountLifetime?.scope.serverId ?? null;
    const enabled = presented && selectActiveServerAccountScopeForServer(accountLifetime?.scope ?? null, serverId) !== null;
    const { snapshot, readiness } = useAgentScopedPluginSettingsSnapshot({
        agentId: params.agentId,
        machineId: params.machineId,
        projectionInputs: params.projectionInputs,
        serverId,
        accountLifetime,
        accountFieldIds,
        enabled,
    });
    return {
        settings: enabled ? snapshot?.account : undefined,
        settingsPending: enabled && readiness !== null && !readiness.ready && !readiness.settled,
    };
}
