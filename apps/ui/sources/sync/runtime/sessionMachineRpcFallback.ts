import { log } from '@/log';
import { getReadyServerFeatures } from '@/sync/api/capabilities/getReadyServerFeatures';
import { apiSocket } from '@/sync/api/session/apiSocket';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { assertRpcResponseWithSuccess } from '@/sync/runtime/assertRpcResponseWithSuccess';
import { resolvePreferredServerIdForSessionId } from '@/sync/runtime/orchestration/serverScopedRpc/resolvePreferredServerIdForSessionId';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { sessionRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc';
import { readRpcErrorCode, RpcError } from '@/sync/runtime/rpcErrors';
import {
    INACTIVE_SESSION_RPC_UNAVAILABLE_ERROR,
    SESSION_MACHINE_TARGET_UNAVAILABLE_ERROR,
    SESSION_MACHINE_TARGET_UNAVAILABLE_ERROR_CODE,
} from '@/sync/runtime/sessionMachineRpcErrorCodes';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { resolveAppSessionTransferAvailability } from '@happier-dev/transfers';
import {
    canUseSessionRpc,
    readMachineControlTargetForSession,
    resolveMachinePathFromSessionBase,
    shouldFallbackToSessionRpc,
} from '@/sync/ops/sessionMachineTarget';

export { INACTIVE_SESSION_RPC_UNAVAILABLE_ERROR };

export type SessionMachineRpcTarget = Readonly<{
    machineId: string;
    basePath: string;
    agentBasePath?: string;
}>;

export type SessionMachineRpcFailure = Readonly<{
    success: false;
    error: string;
    errorCode?: string;
}>;

const GUARDED_MACHINE_RPC_METHOD_PREFIXES = [
    'daemon.bulkTransfer.',
] as const;

const GUARDED_MACHINE_RPC_METHODS = new Set<string>([
    RPC_METHODS.CREATE_DIRECTORY,
    RPC_METHODS.LIST_DIRECTORY,
    RPC_METHODS.GET_DIRECTORY_TREE,
    RPC_METHODS.STAT_FILE,
    RPC_METHODS.RENAME_PATH,
    RPC_METHODS.DELETE_PATH,
    RPC_METHODS.WRITE_FILE,
]);

type SessionMachineRpcSessionRoute = Readonly<{
    kind: 'server_routed_stream';
    serverId: string | undefined;
}>;

type SessionMachineRpcEndpoint = Readonly<{ serverId: string | undefined; accountScope?: ServerAccountScope }> & (
    | Readonly<{ kind: 'machine_rpc_direct' | 'machine_rpc_scoped'; machineTarget: SessionMachineRpcTarget }>
    | Readonly<{ kind: 'session_rpc' }>
);

export type SessionMachineRpcRouteState = { endpoint: SessionMachineRpcEndpoint | null };

type SessionMachineRpcFallbackResolution<TFailure> =
    | Readonly<{
        kind: 'selected';
        route: SessionMachineRpcSessionRoute;
    }>
    | Readonly<{
        kind: 'unavailable';
        response: TFailure;
    }>;

type SessionMachineRpcCallParams<TRequest> = Readonly<{
    request: TRequest;
    machineMethod: string;
    sessionMethod: string;
    toMachineRequest?: ((input: Readonly<{
        request: TRequest;
        machineTarget: SessionMachineRpcTarget;
    }>) => TRequest) | null;
    timeoutMs?: number;
}>;

function isBulkTransferMethod(method: string): boolean {
    return GUARDED_MACHINE_RPC_METHOD_PREFIXES.some((prefix) => method.startsWith(prefix));
}

export function isBulkTransferInitMethod(method: string): boolean {
    return method === RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_INIT
        || method === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT;
}

export function isBulkTransferAbortMethod(method: string): boolean {
    return method === RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_ABORT
        || method === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT;
}

function shouldGuardMachineRpcDirectWithTransferPolicy(machineMethod: string): boolean {
    if (GUARDED_MACHINE_RPC_METHODS.has(machineMethod)) return true;
    return isBulkTransferMethod(machineMethod);
}

async function resolveTransferPolicyAllowsMachineRpcDirect(
    sessionId: string,
    serverId = resolvePreferredServerIdForSessionId(sessionId),
): Promise<boolean> {
    try {
        const serverFeatures = await getReadyServerFeatures({ serverId });

        // Fail closed for guarded methods: if we cannot evaluate policy, we must not attempt
        // `machine_rpc_direct` and risk bypassing server transfer restrictions.
        if (!serverFeatures) return false;

        const availability = resolveAppSessionTransferAvailability({
            machineTargetAvailable: true,
            sessionRpcAvailable: canUseSessionRpc(sessionId),
            serverFeatures,
            // Only enforce "transfer disabled" gating here; size checks are owned by the bulk transfer pipeline.
            sessionRpcTransferSizeBytes: null,
        });

        return availability.kind === 'selected' && availability.route === 'machine_rpc_direct';
    } catch {
        // If server feature evaluation fails, do not attempt `machine_rpc_direct`.
        return false;
    }
}

function readSessionMachineRpcErrorMessage(error: unknown): string {
    if (error instanceof Error && typeof error.message === 'string' && error.message.length > 0) {
        return error.message;
    }
    if (
        typeof error === 'object'
        && error !== null
        && 'message' in error
        && typeof (error as { message?: unknown }).message === 'string'
        && (error as { message: string }).message.length > 0
    ) {
        return (error as { message: string }).message;
    }
    return 'Unknown error';
}

function readInactiveSessionMachineFallbackRoute<TFailure extends SessionMachineRpcFailure>(input: Readonly<{
    sessionId: string;
    machineTarget: SessionMachineRpcTarget;
    fallbackRoute: SessionMachineRpcFallbackResolution<TFailure>;
    machineMethod: string;
}>): SessionMachineRpcSessionRoute | null {
    if (!shouldGuardMachineRpcDirectWithTransferPolicy(input.machineMethod)) {
        return null;
    }
    if (input.fallbackRoute.kind !== 'unavailable') {
        return null;
    }
    if (input.fallbackRoute.response.error !== INACTIVE_SESSION_RPC_UNAVAILABLE_ERROR) {
        return null;
    }

    return {
        kind: 'server_routed_stream',
        serverId: resolvePreferredServerIdForSessionId(input.sessionId),
    };
}

function machineTargetUnavailable(): RpcError {
    return new RpcError(SESSION_MACHINE_TARGET_UNAVAILABLE_ERROR, SESSION_MACHINE_TARGET_UNAVAILABLE_ERROR_CODE);
}

function isActiveMachineEndpoint(endpoint: SessionMachineRpcEndpoint): boolean {
    return endpoint.serverId === getActiveServerSnapshot().serverId
        && (!endpoint.accountScope || endpoint.accountScope.accountId === getActiveServerAccountScope()?.accountId);
}

async function callRpcEndpoint<TResponse extends Readonly<{ success: boolean }>, TRequest>(
    sessionId: string,
    endpoint: SessionMachineRpcEndpoint,
    callParams: SessionMachineRpcCallParams<TRequest>,
    onIssued?: (scope?: ServerAccountScope | null) => void,
): Promise<TResponse> {
    if (endpoint.kind === 'session_rpc') {
        const response = await sessionRpcWithServerScope<TResponse, TRequest>({
            sessionId,
            serverId: endpoint.serverId,
            method: callParams.sessionMethod,
            payload: callParams.request,
            timeoutMs: callParams.timeoutMs,
            ...(onIssued ? { onIssued, expectedAccountScope: endpoint.accountScope ?? null } : {}),
        });
        return assertRpcResponseWithSuccess<TResponse>(response);
    }

    const machineRequest = callParams.toMachineRequest
        ? callParams.toMachineRequest({ request: callParams.request, machineTarget: endpoint.machineTarget })
        : callParams.request;
    if (endpoint.kind === 'machine_rpc_direct') {
        const assertActiveEndpoint = () => {
            if (!isActiveMachineEndpoint(endpoint)) throw machineTargetUnavailable();
        };
        assertActiveEndpoint();
        const options = {
            ...(callParams.timeoutMs ? { timeoutMs: callParams.timeoutMs } : {}),
            ...(onIssued ? { onIssued: () => {
                assertActiveEndpoint();
                onIssued();
            } } : {}),
        };
        const response = await apiSocket.machineRPC<TResponse, TRequest>(
            endpoint.machineTarget.machineId,
            callParams.machineMethod,
            machineRequest,
            callParams.timeoutMs || onIssued ? options : undefined,
        );
        return assertRpcResponseWithSuccess<TResponse>(response);
    }

    const response = await machineRpcWithServerScope<TResponse, TRequest>({
        machineId: endpoint.machineTarget.machineId,
        serverId: endpoint.serverId,
        ...(endpoint.accountScope ? { accountId: endpoint.accountScope.accountId } : {}),
        method: callParams.machineMethod,
        payload: machineRequest,
        preferScoped: true,
        timeoutMs: callParams.timeoutMs,
        ...(onIssued ? { onIssued } : {}),
    });
    return assertRpcResponseWithSuccess<TResponse>(response);
}

export function resolveDefaultSessionRpcFallbackRoute<TFailure>(input: Readonly<{
    sessionId: string;
    inactiveResponse: TFailure;
}>): SessionMachineRpcFallbackResolution<TFailure> {
    if (!canUseSessionRpc(input.sessionId)) {
        return {
            kind: 'unavailable',
            response: input.inactiveResponse,
        };
    }

        return {
            kind: 'selected',
            route: {
                kind: 'server_routed_stream',
                serverId: resolvePreferredServerIdForSessionId(input.sessionId),
            },
        };
}

export function createSessionMachineRpcFallbackCaller<TFailure extends SessionMachineRpcFailure>(params: Readonly<{
    sessionId: string;
    resolveFallbackRoute: () => Promise<SessionMachineRpcFallbackResolution<TFailure>>;
    errorResponse?: ((error: unknown) => TFailure) | null;
    reuseResolvedRoute?: boolean;
    routeState?: SessionMachineRpcRouteState;
    shouldAttemptDirectRoute?: ((machineTarget: SessionMachineRpcTarget) => boolean) | null;
    onDirectRouteViable?: ((machineTarget: SessionMachineRpcTarget) => void) | null;
    onDirectRouteUnavailable?: ((input: Readonly<{ machineTarget: SessionMachineRpcTarget; error: unknown }>) => void) | null;
}>) {
    const routeState = params.routeState ?? { endpoint: null };
    const errorResponse = params.errorResponse ?? ((error: unknown) => ({
        success: false,
        error: readSessionMachineRpcErrorMessage(error),
        errorCode: readRpcErrorCode(error),
    } as TFailure));

    return {
        call: async <TResponse extends Readonly<{ success: boolean }>, TRequest>(
            callParams: SessionMachineRpcCallParams<TRequest>,
        ): Promise<TResponse> => {
            const method = callParams.machineMethod;
            const isBulk = isBulkTransferMethod(method);
            const isInit = isBulkTransferInitMethod(method);
            const guardDirect = shouldGuardMachineRpcDirectWithTransferPolicy(method);
            const shouldPin = isInit
                ? params.routeState !== undefined || params.reuseResolvedRoute === true
                : !isBulk && !params.routeState && params.reuseResolvedRoute === true;
            let issued = false;
            const canFallback = (error: unknown) => shouldFallbackToSessionRpc(params.sessionId, error)
                // An old Home may return METHOD_NOT_AVAILABLE even after forwarding.
                && (!issued || readRpcErrorCode(error) === RPC_ERROR_CODES.METHOD_NOT_FOUND);

            const invoke = async (endpoint: SessionMachineRpcEndpoint): Promise<TResponse> => {
                issued = false;
                let issuedScope: ServerAccountScope | null | undefined;
                const onIssued = isBulk ? (scope?: ServerAccountScope | null) => {
                    issued = true;
                    issuedScope = scope;
                } : undefined;
                const response = await callRpcEndpoint<TResponse, TRequest>(params.sessionId, endpoint, callParams, onIssued);
                if (shouldPin && response.success) {
                    routeState.endpoint = issuedScope
                        ? { ...endpoint, serverId: issuedScope.serverId, accountScope: issuedScope }
                        : endpoint;
                }
                if (endpoint.kind === 'machine_rpc_direct') params.onDirectRouteViable?.(endpoint.machineTarget);
                return response;
            };

            try {
                const pinned = routeState.endpoint;
                if (pinned && (!params.routeState || isBulk)) {
                    // Discarding a transfer acknowledged by this endpoint does not admit any bytes.
                    const isCleanup = isBulkTransferAbortMethod(method);
                    if (pinned.kind !== 'machine_rpc_direct' || !guardDirect || isCleanup
                        || await resolveTransferPolicyAllowsMachineRpcDirect(params.sessionId, pinned.serverId)) {
                        try {
                            return await invoke(pinned);
                        } catch (error) {
                            if (!isBulk || issued || pinned.kind !== 'machine_rpc_direct'
                                || !pinned.accountScope || isActiveMachineEndpoint(pinned)) throw error;
                            if (!isCleanup) {
                                const relay = await params.resolveFallbackRoute();
                                if (relay.kind === 'unavailable' && relay.response.error !== INACTIVE_SESSION_RPC_UNAVAILABLE_ERROR) {
                                    return relay.response as unknown as TResponse;
                                }
                            }
                            return await invoke({ ...pinned, kind: 'machine_rpc_scoped' });
                        }
                    }
                    // Changing routing policy must not send a process-local transfer to another endpoint.
                    if (isBulk) {
                        const route = await params.resolveFallbackRoute();
                        if (route.kind === 'unavailable') return route.response as unknown as TResponse;
                        throw machineTargetUnavailable();
                    }
                    routeState.endpoint = null;
                }

                const machineTarget = readMachineControlTargetForSession(params.sessionId);
                const activeServerId = getActiveServerSnapshot().serverId;
                const accountScope = isInit ? getActiveServerAccountScope() ?? undefined : undefined;
                const transferServerId = isBulk || params.routeState ? activeServerId : undefined;
                if (machineTarget && (params.shouldAttemptDirectRoute?.(machineTarget) ?? true)
                    && (!guardDirect || await resolveTransferPolicyAllowsMachineRpcDirect(params.sessionId, transferServerId))) {
                    try {
                        return await invoke({
                            kind: 'machine_rpc_direct',
                            machineTarget,
                            serverId: activeServerId,
                            accountScope,
                        });
                    } catch (error) {
                        if (!canFallback(error)) throw error;
                        params.onDirectRouteUnavailable?.({ machineTarget, error });
                    }
                }

                const fallback = await params.resolveFallbackRoute();
                const route = fallback.kind === 'selected'
                    ? fallback.route
                    : machineTarget ? readInactiveSessionMachineFallbackRoute({
                        sessionId: params.sessionId, machineTarget, fallbackRoute: fallback, machineMethod: method,
                    }) : null;
                if (!route && fallback.kind === 'unavailable') return fallback.response as unknown as TResponse;

                const serverId = route?.serverId;
                if (guardDirect && machineTarget) {
                    try {
                        return await invoke({ kind: 'machine_rpc_scoped', machineTarget, serverId });
                    } catch (error) {
                        // The inactive-Session exception admits only the Machine route.
                        if (!isInit || fallback.kind !== 'selected' || !canFallback(error)) throw error;
                        const errorCode = readRpcErrorCode(error) ?? 'unknown';
                        log.log('[sessionMachineRpcFallback] Falling back to session RPC method='
                            + method + ' errorCode=' + errorCode);
                    }
                } else if (guardDirect && !isInit) {
                    throw machineTargetUnavailable();
                }

                if (isBulk && !canUseSessionRpc(params.sessionId)) throw machineTargetUnavailable();
                return await invoke({ kind: 'session_rpc', serverId });
            } catch (error) {
                return errorResponse(error) as unknown as TResponse;
            }
        },
    };
}

export async function callSessionMachineRpcWithFallback<
    TResponse extends Readonly<{ success: boolean }>,
    TRequest,
    TFailure extends SessionMachineRpcFailure,
>(params: Readonly<{
    sessionId: string;
    request: TRequest;
    machineMethod: string;
    sessionMethod: string;
    resolveFallbackRoute: () => Promise<SessionMachineRpcFallbackResolution<TFailure>>;
    errorResponse?: ((error: unknown) => TFailure) | null;
    toMachineRequest?: ((input: Readonly<{
        request: TRequest;
        machineTarget: SessionMachineRpcTarget;
    }>) => TRequest) | null;
    timeoutMs?: number;
}>): Promise<TResponse> {
    const caller = createSessionMachineRpcFallbackCaller<TFailure>({
        sessionId: params.sessionId,
        resolveFallbackRoute: params.resolveFallbackRoute,
        errorResponse: params.errorResponse,
    });
    return await caller.call<TResponse, TRequest>({
        request: params.request,
        machineMethod: params.machineMethod,
        sessionMethod: params.sessionMethod,
        toMachineRequest: params.toMachineRequest,
        timeoutMs: params.timeoutMs,
    });
}

export function rebasePathRequestToMachineTarget<TRequest extends Readonly<{ path: string }>>(input: Readonly<{
    request: TRequest;
    machineTarget: SessionMachineRpcTarget;
}>): TRequest {
    return {
        ...input.request,
        path: resolveMachinePathFromSessionBase({
            basePath: input.machineTarget.basePath,
            agentBasePath: input.machineTarget.agentBasePath,
            requestPath: input.request.path,
        }),
    };
}

export function rebaseTransferRequestPathToMachineTarget<TRequest extends Readonly<{ path: string }>>(input: Readonly<{
    request: TRequest;
    machineTarget: SessionMachineRpcTarget;
}>): TRequest {
    return rebasePathRequestToMachineTarget(input);
}

export function rebaseWorkspaceRootRequestToMachineTarget<TRequest extends Readonly<{ uploadLocation?: string }>>(input: Readonly<{
    request: TRequest;
    machineTarget: SessionMachineRpcTarget;
}>): TRequest & Readonly<{ workspaceRootPath?: string }> {
    if (input.request.uploadLocation !== 'workspace') {
        return input.request;
    }

    return {
        ...input.request,
        workspaceRootPath: resolveMachinePathFromSessionBase({
            basePath: input.machineTarget.basePath,
            agentBasePath: input.machineTarget.agentBasePath,
            requestPath: '.',
        }),
    };
}

export function rebaseFromToRequestToMachineTarget<TRequest extends Readonly<{ from: string; to: string }>>(input: Readonly<{
    request: TRequest;
    machineTarget: SessionMachineRpcTarget;
}>): TRequest {
    return {
        ...input.request,
        from: resolveMachinePathFromSessionBase({
            basePath: input.machineTarget.basePath,
            agentBasePath: input.machineTarget.agentBasePath,
            requestPath: input.request.from,
        }),
        to: resolveMachinePathFromSessionBase({
            basePath: input.machineTarget.basePath,
            agentBasePath: input.machineTarget.agentBasePath,
            requestPath: input.request.to,
        }),
    };
}
