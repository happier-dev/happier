import { AsyncLocalStorage } from 'node:async_hooks';
import { createUserScopedSocketConnection } from '@/api/session/sockets';
import { normalizeServerHttpBaseUrl, resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { markRpcRequestDisposition, readRpcRequestDisposition } from '@happier-dev/sync-client/rpc/rpcDisposition';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isRecord } from '@happier-dev/protocol/common/records';
import { RpcError } from '@happier-dev/protocol/rpcErrors';
import { createManagedConnectionSupervisor, DEFAULT_MANAGED_CONNECTION_POLICY, readManagedConnectionFailureError } from '@happier-dev/connection-supervisor';
import { classifyTransportErrorToProbeResult } from '@/api/connection/classifyTransportErrorToProbeResult';
import { createAuthenticationHttpStatusError, readHttpStatus } from '@/api/client/httpStatusError';

type RpcSocket = ReturnType<typeof createUserScopedSocketConnection>['socket'];

export type SharedUserScopedSocketEntry = {
  readonly key: string;
  readonly connection: ReturnType<typeof createUserScopedSocketConnection>;
  readonly connected: Promise<void>;
  hasConnected: boolean;
};

type SharedUserScopedSocketPoolState = {
  closed: boolean;
  entries: Map<string, SharedUserScopedSocketEntry>;
};

const sharedUserScopedSocketStorage = new AsyncLocalStorage<SharedUserScopedSocketPoolState>();

async function destroySharedUserScopedSocketEntry(entry: SharedUserScopedSocketEntry): Promise<void> {
  try { await entry.connection.transport.destroy(); } catch { /* Preserve result. */ }
  try { entry.connection.socket.close(); } catch { /* Preserve result. */ }
}

function sharedUserScopedSocketKey(params: Readonly<{
  token: string;
  authorityCeiling?: 'account_automation';
  serverUrl?: string;
}>): string {
  const effectiveServerUrl = normalizeServerHttpBaseUrl(params.serverUrl ?? resolveServerHttpBaseUrl());
  return JSON.stringify([effectiveServerUrl, params.token, params.authorityCeiling ?? null]);
}

/**
 * Scopes a user-scoped Socket.IO connection pool strictly to one composite CLI
 * operation (e.g. approval.request.decide + deferred result observation), closing
 * every pooled socket deterministically in `finally` with zero cross-token or
 * cross-server sharing.
 */
export async function withSharedUserScopedSocket<R>(run: () => Promise<R>): Promise<R> {
  const existing = sharedUserScopedSocketStorage.getStore();
  if (existing && !existing.closed) return await run();
  const pool: SharedUserScopedSocketPoolState = {
    closed: false,
    entries: new Map(),
  };
  try {
    return await sharedUserScopedSocketStorage.run(pool, run);
  } finally {
    pool.closed = true;
    const entries = [...pool.entries.values()];
    pool.entries.clear();
    await Promise.all(entries.map(destroySharedUserScopedSocketEntry));
  }
}

export function acquireSharedUserScopedSocket(params: Readonly<{
  token: string;
  authorityCeiling?: 'account_automation';
  serverUrl?: string;
  connectTimeoutMs?: number;
}>): Readonly<{ entry: SharedUserScopedSocketEntry; evictIfCurrent: () => void }> | null {
  const pool = sharedUserScopedSocketStorage.getStore();
  if (!pool || pool.closed) return null;
  const key = sharedUserScopedSocketKey(params);
  let entry = pool.entries.get(key);
  if (entry && entry.hasConnected && !entry.connection.socket.connected) {
    pool.entries.delete(key);
    void destroySharedUserScopedSocketEntry(entry);
    entry = undefined;
  }
  if (!entry) {
    const effectiveServerUrl = params.serverUrl ?? resolveServerHttpBaseUrl();
    const connection = createUserScopedSocketConnection({
      token: params.token,
      ...(params.authorityCeiling ? { authorityCeiling: params.authorityCeiling } : {}),
      serverUrl: effectiveServerUrl,
      ...(params.connectTimeoutMs !== undefined ? { connectTimeoutMs: params.connectTimeoutMs } : {}),
      clientPurpose: 'scoped-rpc',
    });
    let created!: SharedUserScopedSocketEntry;
    const evict = () => {
      if (pool.entries.get(key) === created) {
        pool.entries.delete(key);
        void destroySharedUserScopedSocketEntry(created);
      }
    };
    const connected = connection.transport.connect().then(
      () => { created.hasConnected = true; },
      (error) => {
        evict();
        throw error;
      },
    );
    void connected.catch(() => {});
    created = { key, connection, connected, hasConnected: false };
    entry = created;
    pool.entries.set(key, entry);
  }
  const active = entry;
  return {
    entry: active,
    evictIfCurrent: () => {
      if (pool.entries.get(key) === active) {
        pool.entries.delete(key);
        void destroySharedUserScopedSocketEntry(active);
      }
    },
  };
}

