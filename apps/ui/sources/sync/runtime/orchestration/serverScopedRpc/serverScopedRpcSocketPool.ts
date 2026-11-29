import { io } from 'socket.io-client';

import { log } from '@/log';
import { ConnectedServiceIdSchema, CONNECTED_SERVICE_READER_SUPPORT_SOCKET_AUTH_FIELD, LIVE_TRANSCRIPT_DISABLED_SOCKET_AUTH_FIELD } from '@happier-dev/protocol';

import { canonicalizeServerUrl } from '@/sync/domains/server/url/serverUrlCanonical';
import { resolveSocketIoTransports } from '@/sync/runtime/socketIoTransports';
import { applyUiClientUpgradeRequired } from '@/sync/runtime/clientCompatibility/uiClientUpgradeRequired';
import {
    startServerReachabilitySupervisor,
    subscribeServerReachabilityNetworkAllowed,
    waitForServerReachable,
} from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';

import type { ScopedSocketClient, ScopedSocketConnectParams } from './serverScopedRpcTypes';
import { DEFAULT_SERVER_SCOPED_RPC_TIMEOUT_MS } from './serverScopedRpcTypes';

type SocketLike = Readonly<{
    connected: boolean;
    connect: () => void;
    disconnect: () => void;
    on: (event: string, cb: (...args: any[]) => void) => void;
    off: (event: string, cb: (...args: any[]) => void) => void;
    timeout: (ms: number) => { emitWithAck: (event: string, payload: any) => Promise<unknown> };
    emitWithAck: (event: string, payload: any) => Promise<unknown>;
    emit: (event: string, payload: any) => void;
}>;

type ReachabilityDeps = Readonly<{
    startReachability: (params: Readonly<{ serverUrl: string; token: string }>) => Promise<void>;
    waitForReachable: (params: Readonly<{ serverUrl: string; token: string; timeoutMs: number }>) => Promise<void>;
    subscribeNetworkAllowed: (listener: (allowed: boolean) => void) => () => void;
}>;

type Deps = Readonly<{
    createSocket: (params: Readonly<{ serverUrl: string; token: string }>) => SocketLike;
    reachability: ReachabilityDeps;
    now: () => number;
    readIdleDisconnectMs: () => number;
}>;

type PoolEntry = {
    serverUrl: string;
    token: string;
    socket: SocketLike;
    inUseCount: number;
    connectInFlight: Promise<void> | null;
    idleDisconnectTimer: ReturnType<typeof setTimeout> | null;
};

const GLOBAL_TOKEN_CACHE_KEY_BY_TOKEN_KEY = '__HAPPIER_GLOBAL_SCOPED_RPC_TOKEN_CACHE_KEY_BY_TOKEN__';
const GLOBAL_TOKEN_CACHE_KEY_MAX_ENTRIES = 512;

function getGlobalTokenCacheHost(): Record<string, unknown> {
    const g = globalThis as unknown as Record<string, unknown>;
    const p = typeof process !== 'undefined' ? (process as unknown) : null;
    if (p && typeof p === 'object') return p as Record<string, unknown>;
    const gp = g.process;
    if (gp && typeof gp === 'object') return gp as Record<string, unknown>;
    return g;
}

function getGlobalTokenCacheKeyByToken(): Map<string, string> {
    const host = getGlobalTokenCacheHost();
    const existing = host[GLOBAL_TOKEN_CACHE_KEY_BY_TOKEN_KEY];
    if (existing && Object.prototype.toString.call(existing) === '[object Map]') {
        return existing as Map<string, string>;
    }
    const created = new Map<string, string>();
    host[GLOBAL_TOKEN_CACHE_KEY_BY_TOKEN_KEY] = created;
    return created;
}

