import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpc';

import { getReadyServerFeatures } from '@/sync/api/capabilities/getReadyServerFeatures';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { resolvePreferredServerIdForSessionId } from '@/sync/runtime/orchestration/serverScopedRpc/resolvePreferredServerIdForSessionId';
import { readRpcErrorCode } from '@/sync/runtime/rpcErrors';
import { canUseSessionRpc, readMachineControlTargetForSession } from '@/sync/ops/sessionMachineTarget';
import {
    readCachedMachineRpcDirectRoute,
    recordCachedMachineRpcDirectRouteUnavailable,
    recordCachedMachineRpcDirectRouteViable,
} from '@/sync/domains/transfers/runtime/transferRouteCache';
import {
    createSessionMachineRpcFallbackCaller,
    type SessionMachineRpcRouteState,
    type SessionMachineRpcFailure,
    type SessionMachineRpcTarget as SessionFileTransferMachineTarget,
} from '@/sync/runtime/sessionMachineRpcFallback';
import {
    INACTIVE_SESSION_RPC_UNAVAILABLE_ERROR,
    resolveSessionFileTransferRouteAvailability,
    resolveSessionRelayTransferAvailability,
    SERVER_TRANSFER_POLICY_UNAVAILABLE_ERROR,
    SERVER_ROUTED_FILE_TRANSFER_TOO_LARGE_ERROR,
} from '@/sync/domains/transfers/runtime/resolveTransferAvailability';

import { classifyBulkTransferRpcMethod } from './classifyBulkTransferRpcMethod';

export {
    INACTIVE_SESSION_RPC_UNAVAILABLE_ERROR,
    SERVER_ROUTED_FILE_TRANSFER_TOO_LARGE_ERROR,
} from '@/sync/domains/transfers/runtime/resolveTransferAvailability';

type TransferRpcSuccess = Readonly<{ success: true }>;
type TransferRpcFailure = SessionMachineRpcFailure;

type SessionFileTransferRpcCallParams<TRequest> = Readonly<{
    request: TRequest;
    machineMethod: string;
    sessionMethod: string;
    sessionRpcTransferSizeBytes?: number | null;
    toMachineRequest?: ((input: Readonly<{
        request: TRequest;
        machineTarget: SessionFileTransferMachineTarget;
    }>) => TRequest) | null;
}>;

export type SessionFileTransferRpcCaller = Readonly<{
    call: <TResponse extends TransferRpcSuccess | TransferRpcFailure, TRequest>(
        params: SessionFileTransferRpcCallParams<TRequest>,
    ) => Promise<TResponse>;
}>;

