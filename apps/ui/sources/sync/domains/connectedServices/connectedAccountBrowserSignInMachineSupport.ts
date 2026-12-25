import { resolveConnectedAccountAuthenticationModeMachineRequirement, type PluginConnectedAccountAuthenticationModeV2 } from '@happier-dev/protocol/connect/pluginConnectedAccountAuthenticationV2';
import { supportsMachineOperationProtocolCapabilityV1 } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';

import type { Machine } from '@/sync/domains/state/storageTypes';
import { getVersionSupportState, MINIMUM_CLI_BROWSER_SIGN_IN_VERSION } from '@/utils/system/versionUtils';

export const BROWSER_SIGN_IN_MACHINE_UNAVAILABLE = 'connected_account_browser_sign_in_machine_unavailable';
export const BROWSER_SIGN_IN_MACHINE_RECONNECTING = 'connected_account_browser_sign_in_machine_reconnecting';
export const SIGN_IN_MACHINE_RESTRICTED = 'connected_account_sign_in_machine_restricted';

/**
 * A Machine publishes this support again on every connect, so its absence alone says only that the Machine has not
 * answered yet. The version explains it: known to be too old asks for an update, anything else waits.
 */
export function readConnectedAccountBrowserSignInMachineSupport(
    machine: (Pick<Machine, 'isShared' | 'operationProtocolCapabilities'>
        & Readonly<{ metadata: Readonly<{ happyCliVersion?: string | null }> | null }>) | null | undefined,
): 'supported' | 'custodian_only' | 'cli_update_required' | typeof BROWSER_SIGN_IN_MACHINE_UNAVAILABLE
    | typeof BROWSER_SIGN_IN_MACHINE_RECONNECTING {
    if (!machine) return BROWSER_SIGN_IN_MACHINE_UNAVAILABLE;
    if (machine.isShared) return 'custodian_only';
    if (supportsMachineOperationProtocolCapabilityV1(machine.operationProtocolCapabilities, 'connectedAccountAuthentication')) return 'supported';
    return getVersionSupportState(machine.metadata?.happyCliVersion ?? undefined, MINIMUM_CLI_BROWSER_SIGN_IN_VERSION) === 'unsupported'
        ? 'cli_update_required' : BROWSER_SIGN_IN_MACHINE_RECONNECTING;
}

/**
 * Whether a sign-in that runs on a Machine can run on this one. A Restricted Machine never can: Home gives it neither
 * the sign-in's steps nor the saved account, for a browser sign-in and an imported login alike.
 */
export function readConnectedAccountSignInMachineSupport(
    machine: (Parameters<typeof readConnectedAccountBrowserSignInMachineSupport>[0] & Pick<Machine, 'accessClass'>) | null | undefined,
    browserRequired: boolean,
): ReturnType<typeof readConnectedAccountBrowserSignInMachineSupport> | typeof SIGN_IN_MACHINE_RESTRICTED {
    if (machine?.accessClass === 'restricted' && !machine.isShared) return SIGN_IN_MACHINE_RESTRICTED;
    return browserRequired ? readConnectedAccountBrowserSignInMachineSupport(machine) : 'supported';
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
