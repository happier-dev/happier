import * as React from 'react';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { PlanOutputV1Schema, type PlanOutputV1 } from '@happier-dev/protocol/messages/structured/planOutputV1';

import { sessionExecutionRunGet } from '@/sync/ops/sessionExecutionRuns';
import { useSessionSelector } from '@/sync/store/hooks';
import { readExitPlanInput } from './exitPlanApproval';
import type { AgentState } from '@happier-dev/session-core/state';
import { normalizeToolNameForView } from '@/components/tools/normalization/policy/normalizeToolNameForView';
import { nativePlanTaskSource, type PlanChangeSource } from './planChangeRoute';

export type OfferedPlanVersion = Readonly<{ text: string; tasks: NonNullable<PlanOutputV1['tasks']>; milestones?: PlanOutputV1['milestones'] }>;
type Read = Readonly<{ kind: 'reading' } | { kind: 'gone' } | { kind: 'read'; plan: OfferedPlanVersion; source: PlanChangeSource }>;

const READING: Read = { kind: 'reading' };
const GONE: Read = { kind: 'gone' };

function readNewestNativeOffer(state: AgentState | null, id: string) {
    const requested = state?.requests?.[id] ?? state?.completedRequests?.[id];
    const root = nativePlanTaskSource({ id, revisesPlanRequestId: requested?.revisesPlanRequestId });
    let newest: typeof requested;
    for (const offers of [state?.requests, state?.completedRequests]) {
        for (const [requestId, offer] of Object.entries(offers ?? {})) {
            if (offer.sidechainId || normalizeToolNameForView(offer.tool) !== 'ExitPlanMode'
                || nativePlanTaskSource({ id: requestId, revisesPlanRequestId: offer.revisesPlanRequestId }).id !== root.id) continue;
            if (!newest || (offer.createdAt ?? 0) > (newest.createdAt ?? 0)) newest = offer;
        }
    }
    return newest ?? null;
}

/** The plan as its own source still has it: the Agent's request in the Session, or the Run that wrote it. */
export function useOfferedPlan(sessionId: string, serverId: string | null | undefined, source: PlanChangeSource): Read {
    const native = source.kind === 'native_exit_plan';
    const offer = useSessionSelector(sessionId, serverId, session => !native || !session ? undefined
        : readNewestNativeOffer(session.agentState, source.id));
    const asked = React.useMemo((): Read => {
        if (offer === undefined) return READING;
        const { plan, tasks, milestones } = readExitPlanInput(offer?.arguments);
        return tasks ? { kind: 'read', plan: { text: plan ?? '', tasks, milestones },
            source: nativePlanTaskSource({ id: source.id, revisesPlanRequestId: offer?.revisesPlanRequestId }) } : GONE;
    }, [offer, source.id]);
    const [run, setRun] = React.useState<Readonly<{ id: string; read: Read }> | null>(null);
    React.useEffect(() => {
        if (native) return;
        const reading = new AbortController();
        void sessionExecutionRunGet(sessionId, { runId: source.id, includeStructured: true }, { serverId, signal: reading.signal }).then(result => {
            if (reading.signal.aborted) return;
            const parsed = 'structuredMeta' in result && result.structuredMeta
                ? createStoredReadSchema(PlanOutputV1Schema).safeParse((result.structuredMeta as { payload?: unknown }).payload) : null;
            const plan = parsed?.success ? parsed.data : null;
            setRun({ id: source.id, read: plan?.tasks?.length
                ? { kind: 'read', source: { kind: 'plan_run', id: source.id }, plan: { text: plan.summary, tasks: plan.tasks, milestones: plan.milestones } } : GONE });
        });
        return () => reading.abort();
    }, [native, serverId, sessionId, source.id]);
    return native ? asked : run?.id === source.id ? run.read : READING;
}
