import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { PlanOutputV1Schema, type PlanOutputV1 } from '@happier-dev/protocol/messages/structured/planOutputV1';

import { sessionExecutionRunGet } from '@/sync/ops/sessionExecutionRuns';
import { useSessionMessages, useSessionSelector } from '@/sync/store/hooks';
import type { Message } from '@happier-dev/session-core/messages';
import { readExitPlanInput } from './exitPlanApproval';
import { normalizeToolNameForView } from '@/components/tools/normalization/policy/normalizeToolNameForView';
import { nativePlanTaskSource, type PlanChangeSource } from './planChangeRoute';

export type OfferedPlanVersion = Readonly<{ text: string; tasks: NonNullable<PlanOutputV1['tasks']>; milestones?: PlanOutputV1['milestones'];
    version: number | readonly [requestId: string, createdAt?: number | null];
}>;
type Read = Readonly<{ kind: 'reading' } | { kind: 'gone' } | { kind: 'read'; plan: OfferedPlanVersion; source: PlanChangeSource }>;

const READING: Read = { kind: 'reading' };
const GONE: Read = { kind: 'gone' };

type NativeOffer = Readonly<{
    tool: string;
    arguments?: unknown;
    createdAt?: number | null;
    revisesPlanRequestId?: string;
    sidechainId?: unknown;
}>;
type NativeOffers = Readonly<Record<string, NativeOffer>>;
type SelectedNativeOffer = Readonly<{ requestId: string; offer: NativeOffer }>;

function readNewestNativeOffer(id: string, pending?: NativeOffers | null, completed?: NativeOffers | null) {
    const requested = pending?.[id] ?? completed?.[id];
    const root = nativePlanTaskSource({ id, revisesPlanRequestId: requested?.revisesPlanRequestId });
    let newest: SelectedNativeOffer | undefined;
    for (const offers of [pending, completed]) {
        for (const [requestId, offer] of Object.entries(offers ?? {})) {
            if (offer.sidechainId || normalizeToolNameForView(offer.tool) !== 'ExitPlanMode'
                || nativePlanTaskSource({ id: requestId, revisesPlanRequestId: offer.revisesPlanRequestId }).id !== root.id) continue;
            if (!newest || (offer.createdAt ?? 0) > (newest.offer.createdAt ?? 0)) newest = { offer, requestId };
        }
    }
    return newest ?? null;
}

function readTranscriptOffers(messages: readonly Message[]): NativeOffers {
    const offers: Record<string, NativeOffer> = Object.create(null);
    for (const message of messages) {
        if (message.kind !== 'tool-call') continue;
        const { name, input, permission, createdAt } = message.tool;
        if (!permission || normalizeToolNameForView(name) !== 'ExitPlanMode') continue;
        const offeredAt = permission.requestCreatedAt ?? createdAt;
        if (offeredAt <= (offers[permission.id]?.createdAt ?? -Infinity)) continue;
        offers[permission.id] = {
            tool: name, arguments: input, createdAt: offeredAt, revisesPlanRequestId: permission.revisesPlanRequestId,
        };
    }
    return offers;
}

type RunPlanRead =
    | Readonly<{ kind: 'read'; plan: PlanOutputV1 }>
    | Readonly<{ kind: 'gone' | 'unreadable' }>;

/** A computer that lost a Run's record can still list the Run without its plan, so both mean that the plan is gone there. */
export async function readNewestRunPlan(
    sessionId: string, runId: string, options: Parameters<typeof sessionExecutionRunGet>[2],
): Promise<RunPlanRead> {
    const result = await sessionExecutionRunGet(sessionId, { runId, includeStructured: true }, options);
    if (!('run' in result)) return { kind: result.errorCode === 'execution_run_not_found' ? 'gone' : 'unreadable' };
    if (!result.structuredMeta) return { kind: 'gone' };
    const parsed = createStoredReadSchema(PlanOutputV1Schema).safeParse((result.structuredMeta as { payload?: unknown }).payload);
    return parsed.success && parsed.data.runRef.runId === runId ? { kind: 'read', plan: parsed.data } : { kind: 'unreadable' };
}

const SHARED_TRANSCRIPT = Symbol();
/** The Agent's recorded offer in the Session or the Run that wrote the plan. */
export function useOfferedPlan(sessionId: string, serverId: string | null | undefined, source: PlanChangeSource): Read {
    const native = source.kind === 'native_exit_plan';
    const ownOffer = useSessionSelector<SelectedNativeOffer | typeof SHARED_TRANSCRIPT | null | undefined>(sessionId, serverId, useShallow(session => {
        if (!native || !session) return undefined;
        return session.agentState
            ? readNewestNativeOffer(source.id, session.agentState.requests, session.agentState.completedRequests)
            : SHARED_TRANSCRIPT;
    }));
    const { messages, isLoaded } = useSessionMessages(sessionId, { enabled: ownOffer === SHARED_TRANSCRIPT, textUpdates: false });
    const offer = React.useMemo(() => {
        if (ownOffer !== SHARED_TRANSCRIPT) return ownOffer;
        return isLoaded ? readNewestNativeOffer(source.id, readTranscriptOffers(messages)) : undefined;
    }, [isLoaded, messages, ownOffer, source.id]);
    const asked = React.useMemo((): Read => {
        if (offer === undefined) return READING;
        const { plan, tasks, milestones } = readExitPlanInput(offer?.offer.arguments);
        return offer && tasks ? { kind: 'read',
            plan: { text: plan ?? '', tasks, milestones, version: [offer.requestId, offer.offer.createdAt] },
            source: nativePlanTaskSource({ id: source.id, revisesPlanRequestId: offer.offer.revisesPlanRequestId }) } : GONE;
    }, [offer, source.id]);
    const [run, setRun] = React.useState<Readonly<{ id: string; read: Read }> | null>(null);
    React.useEffect(() => {
        if (native) return;
        const reading = new AbortController();
        void readNewestRunPlan(sessionId, source.id, { serverId, signal: reading.signal }).then(result => {
            if (reading.signal.aborted) return;
            const plan = result.kind === 'read' ? result.plan : undefined;
            setRun({ id: source.id, read: plan?.tasks?.length
                ? { kind: 'read', source: { kind: 'plan_run', id: source.id }, plan: { text: plan.summary, tasks: plan.tasks, milestones: plan.milestones, version: plan.generatedAtMs } } : GONE });
        });
        return () => reading.abort();
    }, [native, serverId, sessionId, source.id]);
    return native ? asked : run?.id === source.id ? run.read : READING;
}
