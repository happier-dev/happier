import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DaemonLspSyncRequestSchema } from '@happier-dev/protocol/machines/languageIntelligence';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { readRpcRequestDisposition } from '@happier-dev/sync-client';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createSocketIoBoundaryStub } from '@/dev/testkit/mocks/socketIo';
import { upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { machineRpcWithServerScope } from './serverScopedMachineRpc';
import { resetScopedMachineTransportCacheForTests } from './serverScopedRpcPool';
import { serverScopedRpcSocketPool } from './serverScopedRpcSocketPool';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';

const HOME_URL = 'https://signal-home.example.test';
const TOKEN = `hdr.${btoa(JSON.stringify({ sub: 'signal-account' }))}.sig`;
const credentials = vi.hoisted(() => ({ available: true }));
const ioSpy = vi.hoisted(() => vi.fn());
const runtimeFetchSpy = vi.hoisted(() => vi.fn());

// Only credential persistence and the HTTP/Socket.IO network edges are replaced.
// Scope selection, transport acquisition, encryption mode and cancellation stay real.
vi.mock('@/auth/storage/tokenStorage', async (importOriginal) => {
    const { createTokenStorageModuleMock } = await import('@/dev/testkit/mocks/tokenStorage');
    const actual = await importOriginal<typeof import('@/auth/storage/tokenStorage')>();
    return await createTokenStorageModuleMock({
        importOriginal,
        subscribeHomeCredentialMutations: actual.subscribeHomeCredentialMutations,
        tokenStorage: {
            getCredentialsForServerUrl: async (serverUrl: string) => (
                serverUrl === HOME_URL && credentials.available ? { token: TOKEN } : null
            ),
        },
    });
});

vi.mock('socket.io-client', () => ({ io: (...args: unknown[]) => ioSpy(...args) }));
vi.mock('@/utils/system/runtimeFetch', () => {
    // Named first so the getter's `this` is this object, not vi.mock's Partial<unknown> factory type.
    const mocked = {
        runtimeFetch: (...args: unknown[]) => runtimeFetchSpy(...args),
        get runtimeFetchManualResponse() { return this.runtimeFetch; },
    };
    return mocked;
});

describe('machineRpcWithServerScope signal', () => {
    let boundary: ReturnType<typeof createSocketIoBoundaryStub>;
    let serverId: string;
    const previousScope = process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;

    beforeEach(async () => {
        credentials.available = true;
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = `signal_${crypto.randomUUID()}`;
        const profile = await upsertServerProfile({ serverUrl: HOME_URL, name: 'Signal Home' });
        serverId = profile.id;
        boundary = createSocketIoBoundaryStub();
        ioSpy.mockReturnValue(boundary.socket);
        runtimeFetchSpy.mockImplementation(async (input: unknown, init?: RequestInit) => {
            if (new URL(String(input)).pathname === '/v1/account/encryption') {
                return Response.json({ mode: 'plain', updatedAt: 1 });
            }
            if (new URL(String(input)).pathname === '/v1/machines/read-batch' && init?.method === 'POST') {
                return createMachineReadBatchResponseFixture(init.body,
                    id => id === 'machine-1' ? createPlainMachineRowFixture({ id, accountId: 'signal-account' }) : null);
            }
            return Response.json({
                machine: { id: 'machine-1', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER },
            });
        });
    });

    afterEach(async () => {
        await serverScopedRpcSocketPool.stopAll();
        serverScopedRpcSocketPool.resetForTests();
        resetScopedMachineTransportCacheForTests();
        ioSpy.mockReset();
        runtimeFetchSpy.mockReset();
        if (previousScope === undefined) delete process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;
        else process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = previousScope;
    });

    it('rejects with an abort error when the signal fires during an in-flight attempt', async () => {
        boundary.socket.emitWithAck.mockImplementation(() => new Promise(() => {}));
        const controller = new AbortController();
        const rpcPromise = machineRpcWithServerScope({
            serverId,
            machineId: 'machine-1',
            method: 'method-test',
            payload: { value: 1 },
            signal: controller.signal,
        });
        const captured = rpcPromise.catch((error: unknown) => error);

        await vi.waitFor(() => expect(boundary.socket.emitWithAck).toHaveBeenCalledWith(
            SOCKET_RPC_EVENTS.CALL,
            expect.objectContaining({ method: 'machine-1:method-test', params: { value: 1 } }),
        ));
        const request = boundary.socket.emitWithAck.mock.calls.find(([event]) => event === SOCKET_RPC_EVENTS.CALL)?.[1];
        if (!request || typeof request !== 'object' || !('requestId' in request) || typeof request.requestId !== 'string') {
            throw new Error('The cancellable network request must have a request id');
        }
        controller.abort();

        const error = await captured;
        expect(error).toMatchObject({ name: 'AbortError', code: 'MACHINE_RPC_ABORTED' });
        expect(readRpcRequestDisposition(error)).toBe('outcomeUnknown');
        expect(boundary.socket.emit).toHaveBeenCalledWith(
            SOCKET_RPC_EVENTS.CANCEL,
            { requestId: request.requestId },
        );
    });

    it('rejects immediately when the signal is already aborted', async () => {
        const controller = new AbortController();
        controller.abort();
        const error = await machineRpcWithServerScope({
            serverId,
            machineId: 'machine-1',
            method: 'method-test',
            payload: { value: 1 },
            signal: controller.signal,
        }).catch((failure: unknown) => failure);

        expect(error).toMatchObject({ name: 'AbortError', code: 'MACHINE_RPC_ABORTED' });
        expect(readRpcRequestDisposition(error)).toBe('notSent');
        expect(boundary.socket.emitWithAck).not.toHaveBeenCalled();
        expect(boundary.socket.emit).not.toHaveBeenCalledWith(SOCKET_RPC_EVENTS.CANCEL, expect.anything());
        expect(runtimeFetchSpy).not.toHaveBeenCalled();
    });

    it('retains an issued scoped reply after sending cooperative cancellation', async () => {
        let acknowledge!: (value: unknown) => void;
        boundary.socket.emitWithAck.mockImplementation(() => new Promise(resolve => { acknowledge = resolve; }));
        const controller = new AbortController();
        const pending = machineRpcWithServerScope({ serverId, machineId: 'machine-1',
            method: RPC_METHODS.DAEMON_WORKSPACE_FILES_REPLACE_APPLY, payload: {
            rootPath: '/workspace', operation: { kind: 'replace', matcher: {
                query: 'old', replacement: 'new', matchCase: true, regex: false,
            }, files: [{ path: 'a.txt', expectedHash: 'a'.repeat(64) }, { path: 'b.txt', expectedHash: 'b'.repeat(64) }] },
        }, signal: controller.signal, waitForResultOnCancel: true });
        let resultBeforeAcknowledgement: Awaited<typeof pending> | undefined;
        void pending.then(result => { resultBeforeAcknowledgement = result; });
        await vi.waitFor(() => {
            expect(resultBeforeAcknowledgement).toBeUndefined();
            expect(boundary.socket.emitWithAck).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.CALL,
                expect.objectContaining({ waitForResultOnCancel: true }));
        });
        const request = boundary.socket.emitWithAck.mock.calls[0][1];
        if (!request || typeof request !== 'object' || !('requestId' in request)) throw new Error('Missing issued request');
        controller.abort();
        expect(boundary.socket.emit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.CANCEL, { requestId: request.requestId });
        const result = { ok: true, results: [{ path: 'a.txt', status: 'replaced', hash: 'c'.repeat(64), matchCount: 1,
            edits: [{ startUtf16: 0, deleteLength: 3, insertText: 'new', originalText: 'old' }] }], cancelled: ['b.txt'] };
        acknowledge({ ok: true, result });
        await expect(pending).resolves.toEqual(result);
    });

    it.each(['unsent', 'uncertain', 'incapable'] as const)('handles a first language server open that is %s', async (firstOpen) => {
        const { createCodeIntelligenceDocument } = await import('@/sync/domains/workspaces/languageIntelligence/codeIntelligenceDocument');
        const { machineLanguageIntelligenceSync, machineLanguageIntelligenceQuery, machineLanguageIntelligenceWatch } =
            await import('@/sync/ops/machineLanguageIntelligence');
        const machineId = 'machine-1';
        const scope = { serverId, accountId: 'signal-account' };
        const position = { line: 0, character: 0 };
        const signal = new AbortController().signal;
        const opens = vi.fn();
        const hover = { status: 'ok', kind: 'hover', sections: [{ serverId: 'ts', label: 'TS', markdown: 'number' }] };
        let recovering = false;
        credentials.available = firstOpen !== 'unsent';
        boundary.socket.emitWithAck.mockImplementation(async (event, request) => {
            if (event !== SOCKET_RPC_EVENTS.CALL || !request || typeof request !== 'object' || !('method' in request)) {
                throw new Error('Unexpected socket request');
            }
            if (request.method === `${machineId}:${RPC_METHODS.DAEMON_LSP_WATCH}`) return new Promise(() => {});
            if (request.method === `${machineId}:${RPC_METHODS.DAEMON_LSP_QUERY}`) return { ok: true, result: hover };
            const sync = request.method === `${machineId}:${RPC_METHODS.DAEMON_LSP_SYNC}` && 'params' in request
                ? DaemonLspSyncRequestSchema.parse(request.params)
                : null;
            if (sync?.op.op === 'open') {
                opens(sync);
                if (!recovering && firstOpen === 'uncertain') throw new Error('Acknowledgement lost');
                if (!recovering && firstOpen === 'incapable') return { ok: true, result: { status: 'unavailable', reason: 'no_capable_server' } };
                return { ok: true, result: { status: 'ok', generation: 'g1', version: 1, servers: [] } };
            }
            return { ok: true, result: { status: 'ok', generation: 'g1', servers: [] } };
        });
        const document = createCodeIntelligenceDocument({
            rootPath: '/workspace', path: 'a.ts', languageId: 'typescript',
            getText: () => 'const n = 1;', getUnsaved: () => false, isCurrent: () => true,
            onSync() {}, onWatch() {}, onUnavailable() {},
            port: {
                sync: (request, requestSignal) => machineLanguageIntelligenceSync(machineId, request, { ...scope, signal: requestSignal }),
                query: (request, requestSignal) => machineLanguageIntelligenceQuery(machineId, request, { ...scope, signal: requestSignal }),
                watch: (request, requestSignal) => machineLanguageIntelligenceWatch(machineId, request, { ...scope, signal: requestSignal }),
                restart: async () => ({ status: 'unavailable', reason: 'session_unavailable' }),
            },
        });
        try {
            const first = await document.query('hover', position, signal);
            expect(first).toMatchObject({ status: 'unavailable' });
            if (firstOpen === 'incapable') expect(first).toEqual({ status: 'unavailable', reason: 'no_capable_server' });
            expect(opens).toHaveBeenCalledTimes(firstOpen === 'unsent' ? 0 : 1);
            credentials.available = true;
            recovering = true;
            if (firstOpen === 'unsent') {
                await document.synchronize();
                expect(opens).not.toHaveBeenCalled();
                await expect(document.query('hover', position, signal)).resolves.toEqual(hover);
            } else {
                await expect(document.query('hover', position, signal)).resolves.toEqual(first);
            }
            if (firstOpen === 'uncertain') expect(first).toHaveProperty('requestDisposition', 'outcomeUnknown');
            expect(opens).toHaveBeenCalledTimes(1);
        } finally {
            document.dispose();
        }
    });

    it('resolves normally when no signal is provided', async () => {
        boundary.socket.emitWithAck.mockResolvedValue({ ok: true, result: { ok: true } });
        await expect(machineRpcWithServerScope({
            serverId,
            machineId: 'machine-1',
            method: 'method-test',
            payload: { value: 1 },
        })).resolves.toEqual({ ok: true });
    });
});
