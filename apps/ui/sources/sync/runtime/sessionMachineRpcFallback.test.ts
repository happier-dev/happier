import { afterEach, describe, expect, it, vi } from 'vitest';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { FeaturesResponse } from '@happier-dev/protocol';
import { log } from '@/log';

const {
    machineRPC,
    machineRpcWithServerScopeMock,
    sessionRpcWithServerScopeMock,
    getReadyServerFeaturesMock,
    resolvePreferredServerIdForSessionIdMock,
    readMachineTargetForSessionMock,
    canUseSessionRpcMock,
    shouldFallbackToSessionRpcMock,
} = vi.hoisted(() => ({
    machineRPC: vi.fn(),
    machineRpcWithServerScopeMock: vi.fn(),
    sessionRpcWithServerScopeMock: vi.fn(),
    getReadyServerFeaturesMock: vi.fn<(params: unknown) => Promise<FeaturesResponse | null>>(),
    resolvePreferredServerIdForSessionIdMock: vi.fn<(sessionId: string) => string | undefined>(),
    readMachineTargetForSessionMock: vi.fn(),
    canUseSessionRpcMock: vi.fn(),
    shouldFallbackToSessionRpcMock: vi.fn(),
}));

vi.mock('@/sync/api/session/apiSocket', () => ({
    apiSocket: {
        machineRPC,
    },
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc', () => ({
    sessionRpcWithServerScope: (params: unknown) => sessionRpcWithServerScopeMock(params),
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: (params: unknown) => machineRpcWithServerScopeMock(params),
}));

vi.mock('@/sync/api/capabilities/getReadyServerFeatures', () => ({
    getReadyServerFeatures: (params: unknown) => getReadyServerFeaturesMock(params),
    getCachedReadyServerFeatures: () => null,
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/resolvePreferredServerIdForSessionId', () => ({
    resolvePreferredServerIdForSessionId: (sessionId: string) => resolvePreferredServerIdForSessionIdMock(sessionId),
}));

vi.mock('@/sync/ops/sessionMachineTarget', () => ({
    readMachineTargetForSession: (sessionId: string) => readMachineTargetForSessionMock(sessionId),
    readMachineControlTargetForSession: (sessionId: string) => readMachineTargetForSessionMock(sessionId),
    canUseSessionRpc: (sessionId: string) => canUseSessionRpcMock(sessionId),
    shouldFallbackToSessionRpc: (sessionId: string, error: unknown) =>
        shouldFallbackToSessionRpcMock(sessionId, error),
    resolveMachinePathFromSessionBase: ({ basePath, requestPath }: { basePath: string; requestPath?: string }) =>
        requestPath ? `${basePath}/${requestPath}` : basePath,
}));

import {
    INACTIVE_SESSION_RPC_UNAVAILABLE_ERROR,
    callSessionMachineRpcWithFallback,
    createSessionMachineRpcFallbackCaller,
    resolveDefaultSessionRpcFallbackRoute,
} from './sessionMachineRpcFallback';

function createServerFeatures(partial?: Readonly<{
    features?: unknown;
    capabilities?: unknown;
}>): FeaturesResponse {
    return {
        features: {
            machines: {
                enabled: true,
                transfer: {
                    enabled: true,
                    serverRouted: {
                        enabled: true,
                    },
                },
            },
            ...(partial?.features as object | undefined ?? {}),
        },
        capabilities: {
            ...(partial?.capabilities as object | undefined ?? {}),
        },
    } as FeaturesResponse;
}

afterEach(() => {
    vi.restoreAllMocks();
    machineRPC.mockReset();
    machineRpcWithServerScopeMock.mockReset();
    sessionRpcWithServerScopeMock.mockReset();
    getReadyServerFeaturesMock.mockReset();
    resolvePreferredServerIdForSessionIdMock.mockReset();
    readMachineTargetForSessionMock.mockReset();
    canUseSessionRpcMock.mockReset();
    shouldFallbackToSessionRpcMock.mockReset();

    canUseSessionRpcMock.mockReturnValue(true);
    shouldFallbackToSessionRpcMock.mockReturnValue(true);
});

