import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import type { Session } from '@/sync/domains/state/storageTypes';
import { sessionRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc';

/** Its Agent runs under Happier while the Home keeps none of its messages: only the running Session knows of a new one at once. */
export function isRunningOutsideHome(session: Pick<Session, 'active' | 'currentStorageState'> | null | undefined): boolean {
    return session?.active === true && session.currentStorageState === 'machine_only';
}

/** Settles when the running Agent has said or done something more, or rejects when the Session no longer answers. */
export async function waitForRunningSessionContent(input: Readonly<{
    sessionId: string; serverId?: string | null; leaseId: string; signal: AbortSignal;
}>): Promise<void> {
    const answer = await sessionRpcWithServerScope<{ ok?: boolean }, unknown>({
        sessionId: input.sessionId, serverId: input.serverId, method: RPC_METHODS.TRANSCRIPT_FOLLOW,
        payload: { sessionId: input.sessionId, leaseId: input.leaseId, cursor: 'tail', waitForChanges: true, maxItems: 1 },
        signal: input.signal,
    });
    if (answer?.ok !== true) throw new Error('running_session_conversation_unavailable');
}