export type RpcObservationOptions = Readonly<{
  readRequest?: () => unknown;
  /** False observes the next owner change on the same connection. */
  onResult?: (result: unknown) => boolean | Promise<boolean>;
}>;

/** Shared passive response pump for Session and exact-Machine RPC adapters. */
export async function readRpcObservation(params: Readonly<{
  request: unknown;
  signal?: AbortSignal;
  observation?: RpcObservationOptions;
  read: (request: unknown) => Promise<unknown>;
}>): Promise<unknown> {
  const withinCallerLifetime = async <T>(pending: Promise<T>): Promise<T> => {
    const signal = params.signal;
    if (!signal) return await pending;
    signal.throwIfAborted();
    let onAbort = () => {};
    const cancelled = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try { return await Promise.race([pending, cancelled]); }
    finally { signal.removeEventListener('abort', onAbort); }
  };
  for (;;) {
    params.signal?.throwIfAborted();
    const request = await withinCallerLifetime(Promise.resolve(params.observation?.readRequest?.() ?? params.request));
    params.signal?.throwIfAborted();
    // The RPC transport owns issued/not-sent cancellation evidence. Race only
    // output backpressure, not its in-flight read, against the caller lifetime.
    const result = await params.read(request);
    // A one-shot call can be a write: do not discard its decoded receipt.
    // Passive observation/backpressure retains cancellation withdrawal below.
    if (!params.observation) return result;
    params.signal?.throwIfAborted();
    if (!params.observation?.onResult
      || await withinCallerLifetime(Promise.resolve(params.observation.onResult(result)))) return result;
  }
}

