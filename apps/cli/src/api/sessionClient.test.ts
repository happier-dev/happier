import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ReadinessProbeResult } from '@happier-dev/connection-supervisor';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1, SessionTranscriptObservationV1Schema } from '@happier-dev/protocol';
import { ApiSessionClient } from './session/sessionClient';
import type { RawJSONLines } from '@/backends/claude/types';
import { buildClaudeJsonlLocalId } from '@/backends/claude/utils/claudeJsonlMessageKey';
import { decodeBase64, decrypt, encodeBase64, encrypt } from './encryption';
import { __resetToolTraceForTests } from '@/agent/tools/trace/toolTrace';
import {
    bindApiSessionSocketPairMock,
    createApiSessionSocketStub,
    flushApiSessionClientMessageCommitQueue,
    resolveApiSessionSocketDefaultAck,
    resolveApiSessionTranscriptObservationAck,
} from '@/testkit/backends/apiSessionSocketHarness';
import { createMockSession, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { HttpStatusError } from './client/httpStatusError';

const HISTORICAL_CATCH_UP_AGE_MS = 60_000;

function historicalCatchUpCreatedAt(): number {
    return Date.now() - HISTORICAL_CATCH_UP_AGE_MS;
}

// Use vi.hoisted to ensure mock function is available when vi.mock factory runs
const { mockIo } = vi.hoisted(() => ({
    mockIo: vi.fn(),
}));
const { mockFetchSessionSystemRecordHttp, mockUpsertSessionSystemRecordHttp } = vi.hoisted(() => ({
    mockFetchSessionSystemRecordHttp: vi.fn(),
    mockUpsertSessionSystemRecordHttp: vi.fn(),
}));

let mockSocket: any;
let mockUserSocket: any;

vi.mock('socket.io-client', () => ({
    io: mockIo
}));

vi.mock('@/session/transport/http/sessionSystemRecordsHttp', () => ({
    fetchSessionSystemRecord: (...args: unknown[]) => mockFetchSessionSystemRecordHttp(...args),
    upsertSessionSystemRecord: (...args: unknown[]) => mockUpsertSessionSystemRecordHttp(...args),
}));

vi.mock('./session/connection/createSessionSocketTransport', () => ({
    createSessionSocketTransport: () => ({
        socket: mockSocket,
        transport: {
            connect: async () => {},
            disconnect: async () => {
                mockSocket.disconnect();
            },
            destroy: async () => {
                mockSocket.removeAllListeners();
            },
            isConnected: () => true,
            onConnected: () => () => {},
            onDisconnected: () => () => {},
            onError: () => () => {},
        },
    }),
}));

vi.mock('@happier-dev/connection-supervisor', () => ({
    DEFAULT_MANAGED_CONNECTION_POLICY: {},
    createManagedConnectionSupervisor: (params: {
        createTransport: () => unknown;
        onStateChange?: (state: { phase: string }) => Promise<void> | void;
        onConnected?: () => Promise<void> | void;
        onDisconnected?: () => Promise<void> | void;
        onAuthFailed?: () => Promise<void> | void;
    }) => {
        let transport: {
            disconnect?: () => Promise<void> | void;
            destroy?: () => Promise<void> | void;
        } | null = null;

        return {
            getState: () => ({
                phase: 'online',
                reason: null,
                attempt: 0,
                nextRetryAt: null,
                lastConnectedAt: Date.now(),
                lastDisconnectedAt: null,
                lastErrorMessage: null,
            }),
            reportProbeResult: vi.fn(),
            start: async () => {
                params.onStateChange?.({ phase: 'connecting' });
                transport = params.createTransport() as typeof transport;
                params.onStateChange?.({ phase: 'online' });
                await params.onConnected?.();
            },
            stop: async () => {
                await transport?.disconnect?.();
                await transport?.destroy?.();
                params.onStateChange?.({ phase: 'offline' });
            },
        };
    },
}));

function createMockSocket() {
    return createApiSessionSocketStub() as any;
}

function createConfiguredSocket(
    options: Parameters<typeof createApiSessionSocketStub>[0] = {},
): any {
    return createApiSessionSocketStub(options) as any;
}

function replaceSocketPair(params: {
    sessionSocket?: any;
    userSocket?: any;
    fallbackSocket?: any;
} = {}): void {
    mockSocket = params.sessionSocket ?? createMockSocket();
    mockUserSocket = params.userSocket ?? createMockSocket();

    bindApiSessionSocketPairMock(mockIo, {
        sessionSocket: mockSocket,
        userSocket: mockUserSocket,
        fallbackSocket: params.fallbackSocket ?? mockSocket,
    });
}

function configureCommittedMessageAck(socket: any, result: {
    ok: boolean;
    id: string;
    seq: number;
    localId?: string;
    didWrite?: boolean;
}) {
    socket.connected = true;
    socket.timeout = vi.fn().mockReturnThis();
    socket.emitWithAck = vi.fn().mockResolvedValue(result);
}

function connectSessionSocket(socket: any = mockSocket): any {
    socket.connected = true;
    return socket;
}

function expectSocketHandler(
    socket: any,
    event: string,
): (...args: unknown[]) => void {
    const handler =
        typeof socket.getHandler === 'function'
            ? socket.getHandler(event)
            : socket.on?.mock?.calls?.find((call: any[]) => call[0] === event)?.[1];
    expect(typeof handler).toBe('function');
    return handler;
}

function expectLastSocketHandler(
    socket: any,
    event: string,
): (...args: unknown[]) => void {
    const handlers =
        typeof socket.getHandlers === 'function'
            ? socket.getHandlers(event)
            : socket.on?.mock?.calls
                  ?.filter((call: any[]) => call[0] === event)
                  .map((call: any[]) => call[1]);
    const handler = handlers?.[handlers.length - 1];
    expect(typeof handler).toBe('function');
    return handler;
}

async function flushClientQueue(client: ApiSessionClient): Promise<void> {
    await flushApiSessionClientMessageCommitQueue(client as any);
}

function getSocketMessageEmitCalls(socket: any): any[][] {
    return socket.emit.mock.calls.filter((call: any[]) => call[0] === 'message');
}

function getSocketMessageAckCalls(socket: any): any[][] {
    return socket.emitWithAck.mock.calls.filter((call: any[]) => call[0] === 'message');
}

function getSocketEventCalls(socket: any, event: string): any[][] {
    return socket.emit.mock.calls.filter((call: any[]) => call[0] === event);
}

function getSocketVolatileEventCalls(socket: any, event: string): any[][] {
    return socket.volatile?.emit?.mock?.calls?.filter((call: any[]) => call[0] === event) ?? [];
}

function getCommittedMessagePayloads(socket: any): any[] {
    return [
        ...getSocketMessageAckCalls(socket).map(([, payload]) => payload),
        ...getSocketMessageEmitCalls(socket).map(([, payload]) => payload),
    ];
}

function getLastCommittedMessagePayload(socket: any = mockSocket): any {
    return getCommittedMessagePayloads(socket).at(-1);
}

function decryptOutboundMessagePayload(
    session: any,
    payload: { message: string | { c?: string; t?: string; v?: unknown } },
): any {
    if (
        payload.message
        && typeof payload.message === 'object'
        && payload.message.t === 'plain'
    ) {
        return payload.message.v;
    }

    const encryptedMessage =
        typeof payload.message === 'string' ? payload.message : payload.message?.c;
    expect(typeof encryptedMessage).toBe('string');
    return decrypt(
        session.encryptionKey,
        session.encryptionVariant,
        decodeBase64(encryptedMessage as string),
    ) as any;
}

function getDecryptedOutboundMessages(
    session: any,
    socket: any = mockSocket,
): any[] {
    return getCommittedMessagePayloads(socket).map((payload) =>
        decryptOutboundMessagePayload(session, payload),
    );
}

function getLastDecryptedOutboundMessage(
    session: any,
    socket: any = mockSocket,
): any {
    const messages = getDecryptedOutboundMessages(session, socket);
    return messages.at(-1);
}

function encryptSessionValue(session: any, value: unknown): string {
    return encodeBase64(
        encrypt(session.encryptionKey, session.encryptionVariant, value),
    );
}

function buildEncryptedSessionContent(session: any, value: unknown): {
    t: 'encrypted';
    c: string;
} {
    return {
        t: 'encrypted',
        c: encryptSessionValue(session, value),
    };
}

function buildEncryptedTranscriptMessage(params: {
    session: any;
    plaintext: unknown;
    createdAt: number;
    id?: string;
    localId?: string;
    seq?: number;
}): any {
    return {
        id: params.id,
        seq: params.seq,
        ...(params.localId ? { localId: params.localId } : {}),
        content: buildEncryptedSessionContent(params.session, params.plaintext),
        createdAt: params.createdAt,
    };
}

function buildMessagesListResponse(messages: any[], status = 200): {
    status: number;
    data: {
        messages: any[];
        nextAfterSeq: null;
    };
} {
    return {
        status,
        data: {
            messages,
            nextAfterSeq: null,
        },
    };
}

async function waitForNextTick(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0));
}

function getSessionMessagesGetCalls(getSpy: ReturnType<typeof vi.spyOn>, sessionId: string): any[][] {
    return getSpy.mock.calls.filter(([url]) =>
        typeof url === 'string' && url.includes(`/v1/sessions/${sessionId}/messages`),
    );
}

function removeStartedByArgvFlag(): void {
    process.argv = process.argv.filter((arg) => arg !== '--started-by');
}

function startMetadataWait(
    client: ApiSessionClient,
    signal?: AbortSignal,
): Promise<boolean> {
    return client.waitForMetadataUpdate(signal);
}

function emitMetadataWakeUpdate(params: {
    session: any;
    path: string;
    socket?: any;
    updateId?: string;
    seq?: number;
    version?: number;
    idField?: 'id' | 'sid';
}): void {
    emitEncryptedSessionMetadataUpdate(params.socket ?? mockSocket, {
        session: params.session,
        updateId: params.updateId ?? 'update-metadata',
        seq: params.seq ?? 1,
        metadata: { ...params.session.metadata, path: params.path },
        version: params.version ?? 1,
        idField: params.idField,
    });
}

function triggerLastUserSocketLifecycleEvent(
    event: 'connect' | 'disconnect',
): void {
    const handler = expectLastSocketHandler(mockUserSocket, event);
    handler();
}

function stubMetadataSnapshotWake(
    client: ApiSessionClient,
    params: {
        path?: string;
        metadataVersion?: number;
        agentStateVersion?: number;
        waitForTick?: boolean;
    } = {},
): ReturnType<typeof vi.fn> {
    const syncSpy = vi.fn(async () => {
        if (params.waitForTick) {
            await waitForNextTick();
        }
        if (params.path !== undefined) {
            (client as any).metadata = { ...(client as any).metadata, path: params.path };
        }
        (client as any).metadataVersion = params.metadataVersion ?? 1;
        (client as any).agentStateVersion = params.agentStateVersion ?? 1;
        client.emit('metadata-updated');
    });
    (client as any).syncSessionSnapshotFromServer = syncSpy;
    return syncSpy;
}

function buildServerSessionSnapshotResponse(params: {
    session: any;
    metadataVersion: number;
    metadata: string;
    active?: boolean;
}): {
    status: number;
    data: {
        session: Record<string, unknown>;
    };
} {
    return {
        status: 200,
        data: {
            session: createSessionRecordFixture({
                ...params.session,
                id: params.session.id,
                active: params.active ?? true,
                metadataVersion: params.metadataVersion,
                metadata: params.metadata,
            }),
        },
    };
}