function getOrCreateTokenCacheKey(token: string): string {
    const tokenCacheKeyByToken = getGlobalTokenCacheKeyByToken();
    let key = tokenCacheKeyByToken.get(token);
    if (key) {
        tokenCacheKeyByToken.delete(token);
        tokenCacheKeyByToken.set(token, key);
        return key;
    }

    const cryptoAny = (globalThis as any).crypto as { randomUUID?: () => string } | undefined;
    key =
        typeof cryptoAny?.randomUUID === 'function'
            ? cryptoAny.randomUUID()
            : `tk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
    tokenCacheKeyByToken.set(token, key);

    while (tokenCacheKeyByToken.size > GLOBAL_TOKEN_CACHE_KEY_MAX_ENTRIES) {
        const oldest = tokenCacheKeyByToken.keys().next();
        if (oldest.done) break;
        tokenCacheKeyByToken.delete(oldest.value);
    }

    return key;
}

function normalizeServerUrl(raw: unknown): string {
    const input = String(raw ?? '').trim();
    const canonical = canonicalizeServerUrl(input);
    return (canonical || input).replace(/\/+$/, '');
}

function readScopedRpcSocketIdleDisconnectMsFromEnv(): number {
    const raw = String(process.env.EXPO_PUBLIC_HAPPIER_SCOPED_RPC_SOCKET_IDLE_DISCONNECT_MS ?? '').trim();
    if (!raw) return 5_000;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed < 0) return 5_000;
    return parsed;
}

async function connectSocketWithTimeout(
    socket: SocketLike,
    timeoutMs: number,
    signal?: AbortSignal,
    options?: Readonly<{ resetOnTimeout?: boolean }>,
): Promise<void> {
    if (signal?.aborted) throw new Error('Scoped RPC socket connection aborted');
    if (socket.connected) return;
    // The background-task wrapper disconnects its socket in its own abort/failure handling,
    // so it opts out of the timeout reset to avoid a second disconnect.
    const resetOnTimeout = options?.resetOnTimeout !== false;
    await new Promise<void>((resolve, reject) => {
        let settled = false;
        // A timed-out attempt can leave Socket.IO's Manager mid-handshake (engine readyState
        // "opening") when the underlying request died without an error event - the Android
        // background-freeze failure mode. Socket.connect() is a no-op while the Manager is
        // "opening" or "open", so a reused pooled entry would wait for events that never arrive
        // and time out on every later acquire. Reset only when the caller does not own the
        // socket's lifetime: pooled entries are reused and nothing else disconnects them on
        // failure, while signal-carrying (background-task) callers disconnect in their own
        // abort/failure handling - resetting there would double their disconnect.
        const resetSocketForNextAttempt = () => {
            try {
                socket.disconnect();
            } catch (error) {
                log.log(`[serverScopedRpcSocketPool] Failed to reset socket after connect failure: ${error instanceof Error ? error.message : String(error)}`);
            }
        };
        const timeoutId = setTimeout(() => {
            if (settled) return;
            settled = true;
            cleanup();
            if (resetOnTimeout) resetSocketForNextAttempt();
            reject(new Error('Scoped RPC socket connection timeout'));
        }, Math.max(1, timeoutMs));

        const cleanup = () => {
            clearTimeout(timeoutId);
            socket.off('connect', onConnect);
            socket.off('connect_error', onConnectError);
            signal?.removeEventListener('abort', onAbort);
        };

        const onConnect = () => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve();
        };

        const onConnectError = (error: unknown) => {
            if (settled) return;
            applyUiClientUpgradeRequired(error);
            settled = true;
            cleanup();
            reject(error instanceof Error ? error : new Error('Scoped RPC socket connection failed'));
        };

        const onAbort = () => {
            if (settled) return;
            settled = true;
            cleanup();
            // No reset here: a caller that passed an abort signal owns the socket's lifetime
            // and disconnects it in its own abort/failure handling.
            reject(new Error('Scoped RPC socket connection aborted'));
        };

        socket.on('connect', onConnect);
        socket.on('connect_error', onConnectError);
        signal?.addEventListener('abort', onAbort, { once: true });
        try {
            socket.connect();
        } catch (error) {
            onConnectError(error);
        }
    });
}

export function createServerScopedRpcSocketPool(overrides?: Partial<Deps>): Readonly<{
    acquire: (params: ScopedSocketConnectParams) => Promise<ScopedSocketClient>;
    stopAll: () => Promise<void>;
    resetForTests: () => void;
}> {
    const deps: Deps = {
        createSocket: overrides?.createSocket ?? ((params) => {
            const transports = resolveSocketIoTransports();
            return io(params.serverUrl, {
                path: '/v1/updates/',
                auth: {
                    [CONNECTED_SERVICE_READER_SUPPORT_SOCKET_AUTH_FIELD]: ConnectedServiceIdSchema.options,
                    token: params.token,
                    clientType: 'user-scoped' as const,
                    clientPurpose: 'scoped-rpc' as const,
                    // This connection does not consume live transcript frames.
                    [LIVE_TRANSCRIPT_DISABLED_SOCKET_AUTH_FIELD]: true,
                },
                forceNew: true,
                ...(transports ? { transports } : null),
                reconnection: false,
                withCredentials: false,
                autoConnect: false,
            }) as unknown as SocketLike;
        }),
        reachability: overrides?.reachability ?? {
            startReachability: async (params) => {
                await startServerReachabilitySupervisor({ serverUrl: params.serverUrl, token: params.token });
            },
            waitForReachable: async (params) => {
                await waitForServerReachable({
                    serverUrl: params.serverUrl,
                    token: params.token,
                    timeoutMs: params.timeoutMs,
                });
            },
            subscribeNetworkAllowed: subscribeServerReachabilityNetworkAllowed,
        },
        now: overrides?.now ?? (() => Date.now()),
        readIdleDisconnectMs: overrides?.readIdleDisconnectMs ?? readScopedRpcSocketIdleDisconnectMsFromEnv,
    };

    const entriesByKey = new Map<string, PoolEntry>();
    let detachNetworkAllowedListener: (() => void) | null = null;

    const buildKey = (serverUrl: string, token: string) => `${serverUrl}::${getOrCreateTokenCacheKey(token)}`;

    const stopEntrySocket = async (entry: PoolEntry): Promise<void> => {
        if (entry.idleDisconnectTimer) {
            clearTimeout(entry.idleDisconnectTimer);
            entry.idleDisconnectTimer = null;
        }
        try {
            entry.socket.disconnect();
        } catch {
            // ignore
        }
    };

    const scheduleIdleDisconnect = (entry: PoolEntry): void => {
        if (entry.inUseCount > 0) return;
        const idleMs = Math.max(0, deps.readIdleDisconnectMs());
        if (entry.idleDisconnectTimer) {
            clearTimeout(entry.idleDisconnectTimer);
            entry.idleDisconnectTimer = null;
        }
        if (idleMs === 0) {
            void stopEntrySocket(entry);
            return;
        }
        entry.idleDisconnectTimer = setTimeout(() => {
            entry.idleDisconnectTimer = null;
            if (entry.inUseCount > 0) return;
            void stopEntrySocket(entry);
        }, idleMs);
    };

    const getOrCreateEntry = (serverUrl: string, token: string): PoolEntry => {
        const key = buildKey(serverUrl, token);
        const existing = entriesByKey.get(key);
        if (existing) return existing;

        const socket = deps.createSocket({ serverUrl, token });
        const entry: PoolEntry = {
            serverUrl,
            token,
            socket,
            inUseCount: 0,
            connectInFlight: null,
            idleDisconnectTimer: null,
        };

        socket.on('connect_error', (error: unknown) => {
            applyUiClientUpgradeRequired(error);
        });

        entriesByKey.set(key, entry);
        return entry;
    };

    const ensureConnected = async (entry: PoolEntry, timeoutMs: number): Promise<void> => {
        if (entry.socket.connected) return;
        if (entry.connectInFlight) {
            await entry.connectInFlight;
            return;
        }
        const run = (async () => {
            await deps.reachability.startReachability({ serverUrl: entry.serverUrl, token: entry.token });
            await deps.reachability.waitForReachable({ serverUrl: entry.serverUrl, token: entry.token, timeoutMs });
            await connectSocketWithTimeout(entry.socket, timeoutMs);
        })();
        entry.connectInFlight = run;
        try {
            await run;
        } finally {
            if (entry.connectInFlight === run) {
                entry.connectInFlight = null;
            }
        }
    };

    const acquire = async (params: ScopedSocketConnectParams): Promise<ScopedSocketClient> => {
        const serverUrl = normalizeServerUrl(params.serverUrl);
        const token = String(params.token ?? '');
        const timeoutMs = typeof params.timeoutMs === 'number' && params.timeoutMs > 0 ? params.timeoutMs : DEFAULT_SERVER_SCOPED_RPC_TIMEOUT_MS;
        if (!serverUrl) {
            throw new Error('Missing server URL');
        }
        if (!token) {
            throw new Error('Missing token');
        }

        if (params.networkMode === 'background-task') {
            // OS-dispatched work owns this socket until the caller's finally block.
            // Reuse authentication/connection setup, but not foreground supervision
            // or pooled idle retention. Never toggle the app-wide network gate.
            if (params.signal?.aborted) throw new Error('Scoped RPC socket connection aborted');
            const socket = deps.createSocket({ serverUrl, token });
            let disconnected = false;
            const disconnect = () => {
                if (disconnected) return;
                disconnected = true;
                params.signal?.removeEventListener('abort', disconnect);
                socket.disconnect();
            };
            // Attach for the whole caller-owned lifetime, not just connection.
            // A stalled encryption await must not keep this socket alive.
            params.signal?.addEventListener('abort', disconnect, { once: true });
            try {
                await connectSocketWithTimeout(socket, timeoutMs, params.signal, { resetOnTimeout: false });
                if (params.signal?.aborted) throw new Error('Scoped RPC socket connection aborted');
            } catch (error) {
                disconnect();
                throw error;
            }
            return {
                timeout: (ms: number) => socket.timeout(ms),
                emitWithAck: (event: string, payload: any) => socket.emitWithAck(event, payload),
                emit: (event: string, payload: any) => socket.emit(event, payload),
                disconnect,
            };
        }

        const entry = getOrCreateEntry(serverUrl, token);
        entry.inUseCount += 1;
        if (entry.idleDisconnectTimer) {
            clearTimeout(entry.idleDisconnectTimer);
            entry.idleDisconnectTimer = null;
        }

        let released = false;
        const releaseOnce = () => {
            if (released) return;
            released = true;
            entry.inUseCount = Math.max(0, entry.inUseCount - 1);
            scheduleIdleDisconnect(entry);
        };

        try {
            await ensureConnected(entry, timeoutMs);
        } catch (error) {
            releaseOnce();
            throw error;
        }

        return {
            timeout: (ms: number) => entry.socket.timeout(ms),
            emitWithAck: (event: string, payload: any) => entry.socket.emitWithAck(event, payload),
            emit: (event: string, payload: any) => entry.socket.emit(event, payload),
            disconnect: () => releaseOnce(),
        };
    };

    const stopAll = async (): Promise<void> => {
        const entries = Array.from(entriesByKey.values());
        await Promise.allSettled(entries.map(async (entry) => {
            entry.inUseCount = 0;
            await stopEntrySocket(entry);
        }));
    };

    const resetForTests = () => {
        detachNetworkAllowedListener?.();
        detachNetworkAllowedListener = null;
        for (const entry of entriesByKey.values()) {
            if (entry.idleDisconnectTimer) clearTimeout(entry.idleDisconnectTimer);
        }
        entriesByKey.clear();
    };

    detachNetworkAllowedListener = deps.reachability.subscribeNetworkAllowed((allowed) => {
        if (allowed) return;
        void stopAll();
    });

    return { acquire, stopAll, resetForTests };
}

export const serverScopedRpcSocketPool = createServerScopedRpcSocketPool();
