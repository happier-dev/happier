import * as React from 'react';
import { useLocalSearchParams, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import type { MachineAdministrationTargetSelectionOptions } from '@/sync/domains/machines/administration/useTargetSelection';
import { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } from '@/sync/domains/machines/administration/selectionPreferences';
import { useScopedPluginSettingsDaemonTargetBinding } from '@/sync/domains/machines/administration/scopedPluginSettingsTarget';
import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import type { DaemonProjectionSectionDemand } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';

import { readStoreMachineRoute } from './pluginsSurfaceRoutes';
import { usePluginMachineDetails } from './usePluginMachineDetails';
import { readDevelopmentPlugins } from './pluginMarketplaceModel';
export { MARKETPLACE_CAPABILITY_REQUEST } from './usePluginMachineDetails';

export type PluginsRouteMachine = Pick<MachineAdministrationTargetSelectionOptions, 'initialTarget' | 'onTargetCommitted'>;

/**
 * The machine a plugin page's address names. It leads this page without changing the saved choice, and an
 * address that names no readable machine chooses none. Choosing by hand takes it out of the address.
 */
export function usePluginsRouteMachine(): PluginsRouteMachine {
    const router = useRouter();
    const { machine } = useLocalSearchParams();
    const release = useEventCallback(() => router.setParams({ machine: undefined }));
    return React.useMemo(() => {
        if (machine === undefined) return {};
        const routed = readStoreMachineRoute({ machine });
        return { onTargetCommitted: release, initialTarget: routed ? { machineId: routed.machineId,
            serverIdentityId: resolvePortableServerIdentityForRoutingId(routed.serverId) ?? routed.serverId } : null };
    }, [machine, release]);
}

/**
 * The machine the Plugins surfaces administer and its marketplace capability snapshot: the one
 * reader shared with explicit Store Machine detail. Administration supplies its preference-bound
 * target; the extracted reader owns the cache/reconnect lifecycle without selecting a Machine.
 */
export function usePluginsAdministrationTarget(params: Readonly<{
    enabled?: boolean;
    projectionRefreshKey?: number;
    projectionSections?: DaemonProjectionSectionDemand;
    listingChoices?: boolean;
    routeMachine?: PluginsRouteMachine;
}> = {}) {
    // The one administration-target owner. It supplies the selection, the exact Settings/Secrets
    // record target, and the single currentness fence every asynchronous write re-checks.
    const administration = useScopedPluginSettingsDaemonTargetBinding(
        MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.plugins,
        // A visible listing offers Install on Machines and needs its eligible choices.
        { rows: params.listingChoices ? 'choices' : 'selected', ...params.routeMachine },
    );
    const executionTarget = administration.executionTarget;
    const details = usePluginMachineDetails({ selectedTarget: administration.selection.selectedTarget,
        executionTarget, enabled: params.enabled !== false });
    const daemonMergedProjection = useDaemonMergedProjectionInputs({
        accountLifetime: details.accountLifetime,
        machineId: executionTarget?.machine.id,
        serverId: executionTarget?.serverId,
        enabled: params.enabled !== false && params.projectionRefreshKey !== undefined && executionTarget !== null,
        // The Machine inventory owns registry revisions. A same-version reconnect supplies fresh demand.
        refreshKey: `${params.projectionRefreshKey ?? 0}:${details.reconnectSequence}`,
        sections: params.projectionSections ?? 'complete',
    });
    const state = details.machineCapabilities.state;
    const hasCapabilitySnapshot = (state.status === 'loaded' || state.status === 'loading' || state.status === 'error')
        && state.snapshot !== undefined;
    const developmentPlugins = React.useMemo(() => readDevelopmentPlugins(state, details.installedPlugins),
        [state, details.installedPlugins]);
    // Retain display facts for one exact Account/Machine; admission always uses current native readiness.
    const retained = React.useRef({ scopeKey: details.selectedMachineScopeKey,
        installedPlugins: details.installedPlugins, developmentPlugins, projectionInputs: daemonMergedProjection.inputs });
    if (retained.current.scopeKey !== details.selectedMachineScopeKey) {
        retained.current = { scopeKey: details.selectedMachineScopeKey,
            installedPlugins: hasCapabilitySnapshot ? details.installedPlugins : [],
            developmentPlugins: hasCapabilitySnapshot ? developmentPlugins : [],
            projectionInputs: daemonMergedProjection.inputs };
    } else {
        retained.current = { scopeKey: details.selectedMachineScopeKey,
            installedPlugins: hasCapabilitySnapshot ? details.installedPlugins : retained.current.installedPlugins,
            developmentPlugins: hasCapabilitySnapshot ? developmentPlugins : retained.current.developmentPlugins,
            projectionInputs: daemonMergedProjection.inputs ?? retained.current.projectionInputs };
    }
    return {
        administration,
        executionTarget,
        ...details,
        hasCapabilitySnapshot,
        installedPlugins: retained.current.installedPlugins,
        developmentPlugins: retained.current.developmentPlugins,
        daemonMergedProjection,
        projectionInputs: retained.current.projectionInputs,
    };
}
