import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storage';
import { SESSION_MACHINE_TARGET_UNAVAILABLE_ERROR_CODE } from '@/sync/runtime/sessionMachineRpcErrorCodes';

const {
    createSessionFileTransferRpcCallerMock,
} = vi.hoisted(() => ({
    createSessionFileTransferRpcCallerMock: vi.fn(),
}));

vi.mock('./sessionFileTransferRpcCaller', () => ({
    createSessionFileTransferRpcCaller: (params: unknown) => createSessionFileTransferRpcCallerMock(params),
}));

import { downloadDaemonSessionFileToBase64, downloadDaemonSessionFileToDestination } from './daemonSessionFiles';

function base64(bytes: readonly number[]): string {
    return Buffer.from(Uint8Array.from(bytes)).toString('base64');
}

describe('daemonSessionFiles download', () => {
    beforeEach(() => {
        createSessionFileTransferRpcCallerMock.mockReset();
        storage.setState(storage.getInitialState(), true);
        storage.setState({
            sessions: {
                'session-1': createSessionFixture({ id: 'session-1', active: true }),
            },
        });
    });

    afterEach(() => {
        storage.setState(storage.getInitialState(), true);
    });

    it('re-evaluates chunk-route policy using the init sizeBytes (zip/unknown size)', async () => {
        const initCallerCall = vi.fn();
        const chunkCallerCall = vi.fn();

        createSessionFileTransferRpcCallerMock.mockImplementation((params: any) => {
            if (params?.sessionRpcTransferSizeBytes == null) {
                return { call: initCallerCall };
            }
            return { call: chunkCallerCall };
        });

        initCallerCall.mockImplementation(async ({ machineMethod }: any) => {
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT) {
                return {
                    success: true,
                    downloadId: 'download-1',
                    chunkSizeBytes: 10,
                    sizeBytes: 4,
                    name: 'archive.zip',
                };
            }
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT) {
                return { success: true };
            }
            throw new Error(`unexpected init caller method: ${String(machineMethod)}`);
        });

        chunkCallerCall.mockImplementation(async ({ machineMethod }: any) => {
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_CHUNK) {
                return { success: true, contentBase64: base64([1, 2, 3, 4]), isLast: true };
            }
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_FINALIZE) {
                return { success: true };
            }
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT) {
                return { success: true };
            }
            throw new Error(`unexpected chunk caller method: ${String(machineMethod)}`);
        });

        const chunks: Uint8Array[] = [];
        const res = await downloadDaemonSessionFileToDestination({
            sessionId: 'session-1',
            request: { path: 'repo', asZip: true },
            destination: {
                writeBytes: async (bytes) => {
                    chunks.push(bytes);
                },
                close: async () => {},
                cleanup: async () => {},
            },
        });

        expect(res).toEqual({ ok: true, name: 'archive.zip', sizeBytes: 4 });
        expect(chunks).toHaveLength(1);
        expect(Buffer.from(chunks[0]!).toString('hex')).toBe(Buffer.from([1, 2, 3, 4]).toString('hex'));

        expect(createSessionFileTransferRpcCallerMock).toHaveBeenCalledTimes(2);
        expect(createSessionFileTransferRpcCallerMock.mock.calls[0]?.[0]).toEqual({
            sessionId: 'session-1',
        });
        expect(createSessionFileTransferRpcCallerMock.mock.calls[1]?.[0]).toEqual({
            sessionId: 'session-1',
            sessionRpcTransferSizeBytes: 4,
        });
    });

    it('uses the size-agnostic caller for abort when the chunk route is denied due to size', async () => {
        const initCallerCall = vi.fn();
        const chunkCallerCall = vi.fn();

        createSessionFileTransferRpcCallerMock.mockImplementation((params: any) => {
            if (params?.sessionRpcTransferSizeBytes == null) {
                return { call: initCallerCall };
            }
            return { call: chunkCallerCall };
        });

        initCallerCall.mockImplementation(async ({ machineMethod }: any) => {
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT) {
                return {
                    success: true,
                    downloadId: 'download-2',
                    chunkSizeBytes: 10,
                    sizeBytes: 400,
                    name: 'too-large.zip',
                };
            }
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT) {
                return { success: true };
            }
            throw new Error(`unexpected init caller method: ${String(machineMethod)}`);
        });

        chunkCallerCall.mockImplementation(async ({ machineMethod }: any) => {
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_CHUNK) {
                return { success: false, error: 'Too large', errorCode: 'server_routed_file_transfer_too_large' };
            }
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT) {
                return { success: true };
            }
            throw new Error(`unexpected chunk caller method: ${String(machineMethod)}`);
        });

        const res = await downloadDaemonSessionFileToDestination({
            sessionId: 'session-1',
            request: { path: 'repo', asZip: true },
            destination: {
                writeBytes: async () => {},
                close: async () => {},
                cleanup: async () => {},
            },
        });

        expect(res.ok).toBe(false);
        expect(initCallerCall).toHaveBeenCalledWith(
            expect.objectContaining({
                machineMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT,
                sessionMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT,
                request: { downloadId: 'download-2' },
            }),
        );
    });

    it('re-evaluates chunk-route policy using init sizeBytes for base64 reads', async () => {
        const initCallerCall = vi.fn();
        const chunkCallerCall = vi.fn();

        createSessionFileTransferRpcCallerMock.mockImplementation((params: any) => {
            if (params?.sessionRpcTransferSizeBytes == null) {
                return { call: initCallerCall };
            }
            return { call: chunkCallerCall };
        });

        initCallerCall.mockImplementation(async ({ machineMethod }: any) => {
            if (machineMethod === RPC_METHODS.STAT_FILE) {
                return {
                    success: true,
                    exists: true,
                    kind: 'file',
                    sizeBytes: 4,
                };
            }
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT) {
                return {
                    success: true,
                    downloadId: 'download-b64-1',
                    chunkSizeBytes: 10,
                    sizeBytes: 4,
                    name: 'file.txt',
                };
            }
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT) {
                return { success: true };
            }
            throw new Error(`unexpected init caller method: ${String(machineMethod)}`);
        });

        chunkCallerCall.mockImplementation(async ({ machineMethod }: any) => {
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT) {
                return {
                    success: true,
                    downloadId: 'download-b64-1',
                    chunkSizeBytes: 10,
                    sizeBytes: 4,
                    name: 'file.txt',
                };
            }
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_CHUNK) {
                return { success: true, contentBase64: base64([1, 2, 3, 4]), isLast: true };
            }
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_FINALIZE) {
                return { success: true };
            }
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT) {
                return { success: true };
            }
            throw new Error(`unexpected chunk caller method: ${String(machineMethod)}`);
        });

        const res = await downloadDaemonSessionFileToBase64({
            sessionId: 'session-1',
            path: 'repo/file.txt',
            maxBytes: 100,
        });

        expect(res).toEqual({ ok: true, contentBase64: base64([1, 2, 3, 4]) });

        expect(createSessionFileTransferRpcCallerMock).toHaveBeenCalledTimes(2);
        expect(createSessionFileTransferRpcCallerMock.mock.calls[0]?.[0]).toEqual({
            sessionId: 'session-1',
        });
        expect(createSessionFileTransferRpcCallerMock.mock.calls[1]?.[0]).toEqual({
            sessionId: 'session-1',
            sessionRpcTransferSizeBytes: 4,
        });
    });

    it('falls back to init-based size evaluation when STAT_FILE returns SESSION_MACHINE_TARGET_UNAVAILABLE on an active session (asZip: false)', async () => {
        const initCallerCall = vi.fn();
        const chunkCallerCall = vi.fn();

        createSessionFileTransferRpcCallerMock.mockImplementation((params: any) => {
            if (params?.sessionRpcTransferSizeBytes == null) {
                return { call: initCallerCall };
            }
            return { call: chunkCallerCall };
        });

        initCallerCall.mockImplementation(async ({ machineMethod }: any) => {
            if (machineMethod === RPC_METHODS.STAT_FILE) {
                return {
                    success: false,
                    error: 'Machine target not available for session',
                    errorCode: SESSION_MACHINE_TARGET_UNAVAILABLE_ERROR_CODE,
                };
            }
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT) {
                return {
                    success: true,
                    downloadId: 'download-session-1',
                    chunkSizeBytes: 10,
                    sizeBytes: 4,
                    name: 'photo.png',
                };
            }
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT) {
                return { success: true };
            }
            throw new Error(`unexpected init caller method: ${String(machineMethod)}`);
        });

        chunkCallerCall.mockImplementation(async ({ machineMethod }: any) => {
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_CHUNK) {
                return { success: true, contentBase64: base64([9, 8, 7, 6]), isLast: true };
            }
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_FINALIZE) {
                return { success: true };
            }
            throw new Error(`unexpected chunk caller method: ${String(machineMethod)}`);
        });

        const chunks: Uint8Array[] = [];
        const res = await downloadDaemonSessionFileToDestination({
            sessionId: 'session-1',
            request: { path: '.happier/uploads/messages/m1/photo.png', asZip: false },
            destination: {
                writeBytes: async (bytes) => {
                    chunks.push(bytes);
                },
                close: async () => {},
                cleanup: async () => {},
            },
        });

        expect(res).toEqual({ ok: true, name: 'photo.png', sizeBytes: 4 });
        expect(chunks).toHaveLength(1);
        expect(Buffer.from(chunks[0]!).toString('hex')).toBe(Buffer.from([9, 8, 7, 6]).toString('hex'));
        expect(createSessionFileTransferRpcCallerMock).toHaveBeenCalledTimes(2);
        expect(createSessionFileTransferRpcCallerMock.mock.calls[0]?.[0]).toEqual({
            sessionId: 'session-1',
        });
        expect(createSessionFileTransferRpcCallerMock.mock.calls[1]?.[0]).toEqual({
            sessionId: 'session-1',
            sessionRpcTransferSizeBytes: 4,
        });
    });

    it('aborts via the unsized caller when STAT_FILE is unavailable and the sized chunk route rejects the download (asZip: false)', async () => {
        const initCallerCall = vi.fn();
        const chunkCallerCall = vi.fn();

        createSessionFileTransferRpcCallerMock.mockImplementation((params: any) => {
            if (params?.sessionRpcTransferSizeBytes == null) {
                return { call: initCallerCall };
            }
            return { call: chunkCallerCall };
        });

        initCallerCall.mockImplementation(async ({ machineMethod }: any) => {
            if (machineMethod === RPC_METHODS.STAT_FILE) {
                return {
                    success: false,
                    error: 'Machine target not available for session',
                    errorCode: SESSION_MACHINE_TARGET_UNAVAILABLE_ERROR_CODE,
                };
            }
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT) {
                return {
                    success: true,
                    downloadId: 'download-oversized-1',
                    chunkSizeBytes: 10,
                    sizeBytes: 9999,
                    name: 'large.png',
                };
            }
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT) {
                return { success: true };
            }
            throw new Error(`unexpected init caller method: ${String(machineMethod)}`);
        });

        chunkCallerCall.mockImplementation(async ({ machineMethod }: any) => {
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_CHUNK) {
                return { success: false, error: 'Too large', errorCode: 'server_routed_file_transfer_too_large' };
            }
            throw new Error(`unexpected chunk caller method: ${String(machineMethod)}`);
        });

        const res = await downloadDaemonSessionFileToDestination({
            sessionId: 'session-1',
            request: { path: 'large.png', asZip: false },
            destination: {
                writeBytes: async () => {},
                close: async () => {},
                cleanup: async () => {},
            },
        });

        expect(res.ok).toBe(false);
        expect(initCallerCall).toHaveBeenCalledWith(
            expect.objectContaining({
                machineMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT,
                sessionMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT,
                request: { downloadId: 'download-oversized-1' },
            }),
        );
    });

    it('fails immediately when STAT_FILE returns SESSION_MACHINE_TARGET_UNAVAILABLE and session RPC is inactive', async () => {
        storage.setState({
            sessions: {
                'session-1': createSessionFixture({ id: 'session-1', active: false }),
            },
        });
        const initCallerCall = vi.fn().mockResolvedValue({
            success: false,
            error: 'Machine target not available for session',
            errorCode: SESSION_MACHINE_TARGET_UNAVAILABLE_ERROR_CODE,
        });
        createSessionFileTransferRpcCallerMock.mockReturnValue({ call: initCallerCall });

        const res = await downloadDaemonSessionFileToDestination({
            sessionId: 'session-1',
            request: { path: 'photo.png', asZip: false },
            destination: {
                writeBytes: async () => {},
                close: async () => {},
                cleanup: async () => {},
            },
        });

        expect(res).toEqual({ ok: false, error: 'Machine target not available for session' });
        expect(initCallerCall).toHaveBeenCalledTimes(1);
    });

    it('recovers base64 reads when STAT_FILE returns SESSION_MACHINE_TARGET_UNAVAILABLE on an active session and re-evaluates size policy from init', async () => {
        const initCallerCall = vi.fn();
        const chunkCallerCall = vi.fn();

        createSessionFileTransferRpcCallerMock.mockImplementation((params: any) => {
            if (params?.sessionRpcTransferSizeBytes == null) {
                return { call: initCallerCall };
            }
            return { call: chunkCallerCall };
        });

        initCallerCall.mockImplementation(async ({ machineMethod }: any) => {
            if (machineMethod === RPC_METHODS.STAT_FILE) {
                return {
                    success: false,
                    error: 'Machine target not available for session',
                    errorCode: SESSION_MACHINE_TARGET_UNAVAILABLE_ERROR_CODE,
                };
            }
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT) {
                return {
                    success: true,
                    downloadId: 'download-b64-session-1',
                    chunkSizeBytes: 10,
                    sizeBytes: 3,
                    name: 'note.txt',
                };
            }
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT) {
                return { success: true };
            }
            throw new Error(`unexpected init caller method: ${String(machineMethod)}`);
        });

        chunkCallerCall.mockImplementation(async ({ machineMethod }: any) => {
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_CHUNK) {
                return { success: true, contentBase64: base64([1, 2, 3]), isLast: true };
            }
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_FINALIZE) {
                return { success: true };
            }
            throw new Error(`unexpected chunk caller method: ${String(machineMethod)}`);
        });

        const res = await downloadDaemonSessionFileToBase64({
            sessionId: 'session-1',
            path: 'repo/note.txt',
            maxBytes: 100,
        });

        expect(res).toEqual({ ok: true, contentBase64: base64([1, 2, 3]) });
        expect(createSessionFileTransferRpcCallerMock).toHaveBeenCalledTimes(2);
        expect(createSessionFileTransferRpcCallerMock.mock.calls[0]?.[0]).toEqual({
            sessionId: 'session-1',
        });
        expect(createSessionFileTransferRpcCallerMock.mock.calls[1]?.[0]).toEqual({
            sessionId: 'session-1',
            sessionRpcTransferSizeBytes: 3,
        });
    });

    it('aborts base64 download via the unsized caller when STAT_FILE is unavailable and init.sizeBytes exceeds maxBytes', async () => {
        const initCallerCall = vi.fn();
        const chunkCallerCall = vi.fn();

        createSessionFileTransferRpcCallerMock.mockImplementation((params: any) => {
            if (params?.sessionRpcTransferSizeBytes == null) {
                return { call: initCallerCall };
            }
            return { call: chunkCallerCall };
        });

        initCallerCall.mockImplementation(async ({ machineMethod }: any) => {
            if (machineMethod === RPC_METHODS.STAT_FILE) {
                return {
                    success: false,
                    error: 'RPC method not available',
                    errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
                };
            }
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT) {
                return {
                    success: true,
                    downloadId: 'download-b64-oversized',
                    chunkSizeBytes: 10,
                    sizeBytes: 250,
                    name: 'big.txt',
                };
            }
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT) {
                return { success: true };
            }
            throw new Error(`unexpected init caller method: ${String(machineMethod)}`);
        });

        const res = await downloadDaemonSessionFileToBase64({
            sessionId: 'session-1',
            path: 'repo/big.txt',
            maxBytes: 100,
        });

        expect(res).toEqual({
            ok: false,
            error: 'File exceeds the inline file read size limit',
        });
        expect(chunkCallerCall).not.toHaveBeenCalled();
        expect(initCallerCall).toHaveBeenCalledWith(
            expect.objectContaining({
                machineMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT,
                sessionMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT,
                request: { downloadId: 'download-b64-oversized' },
            }),
        );
    });

    it('aborts base64 download via the unsized caller when STAT_FILE is unavailable and the sized chunk route rejects the transfer', async () => {
        const initCallerCall = vi.fn();
        const chunkCallerCall = vi.fn();

        createSessionFileTransferRpcCallerMock.mockImplementation((params: any) => {
            if (params?.sessionRpcTransferSizeBytes == null) {
                return { call: initCallerCall };
            }
            return { call: chunkCallerCall };
        });

        initCallerCall.mockImplementation(async ({ machineMethod }: any) => {
            if (machineMethod === RPC_METHODS.STAT_FILE) {
                return {
                    success: false,
                    error: 'Machine target not available for session',
                    errorCode: SESSION_MACHINE_TARGET_UNAVAILABLE_ERROR_CODE,
                };
            }
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT) {
                return {
                    success: true,
                    downloadId: 'download-b64-chunk-denied',
                    chunkSizeBytes: 10,
                    sizeBytes: 80,
                    name: 'medium.txt',
                };
            }
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT) {
                return { success: true };
            }
            throw new Error(`unexpected init caller method: ${String(machineMethod)}`);
        });

        chunkCallerCall.mockImplementation(async ({ machineMethod }: any) => {
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_CHUNK) {
                return { success: false, error: 'File exceeds the server-routed transfer size limit' };
            }
            throw new Error(`unexpected chunk caller method: ${String(machineMethod)}`);
        });

        const res = await downloadDaemonSessionFileToBase64({
            sessionId: 'session-1',
            path: 'repo/medium.txt',
            maxBytes: 100,
        });

        expect(res).toEqual({
            ok: false,
            error: 'File exceeds the server-routed transfer size limit',
        });
        expect(initCallerCall).toHaveBeenCalledWith(
            expect.objectContaining({
                machineMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT,
                sessionMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT,
                request: { downloadId: 'download-b64-chunk-denied' },
            }),
        );
    });

    it('fails immediately on non-fallback STAT_FILE errors without invoking DOWNLOAD_INIT', async () => {
        const initCallerCall = vi.fn().mockResolvedValue({
            success: false,
            error: 'Permission denied',
            errorCode: 'EACCES',
        });
        createSessionFileTransferRpcCallerMock.mockReturnValue({ call: initCallerCall });

        const destRes = await downloadDaemonSessionFileToDestination({
            sessionId: 'session-1',
            request: { path: 'secret.txt', asZip: false },
            destination: {
                writeBytes: async () => {},
                close: async () => {},
                cleanup: async () => {},
            },
        });
        expect(destRes).toEqual({ ok: false, error: 'Permission denied' });

        const b64Res = await downloadDaemonSessionFileToBase64({
            sessionId: 'session-1',
            path: 'secret.txt',
            maxBytes: 100,
        });
        expect(b64Res).toEqual({ ok: false, error: 'Permission denied', errorCode: 'EACCES' });
        expect(initCallerCall).toHaveBeenCalledTimes(2);
        expect(initCallerCall.mock.calls.every(([arg]) => arg.machineMethod === RPC_METHODS.STAT_FILE)).toBe(true);
    });

    it('preserves session-RPC pinning on the sized chunk caller when init pinned to session RPC', async () => {
        let pinned = false;
        const initCallerCall = vi.fn(async ({ machineMethod }: any) => {
            if (machineMethod === RPC_METHODS.STAT_FILE) {
                return {
                    success: false,
                    error: 'Machine target not available for session',
                    errorCode: SESSION_MACHINE_TARGET_UNAVAILABLE_ERROR_CODE,
                };
            }
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT) {
                pinned = true;
                return {
                    success: true,
                    downloadId: 'download-pinned-1',
                    chunkSizeBytes: 10,
                    sizeBytes: 3,
                    name: 'photo.png',
                };
            }
            throw new Error(`unexpected init caller method: ${String(machineMethod)}`);
        });
        const chunkCallerCall = vi.fn(async ({ machineMethod }: any) => {
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_CHUNK) {
                return { success: true, contentBase64: base64([1, 2, 3]), isLast: true };
            }
            if (machineMethod === RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_FINALIZE) {
                return { success: true };
            }
            throw new Error(`unexpected chunk caller method: ${String(machineMethod)}`);
        });

        createSessionFileTransferRpcCallerMock.mockImplementation((params: any) => {
            if (params?.sessionRpcTransferSizeBytes == null) {
                return { call: initCallerCall, isPinnedToSessionRpc: () => pinned };
            }
            return { call: chunkCallerCall, isPinnedToSessionRpc: () => params?.preferSessionRpc === true };
        });

        const destRes = await downloadDaemonSessionFileToDestination({
            sessionId: 'session-1',
            request: { path: 'photo.png', asZip: false },
            destination: {
                writeBytes: async () => {},
                close: async () => {},
                cleanup: async () => {},
            },
        });
        expect(destRes).toEqual({ ok: true, name: 'photo.png', sizeBytes: 3 });
        expect(createSessionFileTransferRpcCallerMock).toHaveBeenNthCalledWith(2, {
            sessionId: 'session-1',
            sessionRpcTransferSizeBytes: 3,
            preferSessionRpc: true,
        });

        pinned = false;
        createSessionFileTransferRpcCallerMock.mockClear();

        const b64Res = await downloadDaemonSessionFileToBase64({
            sessionId: 'session-1',
            path: 'photo.png',
            maxBytes: 100,
        });
        expect(b64Res).toEqual({ ok: true, contentBase64: base64([1, 2, 3]) });
        expect(createSessionFileTransferRpcCallerMock).toHaveBeenNthCalledWith(2, {
            sessionId: 'session-1',
            sessionRpcTransferSizeBytes: 3,
            preferSessionRpc: true,
        });
    });
});