export function createSessionFileTransferRpcCaller(params: Readonly<{
    sessionId: string;
    sessionRpcTransferSizeBytes?: number | null;
}>): SessionFileTransferRpcCaller {
    const routeState: SessionMachineRpcRouteState = { endpoint: null };

    return {
        call: async <TResponse extends TransferRpcSuccess | TransferRpcFailure, TRequest>(
            callParams: SessionFileTransferRpcCallParams<TRequest>,
        ): Promise<TResponse> => {
            const pinned = routeState.endpoint;
            const machineTarget = pinned
                ? pinned.kind === 'session_rpc' ? null : pinned.machineTarget
                : readMachineControlTargetForSession(params.sessionId);
            const serverId = pinned ? pinned.serverId : resolvePreferredServerIdForSessionId(params.sessionId);
            const bulkTransferPhase = classifyBulkTransferRpcMethod(callParams.machineMethod);
            const isPinnedCleanup = pinned !== null && bulkTransferPhase === 'abort';
            const serverFeatures = isPinnedCleanup ? null : await getReadyServerFeatures({ serverId });
            if (!serverFeatures && bulkTransferPhase === 'init') {
                return {
                    success: false,
                    error: SERVER_TRANSFER_POLICY_UNAVAILABLE_ERROR,
                    errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
                } as TResponse;
            }
            const sessionRpcAvailable = canUseSessionRpc(params.sessionId);
            const sessionRpcTransferSizeBytes = callParams.sessionRpcTransferSizeBytes === undefined
                ? params.sessionRpcTransferSizeBytes : callParams.sessionRpcTransferSizeBytes;

            const preferredRoute = resolveSessionFileTransferRouteAvailability({
                serverId,
                machineTargetAvailable: machineTarget !== null,
                sessionRpcAvailable,
                sessionRpcTransferSizeBytes,
                serverFeatures,
            });
            if (pinned && !isPinnedCleanup) {
                const currentRoute = pinned.kind === 'machine_rpc_scoped'
                    && sessionRpcAvailable && preferredRoute.kind === 'selected'
                    ? resolveSessionRelayTransferAvailability({ serverId, sessionRpcAvailable, sessionRpcTransferSizeBytes, serverFeatures })
                    : preferredRoute;
                if (currentRoute.kind === 'unavailable') return currentRoute.response as TResponse;
            }

            const caller = createSessionMachineRpcFallbackCaller<TransferRpcFailure>({
                sessionId: params.sessionId,
                routeState,
                resolveFallbackRoute: async () => {
                    if (preferredRoute.kind === 'unavailable') return preferredRoute;
                    if (preferredRoute.route.kind === 'server_routed_stream') {
                        return { kind: 'selected', route: preferredRoute.route };
                    }
                    return resolveSessionRelayTransferAvailability({
                        serverId,
                        sessionRpcAvailable,
                        sessionRpcTransferSizeBytes,
                        serverFeatures,
                    });
                },
                shouldAttemptDirectRoute: (target) => {
                    if (preferredRoute.kind !== 'selected' || preferredRoute.route.kind !== 'machine_rpc_direct') {
                        return false;
                    }
                    if (serverId !== getActiveServerSnapshot().serverId || !machineTarget || machineTarget.machineId !== target.machineId) {
                        return false;
                    }

                    const machineRouteCache = readCachedMachineRpcDirectRoute({
                        serverId,
                        remoteMachineId: target.machineId,
                    });
                    return machineRouteCache.status !== 'unavailable';
                },
                onDirectRouteViable: (target) => {
                    recordCachedMachineRpcDirectRouteViable({
                        serverId,
                        remoteMachineId: target.machineId,
                    });
                },
                onDirectRouteUnavailable: ({ machineTarget: target, error }) => {
                    const errorCode = readRpcErrorCode(error);
                    // The Machine answered. A missing handler is not a Machine reachability fact.
                    if (errorCode === RPC_ERROR_CODES.METHOD_NOT_FOUND) return;
                    recordCachedMachineRpcDirectRouteUnavailable(
                        {
                            serverId,
                            remoteMachineId: target.machineId,
                        },
                        errorCode ?? 'machine_rpc_direct_unavailable',
                    );
                },
            });

            const response = await caller.call<TResponse, TRequest>({ ...callParams, bulkTransferPhase });

            // If the session is inactive, callers cannot fall back to server-routed session RPC.
            // Ensure direct-route failures are recorded so feature availability can hide actions
            // after a failure instead of staying stuck at "unknown".
            if (
                machineTarget
                && sessionRpcAvailable === false
                && preferredRoute.kind === 'selected'
                && preferredRoute.route.kind === 'machine_rpc_direct'
                && (response as { success?: unknown } | null)?.success === false
            ) {
                const errorCode = (response as { errorCode?: unknown } | null)?.errorCode;
                if (errorCode === RPC_ERROR_CODES.METHOD_NOT_FOUND) return response;
                recordCachedMachineRpcDirectRouteUnavailable(
                    {
                        serverId,
                        remoteMachineId: machineTarget.machineId,
                    },
                    typeof errorCode === 'string' && errorCode.trim().length > 0
                        ? errorCode
                        : 'machine_rpc_direct_unavailable',
                );
            }

            return response;
        },
    };
}

export async function callSessionFileTransferRpc<TResponse extends TransferRpcSuccess | TransferRpcFailure, TRequest>(params: Readonly<{
    sessionId: string;
    request: TRequest;
    machineMethod: string;
    sessionMethod: string;
    toMachineRequest?: ((input: Readonly<{
        request: TRequest;
        machineTarget: SessionFileTransferMachineTarget;
    }>) => TRequest) | null;
    sessionRpcTransferSizeBytes?: number | null;
}>): Promise<TResponse> {
    const caller = createSessionFileTransferRpcCaller({
        sessionId: params.sessionId,
        sessionRpcTransferSizeBytes: params.sessionRpcTransferSizeBytes,
    });
    return await caller.call<TResponse, TRequest>({
        request: params.request,
        machineMethod: params.machineMethod,
        sessionMethod: params.sessionMethod,
        toMachineRequest: params.toMachineRequest,
    });
}
