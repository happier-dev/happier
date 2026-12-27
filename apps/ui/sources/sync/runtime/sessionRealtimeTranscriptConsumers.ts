/**
 * Module-scoped registry of mounted surfaces that render live transcript content for a session
 * without going through the main `SessionView` surface-visibility tracking.
 *
 * Some session sub-routes (e.g. the message/tool detail route and the execution-run detail route on
 * mobile) display transcript-derived content for a session but are separate navigation screens that
 * do not mark the session surface visible. Hidden durable messages are deferred (projection-only),
 * so these panes would show stale transcript content
 * while the session is streaming. Registering them here marks the session as an explicit full-content
 * transcript consumer so durable realtime routing keeps materializing transcript content.
 *
 * The registry also owns mount-lifetime transcript RETENTION holds (see
 * `registerSessionTranscriptRetentionConsumer`): surfaces that render a transcript anywhere in the
 * navigation stack keep the materialized transcript resident without widening realtime routing.
 *
 * This mirrors `sessionRealtimeScmConsumers.ts` (refcount-style registry), with an exact Home and
 * session identity because the consumer needs its own transcript, not project-scope mutation transcripts.
 */

import { resolveServerIdForSessionIdFromLocalCache } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerIdForSessionIdFromLocalCache';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { isSessionSurfaceVisible } from '@/sync/domains/session/sessionSurfaceVisibility';

type MountedTranscriptConsumer = Readonly<{
    sessionId: string;
    serverId: string | null;
    sidechainIds?: readonly string[];
    /**
     * Retention-only holds keep a session's materialized transcript resident in memory
     * (see `sync/engine/sessions/sessionTranscriptRetention.ts`) but intentionally do NOT
     * make the session a realtime full-content consumer: hidden-but-mounted surfaces stay
     * on the projection-only routing path.
     */
    retentionOnly: boolean;
}>;

let nextConsumerId = 1;
const mountedTranscriptConsumerIdentitiesByConsumerId = new Map<number, MountedTranscriptConsumer>();

type TranscriptConsumerReleaseListener = (sessionId: string) => void;

// `sync.ts` subscribes during its own module evaluation and this module can sit inside an import
// cycle with it, so a module-scoped `const` Set would hit the TDZ. A hoisted `var` (same pattern as
// `state/warmCachePersistence.ts`) is initialized before any cyclic partner evaluates and is safe to
// read from the hoisted accessor below.
//
// It deliberately does NOT live on `globalThis`: subscribers register for the lifetime of their
// module instance and never unsubscribe (the `Sync` singleton subscribes in its constructor), so a
// process-wide root would retain every superseded module generation — its listener closure pins that
// generation's `Sync` and, transitively, its whole module graph. Keeping the set module-scoped keeps
// the registry's lifetime identical to `mountedTranscriptConsumerIdentitiesByConsumerId` above.
var transcriptConsumerReleaseListeners: Set<TranscriptConsumerReleaseListener> | undefined;
var transcriptConsumerChangeListeners: Set<() => void> | undefined;

function notifyTranscriptConsumersChanged(): void {
    for (const listener of transcriptConsumerChangeListeners ?? []) listener();
}

function getTranscriptConsumerReleaseListeners(): Set<TranscriptConsumerReleaseListener> {
    transcriptConsumerReleaseListeners ??= new Set<TranscriptConsumerReleaseListener>();
    return transcriptConsumerReleaseListeners;
}

function notifyTranscriptConsumerReleased(sessionId: string): void {
    for (const listener of getTranscriptConsumerReleaseListeners()) {
        listener(sessionId);
    }
}

