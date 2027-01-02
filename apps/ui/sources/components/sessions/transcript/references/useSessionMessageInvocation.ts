import * as React from 'react';
import type { Message } from '@happier-dev/session-core/messages';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { SessionMessageInvocationV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageInvocationV1';
import type { SessionInputReturnedAnswerV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { SessionMessageReplyReadResultV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { CoordinationMessageRefV1 } from '@happier-dev/protocol/discussions/references';
import { readSessionMessageReplies, sessionMessageReplyKey } from '@/sync/api/session/sessionMessageReplyApi';
import { readReturnedAnswerRequestKey } from '@/sync/domains/session/input/returnedAnswer';
import { createHomeReadRecovery } from '@/sync/runtime/homeReadRecovery';
import { subscribeSessionMessageReplyInvalidation } from '@/sync/runtime/sessionMessageReplyInvalidation';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { readSessionMessageInvocation, type SessionMessageInvocationEntry } from './readSessionMessageInvocation';
import { readTransientAvailabilityFailure } from '@/utils/errors/transientAvailability';

export type SessionMessageInvocationTarget = Readonly<{
    target: SessionMessageInvocationV1['targets'][number]['target'];
    localId: string | null;
    /** A supplied operation key is not proof that this question was admitted. */
    requestBound: boolean;
    status: 'queued' | 'held' | 'failed' | 'unknown' | 'answered' | 'passed' | 'cancelled' | 'terminal_no_result';
    code?: string;
    runtimeIssueV1?: SessionRuntimeIssueV1;
    resultRef: CoordinationMessageRefV1 | null;
    replyStatus: SessionMessageReplyReadResultV1['status'] | 'not_requested' | 'loading';
    canWithdraw?: true;
    answerWaitingForDelivery?: 'human' | 'agent';
}>;

export type InvocationReadState =
    | Readonly<{ status: 'inactive' | 'unavailable' }>
    | Readonly<{ status: 'ready'; invocation: SessionMessageInvocationV1; refreshing: boolean;
        text: string; origin: 'composer' | 'agent_tool'; sourceRowId: string; runRecipientId?: string;
        targets: readonly SessionMessageInvocationTarget[]; refresh: () => void }>;
const EMPTY_RETURNS: readonly SessionInputReturnedAnswerV1[] = Object.freeze([]);
function hasAdmittedRequest(row: SessionMessageInvocationV1['targets'][number]): boolean {
    return Boolean(row.localId) && row.immediate.status !== 'rejected' && row.immediate.status !== 'outcomeUnknown';
}

/** The send ended without a confirmation, yet the request can sit at the Home under this same id. An identity
 * conflict can point at an older question with the same operation key, so it never does. */
function mayHaveArrived(row: SessionMessageInvocationV1['targets'][number]): boolean {
    const { status, code } = row.immediate;
    return Boolean(row.localId) && (status === 'outcomeUnknown'
        ? code !== 'session_input_admission_identity_mismatch' && code !== 'session_input_idempotency_conflict'
        // A send cut off at the Home's database, as the failure dialog says.
        : status === 'rejected' && readTransientAvailabilityFailure(code)?.effectMayHaveApplied === true);
}

function outcomeStatus(outcome: string): SessionMessageInvocationTarget['status'] {
    if (outcome === 'answer') return 'answered';
    if (outcome === 'pass') return 'passed';
    if (outcome === 'cancelled' || outcome === 'terminal_no_result') return outcome;
    return 'failed';
}

/** One invocation's real frozen targets. Same-commit row demand shares the API batch owner. No polls or history scans. */
export function useSessionMessageInvocation(input: Readonly<{
    scope: ServerAccountScope | null; sessionId: string; message: Message; active: boolean;
    /** Already admitted returns from this source transcript/Home, associated by its owner. */
    returnedAnswers?: readonly SessionInputReturnedAnswerV1[];
}>): InvocationReadState {
    const entry = React.useMemo(() => input.active && input.scope ? readSessionMessageInvocation(input.message,
        { serverId: input.scope.serverId, sessionId: input.sessionId }) : null,
    [input.active, input.message, input.scope?.serverId, input.sessionId]);
    const invocation = entry?.invocation ?? null;
    const requests = React.useMemo(() => input.active && invocation && input.scope && invocation.reply !== 'none'
        ? invocation.targets.filter(row => (hasAdmittedRequest(row) || mayHaveArrived(row)) && !row.immediate.outcome
            && areServerProfileIdentifiersEquivalent(row.target.serverId, input.scope!.serverId))
            .map(row => ({ sessionId: row.target.sessionId, localId: row.localId! })) : [],
    [input.active, invocation, input.scope?.serverId]);
    const [revision, refresh] = React.useReducer((value: number) => value + 1, 0);
    const [snapshot, setSnapshot] = React.useState<Readonly<{ invocation: SessionMessageInvocationV1;
        scopeKey: string; replies: ReadonlyMap<string, SessionMessageReplyReadResultV1> }> | null>(null);
    const [reading, setReading] = React.useState(false);
    const scopeKey = JSON.stringify([input.scope?.serverId, input.scope?.accountId]);

    const recovery = React.useRef<ReturnType<typeof createHomeReadRecovery> | null>(null);

    React.useEffect(() => {
        if (!input.scope || !input.active || !requests.length) return;
        const scope = input.scope;
        return subscribeSessionMessageReplyInvalidation(scope, requests, refresh, {
            onFirstConnect: () => recovery.current?.onFirstConnect(),
        });
    }, [input.scope?.serverId, input.scope?.accountId, input.active, requests]);
    React.useEffect(() => {
        if (!input.scope || !input.active || !invocation || !requests.length) return;
        let current = true;
        const readRecovery = recovery.current = createHomeReadRecovery(refresh);
        setReading(true);
        void readSessionMessageReplies({ scope: input.scope, requests, isCurrent: () => current }).then(replies => {
            if (!current) return;
            setSnapshot({ invocation, scopeKey, replies }); setReading(false);
            readRecovery.settle([...replies.values()].some(reply => reply.status === 'unavailable') ? 'failed' : 'ready');
        });
        return () => { current = false; recovery.current = null; };
    }, [input.scope?.serverId, input.scope?.accountId, input.active, invocation, requests, revision]);

    const returns = input.returnedAnswers ?? EMPTY_RETURNS;
    return React.useMemo((): InvocationReadState => {
        if (!input.active) return { status: 'inactive' };
        return projectSessionMessageInvocationRead({
            entry, homeServerId: input.scope?.serverId ?? null, sourceRowId: input.message.id, sourceSessionId: input.sessionId,
            replies: snapshot?.invocation === invocation && snapshot.scopeKey === scopeKey ? snapshot.replies : null,
            returnedAnswers: returns, refreshing: reading && requests.length > 0, refresh,
        });
    }, [input.active, invocation, input.scope?.serverId, scopeKey, snapshot, returns, reading, requests, entry, input.message.id, input.sessionId]);
}

/**
 * One invocation's targets from its frozen source entry, the Home's reply reads and the returns already in the
 * transcript. Pure: the hook supplies live reads; a specimen supplies settled ones.
 */
export function projectSessionMessageInvocationRead(input: Readonly<{
    entry: SessionMessageInvocationEntry | null;
    /** The asker's Home; null means no account scope, so the record is unavailable. */
    homeServerId: string | null;
    sourceSessionId?: string;
    sourceRowId: string;
    replies: ReadonlyMap<string, SessionMessageReplyReadResultV1> | null;
    returnedAnswers: readonly SessionInputReturnedAnswerV1[];
    refreshing: boolean;
    refresh: () => void;
}>): Exclude<InvocationReadState, Readonly<{ status: 'inactive' }>> {
    const invocation = input.entry?.invocation ?? null;
    const homeServerId = input.homeServerId;
    if (!invocation || !homeServerId) return { status: 'unavailable' };
    const returned = new Map<string, SessionInputReturnedAnswerV1>();
    for (const answer of input.returnedAnswers) {
        const requestKey = readReturnedAnswerRequestKey(answer);
        if (requestKey) returned.set(requestKey, answer);
    }
    const replies = input.replies;
    const targets = invocation.targets.map((row): SessionMessageInvocationTarget => {
        const sameHome = areServerProfileIdentifiersEquivalent(row.target.serverId, homeServerId);
        const admitted = hasAdmittedRequest(row);
        const key = sameHome && row.localId ? sessionMessageReplyKey({ sessionId: row.target.sessionId, localId: row.localId }) : null;
        const unconfirmed = mayHaveArrived(row);
        const reply = key && (admitted || unconfirmed) ? replies?.get(key) : undefined;
        const answer = key && (admitted || unconfirmed) ? returned.get(key) : undefined;
        // The Home's own reading, or a return in this transcript, settles a lost acknowledgement.
        const requestBound = admitted || answer !== undefined || reply?.status === 'available';
        const outcome = reply?.status === 'available' ? reply.progress.outcome : undefined;
        const status = outcome ? outcomeStatus(outcome.kind) : answer ? outcomeStatus(answer.outcome)
            : row.immediate.outcome ? outcomeStatus(row.immediate.outcome)
            : row.immediate.status === 'held' && !(reply?.status === 'available' && reply.progress.acceptedTurnId) ? 'held' : !requestBound && (unconfirmed || row.immediate.status === 'outcomeUnknown') ? 'unknown'
            : !requestBound && row.immediate.status === 'rejected' || row.immediate.status === 'failed' ? 'failed'
            : row.immediate.status === 'cancelled' ? 'cancelled' : 'queued';
        const resultRef: CoordinationMessageRefV1 | null = outcome
            ? 'result' in outcome
                ? { kind: 'session', session: { serverId: row.target.serverId, sessionId: outcome.result.sessionId }, messageId: outcome.result.messageId }
                : 'publicationRef' in outcome ? outcome.publicationRef : null
            : answer?.sourceMessageRef ?? row.immediate.resultRef ?? null;
        const pendingAnswer = !answer && outcome?.kind === 'answer' && reply?.status === 'available'
            && reply.progress.disposition === 'return_pending' ? reply.progress : null;
        const answerWaitingForDelivery = pendingAnswer?.humanOrigin ? 'human'
            : pendingAnswer?.sourceSession && pendingAnswer.sourceSession.sourceSessionId === input.sourceSessionId ? 'agent' : undefined;
        return { target: row.target, localId: row.localId ?? null, requestBound, status,
            ...(answerWaitingForDelivery ? { answerWaitingForDelivery } : {}),
            ...((status === 'queued' || status === 'held') && reply?.status === 'available' && !reply.progress.acceptedTurnId
                ? { canWithdraw: true as const } : {}),
            ...(row.immediate.code && !outcome && !answer && !row.immediate.outcome && (admitted || !requestBound) ? { code: row.immediate.code } : {}),
            ...(outcome?.kind === 'failed' && outcome.runtimeIssueV1 ? { runtimeIssueV1: outcome.runtimeIssueV1 } : {}),
            resultRef,
            replyStatus: reply?.status === 'available' ? 'available' : row.immediate.status === 'outcomeUnknown' ? answer ? 'not_requested' : 'unavailable'
                : invocation.reply === 'none' || row.immediate.outcome || row.immediate.status === 'rejected' ? 'not_requested'
                : reply?.status ?? (sameHome && row.localId ? 'loading' : 'unavailable') };
    });
    return { status: 'ready', invocation, targets, refreshing: input.refreshing, refresh: input.refresh,
        text: input.entry?.text ?? '', origin: input.entry?.origin ?? 'composer', sourceRowId: input.sourceRowId, runRecipientId: input.entry?.runRecipientId };
}
