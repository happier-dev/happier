/**
 * Retention for hydrated UI content. Each source has its own working set and shares the
 * transcript policy and sweep timer. Session transcripts supply their existing mount and
 * live-consumption facts. Other sources can register mount-lifetime demand directly.
 *
 * Eligibility (ALL must hold before a transcript may be evicted):
 *  1. No mounted transcript consumer — SessionView anywhere in the nav stack (including
 *     hidden-but-mounted back-swipe targets) and detail routes hold mount-lifetime
 *     registrations in `sync/runtime/sessionRealtimeTranscriptConsumers.ts`.
 *  2. Not a live full-content consumer (visible / voice / SCM / explicit) per
 *     `resolveSessionLiveConsumption`.
 *  3. Not among the `recentKeepCount` most-recently-viewed unprotected sessions (LRU by
 *     `sessionLastViewed`; protected sessions do not consume keep slots).
 *  4. Idle for at least `graceMs` since last view / last protection release.
 *
 * Consumer release, Session visibility and changes to hydrated membership trigger
 * debounced sweeps. Grace-deferred candidates schedule one
 * coalesced follow-up timer so memory is freed even when the user simply walks away.
 *
 * Eviction itself is delegated to the injected `evictSessionTranscript`, whose canonical
 * implementation removes the store entry (`evictSessionMessages`, which also clears the
 * per-session derived caches) and resets the sync-side per-session transcript state so a
 * re-open runs the first-open load pipeline.
 */

import { loadSyncTuning } from '@/sync/runtime/syncTuning';
import { readHiddenRetainedSessionTranscriptConsumerSessionIds } from '@/sync/runtime/sessionRealtimeTranscriptConsumers';

const EMPTY_LAYER_KEYS: ReadonlySet<never> = new Set();

/**
 * Canonical hidden Session layer keep count, owned by transcript retention so mounted hidden
 * layers and unmounted transcript retention share one budget rather than stacking two limits.
 */
export function readRetainedSessionLayerKeepCount(): number {
    return loadSyncTuning().sessionTranscriptRetentionRecentKeepCount;
}

/**
 * Selects hidden Session layers to unmount: every hidden layer except the `keepCount` most
 * recently presented. A layer that was never presented has no order and is not mounted, so it
 * is never selected. A revisit remounts from the persisted draft and viewport.
 */
export function selectUnmountedHiddenSessionLayers<K>(
    hiddenKeys: Iterable<K>,
    presentedOrder: ReadonlyMap<K, number>,
    keepCount: number,
): ReadonlySet<K> {
    const presented: Array<Readonly<{ key: K; order: number }>> = [];
    for (const key of hiddenKeys) {
        const order = presentedOrder.get(key);
        if (order !== undefined) presented.push({ key, order });
    }
    const keep = Math.max(0, Math.trunc(keepCount));
    if (presented.length <= keep) return EMPTY_LAYER_KEYS as ReadonlySet<K>;
    presented.sort((left, right) => right.order - left.order);
    return new Set(presented.slice(keep).map(entry => entry.key));
}

export type SessionTranscriptRetentionTuning = Readonly<{
    recentKeepCount: number;
    graceMs: number;
    sweepDebounceMs: number;
}>;

export type SessionTranscriptEvictionPlan = Readonly<{
    evictSessionIds: readonly string[];
    deferredSessionIds: readonly string[];
    /** Delay until the earliest grace-deferred candidate becomes evictable, or null. */
    nextSweepDelayMs: number | null;
}>;

