import * as React from 'react';
import { resolveSessionListHomeSubscriptionKeys } from '@/sync/domains/session/listing/sessionListRowStateLookup';

import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';
import type {
    EnsureSessionVisibleForRouteResult,
    SessionRouteHydrationState,
} from '@/sync/domains/session/sessionRouteHydrationState';
import { storage } from '@/sync/domains/state/storageStore';
import { areSnapshotProjectionsEquivalent } from '@/sync/domains/state/structuralSharing';
import { sync } from '@/sync/sync';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { hasCurrentSessionTurnsProjection } from '@/sync/domains/session/hasAuthoritativeSessionRouteData';
import { readHydratedRouteSnapshot, readHydratedRouteServerSnapshot, resolveHydratedServerIdForRouteResult, type SessionRouteEncryptionReader } from './routeHydrationSnapshot';
import { isSessionContentReadable, readSessionContentAvailability } from '@/sync/domains/session/encryptedContentAvailability';
import {
    projectSessionBlockedSurfacePresentation,
    resolveSessionLinkBlockedSurfaceState,
} from '@/components/sessions/shell/sessionBlockedSurfaceState';
import { useDestinationPageTitle } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useDestinationVisibilitySignal } from '@/components/appShell/workspace/destinationInstanceContext';
import { followSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { t } from '@/text';
import { usePublishCurrentUiContext } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';

type SessionRouteHydrationStateRecord = Readonly<{
    routeKey: string;
    state: SessionRouteHydrationState;
}>;

function normalizeRouteId(value: unknown): string {
    return String(value ?? '').trim();
}

function createLoadingState(
    sessionId: string,
    serverId: string | undefined,
    reason: Extract<SessionRouteHydrationState, { kind: 'loading' }>['reason'],
): SessionRouteHydrationState {
    return {
        kind: 'loading',
        sessionId,
        ...(serverId ? { serverId } : {}),
        reason,
    };
}

function createAvailableState(sessionId: string, serverId?: string): SessionRouteHydrationState {
    return {
        kind: 'available',
        sessionId,
        ...(serverId ? { serverId } : {}),
    };
}

function createRetryingState(
    sessionId: string,
    serverId: string | undefined,
    cause: Extract<SessionRouteHydrationState, { kind: 'retrying' }>['cause'],
): SessionRouteHydrationState {
    return {
        kind: 'retrying',
        sessionId,
        ...(serverId ? { serverId } : {}),
        cause,
    };
}

function createMissingState(
    sessionId: string,
    serverId: string | undefined,
    cause: Extract<SessionRouteHydrationState, { kind: 'missing' }>['cause'],
    signInTeamId?: string,
): SessionRouteHydrationState {
    return {
        kind: 'missing',
        sessionId,
        ...(serverId ? { serverId } : {}),
        cause,
        ...(signInTeamId ? { signInTeamId } : {}),
    };
}

type SessionHydrationOptions = Readonly<{
    serverId?: string;
    forceRefresh?: boolean;
    hydrateMessages?: boolean;
    includeTurnsProjection?: boolean;
}>;

/**
 * Best-effort hydration for deep links / hard refreshes.
 *
 * Some session sub-routes (e.g. fullscreen sidebar/details screens on mobile) can be opened directly
 * without mounting the main `SessionView`, which normally ensures the session exists in storage and
 * initializes its encryption state. Without this, any session-scoped RPC will fail with
 * "Session encryption not found".
 *
 * On failure, this hook retries with exponential backoff to handle transient errors
 * (server switch in flight, temporary RPC failure, stale encryption state, etc.).
 */
function useSessionHydration(
    sessionId: string,
    tag: string,
    options: SessionHydrationOptions | undefined,
    requireVisibleDestination: boolean,
): SessionRouteHydrationState & Readonly<{ retry(): void }> {
    const normalizedSessionId = normalizeSessionId(sessionId);
    const normalizedServerId = String(options?.serverId ?? '').trim();
    const routeServerId = normalizedServerId || undefined;
    const routeKey = `${routeServerId ?? ''}\n${normalizedSessionId}`;
    const hydratedReader = React.useRef<Readonly<{ routeKey: string; read: SessionRouteEncryptionReader }> | null>(null);
    const readRouteSnapshot = () => readHydratedRouteSnapshot(normalizedSessionId, routeServerId,
        hydratedReader.current?.routeKey === routeKey ? hydratedReader.current.read : undefined);
    const forceRefresh = options?.forceRefresh === true;
    const hydrateMessages = options?.hydrateMessages;
    const includeTurnsProjection = options?.includeTurnsProjection;
    // The destination owns its detail demand. Embedded readers can still need the same
    // Session for work such as approvals even when they are in a retained destination.
    const destinationVisibility = useDestinationVisibilitySignal();
    const hydrationDemand = React.useMemo(() => ({
        get: () => {
            const visible = destinationVisibility.get();
            if (requireVisibleDestination && !visible) return 'hidden';
            return includeTurnsProjection === true && visible ? 'turns' : 'details';
        },
        subscribe: destinationVisibility.subscribe,
    }), [destinationVisibility, includeTurnsProjection, requireVisibleDestination]);
    const subscribeHydration = React.useCallback((listener: () => void) => storage.subscribe(listener, {
        sessions: normalizedSessionId ? [normalizedSessionId] : [],
        sessionListRowsByServerId: routeServerId ? resolveSessionListHomeSubscriptionKeys(routeServerId) : true,
    }), [normalizedSessionId, routeServerId]);
    // Metadata can stay authoritative while content becomes readable or its turn part is withdrawn.
    // Follow that existing turn demand in the same scoped subscription, not just metadata readiness.
    const readHydrationSnapshot = () => {
        if (!readRouteSnapshot()) return 'missing';
        const session = storage.getState().sessions[normalizedSessionId];
        return includeTurnsProjection === true && session !== undefined
            && isSessionContentReadable(readSessionContentAvailability(session))
            && !hasCurrentSessionTurnsProjection(session) ? 'turns-needed' : 'available';
    };
    const hydrationSnapshot = React.useSyncExternalStore(
        subscribeHydration,
        readHydrationSnapshot,
        readHydrationSnapshot,
    );
    const hasHydratedSession = hydrationSnapshot !== 'missing';
    const [routeStateRecord, setRouteStateRecord] = React.useState<SessionRouteHydrationStateRecord>(() => ({
        routeKey,
        state: !normalizedSessionId
            ? createMissingState('', routeServerId, 'not_found')
            : !forceRefresh && readRouteSnapshot()
                ? createAvailableState(normalizedSessionId, routeServerId)
                : createLoadingState(normalizedSessionId, routeServerId, forceRefresh ? 'refreshing' : 'cold'),
    }));
    // A reading that settles where it already is (an empty request, a Session already available) keeps
    // its record, so every reader (each Inbox approval row reads its requester here) renders once.
    const routeStateRecordRef = React.useRef(routeStateRecord);
    routeStateRecordRef.current = routeStateRecord;
    const publishRouteState = React.useCallback((next: SessionRouteHydrationStateRecord) => setRouteStateRecord(
        (current) => current.routeKey === next.routeKey && areSnapshotProjectionsEquivalent(current.state, next.state) ? current : next,
    ), []);
    const retryCurrent = React.useRef<Readonly<{ routeKey: string; invoke(): void }> | null>(null);
    const retry = React.useCallback(() => {
        if (retryCurrent.current?.routeKey === routeKey) retryCurrent.current.invoke();
    }, [routeKey]);

    React.useEffect(() => {
        return followSignal(hydrationDemand, (demand) => {
            if (!normalizedSessionId) {
                publishRouteState({ routeKey, state: createMissingState('', routeServerId, 'not_found') });
                return;
            }
            if (demand === 'hidden') return;
            let canceled = false;
            let retryTimeoutId: ReturnType<typeof setTimeout> | null = null;
            let attemptCount = 0;
            let pending = false;

            const needsTurnsProjection = demand === 'turns' && hydrationSnapshot === 'turns-needed';
            const alreadyAvailable = !forceRefresh && hasHydratedSession && !needsTurnsProjection;
            // An update can leave an already-shown Session briefly behind its observed documents (an owner
            // view still at the previous metadata revision). Re-reading it is revalidation, not loading:
            // the route keeps showing the Session, so its surface is not redrawn through `loading` and back.
            const revalidatingAvailable = !forceRefresh && !needsTurnsProjection
                && routeStateRecordRef.current.routeKey === routeKey
                && routeStateRecordRef.current.state.kind === 'available';
            if (alreadyAvailable) {
                publishRouteState({ routeKey, state: createAvailableState(normalizedSessionId, routeServerId) });
            } else if (!revalidatingAvailable) {
                publishRouteState({
                    routeKey,
                    state: createLoadingState(normalizedSessionId, routeServerId, forceRefresh ? 'refreshing' : 'store-miss'),
                });
            }

            const attemptHydration = (refresh = forceRefresh) => {
                if (canceled || pending) return;
                pending = true;

                attemptCount++;
                const hydrationOptions = {
                    ...(refresh ? { forceRefresh: true } : {}),
                    ...(routeServerId ? { serverId: routeServerId } : {}),
                    ...(hydrateMessages !== undefined ? { hydrateMessages } : {}),
                    ...(includeTurnsProjection !== undefined ? { includeTurnsProjection } : {}),
                    onHydratedSessionReader: (read: SessionRouteEncryptionReader) => {
                        if (!canceled) hydratedReader.current = { routeKey, read };
                    },
                };
                const promise = (sync.ensureSessionVisibleForMessageRoute as (
                    sessionId: string,
                    options?: Readonly<{ forceRefresh?: boolean; serverId?: string; hydrateMessages?: boolean; includeTurnsProjection?: boolean }>,
                ) => Promise<EnsureSessionVisibleForRouteResult>)(normalizedSessionId, Object.keys(hydrationOptions).length > 0 ? hydrationOptions : undefined);
                fireAndForget(promise, { tag });

                void promise
                    .then((result) => {
                        if (canceled) return;
                        if (result.kind === 'missing') {
                            publishRouteState({
                                routeKey,
                                state: createMissingState(
                                    normalizedSessionId,
                                    routeServerId ?? (normalizeRouteId(result.serverId) || undefined),
                                    result.cause,
                                    result.signInTeamId,
                                ),
                            });
                            return;
                        }
                        if (result.kind === 'awaiting_push') {
                            // The canonical owner refused this observation. Retain recovery controls;
                            // a fresh store publication or explicit retry advances the route, not a timer.
                            publishRouteState({ routeKey, state: createRetryingState(normalizedSessionId, routeServerId, 'unknown') });
                            return;
                        }
                        if (result.kind === 'available') {
                            const hydratedServerId = resolveHydratedServerIdForRouteResult(
                                normalizedSessionId,
                                routeServerId,
                                result,
                                hydratedReader.current?.routeKey === routeKey ? hydratedReader.current.read : undefined,
                            );
                            if (hydratedServerId !== null) {
                                publishRouteState({
                                    routeKey,
                                    state: createAvailableState(normalizedSessionId, hydratedServerId),
                                });
                                return;
                            }
                        }
                        publishRouteState({
                            routeKey,
                            state: createRetryingState(
                                normalizedSessionId,
                                routeServerId,
                                result.kind === 'retryable_failure' ? result.cause : 'decrypting',
                            ),
                        });
                        // Retry with exponential backoff: 2s, 4s, 8s, 16s, max 30s
                        const retryDelayMs = Math.min(2000 * Math.pow(2, attemptCount - 1), 30000);
                        retryTimeoutId = setTimeout(() => {
                            if (!canceled) {
                                attemptHydration(refresh);
                            }
                        }, retryDelayMs);
                    })
                    .catch(() => {
                        if (canceled) return;
                        publishRouteState({
                            routeKey,
                            state: createRetryingState(normalizedSessionId, routeServerId, 'unknown'),
                        });
                        // Retry with exponential backoff: 2s, 4s, 8s, 16s, max 30s
                        const retryDelayMs = Math.min(2000 * Math.pow(2, attemptCount - 1), 30000);
                        retryTimeoutId = setTimeout(() => {
                            if (!canceled) {
                                attemptHydration(refresh);
                            }
                        }, retryDelayMs);
                    })
                    .finally(() => { pending = false; });
            };

            const retryNow = () => {
                if (canceled || pending) return;
                if (retryTimeoutId !== null) {
                    clearTimeout(retryTimeoutId);
                    retryTimeoutId = null;
                }
                publishRouteState({ routeKey, state: createLoadingState(normalizedSessionId, routeServerId, 'refreshing') });
                attemptHydration(true);
            };
            retryCurrent.current = { routeKey, invoke: retryNow };
            if (!alreadyAvailable) attemptHydration();

            return () => {
                canceled = true;
                if (retryCurrent.current?.invoke === retryNow) retryCurrent.current = null;
                if (retryTimeoutId !== null) {
                    clearTimeout(retryTimeoutId);
                }
            };
        });
    }, [forceRefresh, hasHydratedSession, hydrationSnapshot, hydrateMessages, includeTurnsProjection, normalizedSessionId, publishRouteState, routeKey, routeServerId, tag, hydrationDemand]);

    const routeState = routeStateRecord.routeKey === routeKey
        ? routeStateRecord.state
        : createLoadingState(normalizedSessionId, routeServerId, 'server-switch');

    const hydratedAvailableServerId = normalizedSessionId && hasHydratedSession && routeState.kind !== 'missing'
        ? readHydratedRouteServerSnapshot(normalizedSessionId, routeServerId,
            hydratedReader.current?.routeKey === routeKey ? hydratedReader.current.read : undefined) ?? routeServerId
        : null;
    const hydratedAvailableState = React.useMemo<SessionRouteHydrationState | null>(() => {
        if (hydratedAvailableServerId === null) return null;
        return createAvailableState(normalizedSessionId, hydratedAvailableServerId);
    }, [hydratedAvailableServerId, normalizedSessionId]);

    // The published record wins when it already says the same thing, so a Session that is briefly
    // re-read (and back) keeps one state identity for every reader.
    const currentState = hydratedAvailableState === null
        || (routeState.kind === 'available' && areSnapshotProjectionsEquivalent(routeState, hydratedAvailableState))
        ? routeState : hydratedAvailableState;
    return React.useMemo(() => ({ ...currentState, retry }), [currentState, retry]);
}

export function useHydrateSession(sessionId: string, tag: string, options?: SessionHydrationOptions) {
    return useSessionHydration(sessionId, tag, options, false);
}

/** Route identity is published only by route consumers, never embedded or background Session reads. */
export function useReadSessionRouteHydration(
    sessionId: string,
    tag: string,
    options?: Parameters<typeof useHydrateSession>[2],
): SessionRouteHydrationState {
    // An opened transcript needs the bounded turn facts for grouping and workflow folds.
    // Detail-only/background readers keep using the same hydration owner without that demand.
    const result = useSessionHydration(sessionId, tag, {
        ...options,
        includeTurnsProjection: options?.includeTurnsProjection ?? options?.hydrateMessages !== false,
    }, true);
    // The route read owns absence; a loaded list/cache alone cannot establish it.
    const blocked = resolveSessionLinkBlockedSurfaceState(result);
    useDestinationPageTitle(result.kind !== 'missing' ? undefined
        : blocked?.kind === 'client_e2ee_required'
            ? projectSessionBlockedSurfacePresentation(blocked, { collaborationAvailable: false }).title
            : t(blocked?.kind === 'team_sign_in_required' ? 'teams.entry.ssoRequiredTitle' : 'errors.sessionDeleted'));
    return result;
}

function usePublishSessionRouteHydration(hydration: SessionRouteHydrationState): void {
    usePublishCurrentUiContext(React.useMemo(() => ({ sessionRouteHydration: hydration }), [hydration]));
}

/** A retained route can publish its hydration without subscribing its body to contextual eligibility. */
export function SessionRouteHydrationPublication({ hydration }: Readonly<{ hydration: SessionRouteHydrationState }>): null {
    usePublishSessionRouteHydration(hydration);
    return null;
}

export function useHydrateSessionForRoute(
    sessionId: string,
    tag: string,
    options?: Parameters<typeof useHydrateSession>[2],
): SessionRouteHydrationState {
    const hydration = useReadSessionRouteHydration(sessionId, tag, options);
    usePublishSessionRouteHydration(hydration);
    return hydration;
}
