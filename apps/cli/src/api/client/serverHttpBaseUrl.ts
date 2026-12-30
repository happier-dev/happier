import { AsyncLocalStorage } from 'node:async_hooks';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol';
import type { NodeIrohHomeTunnelLease } from '@happier-dev/iroh-native/node';
import type { ReadinessProbeResult } from '@happier-dev/connection-supervisor';

import { configuration } from '@/configuration';
import { isSameHomeRoute } from '@/server/homeConnectionRoute';

import { resolveLoopbackHttpUrl } from './loopbackUrl';

type PublishedHomeTunnelOwner = Readonly<{
  descriptor: HomeConnectionDescriptorV1;
  acquire(): Promise<NodeIrohHomeTunnelLease>;
}>;

type VerifiedRuntimeHome = Readonly<{
  identityId: string;
  recover?: (mode?: 'closed') => Promise<ReadinessProbeResult>;
}>;

type ServerHttpRuntimePublication = Readonly<{
  origin: string;
  serverId: string;
  carrier: 'iroh' | 'https';
  verifiedHome?: VerifiedRuntimeHome;
  homeTunnelOwner?: PublishedHomeTunnelOwner;
  directUpstream?: string;
}>;

let runtimePublication: ServerHttpRuntimePublication | null = null;
type InvocationHome = Readonly<{ origin: string; serverId?: string }>;

const invocationHome = new AsyncLocalStorage<InvocationHome>();

export function normalizeServerHttpBaseUrl(serverUrl: string): string {
  return resolveLoopbackHttpUrl(serverUrl).replace(/\/+$/, '');
}

export function resolveServerHttpBaseUrl(): string {
  return invocationHome.getStore()?.origin
    ?? resolveActiveHomeHttpBaseUrl();
}

export function resolveActiveHomeHttpBaseUrl(): string {
  return runtimePublication?.origin ?? normalizeServerHttpBaseUrl(configuration.apiServerUrl);
}

/** An invocation bound to the active Home keeps its identity when its carrier changes. */
export function resolveServerHttpHomeIdentityBaseUrl(): string {
  const origin = resolveServerHttpBaseUrl();
  const serverId = readInvocationServerProfileId() ?? configuration.activeServerId;
  return runtimePublication?.origin === origin && runtimePublication.serverId === serverId
    && serverId === configuration.activeServerId
    ? normalizeServerHttpBaseUrl(configuration.apiServerUrl)
    : origin;
}

// A child cannot use the daemon's private bridge, even after it has a direct upstream.
export function readPublishedDirectHomeOrigin(serverId: string): string | undefined {
  const publication = runtimePublication;
  if (publication?.serverId !== serverId || publication.carrier !== 'https') return undefined;
  return publication.directUpstream ?? publication.origin;
}

/** A live daemon consumer follows carrier replacement within its original Home. */
export function captureServerHttpBaseUrl(): () => string {
  const origin = resolveServerHttpBaseUrl();
  if (invocationHome.getStore()) return () => origin;
  const serverId = runtimePublication?.serverId ?? configuration.activeServerId;
  return () => runtimePublication?.serverId === serverId ? runtimePublication.origin : origin;
}

/** A saved profile's sign-in can only use that profile's Home in the current invocation. */
export function resolveStoredProfileHttpBaseUrl(serverId: string, profileOrigin: string): string | undefined {
  const origin = runtimePublication?.serverId === serverId ? runtimePublication.origin : normalizeServerHttpBaseUrl(profileOrigin);
  const invocation = invocationHome.getStore();
  if (invocation?.serverId !== undefined && invocation.serverId !== serverId) return undefined;
  return invocation === undefined || invocation.origin === origin ? origin : undefined;
}

/**
 * Runs one finite request/invocation against an immutable resolved Home endpoint.
 * This does not change process configuration or publish a runtime carrier.
 */
export function runWithServerHttpBaseUrl<T>(
  target: string | Readonly<{ serverId: string; serverApiUrl: string }>,
  run: () => T,
): T {
  const origin = normalizeServerHttpBaseUrl(typeof target === 'string' ? target : target.serverApiUrl);
  const parent = invocationHome.getStore();
  const serverId = typeof target !== 'string' ? target.serverId : parent?.origin === origin ? parent.serverId : undefined;
  return invocationHome.run({ origin, serverId }, run);
}

