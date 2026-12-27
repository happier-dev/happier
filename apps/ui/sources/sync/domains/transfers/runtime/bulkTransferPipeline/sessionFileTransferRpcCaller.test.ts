import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpc';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { FeaturesResponse } from '@happier-dev/protocol';

import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';

const {
    machineRPC,
    machineRpcWithServerScopeMock,
    sessionRpcWithServerScopeMock,
    getReadyServerFeaturesMock,
    resolvePreferredServerIdForSessionIdMock,
    readMachineTargetForSessionMock,
    canUseSessionRpcMock,
    shouldFallbackToSessionRpcMock,
    readCachedMachineRpcDirectRouteMock,
    recordCachedMachineRpcDirectRouteUnavailableMock,
    recordCachedMachineRpcDirectRouteViableMock,
} = vi.hoisted(() => ({
    machineRPC: vi.fn(),
    machineRpcWithServerScopeMock: vi.fn(),
    sessionRpcWithServerScopeMock: vi.fn(),
    getReadyServerFeaturesMock: vi.fn<(params: unknown) => Promise<FeaturesResponse | null>>(),
    resolvePreferredServerIdForSessionIdMock: vi.fn<(sessionId: string) => string | undefined>(),
    readMachineTargetForSessionMock: vi.fn(),
    canUseSessionRpcMock: vi.fn(),
    shouldFallbackToSessionRpcMock: vi.fn(),
    readCachedMachineRpcDirectRouteMock: vi.fn(),
    recordCachedMachineRpcDirectRouteUnavailableMock: vi.fn(),
    recordCachedMachineRpcDirectRouteViableMock: vi.fn(),
}));

vi.mock('@/sync/api/session/apiSocket', () => ({
    apiSocket: {
        machineRPC,
    },
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: (params: unknown) => machineRpcWithServerScopeMock(params),
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc', () => ({
    sessionRpcWithServerScope: (params: unknown) => sessionRpcWithServerScopeMock(params),
}));

vi.mock('@/sync/api/capabilities/getReadyServerFeatures', () => ({
    getReadyServerFeatures: (params: unknown) => getReadyServerFeaturesMock(params),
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
}));

vi.mock('@/sync/domains/transfers/runtime/transferRouteCache', () => ({
    readCachedMachineRpcDirectRoute: (input: unknown) => readCachedMachineRpcDirectRouteMock(input),
    recordCachedMachineRpcDirectRouteUnavailable: (input: unknown, reason: string) =>
        recordCachedMachineRpcDirectRouteUnavailableMock(input, reason),
    recordCachedMachineRpcDirectRouteViable: (input: unknown) => recordCachedMachineRpcDirectRouteViableMock(input),
}));

import { createSessionFileTransferRpcCaller, INACTIVE_SESSION_RPC_UNAVAILABLE_ERROR } from './sessionFileTransferRpcCaller';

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
    machineRPC.mockReset();
    machineRpcWithServerScopeMock.mockReset();
    sessionRpcWithServerScopeMock.mockReset();
    getReadyServerFeaturesMock.mockReset();
    resolvePreferredServerIdForSessionIdMock.mockReset();
    readMachineTargetForSessionMock.mockReset();
    canUseSessionRpcMock.mockReset();
    shouldFallbackToSessionRpcMock.mockReset();
    readCachedMachineRpcDirectRouteMock.mockReset();
    recordCachedMachineRpcDirectRouteUnavailableMock.mockReset();
    recordCachedMachineRpcDirectRouteViableMock.mockReset();

    canUseSessionRpcMock.mockReturnValue(true);
    shouldFallbackToSessionRpcMock.mockImplementation(
        (_sessionId: string, error: unknown) =>
            (error as { rpcErrorCode?: string } | null)?.rpcErrorCode === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
    );
    readCachedMachineRpcDirectRouteMock.mockReturnValue({ status: 'unknown' });
});

beforeEach(() => {
    canUseSessionRpcMock.mockReturnValue(true);
    shouldFallbackToSessionRpcMock.mockImplementation(
        (_sessionId: string, error: unknown) =>
            (error as { rpcErrorCode?: string } | null)?.rpcErrorCode === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
    );
    readCachedMachineRpcDirectRouteMock.mockReturnValue({ status: 'unknown' });
});

