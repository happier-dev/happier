import type { MachineAdministrationTargetV1 } from '@happier-dev/protocol/account/settings/machineAdministrationSelectionsV1';
import { getPluginMachineExecutionOriginRef, type PluginMachineExecutionOriginV1 } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';

import type { AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { areAccountSettingsScopesEqual } from '@/sync/domains/settings/scope/accountSettingsScope';
import { storage } from '@/sync/domains/state/storageStore';
import { clearMachineAdministrationTargetObservation, readMachineAdministrationTargetObservation, readMachineAdministrationTargetPreferenceFromDevice,
    rememberMachineAdministrationTargetObservation, useMachineAdministrationTargetPreferenceFromDevice,
    writeMachineAdministrationTargetPreferenceToDevice } from '@/sync/domains/state/machineAdministrationUiState';

/** The declared Administration Action commits one explicit choice through this device-local owner. */
export function persistMachineAdministrationTargetSelection(params: Readonly<{
    selectionKey: string;
    target: MachineAdministrationTargetV1 | null;
    expectedSettingsScope: AccountSettingsScope;
}>): boolean {
    const current = storage.getState();
    if (!areAccountSettingsScopesEqual(params.expectedSettingsScope, current.settingsScope)) return false;
    if (params.target === null && params.selectionKey !== MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.managedMachines) {
        clearMachineAdministrationTargetObservation(params.expectedSettingsScope, params.selectionKey);
    }
    return writeMachineAdministrationTargetPreferenceToDevice(params.expectedSettingsScope, params.selectionKey, params.target);
}

export function readMachineAdministrationTargetSelection(scope: AccountSettingsScope, selectionKey: string):
    Readonly<{ available: true; target: MachineAdministrationTargetV1 | null }> | Readonly<{ available: false }> {
    const current = storage.getState();
    return areAccountSettingsScopesEqual(scope, current.settingsScope)
        ? { available: true, target: readMachineAdministrationTargetPreferenceFromDevice(scope, selectionKey) }
        : { available: false };
}

/** Admit fresh operation custody, but remember only the answering device's Machine. */
export async function persistPluginMachineExecutionOriginSelection(params: Readonly<{
    pluginId: string;
    origin: PluginMachineExecutionOriginV1 | null;
    expectedSettingsScope: AccountSettingsScope | null;
    isOriginCurrent: (origin: PluginMachineExecutionOriginV1) => boolean;
    isInvocationCurrent?: () => boolean;
}>): Promise<Readonly<{ status: 'applied' | 'unavailable' }>> {
    const scope = params.expectedSettingsScope;
    const current = () => scope !== null
        && areAccountSettingsScopesEqual(scope, storage.getState().settingsScope)
        && (params.isInvocationCurrent?.() ?? true)
        && (params.origin === null || (getPluginMachineExecutionOriginRef(params.origin).pluginId === params.pluginId
            && params.isOriginCurrent(params.origin)));
    if (!scope || !current()) return { status: 'unavailable' };
    const target = params.origin === null ? null : pluginMachineExecutionOriginTarget(params.pluginId, params.origin);
    return writeMachineAdministrationTargetPreferenceToDevice(scope, pluginRunOnSelectionKey(params.pluginId), target)
        ? { status: 'applied' }
        : { status: 'unavailable' };
}

export const MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 = Object.freeze({
    plugins: 'plugins.home',
    agents: 'agents',
    sourceControl: 'sourceControl.settings',
    mcpServers: 'mcpServers.settings',
    relayDrift: 'server.relayDrift',
    externalSessions: 'externalSessions.settings',
    connectedAccounts: 'connectedAccounts.settings',
    memory: 'memory.settings',
    /** The Machine whose model packs Local models shows; never Voice's execution Machine. */
    localModels: 'localModels.settings',
    pets: 'pets.settings',
    providers: 'providers.settings',
    actions: 'actions.settings',
    managedMachines: 'machines.managed',
    /** Which Machine a vault source installed on several is read from (Saved Secrets). */
    secretVaults: 'secrets.vault',
} as const);

/** Explicit preference takes precedence over the device's automatic/last-used observation. */
export function readSelectedMachineAdministrationTarget(
    explicit: MachineAdministrationTargetV1 | null,
    observed: MachineAdministrationTargetV1 | null,
    canAutomaticallySelect?: (target: MachineAdministrationTargetV1) => boolean,
): MachineAdministrationTargetV1 | null {
    return explicit ?? (observed && (canAutomaticallySelect?.(observed) ?? true) ? observed : null);
}

function pluginMachineExecutionOriginTarget(
    pluginId: string,
    origin: PluginMachineExecutionOriginV1,
): MachineAdministrationTargetV1 {
    if (getPluginMachineExecutionOriginRef(origin).pluginId !== pluginId) {
        throw new Error('Plugin execution origin must belong to the selected plugin');
    }
    return {
        serverIdentityId: origin.serverIdentityId,
        machineId: getPluginMachineExecutionOriginRef(origin).machineId,
    };
}

export function pluginRunOnSelectionKey(pluginId: string): string {
    return `plugin.runOn:${pluginId}`;
}

export function readPluginMachineExecutionTargetPreference(
    scope: AccountSettingsScope | null,
    pluginId: string,
): MachineAdministrationTargetV1 | null {
    return readMachineAdministrationTargetPreferenceFromDevice(scope, pluginRunOnSelectionKey(pluginId));
}

export function usePluginMachineExecutionTargetPreference(
    scope: AccountSettingsScope | null,
    pluginId: string,
): MachineAdministrationTargetV1 | null {
    return useMachineAdministrationTargetPreferenceFromDevice(scope, pluginRunOnSelectionKey(pluginId));
}

/** The active scoped device record is the only preference authority; retired Account pins are inert. */
export function readCurrentPluginMachineExecutionTargetPreference(pluginId: string): MachineAdministrationTargetV1 | null {
    return readPluginMachineExecutionTargetPreference(storage.getState().settingsScope, pluginId);
}

/** A device/Account/Home navigation observation, never explicit placement intent. */
export function readPluginMachineExecutionLastUsedTarget(
    scope: AccountSettingsScope | null,
    pluginId: string,
): MachineAdministrationTargetV1 | null {
    return readMachineAdministrationTargetObservation(scope, `plugin.lastRunOn:${pluginId}`);
}

export function rememberPluginMachineExecutionOriginUse(pluginId: string, origin: PluginMachineExecutionOriginV1, scope: AccountSettingsScope): void {
    const state = storage.getState();
    if (!areAccountSettingsScopesEqual(scope, state.settingsScope)) return;
    rememberMachineAdministrationTargetObservation(scope, `plugin.lastRunOn:${pluginId}`, { serverIdentityId: origin.serverIdentityId,
        machineId: getPluginMachineExecutionOriginRef(origin).machineId });
}
