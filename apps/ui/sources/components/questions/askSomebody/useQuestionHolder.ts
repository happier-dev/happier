import * as React from 'react';
import { readDiscussionMessagePartsV1 } from '@happier-dev/protocol/discussions/content';
import type { PendingRequestOccurrence } from '@happier-dev/session-core/pending';
import { readSessionQuestionHandoverV1 } from '@happier-dev/protocol/sessions/permissions/questionV1';

import { sharePrincipalKey } from '@/components/sharing/sharePrincipalPresentation';
import { useSharePrincipalNames } from '@/components/sharing/sharePrincipalNames';
import { useOpenDiscussion } from '@/components/discussions/useOpenDiscussion';
import type { Question } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import { Modal } from '@/modal';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useStorage } from '@/sync/domains/state/storageStore';
import { readWaitingQuestionHandover } from '@/sync/engine/pending/readWaitingSessionAnswer';
import { takeBackQuestion, type QuestionHandoverFailure } from '@/sync/ops/questions/questionHandover';
import { t } from '@/text';
import { useSessionDisplayTitles } from '@/utils/sessions/sessionDisplayTitle';

import type { HeldQuestion } from './askSomebodyTypes';
import { giveFailureLabel, ownsAskingSession, readGivable, readGiving, settleTold, subscribeToGivings, tellAgain } from './giveQuestions';
import type { QuestionHelp, QuestionHelpActions } from './QuestionHelpLine';
import { useDiscussionThread } from './useConsultationAdvice';

const NO_IDS: string[] = [];

/** Who a waiting question was given to, as its Session says, with the ways back. Null where nobody has it. */
export function useQuestionHolder(input: Readonly<{
    scope: ServerAccountScope | null;
    occurrence: PendingRequestOccurrence | null;
    request: HeldQuestion | null;
    questions: readonly Question[];
    canAnswer: boolean;
}>): Readonly<{ help: QuestionHelp; actions: QuestionHelpActions }> | null {
    const { scope, occurrence, request, questions, canAnswer } = input;
    const sessionId = occurrence && request && 'sessionId' in occurrence ? occurrence.sessionId : null;
    const kept = useStorage(store => sessionId && scope && occurrence ? readWaitingQuestionHandover(store.sessionPending[sessionId]?.messages,
        { id: occurrence.requestId, ...(occurrence.turnId ? { turnId: occurrence.turnId } : {}) }, scope) : null,
        { sessionPending: sessionId ? [sessionId] : NO_IDS });
    const handler = sessionId ? request?.currentHandler : undefined;
    const handover = readSessionQuestionHandoverV1(handler);
    // Until the asking computer takes the giving, whoever had the question still has it.
    const giving = kept?.disposition === 'hand_over' && kept.handover.message.localId !== handover?.localId ? kept.handover : null;
    const holder = giving?.to ?? (handover ? handler : null);
    const localId = giving?.message.localId ?? handover?.localId;
    const readNote = React.useCallback(() => readGiving(localId), [localId]);
    const noted = React.useSyncExternalStore(subscribeToGivings, readNote, readNote);

    const accountId = holder?.kind === 'person' ? holder.accountId ?? null : null;
    const holderSessionId = holder?.kind === 'session' ? holder.sessionId : null;
    const serverId = scope?.serverId ?? null;
    const subjects = React.useMemo(() => accountId && !noted?.name ? [{ kind: 'account' as const, accountId }] : null, [accountId, noted?.name]);
    const { names } = useSharePrincipalNames(subjects, serverId);
    const askingSessionId = noted?.told === false ? sessionId : null;
    // The chat's own name stands in the message that is still missing.
    const titled = React.useMemo(() => [askingSessionId, noted?.name ? null : holderSessionId]
        .flatMap(id => id ? [{ sessionId: id, serverId }] : []), [askingSessionId, holderSessionId, noted?.name, serverId]);
    const titles = useSessionDisplayTitles(titled);
    const titleOf = (id: string | null) => titles[titled.findIndex(({ sessionId }) => sessionId === id)] ?? undefined;
    const name = noted?.name ?? (subjects ? names?.get(sharePrincipalKey(subjects[0]!)) : titleOf(holderSessionId)) ?? t('session.collaboration.unnamed');

    // The message is looked up once for each giving; what isn't known is said, never guessed.
    const unread = Boolean(scope && handover && !giving && handover.byAccountId === scope.accountId && noted?.told === undefined);
    React.useEffect(() => {
        if (unread && scope && handler) void settleTold(scope, handler);
    }, [handler, scope, unread]);

    // What a person said in place of an answer, such as "I can't say".
    const discussionId = handler?.kind === 'person' && !giving ? handover?.discussionId ?? null : null;
    const messages = useDiscussionThread(scope, discussionId)?.messages;
    const said = React.useMemo(() => {
        const asked = messages?.find(message => message.localId === localId);
        const reply = asked && messages?.filter(message => message.authorAccountId === accountId && !message.producerV1 && message.seq > asked.seq
            && (!message.replyTarget || message.replyTarget.kind === 'message' && message.replyTarget.messageId === asked.id)).at(-1);
        return reply?.content ? readDiscussionMessagePartsV1(reply.content).flatMap(part => part.t === 'text' ? [part.text] : []).join('').trim() : '';
    }, [accountId, localId, messages]);

    const { openDiscussion } = useOpenDiscussion({ address: { serverId: serverId ?? '' }, observeActiveKey: false });
    const owns = useStorage(store => Boolean(scope && sessionId) && ownsAskingSession(store, scope!, sessionId!),
        { sessions: sessionId ? [sessionId] : NO_IDS, sessionLocalStateScope: true });
    if (!scope || !occurrence || !request || !holder || !localId) return null;

    const asking = readGivable(scope, { occurrence, questions, request });
    const takingBack = !giving && kept?.disposition === 'take_back' && kept.handoverLocalId === localId;
    const fail = (failure: QuestionHandoverFailure | null) => { if (failure) Modal.alert(t('askSomebody.failed'), giveFailureLabel(failure, name)); };
    const mayAct = canAnswer && owns && asking !== null && !giving && !takingBack;
    return {
        help: {
            id: localId, name, person: holder.kind === 'person', mayAnswer: true,
            adviser: { serverId: scope.serverId, ...(accountId ? { accountId } : {}), ...(holderSessionId ? { sessionId: holderSessionId } : {}) },
            state: said ? 'advised' : !giving && !takingBack && noted?.told === null ? 'notConfirmed' : 'sent',
            said: said ? { text: said, draft: 'none' } : null,
            goesOver: giving !== null, takingBack, untold: !giving && !takingBack && noted?.told === false,
        },
        actions: {
            onStop: mayAct ? () => {
                void takeBackQuestion({ ...asking, localId }).then(result => fail(typeof result === 'string' ? null : 'errorCode' in result ? result : null),
                    () => Modal.alert(t('askSomebody.failed')));
            } : undefined,
            onTryAgain: mayAct && handler ? () => { void settleTold(scope, handler); } : undefined,
            onTellAgain: mayAct && handler ? () => {
                void tellAgain(asking, handler, { occurrence, questions, request }, titleOf(sessionId) ?? t('session.untitled')).then(fail, () => Modal.alert(t('askSomebody.failed')));
            } : undefined,
            onOpen: discussionId ? () => openDiscussion(discussionId, null) : undefined,
        },
    };
}
