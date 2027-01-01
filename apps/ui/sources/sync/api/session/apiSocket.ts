import { Socket } from 'socket.io-client';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { Encryption } from '@/sync/encryption/encryption';
import { observeServerTimestamp } from '@/sync/runtime/time';
import { createRpcCallError, interpretRpcResult } from '@/sync/runtime/rpcErrors';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { serverFetch, StaleServerGenerationError, type ServerReadRequestInit } from '@/sync/http/client';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { resolveSocketIoTransports } from '@/sync/runtime/socketIoTransports';
import { createOpaqueTokenCacheKey } from '@/sync/runtime/opaqueTokenCacheKey';
import { syncPerformanceTelemetry } from '@/sync/runtime/syncPerformanceTelemetry';
import { storage } from '@/sync/domains/state/storage';
import { canonicalizeServerUrl, createServerUrlComparableKey } from '@/sync/domains/server/url/serverUrlCanonical';
import {
    type ManagedConnectionState,
    type ManagedConnectionSupervisor,
    type ManagedConnectionTransport,
    type TransportDisconnectEvent,
} from '@happier-dev/connection-supervisor';
import { createSyncSocketTransport } from '@/sync/api/session/connection/createSyncSocketTransport';
import { createSocketConnectionSupervisor } from '@/sync/runtime/connectivity/createSocketConnectionSupervisor';
import {
    reportServerRestarting,
    startServerReachabilitySupervisor,
    stopServerReachabilitySupervisor,
    subscribeServerReachabilityState,
} from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import { createNotAuthenticatedError } from '@/sync/runtime/connectivity/authErrors';
import { isRetryOfKnownFailure } from '@/sync/runtime/connectivity/isRetryOfKnownFailure';
import { isSocketIoAckTimeoutError } from '@happier-dev/protocol/rpcErrors';
import { raceSocketIoAckTimeout } from '@/sync/runtime/socketIoAckTimeout';
import type { SocketRpcAuthorizationContext } from '@happier-dev/protocol/rpc';
import { t } from '@/text';

const STATIC_EXPO_PUBLIC_HAPPIER_SOCKET_ACK_AUTH_SETTLE_TIMEOUT_MS =
    process.env.EXPO_PUBLIC_HAPPIER_SOCKET_ACK_AUTH_SETTLE_TIMEOUT_MS;
const SOCKET_PLANNED_RESTART_PROBE_DELAY_MS = 250;

function readSocketAckAuthSettleTimeoutMs(): number {
    const raw = String(STATIC_EXPO_PUBLIC_HAPPIER_SOCKET_ACK_AUTH_SETTLE_TIMEOUT_MS ?? '').trim();
    if (!raw) return 250;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed)) return 250;
    return Math.max(0, Math.min(5_000, parsed));
}

function readSocketPlannedRestartProbeDelayMs(payload: unknown): number {
    if (typeof payload !== 'object' || payload === null) {
        return SOCKET_PLANNED_RESTART_PROBE_DELAY_MS;
    }
    const raw = (payload as { retryAfterMs?: unknown }).retryAfterMs;
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0
        ? Math.min(SOCKET_PLANNED_RESTART_PROBE_DELAY_MS, Math.floor(raw))
        : SOCKET_PLANNED_RESTART_PROBE_DELAY_MS;
}

function readSessionEncryptionModeFromLocalState(sessionId: string): 'plain' | 'e2ee' | null {
    const sid = String(sessionId ?? '').trim();
    if (!sid) return null;
    try {
        const state: any = storage.getState();
        const row = state?.sessions?.[sid] ?? null;
        if (!row || typeof row !== 'object') return null;
        if (row.encryptionMode === 'plain') return 'plain';
        if (row.encryptionMode === 'e2ee') return 'e2ee';
        return null;
    } catch {
        return null;
    }
}

const GLOBAL_IN_FLIGHT_HTTP_REQUESTS_KEY = '__HAPPIER_GLOBAL_IN_FLIGHT_HTTP_REQUESTS_BY_KEY__';
const GLOBAL_TOKEN_CACHE_KEY_BY_TOKEN_KEY = '__HAPPIER_GLOBAL_TOKEN_CACHE_KEY_BY_TOKEN__';
const GLOBAL_TOKEN_CACHE_KEY_MAX_ENTRIES = 512;

