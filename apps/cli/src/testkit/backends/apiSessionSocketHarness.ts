import { vi, type Mock } from 'vitest';
import { EventEmitter } from 'node:events';
import type { ManagerOptions } from 'socket.io-client';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { SESSION_PUBLISHER_AUTHORITY_CHECK_EVENT, SESSION_RUNTIME_ACTIVITY_CLOSE_EVENT, SESSION_RUNTIME_ACTIVITY_SNAPSHOT_EVENT, SessionPublisherAuthorityCheckAckSchema, SessionPublisherAuthorityCheckRequestSchema, SessionRuntimeActivityCloseAckSchema, SessionRuntimeActivityCloseRequestSchema, SessionRuntimeActivitySnapshotAckSchema, SessionRuntimeActivitySnapshotRequestSchema } from '@happier-dev/protocol/sessions/runtime/activity/transport';
import { SessionRuntimeActivityProjectionSchema } from '@happier-dev/protocol/sessions/runtime/activity/sessionRuntimeActivity';
import type { SessionRuntimeActivityProjection, SessionTurnMutationV1 } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SessionCreationTargetPreparationResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationTargetPreparationV1';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import {
    SESSION_TRANSCRIPT_OBSERVATION_CAPABILITY_EVENT_V1,
    SESSION_TRANSCRIPT_OBSERVATION_CAPABILITY_V2,
    SESSION_TRANSCRIPT_OBSERVATION_BATCH_EVENT_V1,
    SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1,
    SessionTranscriptObservationBatchAckV1Schema,
    SessionTranscriptObservationBatchInputV1Schema,
    SessionTranscriptObservationAckV1Schema,
    SessionTranscriptObservationCapabilityAckSchema,
    SessionTranscriptObservationCapabilityRequestSchema,
    SessionTranscriptObservationInputSchema,
} from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';

type SocketEventHandler = (...args: unknown[]) => void;
type SocketAnyEventHandler = (event: string, ...args: unknown[]) => void;

/** Socket.IO Manager boundary for connection options and timeout. */
class SocketIoManagerStub extends EventEmitter {
    readonly opts: Partial<ManagerOptions> = {};
    private connectionTimeoutMs: number | false = 20_000;

    timeout(): number | false;
    timeout(value: number | false): this;
    timeout(value?: number | false): number | false | this {
        if (value === undefined) return this.connectionTimeoutMs;
        this.connectionTimeoutMs = value;
        return this;
    }
}

export function createSocketIoManagerStub() {
    return new SocketIoManagerStub();
}

export function createAvailableSessionSpawnMachineSnapshot(
    machineId: string,
    options?: Readonly<{ dataEncryptionKey?: string }>,
) {
    return {
        id: machineId,
        revokedAt: null,
        replacedByMachineId: null,
        dataEncryptionKey: options?.dataEncryptionKey ?? MACHINE_PLAIN_DATA_KEY_MARKER,
        operationProtocolCapabilities: {
            sessionSpawn: { protocolVersions: [1] as const },
        },
        operationProtocolCapabilitiesRevision: 1,
    };
}

export function createSessionCreationTargetPreparationRpcResult(request: Readonly<{ directory?: unknown }>) {
    const directory = request.directory && typeof request.directory === 'object'
        ? request.directory : null;
    return SessionCreationTargetPreparationResultV1Schema.parse({
        ok: true,
        directory: typeof request.directory === 'string' ? request.directory
            : directory && 'kind' in directory && directory.kind === 'path'
                && 'path' in directory && typeof directory.path === 'string' ? directory.path : process.cwd(),
        directoryKind: directory && 'kind' in directory && directory.kind === 'managed' ? 'managed' : 'path',
        directoryCreationRequired: false,
        checkout: null,
    });
}