export function planSessionTranscriptEviction(params: Readonly<{
    hydratedSessionIds: readonly string[];
    protectedSessionIds: ReadonlySet<string>;
    /**
     * Protected hydrated sessions that already occupy `recentKeepCount` slots (for example,
     * hidden-but-mounted retained Session layers). They remain protected from eviction while
     * mounted, and count against `recentKeepCount` so mounted hidden layers and unmounted
     * recent transcripts share one budget instead of double-stacking.
     */
    budgetConsumingProtectedSessionIds?: ReadonlySet<string>;
    lastViewedAtBySessionId: Readonly<Record<string, number>>;
    /** Controller-stamped "unprotected since" timestamps (grace anchor). */
    idleSinceAtBySessionId: ReadonlyMap<string, number>;
    nowMs: number;
    recentKeepCount: number;
    graceMs: number;
}>): SessionTranscriptEvictionPlan {
    const candidates: Array<{ sessionId: string; lastViewedAt: number; idleSinceAt: number }> = [];
    const seen = new Set<string>();
    let consumedKeepSlots = 0;
    for (const sessionId of params.hydratedSessionIds) {
        if (!sessionId || seen.has(sessionId)) continue;
        seen.add(sessionId);
        if (params.protectedSessionIds.has(sessionId)) {
            if (params.budgetConsumingProtectedSessionIds?.has(sessionId)) {
                consumedKeepSlots += 1;
            }
            continue;
        }
        const lastViewedAt = readFiniteTimestamp(params.lastViewedAtBySessionId[sessionId]);
        // A candidate without a stamp was first observed unprotected right now.
        const idleSinceAt = params.idleSinceAtBySessionId.get(sessionId) ?? params.nowMs;
        candidates.push({ sessionId, lastViewedAt, idleSinceAt });
    }

    // Most recently viewed first; active/live protected sessions never consume keep slots,
    // while hidden retained layers consume their share of the single recentKeepCount budget.
    candidates.sort((a, b) => (
        b.lastViewedAt - a.lastViewedAt
        || b.idleSinceAt - a.idleSinceAt
        || a.sessionId.localeCompare(b.sessionId)
    ));

    const keepCount = Math.max(0, Math.trunc(params.recentKeepCount) - consumedKeepSlots);
    const evictSessionIds: string[] = [];
    const deferredSessionIds: string[] = [];
    let nextSweepDelayMs: number | null = null;

    for (const candidate of candidates.slice(keepCount)) {
        const idleAnchorAt = Math.max(candidate.idleSinceAt, candidate.lastViewedAt);
        const idleForMs = params.nowMs - idleAnchorAt;
        if (idleForMs >= params.graceMs) {
            evictSessionIds.push(candidate.sessionId);
            continue;
        }
        deferredSessionIds.push(candidate.sessionId);
        const remainingMs = params.graceMs - idleForMs;
        nextSweepDelayMs = nextSweepDelayMs === null ? remainingMs : Math.min(nextSweepDelayMs, remainingMs);
    }

    return { evictSessionIds, deferredSessionIds, nextSweepDelayMs };
}

