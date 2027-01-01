import {
    readAgentQuestionAnswerRefusalV1, readSessionQuestionHandoverPredecessorV1, readSessionQuestionHandoverV1,
    type SessionQuestionHandlerV1, type SessionQuestionHandoverRecipientV1,
} from '@happier-dev/protocol/sessions/permissions/questionV1';

import { randomUUID } from '@/platform/randomUUID';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import {
    giveQuestion, readQuestionHandoverAvailability, readQuestionHolderTold, tellQuestionHolder,
    type GivenQuestion, type QuestionHandoverFailure, type QuestionHandoverOutcome,
} from '@/sync/ops/questions/questionHandover';
import { t } from '@/text';

import type { AskSomebodyItem, ConsultationAdviser, HeldQuestion } from './askSomebodyTypes';
import { writeAskedRequest, writeGivenLink } from './askedRequest';
import { consultationFailureLabel } from './consultationFailureLabel';
import { describeAsked } from './consultationActions';

/** Who a question can be given to: a person, or a Session (a Bot's too) of the same Home. */
export function readGiveRecipient(scope: ServerAccountScope, adviser: ConsultationAdviser | null): SessionQuestionHandoverRecipientV1 | null {
    if (adviser?.kind === 'person') return { kind: 'person', accountId: adviser.accountId };
    if (adviser?.kind !== 'session' && adviser?.kind !== 'bot') return null;
    const { serverId, sessionId } = adviser.selection.session;
    return !serverId || serverId === scope.serverId ? { kind: 'session', sessionId } : null;
}

type AskingQuestion = Parameters<typeof readQuestionHandoverAvailability>[0];

/** The question as its Session holds it, or null for one that can't be given: a Run's, or one of another version. */
export function readGivable(scope: ServerAccountScope, { occurrence, request }: AskSomebodyItem): AskingQuestion | null {
    if (!request || !('sessionId' in occurrence) || occurrence.requestCreatedAt == null) return null;
    return { scope, sessionId: occurrence.sessionId, requestId: occurrence.requestId,
        ...(occurrence.turnId ? { turnId: occurrence.turnId } : {}), requestCreatedAt: occurrence.requestCreatedAt };
}

/** Only who owns the asking Session gives its questions away and takes them back. */
export function ownsAskingSession(state: Parameters<typeof selectHomeQualifiedSession>[0], scope: ServerAccountScope, sessionId: string): boolean {
    const session = selectHomeQualifiedSession(state, sessionId, scope.serverId, scope.serverId);
    return session !== null && isSessionAccessOwner(session.access, session.accessLevel);
}

/** Why this question stays with the person whoever is asked, in their words; null where the other one may answer it. */
export function readWhyItStays(request: HeldQuestion, { person, borrowed, asksItself, name }: Readonly<{ person: boolean; borrowed: boolean; asksItself: boolean; name: string }>): string | null {
    if (request.questionKind === 'money') return t(person ? 'askSomebody.stays.moneyPerson' : 'askSomebody.stays.money', { name });
    if (request.questionKind === 'customer_message') return t('askSomebody.stays.customers');
    if (asksItself) return t('askSomebody.stays.asksItself', { name });
    // A Session answers for its own person only.
    if (borrowed) return t('askSomebody.stays.borrowed', { name });
    return !person && readAgentQuestionAnswerRefusalV1({ kind: 'user_action', questionKind: request.questionKind, questionV1: request.questionV1 })
        ? t('askSomebody.stays.people') : null;
}

type Told = Readonly<{
    /** What was given on this device, to tell them again in the same words. */
    input?: GivenQuestion;
    name?: string;
    /** Null: not known. Absent: not read yet. */
    told?: boolean | null;
}>;
const givings = new Map<string, Told>();
const reading = new Set<string>();
const listeners = new Set<() => void>();
function note(localId: string, change: Told): void {
    givings.set(localId, { ...givings.get(localId), ...change });
    for (const listener of listeners) listener();
}
export const readGiving = (localId: string | undefined): Told | undefined => localId === undefined ? undefined : givings.get(localId);
export const subscribeToGivings = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
};

/** The message ids of one window: kept while the same one is asked, so that a second press continues the same giving. */
export type GiveIds = Readonly<{ discussion: string; messages: Map<string, string> }>;
export const createGiveIds = (): GiveIds => ({ discussion: randomUUID(), messages: new Map() });