describe('sessionFileTransferRpcCaller', () => {
    it('consults shared transfer policy before each allowed direct machine rpc attempt', async () => {
        readMachineTargetForSessionMock.mockReturnValue({ machineId: 'machine-1', basePath: '/repo' });
        resolvePreferredServerIdForSessionIdMock.mockReturnValue(getActiveServerSnapshot().serverId);
        getReadyServerFeaturesMock.mockResolvedValue(createServerFeatures());
        machineRPC.mockResolvedValue({ success: true, value: 'ok' });

        const caller = createSessionFileTransferRpcCaller({ sessionId: 'session-1' });

        await expect(
            caller.call({
                request: { t: 'session_file_upload_v1', path: 'first.txt', sizeBytes: 1 },
                machineMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_INIT,
                sessionMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_INIT,
                toMachineRequest: ({ request, machineTarget }) => ({
                    ...request,
                    path: `${machineTarget.basePath}/${request.path}`,
                }),
            }),
        ).resolves.toEqual({ success: true, value: 'ok' });

        await expect(
            caller.call({
                request: { t: 'session_file_upload_v1', path: 'second.txt', sizeBytes: 1 },
                machineMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_INIT,
                sessionMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_INIT,
                toMachineRequest: ({ request, machineTarget }) => ({
                    ...request,
                    path: `${machineTarget.basePath}/${request.path}`,
                }),
            }),
        ).resolves.toEqual({ success: true, value: 'ok' });

        expect(machineRPC).toHaveBeenCalledTimes(2);
        // machineRPC may receive an optional 4th "options" argument (e.g. timeout); assert the stable call prefix.
        expect(machineRPC.mock.calls[0]?.slice(0, 3)).toEqual([
            'machine-1',
            RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_INIT,
            { t: 'session_file_upload_v1', path: '/repo/first.txt', sizeBytes: 1 },
        ]);
        expect(machineRPC.mock.calls[1]?.slice(0, 3)).toEqual([
            'machine-1',
            RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_INIT,
            { t: 'session_file_upload_v1', path: '/repo/second.txt', sizeBytes: 1 },
        ]);
        // Policy must be consulted before any direct machine RPC attempt. Depending on how the runtime composes
        // route selection and direct-route guarding, this may involve one or more feature reads per call.
        expect(getReadyServerFeaturesMock.mock.calls.length).toBeGreaterThanOrEqual(2);
        for (const [params] of getReadyServerFeaturesMock.mock.calls) {
            expect(params).toEqual({ serverId: getActiveServerSnapshot().serverId });
        }
        expect(sessionRpcWithServerScopeMock).not.toHaveBeenCalled();
    });

    it('calls the selected Home rather than the active socket when they differ', async () => {
        readMachineTargetForSessionMock.mockReturnValue({ machineId: 'machine-1', basePath: '/repo' });
        resolvePreferredServerIdForSessionIdMock.mockReturnValue('another-home');
        getReadyServerFeaturesMock.mockResolvedValue(createServerFeatures());
        machineRpcWithServerScopeMock.mockResolvedValue({ success: true, downloadId: 'remote-download' });
        const caller = createSessionFileTransferRpcCaller({ sessionId: 'session-remote' });

        await expect(caller.call({
            request: { path: 'notes.txt' },
            machineMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT,
            sessionMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT,
        })).resolves.toEqual({ success: true, downloadId: 'remote-download' });

        expect(machineRPC).not.toHaveBeenCalled();
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith(expect.objectContaining({
            serverId: 'another-home',
            machineId: 'machine-1',
        }));
    });

    it('goes straight to session RPC when no direct machine target is available', async () => {
        readMachineTargetForSessionMock.mockReturnValue(null);
        resolvePreferredServerIdForSessionIdMock.mockReturnValue('server-owned');
        getReadyServerFeaturesMock.mockResolvedValue(null);
        sessionRpcWithServerScopeMock.mockResolvedValue({ success: true, value: 'relayed' });

        const caller = createSessionFileTransferRpcCaller({ sessionId: 'session-1' });

        await expect(
            caller.call({
                request: { path: 'hello.txt' },
                machineMethod: 'machine.download',
                sessionMethod: 'session.download',
            }),
        ).resolves.toEqual({ success: true, value: 'relayed' });

        expect(machineRPC).not.toHaveBeenCalled();
        expect(getReadyServerFeaturesMock).toHaveBeenCalledWith({ serverId: 'server-owned' });
        expect(sessionRpcWithServerScopeMock).toHaveBeenCalledWith({
            sessionId: 'session-1',
            serverId: 'server-owned',
            method: 'session.download',
            payload: { path: 'hello.txt' },
        });
    });

    it('routes canonical daemon bulk transfer upload and download RPCs straight to session RPC when no machine target is available', async () => {
        readMachineTargetForSessionMock.mockReturnValue(null);
        canUseSessionRpcMock.mockReturnValue(true);
        resolvePreferredServerIdForSessionIdMock.mockReturnValue('server-owned');
        getReadyServerFeaturesMock.mockResolvedValue(createServerFeatures());
        sessionRpcWithServerScopeMock
            .mockResolvedValueOnce({ success: true, uploadId: 'upload-1' })
            .mockResolvedValueOnce({ success: true, downloadId: 'download-1' });

        const caller = createSessionFileTransferRpcCaller({ sessionId: 'session-1' });

        await expect(
            caller.call({
                request: {
                    t: 'session_attachment_upload_v1',
                    messageLocalId: 'msg-1',
                    fileName: 'photo.png',
                    sizeBytes: 12,
                    uploadLocation: 'workspace',
                },
                machineMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_INIT,
                sessionMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_INIT,
                toMachineRequest: ({ request, machineTarget }) => ({
                    ...request,
                    workspaceRootPath: machineTarget.basePath,
                }),
            }),
        ).resolves.toEqual({ success: true, uploadId: 'upload-1' });

        await expect(
            caller.call({
                request: {
                    t: 'session_file_download_v1',
                    path: '.happier/uploads/messages/msg-1/photo.png',
                    asZip: false,
                    recipientPublicKeyBase64: 'pk',
                },
                machineMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT,
                sessionMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT,
                toMachineRequest: ({ request, machineTarget }) => ({
                    ...request,
                    path: `${machineTarget.basePath}/${request.path}`,
                }),
            }),
        ).resolves.toEqual({ success: true, downloadId: 'download-1' });

        expect(machineRPC).not.toHaveBeenCalled();
        expect(sessionRpcWithServerScopeMock).toHaveBeenNthCalledWith(1, {
            sessionId: 'session-1',
            serverId: 'server-owned',
            method: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_INIT,
            payload: {
                t: 'session_attachment_upload_v1',
                messageLocalId: 'msg-1',
                fileName: 'photo.png',
                sizeBytes: 12,
                uploadLocation: 'workspace',
            },
            expectedAccountScope: null,
            onIssued: expect.any(Function),
        });
        expect(sessionRpcWithServerScopeMock).toHaveBeenNthCalledWith(2, {
            sessionId: 'session-1',
            serverId: 'server-owned',
            method: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT,
            payload: {
                t: 'session_file_download_v1',
                path: '.happier/uploads/messages/msg-1/photo.png',
                asZip: false,
                recipientPublicKeyBase64: 'pk',
            },
            expectedAccountScope: null,
            onIssued: expect.any(Function),
        });
    });

    it('returns non-fallback machine errors instead of relaying through session RPC', async () => {
        readMachineTargetForSessionMock.mockReturnValue({ machineId: 'machine-1', basePath: '/repo' });
        resolvePreferredServerIdForSessionIdMock.mockReturnValue(getActiveServerSnapshot().serverId);
        getReadyServerFeaturesMock.mockResolvedValue(createServerFeatures());
        shouldFallbackToSessionRpcMock.mockReturnValue(false);
        machineRPC.mockRejectedValue({ message: 'machine exploded', rpcErrorCode: 'custom_error' });

        const caller = createSessionFileTransferRpcCaller({ sessionId: 'session-1' });

        await expect(
            caller.call({
                request: { path: 'broken.txt' },
                machineMethod: 'machine.upload',
                sessionMethod: 'session.upload',
            }),
        ).resolves.toEqual({
            success: false,
            error: 'machine exploded',
            errorCode: 'custom_error',
        });

        expect(getReadyServerFeaturesMock).toHaveBeenCalledWith({ serverId: getActiveServerSnapshot().serverId });
        expect(sessionRpcWithServerScopeMock).not.toHaveBeenCalled();
    });

    it('records direct-route unavailability when the session is inactive and a direct machine rpc attempt fails (no fallback)', async () => {
        readMachineTargetForSessionMock.mockReturnValue({ machineId: 'machine-1', basePath: '/repo' });
        canUseSessionRpcMock.mockReturnValue(false);
        resolvePreferredServerIdForSessionIdMock.mockReturnValue(getActiveServerSnapshot().serverId);
        getReadyServerFeaturesMock.mockResolvedValue(createServerFeatures());
        shouldFallbackToSessionRpcMock.mockReturnValue(false);
        readCachedMachineRpcDirectRouteMock.mockReturnValue({ status: 'unknown' });
        machineRPC.mockRejectedValue({ message: 'machine exploded', rpcErrorCode: 'machine_rpc_direct_unavailable' });

        const caller = createSessionFileTransferRpcCaller({ sessionId: 'session-1' });

        await expect(
            caller.call({
                request: { path: 'broken.txt' },
                machineMethod: 'machine.upload',
                sessionMethod: 'session.upload',
            }),
        ).resolves.toEqual({
            success: false,
            error: 'machine exploded',
            errorCode: 'machine_rpc_direct_unavailable',
        });

        expect(recordCachedMachineRpcDirectRouteUnavailableMock).toHaveBeenCalledWith(
            { serverId: getActiveServerSnapshot().serverId, remoteMachineId: 'machine-1' },
            'machine_rpc_direct_unavailable',
        );
    });

    it('fails closed when no direct machine target exists and session RPC is unavailable', async () => {
        readMachineTargetForSessionMock.mockReturnValue(null);
        canUseSessionRpcMock.mockReturnValue(false);
        resolvePreferredServerIdForSessionIdMock.mockReturnValue('server-owned');
        getReadyServerFeaturesMock.mockResolvedValue(null);

        const caller = createSessionFileTransferRpcCaller({ sessionId: 'session-1' });

        await expect(
            caller.call({
                request: { path: 'missing.txt' },
                machineMethod: 'machine.download',
                sessionMethod: 'session.download',
            }),
        ).resolves.toEqual({
            success: false,
            error: INACTIVE_SESSION_RPC_UNAVAILABLE_ERROR,
            errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
        });

        expect(sessionRpcWithServerScopeMock).not.toHaveBeenCalled();
    });

    it('does not attempt machine rpc when shared transfer policy disables machine transfer', async () => {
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

        const caller = createSessionFileTransferRpcCaller({ sessionId: 'session-1' });

        await expect(
            caller.call({
                request: { path: 'blocked.txt' },
                machineMethod: 'machine.upload',
                sessionMethod: 'session.upload',
            }),
        ).resolves.toEqual({
            success: false,
            error: 'Server-routed transfer is disabled on the selected server',
            errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
        });

        expect(machineRPC).not.toHaveBeenCalled();
        expect(sessionRpcWithServerScopeMock).not.toHaveBeenCalled();
    });

    it('does not attempt machine rpc when shared transfer policy rejects the payload as too large', async () => {
        readMachineTargetForSessionMock.mockReturnValue({ machineId: 'machine-1', basePath: '/repo' });
        resolvePreferredServerIdForSessionIdMock.mockReturnValue('server-owned');
        getReadyServerFeaturesMock.mockResolvedValue(createServerFeatures({
            capabilities: {
                machines: {
                    transfer: {
                        serverRouted: {
                            maxBytes: 4,
                        },
                    },
                },
            },
        }));

        const caller = createSessionFileTransferRpcCaller({
            sessionId: 'session-1',
            sessionRpcTransferSizeBytes: 5,
        });

        await expect(
            caller.call({
                request: { path: 'oversized.txt' },
                machineMethod: 'machine.upload',
                sessionMethod: 'session.upload',
            }),
        ).resolves.toEqual({
            success: false,
            error: 'File exceeds the server-routed transfer size limit',
            errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
        });

        expect(machineRPC).not.toHaveBeenCalled();
        expect(sessionRpcWithServerScopeMock).not.toHaveBeenCalled();
    });

    it('keeps subsequent bulk transfer calls pinned to session RPC when machine target comes online mid-transfer while still re-checking policy', async () => {
        readMachineTargetForSessionMock.mockReturnValue(null);
        canUseSessionRpcMock.mockReturnValue(true);
        resolvePreferredServerIdForSessionIdMock.mockReturnValue('server-owned');
        getReadyServerFeaturesMock
            .mockResolvedValueOnce(createServerFeatures())
            .mockResolvedValueOnce(createServerFeatures())
            .mockResolvedValueOnce(createServerFeatures({
                features: {
                    machines: {
                        enabled: true,
                        transfer: {
                            enabled: true,
                            serverRouted: {
                                enabled: false,
                            },
                        },
                    },
                },
            }));
        sessionRpcWithServerScopeMock
            .mockResolvedValueOnce({ success: true, uploadId: 'upload-pinned' })
            .mockResolvedValueOnce({ success: true });

        const caller = createSessionFileTransferRpcCaller({ sessionId: 'session-1' });

        await expect(
            caller.call({
                request: {
                    t: 'session_attachment_upload_v1',
                    messageLocalId: 'msg-1',
                    fileName: 'photo.png',
                    sizeBytes: 12,
                    uploadLocation: 'workspace',
                },
                machineMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_INIT,
                sessionMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_INIT,
                toMachineRequest: ({ request, machineTarget }) => ({
                    ...request,
                    workspaceRootPath: machineTarget.basePath,
                }),
            }),
        ).resolves.toEqual({ success: true, uploadId: 'upload-pinned' });


        // Machine daemon comes online mid-transfer; chunk must still go to session RPC
        // because uploadId lives in the session process's TransferSessionStore.
        readMachineTargetForSessionMock.mockReturnValue({ machineId: 'machine-1', basePath: '/repo' });

        await expect(
            caller.call({
                request: { uploadId: 'upload-pinned', index: 0, payloadBase64: 'Zm9v' },
                machineMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_CHUNK,
                sessionMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_CHUNK,
            }),
        ).resolves.toEqual({ success: true });

        expect(machineRPC).not.toHaveBeenCalled();
        expect(machineRpcWithServerScopeMock).not.toHaveBeenCalled();
        expect(sessionRpcWithServerScopeMock).toHaveBeenCalledTimes(2);
        expect(sessionRpcWithServerScopeMock).toHaveBeenNthCalledWith(2, {
            sessionId: 'session-1',
            serverId: 'server-owned',
            method: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_CHUNK,
            payload: { uploadId: 'upload-pinned', index: 0, payloadBase64: 'Zm9v' },
            expectedAccountScope: null,
            onIssued: expect.any(Function),
        });

        // Policy is still re-evaluated per call even while pinned to session RPC.
        await expect(
            caller.call({
                request: { uploadId: 'upload-pinned' },
                machineMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_FINALIZE,
                sessionMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_FINALIZE,
            }),
        ).resolves.toEqual({
            success: false,
            error: 'Server-routed transfer is disabled on the selected server',
            errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
        });

        expect(machineRPC).not.toHaveBeenCalled();
        expect(machineRpcWithServerScopeMock).not.toHaveBeenCalled();
        expect(sessionRpcWithServerScopeMock).toHaveBeenCalledTimes(2);
        expect(getReadyServerFeaturesMock).toHaveBeenCalledTimes(3);
    });

    it('falls back from machine RPC METHOD_NOT_AVAILABLE to session RPC and pins subsequent bulk transfer calls', async () => {
        readMachineTargetForSessionMock.mockReturnValue({ machineId: 'machine-1', basePath: '/repo' });
        canUseSessionRpcMock.mockReturnValue(true);
        resolvePreferredServerIdForSessionIdMock.mockReturnValue(getActiveServerSnapshot().serverId);
        getReadyServerFeaturesMock.mockResolvedValue(createServerFeatures());
        const methodNotAvailable = Object.assign(new Error('Method not available'), {
            rpcErrorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
        });
        machineRPC.mockRejectedValueOnce(methodNotAvailable);
        machineRpcWithServerScopeMock.mockRejectedValueOnce(methodNotAvailable);
        sessionRpcWithServerScopeMock
            .mockResolvedValueOnce({ success: true, uploadId: 'upload-fallback' })
            .mockResolvedValueOnce({ success: true });

        const caller = createSessionFileTransferRpcCaller({ sessionId: 'session-1' });

        await expect(
            caller.call({
                request: {
                    t: 'session_file_upload_v1',
                    path: 'photo.png',
                    sizeBytes: 3,
                },
                machineMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_INIT,
                sessionMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_INIT,
                toMachineRequest: ({ request, machineTarget }) => ({
                    ...request,
                    path: `${machineTarget.basePath}/${request.path}`,
                }),
            }),
        ).resolves.toEqual({ success: true, uploadId: 'upload-fallback' });


        await expect(
            caller.call({
                request: { uploadId: 'upload-fallback', index: 0, payloadBase64: 'Zm9v' },
                machineMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_CHUNK,
                sessionMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_CHUNK,
            }),
        ).resolves.toEqual({ success: true });

        expect(machineRPC).toHaveBeenCalledTimes(1);
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledTimes(1);
        expect(sessionRpcWithServerScopeMock).toHaveBeenCalledTimes(2);
        expect(sessionRpcWithServerScopeMock).toHaveBeenNthCalledWith(2, {
            sessionId: 'session-1',
            serverId: getActiveServerSnapshot().serverId,
            method: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_CHUNK,
            payload: { uploadId: 'upload-fallback', index: 0, payloadBase64: 'Zm9v' },
            expectedAccountScope: null,
            onIssued: expect.any(Function),
        });
    });

    it('does not fall back from server-scoped machine RPC to session RPC for unpinned non-init bulk transfer methods', async () => {
        readMachineTargetForSessionMock.mockReturnValue({ machineId: 'machine-1', basePath: '/repo' });
        canUseSessionRpcMock.mockReturnValue(true);
        resolvePreferredServerIdForSessionIdMock.mockReturnValue(getActiveServerSnapshot().serverId);
        getReadyServerFeaturesMock.mockResolvedValue(createServerFeatures());
        const methodNotAvailable = Object.assign(new Error('Method not available'), {
            rpcErrorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
        });
        machineRPC.mockRejectedValueOnce(methodNotAvailable);
        machineRpcWithServerScopeMock.mockRejectedValueOnce(methodNotAvailable);

        const caller = createSessionFileTransferRpcCaller({ sessionId: 'session-1' });

        await expect(
            caller.call({
                request: { uploadId: 'upload-daemon-1', index: 0, payloadBase64: 'Zm9v' },
                machineMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_CHUNK,
                sessionMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_CHUNK,
            }),
        ).resolves.toEqual({
            success: false,
            error: 'Method not available',
            errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
        });

        expect(machineRPC).toHaveBeenCalledTimes(1);
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledTimes(1);
        expect(sessionRpcWithServerScopeMock).not.toHaveBeenCalled();
    });

    it('returns SESSION_MACHINE_TARGET_UNAVAILABLE for unpinned non-init bulk transfer methods when machine target is null', async () => {
        readMachineTargetForSessionMock.mockReturnValue(null);
        canUseSessionRpcMock.mockReturnValue(true);
        resolvePreferredServerIdForSessionIdMock.mockReturnValue('server-owned');
        getReadyServerFeaturesMock.mockResolvedValue(createServerFeatures());

        const caller = createSessionFileTransferRpcCaller({ sessionId: 'session-1' });

        await expect(
            caller.call({
                request: { downloadId: 'download-daemon-1' },
                machineMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT,
                sessionMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT,
            }),
        ).resolves.toEqual({
            success: false,
            error: 'Machine target not available for session',
            errorCode: 'SESSION_MACHINE_TARGET_UNAVAILABLE',
        });

        expect(machineRPC).not.toHaveBeenCalled();
        expect(machineRpcWithServerScopeMock).not.toHaveBeenCalled();
        expect(sessionRpcWithServerScopeMock).not.toHaveBeenCalled();
    });

});
