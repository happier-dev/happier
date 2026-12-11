import { isDeepStrictEqual } from 'node:util';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import { readSessionHostHomeFeatures } from './sessionHostHomeFeatures';

import {
  fetchServerFeaturesSnapshot,
  refreshServerFeaturesSnapshot,
  type CliServerFeaturesSnapshot,
} from './serverFeaturesClient';

/**
 * Daemon-wide cached server-features snapshot (G9-E).
 *
 * The runtime-action front door (`dispatchExecutionRunRpcAction`) gates server-represented action
 * families through a SYNCHRONOUS `getServerFeaturesSnapshot()` accessor handed across the Api
 * provider bridge. Without a daemon-wide source backing that accessor, every server-represented
 * family fails closed on a cold daemon even when the server enables it. This store is the single
 * owner of that source: it fetches/caches the `/v1/features` snapshot the daemon already uses and
 * exposes a pure synchronous read for the gate plus an async `refresh()` the daemon primes at
 * startup, on connection changes, and at the existing active Home-indexing deadline.
 *
 * Freshness/availability semantics:
 * - `getSnapshot()` is pure (no side effects) so the gate read path stays deterministic.
 * - A `ready` fetch always updates the cache.
 * - A transient `error`/`unsupported` result NEVER clobbers a last-known-good `ready` snapshot, so
 *   a network blip cannot flip enabled features closed daemon-wide. The very first result on a cold
 *   cache is always recorded (so a server that has the endpoint missing is honestly surfaced).
 * - Concurrent `refresh()` calls share a single in-flight fetch.
 */
export type ServerFeaturesSnapshotStore = Readonly<{
  getSnapshot(): CliServerFeaturesSnapshot | undefined;
  /** True only while the current parsed Home capability is actively indexing. */
  isRefreshTransitionActive(): boolean;
  refresh(): Promise<CliServerFeaturesSnapshot | undefined>;
  subscribe(listener: (snapshot: CliServerFeaturesSnapshot | undefined) => void): () => void;
}>;

export type ServerFeaturesSnapshotReadInput = Readonly<{
  serverUrl: string;
  token?: string;
  signal?: AbortSignal;
  readOwner?: () => CliServerFeaturesSnapshot | undefined | Promise<CliServerFeaturesSnapshot | undefined>;
}>;

/** A finite Account consumer borrows its already bound Home owner before cold discovery. */
export async function readServerFeaturesSnapshotForRead(params: ServerFeaturesSnapshotReadInput): Promise<CliServerFeaturesSnapshot | undefined> {
  params.signal?.throwIfAborted();
  const owned = await params.readOwner?.();
  params.signal?.throwIfAborted();
  // A retired or unready installed owner fails closed. Only a genuinely
  // standalone invocation discovers its own bound Home.
  if (params.readOwner) return owned;
  const host = readSessionHostHomeFeatures(params.serverUrl);
  if (host) return host;
  return await fetchServerFeaturesSnapshot({ serverUrl: params.serverUrl, token: params.token, signal: params.signal });
}

/** Session-control reads share the daemon source and its lifecycle refresh owner. */
export async function readServerFeaturesSnapshot(
  store: ServerFeaturesSnapshotStore,
  refresh: () => Promise<CliServerFeaturesSnapshot | undefined>,
): Promise<CliServerFeaturesSnapshot | undefined> {
  return store.getSnapshot() ?? refresh();
}

export function createServerFeaturesSnapshotStore(params: {
  // The fetch source. Defaults to the canonical `/v1/features` client so the daemon does not
  // introduce a second fetch path.
  fetchSnapshot: () => Promise<CliServerFeaturesSnapshot>;
  /** Exact-projection side effects; public predecessor fallback never reaches this callback. */
  onAuthenticatedReady?: (
    features: Extract<CliServerFeaturesSnapshot, { status: 'ready' }>['features'],
  ) => Promise<void> | void;
  onError?: (error: unknown) => void;
  signal?: AbortSignal;
}): ServerFeaturesSnapshotStore {
  let cached: CliServerFeaturesSnapshot | undefined;
  let inFlight: Promise<CliServerFeaturesSnapshot | undefined> | null = null;
  const listeners = new Set<(snapshot: CliServerFeaturesSnapshot | undefined) => void>();
  const retire = () => {
    cached = undefined;
    for (const listener of listeners) listener(undefined);
    listeners.clear();
  };
  params.signal?.addEventListener('abort', retire, { once: true });

  const refresh = (): Promise<CliServerFeaturesSnapshot | undefined> => {
    if (params.signal?.aborted) return Promise.resolve(undefined);
    if (inFlight) return inFlight;
    inFlight = (async () => {
      try {
        const next = await params.fetchSnapshot();
        if (params.signal?.aborted) return undefined;
        if (next.status === 'ready' && next.provenance === 'authenticated') {
          await params.onAuthenticatedReady?.(next.features);
        }
        if (params.signal?.aborted) return undefined;
        if ((next.status === 'ready' || cached === undefined) && !isDeepStrictEqual(cached, next)) {
          cached = next;
          for (const listener of listeners) listener(next);
        }
        return cached;
      } catch (error) {
        params.onError?.(error);
        return cached;
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  };

  return {
    getSnapshot: () => cached,
    isRefreshTransitionActive: () => cached?.status === 'ready'
      && cached.features.capabilities.homeSearch?.reason === 'indexing',
    refresh,
    subscribe(listener) {
      listener(cached);
      if (params.signal?.aborted) return () => {};
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

/**
 * Convenience constructor that binds the store to the canonical `/v1/features` fetch client for a
 * given server URL. The daemon uses this so the synchronous front-door gate accessor is backed by
 * the same fetch source as the local-services inventory and browser daemon gates.
 */
export function createServerUrlServerFeaturesSnapshotStore(params: {
  serverUrl: string | (() => string);
  token?: string;
  timeoutMs?: number;
  onAuthenticatedReady?: (
    features: Extract<CliServerFeaturesSnapshot, { status: 'ready' }>['features'],
  ) => Promise<void> | void;
  onError?: (error: unknown) => void;
  signal?: AbortSignal;
}): ServerFeaturesSnapshotStore {
  // Restricted daemons obtain public capabilities from their already-bound Home.
  const token = params.token && readRestrictedMachineCredentialScope(params.token) === undefined
    ? params.token : undefined;
  return createServerFeaturesSnapshotStore({
    fetchSnapshot: () =>
      refreshServerFeaturesSnapshot({
        serverUrl: typeof params.serverUrl === 'function' ? params.serverUrl() : params.serverUrl,
        ...(token ? { token } : {}),
        ...(typeof params.timeoutMs === 'number' ? { timeoutMs: params.timeoutMs } : {}),
        signal: params.signal,
      }),
    ...(params.onError ? { onError: params.onError } : {}),
    signal: params.signal,
    ...(params.onAuthenticatedReady ? { onAuthenticatedReady: params.onAuthenticatedReady } : {}),
  });
}
