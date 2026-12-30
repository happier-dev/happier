import { createPreparedMachineTransferRpcRequester } from '@happier-dev/transfers';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { MachineCarrierHttpRequester } from './machineCarrierHttpLease';

/** The Home transports the same prepared capability and encrypted HTTP phase bodies. */
export function createMachineCarrierServerRpcRequester(input: Readonly<{
    machineId: string;
    serverId: string;
    accountId?: string;
    operationId: string;
    /** Optional late-bound reader used when a server_rpc carrier was pre-acquired before prepare returned the daemon-minted id. */
    resolveOperationId?: () => string;
    accountLifetime?: ServerAccountScopeLifetime;
}>): MachineCarrierHttpRequester {
    return createPreparedMachineTransferRpcRequester({
        resolveOperationId: input.resolveOperationId ?? (() => input.operationId),
        invoke: async (method, payload, signal) => {
            if (input.accountLifetime && !input.accountLifetime.isCurrent()) throw new Error('action_account_scope_changed');
            const response = await machineRpcWithServerScope({
                machineId: input.machineId, serverId: input.serverId,
                accountId: input.accountLifetime?.scope.accountId ?? input.accountId,
                method, payload, preferScoped: true,
                ...(signal ? { signal } : {}),
            });
            if (input.accountLifetime && !input.accountLifetime.isCurrent()) throw new Error('action_account_scope_changed');
            return response;
        },
    });
}