function getInFlightHttpRequestsHost(): Record<string, unknown> {
    // Vitest module isolation can evaluate the same module graph under separate `globalThis` realms.
    // When available, prefer `process` as a stable cross-realm anchor so we still de-dupe in-flight
    // HTTP requests across module instances.
    const g = globalThis as unknown as Record<string, unknown>;
    // Prefer the Node global `process` symbol when present; `globalThis.process` may be a realm-local
    // shim/proxy under certain test runners.
    const p = typeof process !== 'undefined' ? (process as unknown) : null;
    if (p && typeof p === 'object') return p as Record<string, unknown>;

    const gp = g.process;
    if (gp && typeof gp === 'object') return gp as Record<string, unknown>;

    return g;
}

function getGlobalTokenCacheKeyByToken(): Map<string, string> {
    const host = getInFlightHttpRequestsHost();
    const existing = host[GLOBAL_TOKEN_CACHE_KEY_BY_TOKEN_KEY];
    // Cross-realm: `instanceof Map` can fail when the Map was created in a different JS realm.
    if (existing && Object.prototype.toString.call(existing) === '[object Map]') {
        return existing as Map<string, string>;
    }
    const created = new Map<string, string>();
    host[GLOBAL_TOKEN_CACHE_KEY_BY_TOKEN_KEY] = created;
    return created;
}

function getOrCreateTokenCacheKey(token: string): string {
    // Avoid using the raw token in cache keys (accidental leaks in error/debug output).
    const tokenCacheKeyByToken = getGlobalTokenCacheKeyByToken();
    let key = tokenCacheKeyByToken.get(token);
    if (key) {
        // Refresh LRU ordering.
        tokenCacheKeyByToken.delete(token);
        tokenCacheKeyByToken.set(token, key);
        return key;
    }

    key = createOpaqueTokenCacheKey();
    tokenCacheKeyByToken.set(token, key);

    while (tokenCacheKeyByToken.size > GLOBAL_TOKEN_CACHE_KEY_MAX_ENTRIES) {
        const oldest = tokenCacheKeyByToken.keys().next();
        if (oldest.done) break;
        tokenCacheKeyByToken.delete(oldest.value);
    }

    return key;
}

function getGlobalInFlightHttpRequestsByKey(): Map<string, Promise<Response>> {
    const host = getInFlightHttpRequestsHost();
    const existing = host[GLOBAL_IN_FLIGHT_HTTP_REQUESTS_KEY];
    // Cross-realm: `instanceof Map` can fail when the Map was created in a different JS realm.
    if (existing && Object.prototype.toString.call(existing) === '[object Map]') {
        return existing as Map<string, Promise<Response>>;
    }
    const created = new Map<string, Promise<Response>>();
    host[GLOBAL_IN_FLIGHT_HTTP_REQUESTS_KEY] = created;
    return created;
}

function buildSocketRpcCallPayload(params: Readonly<{
    method: string;
    payload: unknown;
    timeoutMs?: number;
    authorization?: SocketRpcAuthorizationContext;
}>): Readonly<{ method: string; params: unknown; timeoutMs?: number; authorization?: SocketRpcAuthorizationContext }> {
    const authorization = params.authorization
        ? { authorization: params.authorization }
        : {};
    if (typeof params.timeoutMs === 'number' && params.timeoutMs > 0) {
        return {
            method: params.method,
            params: params.payload,
            timeoutMs: params.timeoutMs,
            ...authorization,
        };
    }
    return {
        method: params.method,
        params: params.payload,
        ...authorization,
    };
}

//
// Types
//

export interface SyncSocketConfig {
    endpoint: string;
    token: string;
}

export interface SyncSocketState {
    isConnected: boolean;
    connectionStatus: 'disconnected' | 'connecting' | 'connected' | 'error';
    lastError: Error | null;
}

export type SyncSocketListener = (state: SyncSocketState) => void;

//
// Main Class
//

class ApiSocket {