export function respondToExactMachineSessionSpawnRpc(params: Readonly<{
    event: string;
    args: unknown[];
    machineId: string;
    sessionId: string;
    rpcCodec?: Readonly<{
        decode: (value: unknown) => unknown;
        encode: (value: unknown) => unknown;
    }>;
    onSpawnRequest?: (request: Readonly<Record<string, unknown>>) => void;
}>): boolean {
    if (params.event !== SOCKET_RPC_EVENTS.CALL) return false;
    const [rawCall, rawCallback] = params.args;
    const call = rawCall && typeof rawCall === 'object' && !Array.isArray(rawCall)
        ? rawCall as { method?: unknown; params?: unknown }
        : null;
    const callback = typeof rawCallback === 'function'
        ? rawCallback as (value: unknown) => void
        : null;
    if (!call || !callback) return false;

    const exactMethod = (method: string) => `${params.machineId}:${method}`;
    if (call.method === exactMethod(RPC_METHODS.DAEMON_SESSION_CREATION_PREPARE)
        || call.method === exactMethod(RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT)) {
        const decodedParams = params.rpcCodec?.decode(call.params) ?? call.params;
        const request = decodedParams && typeof decodedParams === 'object' && !Array.isArray(decodedParams)
            ? decodedParams as Readonly<Record<string, unknown>>
            : {};
        const result = createSessionCreationTargetPreparationRpcResult(request);
        callback({ ok: true, result: params.rpcCodec?.encode(result) ?? result });
        return true;
    }

    if (
        call.method === exactMethod(RPC_METHODS.SPAWN_HAPPY_SESSION)
        || call.method === exactMethod(RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE)
    ) {
        const decodedParams = params.rpcCodec?.decode(call.params) ?? call.params;
        const request = decodedParams && typeof decodedParams === 'object' && !Array.isArray(decodedParams)
            ? decodedParams as Readonly<Record<string, unknown>>
            : {};
        params.onSpawnRequest?.(request);
        const result = {
            success: true,
            sessionId: params.sessionId,
            sessionCreationOutcome: {
                disposition: 'created',
                organizationPlacement: { folderId: null, tagIds: [] },
            },
        };
        callback({
            ok: true,
            result: params.rpcCodec?.encode(result) ?? result,
        });
        return true;
    }

    return false;
}

export function createSessionTurnMutationAppliedReceipt(mutation: SessionTurnMutationV1) {
    return {
        v: mutation.v,
        sessionId: mutation.sessionId,
        mutationId: mutation.mutationId,
        ...('turnId' in mutation && mutation.turnId ? { turnId: mutation.turnId } : {}),
        action: mutation.action,
        decision: 'applied' as const,
        observedAt: mutation.observedAt,
        appliedAt: mutation.observedAt + 1,
    };
}

export function createSessionTurnMutationAppliedSocketAck(mutation: SessionTurnMutationV1) {
    return {
        result: 'success' as const,
        applied: true,
        receipt: createSessionTurnMutationAppliedReceipt(mutation),
    };
}

/** Acknowledge the actual transcript producer, preserving its exact local identity. */
export function createSessionTranscriptHomeStub() {
    let sequence = 0;
    const observe = (observation: ReturnType<typeof SessionTranscriptObservationInputSchema.parse>) => {
        sequence += 1;
        return SessionTranscriptObservationAckV1Schema.parse({
            ok: true, status: 'observed', id: `message-${sequence}`, seq: sequence,
            localId: observation.localId, didWrite: true, ingestedAt: observation.updatedAt,
        });
    };
    return Object.freeze({
        answer(event: string, payload: unknown): unknown | null {
            if (event === SESSION_TRANSCRIPT_OBSERVATION_CAPABILITY_EVENT_V1) {
                SessionTranscriptObservationCapabilityRequestSchema.parse(payload);
                return SessionTranscriptObservationCapabilityAckSchema.parse({
                    ok: true, capability: SESSION_TRANSCRIPT_OBSERVATION_CAPABILITY_V2,
                });
            }
            if (event === SESSION_TRANSCRIPT_OBSERVATION_BATCH_EVENT_V1) {
                const batch = SessionTranscriptObservationBatchInputV1Schema.safeParse(payload);
                if (!batch.success) return SessionTranscriptObservationBatchAckV1Schema.parse({ ok: false, error: 'invalid_observation' });
                const acks: ReturnType<typeof SessionTranscriptObservationAckV1Schema.parse>[] = [];
                for (const raw of batch.data.observations) {
                    const observation = SessionTranscriptObservationInputSchema.safeParse(raw);
                    if (!observation.success || observation.data.sessionId !== batch.data.sessionId) {
                        acks.push({ ok: false, error: 'invalid_observation' });
                        break;
                    }
                    acks.push(observe(observation.data));
                }
                return SessionTranscriptObservationBatchAckV1Schema.parse({ ok: true, acks });
            }
            return event === SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1
                ? observe(SessionTranscriptObservationInputSchema.parse(payload)) : null;
        },
    });
}

