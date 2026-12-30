import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import type { SessionPeerWakeV1 } from '@happier-dev/protocol/sessions/awareness/projectionV1';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { hasSessionAgentInputAccess, isSessionAccessOwner, normalizeSessionAccessProjection } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import type { Session } from '@/sync/domains/state/storageTypes';
import { readSessionByIdHttp } from '@/sync/engine/sessions/sessionByIdHttp';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { runWithServerAccountScopeRequestGuard } from '@/sync/runtime/orchestration/serverScopedRpc/serverAccountScopeRequestGuard';
import { readSessionDetailAccessProjectionVersion } from './sessionDetailAccessProjection';

/** `none`: nothing is said to its owner, to somebody who can't write to it, or about an archived Session. */
export type SessionPeerState = 'none' | 'running' | `stopped:${number}`;

/** A running Session's metadata changes all the time and never the answer; a stopped one's says why it stopped. */
export function readSessionPeerState(
    session: Pick<Session, 'access' | 'accessLevel' | 'active' | 'archivedAt' | 'metadataVersion'>,
): SessionPeerState {
    if (session.archivedAt || isSessionAccessOwner(session.access, session.accessLevel) || !hasSessionAgentInputAccess(session)) return 'none';
    return session.active ? 'running' : `stopped:${session.metadataVersion}`;
}

export type SessionPeerWakeRead = Readonly<{
    /** Null where the Home can't tell: an encrypted Account's Home doesn't know why a Session stopped. */
    wake: SessionPeerWakeV1 | null;
    state: SessionPeerState;
    ownerAccountId: string | null;
    /** Its computer, which Home names only to somebody who may use it. */
    machineId: string | null;
}>;

/** What the Home says about a message to this one colleague's Session; null without its answer. */
export async function readSessionPeerWake(scope: ServerAccountScope, sessionId: string, signal: AbortSignal): Promise<SessionPeerWakeRead | null> {
    return await runWithServerAccountScopeRequestGuard({
        scope, signal, staleError: () => new Error('Peer wake read retired'),
    }, async ({ check, signal: guarded }) => await runWithServerRequestAuthorityForServerAccountScope({
        scope,
        activeRequest: async () => { throw new Error('Peer wake requires exact Account authority'); },
    }, async authority => {
        check();
        const response = await readSessionByIdHttp({
            sessionId, serverId: scope.serverId, token: authority.context.token, request: authority.request,
            accessProjectionVersion: readSessionDetailAccessProjectionVersion(scope.serverId), peerWake: 1, signal: guarded,
        });
        check();
        if (!response.ok) return null;
        const session = answerReader(V2SessionByIdResponseSchema).parse(response.body).session;
        return {
            wake: session.peerWake ?? null,
            state: readSessionPeerState({ ...session, accessLevel: undefined, archivedAt: session.archivedAt ?? null,
                access: normalizeSessionAccessProjection(session, { allowLegacy: true }) }),
            ownerAccountId: session.ownerAccountId ?? null,
            machineId: session.computerMachineBinding?.machineId ?? null,
        };
    }));
}