    // State
    private socket: Socket | null = null;
    private readonly pendingSocketAcks = new Set<(reason: Error) => void>();
    private socketTransportKey: string | null = null;
    private config: SyncSocketConfig | null = null;
    private encryption: Encryption | null = null;
    private messageHandlers: Map<string, (data: any) => void> = new Map();
    private reconnectedListeners: Set<() => void> = new Set();
    private statusListeners: Set<(status: 'disconnected' | 'connecting' | 'connected' | 'error') => void> = new Set();
    private connectionStateListeners: Set<(state: ManagedConnectionState) => void> = new Set();
    private errorListeners: Set<(error: Error | null) => void> = new Set();
    private currentStatus: 'disconnected' | 'connecting' | 'connected' | 'error' = 'disconnected';
    private currentConnectionState: ManagedConnectionState = {
        phase: 'idle',
        reason: null,
        attempt: 0,
        nextRetryAt: null,
        lastConnectedAt: null,
        lastDisconnectedAt: null,
        lastErrorMessage: null,
    };
    private inFlightHttpRequestsByKey: Map<string, Promise<Response>> = getGlobalInFlightHttpRequestsByKey();
    private hasConnectedOnce = false;
    private pendingReconnectNotification = false;
    private reachabilityUnsubscribe: (() => void) | null = null;
    private reachabilityServerUrl: string | null = null;
    private socketTransport: ManagedConnectionTransport | null = null;
    private socketSupervisor: ManagedConnectionSupervisor | null = null;
    private detachSocketTransportListeners: Array<() => void> = [];

    //
    // Initialization
    //

    initialize(config: SyncSocketConfig, encryption: Encryption) {
        this.config = config;
        this.encryption = encryption;
        this.connect();
    }

    //
    // Connection Management
    //

    connect() {
        if (!this.config) {
            return;
        }
        const endpoint = this.config.endpoint;
        const token = this.config.token;
        const serverUrl = canonicalizeServerUrl(endpoint) || endpoint;

        if (this.reachabilityUnsubscribe && this.reachabilityServerUrl && this.reachabilityServerUrl !== serverUrl) {
            this.stopSocketSupervisor();
            const previousServerUrl = this.reachabilityServerUrl;
            this.reachabilityUnsubscribe();
            this.reachabilityUnsubscribe = null;
            this.reachabilityServerUrl = null;
            void stopServerReachabilitySupervisor(previousServerUrl);
        }

        if (!this.reachabilityUnsubscribe) {
            this.reachabilityServerUrl = serverUrl;
            this.reachabilityUnsubscribe = subscribeServerReachabilityState(serverUrl, (state) => {
                this.applyManagedConnectionState(state);
                this.handleReachabilityStateChange(state);
            });
        }

        void startServerReachabilitySupervisor({ serverUrl, token });
    }

    disconnect() {
        const previousServerUrl = this.reachabilityServerUrl;
        this.reachabilityUnsubscribe?.();
        this.reachabilityUnsubscribe = null;
        this.reachabilityServerUrl = null;
        this.stopSocketSupervisor();
        if (previousServerUrl) {
            void stopServerReachabilitySupervisor(previousServerUrl);
        }
        // Intentional disconnects (app backgrounding, server switch, logout) must not be treated as a "reconnect".
        // Reset these flags so the next successful connect becomes a new baseline (no onReconnected callback).
        this.hasConnectedOnce = false;
        this.pendingReconnectNotification = false;
        this.retireSocketTransport();
        // Unsubscribing above means the supervisor's own teardown state can no longer reach our listeners, so
        // the last state we published would stay `online` for the whole background window. Consumers would then
        // read "endpoint online, socket down" on resume and surface it as a server outage. A diagnosed problem
        // (offline / auth_failed) is left untouched: an intentional teardown must not erase it either.
        if (this.currentConnectionState.phase === 'online' || this.currentConnectionState.phase === 'connecting') {
            this.applyManagedConnectionState({
                ...this.currentConnectionState,
                phase: 'shutting_down',
                lastDisconnectedAt: Date.now(),
            });
        }
        this.updateStatus('disconnected');
    }

    //
    // Listener Management
    //

    onReconnected = (listener: () => void) => {
        this.reconnectedListeners.add(listener);
        return () => this.reconnectedListeners.delete(listener);
    };

    onStatusChange = (listener: (status: 'disconnected' | 'connecting' | 'connected' | 'error') => void) => {
        this.statusListeners.add(listener);
        // Immediately notify with current status
        listener(this.currentStatus);
        return () => this.statusListeners.delete(listener);
    };

    onConnectionStateChange = (listener: (state: ManagedConnectionState) => void) => {
        this.connectionStateListeners.add(listener);
        listener(this.currentConnectionState);
        return () => this.connectionStateListeners.delete(listener);
    };