export function createSessionTurnMutationAppliedHttpResponse(mutation: SessionTurnMutationV1) {
    return {
        status: 200,
        data: {
            success: true as const,
            applied: true,
            receipt: createSessionTurnMutationAppliedReceipt(mutation),
        },
    };
}

/**
 * Answers the Home side of the registered Runtime Activity publisher transport
 * the way the Home's session socket handler does: one monotonic projection
 * revision per Session, `unchanged` when a snapshot repeats, the current
 * publisher fence, and a clean close.
 *
 * A Home always advertises `capabilities.session.runtimeActivity` and
 * `publisherAuthority` (server `resolveSessionProtocolCapabilitiesFeature`), so
 * a fixture that answers those capabilities must also answer these three
 * events: the host Session runtime awaits this settlement before it enters its
 * Session loop, and the durable mutation outbox parks an unanswered Runtime
 * Activity mutation instead of retrying it.
 */
export function createSessionRuntimeActivityHomeStub(options: Readonly<{
    machineId: string;
    committedFenceMs?: number;
    publisherGeneration?: string;
    now?: () => number;
}>): Readonly<{ answer(event: string, payload: unknown): unknown | null }> {
    const projections = new Map<string, SessionRuntimeActivityProjection>();
    const now = options.now ?? (() => Date.now());
    return Object.freeze({
        answer(event: string, payload: unknown): unknown | null {
            if (event === SESSION_RUNTIME_ACTIVITY_SNAPSHOT_EVENT) {
                const request = SessionRuntimeActivitySnapshotRequestSchema.safeParse(payload);
                if (!request.success) {
                    return SessionRuntimeActivitySnapshotAckSchema.parse({
                        status: 'rejected',
                        reason: 'invalid_request',
                    });
                }
                const current = projections.get(request.data.sessionId);
                const unchanged = current !== undefined
                    && current.state === request.data.snapshot.state
                    && current.activeCount === request.data.snapshot.activeCount;
                const projection = unchanged && current
                    ? current
                    : SessionRuntimeActivityProjectionSchema.parse({
                        state: request.data.snapshot.state,
                        activeCount: request.data.snapshot.activeCount,
                        observedAt: now(),
                        revision: (current?.revision ?? 0) + 1,
                    });
                projections.set(request.data.sessionId, projection);
                return SessionRuntimeActivitySnapshotAckSchema.parse({
                    status: unchanged ? 'unchanged' : 'applied',
                    sessionId: request.data.sessionId,
                    mutationId: request.data.mutationId,
                    projection,
                });
            }
            if (event === SESSION_RUNTIME_ACTIVITY_CLOSE_EVENT) {
                const request = SessionRuntimeActivityCloseRequestSchema.safeParse(payload);
                if (!request.success) {
                    return SessionRuntimeActivityCloseAckSchema.parse({
                        status: 'rejected',
                        reason: 'invalid_request',
                    });
                }
                const closed = projections.delete(request.data.sessionId);
                return SessionRuntimeActivityCloseAckSchema.parse({
                    status: closed ? 'closed' : 'already_inactive',
                    sessionId: request.data.sessionId,
                });
            }
            if (event === SESSION_PUBLISHER_AUTHORITY_CHECK_EVENT) {
                const request = SessionPublisherAuthorityCheckRequestSchema.safeParse(payload);
                if (!request.success) {
                    return SessionPublisherAuthorityCheckAckSchema.parse({
                        status: 'rejected',
                        reason: 'invalid_request',
                    });
                }
                return SessionPublisherAuthorityCheckAckSchema.parse({
                    status: 'current',
                    sessionId: request.data.sessionId,
                    publisherPrecondition: {
                        machineId: options.machineId,
                        committedFenceMs: options.committedFenceMs ?? 1,
                        publisherGeneration: options.publisherGeneration ?? '1',
                    },
                });
            }
            return null;
        },
    });
}

