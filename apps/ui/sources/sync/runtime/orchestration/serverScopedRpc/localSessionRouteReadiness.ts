import type { Session } from '@/sync/domains/state/storageTypes';
import { readRegisteredStorageState, subscribeRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
import { captureActiveServerAccountScopeCurrentness } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { hasOpenedSessionRouteData, isHydratedSessionCurrentForListState } from '@/sync/domains/session/hasAuthoritativeSessionRouteData';
import { readSessionListRowForServerId, resolveSessionListHomeSubscriptionKeys } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { readSessionFullPublicationUpdatedAt } from '@/sync/domains/session/sessionRuntimeObservation';
import { getAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { CREATED_SESSION_NOT_AVAILABLE_LOCALLY_ERROR } from '@/sync/runtime/sessionMessageDeliveryErrors';
import { HappyError } from '@/utils/errors/errors';

// This grace covers only server-to-client propagation after spawn has already
// succeeded. Provider startup remains owned by the spawn action.
const POST_SPAWN_SESSION_VISIBILITY_GRACE_MS = 10_000;
const POST_SPAWN_SESSION_VISIBILITY_RETRY_MS = 250;

export type EnsureSessionVisibleForMessageRoute = (
    sessionId: string,
    options?: Readonly<{ forceRefresh?: boolean; serverId?: string }>,
) => Promise<unknown>;

export function normalizeServerScopeId(raw: unknown): string {
    return String(raw ?? '').trim();
}

export function readRouteHydrationResultKind(value: unknown): string | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return null;
    }
    const kind = (value as { kind?: unknown }).kind;
    return typeof kind === 'string' && kind.trim().length > 0 ? kind.trim() : null;
}

export function buildRouteHydrationOptions(serverId?: string | null, forceRefresh = true): Readonly<{ forceRefresh: boolean; serverId?: string }> {
    const normalizedServerId = normalizeServerScopeId(serverId);
    return normalizedServerId
        ? { forceRefresh, serverId: normalizedServerId }
        : { forceRefresh };
}

export async function requireLocalSessionVisibleForRoute(params: Readonly<{
    sessionId: string;
    serverId?: string | null;
    getStoredSession: (sessionId: string) => Session | null;
    ensureSessionVisibleForMessageRoute?: EnsureSessionVisibleForMessageRoute | null;
    forceRefresh?: boolean;
    /**
     * Consumer-specific proof required after the one authoritative hydration
     * attempt. This stays here so route consumers do not grow local polling or
     * competing readiness loops.
     */
    isLocalSessionReady?: (session: Session) => boolean;
}>): Promise<Session> {
    if (typeof params.ensureSessionVisibleForMessageRoute === 'function') {
        const hydration = await params.ensureSessionVisibleForMessageRoute(
            params.sessionId,
            buildRouteHydrationOptions(params.serverId, params.forceRefresh),
        );
        const hydrationKind = readRouteHydrationResultKind(hydration);
        if (hydrationKind && hydrationKind !== 'available') {
            const code = hydration && typeof hydration === 'object' && 'errorCode' in hydration
                && typeof hydration.errorCode === 'string' ? hydration.errorCode : undefined;
            throw new HappyError(CREATED_SESSION_NOT_AVAILABLE_LOCALLY_ERROR, hydrationKind === 'retryable_failure' || code === 'not_found', {
                code,
                details: hydration,
            });
        }
    }

    const session = params.getStoredSession(params.sessionId);
    if (!session) {
        throw new Error(CREATED_SESSION_NOT_AVAILABLE_LOCALLY_ERROR);
    }
    if (params.isLocalSessionReady && !params.isLocalSessionReady(session)) {
        throw new Error(CREATED_SESSION_NOT_AVAILABLE_LOCALLY_ERROR);
    }
    return session;
}

function readSpawnedSessionPublication(sessionId: string, serverId: string) {
    const state = readRegisteredStorageState();
    const session = state?.sessions[sessionId];
    return {
        session: session && (!serverId || areServerProfileIdentifiersEquivalent(session.serverId, serverId)) ? session : undefined,
        listRow: readSessionListRowForServerId(state?.sessionListRowsByServerId, serverId, sessionId),
    };
}