    onError = (listener: (error: Error | null) => void) => {
        this.errorListeners.add(listener);
        return () => this.errorListeners.delete(listener);
    };

    //
    // Message Handling
    //

    onMessage(event: string, handler: (data: any) => void) {
        this.messageHandlers.set(event, handler);
        return () => this.messageHandlers.delete(event);
    }

    offMessage(event: string, handler: (data: any) => void) {
        this.messageHandlers.delete(event);
    }

    /**
     * RPC call for sessions - uses session-specific encryption
     */
    async sessionRPC<R, A>(
        sessionId: string,
        method: string,
        params: A,
        options?: { timeoutMs?: number | null; onIssued?: () => void },
    ): Promise<R> {
        const sessionEncryptionMode = readSessionEncryptionModeFromLocalState(sessionId);
        const usePlaintextParams = sessionEncryptionMode === 'plain';
        const sessionEncryption = usePlaintextParams ? null : this.encryption?.getSessionEncryption(sessionId);
        if (!usePlaintextParams && !sessionEncryption) throw new Error(`Session encryption not found for ${sessionId}`);
        const scmDebug =
            __DEV__
            && process.env.EXPO_PUBLIC_HAPPIER_DEBUG_SCM_RPC === 'true'
            && method.startsWith('scm.');
        if (scmDebug) {
            // eslint-disable-next-line no-console
            console.log('[SCM_RPC][call]', { sessionId, method });
        }

        let encryptedParams: unknown = params;
        if (!usePlaintextParams) {
            if (!sessionEncryption) throw new Error(`Session encryption not found for ${sessionId}`);
            encryptedParams = await sessionEncryption.encryptRaw(params);
        }
        const result: any = await this.emitWithAck(
            SOCKET_RPC_EVENTS.CALL,
            buildSocketRpcCallPayload({
                method: `${sessionId}:${method}`,
                payload: encryptedParams,
                timeoutMs: typeof options?.timeoutMs === 'number' ? options.timeoutMs : undefined,
            }),
            options,
        );
        if (scmDebug) {
            const rawResult = result?.result;
            // eslint-disable-next-line no-console
            console.log('[SCM_RPC][ack]', {
                method,
                ok: Boolean(result?.ok),
                error: typeof result?.error === 'string' ? result.error : null,
                errorCode: typeof result?.errorCode === 'string' ? result.errorCode : null,
                resultType: typeof rawResult,
                resultIsArray: Array.isArray(rawResult),
                resultLength: typeof rawResult === 'string' ? rawResult.length : null,
            });
        }

        if (result.ok) {
            if (usePlaintextParams) return interpretRpcResult(result.result) as R;
            if (!sessionEncryption) throw new Error(`Session encryption not found for ${sessionId}`);
            const decrypted = await sessionEncryption.decryptRaw(result.result);
            if (scmDebug) {
                // eslint-disable-next-line no-console
                console.log('[SCM_RPC][decrypt]', {
                    method,
                    decryptedType: decrypted === null ? 'null' : typeof decrypted,
                    hasSuccessField: Boolean(decrypted && typeof decrypted === 'object' && 'success' in decrypted),
                    success: Boolean(
                        decrypted
                        && typeof decrypted === 'object'
                        && typeof (decrypted as { success?: unknown }).success === 'boolean'
                        && (decrypted as { success: boolean }).success
                    ),
                });
            }
            return interpretRpcResult(decrypted) as R;
        }
        throw createRpcCallError({
            error: typeof result.error === 'string' ? result.error : 'RPC call failed',
            errorCode: typeof result.errorCode === 'string' ? result.errorCode : undefined,
        });
    }

    /**
     * RPC call for machines - uses legacy/global encryption (for now)
     */
    async machineRPC<R, A>(
        machineId: string,
        method: string,
        params: A,
        options?: {
            timeoutMs?: number;
            authorization?: SocketRpcAuthorizationContext;
            onIssued?: () => void;
        },
    ): Promise<R> {
        const machineEncryption = this.encryption?.getMachineEncryption(machineId);
        if (!machineEncryption) {
            throw createRpcCallError({ error: t('errors.machineRpcDecryptionFailed'), errorCode: 'machine_rpc_context_unavailable' });
        }

        const result: any = await this.emitWithAck(
            SOCKET_RPC_EVENTS.CALL,
            buildSocketRpcCallPayload({
                method: `${machineId}:${method}`,
                payload: await machineEncryption.encodeRpcPayload(params),
                timeoutMs: options?.timeoutMs,
                authorization: options?.authorization,
            }),
            options,
        );

        if (result.ok) {
            return await machineEncryption.decodeRpcResult(result.result) as R;
        }
        throw createRpcCallError({
            error: typeof result.error === 'string' ? result.error : 'RPC call failed',
            errorCode: typeof result.errorCode === 'string' ? result.errorCode : undefined,
        });
    }

