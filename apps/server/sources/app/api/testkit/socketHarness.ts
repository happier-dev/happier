import { vi } from "vitest";
import { EventEmitter } from 'node:events';
import type { Server } from 'socket.io';

export function createFakeSocketServerEngine() {
    return Object.assign(new EventEmitter(), { handleUpgrade: vi.fn() });
}

/** Socket.IO room discovery is a network boundary, including its timed form. */
export function createSocketRoomDiscoveryHarness(resolveSockets: (room: string) => Promise<readonly unknown[]>): Server {
    return { engine: createFakeSocketServerEngine(), sockets: { sockets: new Map(), adapter: Object.assign(new EventEmitter(), { rooms: new Map() }) },
        // Domain mutations may publish or evict after commit while RPC peers
        // are substituted. Keep those Socket.IO boundary operations available.
        to: () => ({ emit: () => {}, disconnectSockets: () => {} }),
        in: (room: string) => {
        const discovery = { fetchSockets: () => resolveSockets(room), timeout: (_timeoutMs: number) => discovery };
        return discovery;
    } } as unknown as Server;
}

type SocketHandler = (...args: any[]) => unknown | Promise<unknown>;

type SocketTimeoutEmitter = {
    emitWithAck: (...args: any[]) => Promise<unknown>;
};

export type FakeSocket = {
    connected: boolean;
    nsp?: Readonly<{ server: Server; sockets: ReadonlyMap<string, never> }>;
    data?: Record<string, unknown>;
    id: string;
    handlers: Map<string, SocketHandler>;
    emit: ReturnType<typeof vi.fn>;
    on: (event: string, handler: SocketHandler) => void;
    once: (event: string, handler: SocketHandler) => void;
    timeout: () => SocketTimeoutEmitter;
};

type FakeSocketOverrides = Partial<Omit<FakeSocket, "handlers" | "on">>;

export function createFakeSocket(overrides: FakeSocketOverrides & Required<Pick<FakeSocket, "data">>): FakeSocket & Required<Pick<FakeSocket, "data">>;
export function createFakeSocket(overrides?: FakeSocketOverrides): FakeSocket;
export function createFakeSocket(overrides: FakeSocketOverrides = {}): FakeSocket {
    const handlers = new Map<string, SocketHandler>();
    const socket: FakeSocket = {
        connected: true,
        id: "fake-socket",
        // Socket.IO always gives a connected socket its data object and its namespace's server.
        data: {},
        nsp: { server: createSocketRoomDiscoveryHarness(async () => []), sockets: new Map<string, never>() },
        handlers,
        emit: vi.fn(),
        on(event: string, handler: SocketHandler) {
            handlers.set(event, handler);
        },
        // A one-time listener joins the one already there, as on a real socket.
        once(event: string, handler: SocketHandler) {
            const earlier = handlers.get(event);
            handlers.set(event, earlier ? (...args) => { void earlier(...args); return handler(...args); } : handler);
        },
        timeout() {
            return {
                emitWithAck: async () => {
                    throw new Error("not implemented");
                },
            };
        },
        ...overrides,
    };
    return socket;
}

/** An authenticated present-user socket at the verified transport boundary. */
export function createAuthenticatedFakeSocket(overrides: FakeSocketOverrides = {}) {
    return createFakeSocket({
        ...overrides,
        data: {
            authAuthority: "present_user",
            ...(overrides.data ?? {}),
        },
    });
}

export function getSocketHandler(
    socket: Pick<FakeSocket, "handlers">,
    event: string,
): SocketHandler {
    const handler = socket.handlers.get(event);
    if (!handler) {
        throw new Error(`Missing socket handler for ${event}`);
    }
    return handler;
}

export async function triggerSocketHandler(
    socket: Pick<FakeSocket, "handlers">,
    event: string,
    ...args: any[]
): Promise<void> {
    await getSocketHandler(socket, event)(...args);
}