/** Canonical abort-racing connect and Home RpcError translation for user-scoped RPC sockets. */
export async function awaitUserScopedRpcConnect(
  connectPromise: Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  let onAbort = () => {};
  const stopped = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal?.reason ?? Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
    signal?.addEventListener('abort', onAbort, { once: true });
  });
  try {
    // The adapter settles a connection that closes during the attempt.
    // The RPC emission owner checks a socket that closes after it connected.
    await Promise.race([stopped, connectPromise]);
    signal?.throwIfAborted();
  } catch (error) {
    if (!(error instanceof Error && 'data' in error && isRecord(error.data))) throw error;
    const code = readActionErrorCodeV1({ code: error.data.error });
    if (!code) throw error;
    const httpStatus = readHttpStatus(error);
    throw Object.assign(new RpcError(`Home refused the RPC connection: ${code}`, code, {
      phase: 'rpc.connect', errorClass: 'RpcError', errorCode: code, httpStatus,
    }), { data: { statusCode: httpStatus } });
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

/** Marks pre-emission failures with `'notSent'` while preserving already-recorded dispositions. */
export async function runWithNotSentRpcDisposition<R>(run: () => Promise<R>): Promise<R> {
  try {
    return await run();
  } catch (error) {
    throw readRpcRequestDisposition(error) === null ? markRpcRequestDisposition(error, 'notSent') : error;
  }
}

/** CLI-owned RPC lifetime; read-only observations use the shared reconnect owner. */
export async function withUserScopedRpcSocket<R>(
  params: Readonly<{
    token: string;
    authorityCeiling?: 'account_automation';
    serverUrl?: string;
    connectTimeoutMs: number;
    signal?: AbortSignal;
    /** Read-only observation only: reattach through the existing reconnect owner. */
    reattachOnReconnect?: true;
  }>,
  run: (socket: RpcSocket, connect: () => Promise<void>, signal?: AbortSignal) => Promise<R>,
): Promise<R> {
  params.signal?.throwIfAborted();
  const connectionOptions = { ...params, clientPurpose: 'scoped-rpc' };
  if (params.reattachOnReconnect) {
    const shared = acquireSharedUserScopedSocket({
      token: params.token,
      ...(params.authorityCeiling ? { authorityCeiling: params.authorityCeiling } : {}),
      ...(params.serverUrl ? { serverUrl: params.serverUrl } : {}),
      connectTimeoutMs: params.connectTimeoutMs,
    });
    if (shared) {
      const attemptController = new AbortController();
      let disconnectedDuringAttempt = false;
      let connectFailedTransient = false;
      const onCallerAbort = () => attemptController.abort(params.signal?.reason);
      const onDisconnect = () => {
        disconnectedDuringAttempt = true;
        attemptController.abort();
      };
      params.signal?.addEventListener('abort', onCallerAbort, { once: true });
      shared.entry.connection.socket.on('disconnect', onDisconnect);
      if (params.signal?.aborted) onCallerAbort();
      try {
        const connect = async () => {
          try {
            await awaitUserScopedRpcConnect(shared.entry.connected, attemptController.signal);
          } catch (error) {
            if (params.signal?.aborted) throw error;
            const probe = classifyTransportErrorToProbeResult(error);
            if (probe?.status === 'auth_failed') {
              throw createAuthenticationHttpStatusError(
                probe.statusCode === 403 ? 403 : 401,
                'RPC observation authentication failed',
              );
            }
            if (!(error instanceof RpcError)) {
              connectFailedTransient = true;
            }
            throw error;
          }
        };
        const value = await run(shared.entry.connection.socket, connect, attemptController.signal);
        if (!disconnectedDuringAttempt && !attemptController.signal.aborted) {
          return value;
        }
      } catch (error) {
        if (!disconnectedDuringAttempt && !connectFailedTransient) {
          throw error;
        }
      } finally {
        params.signal?.removeEventListener('abort', onCallerAbort);
        shared.entry.connection.socket.off('disconnect', onDisconnect);
      }
      if (params.signal?.aborted) {
        params.signal.throwIfAborted();
      }
      // Shared socket disconnected or failed transiently: evict it and hand off
      // seamlessly to the managed connection supervisor below.
      shared.evictIfCurrent();
    }
    let current: Readonly<{ socket: RpcSocket; signal: AbortController }> | null = null;
    const abortCurrent = () => { current?.signal.abort(); };
    let resolveResult!: (result: R) => void;
    let rejectResult!: (error: unknown) => void;
    const result = new Promise<R>((resolve, reject) => { resolveResult = resolve; rejectResult = reject; });
    const onAbort = () => rejectResult(params.signal?.reason ?? new DOMException('RPC observation cancelled', 'AbortError'));
    const supervisor = createManagedConnectionSupervisor({
      ...DEFAULT_MANAGED_CONNECTION_POLICY,
      createTransport: () => {
        const connection = createUserScopedSocketConnection(connectionOptions);
        const signal = new AbortController();
        current = { socket: connection.socket, signal };
        return { ...connection.transport, destroy: async () => {
          signal.abort();
          await connection.transport.destroy();
          connection.socket.close();
        } };
      },
      probeReadiness: async () => ({ status: 'ready' }),
      classifyTransportErrorToProbeResult,
      onDisconnected: abortCurrent,
      onStateChange: state => {
        const failure = readManagedConnectionFailureError(state);
        if (failure) rejectResult(failure);
      },
      onConnected: () => {
        const attempt = current;
        if (!attempt) return;
        // A disconnected occurrence cannot settle the resumed observation with
        // a late acknowledgement. Reconnect reads the same owner's retained result.
        void run(attempt.socket, async () => { attempt.signal.signal.throwIfAborted(); }, attempt.signal.signal)
          .then((value) => { if (!attempt.signal.signal.aborted) resolveResult(value); }, (error: unknown) => {
            if (!attempt.signal.signal.aborted) rejectResult(error);
          });
      },
      onAuthFailed: ({ probe }) => rejectResult(createAuthenticationHttpStatusError(
        probe.statusCode === 403 ? 403 : 401, 'RPC observation authentication failed',
      )),
    });
    params.signal?.addEventListener('abort', onAbort, { once: true });
    if (params.signal?.aborted) onAbort();
    else void supervisor.start().catch(rejectResult);
    try { return await result; }
    finally {
      params.signal?.removeEventListener('abort', onAbort);
      abortCurrent();
      await supervisor.stop();
    }
  }
  if (!params.signal?.aborted) {
    const shared = acquireSharedUserScopedSocket({
      token: params.token,
      ...(params.authorityCeiling ? { authorityCeiling: params.authorityCeiling } : {}),
      ...(params.serverUrl ? { serverUrl: params.serverUrl } : {}),
      connectTimeoutMs: params.connectTimeoutMs,
    });
    if (shared) {
      const connect = () => awaitUserScopedRpcConnect(shared.entry.connected, params.signal);
      return await runWithNotSentRpcDisposition(() => run(shared.entry.connection.socket, connect, params.signal));
    }
  }
  const connection = createUserScopedSocketConnection(connectionOptions);
  const connected = params.signal?.aborted
    ? Promise.reject(params.signal.reason)
    : connection.transport.connect();
  void connected.catch(() => {});
  const connect = () => awaitUserScopedRpcConnect(connected, params.signal);
  try {
    return await runWithNotSentRpcDisposition(() => run(connection.socket, connect, params.signal));
  } finally {
    try { await connection.transport.destroy(); } catch { /* Preserve the RPC result. */ }
    try { connection.socket.close(); } catch { /* Preserve the RPC result. */ }
  }
}
