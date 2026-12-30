import * as React from 'react';
import { useActiveServerAccountScope, useSession } from '@/sync/domains/state/storage';
import { useSessionListRuntimeDeadlineNowMs } from '@/hooks/session/sessionListRuntimeClock';
import { nowServerMs } from '@/sync/runtime/time';
import { derivePendingRequestFlagsFromSession, listPendingSessionRequests } from '../pending/listPendingSessionRequests';
import { readSessionRuntimePresentationFreshnessExpirations } from '../attention/runtimePresentation';
import { projectUiSessionAwareness, type UiSessionAwarenessProjection } from './sessionAwareness';
import type { Session } from '@/sync/domains/state/storageTypes';
import { selectFirstSessionPendingRequest } from '@/activity/presentation/rankPendingOccurrences';
import type { SessionPendingRequest } from '@happier-dev/session-core/pending';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { buildPermissionToolCallRoute } from '@/utils/sessions/permissions/buildPermissionToolCallRoute';
import { isSessionContentReadable, readSessionContentAvailability } from '../encryptedContentAvailability';
import { useSessionContentDemand } from '../useSessionContentDemand';
import { getSessionSurfaceVisibilityResetVersion, subscribeSessionSurfaceVisibilityReset } from '../sessionSurfaceVisibility';

const NO_PENDING_REQUESTS: readonly SessionPendingRequest[] = Object.freeze([]);
export type SessionAwarenessScopeOptions = Readonly<{ accountLifetime: ServerAccountScopeLifetime | null; enabled?: boolean }>;

type AwarenessBinding<TSession extends Session | null, TAwareness extends UiSessionAwarenessProjection | null> = Readonly<{
    session: TSession;
    awareness: TAwareness;
    /** A scoped cold source is still being acquired, not yet known unavailable. */
    contentPending: boolean;
    turnStartedAtMs: number | null;
    pendingRequests: readonly SessionPendingRequest[];
    /** Existing pending-navigation landing consumes this exact id/source after opening requestHref. */
    firstPendingRequest: SessionPendingRequest | null;
    requestHref: string | null;
}>;

/** When the turn in progress started; null while no turn runs. Every elapsed clock reads this one fact. */
export function readSessionTurnStartedAtMs(session: Pick<Session, 'latestTurnStatus' | 'latestTurnStatusObservedAt'>): number | null {
    return session.latestTurnStatus === 'in_progress'
        && typeof session.latestTurnStatusObservedAt === 'number'
        && Number.isFinite(session.latestTurnStatusObservedAt) ? session.latestTurnStatusObservedAt : null;
}

/** Incumbent app awareness subscription, shared without importing the transcript host. */
export function useSessionAwareness(sessionId: string, serverId: string | null, fallbackSession: Session): AwarenessBinding<Session, UiSessionAwarenessProjection>;
export function useSessionAwareness(sessionId: string, serverId: string | null): AwarenessBinding<Session | null, UiSessionAwarenessProjection | null>;
export function useSessionAwareness(sessionId: string, serverId: string | null, fallbackSession: Session | undefined,
    options: SessionAwarenessScopeOptions): AwarenessBinding<Session | null, UiSessionAwarenessProjection | null>;
