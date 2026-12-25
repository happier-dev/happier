import { createTestApiSessionClient } from '@/testkit/backends/createTestApiSessionClient';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import axios from 'axios';
import type { ManagedConnectionSupervisor } from '@happier-dev/connection-supervisor';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { ApiSessionClient } from './session/sessionClient';
import type { RawJSONLines } from '@happier-dev/plugins-claude/agent';
import { decodeBase64, decrypt, encodeBase64, encrypt } from './encryption';
import { logger } from '@/ui/logger';
import { __resetToolTraceForTests } from '@/agent/tools/trace/toolTrace';
import {
    bindApiSessionSocketPairMock,
    createApiSessionSocketStub,
} from '@/testkit/backends/apiSessionSocketHarness';
import {
    createAccountEncryptionCurrentnessRequestFixture,
    createMockSession,
    createPlainSessionFixture,
    createSessionRecordFixture,
} from '@/testkit/backends/sessionFixtures';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { HttpStatusError } from './client/httpStatusError';
import type { StoredCredentials } from '@/persistence';
import type { Session } from './types';

// Use vi.hoisted to ensure mock functions are available when vi.mock factories run.
const { mockFetchSessionSystemRecordHttp, mockIo, mockReportProbeResult, mockUpsertSessionSystemRecordHttp } = vi.hoisted(() => ({
    mockFetchSessionSystemRecordHttp: vi.fn(),
    mockIo: vi.fn(),
    mockReportProbeResult: vi.fn(),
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
    createSessionSocketTransport: () => {
        const socket = mockSocket;
        return {
            socket,
            transport: {
                connect: async () => {},
                disconnect: async () => {
                    socket.disconnect();
                },
                destroy: async () => {
                    socket.removeAllListeners();
                },
                isConnected: () => true,
                onConnected: () => () => {},
                onDisconnected: () => () => {},
                onError: () => () => {},
            },
        };
    },
}));

vi.mock('@happier-dev/connection-supervisor', async importOriginal => {
    const actual = await importOriginal<typeof import('@happier-dev/connection-supervisor')>();
    return {
        ...actual,
        createManagedConnectionSupervisor: (params: Parameters<typeof actual.createManagedConnectionSupervisor>[0]) => {
            let transport: ReturnType<typeof params.createTransport> | null = null;
            const connectedState = {
                phase: 'online',
                reason: 'initial_connect',
                attempt: 0,
                nextRetryAt: null,
                lastConnectedAt: Date.now(),
                lastDisconnectedAt: null,
                lastErrorMessage: null,
            } as const;

            return {
                getState: () => connectedState,
                captureProbeReportScope: () => ({ generation: 1 }),
                reportProbeResult: mockReportProbeResult,
                start: async () => {
                    params.onStateChange?.({ ...connectedState, phase: 'connecting' });
                    transport = params.createTransport();
                    await transport.connect();
                    params.onStateChange?.(connectedState);
                    await params.onConnected?.({ state: connectedState });
                },
                stop: async () => {
                    await transport?.disconnect();
                    await transport?.destroy();
                    params.onStateChange?.({ ...connectedState, phase: 'offline' });
                },
            };
        },
    };
});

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

