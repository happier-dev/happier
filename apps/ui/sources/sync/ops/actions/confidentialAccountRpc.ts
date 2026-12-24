import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';

import type { LazyActionAccountContext } from './actionAccountContext';

/**
 * Call a Machine for this Account's own private values. An encrypted Account uses its encrypted Machine RPC; a Plain
 * one reaches only the verified loopback peer. The receiving Machine decides whether the path it got may answer.
 */
export async function confidentialAccountRpc(input: Readonly<{
    account: Pick<LazyActionAccountContext, 'serverId' | 'accountId'>;
    mode: Awaited<ReturnType<LazyActionAccountContext['resolveAccountMode']>>;
    machineId: string;
    method: string;
    payload: unknown;
    signal?: AbortSignal;
}>): Promise<unknown> {
    const { account, mode, machineId, method, payload, signal } = input;
    return await machineRpcWithServerScope({
        serverId: account.serverId, accountId: account.accountId, machineId, method, payload, signal,
        // A remote requester uses its existing encrypted Socket RPC. The
        // receiver checks the exact admitted codec before opening the value.
        ...(mode === 'e2ee' ? { onContentMode: () => undefined } : {}),
    });
}
