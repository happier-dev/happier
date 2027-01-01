import * as React from 'react';
import type { PluginMachineExecutionOriginV1 } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { createAppShellPluginUiProjectionPublication,
    EMPTY_APP_SHELL_PLUGIN_UI_PROJECTION_SNAPSHOT,
    type AppShellPluginUiProjectionPublication } from '@/components/appShell/plugins/appShellPluginUiProjectionPublication';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { useIsMachineListSettled } from '@/sync/store/hooks';
import { useMachinePresenceMembership } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { usePluginAccountUiProjectionInputs } from '@/sync/domains/plugins/availability/projection';
import {
    EMPTY_PLUGIN_UI_EXECUTION_ORIGIN_CANDIDATES,
    readCurrentAppShellPluginUiExecutionOriginCandidates,
    subscribeCommittedAppShellPluginUiExecutionOriginCandidates,
} from '@/components/appShell/plugins/committedPluginUiProjection';
import {
    createInstalledPluginUiProjectionPublication,
    createPluginUiProjectionUnionPublication,
    projectPluginUiProjectionAvailability,
} from '@/sync/domains/plugins/ui/projectionUnion';
import {
    resolvePluginUiProjectionPlatform,
    usePluginUiProjectionCurrentness,
    type PluginUiProjectionCurrentness,
} from '@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness';

export { PLUGIN_SEARCH_SECTIONS } from '@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness';

export function useScopedPluginUiProjection(params: Readonly<{
    machineId?: string | null;
    serverId?: string | null;
    enabled?: boolean;
    includeConnectedAccountPurposes?: boolean;
    sections?: readonly string[];
    accountLifetime?: ServerAccountScopeLifetime | null;
    accountPluginIds?: readonly string[];
    addressedCensus?: boolean;
}>): PluginUiProjectionCurrentness {
    const machine = usePluginUiProjectionCurrentness(params);
    const enabled = params.enabled !== false;
    const serverId = params.serverId?.trim() || null;
    // Machine currentness already resolves its exact Home. A machine-less
    // surface borrows the same credential owner, never the AppShell fleet.
    const { binding } = useServerCredentialAccountScopeBinding(enabled && !machine.machineId && params.accountLifetime === undefined ? serverId : null);
    const accountLifetime = enabled ? params.accountLifetime !== undefined ? params.accountLifetime
        : machine.machineId ? machine.accountLifetime
        : serverId ? binding : captureActiveServerAccountScopeLifetime() : null;
    const hostBundledUiEnabled = useFeatureEnabled(enabled ? 'plugins.ui.reactNativeBundles' : null, {
        scopeKind: 'spawn', serverId: accountLifetime?.scope.serverId ?? serverId,
    });
    const availability = usePluginAccountUiProjectionInputs(accountLifetime?.scope ?? null, {
        enabled: enabled && (params.accountPluginIds === undefined || hostBundledUiEnabled),
        pluginIds: params.accountPluginIds, addressedCensus: params.addressedCensus,
    });
    // Purpose admission consumes the selected Machine's complete declaration and currentness.
    // The app-wide Account/UI union omits Machine catalogs and has independent readiness.
    const accountUiProjection = enabled && hostBundledUiEnabled && !params.includeConnectedAccountPurposes
        ? availability?.accountUiProjection ?? null : null;
    const machineUnionRef = React.useRef<ReturnType<typeof createPluginUiProjectionUnionPublication> | null>(null);
    const accountMergeRef = React.useRef<ReturnType<typeof createInstalledPluginUiProjectionPublication> | null>(null);
    // Stamp the exact Machine's retained/current rows before introducing an
    // independently current Account catalog. The aggregate interaction bit
    // cannot turn an offline Machine contribution into executable authority.
    // This surface already addresses a Machine. Its admitted occurrences
    // supply that Machine's Resources when portable Account UI is merged in.
    const packages = accountUiProjection && machine.machineId ? machine.pluginUiProjection?.installedPackagesById : undefined;
    const machineOrigins = React.useMemo(() => {
        if (!packages) return undefined;
        const origins = new Map<string, PluginMachineExecutionOriginV1>();
        for (const [pluginId, { executionOrigin }] of Object.entries(packages)) {
            if (executionOrigin) origins.set(pluginId, executionOrigin);
        }
        return origins;
    }, [packages]);
    let pluginUiProjection = machine.pluginUiProjection;
    if (enabled && (accountUiProjection || machine.pluginUiProjection)) {
        const stampedMachine = accountUiProjection && machine.machineId
            ? (machineUnionRef.current ??= createPluginUiProjectionUnionPublication()).publish([{
                machineId: machine.machineId, serverId: machine.serverId,
                projection: machine.pluginUiProjection, phase: machine.phase,
                interactionEnabled: machine.interactionEnabled, unavailableReasonCode: machine.unavailableReasonCode,
            }], machineOrigins)
            : null;
        pluginUiProjection = (accountMergeRef.current ??= createInstalledPluginUiProjectionPublication()).publish(
            accountUiProjection ? [accountUiProjection] : [],
            accountUiProjection ? (stampedMachine?.pluginUiProjection ?? null) : machine.pluginUiProjection,
        );
    }
    const { phase, interactionEnabled, unavailableReasonCode } = enabled
        ? projectPluginUiProjectionAvailability(machine, accountUiProjection)
        : machine;
    return React.useMemo(() => ({ ...machine, pluginUiProjection, accountLifetime, phase, interactionEnabled, unavailableReasonCode }),
        [accountLifetime, interactionEnabled, machine, phase, pluginUiProjection, unavailableReasonCode]);
}

export type ScopedPluginUiPublication = Readonly<{
    accountLifetime: ServerAccountScopeLifetime;
    publication: AppShellPluginUiProjectionPublication;
}>;

