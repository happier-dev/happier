import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { PlanOutputV1Schema, type AuthoredPlanV1, type PlanOutputV1 } from '@happier-dev/protocol/messages/structured/planOutputV1';
import { SESSION_PLAN_OFFER_META_KIND_V1, SessionPlanOfferV1Schema, type WaitingSessionPlanOfferV1 } from '@happier-dev/protocol/messages/structured/sessionPlanOfferV1';

import { readMessageHappierMetaEnvelope } from '@/components/sessions/transcript/structured/happierMetaEnvelope';
import { sessionExecutionRunGet } from '@/sync/ops/sessionExecutionRuns';
import { sync } from '@/sync/sync';
import { storage, useSessionMessages, useSessionSelector } from '@/sync/domains/state/storage';
import type { Message, ToolCall } from '@happier-dev/session-core/messages';
import { buildReducerStoredPermissionFromCompletedRequest, buildToolPermissionFromStored } from '@happier-dev/session-core/reducer';
import type { AgentState } from '@happier-dev/session-core/state';
import { readExitPlanInput } from './exitPlanApproval';
import { readOfferedPlanAnswer, type OfferedPlanAnswer } from './offeredPlanAnswer';
import { normalizeToolNameForView } from '@/components/tools/normalization/policy/normalizeToolNameForView';
import { nativePlanTaskSource, sessionPlanOfferTaskSource, type PlanChangeSource } from './planChangeRoute';

export type OfferedPlanVersion = Readonly<{ text: string; tasks: NonNullable<PlanOutputV1['tasks']>; milestones?: PlanOutputV1['milestones'];
    trackerDestination?: AuthoredPlanV1['trackerDestination'];
    version: number | readonly [requestId: string, createdAt?: number | null];
}>;
type Permission = NonNullable<ToolCall['permission']>;
type Read = Readonly<
    | { kind: 'reading' }
    | { kind: 'gone' }
    | { kind: 'failed'; retry: () => void }
    | { kind: 'read'; plan: OfferedPlanVersion; source: PlanChangeSource; answer?: { words: OfferedPlanAnswer; permission: Permission } }
>;

export type ReadOfferedPlan = Extract<Read, { kind: 'read' }>;

const READING: Read = { kind: 'reading' };
const GONE: Read = { kind: 'gone' };

type NativeOffer = Readonly<{
    tool: string;
    arguments?: unknown;
    createdAt?: number | null;
    revisesPlanRequestId?: string;
    sidechainId?: unknown;
    transcript?: ToolCall;
}>;
type NativeOffers = Readonly<Record<string, NativeOffer>>;
type CompletedOffers = AgentState['completedRequests'];
type SelectedNativeOffer = Readonly<{ requestId: string; offer: NativeOffer; completion?: NonNullable<CompletedOffers>[string] }>;

function readNewestNativeOffer(id: string, pending?: NativeOffers | null, completed?: CompletedOffers | null) {
    const requested = pending?.[id] ?? completed?.[id];
    const root = nativePlanTaskSource({ id, revisesPlanRequestId: requested?.revisesPlanRequestId });
    let newest: SelectedNativeOffer | undefined;
    for (const offers of [pending, completed]) {
        for (const [requestId, offer] of Object.entries(offers ?? {})) {
            if (offer.sidechainId || normalizeToolNameForView(offer.tool) !== 'ExitPlanMode'
                || nativePlanTaskSource({ id: requestId, revisesPlanRequestId: offer.revisesPlanRequestId }).id !== root.id) continue;
            const candidate = { offer, requestId, completion: completed?.[requestId] };
            if (requestId === id) return candidate;
            if (!newest || (offer.createdAt ?? 0) > (newest.offer.createdAt ?? 0)) newest = candidate;
        }
    }
    return newest ?? null;
}

function readTranscriptOffers(messages: Iterable<Message>): NativeOffers {
    const offers: Record<string, NativeOffer> = Object.create(null);
    for (const message of messages) {
        if (message.kind !== 'tool-call') continue;
        const { name, input, permission, createdAt } = message.tool;
        if (!permission || normalizeToolNameForView(name) !== 'ExitPlanMode' || !readExitPlanInput(input).tasks) continue;
        const offeredAt = permission.requestCreatedAt ?? createdAt;
        if (offeredAt <= (offers[permission.id]?.createdAt ?? -Infinity)) continue;
        offers[permission.id] = {
            tool: name, arguments: input, createdAt: offeredAt, revisesPlanRequestId: permission.revisesPlanRequestId,
            transcript: message.tool,
        };
    }
    return offers;
}

function readNativePlan(selected: SelectedNativeOffer | null, own: SelectedNativeOffer | null): ReadOfferedPlan | null {
    if (!selected) return null;
    const { offer, requestId } = selected;
    const { plan, tasks, milestones } = readExitPlanInput(offer.arguments);
    if (!tasks) return null;
    const completion = selected.completion ?? (own?.requestId === requestId ? own.completion : undefined);
    const stored = completion && buildReducerStoredPermissionFromCompletedRequest(completion);
    const transcript = offer.transcript?.permission;
    const permission: Permission | undefined = transcript && transcript.status !== 'pending'
        ? { ...transcript, decisionActor: transcript.decisionActor ?? stored?.decisionActor }
        : stored ? buildToolPermissionFromStored(requestId, stored) : transcript;
    const words = readOfferedPlanAnswer({ name: offer.tool, permission, result: offer.transcript?.result });
    return { kind: 'read',
        plan: { text: plan ?? '', tasks, milestones, version: [requestId, offer.createdAt] },
        source: nativePlanTaskSource({ id: requestId, revisesPlanRequestId: offer.revisesPlanRequestId }),
        ...(words && permission ? { answer: { words, permission } } : {}) };
}