export function useSessionAwareness(sessionId: string, serverId: string | null, fallbackSession?: Session, options?: SessionAwarenessScopeOptions) {
    const accountLifetime = options?.accountLifetime;
    const scopeRequired = options !== undefined;
    const enabled = options?.enabled !== false;
    const activeScope = useActiveServerAccountScope(scopeRequired ? serverId : null);
    const subscribeScope = React.useCallback((notify: () => void) => {
        const subscription = accountLifetime?.onRetire(notify);
        return () => subscription?.dispose();
    }, [accountLifetime]);
    const readCurrentScope = React.useCallback(() => enabled && (!scopeRequired
        || (accountLifetime?.isCurrent() === true && areServerProfileIdentifiersEquivalent(accountLifetime.scope.serverId, serverId)
            // The focused Home must hold this very Account; for any other Home its own lifetime decides alone.
            && (activeScope === null || areServerAccountScopesEqual(accountLifetime.scope, activeScope)))),
    [accountLifetime, activeScope, enabled, scopeRequired, serverId]);
    const currentScope = React.useSyncExternalStore(subscribeScope, readCurrentScope, readCurrentScope);
    const resetVersion = React.useSyncExternalStore(subscribeSessionSurfaceVisibilityReset,
        getSessionSurfaceVisibilityResetVersion, getSessionSurfaceVisibilityResetVersion);
    const acquisition = React.useMemo(() => ({ sessionId, serverId, accountLifetime, currentScope, resetVersion }),
        [sessionId, serverId, accountLifetime, currentScope, resetVersion]);
    const [settledAcquisition, setSettledAcquisition] = React.useState<typeof acquisition | null>(null);
    const onContentSettled = React.useCallback(() => setSettledAcquisition(acquisition), [acquisition]);
    // Explicit scoped leaves demand a fresh snapshot even when their Session was never opened.
    // The existing list-content owner shares exact reads and live metadata updates, never messages.
    // Incumbent unscoped Summary/transcript callers retain their host-owned acquisition lifecycle.
    useSessionContentDemand(scopeRequired && serverId ? [{ serverId, sessionId }] : [], {
        active: currentScope && scopeRequired,
        hydrate: 'viewport', resetVersion, tag: 'session-awareness',
        onSettled: scopeRequired ? onContentSettled : undefined,
    });
    const liveSession = useSession(currentScope ? sessionId : '', currentScope ? serverId : null);
    // Summary retains its already-authorized shell while a live row is absent.
    // App transcripts deliberately provide no fallback and never invent activity.
    const session = currentScope ? liveSession ?? fallbackSession ?? null : null;
    const pendingFlags = React.useMemo(() => session ? derivePendingRequestFlagsFromSession(session, []) : null, [session]);
    const readNextRefreshAtMs = React.useCallback((nowLocalMs: number): number | null => {
        if (!session || !pendingFlags) return null;
        const clockOffset = nowServerMs() - Date.now();
        const nowSrvMs = nowLocalMs + clockOffset;
        const expirations = readSessionRuntimePresentationFreshnessExpirations({
            ...session,
            ...pendingFlags,
        }, nowSrvMs).filter((expiry) => expiry > nowSrvMs);
        return expirations.length > 0 ? Math.min(...expirations) - clockOffset : null;
    }, [pendingFlags, session]);
    const localNow = useSessionListRuntimeDeadlineNowMs(readNextRefreshAtMs, session !== null);
    const serverNow = React.useMemo(() => localNow + (nowServerMs() - Date.now()), [localNow, session]);
    const awareness = React.useMemo(() => session && pendingFlags ? projectUiSessionAwareness(session, serverNow, {
        hasPendingPermissionRequests: pendingFlags.hasPendingPermissionRequests,
        hasPendingUserActionRequests: pendingFlags.hasPendingUserActionRequests,
    }) : null, [pendingFlags, serverNow, session]);
    const turnStartedAtMs = session ? readSessionTurnStartedAtMs(session) : null;
    const pendingRequests = React.useMemo(() => session && isSessionContentReadable(readSessionContentAvailability(session))
        // Explicit empty transcript prevents a same-id ambient transcript from another Home entering this scoped row.
        ? listPendingSessionRequests(session, []) : NO_PENDING_REQUESTS, [session]);
    const firstPendingRequest = React.useMemo(() => selectFirstSessionPendingRequest(pendingRequests), [pendingRequests]);
    const requestHref = firstPendingRequest && serverId ? buildPermissionToolCallRoute({ sessionId, serverId, location: null }) : null;
    const contentPending = scopeRequired && currentScope && settledAcquisition !== acquisition;
    return React.useMemo(() => ({
        session,
        awareness,
        contentPending,
        turnStartedAtMs,
        pendingRequests,
        firstPendingRequest,
        requestHref,
    }), [awareness, contentPending, firstPendingRequest, pendingRequests, requestHref, session, turnStartedAtMs]);
}