function composeGiven(asking: AskingQuestion, to: SessionQuestionHandoverRecipientV1, item: AskSomebodyItem,
    words: Readonly<{ line: string; picked: readonly string[]; chat: string }>): GivenQuestion {
    const { asked, text } = describeAsked([item], words.line, words.picked);
    return {
        ...asking, to, text,
        personParts: link => [...writeAskedRequest({ questions: asked, line: words.line, picked: words.picked, sources: [] }, ''), writeGivenLink(words.chat, link)],
        questions: item.questions.map(({ answerKey, question, options }) => ({ answerKey, question,
            options: options.map(({ answerValue, label }) => ({ answerValue, label })) })),
    };
}

/** Gives one question away. Only `refused` and `returned` leave it with the person. */
export async function giveItem(input: Readonly<{
    asking: AskingQuestion;
    to: SessionQuestionHandoverRecipientV1;
    item: AskSomebodyItem;
    itemKey: string;
    name: string;
    line: string;
    picked: readonly string[];
    chat: string;
    title: string;
    ids: GiveIds;
}>): Promise<QuestionHandoverOutcome> {
    const { ids, itemKey, item } = input;
    const localId = ids.messages.get(itemKey) ?? randomUUID();
    ids.messages.set(itemKey, localId);
    const given = composeGiven(input.asking, input.to, item, input);
    note(localId, { input: given, name: input.name });
    const replaces = readSessionQuestionHandoverPredecessorV1(item.request?.currentHandler);
    const outcome = await giveQuestion({ ...given, localId, discussion: { creationLocalId: ids.discussion, title: input.title }, ...(replaces ? { replaces } : {}) });
    noteOutcome(localId, outcome);
    return outcome;
}

function noteOutcome(localId: string, outcome: QuestionHandoverOutcome): void {
    if (outcome.state === 'told') note(localId, { told: true });
    else if (outcome.state === 'notConfirmed') note(localId, { told: null });
}

/** Finds out whether the holder has their message. A device that gave it says it again under the same id instead. */
export async function settleTold(scope: ServerAccountScope, handler: SessionQuestionHandlerV1): Promise<void> {
    const handover = readSessionQuestionHandoverV1(handler);
    if (!handover || reading.has(handover.localId)) return;
    const { localId, discussionId } = handover;
    reading.add(localId);
    try {
        const input = readGiving(localId)?.input;
        if (input) noteOutcome(localId, await tellQuestionHolder(input, { localId, ...(discussionId ? { discussionId } : {}) }));
        else note(localId, { told: await readQuestionHolderTold(scope, handler) });
    } catch {
        note(localId, { told: null });
    } finally {
        reading.delete(localId);
    }
}

/** Sends the missing message. After a restart the line that was written along is no longer known. */
export async function tellAgain(asking: AskingQuestion, handler: SessionQuestionHandlerV1, item: AskSomebodyItem, chat: string): Promise<QuestionHandoverFailure | null> {
    const handover = readSessionQuestionHandoverV1(handler);
    if (!handover) return null;
    const { localId, discussionId } = handover;
    const to = handler.kind === 'person' && handler.accountId ? { kind: 'person' as const, accountId: handler.accountId }
        : handler.kind === 'session' ? { kind: 'session' as const, sessionId: handler.sessionId } : null;
    if (!to) return null;
    const input = readGiving(localId)?.input ?? composeGiven(asking, to, item, { line: '', picked: [], chat });
    note(localId, { input });
    const outcome = await tellQuestionHolder(input, { localId, ...(discussionId ? { discussionId } : {}) });
    noteOutcome(localId, outcome);
    return outcome.state === 'returned' ? outcome.failure : null;
}

export function giveFailureLabel(failure: QuestionHandoverFailure, name: string): string {
    switch (failure.errorCode) {
        case 'handover_recipient_ineligible': return t('askSomebody.shareEditLine', { name, level: t('session.access.edit') });
        case 'question_handover_taken_back': return t('askSomebody.changed');
        case 'permission_request_not_found': return t('tools.askUserQuestion.withdrawn');
        default: return consultationFailureLabel(failure.failureCause
            ? { ok: false, errorCode: failure.errorCode, error: failure.errorCode, failureCause: failure.failureCause }
            : { kind: 'failed', errorCode: failure.errorCode, signInTeamId: failure.signInTeamId });
    }
}