const storedSessionOffer = createStoredReadSchema(SessionPlanOfferV1Schema);

function readTranscriptSessionOffer(id: string, messages: readonly Message[]): WaitingSessionPlanOfferV1 | null {
    for (let index = messages.length - 1; index >= 0; index--) {
        const message = messages[index]!;
        if (message.kind !== 'agent-text') continue;
        const envelope = readMessageHappierMetaEnvelope(message);
        if (envelope?.kind !== SESSION_PLAN_OFFER_META_KIND_V1) continue;
        const offer = storedSessionOffer.safeParse(envelope.payload);
        if (offer.success && sessionPlanOfferTaskSource(offer.data).id === id) {
            return { offer: offer.data, createdAt: message.createdAt };
        }
    }
    return null;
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
    const { kind, id } = source;
    const ownOffer = useSessionSelector<SelectedNativeOffer | WaitingSessionPlanOfferV1 | typeof SHARED_TRANSCRIPT | null | undefined>(
        sessionId, serverId, useShallow(session => {
            if (kind === 'plan_run' || !session) return undefined;
            if (kind === 'session_plan_offer') {
                const record = session.agentState?.waitingSessionPlanOfferV1;
                return record && sessionPlanOfferTaskSource(record.offer).id === id ? record : SHARED_TRANSCRIPT;
            }
            return readNewestNativeOffer(id, session.agentState?.requests, session.agentState?.completedRequests);
        }),
    );
    const nativeOwn = ownOffer && typeof ownOffer === 'object' && 'requestId' in ownOffer ? ownOffer : null;
    const nativeRead = React.useMemo(() => readNativePlan(nativeOwn, null), [nativeOwn]);
    const needsNativeTranscript = kind === 'native_exit_plan' && ownOffer !== undefined
        && (!nativeRead || !!nativeRead.answer || nativeOwn?.requestId !== id);
    const { messages, isLoaded } = useSessionMessages(sessionId, { enabled: needsNativeTranscript || ownOffer === SHARED_TRANSCRIPT, textUpdates: false });
    const [settled, setSettled] = React.useState<Readonly<{ key: string; read: Read }> | null>(null);
    const key = JSON.stringify([serverId, sessionId, kind, id]);
    const result = settled?.key === key ? settled.read : null;
    const asked = React.useMemo((): Read => {
        if (ownOffer === undefined || (ownOffer === SHARED_TRANSCRIPT && !isLoaded)) return READING;
        if (kind === 'session_plan_offer') {
            const record = ownOffer === SHARED_TRANSCRIPT ? readTranscriptSessionOffer(id, messages)
                : ownOffer && 'createdAt' in ownOffer ? ownOffer : null;
            if (!record || record.offer.status === 'replaced') return GONE;
            const { offer, createdAt } = record;
            const { summary, tasks, milestones } = offer.plan;
            if (!tasks?.length) return GONE;
            return { kind: 'read', source: sessionPlanOfferTaskSource(offer), plan: {
                text: summary, tasks, milestones,
                trackerDestination: ownOffer === SHARED_TRANSCRIPT ? undefined : offer.plan.trackerDestination,
                version: [offer.offerId, createdAt],
            } };
        }
        if (needsNativeTranscript && isLoaded) {
            const selected = readNewestNativeOffer(id, readTranscriptOffers(messages));
            const fromChat = readNativePlan(selected, nativeOwn);
            if (selected?.requestId === id && fromChat) return fromChat;
            if (result?.kind === 'gone') return fromChat ?? nativeRead ?? GONE;
        }
        return (nativeOwn?.requestId === id ? nativeRead : null) ?? READING;
    }, [id, isLoaded, kind, messages, nativeOwn, nativeRead, needsNativeTranscript, ownOffer, result]);
    const retry = React.useCallback(() => setSettled(null), []);
    const searchHistory = needsNativeTranscript && isLoaded && asked.kind === 'reading' && !result;
    React.useEffect(() => {
        if (!searchHistory) return;
        let canceled = false;
        void (async () => {
            while (!canceled) {
                try {
                    const page = await sync.loadOlderMessages(sessionId);
                    const older = page.pending ? await page.pending : page;
                    if (canceled) return;
                    const transcript = storage.getState().sessionMessages[sessionId];
                    const selected = transcript && readNewestNativeOffer(id, readTranscriptOffers(Object.values(transcript.messagesById)));
                    if (selected?.requestId === id) return;
                    if (older.status === 'no_more' || (older.status === 'loaded' && !older.hasMore)) {
                        setSettled({ key, read: GONE });
                        return;
                    }
                    if (older.status === 'loaded') continue;
                } catch {
                    if (canceled) return;
                }
                setSettled({ key, read: { kind: 'failed', retry } });
                return;
            }
        })();
        return () => { canceled = true; };
    }, [id, key, retry, searchHistory, sessionId]);

    React.useEffect(() => {
        if (kind !== 'plan_run') return;
        const reading = new AbortController();
        void readNewestRunPlan(sessionId, id, { serverId, signal: reading.signal }).then(result => {
            if (reading.signal.aborted) return;
            const plan = result.kind === 'read' ? result.plan : undefined;
            setSettled({ key, read: plan?.tasks?.length
                ? { kind: 'read', source: { kind: 'plan_run', id }, plan: { text: plan.summary, tasks: plan.tasks, milestones: plan.milestones, version: plan.generatedAtMs } } : GONE });
        });
        return () => reading.abort();
    }, [id, key, kind, serverId, sessionId]);
    return kind !== 'plan_run' && asked.kind !== 'reading' ? asked : result ?? READING;
}
