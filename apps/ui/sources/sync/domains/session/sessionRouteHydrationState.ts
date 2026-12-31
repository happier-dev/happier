/**
 * The Home's detail-read refusal for a Team's accepted sign-in. This settles
 * the Session read without invalidating the Account's connection.
 */
const SESSION_TEAM_AUTHENTICATION_REFUSAL_CODES = ['team_authentication_required', 'team_authentication_unavailable'] as const;
type SessionTeamAuthenticationRefusalCode = typeof SESSION_TEAM_AUTHENTICATION_REFUSAL_CODES[number];

export function isSessionTeamAuthenticationRefusalCode(code: unknown): code is SessionTeamAuthenticationRefusalCode {
    return (SESSION_TEAM_AUTHENTICATION_REFUSAL_CODES as readonly unknown[]).includes(code);
}

export type SessionRouteHydrationMissingCause =
    | 'not_found'
    | 'unauthorized'
    | 'forbidden'
    | 'auth_unavailable'
    /** The by-ID owner settled that this tuple's metadata cannot be opened; retrying returns the same answer. */
    | 'metadata_unavailable'
    | SessionTeamAuthenticationRefusalCode
    | 'client_e2ee_required';

export type SessionRouteHydrationRetryCause =
    | 'network'
    | 'server_unavailable'
    | 'decrypting'
    | 'unknown';

export type SessionRouteHydrationState =
    | Readonly<{
        kind: 'loading';
        sessionId: string;
        serverId?: string;
        reason: 'cold' | 'server-switch' | 'store-miss' | 'refreshing';
    }>
    | Readonly<{
        kind: 'available';
        sessionId: string;
        serverId?: string;
    }>
    | Readonly<{
        kind: 'retrying';
        sessionId: string;
        serverId?: string;
        cause: SessionRouteHydrationRetryCause;
    }>
    | Readonly<{
        kind: 'missing';
        sessionId: string;
        serverId?: string;
        cause: SessionRouteHydrationMissingCause;
        signInTeamId?: string;
    }>;

export type EnsureSessionVisibleForRouteResult =
    | Readonly<{
        kind: 'available';
        sessionId: string;
        serverId?: string;
    }>
    | Readonly<{
        kind: 'missing';
        sessionId: string;
        serverId?: string;
        cause: SessionRouteHydrationMissingCause;
        signInTeamId?: string;
        errorCode?: string;
    }>
    | Readonly<{
        /** This observation was superseded; a new authority/publication or explicit retry must advance it. */
        kind: 'awaiting_push';
        sessionId: string;
        serverId?: string;
        errorCode: 'stale_response';
    }>
    | Readonly<{
        kind: 'retryable_failure';
        sessionId: string;
        serverId?: string;
        cause: SessionRouteHydrationRetryCause;
        errorCode?: string;
    }>;

export function createAvailableSessionRouteResult(sessionId: string, serverId?: string): Extract<EnsureSessionVisibleForRouteResult, { kind: 'available' }> {
    return { kind: 'available', sessionId, ...(serverId ? { serverId } : {}) };
}

export function createMissingSessionRouteResult(sessionId: string, serverId: string | undefined,
    cause: SessionRouteHydrationMissingCause): Extract<EnsureSessionVisibleForRouteResult, { kind: 'missing' }> {
    return { kind: 'missing', sessionId, ...(serverId ? { serverId } : {}), cause };
}

export function createRetryableSessionRouteResult(sessionId: string, serverId: string | undefined,
    cause: SessionRouteHydrationRetryCause): Extract<EnsureSessionVisibleForRouteResult, { kind: 'retryable_failure' }> {
    return { kind: 'retryable_failure', sessionId, ...(serverId ? { serverId } : {}), cause };
}

export function createAwaitingPushSessionRouteResult(sessionId: string, serverId?: string): Extract<EnsureSessionVisibleForRouteResult, { kind: 'awaiting_push' }> {
    return { kind: 'awaiting_push', sessionId, ...(serverId ? { serverId } : {}), errorCode: 'stale_response' };
}

export function readTerminalSessionRouteMissingCause(errorCode: string): SessionRouteHydrationMissingCause | null {
    return errorCode === 'not_found' || errorCode === 'unauthorized' || errorCode === 'forbidden'
        || errorCode === 'metadata_unavailable' || errorCode === 'client_e2ee_required'
        || isSessionTeamAuthenticationRefusalCode(errorCode) ? errorCode : null;
}

export function readRetryableSessionRouteCause(errorCode: string): SessionRouteHydrationRetryCause {
    if (errorCode === 'server_unavailable' || errorCode === 'server_unreachable' || errorCode === 'network_error') return 'server_unavailable';
    return errorCode === 'session_encryption_not_found' ? 'decrypting' : 'unknown';
}

export function isSessionRouteHydrationAvailable(state: SessionRouteHydrationState): boolean {
    return state.kind === 'available';
}

export function isSessionRouteHydrationMissing(state: SessionRouteHydrationState): boolean {
    return state.kind === 'missing';
}

export function isSessionRouteHydrationPending(state: SessionRouteHydrationState): boolean {
    return state.kind === 'loading' || state.kind === 'retrying';
}
