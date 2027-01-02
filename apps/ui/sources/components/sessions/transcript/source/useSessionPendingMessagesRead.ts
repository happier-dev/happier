import * as React from 'react';

import { runAfterInteractionsWithFallback } from '@/utils/timing/runAfterInteractionsWithFallback';
import { areServerAccountScopesEqual, serverAccountScopeKeySuffix, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readSessionContentAvailability } from '@/sync/domains/session/encryptedContentAvailability';
import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';
import type { SessionParticipantTarget } from '@/sync/domains/session/participants/participantTargets';
import { useStorage } from '@/sync/domains/state/storage';
import { useActiveServerAccountScope, useSessionListRowAndDetailSelector, useSessionSelector } from '@/sync/store/hooks';
import { readPendingSnapshotVersion } from '@/sync/domains/pending/readPendingSnapshotVersion';
import { sync } from '@/sync/sync';
import { fireAndForget } from '@/utils/system/fireAndForget';

const NO_IDS: readonly string[] = Object.freeze([]);

/**
 * Reads what waits in one shown Session's queue: once, and again when the queue changed or the Session's key arrived. Several readers of one Session
 * share the read, and one that already has the current queue costs nothing.
 */
export function useSessionPendingMessagesRead(sessionId: string, accountLifetime: ServerAccountScopeLifetime | null, enabled: boolean): void {
    const id = normalizeSessionId(sessionId);
    const scope = enabled ? accountLifetime?.scope : undefined;
    const activeScope = useActiveServerAccountScope(scope?.serverId ?? null, scope !== undefined);
    const pendingVersion = useSessionListRowAndDetailSelector(scope?.serverId ?? '', scope ? id : '',
        state => scope ? readPendingSnapshotVersion(state, activeScope, scope, id) : null, Object.is);
    const contentAvailability = useSessionSelector(enabled ? sessionId : '', accountLifetime?.scope.serverId ?? null,
        session => session ? readSessionContentAvailability(session) : null);

    React.useEffect(() => {
        if (!enabled || !accountLifetime) return;
        return runAfterInteractionsWithFallback(() => {
            if (!accountLifetime.isCurrent()) return;
            fireAndForget(sync.fetchPendingMessages(sessionId, undefined, undefined, {
                reason: 'session_open', accountLifetime,
            }), { tag: 'useSessionPendingMessagesRead' });
        });
    }, [accountLifetime, contentAvailability, enabled, sessionId, pendingVersion]);
}

/**
 * Reads what waits in the queues of a shown Session's reachable Runs, once per Run. Home pushes each later change of a
 * Run's queue by name; only what it held before this device was there to hear it has to be asked for.
 */
export function useSessionRunPendingMessagesRead(
    sessionId: string, accountLifetime: ServerAccountScopeLifetime | null, targets: readonly SessionParticipantTarget[],
): void {
    const runIds = targets.flatMap(({ recipient }) => recipient.kind === 'execution_run' ? [recipient.runId] : []).join(' ');
    const read = React.useRef<Readonly<{ sessionId: string; accountLifetime: ServerAccountScopeLifetime; runIds: Set<string> }> | null>(null);
    React.useEffect(() => {
        if (!accountLifetime || runIds === '') return;
        return runAfterInteractionsWithFallback(() => {
            if (!accountLifetime.isCurrent()) return;
            if (read.current?.sessionId !== sessionId || read.current.accountLifetime !== accountLifetime) {
                read.current = { sessionId, accountLifetime, runIds: new Set() };
            }
            for (const runId of runIds.split(' ')) {
                if (read.current.runIds.has(runId)) continue;
                read.current.runIds.add(runId);
                fireAndForget(sync.fetchPendingMessages(sessionId, undefined, { kind: 'execution_run', runId }, { accountLifetime }),
                    { tag: 'useSessionRunPendingMessagesRead' });
            }
        });
    }, [accountLifetime, runIds, sessionId]);
}

/**
 * Whether the reader's Home and Account have yet to settle a first Main queue read for this Session.
 * An unsuccessful read also settles it. Later refreshes retain that outcome.
 */
export function useSessionPendingFirstRead(sessionId: string, accountLifetime: ServerAccountScopeLifetime | null, enabled: boolean): boolean {
    const id = normalizeSessionId(sessionId);
    const scope = enabled ? accountLifetime?.scope : undefined;
    const scopeKey = scope ? serverAccountScopeKeySuffix(scope) : null;
    const unread = useStorage(state => {
        if (!enabled) return false;
        if (scopeKey === null) return true;
        const queue = state.sessionPending[id];
        return queue?.mainReadScopes?.[scopeKey] !== true && !areServerAccountScopesEqual(queue?.mainSnapshot?.scope, scope);
    }, { sessionPending: scopeKey !== null ? [id] : NO_IDS });
    useSessionPendingMessagesRead(sessionId, accountLifetime, unread);
    return unread;
}