function buildEncryptedSessionMessageUpdate(params: {
    session: any;
    updateId: string;
    seq: number;
    messageId: string;
    plaintext: unknown;
    localId?: string;
    createdAt?: number;
    sid?: string;
}): any {
    const session = params.session;
    const encrypted = encryptSessionValue(session, params.plaintext);

    return {
        id: params.updateId,
        seq: params.seq,
        createdAt: params.createdAt ?? Date.now(),
        body: {
            t: 'new-message',
            sid: params.sid ?? session.id,
            message: {
                id: params.messageId,
                seq: params.seq,
                ...(params.localId ? { localId: params.localId } : {}),
                content: { t: 'encrypted', c: encrypted },
            },
        },
    };
}

function emitEncryptedSessionMessageUpdate(
    socket: any,
    params: Parameters<typeof buildEncryptedSessionMessageUpdate>[0],
): void {
    const updateHandler = expectSocketHandler(socket, 'update');
    updateHandler(buildEncryptedSessionMessageUpdate(params) as any);
}

function buildEncryptedSessionMetadataUpdate(params: {
    session: any;
    updateId: string;
    seq: number;
    metadata: unknown;
    version: number;
    createdAt?: number;
    idField?: 'id' | 'sid';
}): any {
    const session = params.session;
    const encrypted = encryptSessionValue(session, params.metadata);
    const sessionField = params.idField ?? 'sid';

    return {
        id: params.updateId,
        seq: params.seq,
        createdAt: params.createdAt ?? Date.now(),
        body: {
            t: 'update-session',
            [sessionField]: session.id,
            metadata: {
                version: params.version,
                value: encrypted,
            },
        },
    };
}

function emitEncryptedSessionMetadataUpdate(
    socket: any,
    params: Parameters<typeof buildEncryptedSessionMetadataUpdate>[0],
): void {
    const updateHandler = expectSocketHandler(socket, 'update');
    updateHandler(buildEncryptedSessionMetadataUpdate(params) as any);
}

