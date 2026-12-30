import * as React from 'react';

import { runAfterInteractionsWithFallback } from '@/utils/timing/runAfterInteractionsWithFallback';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useSessionSelector } from '@/sync/store/hooks';
import { sync } from '@/sync/sync';
import { fireAndForget } from '@/utils/system/fireAndForget';

/**
 * Reads what waits in one shown Session's queue: once, and again when the queue changed. Several readers of one Session
 * share the read, and one that already has the current queue costs nothing.
 */
export function useSessionPendingMessagesRead(sessionId: string, accountLifetime: ServerAccountScopeLifetime | null, enabled: boolean): void {
    const pendingVersion = useSessionSelector(enabled ? sessionId : '', accountLifetime?.scope.serverId ?? null,
        session => session?.pendingVersion ?? null);

    React.useEffect(() => {
        if (!enabled || !accountLifetime) return;
        return runAfterInteractionsWithFallback(() => {
            if (!accountLifetime.isCurrent()) return;
            fireAndForget(sync.fetchPendingMessages(sessionId, undefined, undefined, {
                reason: 'session_open', accountLifetime,
            }), { tag: 'useSessionPendingMessagesRead' });
        });
    }, [accountLifetime, enabled, sessionId, pendingVersion]);
}