async function waitForSpawnedSessionPublication(params: Readonly<{
    sessionId: string;
    serverId: string;
    before: ReturnType<typeof readSpawnedSessionPublication>;
    scope: ReturnType<typeof captureActiveServerAccountScopeCurrentness>;
    waitMs: number;
    retryAfterDelay: boolean;
}>): Promise<boolean> {
    let unsubscribe: (() => void) | undefined;
    let retirement: ReturnType<typeof params.scope.onRetire> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await new Promise<boolean>(resolve => {
            const observe = () => {
                if (!params.scope.isCurrent()) return resolve(false);
                const { session, listRow } = readSpawnedSessionPublication(params.sessionId, params.serverId);
                if (listRow && listRow !== params.before.listRow) return resolve(true);
                if (session && session !== params.before.session && hasOpenedSessionRouteData(session)
                    && (!listRow || isHydratedSessionCurrentForListState(session, () => listRow, readSessionFullPublicationUpdatedAt(session), undefined, 'opened'))) {
                    resolve(true);
                }
            };
            unsubscribe = subscribeRegisteredStorageState(observe, { sessions: [params.sessionId], sessionListRowsByServerId: resolveSessionListHomeSubscriptionKeys(params.serverId) });
            retirement = params.scope.onRetire(() => resolve(false));
            timer = setTimeout(() => resolve(params.retryAfterDelay), params.waitMs);
            // The exact row can arrive while the shared read is finishing.
            observe();
        });
    } finally {
        unsubscribe?.();
        retirement?.dispose();
        clearTimeout(timer);
    }
}

export async function requireSpawnedSessionVisibleForRoute(params: Readonly<{
    sessionId: string;
    serverId?: string | null;
    getStoredSession: (sessionId: string) => Session | null;
    ensureSessionVisibleForMessageRoute?: EnsureSessionVisibleForMessageRoute | null;
}>): Promise<Session> {
    // Hydration already owns created-row publication and freshness. Presentation
    // consumes it; follow-up mutation consumers retain their explicit refresh.
    const readiness = { ...params, forceRefresh: false };
    if (typeof params.ensureSessionVisibleForMessageRoute !== 'function') {
        return await requireLocalSessionVisibleForRoute(readiness);
    }

    const serverId = normalizeServerScopeId(params.serverId) || normalizeServerScopeId(getAppliedActiveServerSnapshot().serverId);
    const scope = captureActiveServerAccountScopeCurrentness();
    const deadline = Date.now() + POST_SPAWN_SESSION_VISIBILITY_GRACE_MS;
    while (true) {
        const before = readSpawnedSessionPublication(params.sessionId, serverId);
        try {
            return await requireLocalSessionVisibleForRoute(readiness);
        } catch (error) {
            const awaitingPush = error instanceof HappyError && readRouteHydrationResultKind(error.details) === 'awaiting_push';
            if (!isCreatedSessionUnavailableLocally(error)
                || (error instanceof HappyError && !error.canTryAgain && !awaitingPush)) {
                throw error;
            }
            const remainingMs = deadline - Date.now();
            if (remainingMs <= 0 || !scope.isCurrent()) throw error;
            // A stale read has already handed off to push. Only propagation
            // misses keep the existing bounded recovery if no hint is delivered.
            const retry = await waitForSpawnedSessionPublication({
                sessionId: params.sessionId, serverId, before, scope,
                waitMs: awaitingPush ? remainingMs : Math.min(POST_SPAWN_SESSION_VISIBILITY_RETRY_MS, remainingMs),
                retryAfterDelay: !awaitingPush,
            });
            if (!retry || !scope.isCurrent()) throw error;
        }
    }
}

export function isCreatedSessionUnavailableLocally(error: unknown): boolean {
    return error instanceof Error && error.message === CREATED_SESSION_NOT_AVAILABLE_LOCALLY_ERROR;
}
