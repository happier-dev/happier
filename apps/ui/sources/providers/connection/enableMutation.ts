import type { DaemonProviderConnectionViewV1 } from '@happier-dev/protocol/rpc/providers';
import { classifyProviderEndpointSyntaxScope } from '@happier-dev/protocol/providers/safety/url';

import type { ProviderConnectionActionInputV1 } from '@/providers/actions/client';
import type { useProviderConnectionMutation } from '@/providers/hooks/useProviderConnectionMutation';

/** The first of these addresses that means something else on every Machine. */
export function findLocalProviderAddress(addresses: readonly (string | null)[]): string | null {
    for (const address of addresses) {
        try {
            if (address && classifyProviderEndpointSyntaxScope(address) === 'machine') return address.trim();
        } catch {
            // An incomplete form value does not have a locality yet.
        }
    }
    return null;
}

/**
 * A connection that was on for all Machines moved to a local address, which counts per Machine: the save turns it
 * on for the Machine chosen beside it. Its other Machines are turned on where their own address is known.
 */
export async function turnOnWhereLocalAddressCounts(input: Readonly<{
    run: ReturnType<typeof useProviderConnectionMutation>['run'];
    machineId: string | null;
    previousAddresses: readonly (string | null)[];
    saved: Pick<DaemonProviderConnectionViewV1, 'connectionId' | 'endpoints' | 'grants'>;
    key?: string;
    onSuccess?: () => void;
}>): Promise<boolean> {
    const { saved, machineId } = input;
    if (!machineId || saved.grants.accountState !== 'valid' || saved.grants.enabledMachineIds.includes(machineId)
        || findLocalProviderAddress(input.previousAddresses) || !findLocalProviderAddress(saved.endpoints.map(endpoint => endpoint.baseUrl))) {
        input.onSuccess?.();
        return true;
    }
    const result = await input.run(
        buildProviderConnectionEnableMutation({ connectionId: saved.connectionId, enabled: true, access: 'machine', machineId }),
        input.key ?? `machine:${machineId}`, { confirmed: true, onSuccess: input.onSuccess },
    );
    return result?.status === 'success';
}

/** Connection-wide disable clears all grants; enabling explicitly admits Account access. */
export function buildProviderConnectionEnableMutation(input: Readonly<{
    connectionId: string;
    enabled: boolean;
}> & (Readonly<{ access: 'connection' | 'account' }> | Readonly<{ access: 'machine'; machineId: string }>)):
    Extract<ProviderConnectionActionInputV1, { action: 'setEnabled' }> {
    return {
        action: 'setEnabled', connectionId: input.connectionId, enabled: input.enabled,
        scope: input.access === 'connection' && input.enabled ? 'account' : input.access,
        ...(input.access === 'machine' && input.machineId ? { machineId: input.machineId } : {}),
    };
}
