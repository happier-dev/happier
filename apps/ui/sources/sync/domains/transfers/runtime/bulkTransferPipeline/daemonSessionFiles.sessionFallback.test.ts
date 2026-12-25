import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FeaturesResponse } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storage';

const {
    machineRPCMock,
    machineRpcWithServerScopeMock,
    sessionRpcWithServerScopeMock,
    getReadyServerFeaturesMock,
} = vi.hoisted(() => ({
    machineRPCMock: vi.fn(),
    machineRpcWithServerScopeMock: vi.fn(),
    sessionRpcWithServerScopeMock: vi.fn(),
    getReadyServerFeaturesMock: vi.fn<(params: unknown) => Promise<FeaturesResponse | null>>(),
}));

vi.mock('@/sync/api/session/apiSocket', () => ({
    apiSocket: {
        machineRPC: (...args: unknown[]) => machineRPCMock(...args),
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
    getCachedReadyServerFeatures: () => null,
}));

import {
    downloadDaemonSessionFileToBase64,
    downloadDaemonSessionFileToDestination,
} from './daemonSessionFiles';

function createServerFeatures(maxBytes?: number): FeaturesResponse {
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
        },
        capabilities: maxBytes === undefined
            ? {}
            : {
                machines: {
                    transfer: {
                        serverRouted: {
                            maxBytes,
                        },
                    },
                },
            },
    } as FeaturesResponse;
}

function seedSessionAndMachine(input: Readonly<{
    sessionId: string;
    machineId: string;
    machineActive: boolean;
    sessionActive?: boolean;
}>): void {
    const baseSession = createSessionFixture();
    const baseMachine = createMachineFixture();
    storage.setState({
        sessions: {
            [input.sessionId]: createSessionFixture({
                id: input.sessionId,
                active: input.sessionActive ?? true,
                metadata: {
                    ...baseSession.metadata!,
                    machineId: input.machineId,
                    path: '/repo',
                    host: `${input.machineId}.local`,
                    homeDir: '/home/dev',
                },
            }),
        },
        machines: {
            [input.machineId]: createMachineFixture({
                id: input.machineId,
                active: input.machineActive,
                metadata: {
                    ...baseMachine.metadata!,
                    host: `${input.machineId}.local`,
                    homeDir: '/home/dev',
                },
            }),
        },
    });
}

function setMachineActive(machineId: string, active: boolean): void {
    const existing = storage.getState().machines[machineId];
    if (!existing) {
        throw new Error(`Expected machine ${machineId} in storage`);
    }
    storage.setState((state) => ({
        machines: {
            ...state.machines,
            [machineId]: {
                ...existing,
                active,
            },
        },
    }));
}

function base64(bytes: readonly number[]): string {
    return Buffer.from(Uint8Array.from(bytes)).toString('base64');
}

