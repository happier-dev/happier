import * as React from 'react';
import { pendingRequestOccurrenceFacts, pendingRequestOccurrenceKey, type SessionPendingRequest } from '@happier-dev/session-core/pending';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionErrorClassV1';

import { markSessionPendingAnswer } from '@/activity/source/pendingNavigationRuntime';
import { isQuestionForPerson, readQuickQuestion } from '@/activity/presentation/questionSummary';
import { useSessionMachineAway } from '@/components/sessions/model/useSessionMachineAway';
import { useSessionPendingFirstRead, useSessionPendingMessagesRead } from '@/components/sessions/transcript/source/useSessionPendingMessagesRead';
import { buildQuestionFormAnswers } from '@/components/tools/renderers/workflow/questionAnswers';
import { sendQuestionAnswer, sessionQuestionAnswerKey } from '@/components/tools/renderers/workflow/sendQuestionAnswer';
import { useQuestionForm } from '@/components/tools/renderers/workflow/useQuestionForm';
import {
    clearPermissionAnswerUnconfirmed,
    clearPermissionAnswerUnconfirmedAfterPendingRead,
    isPermissionAnswerUnconfirmed,
    usePermissionAnswerUnconfirmed,
} from '@/components/tools/shell/permissions/permissionActionFailure';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { readSessionPresentationRequestCompletion } from '@/sync/domains/session/presentation/readSessionPresentationCompletedRequests';
import { isSessionProcessLost } from '@/sync/domains/session/control/sessionStopHold';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import type { Session } from '@/sync/domains/state/storageTypes';
import { useStorage } from '@/sync/domains/state/storageStore';
import { useSessionSelector } from '@/sync/store/hooks';
import { readRetainedSessionAnswerOutcome, readWaitingSessionAnswer } from '@/sync/engine/pending/readWaitingSessionAnswer';

export type QuickQuestionAnswerPhase = 'idle' | 'sending' | 'sent' | 'waiting_for_computer' | 'replaced' | 'not_confirmed' | 'failed';

type Attempt = Readonly<{
    key: string;
    optionIndex: number | null;
    error: unknown;
    phase: 'idle' | 'sent' | 'waiting_for_computer' | 'replaced' | 'failed';
    retainedLocalId?: string;
}>;

const EMPTY_IDS: string[] = [];

