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