async function flushClientQueue(client: ApiSessionClient): Promise<void> {
    await client.flushDurableMutationDelivery();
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

function selectRuntimeBackend(
    session: any,
    params: Readonly<{
        backendId: string;
        providerId?: string;
        backendMode?: string;
    }>,
): void {
    const providerId = params.providerId ?? params.backendId;
    const backendMode = params.backendMode ?? 'plugin';
    session.metadata = {
        ...session.metadata,
        runtimeDescriptorV1: {
            v: 1,
            providerId,
            provider: {
                backendMode,
                providerExtra: {
                    owner: 'happier',
                    schemaId: 'test.runtime',
                    v: 1,
                    runtimeHandle: {
                        backendId: params.backendId,
                        providerId,
                        backendMode,
                    },
                },
            },
        },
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
    return getSpy.mock.calls.filter(([url]: readonly unknown[]) =>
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

const homeFeatures = FeaturesResponseSchema.parse({
    features: {},
    capabilities: { serverIdentity: { serverIdentityId: 'srv_session_fixture_home' } },
});

function buildServerSessionSnapshotResponse(params: {
    session: Session;
    metadataVersion: number;
    metadata: string;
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
                id: params.session.id,
                encryptionMode: params.session.encryptionMode,
                active: true,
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
            t: 'new-message', delivery: 'full' as const,
            sid: params.sid ?? session.id,
            message: {
                id: params.messageId,
                seq: params.seq,
                messageRole: 'user',
                createdAt: params.createdAt ?? Date.now(),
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
    socket.trigger('update', buildEncryptedSessionMessageUpdate(params));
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
    socket.trigger('update', buildEncryptedSessionMetadataUpdate(params));
}

describe('ApiSessionClient connection handling', () => {
    let mockSession: any;
    let sessionFixtureSequence = 0;
    let envScope: ReturnType<typeof createEnvKeyScope>;
    let originalArgv: string[];
    const createdClients: ApiSessionClient[] = [];
    let readCurrentness: ReturnType<typeof createAccountEncryptionCurrentnessRequestFixture>;
    let readHomeSession: (path: string) => Promise<{ status: number; data: unknown }>;
    let authStatus: number;
    const createClient = (token: string, session: Session): ApiSessionClient => {
        const credentials: StoredCredentials = session.encryptionMode === 'plain'
            ? { token, encryption: null }
            : { token, encryption: { type: 'legacy', secret: session.encryptionKey } };
        readCurrentness = createAccountEncryptionCurrentnessRequestFixture(credentials);
        const client = createTestApiSessionClient(ApiSessionClient, token, session, {
            metadataAuthority: { kind: 'owner', credentials },
            getServerFeaturesSnapshot: () => ({ status: 'ready', features: homeFeatures }),
        });
        createdClients.push(client);
        return client;
    };

    function stageMetadataSnapshot(path: string, metadataVersion = 1) {
        const reply = buildServerSessionSnapshotResponse({
            session: mockSession,
            metadataVersion,
            metadata: encryptSessionValue(mockSession, { ...mockSession.metadata, path }),
        });
        readHomeSession = async () => reply;
    }

    function sessionSupervisor(client: ApiSessionClient): ManagedConnectionSupervisor {
        return Reflect.get(client, 'sessionConnectionSupervisor');
    }

    beforeEach(() => {
        envScope = createEnvKeyScope([
            'HAPPIER_STACK_TOOL_TRACE',
            'HAPPIER_STACK_TOOL_TRACE_FILE',
            'HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED',
        ]);
        originalArgv = [...process.argv];
        vi.spyOn(console, 'log').mockImplementation(() => {});
        mockReportProbeResult.mockReset();
        mockFetchSessionSystemRecordHttp.mockReset();
        mockUpsertSessionSystemRecordHttp.mockReset();

        replaceSocketPair();
        authStatus = 200;
        readHomeSession = async () => ({ status: 404, data: {} });
        vi.stubGlobal('fetch', vi.fn(async () => Response.json(homeFeatures)));
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            const path = new URL(url).pathname;
            if (path === '/v1/account/encryption/currentness') return readCurrentness();
            if (path === '/v1/auth/ping') return { status: authStatus, data: authStatus === 200 ? {} : { error: 'invalid-token' } };
            if (path === `/v2/sessions/${mockSession.id}`) return readHomeSession(path);
            if (path === `/v1/sessions/${mockSession.id}/messages`) return buildMessagesListResponse([]);
            return { status: 404, data: {} };
        });

        mockSession = createMockSession({
            id: `test-session-id-${++sessionFixtureSequence}`,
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
            .mockResolvedValueOnce({ status: 200, data: { id: 'acc-1' } })
            .mockResolvedValueOnce({
                status: 200,
                data: {
                    changes: [],
                    nextCursor: 0,
                },
            });

        const client = createClient('token', mockSession);

        await (client as any).recoveryRuntime.syncChangesOnConnect({ reason: 'connect' });
        await (client as any).recoveryRuntime.syncChangesOnConnect({ reason: 'connect' });

        const accountProfileCalls = getSpy.mock.calls.filter(
            ([url]) => String(url).includes('/v1/account/profile'),
        );
        expect(accountProfileCalls).toHaveLength(2);
    });

    it('exposes last observed transcript seq for fork/resume heuristics', () => {
        const client = createClient('token', mockSession);
        expect(client.getLastObservedMessageSeq()).toBe(0);
    });

    it('upserts session system records through the canonical HTTP helper', async () => {
        const socket = connectSessionSocket(mockSocket);
        socket.emitWithAck = vi.fn();
        mockUpsertSessionSystemRecordHttp.mockResolvedValueOnce({
            id: 'record-1',
            sessionId: mockSession.id,
            namespace: 'activity',
            kind: 'workflow_run.v1',
            localId: 'activity:workflow_run:v1:run-1',
            content: { t: 'plain', v: { v: 1 } },
            createdAt: '2026-06-30T00:00:00.000Z',
            updatedAt: '2026-06-30T00:00:01.000Z',
        });
        const client = createClient('token', mockSession);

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
        expect(socket.emitWithAck).not.toHaveBeenCalledWith('upsert-system-record', expect.anything());
    });

    it('fetches session system records through the canonical HTTP helper', async () => {
        const client = createClient('token', mockSession);
        const record = {
            record: {
                id: 'record-1',
                sessionId: mockSession.id,
                namespace: 'activity',
                kind: 'workflow_run.v1',
                localId: 'activity:workflow_run:v1:run-1',
                content: { t: 'plain', v: { v: 1 } },
                createdAt: '2026-06-30T00:00:00.000Z',
                updatedAt: '2026-06-30T00:00:00.000Z',
            },
        }.record;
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

    it('keeps execution.run.send RPC registered even when execution.runs is disabled', () => {
        envScope.patch({ HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED: '0' });
        const client = createClient('token', mockSession);
        expect(client.rpcHandlerManager.hasHandler('execution.run.send')).toBe(true);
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
                    createdAt: Date.now() - 120_000,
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
                    createdAt: Date.now() - 120_000,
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

    it('keeps first wake catch-up user messages observation-only even with an explicit startup cursor', async () => {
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
                    createdAt: Date.now() - 120_000,
                }),
            ]),
        );

        mockSession.seq = 0;
        mockSession.initialTranscriptAfterSeq = 0;
        mockSession.metadata.startedBy = 'daemon';

        const client = createClient('token', mockSession);
        const onUserMessage = vi.fn();
        client.onUserMessage(onUserMessage);

        await waitForNextTick();
        expect(getSessionMessagesGetCalls(getSpy, mockSession.id).length).toBeGreaterThanOrEqual(1);
        expect(onUserMessage).not.toHaveBeenCalled();
    });

    it('does not let stale catch-up rows authorize later stale rows for provider delivery', async () => {
        const axiosMod = await import('axios');
        const axios = axiosMod.default as any;
        const createdAt = Date.now() - 120_000;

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

    it('does not deliver implicit zero-boundary catch-up user messages even when they are recent', async () => {
        const axiosMod = await import('axios');
        const axios = axiosMod.default as any;

        const plaintext = {
            role: 'user',
            content: { type: 'text', text: 'recent historical prompt' },
            meta: { source: 'ui', sentFrom: 'web' },
        };
        const getSpy = vi.spyOn(axios, 'get').mockResolvedValue(
            buildMessagesListResponse([
                buildEncryptedTranscriptMessage({
                    session: mockSession,
                    plaintext,
                    id: 'm-recent-historical',
                    seq: 1,
                    createdAt: Date.now(),
                }),
            ]),
        );

        mockSession.seq = 0;
        delete mockSession.initialTranscriptAfterSeq;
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

    it('observes rewound daemon startup transcript catch-up without delivering non-explicit rows', async () => {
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
        client.onUserMessage(onUserMessage);

        await waitForNextTick();
        expect(getSessionMessagesGetCalls(getSpy, mockSession.id).length).toBeGreaterThanOrEqual(1);
        expect(onUserMessage).not.toHaveBeenCalled();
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
                    createdAt: Date.now() - 120_000,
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




    it('does not emit metadata-updated after close() when a snapshot sync resolves late', async () => {
        const response = buildServerSessionSnapshotResponse({
            session: mockSession,
            metadataVersion: 1,
            metadata: encryptSessionValue(mockSession, { ...mockSession.metadata, path: '/tmp/late' }),
        });
        let releaseSnapshot!: () => void;
        const delayed = new Promise<typeof response>(resolve => { releaseSnapshot = () => resolve(response); });
        const snapshotRead = vi.fn(() => delayed);
        readHomeSession = snapshotRead;
        const client = createClient('fake-token', mockSession);
        const onMetadataUpdated = vi.fn();
        client.on('metadata-updated', onMetadataUpdated);

        const pending = client.refreshSessionSnapshotFromServerRequired({ reason: 'explicit-drain' });
        await vi.waitFor(() => expect(snapshotRead).toHaveBeenCalled());
        await client.close();
        releaseSnapshot();

        await pending.catch(() => undefined);
        expect(onMetadataUpdated).not.toHaveBeenCalled();
        expect(client.getMetadataSnapshot()?.path).toBe('/tmp');
    });

    it.each([401, 403] as const)('checks the sign-in after snapshot status %i and reports a confirmed refusal', async status => {
        authStatus = status;
        const snapshotRead = vi.fn(async () => { throw new HttpStatusError(status, 'snapshot refused'); });
        readHomeSession = snapshotRead;
        const client = createClient('fake-token', mockSession);

        await client.refreshSessionSnapshotFromServerRequired({ reason: 'explicit-drain' }).catch(() => undefined);

        expect(snapshotRead).toHaveBeenCalled();
        await vi.waitFor(() => expect(mockReportProbeResult).toHaveBeenCalledWith(
            expect.objectContaining({ status: 'auth_failed', statusCode: status }),
            { generation: 1 },
        ));
    });

    it('redacts axios session snapshot refresh failures before logging', async () => {
        const debugSpy = vi.spyOn(logger, 'debug').mockImplementation(() => {});
        const snapshotRead = vi.fn(async () => {
            throw {
                isAxiosError: true,
                name: 'AxiosError',
                message: 'socket hang up',
                code: 'ECONNRESET',
                config: {
                    method: 'get',
                    url: 'http://localhost:3005/v1/sessions/session-1?token=secret#hash',
                    headers: { Authorization: 'Bearer fake-token' },
                    data: { encryptionKeyBase64: 'super-secret-key' },
                },
            };
        });
        readHomeSession = snapshotRead;
        const client = createClient('fake-token', mockSession);

        await client.refreshSessionSnapshotFromServerRequired({ reason: 'explicit-drain' }).catch(() => undefined);

        expect(snapshotRead).toHaveBeenCalled();
        const logged = JSON.stringify(debugSpy.mock.calls);
        expect(logged).toContain('ECONNRESET');
        expect(logged).not.toContain('fake-token');
        expect(logged).not.toContain('Authorization');
        expect(logged).not.toContain('token=secret');
        expect(logged).not.toContain('super-secret-key');
    });

    it('does not request a session snapshot when the session supervisor is already auth_failed', async () => {
        const snapshotRead = vi.fn(async () => ({ status: 404, data: {} }));
        readHomeSession = snapshotRead;
        const client = createClient('fake-token', mockSession);
        const supervisor = sessionSupervisor(client);
        vi.spyOn(supervisor, 'getState').mockReturnValue({
            ...supervisor.getState(), phase: 'auth_failed', reason: 'auth_invalid',
        });

        await client.refreshSessionSnapshotFromServerRequired({ reason: 'explicit-drain' }).catch(() => undefined);

        expect(snapshotRead).not.toHaveBeenCalled();
    });

    it('ensureMetadataSnapshot waits for a decrypted snapshot when starting with metadataVersion=-1', async () => {
        const response = buildServerSessionSnapshotResponse({
            session: mockSession,
            metadataVersion: 0,
            metadata: encryptSessionValue(mockSession, { ...mockSession.metadata, path: '/tmp/remote' }),
        });
        let releaseSnapshot!: () => void;
        const delayed = new Promise<typeof response>(resolve => { releaseSnapshot = () => resolve(response); });
        const snapshotRead = vi.fn(() => delayed);
        readHomeSession = snapshotRead;
        const client = createClient('fake-token', {
            ...mockSession, metadataVersion: -1, agentStateVersion: -1,
        });

        let completed = false;
        const pending = client.ensureMetadataSnapshot({ timeoutMs: 2000 }).then(metadata => {
            completed = true;
            return metadata;
        });

        await vi.waitFor(() => expect(snapshotRead).toHaveBeenCalled());
        expect(completed).toBe(false);
        releaseSnapshot();

        await expect(pending).resolves.toMatchObject({ path: '/tmp/remote' });
        expect(client.getMetadataSnapshot()?.path).toBe('/tmp/remote');
    });

    it.each(['encrypted UI', 'encrypted CLI', 'plaintext UI'] as const)(
        'observes committed %s messages with their Home timestamp and localId',
        async transport => {
            const session = transport === 'plaintext UI'
                ? createPlainSessionFixture({ id: mockSession.id })
                : mockSession;
            const client = createClient('fake-token', session);
            const observe = vi.fn();
            const deliver = vi.fn();
            client.on('user-message', observe);
            client.onUserMessage(deliver);
            await vi.waitFor(() => expect(client.getServerIdentityId()).not.toBeUndefined());

            const message = {
                role: 'user',
                content: { type: 'text', text: '  keep the trailing newline\n' },
                meta: { sentFrom: transport === 'encrypted CLI' ? 'cli' : 'web', permissionMode: 'read-only' },
            };
            const createdAt = 1234;
            const localId = 'local-1';
            mockSocket.trigger('update', {
                id: 'update-1',
                seq: 1,
                createdAt,
                body: {
                    t: 'new-message', delivery: 'full', sid: session.id,
                    message: {
                        id: 'msg-1', seq: 1, messageRole: 'user', createdAt, localId,
                        content: session.encryptionMode === 'plain'
                            ? { t: 'plain', v: message }
                            : buildEncryptedSessionContent(session, message),
                    },
                },
            });

            expect(observe).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ...message, createdAt, serverCreatedAt: createdAt, localId }));
            expect(deliver).not.toHaveBeenCalled();
        },
    );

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

    it('keeps daemon-started startup catch-up plain user prompts observe-only without an explicit cursor', async () => {
        const axiosMod = await import('axios');
        const axios = axiosMod.default as any;
        const createdAt = Date.now() - 30_000;

        const plaintext = {
            role: 'user',
            content: { type: 'text', text: 'plain startup prompt' },
        };
        const getSpy = vi.spyOn(axios, 'get').mockResolvedValue(
            buildMessagesListResponse([
                {
                    id: 'm-daemon-plain-catchup-1',
                    seq: 1,
                    content: {
                        t: 'plain',
                        v: plaintext,
                    },
                    createdAt,
                },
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

        expect(getSessionMessagesGetCalls(getSpy, mockSession.id).length).toBeGreaterThanOrEqual(1);
        expect(onUserMessage).not.toHaveBeenCalled();

        getSpy.mockRestore();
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
        const client = createClient('fake-token', mockSession);
        const reportProbeResult = vi.spyOn(sessionSupervisor(client), 'reportProbeResult').mockImplementation(() => {});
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
        const client = createClient('fake-token', mockSession);
        const reportProbeResult = vi.spyOn(sessionSupervisor(client), 'reportProbeResult').mockImplementation(() => {});
        vi.spyOn(axios, 'get').mockRejectedValueOnce(authError);

        await expect(client.fetchLatestUserPermissionIntentFromTranscript({ take: 10 })).rejects.toBe(authError);
        expect(reportProbeResult).toHaveBeenCalledWith({
            status: 'auth_failed',
            statusCode: 403,
            errorMessage: 'forbidden',
        }, { generation: 1 });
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

    it('keeps account-storage RPC upgrade results operation-scoped', () => {
        const client = createClient('fake-token', mockSession);
        const reportProbeResult = vi.spyOn(sessionSupervisor(client), 'reportProbeResult').mockImplementation(() => {});

        mockSocket.trigger(SOCKET_RPC_EVENTS.ERROR, {
            type: 'register',
            error: 'client-upgrade-required',
            requirement: {
                v: 1,
                kind: 'account-stored-content',
                minimumProtocolVersion: 2,
            },
        });

        expect(reportProbeResult).not.toHaveBeenCalled();
    });

    it('close tears down the supervised session socket and releases a connected Account socket', async () => {
        const client = createClient('fake-token', mockSession);
        client.onUserMessage(() => true);
        await startMetadataWait(client);
        await vi.waitFor(() => expect(mockUserSocket.connected).toBe(true));
        mockUserSocket.disconnect.mockClear();

        await client.close();
        expect(mockSocket.disconnect).toHaveBeenCalledTimes(1);
        expect(mockSocket.removeAllListeners).toHaveBeenCalledTimes(1);
        expect(mockUserSocket.disconnect).toHaveBeenCalled();
    });

    it('waitForMetadataUpdate opens the Account socket for idle recovery', async () => {
        const userSocket = createConfiguredSocket();
        userSocket.connect.mockReturnValue(userSocket);
        replaceSocketPair({ userSocket });
        const client = createClient('fake-token', mockSession);

        const controller = new AbortController();
        const promise = startMetadataWait(client, controller.signal);
        await vi.waitFor(() => expect(userSocket.connect).toHaveBeenCalledTimes(1));

        controller.abort();
        await expect(promise).resolves.toBe(false);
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

    it('sends subsequent idle keepAlive via volatile emit to avoid backpressure', () => {
        connectSessionSocket();
        mockSocket.volatile = { emit: vi.fn() };

        const client = createClient('fake-token', mockSession);
        client.keepAlive(false, 'remote');
        client.keepAlive(false, 'remote');

        expect(getSocketVolatileEventCalls(mockSocket, 'session-alive')).toEqual([
            [
                'session-alive',
                expect.objectContaining({ sid: mockSession.id, thinking: false, mode: 'remote' }),
            ],
        ]);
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

        await client.enqueueUserTextMessageCommitted('hello', {
            localId: 'local-1',
            provenance: { kind: 'non_dependent', source: 'external' },
        });

        expect(onUserMessageEvent).not.toHaveBeenCalled();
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

        await client.enqueueUserTextMessageCommitted('hello from cli', {
            localId: 'local-2',
            provenance: { kind: 'non_dependent', source: 'external' },
        });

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

    it('waitForMetadataUpdate reads a snapshot on Account connect so missed metadata is observed', async () => {
        stageMetadataSnapshot('/tmp/from-sync');
        const client = createClient('fake-token', mockSession);

        await expect(startMetadataWait(client)).resolves.toBe(true);
        expect(mockUserSocket.connect).toHaveBeenCalled();
        expect(client.getMetadataSnapshot()?.path).toBe('/tmp/from-sync');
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

    it('waitForMetadataUpdate does not miss a Session update while the Account socket is opening', async () => {
        const userSocket = createConfiguredSocket({
            onConnect: () => emitMetadataWakeUpdate({
                session: mockSession,
                path: '/tmp/fast',
                updateId: 'update-fast',
                seq: 999,
                version: 2,
            }),
        });
        replaceSocketPair({ userSocket });
        const client = createClient('fake-token', mockSession);

        await expect(startMetadataWait(client)).resolves.toBe(true);
        expect(client.getMetadataSnapshot()?.path).toBe('/tmp/fast');
    });

    it('keeps waiting on the Session when the Account socket disconnects', async () => {
        const userSocket = createConfiguredSocket();
        userSocket.connect.mockReturnValue(userSocket);
        replaceSocketPair({ userSocket });
        const client = createClient('fake-token', mockSession);
        const waiting = startMetadataWait(client);
        await vi.waitFor(() => expect(userSocket.connect).toHaveBeenCalled());

        userSocket.trigger('disconnect', 'transport close');
        emitMetadataWakeUpdate({ session: mockSession, path: '/tmp/after-disconnect', version: 2 });

        await expect(waiting).resolves.toBe(true);
        expect(client.getMetadataSnapshot()?.path).toBe('/tmp/after-disconnect');
    });

    it('bases a metadata write on the Home snapshot when the initial version is unknown', async () => {
        stageMetadataSnapshot('/tmp/home-path', 5);
        const patch = vi.spyOn(axios, 'patch').mockResolvedValue({
            status: 200,
            data: {
                success: true,
                metadataLayoutVersion: 1,
                sharedMetadata: { version: 6 },
                agentState: { version: 1 },
            },
        });
        const client = createClient('fake-token', { ...mockSession, metadataVersion: -1 });

        await client.updateMetadata(metadata => ({ ...metadata, name: 'Updated session' }));

        expect(patch).toHaveBeenCalledWith(
            expect.stringContaining(`/v2/sessions/${mockSession.id}`),
            expect.objectContaining({
                mode: 'owner_migration',
                source: expect.objectContaining({ metadata: expect.objectContaining({ version: 5 }) }),
            }),
            expect.any(Object),
        );
        expect(client.getMetadataSnapshot()).toMatchObject({ name: 'Updated session', path: '/tmp/home-path' });
    });
});
