import type { SessionInputResultGetResultV1 } from '@happier-dev/protocol/sessions/messages/sessionInputResultV1';

import { readSessionInputResultForAction } from '@/sync/api/session/sessionInputResultActions';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import {
    readSessionListRowForServerId,
    resolveSessionListHomeSubscriptionKeys,
} from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { areServerProfileIdentifiersEquivalent, getActiveServerId } from '@/sync/domains/server/serverProfiles';
import { getStorage } from '@/sync/domains/state/storage';

export type UsageLimitLinkedInput = Readonly<{
    binding: ServerAccountScopeLifetime;
    sessionId: string;
    localId: string;
}>;

type ExactResult = Extract<SessionInputResultGetResultV1, Readonly<{ ok: true; result: unknown }>>;

export type UsageLimitLinkedTurnResult = Readonly<{
    turnId: string | null;
    turnStatus: ExactResult['turnStatus'];
    kind: ExactResult['result']['kind'];
}>;

/** Read the admitted input once, then wake on changes to this Session's existing turn projection. */
export function watchUsageLimitLinkedTurn(input: UsageLimitLinkedInput, onResult: (result: UsageLimitLinkedTurnResult) => void) {
    const { binding, sessionId, localId } = input;
    const { serverId } = binding.scope;
    const storage = getStorage();
    let lastTurn: ReturnType<typeof readSessionListRowForServerId> | Pick<NonNullable<ReturnType<typeof storage.getState>['sessions'][string]>,
        'latestTurnId' | 'latestTurnStatus' | 'latestTurnStatusObservedAt'> | null | undefined;
    let request: AbortController | undefined;

    function wake() {
        if (!binding.isCurrent()) return;
        const state = storage.getState();
        const active = state.sessions[sessionId];
        const turn = readSessionListRowForServerId(state.sessionListRowsByServerId, serverId, sessionId)
            ?? (active && areServerProfileIdentifiersEquivalent(active.serverId ?? getActiveServerId(), serverId) ? active : null);
        if (lastTurn !== undefined && lastTurn?.latestTurnId === turn?.latestTurnId
            && lastTurn?.latestTurnStatus === turn?.latestTurnStatus
            && lastTurn?.latestTurnStatusObservedAt === turn?.latestTurnStatusObservedAt) return;
        lastTurn = turn;
        request?.abort();
        const started = new AbortController();
        request = started;
        void readSessionInputResultForAction({ sessionId, localId, signal: started.signal }, binding.scope).then(read => {
            if (started.signal.aborted || !binding.isCurrent() || !read.ok || !('result' in read)) return;
            onResult({ turnId: read.turnStartWitnessId ?? read.acceptedTurnId ?? null, turnStatus: read.turnStatus, kind: read.result.kind });
            if (read.result.kind !== 'pending') stop();
        });
    }

    const unsubscribe = storage.subscribe(wake, {
        sessions: [sessionId], sessionListRowsByServerId: resolveSessionListHomeSubscriptionKeys(serverId),
    });
    function stop() {
        unsubscribe();
        request?.abort();
    }
    const retirement = binding.onRetire(stop);
    wake();
    return () => { stop(); retirement.dispose(); };
}