export type ApiSessionSocketStub = {
    io: ReturnType<typeof createSocketIoManagerStub>;
    id: string;
    connected: boolean;
    on: Mock;
    off: Mock;
    onAny: Mock;
    offAny: Mock;
    connect: Mock;
    disconnect: Mock;
    close: Mock;
    removeAllListeners: Mock;
    emit: Mock;
    timeout: Mock;
    emitWithAck: Mock;
    volatile: {
        emit: Mock;
    };
    trigger: (event: string, ...args: unknown[]) => void;
    getHandler: (event: string) => SocketEventHandler | undefined;
    getHandlers: (event: string) => SocketEventHandler[];
};

export function resolveApiSessionSocketDefaultAck(event: string, payload: unknown): unknown {
    if (event === 'update-state' || event === 'update-metadata') {
        const request = payload as Readonly<{ expectedVersion: number; agentState?: unknown; metadata?: unknown }>;
        return {
            result: 'success',
            version: request.expectedVersion + 1,
            ...(event === 'update-state' ? { agentState: request.agentState } : { metadata: request.metadata }),
        };
    }
    return { ok: true, id: 'm1', seq: 1, localId: 'l1' };
}

export function createApiSessionSocketStub(options: {
    id?: string;
    connected?: boolean;
    onConnect?: (socket: ApiSessionSocketStub) => void;
    disconnectReason?: string;
    emit?: (
        event: string,
        args: unknown[],
        socket: ApiSessionSocketStub,
    ) => unknown;
    emitWithAckResult?: unknown;
    emitWithAck?: (
        event: string,
        payload: unknown,
        socket: ApiSessionSocketStub,
    ) => Promise<unknown> | unknown;
} = {}): ApiSessionSocketStub {
    const handlers = new Map<string, Set<SocketEventHandler>>();
    const anyHandlers = new Set<SocketAnyEventHandler>();

    const socket = {
        io: createSocketIoManagerStub(),
        id: options.id ?? 'sock-1',
        connected: options.connected ?? false,
        on: vi.fn((event: string, handler: SocketEventHandler) => {
            const listeners = handlers.get(event) ?? new Set<SocketEventHandler>();
            listeners.add(handler);
            handlers.set(event, listeners);
            return socket;
        }),
        off: vi.fn((event: string, handler?: SocketEventHandler) => {
            if (!handler) {
                handlers.delete(event);
                return socket;
            }
            const listeners = handlers.get(event);
            listeners?.delete(handler);
            if (listeners && listeners.size === 0) {
                handlers.delete(event);
            }
            return socket;
        }),
        onAny: vi.fn((handler: SocketAnyEventHandler) => {
            anyHandlers.add(handler);
            return socket;
        }),
        offAny: vi.fn((handler?: SocketAnyEventHandler) => {
            if (handler) anyHandlers.delete(handler);
            else anyHandlers.clear();
            return socket;
        }),
        connect: vi.fn(() => {
            socket.connected = true;
            options.onConnect?.(socket);
            socket.trigger('connect');
            return socket;
        }),
        disconnect: vi.fn(() => {
            socket.connected = false;
            if (options.disconnectReason) {
                socket.trigger('disconnect', options.disconnectReason);
            }
            return socket;
        }),
        close: vi.fn(() => {
            socket.connected = false;
            if (options.disconnectReason) {
                socket.trigger('disconnect', options.disconnectReason);
            }
            return socket;
        }),
        removeAllListeners: vi.fn(() => {
            handlers.clear();
            return socket;
        }),
        emit: vi.fn((event: string, ...args: unknown[]): unknown => options.emit?.(event, args, socket)),
        timeout: vi.fn(() => socket),
        emitWithAck: vi.fn(async (event: string, payload: unknown): Promise<unknown> => {
            if (options.emitWithAck) {
                return options.emitWithAck(event, payload, socket);
            }
            return options.emitWithAckResult ?? resolveApiSessionSocketDefaultAck(event, payload);
        }),
        volatile: {
            emit: vi.fn(),
        },
        trigger(event: string, ...args: unknown[]) {
            if (event !== 'connect' && event !== 'disconnect' && event !== 'connect_error') {
                for (const handler of anyHandlers) handler(event, ...args);
            }
            for (const handler of handlers.get(event) ?? []) {
                handler(...args);
            }
        },
        getHandler(event: string) {
            return [...(handlers.get(event) ?? [])][0];
        },
        getHandlers(event: string) {
            return [...(handlers.get(event) ?? [])];
        },
    };

    return socket;
}