    send(event: string, data: any) {
        this.socket!.emit(event, data);
        return true;
    }

    async emitWithAck<T = any>(
        event: string,
        data: any,
        opts?: { timeoutMs?: number | null; onIssued?: () => void },
    ): Promise<T> {
        if (this.currentConnectionState.phase === 'auth_failed') {
            throw createNotAuthenticatedError();
        }
        const socket = this.socket;
        if (!socket) {
            throw new Error('Socket not connected');
        }
        const timeoutMs = opts?.timeoutMs;
        let cancel!: (reason: Error) => void;
        try {
            const ack = new Promise<T>((resolve, reject) => {
                cancel = reject;
                this.pendingSocketAcks.add(cancel);
                opts?.onIssued?.();
                if (!this.pendingSocketAcks.has(cancel)) return;
                const emission = typeof timeoutMs === 'number' && timeoutMs > 0
                    ? socket.timeout(timeoutMs)
                    : socket;
                (emission.emitWithAck(event, data) as Promise<T>).then(resolve, reject);
            });
            return await raceSocketIoAckTimeout(ack, timeoutMs ?? undefined);
        } catch (error) {
            throw await this.coerceAckTimeoutAuthError(error);
        } finally {
            this.pendingSocketAcks.delete(cancel);
        }
    }

    //
    // HTTP Requests
    //

    request(path: string, options?: ServerReadRequestInit): Promise<Response>;
    /** Consume the response body while HTTP cancellation and the initiating Home scope remain enforced. */
    request<T>(path: string, options: ServerReadRequestInit | undefined, consumeResponse: (response: Response) => Promise<T>): Promise<T>;
    async request<T>(path: string, options?: ServerReadRequestInit, consumeResponse?: (response: Response) => Promise<T>): Promise<Response | T> {
        if (!this.config) {
            throw new Error('SyncSocket not initialized');
        }
        const snapshot = getActiveServerSnapshot();
        const endpointComparableKey = createServerUrlComparableKey(this.config.endpoint);
        const activeServerComparableKey = createServerUrlComparableKey(snapshot.serverUrl);
        const serverLookupOptions =
            endpointComparableKey
            && activeServerComparableKey
            && endpointComparableKey === activeServerComparableKey
            && snapshot.serverId
                ? { serverId: snapshot.serverId }
                : undefined;

        const credentials = await TokenStorage.getCredentialsForServerUrl(this.config.endpoint, serverLookupOptions);
        if (!credentials) {
            throw new Error('No authentication credentials');
        }

        const url = `${this.config.endpoint}${path}`;
        const method = String(options?.method ?? 'GET').toUpperCase();
        const hasBody = options?.body != null;
        const hasSignal = Boolean(options?.signal);
        const headers = new Headers(options?.headers);
        headers.set('Authorization', `Bearer ${credentials.token}`);

        const validateResponseScope = () => {
            const current = getActiveServerSnapshot();
            if (current.generation !== snapshot.generation || current.serverId !== snapshot.serverId) {
                throw new StaleServerGenerationError();
            }
        };
        const observeResponse = (response: Response) => {
            validateResponseScope();
            // Best-effort server time calibration using the HTTP Date header.
            try {
                const dateHeader = response.headers.get('date');
                const serverNow = dateHeader ? Date.parse(dateHeader) : Number.NaN;
                if (!Number.isNaN(serverNow)) observeServerTimestamp(serverNow);
            } catch {
                // Best-effort only
            }
        };

        if (consumeResponse) {
            // Body consumers own their complete read; they cannot share an in-flight Response.
            return await serverFetch(url, { ...options, headers }, { includeAuth: false }, async (response) => {
                observeResponse(response);
                const result = await consumeResponse(response);
                validateResponseScope();
                return result;
            });
        }

        const canDedupe =
            (method === 'GET' || method === 'HEAD')
            && !hasBody
            && !hasSignal
            && options?.cache !== 'no-store';

        const requestKey = canDedupe
            // Intentionally exclude `snapshot.generation` from the de-dupe key so concurrent callers still share
            // a single in-flight fetch even if the active server generation changes while bootstrapping.
            ? `${snapshot.serverId ?? ''}:${method}:${url}:bounded:${options?.responseSizeBounded === true}:tk:${getOrCreateTokenCacheKey(credentials.token)}`
            : null;

        let response: Response;
        if (requestKey) {
            const existing = this.inFlightHttpRequestsByKey.get(requestKey);
            if (existing) {
                response = await existing;
            } else {
                const promise = serverFetch(
                    url,
                    {
                        ...options,
                        headers,
                    },
                    { includeAuth: false },
                ) as Promise<Response>;
                this.inFlightHttpRequestsByKey.set(requestKey, promise);
                try {
                    response = await promise;
                } finally {
                    this.inFlightHttpRequestsByKey.delete(requestKey);
                }
            }
            // Always return a clone when de-duping to keep bodies readable per caller.
            response = response.clone();
        } else {
            response = await serverFetch(
                url,
                {
                    ...options,
                    headers,
                },
                { includeAuth: false },
            );
        }

        observeResponse(response);

        return response;
    }