describe('sessionMachineRpcFallback', () => {
    it('propagates timeoutMs when using the callSessionMachineRpcWithFallback wrapper', async () => {
        readMachineTargetForSessionMock.mockReturnValue({ machineId: 'machine-1', basePath: '/repo' });
        resolvePreferredServerIdForSessionIdMock.mockReturnValue('server-owned');
        getReadyServerFeaturesMock.mockResolvedValue(createServerFeatures());

        machineRPC.mockResolvedValue({ success: true, value: 'direct' });

        const result = await (
            callSessionMachineRpcWithFallback as unknown as (params: any) => Promise<unknown>
        )({
            sessionId: 'session-1',
            request: { path: 'hello.txt' },
            machineMethod: RPC_METHODS.STAT_FILE,
            sessionMethod: RPC_METHODS.STAT_FILE,
            resolveFallbackRoute: async () => ({
                kind: 'selected',
                route: {
                    kind: 'server_routed_stream',
                    serverId: 'server-owned',
                },
            }),
            timeoutMs: 1234,
        });

        expect(result).toEqual({ success: true, value: 'direct' });
        expect(machineRPC).toHaveBeenCalledWith(
            'machine-1',
            RPC_METHODS.STAT_FILE,
            { path: 'hello.txt' },
            { timeoutMs: 1234 },
        );
    });

    it('propagates timeoutMs to direct machine RPC calls', async () => {
        readMachineTargetForSessionMock.mockReturnValue({ machineId: 'machine-1', basePath: '/repo' });
        resolvePreferredServerIdForSessionIdMock.mockReturnValue('server-owned');
        getReadyServerFeaturesMock.mockResolvedValue(createServerFeatures());

        machineRPC.mockResolvedValue({ success: true, value: 'direct' });

        const caller = createSessionMachineRpcFallbackCaller({
            sessionId: 'session-1',
            resolveFallbackRoute: async () => ({
                kind: 'selected',
                route: {
                    kind: 'server_routed_stream',
                    serverId: 'server-owned',
                },
            }),
            reuseResolvedRoute: false,
        });

        await expect(caller.call({
            request: { path: 'hello.txt' },
            machineMethod: RPC_METHODS.STAT_FILE,
            sessionMethod: RPC_METHODS.STAT_FILE,
            timeoutMs: 1234,
        })).resolves.toEqual({ success: true, value: 'direct' });

        expect(machineRPC).toHaveBeenCalledWith(
            'machine-1',
            RPC_METHODS.STAT_FILE,
            { path: 'hello.txt' },
            { timeoutMs: 1234 },
        );
    });

    it('propagates timeoutMs to server-scoped fallbacks for guarded methods', async () => {
        readMachineTargetForSessionMock.mockReturnValue({ machineId: 'machine-1', basePath: '/repo' });
        resolvePreferredServerIdForSessionIdMock.mockReturnValue('server-owned');
        getReadyServerFeaturesMock.mockResolvedValue(createServerFeatures({
            features: {
                machines: {
                    enabled: true,
                    transfer: {
                        enabled: false,
                        serverRouted: {
                            enabled: true,
                        },
                    },
                },
            },
        }));

        machineRpcWithServerScopeMock.mockResolvedValue({ success: true, value: 'relayed' });

        const caller = createSessionMachineRpcFallbackCaller({
            sessionId: 'session-1',
            resolveFallbackRoute: async () => ({
                kind: 'selected',
                route: {
                    kind: 'server_routed_stream',
                    serverId: 'server-owned',
                },
            }),
            reuseResolvedRoute: false,
        });

        await expect(caller.call({
            request: { path: 'hello.txt' },
            machineMethod: RPC_METHODS.LIST_DIRECTORY,
            sessionMethod: RPC_METHODS.LIST_DIRECTORY,
            timeoutMs: 4321,
        })).resolves.toEqual({ success: true, value: 'relayed' });

        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith({
            machineId: 'machine-1',
            serverId: 'server-owned',
            method: RPC_METHODS.LIST_DIRECTORY,
            payload: { path: 'hello.txt' },
            preferScoped: true,
            timeoutMs: 4321,
        });
    });

    it('returns a structured error code when a guarded fallback cannot resolve the session machine target', async () => {
        readMachineTargetForSessionMock.mockReturnValue(null);
        resolvePreferredServerIdForSessionIdMock.mockReturnValue('server-owned');

        const caller = createSessionMachineRpcFallbackCaller({
            sessionId: 'session-1',
            resolveFallbackRoute: async () => ({
                kind: 'selected',
                route: {
                    kind: 'server_routed_stream',
                    serverId: 'server-owned',
                },
            }),
            reuseResolvedRoute: false,
        });

        await expect(caller.call({
            request: { path: 'hello.txt' },
            machineMethod: RPC_METHODS.LIST_DIRECTORY,
            sessionMethod: RPC_METHODS.LIST_DIRECTORY,
        })).resolves.toEqual({
            success: false,
            error: 'Machine target not available for session',
            errorCode: 'SESSION_MACHINE_TARGET_UNAVAILABLE',
        });
    });

    it('does not attempt direct machine RPC for guarded file-system methods when shared policy disables machine transfer', async () => {
        readMachineTargetForSessionMock.mockReturnValue({ machineId: 'machine-1', basePath: '/repo' });
        resolvePreferredServerIdForSessionIdMock.mockReturnValue('server-owned');
        getReadyServerFeaturesMock.mockResolvedValue(createServerFeatures({
            features: {
                machines: {
                    enabled: true,
                    transfer: {
                        enabled: false,
                        serverRouted: {
                            enabled: true,
                        },
                    },
                },
            },
        }));

        machineRPC.mockResolvedValue({ success: true, value: 'direct' });
        machineRpcWithServerScopeMock.mockResolvedValue({ success: true, value: 'relayed' });

        const caller = createSessionMachineRpcFallbackCaller({
            sessionId: 'session-1',
            resolveFallbackRoute: async () => ({
                kind: 'selected',
                route: {
                    kind: 'server_routed_stream',
                    serverId: 'server-owned',
                },
            }),
            reuseResolvedRoute: false,
        });

        await expect(caller.call({
            request: { path: 'hello.txt' },
            machineMethod: RPC_METHODS.LIST_DIRECTORY,
            sessionMethod: RPC_METHODS.LIST_DIRECTORY,
        })).resolves.toEqual({ success: true, value: 'relayed' });

        expect(machineRPC).not.toHaveBeenCalled();
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith({
            machineId: 'machine-1',
            serverId: 'server-owned',
            method: RPC_METHODS.LIST_DIRECTORY,
            payload: { path: 'hello.txt' },
            preferScoped: true,
        });
        expect(sessionRpcWithServerScopeMock).not.toHaveBeenCalled();
    });

    it('fails closed (no machine_rpc_direct) for all sessionFileSystem methods when server features are unavailable', async () => {
        readMachineTargetForSessionMock.mockReturnValue({ machineId: 'machine-1', basePath: '/repo' });
        resolvePreferredServerIdForSessionIdMock.mockReturnValue('server-owned');
        getReadyServerFeaturesMock.mockResolvedValue(null);

        machineRPC.mockResolvedValue({ success: true, value: 'direct' });
        machineRpcWithServerScopeMock.mockResolvedValue({ success: true, value: 'relayed' });

        const caller = createSessionMachineRpcFallbackCaller({
            sessionId: 'session-1',
            resolveFallbackRoute: async () => ({
                kind: 'selected',
                route: {
                    kind: 'server_routed_stream',
                    serverId: 'server-owned',
                },
            }),
            reuseResolvedRoute: false,
        });

        const methods = [
            RPC_METHODS.CREATE_DIRECTORY,
            RPC_METHODS.LIST_DIRECTORY,
            RPC_METHODS.GET_DIRECTORY_TREE,
            RPC_METHODS.STAT_FILE,
            RPC_METHODS.RENAME_PATH,
            RPC_METHODS.DELETE_PATH,
            RPC_METHODS.WRITE_FILE,
        ] as const;

        for (const method of methods) {
            await expect(caller.call({
                request: { path: 'hello.txt', content: 'Zm9v', from: 'a', to: 'b' },
                machineMethod: method,
                sessionMethod: method,
            })).resolves.toEqual({ success: true, value: 'relayed' });
        }

        // If any of these methods were not policy-guarded, the caller would attempt
        // `apiSocket.machineRPC` even though server feature policy cannot be evaluated.
        expect(machineRPC).not.toHaveBeenCalled();
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledTimes(methods.length);
        expect(getReadyServerFeaturesMock).toHaveBeenCalledTimes(methods.length);
        expect(getReadyServerFeaturesMock).toHaveBeenNthCalledWith(1, { serverId: 'server-owned' });
    });

    it('fails closed (no machine_rpc_direct) for guarded methods when server features are not available yet', async () => {
        readMachineTargetForSessionMock.mockReturnValue({ machineId: 'machine-1', basePath: '/repo' });
        resolvePreferredServerIdForSessionIdMock.mockReturnValue('server-owned');
        getReadyServerFeaturesMock.mockResolvedValue(null);

        machineRPC.mockResolvedValue({ success: true, value: 'direct' });
        machineRpcWithServerScopeMock.mockResolvedValue({ success: true, value: 'relayed' });

        const caller = createSessionMachineRpcFallbackCaller({
            sessionId: 'session-1',
            resolveFallbackRoute: async () => ({
                kind: 'selected',
                route: {
                    kind: 'server_routed_stream',
                    serverId: 'server-owned',
                },
            }),
            reuseResolvedRoute: false,
        });

        await expect(caller.call({
            request: { path: 'hello.txt', content: 'Zm9v' },
            machineMethod: RPC_METHODS.WRITE_FILE,
            sessionMethod: RPC_METHODS.WRITE_FILE,
        })).resolves.toEqual({ success: true, value: 'relayed' });

        expect(machineRPC).not.toHaveBeenCalled();
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith({
            machineId: 'machine-1',
            serverId: 'server-owned',
            method: RPC_METHODS.WRITE_FILE,
            payload: { path: 'hello.txt', content: 'Zm9v' },
            preferScoped: true,
        });
        expect(sessionRpcWithServerScopeMock).not.toHaveBeenCalled();
    });

    it('uses server-scoped machine RPC for guarded methods when session RPC is unavailable', async () => {
        readMachineTargetForSessionMock.mockReturnValue({ machineId: 'machine-1', basePath: '/repo' });
        canUseSessionRpcMock.mockReturnValue(false);
        resolvePreferredServerIdForSessionIdMock.mockReturnValue('server-owned');
        getReadyServerFeaturesMock.mockResolvedValue(null);

        machineRPC.mockResolvedValue({ success: true, value: 'direct' });
        machineRpcWithServerScopeMock.mockResolvedValue({ success: true, value: 'relayed' });

        const caller = createSessionMachineRpcFallbackCaller({
            sessionId: 'session-1',
            resolveFallbackRoute: async () => resolveDefaultSessionRpcFallbackRoute({
                sessionId: 'session-1',
                inactiveResponse: {
                    success: false,
                    error: INACTIVE_SESSION_RPC_UNAVAILABLE_ERROR,
                    errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
                },
            }),
            reuseResolvedRoute: false,
        });

        await expect(caller.call({
            request: { path: 'hello.txt' },
            machineMethod: RPC_METHODS.LIST_DIRECTORY,
            sessionMethod: RPC_METHODS.LIST_DIRECTORY,
        })).resolves.toEqual({ success: true, value: 'relayed' });

        expect(machineRPC).not.toHaveBeenCalled();
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith({
            machineId: 'machine-1',
            serverId: 'server-owned',
            method: RPC_METHODS.LIST_DIRECTORY,
            payload: { path: 'hello.txt' },
            preferScoped: true,
        });
        expect(sessionRpcWithServerScopeMock).not.toHaveBeenCalled();
    });

    it('fails closed (no machine_rpc_direct) for guarded methods when server features evaluation throws', async () => {
        readMachineTargetForSessionMock.mockReturnValue({ machineId: 'machine-1', basePath: '/repo' });
        resolvePreferredServerIdForSessionIdMock.mockReturnValue('server-owned');
        getReadyServerFeaturesMock.mockRejectedValueOnce(new Error('features not ready'));

        machineRPC.mockResolvedValue({ success: true, value: 'direct' });
        machineRpcWithServerScopeMock.mockResolvedValue({ success: true, value: 'relayed' });

        const caller = createSessionMachineRpcFallbackCaller({
            sessionId: 'session-1',
            resolveFallbackRoute: async () => ({
                kind: 'selected',
                route: {
                    kind: 'server_routed_stream',
                    serverId: 'server-owned',
                },
            }),
            reuseResolvedRoute: false,
        });

        await expect(caller.call({
            request: { path: 'hello.txt', content: 'Zm9v' },
            machineMethod: RPC_METHODS.WRITE_FILE,
            sessionMethod: RPC_METHODS.WRITE_FILE,
        })).resolves.toEqual({ success: true, value: 'relayed' });

        expect(machineRPC).not.toHaveBeenCalled();
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith({
            machineId: 'machine-1',
            serverId: 'server-owned',
            method: RPC_METHODS.WRITE_FILE,
            payload: { path: 'hello.txt', content: 'Zm9v' },
            preferScoped: true,
        });
        expect(sessionRpcWithServerScopeMock).not.toHaveBeenCalled();
    });

    it('re-checks shared transfer policy even when a direct route is cached (reuseResolvedRoute)', async () => {
        readMachineTargetForSessionMock.mockReturnValue({ machineId: 'machine-1', basePath: '/repo' });
        resolvePreferredServerIdForSessionIdMock.mockReturnValue('server-owned');

        const transferEnabled = createServerFeatures();
        const transferDisabled = createServerFeatures({
            features: {
                machines: {
                    enabled: true,
                    transfer: {
                        enabled: false,
                        serverRouted: {
                            enabled: true,
                        },
                    },
                },
            },
        });
        // 1) First call allows direct route.
        // 2) Second call checks the cached direct route (disabled) and then checks again before a new direct attempt (disabled).
        getReadyServerFeaturesMock
            .mockResolvedValueOnce(transferEnabled)
            .mockResolvedValueOnce(transferDisabled)
            .mockResolvedValueOnce(transferDisabled);

        machineRPC.mockResolvedValue({ success: true, value: 'direct' });
        machineRpcWithServerScopeMock.mockResolvedValue({ success: true, value: 'relayed' });

        const caller = createSessionMachineRpcFallbackCaller({
            sessionId: 'session-1',
            resolveFallbackRoute: async () => ({
                kind: 'selected',
                route: {
                    kind: 'server_routed_stream',
                    serverId: 'server-owned',
                },
            }),
            reuseResolvedRoute: true,
        });

        await expect(caller.call({
            request: { path: 'hello.txt' },
            machineMethod: RPC_METHODS.LIST_DIRECTORY,
            sessionMethod: RPC_METHODS.LIST_DIRECTORY,
        })).resolves.toEqual({ success: true, value: 'direct' });

        await expect(caller.call({
            request: { path: 'hello.txt' },
            machineMethod: RPC_METHODS.LIST_DIRECTORY,
            sessionMethod: RPC_METHODS.LIST_DIRECTORY,
        })).resolves.toEqual({ success: true, value: 'relayed' });

        expect(machineRPC).toHaveBeenCalledTimes(1);
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledTimes(1);
        expect(getReadyServerFeaturesMock).toHaveBeenCalledTimes(3);

        // Policy evaluation must happen before the direct attempt on the first call.
        expect(getReadyServerFeaturesMock.mock.invocationCallOrder[0]).toBeLessThan(machineRPC.mock.invocationCallOrder[0]);
    });

    it('falls back to session RPC for bulk transfer methods when machine target is unavailable and session RPC is active', async () => {
        readMachineTargetForSessionMock.mockReturnValue(null);
        canUseSessionRpcMock.mockReturnValue(true);
        resolvePreferredServerIdForSessionIdMock.mockReturnValue('server-owned');
        sessionRpcWithServerScopeMock.mockResolvedValue({ success: true, uploadId: 'upload-1' });

        const caller = createSessionMachineRpcFallbackCaller({
            sessionId: 'session-1',
            resolveFallbackRoute: async () => ({
                kind: 'selected',
                route: {
                    kind: 'server_routed_stream',
                    serverId: 'server-owned',
                },
            }),
            reuseResolvedRoute: true,
        });

        await expect(caller.call({
            request: { t: 'session_attachment_upload_v1', fileName: 'photo.png', uploadLocation: 'workspace' },
            machineMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_INIT,
            bulkTransferPhase: 'init',
            sessionMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_INIT,
            toMachineRequest: ({ request, machineTarget }) => ({
                ...request,
                workspaceRootPath: machineTarget.basePath,
            }),
            timeoutMs: 2500,
        })).resolves.toEqual({ success: true, uploadId: 'upload-1' });

        expect(machineRPC).not.toHaveBeenCalled();
        expect(machineRpcWithServerScopeMock).not.toHaveBeenCalled();
        expect(sessionRpcWithServerScopeMock).toHaveBeenCalledWith({
            sessionId: 'session-1',
            serverId: 'server-owned',
            method: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_INIT,
            payload: { t: 'session_attachment_upload_v1', fileName: 'photo.png', uploadLocation: 'workspace' },
            timeoutMs: 2500,
            expectedAccountScope: null,
            onIssued: expect.any(Function),
        });

        // Even if a machine target becomes available mid-transfer, reuseResolvedRoute stays pinned to session RPC.
        readMachineTargetForSessionMock.mockReturnValue({ machineId: 'machine-1', basePath: '/repo' });
        sessionRpcWithServerScopeMock.mockResolvedValueOnce({ success: true });

        await expect(caller.call({
            request: { uploadId: 'upload-1', index: 0, payloadBase64: 'Zm9v' },
            machineMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_CHUNK,
            bulkTransferPhase: 'continue',
            sessionMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_CHUNK,
        })).resolves.toEqual({ success: true });

        expect(machineRPC).not.toHaveBeenCalled();
        expect(machineRpcWithServerScopeMock).not.toHaveBeenCalled();
        expect(sessionRpcWithServerScopeMock).toHaveBeenCalledTimes(2);
        expect(sessionRpcWithServerScopeMock).toHaveBeenNthCalledWith(2, {
            sessionId: 'session-1',
            serverId: 'server-owned',
            method: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_CHUNK,
            payload: { uploadId: 'upload-1', index: 0, payloadBase64: 'Zm9v' },
            expectedAccountScope: null,
            onIssued: expect.any(Function),
        });
    });

    it('returns SESSION_MACHINE_TARGET_UNAVAILABLE for bulk transfer methods when machine target is null and session RPC is unavailable', async () => {
        readMachineTargetForSessionMock.mockReturnValue(null);
        canUseSessionRpcMock.mockReturnValue(false);
        resolvePreferredServerIdForSessionIdMock.mockReturnValue('server-owned');

        const caller = createSessionMachineRpcFallbackCaller({
            sessionId: 'session-1',
            resolveFallbackRoute: async () => ({
                kind: 'selected',
                route: {
                    kind: 'server_routed_stream',
                    serverId: 'server-owned',
                },
            }),
            reuseResolvedRoute: false,
        });

        await expect(caller.call({
            request: { t: 'session_attachment_upload_v1', fileName: 'photo.png' },
            machineMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_INIT,
            bulkTransferPhase: 'init',
            sessionMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_INIT,
        })).resolves.toEqual({
            success: false,
            error: 'Machine target not available for session',
            errorCode: 'SESSION_MACHINE_TARGET_UNAVAILABLE',
        });

        expect(machineRPC).not.toHaveBeenCalled();
        expect(machineRpcWithServerScopeMock).not.toHaveBeenCalled();
        expect(sessionRpcWithServerScopeMock).not.toHaveBeenCalled();
    });

    it('falls back from server-scoped machine RPC to session RPC for bulk transfer methods on METHOD_NOT_AVAILABLE and stays pinned when reuseResolvedRoute is true', async () => {
        readMachineTargetForSessionMock.mockReturnValue({ machineId: 'machine-1', basePath: '/repo' });
        canUseSessionRpcMock.mockReturnValue(true);
        resolvePreferredServerIdForSessionIdMock.mockReturnValue('server-owned');
        getReadyServerFeaturesMock.mockResolvedValue(createServerFeatures({
            features: {
                machines: {
                    enabled: true,
                    transfer: {
                        enabled: false,
                        serverRouted: {
                            enabled: true,
                        },
                    },
                },
            },
        }));
        shouldFallbackToSessionRpcMock.mockImplementation(
            (_sessionId: string, error: unknown) =>
                (error as { rpcErrorCode?: string } | null)?.rpcErrorCode === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
        );
        machineRpcWithServerScopeMock.mockRejectedValueOnce(
            Object.assign(new Error('Method not available'), { rpcErrorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE }),
        );
        sessionRpcWithServerScopeMock
            .mockResolvedValueOnce({ success: true, uploadId: 'upload-2' })
            .mockResolvedValueOnce({ success: true });

        const caller = createSessionMachineRpcFallbackCaller({
            sessionId: 'session-1',
            resolveFallbackRoute: async () => ({
                kind: 'selected',
                route: {
                    kind: 'server_routed_stream',
                    serverId: 'server-owned',
                },
            }),
            reuseResolvedRoute: true,
        });

        await expect(caller.call({
            request: { t: 'session_file_upload_v1', path: 'hello.txt', sizeBytes: 3 },
            machineMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_INIT,
            bulkTransferPhase: 'init',
            sessionMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_INIT,
            toMachineRequest: ({ request, machineTarget }) => ({
                ...request,
                path: `${machineTarget.basePath}/${request.path}`,
            }),
        })).resolves.toEqual({ success: true, uploadId: 'upload-2' });

        expect(machineRPC).not.toHaveBeenCalled();
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledTimes(1);
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith({
            machineId: 'machine-1',
            serverId: 'server-owned',
            method: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_INIT,
            payload: { t: 'session_file_upload_v1', path: '/repo/hello.txt', sizeBytes: 3 },
            preferScoped: true,
            onIssued: expect.any(Function),
        });
        expect(sessionRpcWithServerScopeMock).toHaveBeenCalledWith({
            sessionId: 'session-1',
            serverId: 'server-owned',
            method: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_INIT,
            payload: { t: 'session_file_upload_v1', path: 'hello.txt', sizeBytes: 3 },
            expectedAccountScope: null,
            onIssued: expect.any(Function),
        });

        await expect(caller.call({
            request: { uploadId: 'upload-2', index: 0, payloadBase64: 'Zm9v' },
            machineMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_CHUNK,
            bulkTransferPhase: 'continue',
            sessionMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_CHUNK,
        })).resolves.toEqual({ success: true });

        // Subsequent calls stay pinned to session RPC without retrying machineRpcWithServerScope.
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledTimes(1);
        expect(sessionRpcWithServerScopeMock).toHaveBeenCalledTimes(2);
        expect(sessionRpcWithServerScopeMock).toHaveBeenNthCalledWith(2, {
            sessionId: 'session-1',
            serverId: 'server-owned',
            method: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_CHUNK,
            payload: { uploadId: 'upload-2', index: 0, payloadBase64: 'Zm9v' },
            expectedAccountScope: null,
            onIssued: expect.any(Function),
        });
    });

    it('routes inactive-session bulk transfers via server-scoped machine RPC when machine target is present and never falls back to session RPC', async () => {
        readMachineTargetForSessionMock.mockReturnValue({ machineId: 'machine-1', basePath: '/repo' });
        canUseSessionRpcMock.mockReturnValue(false);
        resolvePreferredServerIdForSessionIdMock.mockReturnValue('server-owned');
        getReadyServerFeaturesMock.mockResolvedValue(null);
        machineRpcWithServerScopeMock.mockResolvedValue({ success: true, downloadId: 'download-inactive' });

        const caller = createSessionMachineRpcFallbackCaller({
            sessionId: 'session-1',
            resolveFallbackRoute: async () => resolveDefaultSessionRpcFallbackRoute({
                sessionId: 'session-1',
                inactiveResponse: {
                    success: false,
                    error: INACTIVE_SESSION_RPC_UNAVAILABLE_ERROR,
                    errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
                },
            }),
            reuseResolvedRoute: false,
        });

        await expect(caller.call({
            request: { t: 'session_file_download_v1', path: 'photo.png', asZip: false, recipientPublicKeyBase64: 'pk' },
            machineMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT,
            bulkTransferPhase: 'init',
            sessionMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT,
            toMachineRequest: ({ request, machineTarget }) => ({
                ...request,
                path: `${machineTarget.basePath}/${request.path}`,
            }),
        })).resolves.toEqual({ success: true, downloadId: 'download-inactive' });

        expect(machineRPC).not.toHaveBeenCalled();
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith({
            machineId: 'machine-1',
            serverId: 'server-owned',
            method: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT,
            payload: { t: 'session_file_download_v1', path: '/repo/photo.png', asZip: false, recipientPublicKeyBase64: 'pk' },
            preferScoped: true,
            onIssued: expect.any(Function),
        });
        expect(sessionRpcWithServerScopeMock).not.toHaveBeenCalled();
    });

    it('does not fall back from server-scoped machine RPC to session RPC for unpinned non-init bulk transfer methods', async () => {
        readMachineTargetForSessionMock.mockReturnValue({ machineId: 'machine-1', basePath: '/repo' });
        canUseSessionRpcMock.mockReturnValue(true);
        resolvePreferredServerIdForSessionIdMock.mockReturnValue('server-owned');
        getReadyServerFeaturesMock.mockResolvedValue(createServerFeatures({
            features: {
                machines: {
                    enabled: true,
                    transfer: {
                        enabled: false,
                        serverRouted: {
                            enabled: true,
                        },
                    },
                },
            },
        }));
        shouldFallbackToSessionRpcMock.mockReturnValue(true);
        machineRpcWithServerScopeMock.mockRejectedValueOnce(
            Object.assign(new Error('Method not available'), { rpcErrorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE }),
        );

        const caller = createSessionMachineRpcFallbackCaller({
            sessionId: 'session-1',
            resolveFallbackRoute: async () => ({
                kind: 'selected',
                route: {
                    kind: 'server_routed_stream',
                    serverId: 'server-owned',
                },
            }),
            reuseResolvedRoute: true,
        });

        await expect(caller.call({
            request: { uploadId: 'upload-1', index: 0, payloadBase64: 'Zm9v' },
            machineMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_CHUNK,
            bulkTransferPhase: 'continue',
            sessionMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_CHUNK,
        })).resolves.toEqual({
            success: false,
            error: 'Method not available',
            errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
        });

        expect(machineRPC).not.toHaveBeenCalled();
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledTimes(1);
        expect(sessionRpcWithServerScopeMock).not.toHaveBeenCalled();
    });

    it('returns SESSION_MACHINE_TARGET_UNAVAILABLE for unpinned non-init bulk transfer methods when machine target is null', async () => {
        readMachineTargetForSessionMock.mockReturnValue(null);
        canUseSessionRpcMock.mockReturnValue(true);
        resolvePreferredServerIdForSessionIdMock.mockReturnValue('server-owned');

        const caller = createSessionMachineRpcFallbackCaller({
            sessionId: 'session-1',
            resolveFallbackRoute: async () => ({
                kind: 'selected',
                route: {
                    kind: 'server_routed_stream',
                    serverId: 'server-owned',
                },
            }),
            reuseResolvedRoute: false,
        });

        await expect(caller.call({
            request: { downloadId: 'download-1' },
            machineMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT,
            bulkTransferPhase: 'abort',
            sessionMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT,
        })).resolves.toEqual({
            success: false,
            error: 'Machine target not available for session',
            errorCode: 'SESSION_MACHINE_TARGET_UNAVAILABLE',
        });

        expect(machineRPC).not.toHaveBeenCalled();
        expect(machineRpcWithServerScopeMock).not.toHaveBeenCalled();
        expect(sessionRpcWithServerScopeMock).not.toHaveBeenCalled();
    });

    it('emits an always-on diagnostic log signal when DAEMON_BULK_TRANSFER_UPLOAD_INIT falls back from scoped machine RPC to session RPC', async () => {
        const logSpy = vi.spyOn(log, 'log').mockImplementation(() => {});
        readMachineTargetForSessionMock.mockReturnValue({ machineId: 'machine-1', basePath: '/repo' });
        canUseSessionRpcMock.mockReturnValue(true);
        resolvePreferredServerIdForSessionIdMock.mockReturnValue('server-owned');
        getReadyServerFeaturesMock.mockResolvedValue(createServerFeatures({
            features: {
                machines: {
                    enabled: true,
                    transfer: {
                        enabled: false,
                        serverRouted: {
                            enabled: true,
                        },
                    },
                },
            },
        }));
        shouldFallbackToSessionRpcMock.mockReturnValue(true);
        machineRpcWithServerScopeMock.mockRejectedValueOnce(
            Object.assign(new Error('Method not available'), { rpcErrorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE }),
        );
        sessionRpcWithServerScopeMock.mockResolvedValueOnce({ success: true, uploadId: 'upload-logged' });

        const caller = createSessionMachineRpcFallbackCaller({
            sessionId: 'session-1',
            resolveFallbackRoute: async () => ({
                kind: 'selected',
                route: {
                    kind: 'server_routed_stream',
                    serverId: 'server-owned',
                },
            }),
            reuseResolvedRoute: true,
        });

        await expect(caller.call({
            request: { t: 'session_file_upload_v1', path: 'secret-token-file.txt', sizeBytes: 3 },
            machineMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_INIT,
            bulkTransferPhase: 'init',
            sessionMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_INIT,
        })).resolves.toEqual({ success: true, uploadId: 'upload-logged' });

        expect(logSpy).toHaveBeenCalledTimes(1);
        const loggedMessage = String(logSpy.mock.calls[0]?.[0] ?? '');
        expect(loggedMessage).toContain(RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_INIT);
        expect(loggedMessage).toContain(RPC_ERROR_CODES.METHOD_NOT_AVAILABLE);
        expect(loggedMessage).not.toContain('secret-token-file.txt');
    });
});
