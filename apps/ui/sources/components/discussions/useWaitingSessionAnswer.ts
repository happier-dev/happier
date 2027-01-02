import * as React from 'react';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';
import { deriveDiscussionFollowInputLocalIdV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { deriveSessionMessageReplyReturnLocalIdV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { readSessionInputResultForAction } from '@/sync/api/session/sessionInputResultActions';
import { readSessionMessageReplies, sessionMessageReplyKey } from '@/sync/api/session/sessionMessageReplyApi';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { executeSessionMessageReplyReview } from '@/sync/ops/actions/sessionMessageReplyReview';
import type { DiscussionRepository } from '@/sync/ops/discussions/discussionRepository';
import { createHomeReadRecovery } from '@/sync/runtime/homeReadRecovery';
import { subscribeSessionMessageReplyInvalidation } from '@/sync/runtime/sessionMessageReplyInvalidation';

type Question = Readonly<{ sessionId: string; localId: string; messageId: string }>;
type ReadAnswer = Readonly<{ key: string; question: Question; acceptedTurnId: string; text: string }>;
export type WaitingSessionAnswer = Readonly<{
    key: string;
    sessionId: string;
    text: string;
    /** Settles once the Home took the decision; a refusal is thrown for the card to show. */
    decide: (decision: 'approve' | 'reject') => Promise<void>;
}>;

/** The questions in view that one of these Sessions was asked and nobody saw an answer to. */
function openQuestions(discussionId: string, sessionIds: readonly string[], messages: readonly DiscussionOpenedMessageV1[]): Question[] {
    if (!sessionIds.length) return [];
    const answered = new Set(messages.flatMap(({ producerV1, replyTarget }) => producerV1?.kind === 'agent' && replyTarget?.kind === 'message'
        ? [JSON.stringify([producerV1.sessionId, replyTarget.messageId])] : []));
    return messages.flatMap(message => sessionIds.flatMap(sessionId =>
        message.addressingV1?.participantSessionIds.includes(sessionId) && !answered.has(JSON.stringify([sessionId, message.id]))
            ? [{ sessionId, messageId: message.id, localId: deriveDiscussionFollowInputLocalIdV1({ discussionId, messageId: message.id,
                throughSeq: message.seq, participantSessionId: sessionId }) }] : []));
}

/**
 * An answer of the person's own Session that waits for their Post or Decline although no request exists: the Session
 * runs on somebody else's computer, which can't ask. The Home keeps it with its question, so every device reads the
 * same one and nothing is stored here.
 */
export function useWaitingSessionAnswer(input: Readonly<{
    scope: ServerAccountScope;
    discussionId: string | null;
    /** The person's own Sessions on such computers that post only what is approved. */
    sessionIds: readonly string[];
    messages: readonly DiscussionOpenedMessageV1[];
    active: boolean;
    repository: Pick<DiscussionRepository, 'reply'>;
}>): WaitingSessionAnswer | null {
    const { scope, discussionId, active, repository } = input;
    // Reactions and other edits give a new message list; only other questions need another read.
    const questionsKey = React.useMemo(() => active && discussionId
        ? JSON.stringify(openQuestions(discussionId, input.sessionIds, input.messages)) : '[]',
    [active, discussionId, input.sessionIds, input.messages]);
    const questions = React.useMemo(() => JSON.parse(questionsKey) as readonly Question[], [questionsKey]);
    const [revision, refresh] = React.useReducer((value: number) => value + 1, 0);
    const recovery = React.useRef<ReturnType<typeof createHomeReadRecovery> | null>(null);
    const [answer, setAnswer] = React.useState<ReadAnswer | null>(null);
    const shown = answer && questions.some(question => sessionMessageReplyKey(question) === answer.key) ? answer : null;
    const shownRef = React.useRef(shown);
    shownRef.current = shown;

    React.useEffect(() => {
        if (!questions.length) return;
        return subscribeSessionMessageReplyInvalidation(scope, questions, refresh, {
            onFirstConnect: () => recovery.current?.onFirstConnect(),
        });
    }, [scope.serverId, scope.accountId, questions]);
    React.useEffect(() => {
        if (!questions.length) return;
        let current = true;
        const readRecovery = recovery.current = createHomeReadRecovery(refresh);
        void (async () => {
            const replies = await readSessionMessageReplies({ scope, requests: questions, isCurrent: () => current });
            if (!current) return;
            let failed = [...replies.values()].some(reply => reply.status === 'unavailable');
            for (const question of questions) {
                const key = sessionMessageReplyKey(question);
                const reply = replies.get(key);
                if (reply?.status !== 'available' || !reply.awaitsPersonReview) continue;
                const { acceptedTurnId, outcome } = reply.progress;
                if (!acceptedTurnId || outcome?.kind !== 'answer' || !('result' in outcome)) continue;
                if (shownRef.current?.key === key && shownRef.current.acceptedTurnId === acceptedTurnId) {
                    readRecovery.settle('ready');
                    return;
                }
                const read = await readSessionInputResultForAction({ sessionId: question.sessionId, localId: question.localId }, scope);
                if (!current) return;
                if (!read.ok) {
                    failed = true;
                    continue;
                }
                if (!('result' in read) || read.result.kind !== 'final_text'
                    || read.result.messageRef?.messageId !== outcome.result.messageId) continue;
                readRecovery.settle('ready');
                setAnswer({ key, question, acceptedTurnId, text: read.result.text });
                return;
            }
            // A Home that couldn't be read says nothing about the answer on screen.
            if ([...replies.values()].some(reply => reply.status !== 'unavailable')) setAnswer(null);
            readRecovery.settle(failed ? 'failed' : 'ready');
        })();
        return () => { current = false; recovery.current = null; };
    }, [scope.serverId, scope.accountId, questions, revision]);

    return React.useMemo(() => shown && discussionId ? { key: shown.key, sessionId: shown.question.sessionId, text: shown.text,
        decide: async decision => {
            const { question: { sessionId, localId, messageId }, acceptedTurnId, text } = shown;
            try {
                if (decision === 'approve') {
                    const outcome = await repository.reply({ discussionId, content: { v: 1, parts: [{ t: 'text', text }] },
                        localId: deriveSessionMessageReplyReturnLocalIdV1({ sessionId, localId, acceptedTurnId }),
                        replyTarget: { kind: 'message', messageId }, sessionAnswer: { sessionId, requestLocalId: localId, acceptedTurnId } });
                    if (outcome.kind !== 'succeeded') {
                        const errorCode = outcome.kind === 'failed' ? outcome.errorCode : 'outcome_unknown';
                        throw { ok: false, errorCode, error: errorCode };
                    }
                } else {
                    const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
                    try {
                        const declined = await executeSessionMessageReplyReview(account, { sessionId, requestLocalId: localId,
                            reviewDecision: { kind: 'discussion_review', discussionId, messageId, acceptedTurnId, decision: 'reject' } });
                        if (!declined.ok) throw 'errorCode' in declined ? declined : { ok: false, errorCode: declined.error, error: declined.error };
                    } finally { account.dispose(); }
                }
                setAnswer(null);
            } finally {
                // Another device may have decided first; the Home's own record says what waits now.
                refresh();
            }
        } } : null, [discussionId, repository, scope.accountId, scope.serverId, shown]);
}