export function readInvocationServerProfileId(): string | undefined {
  return invocationHome.getStore()?.serverId;
}

/**
 * Publishes this process's verified destination without changing the canonical
 * Home URL used for identity, credentials, and auth audiences. Each daemon or
 * primary runner has one active Home, so the returned owner-bound release is
 * the complete lifecycle rather than a second profile or tunnel registry.
 */
export function publishServerHttpRuntimeOrigin(
  runtimeOrigin: string,
  carrier: 'iroh' | 'https',
  homeTunnelOwner?: PublishedHomeTunnelOwner,
  serverId: string = configuration.activeServerId,
  verifiedHome?: VerifiedRuntimeHome,
  directUpstream?: string,
): () => void {
  const publication = {
    origin: normalizeServerHttpBaseUrl(runtimeOrigin),
    serverId,
    carrier,
    verifiedHome,
    directUpstream: directUpstream ? normalizeServerHttpBaseUrl(directUpstream) : undefined,
    ...(homeTunnelOwner ? {
      homeTunnelOwner: {
        descriptor: structuredClone(homeTunnelOwner.descriptor),
        acquire: homeTunnelOwner.acquire,
      },
    } : {}),
  } satisfies ServerHttpRuntimePublication;
  runtimePublication = publication;
  return () => {
    if (runtimePublication === publication) runtimePublication = null;
  };
}

/** Recover only this process's published bridge. */
export function readServerHttpRuntimeHomeRecovery(origin: string) {
  const publication = runtimePublication;
  const home = publication?.origin === normalizeServerHttpBaseUrl(origin) ? publication.verifiedHome : undefined;
  return home?.recover ? { recover: home.recover, homeIdentityId: home.identityId } : undefined;
}

/** The local end of this process's Iroh tunnel: Iroh already proved which Home is behind it. */
export function isPublishedIrohOrigin(origin: string): boolean {
  return runtimePublication?.carrier === 'iroh' && runtimePublication.origin === origin;
}

/** Only the currently verified route can speak for this Home. */
export function readVerifiedServerHttpRuntimeHomeIdentityId(serverId: string, origin: string): string | undefined {
  const publication = runtimePublication;
  return publication?.serverId === serverId && publication.origin === origin
    ? publication.verifiedHome?.identityId
    : undefined;
}

/** Borrows only a lease from the daemon's exact verified Home publication. */
export async function borrowServerHttpRuntimeHomeTunnel(
  descriptor: HomeConnectionDescriptorV1,
  signal?: AbortSignal,
): Promise<NodeIrohHomeTunnelLease | null> {
  const publication = runtimePublication;
  if (
    publication?.carrier !== 'iroh'
    || !publication.homeTunnelOwner
    || !isSameHomeRoute(publication.homeTunnelOwner.descriptor, descriptor)
  ) return null;
  const cancellationError = () => new DOMException('Iroh Home tunnel acquisition was cancelled', 'AbortError');
  if (signal?.aborted) throw cancellationError();
  let lease: NodeIrohHomeTunnelLease;
  let onAbort: (() => void) | undefined;
  try {
    const acquisition = publication.homeTunnelOwner.acquire();
    lease = signal ? await new Promise<NodeIrohHomeTunnelLease>((resolve, reject) => {
      onAbort = () => reject(cancellationError());
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
      acquisition.then(acquired => {
        if (signal.aborted) {
          // Only this borrowed lease is abandoned. Failed disposal stays in
          // the daemon's existing retryable custody; its endpoint stays alive.
          void acquired.release().catch(() => undefined);
          reject(cancellationError());
          return;
        }
        resolve(acquired);
      }, reject);
    }) : await acquisition;
  } finally {
    if (onAbort) signal?.removeEventListener('abort', onAbort);
  }
  if (signal?.aborted) {
    // Cancellation can win after resolution but before this continuation.
    // Cleanup must not hold the cancelled caller on another native wait.
    void lease.release().catch(() => undefined);
    throw cancellationError();
  }
  return lease;
}

export function resolveServerSocketIoTransports(): string[] | undefined {
  return runtimePublication?.carrier === 'iroh'
    ? ['websocket']
    : configuration.socketIoTransports;
}