describe('daemonSessionFiles session fallback (boundary-only)', () => {
    beforeEach(() => {
        storage.setState(storage.getInitialState(), true);
        machineRPCMock.mockReset();
        machineRpcWithServerScopeMock.mockReset();
        sessionRpcWithServerScopeMock.mockReset();
        getReadyServerFeaturesMock.mockReset();
        getReadyServerFeaturesMock.mockResolvedValue(createServerFeatures());
    });

    afterEach(() => {
        storage.setState(storage.getInitialState(), true);
    });

    it('completes destination and base64 downloads via session RPC when no machine target is active', async () => {
        const sessionId = 'session-daemonless-1';
        const machineId = 'machine-daemonless-1';
        seedSessionAndMachine({ sessionId, machineId, machineActive: false, sessionActive: true });

        const destPayload = [10, 20, 30, 40] as const;
        const b64Payload = [1, 2, 3, 4, 5] as const;

        sessionRpcWithServerScopeMock.mockImplementation(async (params: any) => {
            if (params.method === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT) {
                if (params.payload.path.endsWith('photo.png')) {
                    return {
                        success: true,
                        downloadId: 'dl-dest-1',
                        chunkSizeBytes: 16,
                        sizeBytes: destPayload.length,
                        name: 'photo.png',
                    };
                }
                return {
                    success: true,
                    downloadId: 'dl-b64-1',
                    chunkSizeBytes: 16,
                    sizeBytes: b64Payload.length,
                    name: 'note.txt',
                };
            }
            if (params.method === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_CHUNK) {
                const payload = params.payload.downloadId === 'dl-dest-1' ? destPayload : b64Payload;
                return {
                    success: true,
                    contentBase64: base64(payload),
                    isLast: true,
                };
            }
            if (params.method === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_FINALIZE) {
                return { success: true };
            }
            throw new Error(`unexpected session RPC method: ${String(params.method)}`);
        });

        const written: Uint8Array[] = [];
        const destRes = await downloadDaemonSessionFileToDestination({
            sessionId,
            request: { path: '.happier/uploads/messages/m1/photo.png', asZip: false },
            destination: {
                writeBytes: async (bytes) => {
                    written.push(new Uint8Array(bytes));
                },
                close: async () => {},
                cleanup: async () => {},
            },
        });

        expect(destRes).toEqual({ ok: true, name: 'photo.png', sizeBytes: destPayload.length });
        expect(Buffer.concat(written)).toEqual(Buffer.from(destPayload));

        const b64Res = await downloadDaemonSessionFileToBase64({
            sessionId,
            path: '.happier/uploads/messages/m1/note.txt',
            maxBytes: 128,
        });

        expect(b64Res).toEqual({
            ok: true,
            contentBase64: base64(b64Payload),
        });
        expect(machineRPCMock).not.toHaveBeenCalled();
        expect(machineRpcWithServerScopeMock).not.toHaveBeenCalled();
        expect(sessionRpcWithServerScopeMock.mock.calls.map(([arg]) => (arg as any).method)).toEqual([
            RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT,
            RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_CHUNK,
            RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_FINALIZE,
            RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT,
            RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_CHUNK,
            RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_FINALIZE,
        ]);
    });

    it('keeps base64 DOWNLOAD_ABORT pinned to session RPC when machine STAT_FILE succeeds, drops before INIT, and recovers before ABORT', async () => {
        const sessionId = 'session-recover-b64';
        const machineId = 'machine-recover-b64';
        seedSessionAndMachine({ sessionId, machineId, machineActive: true, sessionActive: true });

        machineRPCMock.mockImplementation(async (_machineId: string, method: string) => {
            if (method === RPC_METHODS.STAT_FILE) {
                // Machine drops right after STAT_FILE before DOWNLOAD_INIT begins.
                setMachineActive(machineId, false);
                return {
                    success: true,
                    exists: true,
                    kind: 'file',
                    sizeBytes: 10,
                };
            }
            throw new Error(`unexpected direct machine RPC after drop: ${method}`);
        });

        sessionRpcWithServerScopeMock.mockImplementation(async (params: any) => {
            if (params.method === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT) {
                // Machine recovers before DOWNLOAD_ABORT runs.
                setMachineActive(machineId, true);
                return {
                    success: true,
                    downloadId: 'dl-b64-recovered-abort',
                    chunkSizeBytes: 16,
                    sizeBytes: 200,
                    name: 'grown.txt',
                };
            }
            if (params.method === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT) {
                return { success: true };
            }
            throw new Error(`unexpected session RPC method: ${String(params.method)}`);
        });

        const res = await downloadDaemonSessionFileToBase64({
            sessionId,
            path: 'grown.txt',
            maxBytes: 100,
        });

        expect(res).toEqual({
            ok: false,
            error: 'File exceeds the inline file read size limit',
        });
        expect(machineRPCMock).toHaveBeenCalledTimes(1);
        expect(machineRPCMock.mock.calls[0]?.[1]).toBe(RPC_METHODS.STAT_FILE);
        expect(machineRpcWithServerScopeMock).not.toHaveBeenCalled();
        expect(sessionRpcWithServerScopeMock.mock.calls.map(([arg]) => ({
            method: (arg as any).method,
            payload: (arg as any).payload,
        }))).toEqual([
            {
                method: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT,
                payload: expect.objectContaining({
                    t: 'session_file_download_v1',
                    path: 'grown.txt',
                }),
            },
            {
                method: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT,
                payload: { downloadId: 'dl-b64-recovered-abort' },
            },
        ]);
    });

    it('keeps destination DOWNLOAD_ABORT pinned to session RPC when machine STAT_FILE succeeds, drops before INIT, and recovers before onInit abort', async () => {
        const sessionId = 'session-recover-dest';
        const machineId = 'machine-recover-dest';
        seedSessionAndMachine({ sessionId, machineId, machineActive: true, sessionActive: true });

        machineRPCMock.mockImplementation(async (_machineId: string, method: string) => {
            if (method === RPC_METHODS.STAT_FILE) {
                setMachineActive(machineId, false);
                return {
                    success: true,
                    exists: true,
                    kind: 'file',
                    sizeBytes: 10,
                };
            }
            throw new Error(`unexpected direct machine RPC after drop: ${method}`);
        });

        sessionRpcWithServerScopeMock.mockImplementation(async (params: any) => {
            if (params.method === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT) {
                return {
                    success: true,
                    downloadId: 'dl-dest-recovered-abort',
                    chunkSizeBytes: 16,
                    sizeBytes: 10,
                    name: 'photo.png',
                };
            }
            if (params.method === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT) {
                return { success: true };
            }
            throw new Error(`unexpected session RPC method: ${String(params.method)}`);
        });

        const res = await downloadDaemonSessionFileToDestination({
            sessionId,
            request: { path: 'photo.png', asZip: false },
            destination: {
                writeBytes: async () => {},
                close: async () => {},
                cleanup: async () => {},
            },
            onInit: async () => {
                // Machine comes back online before abort executes.
                setMachineActive(machineId, true);
                return { success: false, error: 'Destination rejected download' };
            },
        });

        expect(res).toEqual({
            ok: false,
            error: 'Destination rejected download',
        });
        expect(machineRPCMock).toHaveBeenCalledTimes(1);
        expect(machineRPCMock.mock.calls[0]?.[1]).toBe(RPC_METHODS.STAT_FILE);
        expect(machineRpcWithServerScopeMock).not.toHaveBeenCalled();
        expect(sessionRpcWithServerScopeMock.mock.calls.map(([arg]) => ({
            method: (arg as any).method,
            payload: (arg as any).payload,
        }))).toEqual([
            {
                method: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT,
                payload: expect.objectContaining({
                    t: 'session_file_download_v1',
                    path: 'photo.png',
                    asZip: false,
                }),
            },
            {
                method: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT,
                payload: { downloadId: 'dl-dest-recovered-abort' },
            },
        ]);
    });

    it('re-evaluates server size policy when file grows between STAT_FILE and session-routed DOWNLOAD_INIT and aborts on session RPC', async () => {
        const sessionId = 'session-grew-dest';
        const machineId = 'machine-grew-dest';
        seedSessionAndMachine({ sessionId, machineId, machineActive: true, sessionActive: true });
        getReadyServerFeaturesMock.mockResolvedValue(createServerFeatures(64));

        machineRPCMock.mockImplementation(async (_machineId: string, method: string) => {
            if (method === RPC_METHODS.STAT_FILE) {
                setMachineActive(machineId, false);
                return {
                    success: true,
                    exists: true,
                    kind: 'file',
                    sizeBytes: 10,
                };
            }
            throw new Error(`unexpected direct machine RPC after drop: ${method}`);
        });

        sessionRpcWithServerScopeMock.mockImplementation(async (params: any) => {
            if (params.method === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT) {
                // Even if machine recovers after init, abort must still hit session RPC and
                // chunk read must be denied by the server-routed 64-byte limit.
                setMachineActive(machineId, true);
                return {
                    success: true,
                    downloadId: 'dl-grew-dest',
                    chunkSizeBytes: 16,
                    sizeBytes: 128,
                    name: 'grown.bin',
                };
            }
            if (params.method === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT) {
                return { success: true };
            }
            throw new Error(`unexpected session RPC method: ${String(params.method)}`);
        });

        const destRes = await downloadDaemonSessionFileToDestination({
            sessionId,
            request: { path: 'grown.bin', asZip: false },
            destination: {
                writeBytes: async () => {},
                close: async () => {},
                cleanup: async () => {},
            },
        });

        expect(destRes).toEqual({
            ok: false,
            error: 'File exceeds the server-routed transfer size limit',
        });
        expect(machineRPCMock).toHaveBeenCalledTimes(1);
        expect(machineRPCMock.mock.calls[0]?.[1]).toBe(RPC_METHODS.STAT_FILE);
        expect(machineRpcWithServerScopeMock).not.toHaveBeenCalled();
        expect(sessionRpcWithServerScopeMock.mock.calls.map(([arg]) => ({
            method: (arg as any).method,
            payload: (arg as any).payload,
        }))).toEqual([
            {
                method: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT,
                payload: expect.objectContaining({
                    t: 'session_file_download_v1',
                    path: 'grown.bin',
                    asZip: false,
                }),
            },
            {
                method: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT,
                payload: { downloadId: 'dl-grew-dest' },
            },
        ]);
    });

    it('re-evaluates server size policy for base64 downloads when file grows between STAT_FILE and session-routed DOWNLOAD_INIT and aborts on session RPC', async () => {
        const sessionId = 'session-grew-b64';
        const machineId = 'machine-grew-b64';
        seedSessionAndMachine({ sessionId, machineId, machineActive: true, sessionActive: true });
        getReadyServerFeaturesMock.mockResolvedValue(createServerFeatures(64));

        machineRPCMock.mockImplementation(async (_machineId: string, method: string) => {
            if (method === RPC_METHODS.STAT_FILE) {
                setMachineActive(machineId, false);
                return {
                    success: true,
                    exists: true,
                    kind: 'file',
                    sizeBytes: 10,
                };
            }
            throw new Error(`unexpected direct machine RPC after drop: ${method}`);
        });

        sessionRpcWithServerScopeMock.mockImplementation(async (params: any) => {
            if (params.method === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT) {
                setMachineActive(machineId, true);
                return {
                    success: true,
                    downloadId: 'dl-grew-b64',
                    chunkSizeBytes: 16,
                    sizeBytes: 128,
                    name: 'grown.txt',
                };
            }
            if (params.method === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT) {
                return { success: true };
            }
            throw new Error(`unexpected session RPC method: ${String(params.method)}`);
        });

        const b64Res = await downloadDaemonSessionFileToBase64({
            sessionId,
            path: 'grown.txt',
            maxBytes: 256,
        });

        expect(b64Res).toEqual({
            ok: false,
            error: 'File exceeds the server-routed transfer size limit',
        });
        expect(machineRPCMock).toHaveBeenCalledTimes(1);
        expect(machineRPCMock.mock.calls[0]?.[1]).toBe(RPC_METHODS.STAT_FILE);
        expect(machineRpcWithServerScopeMock).not.toHaveBeenCalled();
        expect(sessionRpcWithServerScopeMock.mock.calls.map(([arg]) => ({
            method: (arg as any).method,
            payload: (arg as any).payload,
        }))).toEqual([
            {
                method: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT,
                payload: expect.objectContaining({
                    t: 'session_file_download_v1',
                    path: 'grown.txt',
                }),
            },
            {
                method: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT,
                payload: { downloadId: 'dl-grew-b64' },
            },
        ]);
    });

    it('aborts via pinned session RPC when onInit throws after machine STAT_FILE drops and recovers', async () => {
        const sessionId = 'session-oninit-throw';
        const machineId = 'machine-oninit-throw';
        seedSessionAndMachine({ sessionId, machineId, machineActive: true, sessionActive: true });

        machineRPCMock.mockImplementation(async (_machineId: string, method: string) => {
            if (method === RPC_METHODS.STAT_FILE) {
                setMachineActive(machineId, false);
                return {
                    success: true,
                    exists: true,
                    kind: 'file',
                    sizeBytes: 10,
                };
            }
            throw new Error(`unexpected direct machine RPC after drop: ${method}`);
        });

        sessionRpcWithServerScopeMock.mockImplementation(async (params: any) => {
            if (params.method === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT) {
                return {
                    success: true,
                    downloadId: 'dl-oninit-throw',
                    chunkSizeBytes: 16,
                    sizeBytes: 10,
                    name: 'photo.png',
                };
            }
            if (params.method === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT) {
                return { success: true };
            }
            throw new Error(`unexpected session RPC method: ${String(params.method)}`);
        });

        const cleanupMock = vi.fn(async () => {});
        await expect(downloadDaemonSessionFileToDestination({
            sessionId,
            request: { path: 'photo.png', asZip: false },
            destination: {
                writeBytes: async () => {},
                close: async () => {},
                cleanup: cleanupMock,
            },
            onInit: async () => {
                setMachineActive(machineId, true);
                throw new Error('onInit exploded');
            },
        })).rejects.toThrow('onInit exploded');

        expect(cleanupMock).toHaveBeenCalledTimes(1);
        expect(machineRPCMock).toHaveBeenCalledTimes(1);
        expect(machineRPCMock.mock.calls[0]?.[1]).toBe(RPC_METHODS.STAT_FILE);
        expect(machineRpcWithServerScopeMock).not.toHaveBeenCalled();
        expect(sessionRpcWithServerScopeMock.mock.calls.map(([arg]) => ({
            method: (arg as any).method,
            payload: (arg as any).payload,
        }))).toEqual([
            {
                method: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT,
                payload: expect.objectContaining({
                    t: 'session_file_download_v1',
                    path: 'photo.png',
                    asZip: false,
                }),
            },
            {
                method: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT,
                payload: { downloadId: 'dl-oninit-throw' },
            },
        ]);
    });

    it('keeps chunk and finalize pinned to session RPC when STAT_FILE succeeds on machine, drops before INIT with same size, and recovers before readChunk', async () => {
        const sessionId = 'session-same-size-recover';
        const machineId = 'machine-same-size-recover';
        seedSessionAndMachine({ sessionId, machineId, machineActive: true, sessionActive: true });

        const payload = [7, 8, 9, 10] as const;

        machineRPCMock.mockImplementation(async (_machineId: string, method: string) => {
            if (method === RPC_METHODS.STAT_FILE) {
                setMachineActive(machineId, false);
                return {
                    success: true,
                    exists: true,
                    kind: 'file',
                    sizeBytes: payload.length,
                };
            }
            throw new Error(`unexpected direct machine RPC after drop: ${method}`);
        });

        sessionRpcWithServerScopeMock.mockImplementation(async (params: any) => {
            if (params.method === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT) {
                setMachineActive(machineId, true);
                return {
                    success: true,
                    downloadId: 'dl-same-size-recover',
                    chunkSizeBytes: 16,
                    sizeBytes: payload.length,
                    name: 'same.bin',
                };
            }
            if (params.method === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_CHUNK) {
                return {
                    success: true,
                    contentBase64: base64(payload),
                    isLast: true,
                };
            }
            if (params.method === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_FINALIZE) {
                return { success: true };
            }
            throw new Error(`unexpected session RPC method: ${String(params.method)}`);
        });

        const written: Uint8Array[] = [];
        const res = await downloadDaemonSessionFileToDestination({
            sessionId,
            request: { path: 'same.bin', asZip: false },
            destination: {
                writeBytes: async (bytes) => {
                    written.push(new Uint8Array(bytes));
                },
                close: async () => {},
                cleanup: async () => {},
            },
        });

        expect(res).toEqual({ ok: true, name: 'same.bin', sizeBytes: payload.length });
        expect(Buffer.concat(written)).toEqual(Buffer.from(payload));
        expect(machineRPCMock).toHaveBeenCalledTimes(1);
        expect(machineRPCMock.mock.calls[0]?.[1]).toBe(RPC_METHODS.STAT_FILE);
        expect(machineRpcWithServerScopeMock).not.toHaveBeenCalled();
        expect(sessionRpcWithServerScopeMock.mock.calls.map(([arg]) => (arg as any).method)).toEqual([
            RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT,
            RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_CHUNK,
            RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_FINALIZE,
        ]);
    });
});
