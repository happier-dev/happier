import * as React from 'react';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useStorage } from '@/sync/domains/state/storage';
import { useActiveServerAccountScope } from '@/sync/store/hooks';

const EMPTY_SESSIONS_SCOPE = Object.freeze({ sessions: Object.freeze([]) });

/**
 * The turn a one-shot "When this turn ends" binds to: the exact in-progress turn id, read only on the
 * active Home (a bare Session id on another Home could name a different Session). Null when no turn runs.
 */
export function useSessionInProgressTurnId(address: Readonly<{ serverId: string; sessionId: string }>): string | null {
    const scope = useActiveServerAccountScope();
    const active = Boolean(scope && areServerProfileIdentifiersEquivalent(address.serverId, scope.serverId));
    const sessionScope = React.useMemo(
        () => (active && address.sessionId ? { sessions: [address.sessionId] as const } : EMPTY_SESSIONS_SCOPE),
        [active, address.sessionId],
    );
    return useStorage((state) => {
        if (!active) return null;
        const session = state.sessions[address.sessionId];
        return session?.latestTurnStatus === 'in_progress' ? session.latestTurnId ?? null : null;
    }, sessionScope);
}