export function useQuickQuestionAnswer({ serverId, sessionId, session, request, completion, onAnswering }: Readonly<{
    serverId: string | null;
    sessionId: string;
    session?: Session | null;
    request: SessionPendingRequest | null;
    completion?: ReturnType<typeof readSessionPresentationRequestCompletion>;
    onAnswering?(): void;
}>) {
    const { binding } = useServerCredentialAccountScopeBinding(serverId);
    const scope = binding?.scope ?? null;
    const question = React.useMemo(() => request ? readQuickQuestion(request) : null, [request]);
    const eligible = Boolean(question && binding && request && isQuestionForPerson(request, binding.accountId));
    const facts = pendingRequestOccurrenceFacts(request);
    const key = request && scope ? pendingRequestOccurrenceKey({ ...scope, sessionId, requestId: request.id, ...facts }) : null;
    const answerKey = request && scope ? sessionQuestionAnswerKey({ serverId: scope.serverId, sessionId }, scope.accountId, request) : null;
    const unconfirmed = usePermissionAnswerUnconfirmed(answerKey);
    const { state, update, isEditor } = useQuestionForm(scope, sessionId, request ?? undefined, eligible, 'surface');
    const [lastAttempt, setAttempt] = React.useState<Attempt | null>(null);
    const attempt = lastAttempt?.key === key ? lastAttempt : null;
    const waiting = useStorage(store => request && scope
        ? readWaitingSessionAnswer(store.sessionPending[sessionId]?.messages, request, scope) !== null : false,
    { sessionPending: request && scope ? [sessionId] : EMPTY_IDS });
    const { machineAway } = useSessionMachineAway(request ? sessionId : '', serverId, request ? session : undefined);
    const storedWaitsForResume = useSessionSelector(request ? sessionId : '', serverId, session => session !== null && isSessionProcessLost(session));
    const waitsForResume = request && session !== undefined ? session !== null && isSessionProcessLost(session) : storedWaitsForResume;
    useSessionPendingMessagesRead(sessionId, binding, machineAway || waitsForResume);
    // A list of rows reads only the queues that can keep an answer: that of an open question whose agent is out of reach.
    const answersHeld = useSessionPendingFirstRead(sessionId, binding, eligible && (machineAway || waitsForResume));
    const retainedOutcome = useStorage(store => {
        if (!scope || !request || attempt?.phase !== 'waiting_for_computer') return null;
        let completed = completion;
        if (completed === undefined) {
            const session = selectHomeQualifiedSession(store, sessionId, scope.serverId, store.sessionLocalStateScope?.serverId);
            completed = session ? readSessionPresentationRequestCompletion(session,
                { ...scope, sessionId, requestId: request.id, ...facts }) : null;
        }
        return readRetainedSessionAnswerOutcome(store.sessionPending[sessionId]?.discarded, attempt.retainedLocalId, scope, completed);
    }, { sessions: completion === undefined && attempt?.phase === 'waiting_for_computer' ? [sessionId] : EMPTY_IDS,
        sessionPending: attempt?.phase === 'waiting_for_computer' ? [sessionId] : EMPTY_IDS });
    const retainedPhase = retainedOutcome === 'applied' ? 'sent'
        : retainedOutcome === 'permission_request_not_found' ? 'replaced' : retainedOutcome ? 'failed' : null;
    const phase: QuickQuestionAnswerPhase = state.busy ? 'sending'
        : retainedPhase ?? (waiting ? 'waiting_for_computer' : unconfirmed ? 'not_confirmed' : attempt?.phase ?? 'idle');
    const canAnswer = eligible && !answersHeld && (phase === 'idle' || phase === 'failed');
    const latest = React.useRef({ key, canAnswer });
    React.useLayoutEffect(() => { latest.current = { key, canAnswer }; }, [key, canAnswer]);

    const answer = async (optionIndex: number) => {
        if (!binding?.isCurrent() || !request || !question?.options[optionIndex] || !key || !answerKey
            || latest.current.key !== key || !latest.current.canAnswer
            || isPermissionAnswerUnconfirmed(answerKey) || !isEditor()) return;
        const payload = buildQuestionFormAnswers([question], {
            selections: new Map([[0, new Set([optionIndex])]]), notes: new Map(), freeformAnswers: new Map(),
        });
        onAnswering?.();
        update(current => ({ ...current, busy: true }));
        setAttempt({ key, optionIndex, error: null, phase: 'idle' });
        try {
            let retainedLocalId: string | undefined;
            const transcriptActions = await import('@/components/sessions/transcript/source/appSessionTranscriptActions').catch((error: unknown) => {
                if (binding.isCurrent() && latest.current.key === key) setAttempt({ key, optionIndex, error, phase: 'failed' });
                return null;
            });
            if (!transcriptActions || !binding.isCurrent() || latest.current.key !== key) return;
            const actions = transcriptActions.createAppSessionTranscriptActions(sessionId, binding.serverId, {
                expectedAccountId: binding.accountId,
                onRetainedAnswer: localId => { retainedLocalId = localId; },
            });
            let failure: unknown = null;
            const outcome = await sendQuestionAnswer({
                answer: actions.answerUserAction, payload, request, requestKey: answerKey,
                reportFailure: error => { failure = error; },
                onAccepted: () => {
                    if (binding.isCurrent()) markSessionPendingAnswer({ serverId: binding.serverId, sessionId }, request.id, undefined,
                        { ...facts, accountId: binding.accountId, moveOn: false });
                },
            });
            if (!binding.isCurrent()) return;
            if (outcome === 'sent') update(current => ({ ...current, outcome: 'answered' }));
            const phase = outcome === 'unconfirmed' ? 'idle' : outcome === 'waiting' ? 'waiting_for_computer'
                : typeof outcome === 'string' ? outcome : 'failed';
            setAttempt({ key, optionIndex, error: failure, phase, retainedLocalId });
        } finally {
            update(current => ({ ...current, busy: false }));
        }
    };

    const check = async () => {
        if (!binding?.isCurrent() || !request || !key || !answerKey || latest.current.key !== key
            || !isPermissionAnswerUnconfirmed(answerKey) || !isEditor()) return;
        update(current => ({ ...current, busy: true }));
        const optionIndex = attempt?.optionIndex ?? null;
        try {
            const { createAppSessionTranscriptActions } = await import('@/components/sessions/transcript/source/appSessionTranscriptActions');
            if (!binding.isCurrent() || latest.current.key !== key) return;
            const outcome = await createAppSessionTranscriptActions(sessionId, binding.serverId, { expectedAccountId: binding.accountId })
                .readRequestOutcome?.(request.id, facts);
            if (!binding.isCurrent()) return;
            if (outcome === 'pending') {
                clearPermissionAnswerUnconfirmedAfterPendingRead(answerKey);
                setAttempt({ key, optionIndex, error: null, phase: 'idle' });
            } else if (outcome === 'settled') {
                clearPermissionAnswerUnconfirmed(answerKey);
                update(current => ({ ...current, outcome: 'answered' }));
                setAttempt({ key, optionIndex, error: null, phase: 'sent' });
            }
        } catch (error) {
            if (!binding.isCurrent()) return;
            const replaced = readActionErrorCodeV1(error) === 'permission_request_not_found';
            if (replaced) clearPermissionAnswerUnconfirmed(answerKey);
            setAttempt({ key, optionIndex, error, phase: replaced ? 'replaced' : 'idle' });
        } finally {
            update(current => ({ ...current, busy: false }));
        }
    };
    return {
        answer, answersHeld, phase, waitsForResume, error: retainedOutcome && retainedOutcome !== 'applied' ? { code: retainedOutcome } : attempt?.error ?? null, check,
        retry: async () => {
            if (attempt?.optionIndex != null && phase === 'failed') await answer(attempt.optionIndex);
            else if (phase === 'not_confirmed') await check();
        },
    };
}