function readFiniteTimestamp(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

type HydratedContentSource = Readonly<{
    readHydratedIds: () => Iterable<string>;
    evict: (ids: readonly string[]) => void;
}>;

export type HydratedContentRetention = Readonly<{
    retain: (ids: readonly string[]) => () => void;
    isRetained: (id: string) => boolean;
    scheduleSweep: () => void;
    reset: () => void;
}>;

export type SessionTranscriptRetentionController = Readonly<{
    /** Coalesced, debounced transcript eviction sweep request. */
    scheduleSweep: () => void;
    registerSource: (source: HydratedContentSource) => HydratedContentRetention;
    dispose: () => void;
}>;

export function createSessionTranscriptRetentionController(deps: Readonly<{
    readHydratedSessionIds: () => readonly string[];
    readProtectedSessionIds: () => ReadonlySet<string>;
    readBudgetConsumingProtectedSessionIds?: () => ReadonlySet<string>;
    readLastViewedAtBySessionId: () => Readonly<Record<string, number>>;
    evictSessionTranscript: (sessionId: string) => void;
    tuning: SessionTranscriptRetentionTuning;
    now?: () => number;
}>): SessionTranscriptRetentionController {
    const now = deps.now ?? (() => Date.now());
    const sources: Array<{ dueAt: number; sweep: (nowMs: number) => void; clear: () => void }> = [];
    let pendingTimer: ReturnType<typeof setTimeout> | undefined;
    let pendingDueAt = Infinity;
    let disposed = false;

    const armTimer = () => {
        if (disposed) return;
        const dueAt = Math.min(...sources.map(source => source.dueAt));
        if (dueAt === pendingDueAt) return;
        if (pendingTimer !== undefined) clearTimeout(pendingTimer);
        pendingDueAt = dueAt;
        pendingTimer = dueAt === Infinity ? undefined : setTimeout(() => {
            pendingTimer = undefined;
            pendingDueAt = Infinity;
            const nowMs = now();
            for (const source of sources) {
                if (source.dueAt > nowMs) continue;
                source.dueAt = Infinity;
                source.sweep(nowMs);
            }
            armTimer();
        }, Math.max(0, dueAt - now()));
    };

    const registerSource = (content: HydratedContentSource, transcript?: Readonly<{
        readProtectedIds: () => ReadonlySet<string>;
        readBudgetConsumingProtectedIds?: () => ReadonlySet<string>;
        readLastViewedAtById: () => Readonly<Record<string, number>>;
    }>): HydratedContentRetention => {
        const idleSince = new Map<string, number>();
        const lastViewed = new Map<string, number>();
        const holds = new Map<string, Set<symbol>>();
        const source = {
            dueAt: Infinity,
            clear() {
                source.dueAt = Infinity;
                idleSince.clear();
                lastViewed.clear();
                holds.clear();
            },
            sweep(nowMs: number) {
                const hydrated = new Set(content.readHydratedIds());
                const protectedIds = transcript?.readProtectedIds() ?? new Set(holds.keys());
                for (const id of idleSince.keys()) {
                    if (!hydrated.has(id) || protectedIds.has(id)) idleSince.delete(id);
                }
                for (const id of lastViewed.keys()) {
                    if (!hydrated.has(id) && !protectedIds.has(id)) lastViewed.delete(id);
                }
                for (const id of hydrated) {
                    if (!protectedIds.has(id) && !idleSince.has(id)) idleSince.set(id, nowMs);
                }
                const plan = planSessionTranscriptEviction({
                    hydratedSessionIds: [...hydrated],
                    protectedSessionIds: protectedIds,
                    budgetConsumingProtectedSessionIds: transcript?.readBudgetConsumingProtectedIds?.(),
                    lastViewedAtBySessionId: transcript?.readLastViewedAtById() ?? Object.fromEntries(lastViewed),
                    idleSinceAtBySessionId: idleSince,
                    nowMs,
                    recentKeepCount: deps.tuning.recentKeepCount,
                    graceMs: deps.tuning.graceMs,
                });
                if (plan.nextSweepDelayMs !== null) {
                    source.dueAt = nowMs + Math.max(plan.nextSweepDelayMs, deps.tuning.sweepDebounceMs);
                }
                for (const id of plan.evictSessionIds) {
                    idleSince.delete(id);
                    lastViewed.delete(id);
                }
                if (plan.evictSessionIds.length > 0) content.evict(plan.evictSessionIds);
            },
        };
        sources.push(source);

        const scheduleSweep = () => {
            if (disposed) return;
            source.dueAt = Math.min(source.dueAt, now() + deps.tuning.sweepDebounceMs);
            armTimer();
        };

        return {
            scheduleSweep,
            isRetained: id => holds.has(id),
            retain(ids) {
                const consumer = Symbol();
                const uniqueIds = new Set(ids);
                const viewedAt = now();
                for (const id of uniqueIds) {
                    const readers = holds.get(id) ?? new Set<symbol>();
                    readers.add(consumer);
                    holds.set(id, readers);
                    lastViewed.set(id, viewedAt);
                    idleSince.delete(id);
                }
                return () => {
                    let released = false;
                    for (const id of uniqueIds) {
                        const readers = holds.get(id);
                        if (!readers?.delete(consumer) || readers.size !== 0) continue;
                        holds.delete(id);
                        released = true;
                    }
                    if (released) scheduleSweep();
                };
            },
            reset() {
                source.clear();
                armTimer();
            },
        };
    };

    const transcript = registerSource({
        readHydratedIds: deps.readHydratedSessionIds,
        evict: ids => { for (const id of ids) deps.evictSessionTranscript(id); },
    }, {
        readProtectedIds: deps.readProtectedSessionIds,
        readBudgetConsumingProtectedIds: deps.readBudgetConsumingProtectedSessionIds ?? readHiddenRetainedSessionTranscriptConsumerSessionIds,
        readLastViewedAtById: deps.readLastViewedAtBySessionId,
    });

    return {
        scheduleSweep: transcript.scheduleSweep,
        registerSource: content => registerSource(content),
        dispose() {
            disposed = true;
            if (pendingTimer !== undefined) clearTimeout(pendingTimer);
            for (const source of sources) source.clear();
        },
    };
}