describe('ApiSessionClient connection handling', () => {
    let mockSession: any;
    let envScope: ReturnType<typeof createEnvKeyScope>;
    let originalArgv: string[];
    const createdClients: ApiSessionClient[] = [];
    const createClient = (token: string, session: any): ApiSessionClient => {
        const client = new ApiSessionClient(token, session);
        createdClients.push(client);
        return client;
    };
    const overrideSessionSupervisor = (client: ApiSessionClient, reportProbeResult: ReturnType<typeof vi.fn>): void => {
        Object.defineProperty(client, 'sessionConnectionSupervisor', {
            configurable: true,
            value: {
                stop: vi.fn(async () => {}),
                getState: () => ({
                    phase: 'online',
                    reason: null,
                    attempt: 0,
                    nextRetryAt: null,
                    lastConnectedAt: Date.now(),
                    lastDisconnectedAt: null,
                    lastErrorMessage: null,
                }),
                captureProbeReportScope: () => ({ generation: 1 }),
                reportProbeResult,
            },
        });
    };

    beforeEach(() => {
        envScope = createEnvKeyScope([
            'HAPPIER_STACK_TOOL_TRACE',
            'HAPPIER_STACK_TOOL_TRACE_FILE',
            'HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED',
        ]);
        originalArgv = [...process.argv];
        vi.spyOn(console, 'log').mockImplementation(() => {});
        mockFetchSessionSystemRecordHttp.mockReset();
        mockUpsertSessionSystemRecordHttp.mockReset();

        replaceSocketPair();

        mockSession = createMockSession({
            metadata: {
                path: '/tmp',
                host: 'localhost',
                homeDir: '/home/user',
                happyHomeDir: '/home/user/.happy',
                happyLibDir: '/home/user/.happy/lib',
                happyToolsDir: '/home/user/.happy/tools',
            },
        });
    });

    afterEach(async () => {
        for (const client of createdClients.splice(0)) {
            if ((client as any).closed) {
                continue;
            }
            try {
                await client.close();
            } catch {
                // ignore
            }
        }

        process.argv = originalArgv;
        envScope.restore();
        __resetToolTraceForTests();
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('clears accountIdPromise on failure so later calls can retry', async () => {
        const axiosMod = await import('axios');
        const axios = axiosMod.default as any;

        const getSpy = vi
            .spyOn(axios, 'get')
            .mockRejectedValueOnce(new Error('temporary failure'))
            .mockResolvedValueOnce({ data: { id: 'acc-1' } });

        const client = createClient('token', mockSession);

        const first = await (client as any).getAccountId();
        expect(first).toBeNull();

        const second = await (client as any).getAccountId();
        expect(second).toBe('acc-1');

        expect(getSpy).toHaveBeenCalledTimes(2);
    });

    it('exposes last observed transcript seq for fork/resume heuristics', () => {
        const client = createClient('token', mockSession);
        expect(client.getLastObservedMessageSeq()).toBe(0);
    });

    it('upserts session system records through the canonical HTTP helper', async () => {
        const client = createClient('token', mockSession);
        connectSessionSocket();
        mockUpsertSessionSystemRecordHttp.mockResolvedValueOnce({
            id: 'record-1',
            sessionId: mockSession.id,
            namespace: 'activity',
            kind: 'workflow_run.v1',
            localId: 'activity:workflow_run:v1:run-1',
            content: { t: 'plain', v: { v: 1 } },
            createdAt: '2026-06-30T00:00:00.000Z',
            updatedAt: '2026-06-30T00:00:00.000Z',
        });

        await client.upsertSessionSystemRecord({
            namespace: 'activity',
            kind: 'workflow_run.v1',
            localId: 'activity:workflow_run:v1:run-1',
            content: { t: 'plain', v: { v: 1 } },
        });

        expect(mockUpsertSessionSystemRecordHttp).toHaveBeenCalledWith({
            token: 'token',
            sessionId: mockSession.id,
            namespace: 'activity',
            kind: 'workflow_run.v1',
            localId: 'activity:workflow_run:v1:run-1',
            content: { t: 'plain', v: { v: 1 } },
        });
        expect(mockSocket.emitWithAck).not.toHaveBeenCalledWith('upsert-system-record', expect.anything());
    });

    it('fetches session system records through the canonical HTTP helper', async () => {
        const client = createClient('token', mockSession);
        const record = {
            id: 'record-1',
            sessionId: mockSession.id,
            namespace: 'activity',
            kind: 'workflow_run.v1',
            localId: 'activity:workflow_run:v1:run-1',
            content: { t: 'plain', v: { v: 1 } },
            createdAt: '2026-06-30T00:00:00.000Z',
            updatedAt: '2026-06-30T00:00:00.000Z',
        };
        mockFetchSessionSystemRecordHttp.mockResolvedValueOnce(record);

        await expect(client.fetchSessionSystemRecord({
            namespace: 'activity',
            localId: 'activity:workflow_run:v1:run-1',
        })).resolves.toBe(record);

        expect(mockFetchSessionSystemRecordHttp).toHaveBeenCalledWith({
            token: 'token',
            sessionId: mockSession.id,
            namespace: 'activity',
            localId: 'activity:workflow_run:v1:run-1',
        });
    });

    it('exposes the current stored-content encryption context for session-owned records', () => {
        const client = createClient('token', mockSession);

        expect(client.getStoredContentEncryptionContext()).toEqual({
            mode: 'e2ee',
            ctx: {
                encryptionKey: mockSession.encryptionKey,
                encryptionVariant: mockSession.encryptionVariant,
            },
        });
    });

    it('keeps execution.run.send RPC registered even when execution.runs is disabled', async () => {
        envScope.patch({ HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED: '0' });

        const client = createClient('token', mockSession);

        expect(client.rpcHandlerManager.hasHandler('execution.run.send')).toBe(true);

        const result = await client.rpcHandlerManager.invokeLocal('execution.run.send', {
            runId: 'run-1',
            message: 'hello',
        });
        expect(result).toMatchObject({ ok: false, errorCode: 'execution_run_not_allowed' });
    });

    it('filters historical catch-up user messages from delivery for terminal-started sessions', async () => {
        const axiosMod = await import('axios');
        const axios = axiosMod.default as any;
        const plaintext = {
            role: 'user',
            content: { type: 'text', text: 'historical prompt' },
            meta: { source: 'ui', sentFrom: 'web' },
        };
        const getSpy = vi.spyOn(axios, 'get').mockResolvedValue(
            buildMessagesListResponse([
                buildEncryptedTranscriptMessage({
                    session: mockSession,
                    plaintext,
                    id: 'm-old-1',
                    seq: 1,
                    createdAt:
                        historicalCatchUpCreatedAt(),
                }),
            ]),
        );

        removeStartedByArgvFlag();
        mockSession.metadata.startedBy = undefined;
        mockSession.metadata.startedFromDaemon = undefined;

        const client = createClient('token', mockSession);
        const onUserMessage = vi.fn();
        client.onUserMessage(onUserMessage);

        await waitForNextTick();
        expect(getSessionMessagesGetCalls(getSpy, mockSession.id).length).toBeGreaterThanOrEqual(1);
        expect(onUserMessage).not.toHaveBeenCalled();
    });

    it('filters historical catch-up user messages from delivery for daemon-started sessions', async () => {
        const axiosMod = await import('axios');
        const axios = axiosMod.default as any;
        const plaintext = {
            role: 'user',
            content: { type: 'text', text: 'historical daemon prompt' },
            meta: { source: 'ui', sentFrom: 'web' },
        };
        const getSpy = vi.spyOn(axios, 'get').mockResolvedValue(
            buildMessagesListResponse([
                buildEncryptedTranscriptMessage({
                    session: mockSession,
                    plaintext,
                    id: 'm-daemon-old-1',
                    seq: 1,
                    createdAt:
                        historicalCatchUpCreatedAt(),
                }),
            ]),
        );

        mockSession.metadata.startedBy = 'daemon';

        const client = createClient('token', mockSession);
        const onUserMessage = vi.fn();
        client.onUserMessage(onUserMessage);

        await waitForNextTick();
        expect(getSessionMessagesGetCalls(getSpy, mockSession.id).length).toBeGreaterThanOrEqual(1);
        expect(onUserMessage).not.toHaveBeenCalled();
    });

    it('projects first-wake catch-up user messages as transcript observations', async () => {
        const axiosMod = await import('axios');
        const axios = axiosMod.default as any;
        const plaintext = {
            role: 'user',
            content: { type: 'text', text: 'wake prompt committed before runner attach' },
            meta: { source: 'ui', sentFrom: 'web' },
        };
        const getSpy = vi.spyOn(axios, 'get').mockResolvedValue(
            buildMessagesListResponse([
                buildEncryptedTranscriptMessage({
                    session: mockSession,
                    plaintext,
                    id: 'm-first-wake-prompt',
                    seq: 1,
                    createdAt:
                        historicalCatchUpCreatedAt(),
                }),
            ]),
        );

        mockSession.seq = 0;
        mockSession.initialTranscriptAfterSeq = 0;
        mockSession.metadata.startedBy = 'daemon';

        const client = createClient('token', mockSession);
        const onUserMessage = vi.fn();
        const onObservedUserMessage = vi.fn();
        client.onUserMessage(onUserMessage);
        client.on('user-message', onObservedUserMessage);

        await waitForNextTick();
        expect(getSessionMessagesGetCalls(getSpy, mockSession.id).length).toBeGreaterThanOrEqual(1);
        expect(onUserMessage).not.toHaveBeenCalled();
        expect(onObservedUserMessage).toHaveBeenCalledWith(
            expect.objectContaining({
                role: 'user',
                content: { type: 'text', text: 'wake prompt committed before runner attach' },
            }),
        );
    });

    it('projects post-attach catch-up user messages without bypassing Queue materialization', async () => {
        const axiosMod = await import('axios');
        const axios = axiosMod.default as any;
        const plaintext = {
            role: 'user',
            content: { type: 'text', text: 'spawned session follow-up prompt' },
            localId: 'first-turn-local',
            meta: { source: 'ui', sentFrom: 'web' },
        };
        const getSpy = vi.spyOn(axios, 'get').mockImplementation(async () =>
            buildMessagesListResponse([
                buildEncryptedTranscriptMessage({
                    session: mockSession,
                    plaintext,
                    id: 'm-spawned-follow-up-1',
                    seq: 1,
                    localId: 'first-turn-local',
                    createdAt: Date.now() + 10,
                }),
            ]),
        );

        mockSession.seq = 0;
        mockSession.metadata.startedBy = 'daemon';

        const client = createClient('token', mockSession);
        const onUserMessage = vi.fn();
        const onObservedUserMessage = vi.fn();
        client.onUserMessage(onUserMessage);
        client.on('user-message', onObservedUserMessage);

        await waitForNextTick();
        expect(getSessionMessagesGetCalls(getSpy, mockSession.id).length).toBeGreaterThanOrEqual(1);
        expect(onUserMessage).not.toHaveBeenCalled();
        expect(onObservedUserMessage).toHaveBeenCalledWith(
            expect.objectContaining({
                role: 'user',
                content: { type: 'text', text: 'spawned session follow-up prompt' },
                localId: 'first-turn-local',
            }),
        );
    });

    it('does not let stale catch-up rows authorize later stale rows for provider delivery', async () => {
        const axiosMod = await import('axios');
        const axios = axiosMod.default as any;        const createdAt = historicalCatchUpCreatedAt();

        const firstStalePrompt = {
            role: 'user',
            content: { type: 'text', text: 'stale prompt one' },
            meta: { source: 'ui', sentFrom: 'web' },
        };
        const secondStalePrompt = {
            role: 'user',
            content: { type: 'text', text: 'stale prompt two' },
            meta: { source: 'ui', sentFrom: 'web' },
        };
        const getSpy = vi.spyOn(axios, 'get').mockResolvedValue(
            buildMessagesListResponse([
                buildEncryptedTranscriptMessage({
                    session: mockSession,
                    plaintext: firstStalePrompt,
                    id: 'm-stale-1',
                    seq: 1,
                    createdAt,
                }),
                buildEncryptedTranscriptMessage({
                    session: mockSession,
                    plaintext: secondStalePrompt,
                    id: 'm-stale-2',
                    seq: 2,
                    createdAt,
                }),
            ]),
        );

        mockSession.metadata.startedBy = 'daemon';

        const client = createClient('token', mockSession);
        const onUserMessage = vi.fn();
        client.onUserMessage(onUserMessage);

        await waitForNextTick();
        expect(getSessionMessagesGetCalls(getSpy, mockSession.id).length).toBeGreaterThanOrEqual(1);
        expect(onUserMessage).not.toHaveBeenCalled();
    });

    it('filters zero-boundary catch-up user messages with missing or invalid timestamps', async () => {
        const axiosMod = await import('axios');
        const axios = axiosMod.default as any;

        const plaintext = {
            role: 'user',
            content: { type: 'text', text: 'malformed timestamp prompt' },
            meta: { source: 'ui', sentFrom: 'web' },
        };
        const getSpy = vi.spyOn(axios, 'get').mockResolvedValue(
            buildMessagesListResponse([
                {
                    id: 'm-missing-created-at',
                    seq: 1,
                    content: buildEncryptedSessionContent(mockSession, plaintext),
                },
                {
                    id: 'm-invalid-created-at',
                    seq: 2,
                    content: buildEncryptedSessionContent(mockSession, plaintext),
                    createdAt: 'not-a-timestamp',
                },
            ]),
        );

        mockSession.metadata.startedBy = 'daemon';

        const client = createClient('token', mockSession);
        const onUserMessage = vi.fn();
        client.onUserMessage(onUserMessage);

        await waitForNextTick();
        expect(getSessionMessagesGetCalls(getSpy, mockSession.id).length).toBeGreaterThanOrEqual(1);
        expect(onUserMessage).not.toHaveBeenCalled();
    });

    it('uses the session-carried startup catch-up authorization contract', async () => {
        const axiosMod = await import('axios');
        const axios = axiosMod.default as any;
        const getSpy = vi.spyOn(axios, 'get').mockResolvedValue(
            buildMessagesListResponse([
                buildEncryptedTranscriptMessage({
                    session: mockSession,
                    plaintext: {
                        role: 'user',
                        content: { type: 'text', text: 'server authorized startup catch-up' },
                        meta: { source: 'ui', sentFrom: 'web' },
                    },
                    id: 'm-server-authorized-startup-catchup',
                    seq: 1,
                    createdAt: historicalCatchUpCreatedAt(),
                }),
            ]),
        );

        mockSession.seq = 0;
        mockSession.initialTranscriptAfterSeq = 0;
        mockSession.metadata.startedBy = 'daemon';

        const client = createClient('token', mockSession);
        client.onUserMessage(vi.fn());

        await waitForNextTick();
        expect(getSessionMessagesGetCalls(getSpy, mockSession.id)[0]?.[1]?.params).toEqual(
            expect.objectContaining({ afterSeq: 0 }),
        );
    });

    it('suppresses exact daemon-initial-prompt catch-up messages for daemon-started respawns', async () => {
        const axiosMod = await import('axios');
        const axios = axiosMod.default as any;        const localId = `daemon-initial-prompt:${mockSession.id}`;

        const plaintext = {
            role: 'user',
            content: { type: 'text', text: 'recover daemon prompt after respawn' },
            meta: { source: 'daemon-initial-prompt', sentFrom: 'cli' },
        };
        const getSpy = vi.spyOn(axios, 'get').mockResolvedValue(
            buildMessagesListResponse([
                buildEncryptedTranscriptMessage({
                    session: mockSession,
                    plaintext,
                    id: 'm-daemon-initial-prompt-old-1',
                    seq: 1,
                    localId,
                    createdAt:
                        historicalCatchUpCreatedAt(),
                }),
            ]),
        );

        mockSession.metadata.startedBy = 'daemon';

        const client = createClient('token', mockSession);
        const onUserMessage = vi.fn();
        client.onUserMessage(onUserMessage);

        await waitForNextTick();
        expect(getSessionMessagesGetCalls(getSpy, mockSession.id).length).toBeGreaterThanOrEqual(1);
        expect(onUserMessage).not.toHaveBeenCalled();
    });

    it('rejects daemon-initial-prompt catch-up messages without the deterministic localId', async () => {
        const axiosMod = await import('axios');
        const axios = axiosMod.default as any;

        const plaintext = {
            role: 'user',
            content: { type: 'text', text: 'spoofed daemon prompt' },
            meta: { source: 'daemon-initial-prompt', sentFrom: 'cli' },
        };
        const getSpy = vi.spyOn(axios, 'get').mockResolvedValue(
            buildMessagesListResponse([
                buildEncryptedTranscriptMessage({
                    session: mockSession,
                    plaintext,
                    id: 'm-daemon-initial-prompt-wrong-local-id',
                    seq: 1,
                    localId: 'daemon-initial-prompt:another-session',
                    createdAt: Date.now(),
                }),
                buildEncryptedTranscriptMessage({
                    session: mockSession,
                    plaintext,
                    id: 'm-daemon-initial-prompt-missing-local-id',
                    seq: 2,
                    createdAt: Date.now(),
                }),
            ]),
        );

        mockSession.metadata.startedBy = 'daemon';

        const client = createClient('token', mockSession);
        const onUserMessage = vi.fn();
        client.onUserMessage(onUserMessage);

        await waitForNextTick();
        expect(getSessionMessagesGetCalls(getSpy, mockSession.id).length).toBeGreaterThanOrEqual(1);
        expect(onUserMessage).not.toHaveBeenCalled();
    });

    it('suppresses recent zero-boundary catch-up user messages for terminal-started sessions without an explicit cursor', async () => {
        const axiosMod = await import('axios');
        const axios = axiosMod.default as any;

        const plaintext = {
            role: 'user',
            content: { type: 'text', text: 'recent prompt' },
            meta: { source: 'ui', sentFrom: 'web' },
        };
        const getSpy = vi.spyOn(axios, 'get').mockResolvedValue(
            buildMessagesListResponse([
                buildEncryptedTranscriptMessage({
                    session: mockSession,
                    plaintext,
                    id: 'm-new-1',
                    seq: 1,
                    createdAt: Date.now(),
                }),
            ]),
        );

        removeStartedByArgvFlag();
        mockSession.metadata.startedBy = undefined;
        mockSession.metadata.startedFromDaemon = undefined;

        const client = createClient('token', mockSession);
        const onUserMessage = vi.fn();
        client.onUserMessage(onUserMessage);

        await waitForNextTick();
        expect(getSessionMessagesGetCalls(getSpy, mockSession.id).length).toBeGreaterThanOrEqual(1);
        expect(onUserMessage).not.toHaveBeenCalled();
    });

    it('suppresses recent zero-boundary catch-up user messages for daemon-started sessions without an explicit cursor', async () => {
        const axiosMod = await import('axios');
        const axios = axiosMod.default as any;

        const plaintext = {
            role: 'user',
            content: { type: 'text', text: 'recent daemon prompt' },
            meta: { source: 'ui', sentFrom: 'web' },
        };
        const getSpy = vi.spyOn(axios, 'get').mockResolvedValue(
            buildMessagesListResponse([
                buildEncryptedTranscriptMessage({
                    session: mockSession,
                    plaintext,
                    id: 'm-daemon-new-1',
                    seq: 1,
                    createdAt: Date.now(),
                }),
            ]),
        );

        mockSession.metadata.startedBy = 'daemon';

        const client = createClient('token', mockSession);
        const onUserMessage = vi.fn();
        client.onUserMessage(onUserMessage);

        await waitForNextTick();
        expect(getSessionMessagesGetCalls(getSpy, mockSession.id).length).toBeGreaterThanOrEqual(1);
        expect(onUserMessage).not.toHaveBeenCalled();
    });

    it('projects rewound daemon startup catch-up rows as observations', async () => {
        const axiosMod = await import('axios');
        const axios = axiosMod.default as any;

        const existingSeq = 18;
        const plaintext = {
            role: 'user',
            content: { type: 'text', text: 'queued prompt after resume' },
            meta: { source: 'ui', sentFrom: 'web' },
        };

        const getSpy = vi.spyOn(axios, 'get').mockImplementation(async (...args: unknown[]) => {
            const [url, config] = args as [string, { params?: { afterSeq?: number } } | undefined];
            if (url.includes(`/v1/sessions/${mockSession.id}/messages`)) {
                expect(config?.params?.afterSeq).toBe(existingSeq - 1);
                return buildMessagesListResponse([
                    buildEncryptedTranscriptMessage({
                        session: mockSession,
                        plaintext: {
                            role: 'user',
                            content: { type: 'text', text: 'already observed prompt' },
                            meta: { source: 'ui', sentFrom: 'web' },
                        },
                        id: 'm-daemon-existing-seq',
                        seq: existingSeq,
                        createdAt: Date.now(),
                    }),
                    buildEncryptedTranscriptMessage({
                        session: mockSession,
                        plaintext,
                        id: 'm-daemon-after-seq-1',
                        seq: existingSeq + 1,
                        createdAt: Date.now(),
                    }),
                ]);
            }
            throw new Error(`Unexpected axios.get: ${url}`);
        });

        mockSession.seq = existingSeq;
        mockSession.metadata.startedBy = 'daemon';

        const client = createClient('token', mockSession);
        const onUserMessage = vi.fn();
        const onObservedUserMessage = vi.fn();
        client.onUserMessage(onUserMessage);
        client.on('user-message', onObservedUserMessage);

        await waitForNextTick();
        expect(getSessionMessagesGetCalls(getSpy, mockSession.id).length).toBeGreaterThanOrEqual(1);
        expect(onUserMessage).not.toHaveBeenCalled();
        expect(onObservedUserMessage).toHaveBeenCalledTimes(2);
        expect(onObservedUserMessage).toHaveBeenNthCalledWith(1, expect.objectContaining({
            content: { type: 'text', text: 'already observed prompt' },
        }));
        expect(onObservedUserMessage).toHaveBeenNthCalledWith(2, expect.objectContaining({
            content: { type: 'text', text: 'queued prompt after resume' },
        }));
    });

    it('runs startup transcript catch-up for daemon-started sessions', async () => {
        const axiosMod = await import('axios');
        const axios = axiosMod.default as any;

        const getSpy = vi
            .spyOn(axios, 'get')
            .mockResolvedValue(buildMessagesListResponse([]));

        mockSession.metadata.startedBy = 'daemon';

        const client = createClient('token', mockSession);
        client.onUserMessage(() => {});

        await waitForNextTick();
        expect(getSessionMessagesGetCalls(getSpy, mockSession.id).length).toBeGreaterThanOrEqual(1);
    });

    it('uses the same zero-boundary catch-up delivery rules for plaintext sessions', async () => {
        const axiosMod = await import('axios');
        const axios = axiosMod.default as any;
        const getSpy = vi.spyOn(axios, 'get').mockResolvedValue(
            buildMessagesListResponse([
                {
                    id: 'm-plain-old-1',
                    seq: 1,
                    content: {
                        t: 'plain',
                        v: {
                            role: 'user',
                            content: { type: 'text', text: 'old plaintext prompt' },
                            meta: { source: 'ui', sentFrom: 'web' },
                        },
                    },
                    createdAt: historicalCatchUpCreatedAt(),
                },
            ]),
        );

        mockSession.metadata.startedBy = 'daemon';

        const client = createClient('token', {
            ...mockSession,
            encryptionMode: 'plain' as const,
        });
        const onUserMessage = vi.fn();
        client.onUserMessage(onUserMessage);

        await waitForNextTick();
        expect(getSessionMessagesGetCalls(getSpy, mockSession.id).length).toBeGreaterThanOrEqual(1);
        expect(onUserMessage).not.toHaveBeenCalled();
    });

    it('sends plaintext session messages when session.encryptionMode is plain', async () => {
        connectSessionSocket();
        const client = createClient('fake-token', { ...mockSession, encryptionMode: 'plain' as const });

        client.sendUserTextMessage('hello');

        await flushClientQueue(client);

        expect(getLastCommittedMessagePayload(mockSocket)).toEqual(
            expect.objectContaining({
                sid: 'test-session-id',
                message: expect.objectContaining({ t: 'plain', v: expect.anything() }),
                localId: expect.any(String),
            }),
        );
    });

    it('normalizes outbound ACP tool-call names and inputs to V2 canonical keys', async () => {
        connectSessionSocket();
        const client = createClient('fake-token', mockSession);
        client.sendAgentMessage('opencode', {
            type: 'tool-call',
            callId: 'call-1',
            name: 'execute',
            input: { command: ['bash', '-lc', 'echo hi'] },
            id: 'msg-1',
        });

        await flushClientQueue(client);

        const decrypted = getLastDecryptedOutboundMessage(mockSession);

        expect(decrypted.content.type).toBe('acp');
        expect(decrypted.content.provider).toBe('opencode');
        expect(decrypted.content.data).toMatchObject({
            type: 'tool-call',
            name: 'Bash',
            input: expect.objectContaining({ command: 'echo hi' }),
        });
    });

    it('bounds unresolved ACP tool-call input caches so aborted calls cannot retain inputs forever', async () => {
        connectSessionSocket();
        const client = createClient('fake-token', mockSession);

        for (let index = 0; index < 1_050; index += 1) {
            client.sendAgentMessage('opencode', {
                type: 'tool-call',
                callId: `call-${index}`,
                name: 'execute',
                input: { command: ['bash', '-lc', `echo ${index}`], retained: 'x'.repeat(512) },
                id: `msg-${index}`,
            });
        }

        await flushClientQueue(client);

        const toolInputs = (client as any).toolCallInputByProviderAndId as Map<string, unknown>;
        const toolNames = (client as any).toolCallCanonicalNameByProviderAndId as Map<string, unknown>;
        expect(toolInputs.size).toBeLessThanOrEqual(1_000);
        expect(toolNames.size).toBeLessThanOrEqual(1_000);
        expect(toolInputs.has('opencode:call-0')).toBe(false);
        expect(toolNames.has('opencode:call-0')).toBe(false);
        expect(toolInputs.has('opencode:call-1049')).toBe(true);
        expect(toolNames.has('opencode:call-1049')).toBe(true);
    });

    it('does not emit metadata-updated after close() when a snapshot sync resolves late', async () => {
        const snapshotSync = await import('./session/snapshotSync');

        let resolveFetch!: (value: any) => void;
        const fetchPromise = new Promise<any>((resolve) => {
            resolveFetch = resolve;
        });

        const fetchSpy = vi
            .spyOn(snapshotSync, 'fetchSessionSnapshotUpdateFromServer')
            .mockReturnValue(fetchPromise as any);

        try {
            const client = createClient('fake-token', mockSession);
            const onMetadataUpdated = vi.fn();
            client.on('metadata-updated', onMetadataUpdated);

            const syncPromise = (client as any).syncSessionSnapshotFromServer({ reason: 'connect' });
            await client.close();

            resolveFetch({
                metadata: {
                    metadata: { ...mockSession.metadata, path: '/tmp/late' },
                    metadataVersion: mockSession.metadataVersion + 1,
                },
                agentState: null,
            });

            await syncPromise;
            expect(onMetadataUpdated).not.toHaveBeenCalled();
            expect(client.getMetadataSnapshot()?.path).toBe('/tmp');
        } finally {
            fetchSpy.mockRestore();
        }
    });

    it.each([401, 403] as const)('reports session snapshot refresh auth status %i to the session supervisor', async (status) => {
        const axiosMod = await import('axios');
        const axios = axiosMod.default as any;
        const reportProbeResult = vi.fn();
        const client = createClient('fake-token', mockSession);
        overrideSessionSupervisor(client, reportProbeResult);
        vi.spyOn(axios, 'get').mockResolvedValueOnce({
            status,
            data: { error: 'not-authenticated' },
        });

        await (client as any).syncSessionSnapshotFromServer({ reason: 'connect' });

        expect(reportProbeResult).toHaveBeenCalledWith({
            status: 'auth_failed',
            statusCode: status,
            errorMessage: expect.any(String),
        } satisfies ReadinessProbeResult, { generation: 1 });
    });

    it('keeps retryable session snapshot refresh failures operation-local', async () => {
        const axiosMod = await import('axios');
        const axios = axiosMod.default as any;
        const reportProbeResult = vi.fn();
        const client = createClient('fake-token', mockSession);
        overrideSessionSupervisor(client, reportProbeResult);
        vi.spyOn(axios, 'get').mockResolvedValueOnce({
            status: 503,
            data: { error: 'busy' },
        });

        await (client as any).syncSessionSnapshotFromServer({ reason: 'connect' });

        expect(reportProbeResult).not.toHaveBeenCalled();
    });

    it('ensureMetadataSnapshot waits for a decrypted snapshot when starting with metadataVersion=-1', async () => {
        const snapshotSync = await import('./session/snapshotSync');

        mockSession.metadataVersion = -1;
        mockSession.agentStateVersion = -1;
        mockSession.metadata = { ...mockSession.metadata, path: '/tmp/local' };

        let resolveFetch!: (value: any) => void;
        const fetchPromise = new Promise<any>((resolve) => {
            resolveFetch = resolve;
        });

        const fetchSpy = vi
            .spyOn(snapshotSync, 'fetchSessionSnapshotUpdateFromServer')
            .mockReturnValue(fetchPromise as any);

        try {
            const client = createClient('fake-token', mockSession);

            let completed = false;
            const p = client.ensureMetadataSnapshot({ timeoutMs: 10_000 }).then((meta) => {
                completed = true;
                return meta;
            });

            await waitForNextTick();
            expect(completed).toBe(false);

            resolveFetch({
                metadata: {
                    metadata: { ...mockSession.metadata, path: '/tmp/remote' },
                    metadataVersion: 0,
                },
                agentState: null,
            });

            const meta = await p;
            expect(meta?.path).toBe('/tmp/remote');
            expect(client.getMetadataSnapshot()?.path).toBe('/tmp/remote');
        } finally {
            fetchSpy.mockRestore();
        }
    });

    it('backfills missing Read tool-call input details from permission-request toolCall.rawInput', async () => {
        connectSessionSocket();
        const client = createClient('fake-token', mockSession);

        client.sendAgentMessage('opencode', {
            type: 'permission-request',
            permissionId: 'call-1',
            toolName: 'read',
            description: 'read',
            options: {
                toolCall: {
                    rawInput: { filepath: '/etc/hosts' },
                },
            },
        });

        client.sendAgentMessage('opencode', {
            type: 'tool-call',
            callId: 'call-1',
            name: 'read',
            input: {
                locations: [],
                description: 'read',
                _acp: { kind: 'read', title: 'read', rawInput: {} },
            },
            id: 'msg-1',
        });

        await flushClientQueue(client);

        const decryptedToolCall = getDecryptedOutboundMessages(mockSession)
            .find((msg: any) => msg?.content?.type === 'acp' && msg?.content?.data?.type === 'tool-call');

        expect(decryptedToolCall).toBeTruthy();
        expect(decryptedToolCall.content.data).toMatchObject({
            type: 'tool-call',
            name: 'Read',
            input: expect.objectContaining({ file_path: '/etc/hosts' }),
        });
    });

    it('includes server-createdAt on observed user transcript messages', () => {
        const client = createClient('fake-token', mockSession);

        const received: any[] = [];
        client.on('user-message', (msg: any) => received.push(msg));

        const plaintext = {
            role: 'user',
            content: { type: 'text', text: 'hello' },
            meta: { source: 'ui', sentFrom: 'e2e', permissionMode: 'read-only' },
        };

        const update = buildEncryptedSessionMessageUpdate({
            session: mockSession,
            updateId: 'u-1',
            seq: 1,
            messageId: 'm-1',
            plaintext,
            createdAt: 1234,
        });

        (client as any).handleUpdate(update, { source: 'session-scoped' });

        expect(received.length).toBe(1);
        expect(received[0]).toMatchObject({
            role: 'user',
            content: { type: 'text', text: 'hello' },
            meta: { permissionMode: 'read-only' },
            createdAt: 1234,
        });
    });

    it('bounds received message ids used for socket dedupe', () => {
        const client = createClient('fake-token', mockSession);

        for (let index = 0; index < 1_050; index += 1) {
            emitEncryptedSessionMessageUpdate(mockSocket, {
                session: mockSession,
                updateId: `u-${index}`,
                seq: index + 1,
                messageId: `message-${index}`,
                plaintext: {
                    role: 'agent',
                    content: { type: 'text', text: `agent ${index}` },
                    meta: { source: 'cli' },
                },
            });
        }

        const receivedMessageIds = (client as any).receivedMessageIds as { has(value: string): boolean; size: number };
        expect(receivedMessageIds.size).toBeLessThanOrEqual(1_000);
        expect(receivedMessageIds.has('message-0')).toBe(false);
        expect(receivedMessageIds.has('message-1049')).toBe(true);
    });

    it('observes plaintext new-message updates without decrypting', () => {
        const client = createClient('fake-token', mockSession);

        const received: any[] = [];
        client.on('user-message', (msg: any) => received.push(msg));

        const plaintext = {
            role: 'user',
            content: { type: 'text', text: 'hello' },
            meta: { source: 'ui', sentFrom: 'e2e', permissionMode: 'read-only' },
        };

        const update = {
            id: 'u-1',
            seq: 0,
            createdAt: 1234,
            body: {
                t: 'new-message',
                sid: mockSession.id,
                message: {
                    id: 'm-1',
                    seq: 1,
                    content: { t: 'plain', v: plaintext },
                },
            },
        };

        (client as any).handleUpdate(update, { source: 'session-scoped' });

        expect(received.length).toBe(1);
        expect(received[0]).toMatchObject({
            role: 'user',
            content: { type: 'text', text: 'hello' },
            meta: { permissionMode: 'read-only' },
            createdAt: 1234,
        });
    });

    it('updates connected-service auth invalidation session controls when runtime controls change', async () => {
        const client = createClient('fake-token', mockSession);
        const invalidateConnectedServiceAuthTransports = vi.fn(async () => undefined);

        client.setSessionRuntimeControls({ invalidateConnectedServiceAuthTransports });

        await expect(
            client.rpcHandlerManager.invokeLocal(
                SESSION_RPC_METHODS.SESSION_CONNECTED_SERVICE_AUTH_INVALIDATE_TRANSPORTS,
                {},
            ),
        ).resolves.toEqual({ ok: true });
        expect(invalidateConnectedServiceAuthTransports).toHaveBeenCalledTimes(1);

        client.setSessionRuntimeControls(null);

        await expect(
            client.rpcHandlerManager.invokeLocal(
                SESSION_RPC_METHODS.SESSION_CONNECTED_SERVICE_AUTH_INVALIDATE_TRANSPORTS,
                {},
            ),
        ).resolves.toEqual({
            ok: false,
            errorCode: 'unsupported_session_runtime_method',
            error: `unsupported_session_runtime_method:${SESSION_RPC_METHODS.SESSION_CONNECTED_SERVICE_AUTH_INVALIDATE_TRANSPORTS}`,
        });
    });

    it('updates connected-service auth apply and identity session controls when runtime controls change', async () => {
        const client = createClient('fake-token', mockSession);
        const applyConnectedServiceAuthGeneration = vi.fn(async () => ({
            ok: true,
            appliedVia: 'direct_live_hot_auth',
        }));
        const readConnectedServiceRuntimeIdentity = vi.fn(async () => ({
            ok: true,
            serviceId: 'openai-codex',
            identity: {
                strategy: 'provider_account_id',
                proofStrength: 'exact',
                providerAccountId: 'acct-1',
                source: 'runtime_loaded_credential',
            },
        }));

        client.setSessionRuntimeControls({
            applyConnectedServiceAuthGeneration,
            readConnectedServiceRuntimeIdentity,
        });

        await expect(
            client.rpcHandlerManager.invokeLocal(
                SESSION_RPC_METHODS.SESSION_CONNECTED_SERVICE_AUTH_APPLY_GENERATION,
                {
                    serviceId: 'openai-codex',
                    reason: 'usage_limit',
                    authGeneration: {
                        kind: 'connected_service_credential',
                        profileId: 'profile-new',
                    },
                },
            ),
        ).resolves.toEqual({
            ok: true,
            appliedVia: 'direct_live_hot_auth',
        });
        await expect(
            client.rpcHandlerManager.invokeLocal(
                SESSION_RPC_METHODS.SESSION_CONNECTED_SERVICE_AUTH_READ_RUNTIME_IDENTITY,
                {
                    serviceId: 'openai-codex',
                    reason: 'same_provider_account_exhausted',
                },
            ),
        ).resolves.toEqual({
            ok: true,
            serviceId: 'openai-codex',
            identity: {
                strategy: 'provider_account_id',
                proofStrength: 'exact',
                providerAccountId: 'acct-1',
                source: 'runtime_loaded_credential',
            },
        });
        expect(applyConnectedServiceAuthGeneration).toHaveBeenCalledTimes(1);
        expect(readConnectedServiceRuntimeIdentity).toHaveBeenCalledTimes(1);

        client.setSessionRuntimeControls(null);

        await expect(
            client.rpcHandlerManager.invokeLocal(
                SESSION_RPC_METHODS.SESSION_CONNECTED_SERVICE_AUTH_APPLY_GENERATION,
                {
                    serviceId: 'openai-codex',
                    reason: 'usage_limit',
                    authGeneration: {
                        kind: 'connected_service_credential',
                        profileId: 'profile-new',
                    },
                },
            ),
        ).resolves.toEqual({
            ok: false,
            errorCode: 'unsupported_session_runtime_method',
            error: `unsupported_session_runtime_method:${SESSION_RPC_METHODS.SESSION_CONNECTED_SERVICE_AUTH_APPLY_GENERATION}`,
        });
        await expect(
            client.rpcHandlerManager.invokeLocal(
                SESSION_RPC_METHODS.SESSION_CONNECTED_SERVICE_AUTH_READ_RUNTIME_IDENTITY,
                {
                    serviceId: 'openai-codex',
                    reason: 'same_provider_account_exhausted',
                },
            ),
        ).resolves.toEqual({
            ok: false,
            errorCode: 'unsupported_session_runtime_method',
            error: `unsupported_session_runtime_method:${SESSION_RPC_METHODS.SESSION_CONNECTED_SERVICE_AUTH_READ_RUNTIME_IDENTITY}`,
        });
    });

    it('registers terminal prompt runtime controls without clobbering existing controls', async () => {
        const client = createClient('fake-token', mockSession);
        const invalidateConnectedServiceAuthTransports = vi.fn(async () => undefined);
        const clearTerminalComposer = vi.fn(async () => ({
            ok: true,
            status: 'cleared',
            sessionId: mockSession.id,
        }));
        const interruptPendingInputAndRun = vi.fn(async () => ({
            ok: true,
            status: 'interrupted',
            sessionId: mockSession.id,
            localId: 'pending-local',
        }));
        const composerClearMethod = SESSION_RPC_METHODS.SESSION_TERMINAL_COMPOSER_CLEAR;
        const interruptAndRunMethod = SESSION_RPC_METHODS.SESSION_PENDING_INPUT_INTERRUPT_AND_RUN;

        client.setSessionRuntimeControls({ invalidateConnectedServiceAuthTransports });
        const unregisterComposerControls = client.registerSessionRuntimeControls({
            clearTerminalComposer,
            interruptPendingInputAndRun,
        });

        await expect(
            client.rpcHandlerManager.invokeLocal(composerClearMethod, {
                sessionId: mockSession.id,
                expectedStateAtMs: 1_700_000_000_000,
            }),
        ).resolves.toEqual({
            ok: true,
            status: 'cleared',
            sessionId: mockSession.id,
        });
        await expect(
            client.rpcHandlerManager.invokeLocal(interruptAndRunMethod, {
                sessionId: mockSession.id,
                localId: 'pending-local',
                expectedStateAtMs: 1_700_000_000_001,
            }),
        ).resolves.toEqual({
            ok: true,
            status: 'interrupted',
            sessionId: mockSession.id,
            localId: 'pending-local',
        });
        await expect(
            client.rpcHandlerManager.invokeLocal(
                SESSION_RPC_METHODS.SESSION_CONNECTED_SERVICE_AUTH_INVALIDATE_TRANSPORTS,
                {},
            ),
        ).resolves.toEqual({ ok: true });

        expect(clearTerminalComposer).toHaveBeenCalledWith({
            sessionId: mockSession.id,
            expectedStateAtMs: 1_700_000_000_000,
        });
        expect(interruptPendingInputAndRun).toHaveBeenCalledWith({
            sessionId: mockSession.id,
            localId: 'pending-local',
            expectedStateAtMs: 1_700_000_000_001,
        });
        expect(invalidateConnectedServiceAuthTransports).toHaveBeenCalledTimes(1);

        unregisterComposerControls();

        await expect(
            client.rpcHandlerManager.invokeLocal(composerClearMethod, { sessionId: mockSession.id }),
        ).resolves.toEqual({
            ok: false,
            status: 'unsupported',
            sessionId: mockSession.id,
            errorCode: 'unsupported_session_runtime_method',
            error: `unsupported_session_runtime_method:${composerClearMethod}`,
        });
        await expect(
            client.rpcHandlerManager.invokeLocal(interruptAndRunMethod, {
                sessionId: mockSession.id,
                localId: 'pending-local',
            }),
        ).resolves.toEqual({
            ok: false,
            status: 'unsupported',
            sessionId: mockSession.id,
            localId: 'pending-local',
            errorCode: 'unsupported_session_runtime_method',
            error: `unsupported_session_runtime_method:${interruptAndRunMethod}`,
        });
        await expect(
            client.rpcHandlerManager.invokeLocal(
                SESSION_RPC_METHODS.SESSION_CONNECTED_SERVICE_AUTH_INVALIDATE_TRANSPORTS,
                {},
            ),
        ).resolves.toEqual({ ok: true });
        expect(invalidateConnectedServiceAuthTransports).toHaveBeenCalledTimes(2);
    });

    it('publishes goal operation support from the canonical runtime-control registry', async () => {
        mockSession.encryptionMode = 'plain';
        let agentStateVersion = Number.isFinite(mockSession.agentStateVersion)
            ? mockSession.agentStateVersion
            : 0;
        replaceSocketPair({
            sessionSocket: createConfiguredSocket({
                connected: true,
                emitWithAck: (event, payload) => {
                    if (event !== 'update-state') return { ok: true, id: 'm1', seq: 1, localId: 'l1' };
                    agentStateVersion += 1;
                    return {
                        result: 'success',
                        version: agentStateVersion,
                        agentState: (payload as { agentState: unknown }).agentState,
                    };
                },
            }),
        });
        const client = createClient('fake-token', mockSession);
        const setGoal = vi.fn(async () => ({ ok: true as const }));
        const clearGoal = vi.fn(async () => ({ ok: true as const }));

        const unregisterSet = client.registerSessionRuntimeControls({ setGoal });
        await vi.waitFor(() => {
            expect(client.getAgentStateSnapshot()?.capabilities).toMatchObject({
                sessionGoalSetSupported: true,
                sessionGoalClearSupported: false,
            });
        });

        const unregisterClear = client.registerSessionRuntimeControls({ clearGoal });
        await vi.waitFor(() => {
            expect(client.getAgentStateSnapshot()?.capabilities).toMatchObject({
                sessionGoalSetSupported: true,
                sessionGoalClearSupported: true,
            });
        });

        unregisterSet();
        await vi.waitFor(() => {
            expect(client.getAgentStateSnapshot()?.capabilities).toMatchObject({
                sessionGoalSetSupported: false,
                sessionGoalClearSupported: true,
            });
        });

        unregisterClear();
        await vi.waitFor(() => {
            expect(client.getAgentStateSnapshot()?.capabilities).toMatchObject({
                sessionGoalSetSupported: false,
                sessionGoalClearSupported: false,
            });
        });
    });

    it('runs one transcript catch-up on first callback attach but does not deliver without an explicit cursor', async () => {
        const axiosMod = await import('axios');
        const axios = axiosMod.default as any;
        const createdAt = Date.now();

        const plaintext = {
            role: 'user',
            content: { type: 'text', text: 'missed startup prompt' },
            meta: { source: 'cli', sentFrom: 'cli' },
        };
        const getSpy = vi.spyOn(axios, 'get').mockResolvedValue(
            buildMessagesListResponse([
                buildEncryptedTranscriptMessage({
                    session: mockSession,
                    plaintext,
                    id: 'm-catchup-1',
                    seq: 1,
                    createdAt,
                }),
            ]),
        );

        mockSession.metadata = {
            ...mockSession.metadata,
            startedBy: 'daemon',
        };
        const client = createClient('fake-token', mockSession);
        const onUserMessage = vi.fn();

        client.onUserMessage(onUserMessage);
        await waitForNextTick();
        client.onUserMessage(onUserMessage);
        await waitForNextTick();

        expect(getSessionMessagesGetCalls(getSpy, mockSession.id).length).toBeGreaterThanOrEqual(1);
        expect(onUserMessage).not.toHaveBeenCalled();

        getSpy.mockRestore();
    });

    it('retries startup transcript catch-up after a race but keeps non-explicit rows observe-only', async () => {
        vi.useFakeTimers();
        try {
            const axiosMod = await import('axios');
            const axios = axiosMod.default as any;
            const createdAt = Date.now();

            const plaintext = {
                role: 'user',
                content: { type: 'text', text: 'missed by first poll, recovered by retry' },
                meta: { source: 'cli', sentFrom: 'cli' },
            };
            const getSpy = vi.spyOn(axios, 'get')
                .mockResolvedValueOnce(buildMessagesListResponse([]))
                .mockResolvedValueOnce(
                    buildMessagesListResponse([
                        buildEncryptedTranscriptMessage({
                            session: mockSession,
                            plaintext,
                            id: 'm-catchup-race-1',
                            seq: 1,
                            createdAt,
                        }),
                    ]),
                );

            mockSession.metadata = {
                ...mockSession.metadata,
                startedBy: 'daemon',
            };
            const client = createClient('fake-token', mockSession);
            const onUserMessage = vi.fn();

            client.onUserMessage(onUserMessage);

            await vi.advanceTimersByTimeAsync(0);
            await vi.advanceTimersByTimeAsync(5_000);

            expect(getSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
            expect(onUserMessage).not.toHaveBeenCalled();

            getSpy.mockRestore();
        } finally {
            vi.useRealTimers();
        }
    });

    it('can resolve the latest permission intent from the encrypted transcript (legacy tokens supported)', async () => {
        const axiosMod = await import('axios');
        const axios = axiosMod.default as any;

        const client = createClient('fake-token', mockSession);

        const newerUser = {
            role: 'user',
            content: { type: 'text', text: 'hi' },
            meta: { source: 'ui', sentFrom: 'e2e', permissionMode: 'acceptEdits' },
        };
        const olderUser = {
            role: 'user',
            content: { type: 'text', text: 'older' },
            meta: { source: 'ui', sentFrom: 'e2e', permissionMode: 'read-only' },
        };

        const getSpy = vi.spyOn(axios, 'get').mockResolvedValueOnce({
            data: {
                messages: [
                    buildEncryptedTranscriptMessage({
                        session: mockSession,
                        plaintext: newerUser,
                        createdAt: 200,
                    }),
                    buildEncryptedTranscriptMessage({
                        session: mockSession,
                        plaintext: olderUser,
                        createdAt: 100,
                    }),
                ],
            },
        });

        const res = await client.fetchLatestUserPermissionIntentFromTranscript({ take: 25 });
        expect(res).toEqual({ intent: 'safe-yolo', updatedAt: 200 });
        expect(getSpy.mock.calls[0]?.[0]).toContain(`/v1/sessions/${mockSession.id}/messages`);
        expect(getSpy.mock.calls[0]?.[1]).toEqual(expect.objectContaining({ params: { limit: 25, role: 'user' } }));

        getSpy.mockRestore();
    });

    it('reports ACP import transcript auth failures to the session supervisor', async () => {
        const axiosMod = await import('axios');
        const axios = axiosMod.default as any;
        const authError = new HttpStatusError(401, 'expired token');
        const reportProbeResult = vi.fn();
        const client = createClient('fake-token', mockSession);
        overrideSessionSupervisor(client, reportProbeResult);
        vi.spyOn(axios, 'get').mockRejectedValueOnce(authError);

        await expect(client.fetchRecentTranscriptTextItemsForAcpImport({ take: 10 })).rejects.toBe(authError);
        expect(reportProbeResult).toHaveBeenCalledWith({
            status: 'auth_failed',
            statusCode: 401,
            errorMessage: 'expired token',
        }, { generation: 1 });
    });

    it('reports permission intent transcript auth failures to the session supervisor', async () => {
        const axiosMod = await import('axios');
        const axios = axiosMod.default as any;
        const authError = new HttpStatusError(403, 'forbidden');
        const reportProbeResult = vi.fn();
        const client = createClient('fake-token', mockSession);
        overrideSessionSupervisor(client, reportProbeResult);
        vi.spyOn(axios, 'get').mockRejectedValueOnce(authError);

        await expect(client.fetchLatestUserPermissionIntentFromTranscript({ take: 10 })).rejects.toBe(authError);
        expect(reportProbeResult).toHaveBeenCalledWith({
            status: 'auth_failed',
            statusCode: 403,
            errorMessage: 'forbidden',
        }, { generation: 1 });
    });

    it('normalizes outbound ACP permission-request toolName to V2 canonical keys (supports TodoWrite)', async () => {
        connectSessionSocket();
        const client = createClient('fake-token', mockSession);

        client.sendAgentMessage('gemini', {
            type: 'permission-request',
            permissionId: 'write_todos-1',
            toolName: 'write',
            description: 'write',
            options: {},
        });

        await flushClientQueue(client);

        const decrypted = getLastDecryptedOutboundMessage(mockSession);

        expect(decrypted.content.type).toBe('acp');
        expect(decrypted.content.data).toMatchObject({
            type: 'permission-request',
            toolName: 'TodoWrite',
        });
    });

    it('backfills missing permission-request input details from nested options.toolCall.content (Gemini ACP)', async () => {
        connectSessionSocket();
        const client = createClient('fake-token', mockSession);

        client.sendAgentMessage('gemini', {
            type: 'permission-request',
            permissionId: 'replace-1',
            toolName: 'edit',
            description: 'edit',
            options: {
                options: {
                    toolCall: {
                        kind: 'edit',
                        title: 'Editing /tmp/a.txt',
                        locations: [{ path: '/tmp/a.txt' }],
                        content: [{ path: 'a.txt', oldText: 'hello', newText: 'hi', type: 'diff' }],
                    },
                    input: {},
                },
            },
        });

        await flushClientQueue(client);

        const decrypted = getLastDecryptedOutboundMessage(mockSession);

        expect(decrypted.content.type).toBe('acp');
        expect(decrypted.content.provider).toBe('gemini');
        expect(decrypted.content.data.type).toBe('permission-request');
        expect(decrypted.content.data.options).toMatchObject({
            options: {
                input: {
                    items: [{ path: 'a.txt', oldText: 'hello', newText: 'hi', type: 'diff' }],
                },
            },
        });
    });

    it('normalizes outbound ACP tool-result outputs using the canonical tool name for the callId', async () => {
        connectSessionSocket();
        const client = createClient('fake-token', mockSession);

        client.sendAgentMessage('opencode', {
            type: 'tool-call',
            callId: 'call-1',
            name: 'execute',
            input: { command: ['bash', '-lc', 'echo hi'] },
            id: 'msg-1',
        });

        client.sendAgentMessage('opencode', {
            type: 'tool-result',
            callId: 'call-1',
            output: 'TRACE_OK\n',
            id: 'msg-2',
        });

        await flushClientQueue(client);

        const messages = getDecryptedOutboundMessages(mockSession);
        expect(messages).toHaveLength(2);
        const decrypted = messages[1];

        expect(decrypted.content.type).toBe('acp');
        expect(decrypted.content.data).toMatchObject({
            type: 'tool-result',
            callId: 'call-1',
            output: expect.objectContaining({
                stdout: 'TRACE_OK\n',
                _happier: expect.objectContaining({ v: 2, canonicalToolName: 'Bash' }),
            }),
        });
        // Every raw field is represented by the canonical output, so no _raw copy is kept.
        expect(decrypted.content.data.output).not.toHaveProperty('_raw');
    });

    it('backfills empty TodoWrite tool-result outputs with the requested todos', async () => {
        connectSessionSocket();
        const client = createClient('fake-token', mockSession);

        client.sendAgentMessage('gemini', {
            type: 'tool-call',
            callId: 'write_todos-1',
            name: 'write',
            input: { todos: [{ content: 'a', status: 'pending' }] },
            id: 'msg-1',
        });

        client.sendAgentMessage('gemini', {
            type: 'tool-result',
            callId: 'write_todos-1',
            output: [],
            id: 'msg-2',
        });

        await flushClientQueue(client);

        const messages = getDecryptedOutboundMessages(mockSession);
        expect(messages).toHaveLength(2);
        const decrypted = messages[1];

        expect(decrypted.content.type).toBe('acp');
        expect(decrypted.content.provider).toBe('gemini');
        expect(decrypted.content.data).toMatchObject({
            type: 'tool-result',
            callId: 'write_todos-1',
            output: expect.objectContaining({
                todos: [{ content: 'a', status: 'pending' }],
            }),
        });
    });

    it('normalizes outbound Codex MCP tool-call names to V2 canonical keys', async () => {
        connectSessionSocket();
        const client = createClient('fake-token', mockSession);
        client.sendCodexMessage({
            type: 'tool-call',
            callId: 'call-1',
            name: 'CodexBash',
            input: { command: ['bash', '-lc', 'echo hi'] },
            id: 'msg-1',
        });

        await flushClientQueue(client);

        const decrypted = getLastDecryptedOutboundMessage(mockSession);

        expect(decrypted.content.type).toBe('codex');
        expect(decrypted.content.data).toMatchObject({
            type: 'tool-call',
            name: 'Bash',
        });
    });

    it('normalizes outbound CodexPatch file-change arrays to canonical Patch changes maps', async () => {
        connectSessionSocket();
        const client = createClient('fake-token', mockSession);

        client.sendCodexMessage({
            type: 'tool-call',
            callId: 'patch-1',
            name: 'CodexPatch',
            input: {
                auto_approved: true,
                changes: [
                    {
                        path: '/tmp/probe/existing.txt',
                        kind: { type: 'update', move_path: null },
                        diff: [
                            '@@ -1,3 +1,4 @@',
                            ' Alpha',
                            '-Beta',
                            '+Beta-updated',
                            ' Gamma',
                            '+Delta',
                        ].join('\n'),
                    },
                ],
            },
            id: 'msg-1',
        });

        await flushClientQueue(client);

        const decrypted = getLastDecryptedOutboundMessage(mockSession);

        expect(decrypted.content.type).toBe('codex');
        expect(decrypted.content.data).toMatchObject({
            type: 'tool-call',
            name: 'Patch',
            input: expect.objectContaining({
                auto_approved: true,
                changes: {
                    '/tmp/probe/existing.txt': {
                        type: 'update',
                        modify: {
                            old_content: 'Alpha\nBeta\nGamma',
                            new_content: 'Alpha\nBeta-updated\nGamma\nDelta',
                        },
                    },
                },
                _happier: expect.objectContaining({
                    v: 2,
                    rawToolName: 'CodexPatch',
                    canonicalToolName: 'Patch',
                    protocol: 'codex',
                    provider: 'codex',
                }),
                _raw: expect.anything(),
            }),
        });
    });

    it('normalizes outbound Codex MCP tool-call-result outputs using the canonical tool name for the callId', async () => {
        connectSessionSocket();
        const client = createClient('fake-token', mockSession);

        client.sendCodexMessage({
            type: 'tool-call',
            callId: 'call-1',
            name: 'CodexBash',
            input: { command: ['bash', '-lc', 'echo hi'] },
            id: 'msg-1',
        });

        client.sendCodexMessage({
            type: 'tool-call-result',
            callId: 'call-1',
            output: { stdout: 'TRACE_OK\n', exit_code: 0 },
            id: 'msg-2',
        });

        await flushClientQueue(client);

        const messages = getDecryptedOutboundMessages(mockSession);
        expect(messages).toHaveLength(2);
        const decrypted = messages[1];

        expect(decrypted.content.type).toBe('codex');
        expect(decrypted.content.data).toMatchObject({
            type: 'tool-call-result',
            callId: 'call-1',
            output: expect.objectContaining({
                stdout: 'TRACE_OK\n',
                _happier: expect.objectContaining({ v: 2, canonicalToolName: 'Bash' }),
            }),
        });
        // Every raw field is represented by the canonical output, so no _raw copy is kept.
        expect(decrypted.content.data.output).not.toHaveProperty('_raw');
    });

    it('should handle socket connection failure gracefully', async () => {
        // Should not throw during client creation
        // Note: socket is created with autoConnect: false, so connection happens later
        expect(() => {
            createClient('fake-token', mockSession);
        }).not.toThrow();
    });

    it('registers the session-scoped RPC and update handlers on the supervised socket', () => {
        const client = createClient('fake-token', mockSession);

        expect(mockSocket.on).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.REQUEST, expect.any(Function));
        expect(mockSocket.on).toHaveBeenCalledWith('update', expect.any(Function));
        expect(mockSocket.on).toHaveBeenCalledWith('session', expect.any(Function));
        expect(mockSocket.on).toHaveBeenCalledWith('connect_error', expect.any(Function));
        expect(mockSocket.on).toHaveBeenCalledWith('error', expect.any(Function));
    });

    it('fails closed when the server rejects a provider-starting RPC registration as upgrade-required', () => {
        const client = createClient('fake-token', mockSession);
        const reportProbeResult = vi.fn();
        overrideSessionSupervisor(client, reportProbeResult);

        mockSocket.trigger(SOCKET_RPC_EVENTS.ERROR, {
            type: 'register',
            error: 'client-upgrade-required',
            requirement: {
                v: 1,
                clientKind: 'session-runner',
                minimumAppVersion: '0.3.0',
                updateUrl: null,
            },
        });

        expect(reportProbeResult).toHaveBeenCalledWith({
            status: 'auth_failed',
            statusCode: 426,
            errorMessage: 'This Happier session runner must be upgraded before it can sync sessions.',
        }, { generation: 1 });
    });

    it('close tears down the supervised session socket and closes the user-scoped socket', async () => {
        const client = createClient('fake-token', mockSession);

        await client.close();

        expect(mockSocket.disconnect).toHaveBeenCalledTimes(1);
        expect(mockSocket.removeAllListeners).toHaveBeenCalledTimes(1);
        expect(mockUserSocket.close).toHaveBeenCalledTimes(1);
    });

    it.each([
        { status: 'retryable', sessionId: 'current', reason: 'internal' },
        { status: 'rejected', sessionId: 'current', reason: 'superseded' },
    ])('rejects a non-terminal runtime Activity close acknowledgement: $status/$reason', async (ack) => {
        const sessionSocket = createConfiguredSocket({
            connected: true,
            emitWithAckResult: {
                ...ack,
                sessionId: ack.sessionId === 'current' ? mockSession.id : ack.sessionId,
            },
        });
        replaceSocketPair({ sessionSocket });
        const client = createClient('fake-token', mockSession);

        await expect((client as any).closeRegisteredRuntimeActivityPublisher()).rejects.toThrow(
            /runtime activity clean-close/i,
        );
        sessionSocket.connected = false;
    });

    it.each(['closed', 'already_inactive'] as const)(
        'accepts the terminal runtime Activity close acknowledgement: %s',
        async (status) => {
            const sessionSocket = createConfiguredSocket({
                connected: true,
                emitWithAckResult: { status, sessionId: mockSession.id },
            });
            replaceSocketPair({ sessionSocket });
            const client = createClient('fake-token', mockSession);

            await expect((client as any).closeRegisteredRuntimeActivityPublisher()).resolves.toBeUndefined();
            sessionSocket.connected = false;
        },
    );

    it('accepts ACK loss only when an authoritative session read confirms inactivity', async () => {
        const ackTimeout = Object.assign(new Error('ack lost'), { code: 'socket_ack_timeout' });
        const sessionSocket = createConfiguredSocket({
            connected: true,
            emitWithAck: async () => {
                throw ackTimeout;
            },
        });
        replaceSocketPair({ sessionSocket });
        const axiosMod = await import('axios');
        const axios = axiosMod.default as any;
        vi.spyOn(axios, 'get').mockResolvedValue(buildServerSessionSnapshotResponse({
            session: mockSession,
            metadataVersion: mockSession.metadataVersion ?? 0,
            metadata: encryptSessionValue(mockSession, mockSession.metadata),
            active: false,
        }));
        const client = createClient('fake-token', mockSession);

        await expect((client as any).closeRegisteredRuntimeActivityPublisher()).resolves.toBeUndefined();
        sessionSocket.connected = false;
    });

    it('rejects ACK loss when the authoritative session read still reports active', async () => {
        const ackTimeout = Object.assign(new Error('ack lost'), { code: 'socket_ack_timeout' });
        const sessionSocket = createConfiguredSocket({
            connected: true,
            emitWithAck: async () => {
                throw ackTimeout;
            },
        });
        replaceSocketPair({ sessionSocket });
        const axiosMod = await import('axios');
        const axios = axiosMod.default as any;
        vi.spyOn(axios, 'get').mockResolvedValue(buildServerSessionSnapshotResponse({
            session: mockSession,
            metadataVersion: mockSession.metadataVersion ?? 0,
            metadata: encryptSessionValue(mockSession, mockSession.metadata),
            active: true,
        }));
        const client = createClient('fake-token', mockSession);

        await expect((client as any).closeRegisteredRuntimeActivityPublisher()).rejects.toThrow('ack lost');
        sessionSocket.connected = false;
    });

    it('waitForMetadataUpdate ensures the user-scoped socket is connected so metadata updates can wake idle agents', async () => {
        connectSessionSocket();
        const client = createClient('fake-token', mockSession);

        const controller = new AbortController();
        const promise = startMetadataWait(client, controller.signal);

        expect(mockUserSocket.connect).toHaveBeenCalledTimes(1);
        await expect(promise).resolves.toBe(true);
    });

    it('queues outbound messages while disconnected and flushes them after reconnect', async () => {
        replaceSocketPair({
            sessionSocket: createConfiguredSocket({
                connected: false,
                emitWithAck: resolveApiSessionTranscriptObservationAck,
            }),
            userSocket: mockUserSocket,
        });

        const client = createClient('fake-token', mockSession);

        const payload: RawJSONLines = {
            type: 'user',
            uuid: 'test-uuid',
            message: {
                content: 'hello',
            },
        } as const;

        client.sendClaudeSessionMessage(payload);
        await flushClientQueue(client);

        expect(mockSocket.emit).not.toHaveBeenCalledWith(
            'message',
            expect.objectContaining({
                sid: mockSession.id,
            }),
        );
        expect(mockSocket.emitWithAck).not.toHaveBeenCalled();

        mockSocket.connected = true;
        await (client as any).sessionConnectionSupervisor.start();

        await vi.waitFor(() => {
            expect(mockSocket.emitWithAck).toHaveBeenCalledWith(
                SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1,
                expect.objectContaining({
                    sessionId: mockSession.id,
                    content: expect.anything(),
                    localId: expect.any(String),
                }),
            );
        });
    });

    it.each(['native', 'streamed'] as const)('makes admitted Claude reply text available to the active turn before relay acknowledgement (%s)', async (source) => {
        replaceSocketPair({ sessionSocket: createConfiguredSocket({ connected: false }) });
        const client = createClient('fake-token', mockSession);
        const turnToken = client.beginTurnAssistantTextSnapshot({ startSeqExclusive: 42 });
        const observeEarlierReply = (seq: number) => emitEncryptedSessionMessageUpdate(mockSocket, {
            session: mockSession,
            updateId: `older-reply-update-${seq}`,
            messageId: `older-reply-${seq}`,
            seq,
            plaintext: {
                role: 'agent',
                content: { type: 'output', data: {
                    type: 'assistant', message: { content: [{ type: 'text', text: 'Earlier reply' }] },
                } },
            },
        });
        observeEarlierReply(43);
        expect(client.getTurnAssistantTextSnapshot({ turnToken })?.text).toBe('Earlier reply');

        if (source === 'native') {
            await client.enqueueClaudeTranscriptMessages([{
                message: {
                    type: 'assistant',
                    uuid: 'local-ready-preview',
                    message: {
                        role: 'assistant',
                        content: [{ type: 'text', text: 'Ready from Claude before reconnect' }],
                    },
                },
            }]);
        } else {
            await expect(client.enqueueAgentMessageCommitted('claude', {
                type: 'message',
                message: 'Ready from Claude before reconnect',
            }, {
                localId: 'streamed-ready-preview',
                provenance: { kind: 'non_dependent', source: 'external' },
                awaitDelivery: false,
            })).resolves.toMatchObject({ persisted: true, delivered: false });
        }

        observeEarlierReply(44);
        expect(client.getTurnAssistantTextSnapshot({ turnToken, startSeqExclusive: 42 })).toMatchObject({
            text: 'Ready from Claude before reconnect',
            seq: null,
        });
    });

    it('merges optional meta into outbound Claude session messages', async () => {
        replaceSocketPair({
            sessionSocket: createConfiguredSocket({
                connected: true,
                emitWithAck: resolveApiSessionTranscriptObservationAck,
            }),
        });
        const client = createClient('fake-token', mockSession);

        const payload: RawJSONLines = {
            type: 'assistant',
            uuid: 'test-uuid',
            message: {
                role: 'assistant',
                content: [{ type: 'text', text: 'hi' }],
            },
        } as const;

        client.sendClaudeSessionMessage(payload, { importedFrom: 'claude-taskoutput' });

        await flushClientQueue(client);

        const localId = buildClaudeJsonlLocalId(payload);
        const observation = await vi.waitFor(() => {
            const call = mockSocket.emitWithAck.mock.calls.find(
                ([event, request]: readonly unknown[]) => event === SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1
                    && SessionTranscriptObservationV1Schema.parse(request).localId === localId,
            );
            return SessionTranscriptObservationV1Schema.parse(call?.[1]);
        });
        const decrypted = decryptOutboundMessagePayload(mockSession, { message: observation.content });

        expect(decrypted.meta).toMatchObject({
            sentFrom: 'cli',
            source: 'cli',
            importedFrom: 'claude-taskoutput',
        });
    });

    it('does not emit unhandledRejection when summary metadata persistence rejects', async () => {
        const unhandled: unknown[] = [];
        const onUnhandled = (reason: unknown) => {
            unhandled.push(reason);
        };
        process.on('unhandledRejection', onUnhandled);
        try {
            const sessionSocket = createConfiguredSocket({
                connected: true,
                emitWithAck: async (event) => {
                    if (event === 'update-metadata') {
                        return { result: 'error', error: 'metadata unavailable' };
                    }
                    return { ok: true, id: 'msg-1', seq: 1, localId: 'local-1' };
                },
            });
            replaceSocketPair({ sessionSocket });

            const client = createClient('fake-token', mockSession);
            client.sendClaudeSessionMessage({
                type: 'summary',
                uuid: 'summary-1',
                summary: 'summary text',
                leafUuid: 'leaf-1',
            } as RawJSONLines);

            await flushClientQueue(client);
            await new Promise((resolve) => setImmediate(resolve));

            expect(unhandled).toEqual([]);
        } finally {
            process.off('unhandledRejection', onUnhandled);
        }
    });

    it('sends keepAlive(thinking=true) as a non-volatile emit so UIs that connect mid-turn still receive it', () => {
        connectSessionSocket();
        mockSocket.volatile = { emit: vi.fn() };

        const client = createClient('fake-token', mockSession);
        client.keepAlive(true, 'remote');

        expect(getSocketEventCalls(mockSocket, 'session-alive')).toEqual([
            [
                'session-alive',
                expect.objectContaining({ sid: mockSession.id, thinking: true, mode: 'remote' }),
            ],
        ]);
        expect(getSocketVolatileEventCalls(mockSocket, 'session-alive')).toHaveLength(0);
    });

    it('sends keepAlive(thinking=false) via volatile emit to avoid backpressure', () => {
        connectSessionSocket();
        mockSocket.volatile = { emit: vi.fn() };

        const client = createClient('fake-token', mockSession);
        client.keepAlive(false, 'remote');

        expect(getSocketVolatileEventCalls(mockSocket, 'session-alive')).toEqual([
            [
                'session-alive',
                expect.objectContaining({ sid: mockSession.id, thinking: false, mode: 'remote' }),
            ],
        ]);
    });

    it('replays the latest keepAlive state as non-volatile presence after reconnect', async () => {
        replaceSocketPair({ sessionSocket: createConfiguredSocket({ connected: false }) });
        const client = createClient('fake-token', mockSession);
        await new Promise((resolve) => setImmediate(resolve));
        mockSocket.emit.mockClear();
        mockSocket.volatile.emit.mockClear();

        client.keepAlive(true, 'remote');
        client.keepAlive(false, 'remote');

        expect(getSocketEventCalls(mockSocket, 'session-alive')).toHaveLength(0);
        expect(getSocketVolatileEventCalls(mockSocket, 'session-alive')).toHaveLength(0);

        mockSocket.connected = true;
        await (client as any).sessionConnectionSupervisor.start();

        expect(getSocketEventCalls(mockSocket, 'session-alive')).toEqual([
            [
                'session-alive',
                expect.objectContaining({ sid: mockSession.id, thinking: false, mode: 'remote' }),
            ],
        ]);
        expect(getSocketVolatileEventCalls(mockSocket, 'session-alive')).toHaveLength(0);
    });

		    it('attaches server localId onto observed decrypted user messages', async () => {
		        const client = createClient('fake-token', mockSession);

	        const onUserMessage = vi.fn();
	        client.on('user-message', onUserMessage);

        emitEncryptedSessionMessageUpdate(mockSocket, {
            session: mockSession,
            updateId: 'update-1',
            seq: 1,
            messageId: 'msg-1',
            localId: 'local-1',
            plaintext: {
                role: 'user',
                content: { type: 'text', text: 'hello' },
                meta: { sentFrom: 'web' },
            },
        });

		        expect(onUserMessage).toHaveBeenCalledWith(
		            expect.objectContaining({
		                content: expect.objectContaining({ text: 'hello' }),
		                localId: 'local-1',
		            }),
		        );
		    });

        it('observes UI user messages from user-scoped updates without materializing provider input', async () => {
            const client = createClient('fake-token', mockSession);

            const onUserMessage = vi.fn();
            client.on('user-message', onUserMessage);

            emitEncryptedSessionMessageUpdate(mockUserSocket, {
                session: mockSession,
                updateId: 'update-ui-1',
                seq: 1,
                messageId: 'msg-ui-1',
                localId: 'local-ui-1',
                plaintext: {
                    role: 'user',
                    content: { type: 'text', text: 'hello from ui' },
                    localId: 'local-ui-1',
                    meta: { source: 'ui', sentFrom: 'e2e' },
                },
            });

            expect(onUserMessage).toHaveBeenCalledWith(
                expect.objectContaining({
                    content: expect.objectContaining({ text: 'hello from ui' }),
                    localId: 'local-ui-1',
                }),
            );
        });

        it('does not emit user-message events when committing outbound CLI user messages (ACK is not a prompt)', async () => {
            const sessionSocket = createConfiguredSocket({
                connected: true,
                emitWithAckResult: {
                    ok: true,
                    id: 'msg-1',
                    seq: 1,
                    localId: 'local-1',
                },
            });
            const userSocket = createConfiguredSocket({ connected: false });
            replaceSocketPair({ sessionSocket, userSocket });

            const client = createClient('fake-token', mockSession);

            const onUserMessageEvent = vi.fn();
            client.on('user-message', onUserMessageEvent);

            await client.sendUserTextMessageCommitted('hello', { localId: 'local-1' });

            expect(onUserMessageEvent).not.toHaveBeenCalled();
        });

        it('observes CLI-sent user messages from another client', async () => {
            const client = createClient('fake-token', mockSession);

            const onUserMessage = vi.fn();
            client.on('user-message', onUserMessage);

            emitEncryptedSessionMessageUpdate(mockSocket, {
                session: mockSession,
                updateId: 'update-2',
                seq: 2,
                messageId: 'msg-2',
                localId: 'local-2',
                plaintext: {
                    role: 'user',
                    content: { type: 'text', text: 'hello from cli' },
                    meta: { sentFrom: 'cli' },
                },
            });

            expect(onUserMessage).toHaveBeenCalledWith(
                expect.objectContaining({
                    content: expect.objectContaining({ text: 'hello from cli' }),
                    localId: 'local-2',
                }),
            );
        });

        it('does not deliver self-sent CLI user messages while awaiting their echo update', async () => {
            configureCommittedMessageAck(mockSocket, {
                ok: true,
                id: 'msg-2',
                seq: 2,
                localId: 'local-2',
            });

            const client = createClient('fake-token', mockSession);

            const onUserMessage = vi.fn();
            client.onUserMessage(onUserMessage);

            await client.sendUserTextMessageCommitted('hello from cli', { localId: 'local-2' });

            emitEncryptedSessionMessageUpdate(mockSocket, {
                session: mockSession,
                updateId: 'update-2',
                seq: 2,
                messageId: 'msg-2',
                localId: 'local-2',
                plaintext: {
                    role: 'user',
                    content: { type: 'text', text: 'hello from cli' },
                    meta: { sentFrom: 'cli' },
                },
            });

            expect(onUserMessage).not.toHaveBeenCalled();
        });

    it('waitForMetadataUpdate resolves when session metadata updates', async () => {
        const client = createClient('fake-token', mockSession);

        const waitPromise = startMetadataWait(client);

        emitMetadataWakeUpdate({
            session: mockSession,
            path: '/tmp/next',
            updateId: 'update-2',
            seq: 2,
        });

        await expect(waitPromise).resolves.toBe(true);
    });

    it('waitForMetadataUpdate requests a user-scoped socket connect while waiting for idle-agent wakes', async () => {
        const client = createClient('fake-token', mockSession);
        const abortController = new AbortController();

        const waitPromise = startMetadataWait(client, abortController.signal);

        expect(mockUserSocket.connect).toHaveBeenCalledTimes(1);
        await expect(waitPromise).resolves.toBe(true);
    });

    it('waitForMetadataUpdate resolves after a user-scoped metadata wake once the idle socket is connected', async () => {
        const client = createClient('fake-token', mockSession);

        const waitPromise = startMetadataWait(client);
        expect(mockUserSocket.connect).toHaveBeenCalledTimes(1);

        emitMetadataWakeUpdate({
            socket: mockUserSocket,
            session: mockSession,
            path: '/tmp/from-user-socket',
            updateId: 'update-user-socket-1',
            seq: 2,
        });

        await expect(waitPromise).resolves.toBe(true);
        expect(client.getMetadataSnapshot()?.path).toBe('/tmp/from-user-socket');
    });

    it('waitForMetadataUpdate resolves when session metadata updates (server sends update-session with id)', async () => {
        const client = createClient('fake-token', mockSession);

        const waitPromise = startMetadataWait(client);

        emitMetadataWakeUpdate({
            session: mockSession,
            path: '/tmp/next2',
            updateId: 'update-2b',
            seq: 3,
            idField: 'id',
        });

        await expect(waitPromise).resolves.toBe(true);
    });

    it('waitForMetadataUpdate stays subscribed across user-scoped disconnects', async () => {
        mockUserSocket.connected = true;
        const client = createClient('fake-token', mockSession);

        const waitPromise = startMetadataWait(client);

        mockUserSocket.trigger('disconnect', 'transport close');
        emitMetadataWakeUpdate({
            session: mockSession,
            path: '/tmp/after-disconnect',
            updateId: 'update-after-disconnect',
            seq: 2,
        });
        await expect(waitPromise).resolves.toBe(true);
    });

    it('waitForMetadataUpdate does not miss fast user-scoped update-session wakeups', async () => {
        const client = createClient('fake-token', mockSession);

        mockUserSocket.connect.mockImplementation(() => {
            emitMetadataWakeUpdate({
                session: mockSession,
                socket: mockUserSocket,
                path: '/tmp/fast',
                updateId: 'update-fast',
                seq: 999,
                version: 2,
            });
        });

        const controller = new AbortController();
        const promise = startMetadataWait(client, controller.signal);

        queueMicrotask(() => controller.abort());
        await expect(promise).resolves.toBe(true);
    });

    it('waitForMetadataUpdate does not miss snapshot sync updates started before handlers attach', async () => {
        const client = createClient('fake-token', mockSession);

        (client as any).metadataVersion = -1;
        (client as any).agentStateVersion = -1;
        stubMetadataSnapshotWake(client);

        const promise = startMetadataWait(client);
        await expect(
            Promise.race([
                promise,
                new Promise((_, reject) =>
                    setTimeout(() => reject(new Error('waitForMetadataUpdate() hung after snapshot sync')), 50)
                )
            ])
        ).resolves.toBe(true);
    });

    it('updateMetadata syncs an unknown snapshot without republishing unchanged metadata', async () => {
                const serverMetadata = {
                    ...mockSession.metadata,
                    tools: ['tool-1'],
                };
                const encryptedServerMetadata = encryptSessionValue(
                    mockSession,
                    serverMetadata,
                );

                const sessionSocket = createConfiguredSocket({
                    connected: true,
                    emitWithAck: (event, payload) => event === 'update-metadata'
                        ? {
                            result: 'success',
                            version: 6,
                            metadata: encryptedServerMetadata,
                        }
                        : resolveApiSessionSocketDefaultAck(event, payload),
                });
                const userSocket = createConfiguredSocket({ connected: false });

                replaceSocketPair({ sessionSocket, userSocket });

                const axiosMod = await import('axios');
                const axios = axiosMod.default as any;
                vi.spyOn(axios, 'get').mockResolvedValue(
                    buildServerSessionSnapshotResponse({
                        session: mockSession,
                        metadataVersion: 5,
                        metadata: encryptedServerMetadata,
                    }),
                );

                const client = createClient('fake-token', {
                    ...mockSession,
                    metadataVersion: -1,
                    metadata: {
                        ...mockSession.metadata,
                        tools: [],
                    },
                });

                await client.updateMetadata((metadata) => {
                    return metadata;
                });

                expect(client.getMetadataSnapshot()).toEqual(serverMetadata);
                expect(sessionSocket.emitWithAck.mock.calls.filter(([event]: readonly unknown[]) => event === 'update-metadata')).toEqual([]);
    });

});
