import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FeaturesResponse } from '@happier-dev/protocol';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';

import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot, setActiveServer } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storage';
import { recordCachedMachineRpcDirectRouteUnavailable } from '@/sync/domains/transfers/runtime/transferRouteCache';
import { SERVER_ROUTED_FILE_TRANSFER_TOO_LARGE_ERROR, SERVER_TRANSFER_POLICY_UNAVAILABLE_ERROR } from '@/sync/domains/transfers/runtime/resolveTransferAvailability';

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

    it('initializes through Session when machine stat cannot resolve the scoped context', async () => {
        const sessionId = 'session-without-machine-context';
        seedSessionAndMachine({ sessionId, machineId: 'machine-without-context', machineActive: true });
        const unavailable = Object.assign(new Error('Machine context is unavailable'), {
            rpcErrorCode: 'machine_rpc_context_unavailable',
        });
        machineRPCMock.mockRejectedValue(unavailable);
        machineRpcWithServerScopeMock.mockRejectedValue(unavailable);
        sessionRpcWithServerScopeMock.mockResolvedValue({ success: false, error: 'Session source is missing' });

        const result = await downloadDaemonSessionFileToDestination({
            sessionId,
            request: { path: '/repo/log.txt', asZip: false },
            destination: { writeBytes: async () => {}, close: async () => {}, cleanup: async () => {} },
        });

        expect(sessionRpcWithServerScopeMock).toHaveBeenCalledWith(expect.objectContaining({
            method: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT,
        }));
        expect(result).toEqual({ ok: false, error: 'Session source is missing' });
    });

    it('keeps the initialized Machine endpoint when the Session moves to another Machine', async () => {
        const sessionId = 'session-moving-during-download';
        const origin = 'machine-download-owner';
        const replacement = 'machine-replacement';
        seedSessionAndMachine({ sessionId, machineId: origin, machineActive: true });
        const payload = [1, 2, 3];
        machineRPCMock.mockImplementation(async (machineId, method) => {
            if (machineId !== origin) return { success: false, error: 'The transfer is on a different Machine' };
            if (method === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT) {
                seedSessionAndMachine({ sessionId, machineId: replacement, machineActive: true });
                return { success: true, downloadId: 'download', sizeBytes: 3, chunkSizeBytes: 3, name: 'file.zip' };
            }
            if (method === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_CHUNK) {
                return { success: true, contentBase64: base64(payload), isLast: true };
            }
            if (method === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_FINALIZE) return { success: true };
            throw new Error('Unexpected Machine RPC');
        });
        const received: number[] = [];
        const result = await downloadDaemonSessionFileToDestination({
            sessionId,
            request: { path: '/repo', asZip: true },
            destination: {
                writeBytes: async bytes => { received.push(...bytes); },
                close: async () => {},
                cleanup: async () => {},
            },
        });

        expect(result).toMatchObject({ ok: true, sizeBytes: 3 });
        expect(received).toEqual(payload);
        expect(machineRPCMock.mock.calls.map(([machineId]) => machineId)).toEqual([origin, origin, origin]);
        expect(sessionRpcWithServerScopeMock).not.toHaveBeenCalled();
    });

    it('continues a scoped Machine transfer with the account that issued init', async () => {
        const sessionId = 'scoped-machine-transfer-account';
        const machineId = 'scoped-machine-download-owner';
        const scope = { serverId: getActiveServerSnapshot().serverId, accountId: 'original-account' };
        seedSessionAndMachine({ sessionId, machineId, machineActive: true });
        machineRPCMock.mockRejectedValue(Object.assign(new Error('Machine RPC context unavailable'), {
            rpcErrorCode: 'machine_rpc_context_unavailable',
        }));
        machineRpcWithServerScopeMock.mockImplementation(async ({ method, onIssued, accountId }) => {
            switch (method) {
                case RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT:
                    onIssued(scope);
                    return { success: true, downloadId: 'download-1', sizeBytes: 0, chunkSizeBytes: 4, name: 'file.zip' };
                case RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_CHUNK:
                    expect(accountId).toBe(scope.accountId);
                    return { success: true, isLast: true };
                case RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_FINALIZE:
                    expect(accountId).toBe(scope.accountId);
                    return { success: true };
                default:
                    throw new Error(`Unexpected method ${method}`);
            }
        });

        await expect(downloadDaemonSessionFileToDestination({
            sessionId,
            request: { path: '/repo', asZip: true },
            destination: { writeBytes: vi.fn(), close: vi.fn() },
        })).resolves.toEqual({ ok: true, name: 'file.zip', sizeBytes: 0 });
        expect(sessionRpcWithServerScopeMock).not.toHaveBeenCalled();
    });

    it('keeps a Machine-only download on its admitted route if the Session becomes active', async () => {
        const sessionId = 'session-resuming-during-download';
        const machineId = 'machine-only-download-target';
        seedSessionAndMachine({ sessionId, machineId, machineActive: true, sessionActive: false });
        getReadyServerFeaturesMock.mockResolvedValue({
            features: { machines: { enabled: true, transfer: { enabled: true, serverRouted: { enabled: false } } } },
            capabilities: {},
        } as FeaturesResponse);
        recordCachedMachineRpcDirectRouteUnavailable({
            serverId: getActiveServerSnapshot().serverId,
            remoteMachineId: machineId,
        }, 'direct_route_unavailable');
        machineRpcWithServerScopeMock.mockImplementationOnce(async () => {
            seedSessionAndMachine({ sessionId, machineId, machineActive: true, sessionActive: true });
            throw Object.assign(new Error('Machine context unavailable'), { rpcErrorCode: 'machine_rpc_context_unavailable' });
        });
        sessionRpcWithServerScopeMock.mockResolvedValue({ success: false, error: 'Unexpected Session initialization' });

        await expect(downloadDaemonSessionFileToDestination({
            sessionId,
            request: { path: '/repo', asZip: true },
            destination: { writeBytes: vi.fn(), close: vi.fn() },
        })).resolves.toEqual({ ok: false, error: 'Machine context unavailable' });
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledTimes(1);
        expect(sessionRpcWithServerScopeMock).not.toHaveBeenCalled();
    });

    it('does not start a second transfer if the Machine already received a request with an uncertain outcome', async () => {
        const sessionId = 'session-with-unacknowledged-init';
        seedSessionAndMachine({ sessionId, machineId: 'uncertain-machine', machineActive: true });
        const unavailable = Object.assign(new Error('Method not available'), {
            rpcErrorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
        });
        machineRPCMock.mockImplementation(async (_machineId, _method, _request, options) => {
            options?.onIssued?.();
            throw unavailable;
        });
        machineRpcWithServerScopeMock.mockImplementation(async options => {
            options.onIssued?.();
            throw unavailable;
        });
        sessionRpcWithServerScopeMock.mockResolvedValue({ success: false, error: 'Unexpected Session retry' });

        const result = await downloadDaemonSessionFileToDestination({
            sessionId,
            request: { path: '/repo', asZip: true },
            destination: { writeBytes: async () => {}, close: async () => {}, cleanup: async () => {} },
        });

        expect(result).toEqual({ ok: false, error: 'Method not available' });
        expect(machineRpcWithServerScopeMock).not.toHaveBeenCalled();
        expect(sessionRpcWithServerScopeMock).not.toHaveBeenCalled();
    });

    it('can use Session when the issued Machine call explicitly has no handler', async () => {
        const sessionId = 'session-without-machine-handler';
        seedSessionAndMachine({ sessionId, machineId: 'machine-without-handler', machineActive: true });
        const noHandler = Object.assign(new Error('Method not found'), { rpcErrorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND });
        machineRPCMock.mockImplementation(async (_machineId, _method, _request, options) => {
            options?.onIssued?.();
            throw noHandler;
        });
        machineRpcWithServerScopeMock.mockImplementation(async options => {
            options.onIssued?.();
            throw noHandler;
        });
        sessionRpcWithServerScopeMock.mockResolvedValue({ success: false, error: 'Session source is missing' });

        const result = await downloadDaemonSessionFileToDestination({
            sessionId,
            request: { path: '/repo', asZip: true },
            destination: { writeBytes: async () => {}, close: async () => {}, cleanup: async () => {} },
        });

        expect(result).toEqual({ ok: false, error: 'Session source is missing' });
        expect(sessionRpcWithServerScopeMock).toHaveBeenCalledWith(expect.objectContaining({
            method: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT,
        }));
    });

    it.each([
        { stat: { success: false, error: 'Access denied', errorCode: RPC_ERROR_CODES.FORBIDDEN }, maxBytes: 64, error: 'Access denied' },
        { stat: { success: true, exists: true, kind: 'file', sizeBytes: 10 }, maxBytes: 3, error: 'File exceeds the inline file read size limit' },
        { stat: { success: true, exists: true, kind: 'directory', sizeBytes: 1 }, maxBytes: 3, error: 'Path is not a file' },
        { stat: { success: true, exists: false }, maxBytes: 3, error: 'File does not exist' },
        { stat: { success: true, exists: true, kind: 'file' }, maxBytes: 3, error: 'Unable to resolve file size' },
    ])('refuses $error before initializing a transfer', async ({ stat, maxBytes, error }) => {
        const sessionId = 'session-stat-refusal';
        seedSessionAndMachine({ sessionId, machineId: 'stat-machine', machineActive: true });
        machineRPCMock.mockResolvedValue(stat);

        const result = await downloadDaemonSessionFileToBase64({ sessionId, path: '/repo/notes.txt', maxBytes });

        expect(result).toMatchObject({ ok: false, error });
        expect(machineRPCMock.mock.calls.map(([, method]) => method)).toEqual([RPC_METHODS.STAT_FILE]);
        expect(sessionRpcWithServerScopeMock).not.toHaveBeenCalled();
    });

    it('rejects a known oversize download before init using the transfer policy', async () => {
        const sessionId = 'session-size-preflight';
        seedSessionAndMachine({ sessionId, machineId: 'size-machine', machineActive: true });
        getReadyServerFeaturesMock.mockResolvedValue(createServerFeatures(8));
        machineRPCMock.mockResolvedValue({ success: true, exists: true, kind: 'file', sizeBytes: 32 });
        const result = await downloadDaemonSessionFileToDestination({
            sessionId,
            request: { path: '/repo/log.txt', asZip: false },
            destination: { writeBytes: async () => {}, close: async () => {}, cleanup: async () => {} },
        });

        expect(result).toMatchObject({ ok: false, error: SERVER_ROUTED_FILE_TRANSFER_TOO_LARGE_ERROR });
        expect(machineRPCMock.mock.calls.map(([, method]) => method)).toEqual([RPC_METHODS.STAT_FILE]);
        expect(sessionRpcWithServerScopeMock).not.toHaveBeenCalled();
    });

    it('applies the size returned by zip init and aborts the oversized transfer before streaming', async () => {
        const sessionId = 'session-oversize-zip';
        seedSessionAndMachine({ sessionId, machineId: 'zip-machine', machineActive: false });
        getReadyServerFeaturesMock.mockResolvedValue(createServerFeatures(8));
        sessionRpcWithServerScopeMock
            .mockResolvedValueOnce({ success: true, downloadId: 'zip', sizeBytes: 32, chunkSizeBytes: 8, name: 'repo.zip' })
            .mockResolvedValueOnce({ success: true });
        const result = await downloadDaemonSessionFileToDestination({
            sessionId,
            request: { path: '/repo', asZip: true },
            destination: { writeBytes: async () => {}, close: async () => {}, cleanup: async () => {} },
        });

        expect(result).toMatchObject({ ok: false, error: SERVER_ROUTED_FILE_TRANSFER_TOO_LARGE_ERROR });
        expect(sessionRpcWithServerScopeMock.mock.calls.map(([call]) => call.method)).toEqual([
            RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT, RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT,
        ]);
    });

    it('only sends cleanup to the Session after transfer policy is disabled', async () => {
        const sessionId = 'session-revoked-transfer';
        seedSessionAndMachine({ sessionId, machineId: 'revoked-machine', machineActive: false });
        sessionRpcWithServerScopeMock
            .mockResolvedValueOnce({ success: true, downloadId: 'revoked', sizeBytes: 4, chunkSizeBytes: 4, name: 'repo.zip' })
            .mockResolvedValueOnce({ success: true });
        const result = await downloadDaemonSessionFileToDestination({
            sessionId,
            request: { path: '/repo', asZip: true },
            destination: { writeBytes: async () => {}, close: async () => {}, cleanup: async () => {} },
            onInit: async () => {
                const enabled = createServerFeatures();
                getReadyServerFeaturesMock.mockResolvedValue({
                    ...enabled, features: { machines: { enabled: true, transfer: { enabled: false } } },
                } as FeaturesResponse);
            },
        });

        expect(result).toMatchObject({ ok: false, error: 'Server-routed transfer is disabled on the selected server' });
        expect(sessionRpcWithServerScopeMock.mock.calls.map(([call]) => call.method)).toEqual([
            RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT, RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT,
        ]);
    });

    it('does not dispatch direct init after the active Home changes during policy evaluation', async () => {
        const sessionId = 'session-home-switch-at-policy';
        const original = getActiveServerSnapshot().serverId;
        const other = upsertServerProfile({ serverUrl: 'https://other-home-transfer.example', name: 'Other' });
        seedSessionAndMachine({ sessionId, machineId: 'machine-policy-home', machineActive: true });
        getReadyServerFeaturesMock.mockResolvedValueOnce(createServerFeatures()).mockImplementationOnce(async () => {
            setActiveServer({ serverId: other.id });
            return createServerFeatures();
        });
        try {
            const result = await downloadDaemonSessionFileToDestination({
                sessionId,
                request: { path: '/repo', asZip: true },
                destination: { writeBytes: async () => {}, close: async () => {}, cleanup: async () => {} },
            });
            expect(result).toMatchObject({ ok: false });
            expect(machineRPCMock).not.toHaveBeenCalled();
        } finally {
            setActiveServer({ serverId: original });
        }
    });

    it('uses the initialized Machine and Account through scoped RPC when the active Home changes', async () => {
        const sessionId = 'session-home-switch-after-init';
        const machineId = 'machine-initialized-before-switch';
        const accountId = 'download-initiating-account';
        const original = getActiveServerSnapshot().serverId;
        const other = upsertServerProfile({ serverUrl: 'https://switched-home-transfer.example', name: 'Switched' });
        seedSessionAndMachine({ sessionId, machineId, machineActive: true });
        storage.setState({ profileScope: { serverId: original, accountId } });
        machineRPCMock.mockResolvedValueOnce({ success: true, downloadId: 'zip', sizeBytes: 1, chunkSizeBytes: 1, name: 'repo.zip' });
        machineRpcWithServerScopeMock
            .mockResolvedValueOnce({ success: true, contentBase64: 'YQ==', isLast: true })
            .mockResolvedValueOnce({ success: true });
        try {
            const result = await downloadDaemonSessionFileToDestination({
                sessionId,
                request: { path: '/repo', asZip: true },
                destination: { writeBytes: async () => {}, close: async () => {}, cleanup: async () => {} },
                onInit: async () => { setActiveServer({ serverId: other.id }); },
            });
            expect(result).toMatchObject({ ok: true, sizeBytes: 1 });
            expect(machineRpcWithServerScopeMock.mock.calls.map(([call]) => [call.serverId, call.accountId, call.machineId, call.method])).toEqual([
                [original, accountId, machineId, RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_CHUNK],
                [original, accountId, machineId, RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_FINALIZE],
            ]);
            expect(sessionRpcWithServerScopeMock).not.toHaveBeenCalled();
        } finally {
            setActiveServer({ serverId: original });
        }
    });

    it('does not prepare an unknown-size download without a ready transfer policy', async () => {
        const sessionId = 'session-transfer-policy-pending';
        seedSessionAndMachine({ sessionId, machineId: 'machine-offline-policy', machineActive: false });
        getReadyServerFeaturesMock.mockResolvedValue(null);
        const result = await downloadDaemonSessionFileToDestination({
            sessionId,
            request: { path: '/repo', asZip: true },
            destination: { writeBytes: async () => {}, close: async () => {}, cleanup: async () => {} },
        });

        expect(result).toEqual({ ok: false, error: SERVER_TRANSFER_POLICY_UNAVAILABLE_ERROR });
        expect(sessionRpcWithServerScopeMock).not.toHaveBeenCalled();
    });

    it('aborts a download with an invalid init size before invoking the destination callback', async () => {
        const sessionId = 'session-invalid-download-size';
        seedSessionAndMachine({ sessionId, machineId: 'machine-offline-size', machineActive: false });
        sessionRpcWithServerScopeMock
            .mockResolvedValueOnce({ success: true, downloadId: 'zip', sizeBytes: -1, chunkSizeBytes: 4, name: 'repo.zip' })
            .mockResolvedValueOnce({ success: true });
        const onInit = vi.fn().mockResolvedValue(undefined);
        const result = await downloadDaemonSessionFileToDestination({
            sessionId,
            request: { path: '/repo', asZip: true },
            destination: { writeBytes: async () => {}, close: async () => {}, cleanup: async () => {} },
            onInit,
        });

        expect(result).toEqual({ ok: false, error: 'Download init returned invalid sizeBytes' });
        expect(onInit).not.toHaveBeenCalled();
        expect(sessionRpcWithServerScopeMock.mock.calls.map(([call]) => call.method)).toEqual([
            RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT, RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT,
        ]);
    });

    it('asks Session transport for exact issuance of a bulk call', async () => {
        const sessionId = 'session-reply-lost';
        seedSessionAndMachine({ sessionId, machineId: 'offline-machine', machineActive: false });
        sessionRpcWithServerScopeMock.mockImplementation(async ({ onIssued }) => {
            expect(onIssued).toEqual(expect.any(Function));
            onIssued();
            throw Object.assign(new Error('Lost init reply'), { rpcErrorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE });
        });

        const result = await downloadDaemonSessionFileToDestination({
            sessionId,
            request: { path: '/repo', asZip: true },
            destination: { writeBytes: async () => {}, close: async () => {}, cleanup: async () => {} },
        });

        expect(result).toEqual({ ok: false, error: 'Lost init reply' });
        expect(sessionRpcWithServerScopeMock).toHaveBeenCalledTimes(1);
    });

    it('continues a Session transfer with the account that issued init', async () => {
        const sessionId = 'session-transfer-account';
        const scope = { serverId: getActiveServerSnapshot().serverId, accountId: 'original-account' };
        storage.setState({
            sessions: { [sessionId]: createSessionFixture({ id: sessionId, active: true }) },
            profileScope: scope,
        });
        sessionRpcWithServerScopeMock.mockImplementation(async ({ method, onIssued, expectedAccountScope }) => {
            switch (method) {
                case RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT:
                    onIssued(scope);
                    return { success: true, downloadId: 'download-1', name: 'sample.txt', sizeBytes: 0, chunkSizeBytes: 4 };
                case RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_CHUNK:
                    expect(expectedAccountScope).toEqual(scope);
                    return { success: true, isLast: true };
                case RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_FINALIZE:
                    expect(expectedAccountScope).toEqual(scope);
                    return { success: true };
                default:
                    throw new Error(`Unexpected method ${method}`);
            }
        });

        await expect(downloadDaemonSessionFileToDestination({
            sessionId,
            request: { path: 'sample.txt', asZip: true },
            destination: { writeBytes: vi.fn(), close: vi.fn() },
        })).resolves.toEqual({ ok: true, name: 'sample.txt', sizeBytes: 0 });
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
