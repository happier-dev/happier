import * as React from 'react';
import type { PluginMachineExecutionOriginV1 } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { usePluginAccountUiProjectionInputs } from '@/sync/domains/plugins/availability/projection';
import {
    createInstalledPluginUiProjectionPublication,
    createPluginUiProjectionUnionPublication,
    projectPluginUiProjectionAvailability,
} from '@/sync/domains/plugins/ui/projectionUnion';
import {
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
        enabled: enabled && (params.accountPluginIds === undefined || hostBundledUiEnabled), pluginIds: params.accountPluginIds,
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
