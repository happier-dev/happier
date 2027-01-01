import * as React from 'react';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readSessionWorkTimelineHistory, type SessionWorkTimelineHistory } from '@/sync/domains/session/listing/workTimelineHistory';
import { storage } from '@/sync/domains/state/storage';
import { retainWorkflowRunReadDemand } from '@/sync/domains/workflows/workflowRunReadDemand';
import { readWorkflowRunAccountChangeRunId } from '@/sync/runtime/orchestration/changesPlanner';
import { workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import { serverFetch } from '@/sync/http/client';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { runWithServerAccountScopeRequestGuard } from '@/sync/runtime/orchestration/serverScopedRpc/serverAccountScopeRequestGuard';

import type { WorkItem } from './workProjection';

type TimelineWorkMembers = Readonly<{
    sessions: readonly Pick<WorkItem, 'open'>[];
    archivedSessions: readonly Pick<WorkItem, 'open'>[];
}>;

export function useSessionWorkTimelineHistory(input: Readonly<{
    sessionId: string;
    lifetime: ServerAccountScopeLifetime | null;
    projection: TimelineWorkMembers;
}>): Readonly<{ history: SessionWorkTimelineHistory | null; retry: () => void }> {
    const { lifetime, sessionId, projection } = input;
    const { sessions, archivedSessions } = projection;
    const observeProjectedMembers = React.useRef<((work: TimelineWorkMembers) => void) | null>(null);
    const [attempt, setAttempt] = React.useState(0);
    const retry = React.useCallback(() => {
        setResult(null);
        setAttempt((current) => current + 1);
    }, []);
    const [result, setResult] = React.useState<{
        lifetime: ServerAccountScopeLifetime;
        sessionId: string;
        history: SessionWorkTimelineHistory | null;
    } | null>(null);
    React.useEffect(() => {
        if (!lifetime?.isCurrent()) return;
        const signal = new AbortController();
        const retirement = lifetime.onRetire(() => signal.abort());
        let historyMembers = new Set([sessionId]);
        let returnedRecipients = new Map<string, string>();
        let projectedMembers: ReadonlySet<string> | null = null;
        let reading = false;
        let pending = false;
        const drain = async () => {
            reading = true;
            try {
                while (pending && lifetime.isCurrent() && !signal.signal.aborted) {
                    pending = false;
                    await read();
                }
            } finally {
                reading = false;
            }
        };
        const refresh = () => {
            if (pending) return;
            pending = true;
            if (!reading) queueMicrotask(() => { void drain(); });
        };
        observeProjectedMembers.current = work => {
            const next = new Set([sessionId]);
            for (const items of [work.sessions, work.archivedSessions]) {
                for (const { open } of items) if (open.kind === 'session') next.add(open.sessionId);
            }
            const previous = projectedMembers;
            if (previous && [...next].some(id => !previous.has(id) && !historyMembers.has(id))) refresh();
            projectedMembers = next;
        };
        const read = () => runWithServerAccountScopeRequestGuard({
            scope: lifetime.scope, signal: signal.signal,
            staleError: () => new DOMException('Work Timeline reader retired', 'AbortError'),
        }, guard => runWithServerRequestAuthorityForServerAccountScope({
            scope: lifetime.scope, signal: guard.signal, activeRequest: serverFetch,
        }, async authority => {
            const readTransport = authority.readTransport ?? {
                read: async (path, init, options, consume) => consume(await authority.request(path, init, options)),
            } satisfies Parameters<typeof readSessionWorkTimelineHistory>[0]['readTransport'];
            const history = await readSessionWorkTimelineHistory({ active: true, sessionId, readTransport, signal: guard.signal });
            guard.check();
            if (history?.kind === 'ready') {
                historyMembers = new Set(history.pages.flatMap(page => page.members.map(member => member.sessionId)));
                returnedRecipients = new Map(history.pages.flatMap(page =>
                    (page.workflowReturns ?? []).map(row => [row.runId, row.recipientSessionId] as const)));
            }
            if (lifetime.isCurrent() && !signal.signal.aborted) setResult({ lifetime, sessionId, history });
        })).catch(cause => {
            if (lifetime.isCurrent() && !signal.signal.aborted) {
                setResult({ lifetime, sessionId, history: { kind: 'unavailable', status: 0, cause } });
            }
        });
        const isWorkMember = (id: string) => historyMembers.has(id) || projectedMembers?.has(id) === true;
        const releaseRunDemand = retainWorkflowRunReadDemand(lifetime);
        const unsubscribe = subscribeHomeAccountChange(event => {
            const timeline = event.sessionWorkTimeline;
            if (timeline?.accountId === lifetime.scope.accountId && isWorkMember(timeline.sessionId)) refresh();
            // The recipient can be outside this Work. The acknowledged Run update still reaches its starter.
            if (event.workflowRunsMaterialized && event.entityIds?.some(entityId => {
                const id = readWorkflowRunAccountChangeRunId(entityId);
                if (!id) return false;
                const run = storage.getState().workflowRunsById[workflowRunStoreKey(id, lifetime.scope)]?.summary;
                return run?.state === 'succeeded' && run.resultOutstanding === false
                    && (run.originDeliveryAckRevision ?? 0) > 0
                    && 'originSessionId' in run.origin && run.origin.originSessionId !== undefined
                    && run.resultRecipientSessionId !== undefined && !isWorkMember(run.resultRecipientSessionId)
                    && isWorkMember(run.origin.originSessionId)
                    && returnedRecipients.get(id) !== run.resultRecipientSessionId;
            })) refresh();
            if (event.source === 'snapshot' || (event.source === 'connected' && !event.firstConnect)) refresh();
        }, { serverIds: [lifetime.scope.serverId], reconnect: 'refresh', sessionWorkTimeline: true });
        refresh();
        return () => {
            observeProjectedMembers.current = null;
            unsubscribe();
            releaseRunDemand();
            retirement.dispose();
            signal.abort();
        };
    }, [attempt, lifetime, sessionId]);
    React.useEffect(() => {
        observeProjectedMembers.current?.({ sessions, archivedSessions });
    }, [archivedSessions, attempt, lifetime, sessionId, sessions]);
    const history = result?.sessionId === sessionId && result.lifetime === lifetime && lifetime?.isCurrent() ? result.history : null;
    return React.useMemo(() => ({ history, retry }), [history, retry]);
}
