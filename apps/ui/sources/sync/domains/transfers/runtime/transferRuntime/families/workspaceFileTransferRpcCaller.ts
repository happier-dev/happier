import { readMachineRequestReachabilityFailureCodeV1 } from '@happier-dev/protocol/machines/machineReachabilityV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { resolveMachineRpcAvailabilityFailure } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { assertRpcResponseWithSuccess } from '@/sync/runtime/assertRpcResponseWithSuccess';
import { callGuardedMachineRpcWithPolicy } from '@/sync/runtime/orchestration/serverScopedRpc/guardedMachineRpc';

import { readTransferFailureCode } from '../plumbing/transferFailureCode';

type WorkspaceFileTransferRpcCallParams<TRequest> = Readonly<{
    request: TRequest;
    machineMethod: string;
    timeoutMs?: number | null;
    /** The caller owns cancellation; this guarded boundary must preserve it. */
    signal?: AbortSignal | null;
}>;

export type WorkspaceFileTransferRpcCaller = Readonly<{
    call: <TResponse extends Readonly<{ success: boolean }>, TRequest>(
        params: WorkspaceFileTransferRpcCallParams<TRequest>,
    ) => Promise<TResponse>;
}>;

function normalizeServerId(serverId?: string | null): string | undefined {
    return typeof serverId === 'string' ? serverId : undefined;
}

export function createWorkspaceFileTransferRpcCaller(params: Readonly<{
    machineId: string;
    serverId?: string | null;
    accountId?: string;
}>): WorkspaceFileTransferRpcCaller {
    return {
        call: async <TResponse extends Readonly<{ success: boolean }>, TRequest>(
            callParams: WorkspaceFileTransferRpcCallParams<TRequest>,
        ): Promise<TResponse> => {
            try {
                const response = await callGuardedMachineRpcWithPolicy<unknown, TRequest>({
                    machineId: params.machineId,
                    serverId: normalizeServerId(params.serverId),
                    ...(params.accountId ? { accountId: params.accountId } : {}),
                    timeoutMs: typeof callParams.timeoutMs === 'number' ? callParams.timeoutMs : undefined,
                    ...(callParams.signal ? { signal: callParams.signal } : {}),
                    preferScoped: true,
                    method: callParams.machineMethod,
                    payload: callParams.request,
                });

                return assertRpcResponseWithSuccess<TResponse>(response);
            } catch (error) {
                const availability = callParams.machineMethod === RPC_METHODS.STAT_FILE
                    ? resolveMachineRpcAvailabilityFailure(error)
                    : null;
                return {
                    success: false,
                    error: availability?.error ?? (error instanceof Error ? error.message : 'Workspace transfer RPC failed'),
                    errorCode: readMachineRequestReachabilityFailureCodeV1(error) ?? availability?.errorCode ?? readTransferFailureCode(error),
                } as unknown as TResponse;
            }
        },
    };
}
