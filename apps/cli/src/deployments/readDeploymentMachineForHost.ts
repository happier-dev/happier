import type { Machine } from '@/api/types';
import { ApiClient } from '@/api/api';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { StoredCredentials } from '@/persistence';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';

/**
 * Reads a computer for a deployment. This computer reads its own record as itself: a requester who may
 * deploy here needn't hold this computer's content key. Another computer is read with the requester's access.
 */
export async function readDeploymentMachineForHost(
    host: Readonly<{ credentials: StoredCredentials; installedCredentials?: StoredCredentials; serverHttpBaseUrl: string; machineId: string;
        readMachine?(machineId: string, options?: Readonly<{ signal?: AbortSignal }>): Promise<Machine | null> }>,
    machineId: string,
    options: Readonly<{ authorization?: ExternalActionExecutionAuthorizationV1; signal?: AbortSignal; effectActionId?: string }>,
): Promise<Machine | null> {
    const { authorization, signal, effectActionId } = options;
    return await runWithServerHttpBaseUrl(host.serverHttpBaseUrl, async () => {
        if (authorization && machineId !== host.machineId) {
            return ApiClient.getRequesterMachine(machineId, { authorization, signal, ...(effectActionId ? { effectActionId } : {}) });
        }
        if (host.readMachine) return host.readMachine(machineId, { signal });
        const credentials = machineId === host.machineId ? host.installedCredentials ?? host.credentials : host.credentials;
        return (await ApiClient.create(credentials)).getMachine(machineId, { signal });
    });
}