    //
    // Token Management
    //

    updateToken(newToken: string) {
        if (this.config && this.config.token !== newToken) {
            this.config.token = newToken;

            const serverUrl = canonicalizeServerUrl(this.config.endpoint) || this.config.endpoint;
            void startServerReachabilitySupervisor({ serverUrl, token: newToken });

            if (this.socket) {
                this.disconnect();
                this.connect();
            }
        }
    }

    //
    // Private Methods
    //

    private updateStatus(status: 'disconnected' | 'connecting' | 'connected' | 'error') {
        if (this.currentStatus !== status) {
            this.currentStatus = status;
            this.statusListeners.forEach(listener => listener(status));
        }
    }

    private handleReachabilityStateChange(state: ManagedConnectionState): void {
        if (!this.config) {
            return;
        }

        if (state.phase !== 'online') {
            if (this.hasConnectedOnce) {
                this.pendingReconnectNotification = true;
            }
            this.stopSocketSupervisor();
            return;
        }

        if (!this.socketSupervisor) {
            const supervisor = createSocketConnectionSupervisor({
                createTransport: () => {
                    this.ensureSocketTransport(true);
                    return this.socketTransport!;
                },
                onStateChange: (next) => {
                    if (this.socketSupervisor === supervisor) this.applySocketConnectionState(next);
                },
            });
            this.socketSupervisor = supervisor;
        }

        const supervisor = this.socketSupervisor;
        void supervisor.start().catch((error) => {
            if (this.socketSupervisor !== supervisor) return;
            this.setError(error instanceof Error ? error : new Error(String(error)));
            this.updateStatus('error');
        });
        this.applySocketConnectionState(supervisor.getState());
    }

    private isFailurePresented(): boolean {
        return this.currentStatus === 'disconnected' || this.currentStatus === 'error';
    }

    private applySocketConnectionState(state: ManagedConnectionState): void {
        if (isRetryOfKnownFailure(state, this.isFailurePresented())) return;
        if (state.phase === 'online') this.updateStatus('connected');
        else if (state.phase === 'connecting') this.updateStatus('connecting');
        else this.updateStatus(state.phase === 'auth_failed' ? 'error' : 'disconnected');
    }

    private stopSocketSupervisor(): void {
        const supervisor = this.socketSupervisor;
        this.socketSupervisor = null;
        this.cancelPendingSocketAcks();
        void supervisor?.stop();
    }

    private cancelPendingSocketAcks(): void {
        if (this.pendingSocketAcks.size === 0) return;
        const reason = this.currentConnectionState.phase === 'auth_failed'
            ? createNotAuthenticatedError()
            : new Error('socket has been disconnected');
        for (const cancel of this.pendingSocketAcks) cancel(reason);
        this.pendingSocketAcks.clear();
    }

    private retireSocketTransport(): void {
        this.cancelPendingSocketAcks();
        for (const detach of this.detachSocketTransportListeners.splice(0)) detach();
        const transport = this.socketTransport;
        this.socket = null;
        this.socketTransport = null;
        this.socketTransportKey = null;
        void transport?.disconnect({ intentional: true });
        void transport?.destroy();
    }

