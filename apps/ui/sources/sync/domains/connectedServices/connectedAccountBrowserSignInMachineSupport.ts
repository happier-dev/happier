import { resolveConnectedAccountAuthenticationModeMachineRequirement, type PluginConnectedAccountAuthenticationModeV2 } from '@happier-dev/protocol/connect/pluginConnectedAccountAuthenticationV2';
import { supportsMachineOperationProtocolCapabilityV1 } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';

import type { Machine } from '@/sync/domains/state/storageTypes';

export const BROWSER_SIGN_IN_MACHINE_UNAVAILABLE = 'connected_account_browser_sign_in_machine_unavailable';

export function readConnectedAccountBrowserSignInMachineSupport(
    machine: Pick<Machine, 'isShared' | 'operationProtocolCapabilities'> | null | undefined,
): 'supported' | 'custodian_only' | 'cli_update_required' | typeof BROWSER_SIGN_IN_MACHINE_UNAVAILABLE {
    if (!machine) return BROWSER_SIGN_IN_MACHINE_UNAVAILABLE;
    if (machine.isShared) return 'custodian_only';
    return supportsMachineOperationProtocolCapabilityV1(machine.operationProtocolCapabilities, 'connectedAccountAuthentication')
        ? 'supported' : 'cli_update_required';
}

/**
 * Which of a service's sign-in methods run without a Machine on this host, and why the others need one. The Connect
 * sheet, the host that starts the attempt and a step that offers the sign-in all read this one answer.
 */
export function readConnectedAccountModePlacement(
    modes: readonly PluginConnectedAccountAuthenticationModeV2[],
    browser: boolean,
    operation: 'authentication' | 'testConnection' = 'authentication',
) {
    const requirement = (mode: PluginConnectedAccountAuthenticationModeV2) =>
        resolveConnectedAccountAuthenticationModeMachineRequirement(mode, browser, operation);
    const machineRequiredModeIds = modes.filter(mode => requirement(mode)).map(mode => mode.id);
    const browserRequiredModeIds = modes.filter(mode => requirement(mode) === 'browser_unreachable').map(mode => mode.id);
    return { status: 'available' as const,
        ...(browserRequiredModeIds.length ? { browserRequiredModeIds: Object.freeze(browserRequiredModeIds) } : {}),
        modeIds: Object.freeze(modes.filter(mode => !machineRequiredModeIds.includes(mode.id)).map(mode => mode.id)),
        ...(machineRequiredModeIds.length ? { machineRequiredModeIds: Object.freeze(machineRequiredModeIds),
            machineUnavailableCode: browserRequiredModeIds.length ? BROWSER_SIGN_IN_MACHINE_UNAVAILABLE : 'connected_account_authentication_mode_unavailable' } : {}) };
}

/** Every sign-in method of an Account-hosted service needs a Machine here, so connecting it starts nowhere without one. */
export function connectedAccountSignInNeedsMachine(
    authentication: Readonly<{ account?: unknown; modes: readonly PluginConnectedAccountAuthenticationModeV2[] }> | undefined,
    browser: boolean,
): boolean {
    if (!authentication?.account) return false;
    const placement = readConnectedAccountModePlacement(authentication.modes, browser);
    return placement.machineRequiredModeIds !== undefined && placement.modeIds.length === 0;
}
