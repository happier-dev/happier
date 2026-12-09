import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useSessionSelector } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { deriveSessionCoordinatorControls, type SessionCoordinatorControls } from '@/sync/ops/sessions/sessionCoordinatorFollowControls';

function selectCoordinatorSessionFields(session: Session | null) {
    return {
        managedSessions: session?.managedSessions,
        receivedRuleCount: session?.receivedRuleCount,
    };
}

/** Server-proved, viewer-scoped counts; no client graph or role-based coordinator flag. */
export function useSessionCoordinatorControls(address: SessionAddress): SessionCoordinatorControls {
    const { managedSessions, receivedRuleCount } = useSessionSelector(
        address.sessionId,
        address.serverId ?? undefined,
        useShallow(selectCoordinatorSessionFields),
    );
    return React.useMemo(() => deriveSessionCoordinatorControls({
        address: { serverId: address.serverId, sessionId: address.sessionId },
        managedSessions, receivedRuleCount,
        receivedRuleCoverage: receivedRuleCount === undefined ? 'unavailable' : 'complete',
    }), [address.serverId, address.sessionId, managedSessions, receivedRuleCount]);
}