export const ScopedPluginUiOriginPublicationContext = React.createContext<ScopedPluginUiPublication | null>(null);

/** Read and hold origin demand against the publication that serves this surface. */
export function usePluginUiExecutionOriginFacts(
    pluginId: string,
    active: boolean,
    addressed?: ScopedPluginUiPublication | null,
    scope?: ServerAccountScopeLifetime['scope'],
) {
    const readCurrentCandidates = React.useCallback(() => {
        if (addressed === undefined) {
            return readCurrentAppShellPluginUiExecutionOriginCandidates(pluginId, scope && { scope, declarationsOnly: true });
        }
        return addressed?.publication.readExecutionOriginCandidates(pluginId) ?? EMPTY_PLUGIN_UI_EXECUTION_ORIGIN_CANDIDATES;
    }, [addressed, pluginId, scope]);
    const readPresentedCandidates = React.useCallback(() => active ? readCurrentCandidates()
        : EMPTY_PLUGIN_UI_EXECUTION_ORIGIN_CANDIDATES, [active, readCurrentCandidates]);
    const subscribeCandidates = React.useCallback((listener: () => void) => {
        if (!active) return () => {};
        if (addressed === undefined) return subscribeCommittedAppShellPluginUiExecutionOriginCandidates(pluginId, listener);
        if (addressed === null) return () => {};
        const release = addressed.publication.acquireExecutionOriginDemand(pluginId);
        const unsubscribe = addressed.publication.subscribe(listener);
        return () => { unsubscribe(); release(); };
    }, [active, addressed, pluginId]);
    const supplied = React.useSyncExternalStore(subscribeCandidates, readPresentedCandidates, readPresentedCandidates);
    return { supplied, readCurrentCandidates };
}

/** What a mounted addressed Home publishes, for a surface inside that Home's page. */
export function useScopedPluginUiPublicationProjection({ accountLifetime, publication }: ScopedPluginUiPublication) {
    const snapshot = React.useSyncExternalStore(publication.subscribe, publication.getSnapshot, publication.getSnapshot);
    const catalog = snapshot.accountLifetime === accountLifetime && accountLifetime.isCurrent()
        ? snapshot : EMPTY_APP_SHELL_PLUGIN_UI_PROJECTION_SNAPSHOT;
    return { targets: catalog.projectionTargets, projection: {
        ...projectPluginUiProjectionAvailability(catalog.projectionUnion, catalog.accountUiProjection),
        pluginUiProjection: catalog.pluginUiProjection,
        // Browser targets belong to a single Machine and cannot be merged.
        pluginBrowserProjection: catalog.projectionUnion.machineId
            ? catalog.currentnessForActiveAccountByMachineId.get(catalog.projectionUnion.machineId)?.pluginBrowserProjection ?? null
            : null,
        accountLifetime, machineId: catalog.projectionUnion.machineId, serverId: accountLifetime.scope.serverId,
        platform: resolvePluginUiProjectionPlatform(),
        hasEstablishingMembers: catalog.accountCensusPending || catalog.projectionUnion.hasEstablishingMembers,
    } };
}

/** The same declarative union as the shell, scoped to an admitted addressed Home. */
export function useScopedPluginAccountUiPublication(accountLifetime: ServerAccountScopeLifetime): ScopedPluginUiPublication;
export function useScopedPluginAccountUiPublication(accountLifetime: ServerAccountScopeLifetime | null): ScopedPluginUiPublication | null;
export function useScopedPluginAccountUiPublication(accountLifetime: ServerAccountScopeLifetime | null) {
    const serverId = accountLifetime?.scope.serverId ?? null;
    const presented = useLayoutPresentationActive(accountLifetime !== null);
    const hostBundledUiEnabled = useFeatureEnabled(accountLifetime ? 'plugins.ui.reactNativeBundles' : null, { scopeKind: 'spawn', serverId });
    const availabilityInputs = usePluginAccountUiProjectionInputs(accountLifetime?.scope ?? null, {
        addressedCensus: true, observeOnly: !presented,
    });
    const activeInventoryLoaded = useIsMachineListSettled(serverId);
    const { onlineMachineIds, selectableMachineIds } = useMachinePresenceMembership(serverId, accountLifetime, accountLifetime !== null);
    const serverProfilesGeneration = useServerProfilesGeneration(accountLifetime !== null);
    const binding = React.useMemo(() => accountLifetime
        ? { accountLifetime, publication: createAppShellPluginUiProjectionPublication() } : null, [accountLifetime]);
    React.useLayoutEffect(() => {
        binding?.publication.publishSources({ accountLifetime, availabilityInputs, activeServerId: serverId,
            serverProfilesGeneration, hostBundledUiEnabled, activeInventoryLoaded, onlineMachineIds, selectableMachineIds });
    }, [accountLifetime, activeInventoryLoaded, availabilityInputs, binding, hostBundledUiEnabled, onlineMachineIds,
        selectableMachineIds, serverId, serverProfilesGeneration]);
    React.useEffect(() => () => binding?.publication.dispose(), [binding]);
    React.useEffect(() => {
        if (serverId && presented && accountLifetime?.isCurrent() && !activeInventoryLoaded) {
            void getSyncSingleton().refreshMachines({ serverId }).catch(() => undefined);
        }
    }, [accountLifetime, activeInventoryLoaded, presented, serverId]);
    return binding;
}

export function useScopedPluginAccountUiProjection(accountLifetime: ServerAccountScopeLifetime) {
    const binding = useScopedPluginAccountUiPublication(accountLifetime);
    return { binding, ...useScopedPluginUiPublicationProjection(binding) };
}