    private ensureSocketTransport(forceNew = false): void {
        if (!this.config) return;
        const key = `${this.config.endpoint}|${this.config.token}`;
        if (!forceNew && this.socketTransport && this.socketTransportKey === key && this.socket) {
            return;
        }

        this.retireSocketTransport();

        const { socket, transport } = createSyncSocketTransport({
            endpoint: this.config.endpoint,
            token: this.config.token,
            transports: resolveSocketIoTransports(),
        });
        this.socket = socket;
        this.socketTransport = transport;
        this.socketTransportKey = key;
        this.installSocketEventHandlers(socket);

        this.detachSocketTransportListeners = [
            transport.onConnected(() => {
                this.clearError();
                this.updateStatus('connected');
                if (this.hasConnectedOnce && this.pendingReconnectNotification) {
                    this.reconnectedListeners.forEach((listener) => listener());
                }
                this.hasConnectedOnce = true;
                this.pendingReconnectNotification = false;
            }),
            transport.onDisconnected((event: TransportDisconnectEvent) => {
                this.cancelPendingSocketAcks();
                this.updateStatus('disconnected');
                if (event.intentional) {
                    return;
                }
                this.pendingReconnectNotification = true;
            }),
            transport.onError((error: unknown) => {
                this.setError(error instanceof Error ? error : new Error(String(error)));
                this.updateStatus('error');
            }),
        ];
    }

    private installSocketEventHandlers(socket: Socket) {
        socket.on?.('server:restarting', (payload: unknown) => {
            const config = this.config;
            if (!config) return;
            reportServerRestarting(config.endpoint, readSocketPlannedRestartProbeDelayMs(payload));
        });
        socket.onAny((event, data) => {
            syncPerformanceTelemetry.measure(
                'sync.socket.event',
                { handlers: this.messageHandlers.has(event) ? 1 : 0 },
                () => {
                    const handler = this.messageHandlers.get(event);
                    if (handler) {
                        handler(data);
                    }
                },
            );
        });
    }

    private applyManagedConnectionState(state: ManagedConnectionState) {
        this.currentConnectionState = state;
        for (const listener of this.connectionStateListeners) {
            listener(state);
        }
        switch (state.phase) {
            case 'connecting':
                if (!isRetryOfKnownFailure(state, this.isFailurePresented())) this.updateStatus('connecting');
                return;
            case 'auth_failed':
                this.updateStatus('error');
                return;
            case 'online':
                if (this.socketTransport?.isConnected() === true) {
                    this.updateStatus('connected');
                }
                return;
            case 'offline':
            case 'idle':
            case 'shutting_down':
                this.updateStatus('disconnected');
                return;
            default:
                this.updateStatus('disconnected');
        }
    }

    private clearError() {
        this.errorListeners.forEach(listener => listener(null));
    }

    private setError(error: Error) {
        this.errorListeners.forEach(listener => listener(error));
    }

    private async coerceAckTimeoutAuthError(error: unknown): Promise<unknown> {
        if (!isSocketIoAckTimeoutError(error)) {
            return error;
        }
        if (this.currentConnectionState.phase === 'auth_failed') {
            return createNotAuthenticatedError();
        }

        const timeoutMs = readSocketAckAuthSettleTimeoutMs();
        if (timeoutMs <= 0) {
            return error;
        }

        const authFailed = await this.waitForConnectionAuthFailure(timeoutMs);
        return authFailed ? createNotAuthenticatedError() : error;
    }

    private async waitForConnectionAuthFailure(timeoutMs: number): Promise<boolean> {
        if (this.currentConnectionState.phase === 'auth_failed') {
            return true;
        }

        return await new Promise<boolean>((resolve) => {
            let timeout: ReturnType<typeof setTimeout> | null = null;
            let listener: ((state: ManagedConnectionState) => void) | null = null;

            const finish = (value: boolean): void => {
                if (timeout) {
                    clearTimeout(timeout);
                    timeout = null;
                }
                if (listener) {
                    this.connectionStateListeners.delete(listener);
                }
                resolve(value);
            };

            listener = (state: ManagedConnectionState): void => {
                if (state.phase === 'auth_failed') {
                    finish(true);
                }
            };

            this.connectionStateListeners.add(listener);
            timeout = setTimeout(() => finish(false), Math.max(0, timeoutMs));
        });
    }
}

//
// Singleton Export
//

export const apiSocket = new ApiSocket();