function normalizeSessionId(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function normalizeServerId(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function resolveRegisteredServerId(sessionId: string, serverId?: string | null): string | null {
    return normalizeServerId(serverId) ?? resolveServerIdForSessionIdFromLocalCache(sessionId) ?? null;
}

function resolveMountedConsumerServerId(consumerId: number, entry: MountedTranscriptConsumer): string | null {
    if (entry.serverId) return entry.serverId;
    const resolvedServerId = resolveRegisteredServerId(entry.sessionId);
    if (!resolvedServerId) return null;
    mountedTranscriptConsumerIdentitiesByConsumerId.set(consumerId, {
        ...entry,
        serverId: resolvedServerId,
    });
    return resolvedServerId;
}

function registerMountedTranscriptConsumer(
    sessionId: string,
    serverId: string | null | undefined,
    retentionOnly: boolean,
    sidechainIds?: readonly string[],
): () => void {
    const normalizedSessionId = normalizeSessionId(sessionId);
    if (!normalizedSessionId) {
        return () => {};
    }
    const consumerId = nextConsumerId;
    nextConsumerId += 1;
    mountedTranscriptConsumerIdentitiesByConsumerId.set(consumerId, {
        sessionId: normalizedSessionId,
        serverId: resolveRegisteredServerId(normalizedSessionId, serverId),
        retentionOnly,
        sidechainIds,
    });
    if (!retentionOnly) notifyTranscriptConsumersChanged();
    return () => {
        if (mountedTranscriptConsumerIdentitiesByConsumerId.delete(consumerId)) {
            notifyTranscriptConsumerReleased(normalizedSessionId);
            if (!retentionOnly) notifyTranscriptConsumersChanged();
        }
    };
}

export function registerSessionRealtimeTranscriptConsumer(sessionId: string, serverId?: string | null): () => void {
    return registerMountedTranscriptConsumer(sessionId, serverId, false);
}

export function registerSessionSidechainTranscriptConsumer(sessionId: string, sidechainIds: readonly string[]): () => void {
    // The surface's existing Session subscription handles realtime delivery.
    return registerMountedTranscriptConsumer(sessionId, undefined, true, sidechainIds);
}

export function readMountedSessionSidechainTranscriptIds(sessionId: string, serverId: string | undefined): Set<string> {
    const ids = new Set<string>();
    for (const [consumerId, entry] of mountedTranscriptConsumerIdentitiesByConsumerId) {
        if (entry.sessionId !== sessionId || !entry.sidechainIds) continue;
        if (!areServerProfileIdentifiersEquivalent(resolveMountedConsumerServerId(consumerId, entry), serverId)) continue;
        for (const sidechainId of entry.sidechainIds) ids.add(sidechainId);
    }
    return ids;
}

/**
 * Registers a mount-lifetime transcript retention hold for `sessionId`.
 *
 * Used by transcript-rendering surfaces (`SessionView` via `useSessionSurfaceActivation`)
 * for their FULL mounted lifetime — including hidden-but-mounted back-stack screens — so
 * the transcript eviction sweep can never free a transcript that is still rendered
 * somewhere in the navigation stack. Unlike `registerSessionRealtimeTranscriptConsumer`,
 * this does NOT opt the session into realtime full-content routing.
 */
export function registerSessionTranscriptRetentionConsumer(sessionId: string, serverId?: string | null): () => void {
    return registerMountedTranscriptConsumer(sessionId, serverId, true);
}

export function readMountedSessionRealtimeTranscriptConsumerSessionIds(serverId?: string | null): string[] {
    if (mountedTranscriptConsumerIdentitiesByConsumerId.size === 0) return [];
    const normalizedServerId = normalizeServerId(serverId);
    const sessionIds = new Set<string>();

    for (const [consumerId, entry] of mountedTranscriptConsumerIdentitiesByConsumerId.entries()) {
        if (entry.retentionOnly) continue;
        const resolvedServerId = resolveMountedConsumerServerId(consumerId, entry);
        if (normalizedServerId && !areServerProfileIdentifiersEquivalent(resolvedServerId, normalizedServerId)) {
            continue;
        }
        sessionIds.add(entry.sessionId);
    }

    return Array.from(sessionIds);
}

/**
 * All sessions with at least one mounted transcript consumer of ANY kind (realtime
 * full-content consumers and retention-only holds). This is the eviction-eligibility
 * read: a session listed here must never have its transcript evicted.
 */
export function readMountedSessionTranscriptConsumerSessionIdsForRetention(): string[] {
    if (mountedTranscriptConsumerIdentitiesByConsumerId.size === 0) return [];
    const sessionIds = new Set<string>();
    for (const entry of mountedTranscriptConsumerIdentitiesByConsumerId.values()) {
        sessionIds.add(entry.sessionId);
    }
    return Array.from(sessionIds);
}

/**
 * Mounted sessions held ONLY by hidden retention layers (no realtime full-content consumer
 * and not currently visible). These sessions remain protected from eviction while mounted,
 * and consume slots from the single `recentKeepCount` budget so hidden mounted layers and
 * unmounted recent transcripts never double-stack.
 */
export function readHiddenRetainedSessionTranscriptConsumerSessionIds(): ReadonlySet<string> {
    if (mountedTranscriptConsumerIdentitiesByConsumerId.size === 0) return EMPTY_SESSION_ID_SET;
    const retentionOnlyIds = new Set<string>();
    const realtimeIds = new Set<string>();
    for (const entry of mountedTranscriptConsumerIdentitiesByConsumerId.values()) {
        if (entry.retentionOnly) {
            retentionOnlyIds.add(entry.sessionId);
        } else {
            realtimeIds.add(entry.sessionId);
        }
    }
    if (retentionOnlyIds.size === 0) return EMPTY_SESSION_ID_SET;
    const hiddenRetainedIds = new Set<string>();
    for (const sessionId of retentionOnlyIds) {
        if (realtimeIds.has(sessionId)) continue;
        if (isSessionSurfaceVisible(sessionId)) continue;
        hiddenRetainedIds.add(sessionId);
    }
    return hiddenRetainedIds.size === 0 ? EMPTY_SESSION_ID_SET : hiddenRetainedIds;
}

const EMPTY_SESSION_ID_SET: ReadonlySet<string> = new Set();

/**
 * Notifies when a mounted transcript consumer unregisters (a transcript surface
 * unmounted). The transcript retention sweep uses this as its trigger.
 */
export function subscribeSessionTranscriptConsumerReleases(listener: TranscriptConsumerReleaseListener): () => void {
    const listeners = getTranscriptConsumerReleaseListeners();
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function clearMountedSessionRealtimeTranscriptConsumers(): void {
    const hadRealtimeConsumers = [...mountedTranscriptConsumerIdentitiesByConsumerId.values()].some(entry => !entry.retentionOnly);
    mountedTranscriptConsumerIdentitiesByConsumerId.clear();
    if (hadRealtimeConsumers) notifyTranscriptConsumersChanged();
}

export function subscribeSessionRealtimeTranscriptConsumers(listener: () => void): () => void {
    transcriptConsumerChangeListeners ??= new Set();
    transcriptConsumerChangeListeners.add(listener);
    return () => { transcriptConsumerChangeListeners?.delete(listener); };
}
