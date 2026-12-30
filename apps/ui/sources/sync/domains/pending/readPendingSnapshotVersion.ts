import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readSessionListRowForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';

/** The Main Pending revision observed for this Home and Account. */
export function readPendingSnapshotVersion(
    state: Readonly<{
        sessionListRowsByServerId: Parameters<typeof readSessionListRowForServerId>[0];
        sessions: Readonly<Record<string, { pendingVersion?: number }>>;
    }>,
    activeScope: ServerAccountScope | null,
    scope: ServerAccountScope,
    sessionId: string,
): number | null {
    const row = readSessionListRowForServerId(state.sessionListRowsByServerId, scope.serverId, sessionId);
    const sessionVersion = areServerAccountScopesEqual(activeScope, scope)
        ? state.sessions[sessionId]?.pendingVersion ?? null
        : null;
    // A mounted Session receives the socket revision before its list projection
    // may catch up. Both represent the same monotone Pending frontier; catching
    // up a projection must not invalidate a read of the already received revision.
    if (row?.pendingVersion === undefined) return sessionVersion;
    return sessionVersion === null ? row.pendingVersion : Math.max(row.pendingVersion, sessionVersion);
}