export function bindApiSessionSocketMock(
    mockIo: ReturnType<typeof vi.fn>,
    socket: ApiSessionSocketStub,
): void {
    mockIo.mockReset();
    mockIo.mockImplementation(() => socket);
}

export function bindApiSessionSocketPairMock(
    mockIo: ReturnType<typeof vi.fn>,
    params: Readonly<{
        sessionSocket: ApiSessionSocketStub;
        userSocket: ApiSessionSocketStub;
        fallbackSocket?: ApiSessionSocketStub;
    }>,
): void {
    mockIo.mockReset();
    let createdSessionSocket = false;
    mockIo.mockImplementation((_url: string, options?: { auth?: { clientType?: string } }) => {
        switch (options?.auth?.clientType) {
            case 'user-scoped': return params.userSocket;
            case 'session-scoped': {
                const socket = createdSessionSocket ? params.fallbackSocket ?? params.sessionSocket : params.sessionSocket;
                createdSessionSocket = true;
                return socket;
            }
            default: throw new Error('Expected a Session or Account Socket.IO connection');
        }
    });
}

export function bindApiSessionSocketSequenceMock(
    mockIo: ReturnType<typeof vi.fn>,
    sockets: readonly [ApiSessionSocketStub, ...ApiSessionSocketStub[]],
): void {
    const [firstSocket, ...remainingSockets] = sockets;
    const fallbackSocket = remainingSockets[remainingSockets.length - 1] ?? firstSocket;

    mockIo.mockReset();
    mockIo.mockImplementationOnce(() => firstSocket);

    for (const socket of remainingSockets) {
        mockIo.mockImplementationOnce(() => socket);
    }

    mockIo.mockImplementation(() => fallbackSocket);
}

/**
 * A receiver behind the socket: opens each sealed call and binds its reply to that call, through the real codec.
 * A Plain Account has no key, so its calls and replies travel as they are.
 */
export function createSealedRpcSocketStub(
    encryptionKey: Uint8Array | null,
    respond: (call: Readonly<{ method: string; params: unknown }>) => unknown,
): ApiSessionSocketStub {
    return createApiSessionSocketStub({
        emitWithAck: async (event, payload) => {
            if (event !== SOCKET_RPC_EVENTS.CALL) return resolveApiSessionSocketDefaultAck(event, payload);
            const request = payload as { method: string; params: unknown };
            const { socketRpcCodec } = await import('@happier-dev/sync-client');
            const { resolveSessionRpcContent } = await import('@/session/transport/rpc/sessionRpc');
            const content = resolveSessionRpcContent(encryptionKey === null
                ? { mode: 'plain' } : { ctx: { encryptionKey, encryptionVariant: 'dataKey' } });
            const { params, callId } = await socketRpcCodec.decodeRequestParams(content, request.params, request.method);
            const result = await respond({ method: request.method, params });
            return { ok: true, result: await socketRpcCodec.encodeResponse(content, result, callId) };
        },
    });
}
