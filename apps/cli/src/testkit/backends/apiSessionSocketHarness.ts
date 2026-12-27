import { vi } from 'vitest';
import {
    SESSION_TRANSCRIPT_OBSERVATION_CAPABILITY_EVENT_V1,
    SESSION_TRANSCRIPT_OBSERVATION_CAPABILITY_V1,
    SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1,
    SessionTranscriptObservationV1Schema,
} from '@happier-dev/protocol';

type SocketEventHandler = (...args: unknown[]) => void;

export type ApiSessionSocketStub = {
    id: string;
    connected: boolean;
    on: ReturnType<typeof vi.fn>;
    off: ReturnType<typeof vi.fn>;
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    removeAllListeners: ReturnType<typeof vi.fn>;
    emit: ReturnType<typeof vi.fn>;
    timeout: ReturnType<typeof vi.fn>;
    emitWithAck: ReturnType<typeof vi.fn>;
    volatile: {
        emit: ReturnType<typeof vi.fn>;
    };
    trigger: (event: string, ...args: unknown[]) => void;
    getHandler: (event: string) => SocketEventHandler | undefined;
    getHandlers: (event: string) => SocketEventHandler[];
};

export function resolveApiSessionSocketDefaultAck(event: string, payload: unknown): unknown {
    if (event === 'ping') return { v: 1 };
    if (event === 'update-state') {
        const request = payload as Readonly<{ expectedVersion: number; agentState: string | null }>;
        return {
            result: 'success',
            version: request.expectedVersion + 1,
            agentState: request.agentState,
        };
    }
    if (event === 'update-metadata') {
        const request = payload as Readonly<{ expectedVersion: number; metadata: string | null }>;
        return {
            result: 'success',
            version: request.expectedVersion + 1,
            metadata: request.metadata,
        };
    }
    if (event === 'session-runtime-activity-snapshot') {
        const request = payload as Readonly<{
            sessionId?: unknown;
            mutationId?: unknown;
            snapshot?: Readonly<{ state?: unknown; activeCount?: unknown }>;
        }>;
        return {
            status: 'applied',
            sessionId: request.sessionId,
            mutationId: request.mutationId,
            projection: {
                state: request.snapshot?.state,
                activeCount: request.snapshot?.activeCount,
                observedAt: 1,
                revision: 1,
            },
        };
    }
    return { ok: true, id: 'm1', seq: 1, localId: 'l1' };
}

export function resolveApiSessionTranscriptObservationAck(event: string, payload: unknown): unknown {
    if (event === SESSION_TRANSCRIPT_OBSERVATION_CAPABILITY_EVENT_V1) {
        return { ok: true, capability: SESSION_TRANSCRIPT_OBSERVATION_CAPABILITY_V1 };
    }
    if (event === SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1) {
        const { localId } = SessionTranscriptObservationV1Schema.parse(payload);
        return { ok: true, status: 'observed', id: localId, localId, seq: 1, didWrite: true, ingestedAt: 1 };
    }
    return resolveApiSessionSocketDefaultAck(event, payload);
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

    const socket = {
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
        emit: vi.fn((event: string, ...args: unknown[]) => {
            if (options.emit) return options.emit(event, args, socket);
            const callback = args.at(-1);
            if (event === 'ping' && typeof callback === 'function') {
                callback(resolveApiSessionSocketDefaultAck(event, args[0]));
            }
            return undefined;
        }),
        timeout: vi.fn(() => socket),
        emitWithAck: vi.fn(async (event: string, payload: unknown) => {
            if (options.emitWithAck) {
                return options.emitWithAck(event, payload, socket);
            }
            if (event === 'ping' || event === 'session-runtime-activity-snapshot') {
                return resolveApiSessionSocketDefaultAck(event, payload);
            }
            return options.emitWithAckResult ?? resolveApiSessionSocketDefaultAck(event, payload);
        }),
        volatile: {
            emit: vi.fn(),
        },
        trigger(event: string, ...args: unknown[]) {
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
    mockIo
        .mockImplementationOnce(() => params.userSocket)
        .mockImplementationOnce(() => params.sessionSocket);

    if (params.fallbackSocket) {
        mockIo.mockImplementation(() => params.fallbackSocket);
    }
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

export async function flushApiSessionClientMessageCommitQueue(client: {
    messageCommitQueueTail: Promise<unknown>;
}): Promise<void> {
    await client.messageCommitQueueTail;
}
