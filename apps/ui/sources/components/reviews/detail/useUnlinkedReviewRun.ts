import * as React from 'react';
import { ExecutionRunListResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { callWorkflowAction } from '@/sync/domains/workflows/callWorkflowAction';
import { subscribeExecutionRunActivity } from '@/sync/runtime/executionRuns/executionRunActivityBus';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

type Result = Readonly<{ kind: 'unknown' | 'ended' }> | Readonly<{
    kind: 'running'; run: Readonly<{ kind: 'execution'; sessionId: string; runId: string }>;
}>;
const UNKNOWN: Result = { kind: 'unknown' };

/** A missing link is only recovered from the original Session and the Run's admitted round address. */
export function useUnlinkedReviewRun({ lifetime, sessionId, reviewId, ordinal }: Readonly<{
    lifetime: ServerAccountScopeLifetime | null; sessionId: string | null | undefined; reviewId: string; ordinal: number | undefined;
}>): Result {
    const [snapshot, setSnapshot] = React.useState<Readonly<{
        lifetime: ServerAccountScopeLifetime; sessionId: string; reviewId: string; ordinal: number; result: Result;
    }>>();
    React.useEffect(() => {
        if (!lifetime || !sessionId || !ordinal) return;
        const controller = new AbortController();
        let requested = false;
        let reading = false;
        const load = async () => {
            requested = true;
            if (reading) return;
            reading = true;
            while (requested && !controller.signal.aborted) {
                requested = false;
                let result: Result = UNKNOWN;
                try {
                    const answer = await callWorkflowAction({ actionId: 'execution.run.list', input: { sessionId },
                        accountLifetime: lifetime, signal: controller.signal, parseResult: value => ExecutionRunListResponseSchema.parse(value) });
                    const running = answer.runs.filter(run => run.intent === 'review'
                        && (run.status === 'running' || run.lifecycle?.state === 'recovering'));
                    const matching = running.filter(run => run.reviewRound?.reviewId === reviewId && run.reviewRound.roundOrdinal === ordinal);
                    if (matching.length === 1) result = { kind: 'running', run: { kind: 'execution', sessionId, runId: matching[0]!.runId } };
                    else if (!matching.length && !answer.runsOmittedForProof && running.every(run => run.reviewRound)) result = { kind: 'ended' };
                } catch {
                    // A refused or interrupted list leaves custody unknown.
                }
                if (!controller.signal.aborted && !requested) setSnapshot({ lifetime, sessionId, reviewId, ordinal, result });
            }
            reading = false;
        };
        const serverId = lifetime.scope.serverId;
        const unsubscribe = subscribeExecutionRunActivity({ serverId, sessionId }, () => { void load(); });
        const reconnect = subscribeHomeAccountChange(event => {
            if (event.source === 'connected' && areServerProfileIdentifiersEquivalent(event.serverId, serverId)) void load();
        }, { reconnect: 'refresh' });
        void load();
        return () => { controller.abort(); unsubscribe(); reconnect(); };
    }, [lifetime, ordinal, reviewId, sessionId]);
    return snapshot && snapshot.lifetime === lifetime && snapshot.sessionId === sessionId
        && snapshot.reviewId === reviewId && snapshot.ordinal === ordinal ? snapshot.result : UNKNOWN;
}
