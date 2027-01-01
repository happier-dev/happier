import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionFailureCauseV1';
import type { DiscussionTextMessageContentV1 } from '@happier-dev/protocol/discussions/content';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import {
    readSessionQuestionHandoverV1, readSessionQuestionHandoverPredecessorV1, type SessionQuestionHandlerV1, type SessionQuestionHandoverMessageV1, type SessionQuestionHandoverRecipientV1,
} from '@happier-dev/protocol/sessions/permissions/questionV1';

import { readCompletedQuestionAnswer } from '@happier-dev/session-core/pending';

import { createDiscussionClient, type DiscussionClientOutcome } from '@/sync/api/discussions/discussionActions';
import { inspectSessionAccessCandidates, SessionAccessApiError } from '@/sync/api/session/sessionAccessApi';
import { readSessionMessageByLocalId } from '@/sync/api/session/readSessionMessageByLocalId';
import { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { readRegisteredStorageState, subscribeRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
import { wasPendingLocalIdDeleted } from '@/sync/engine/pending/pendingQueueV2';
import { readRetainedSessionAnswerOutcome } from '@/sync/engine/pending/readWaitingSessionAnswer';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { readSessionSnapshotForAuthority } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { readRetainedSessionAnswer } from '@/sync/ops/sessions';
import { buildSessionQuestionHandoverHref } from '@/hooks/session/sessionRouteServerScope';
import { resolveAppUrlProtocol } from '@/utils/url/appScheme';

export type GivenQuestion = Readonly<{
    scope: ServerAccountScope;
    sessionId: string;
    requestId: string;
    turnId?: string;
    requestCreatedAt: number;
    to: SessionQuestionHandoverRecipientV1;
    /** The message to the holder: the question, its choices and the giver's note. Never anything else of the asking Session. */
    text: string;
    /** For a person, in place of `text`: the parts after their name. Every message ends with the link that carries their answer. */
    personParts?: (link: string) => DiscussionTextMessageContentV1['parts'];
    /** What an agent copies into its answer. */
    questions: readonly Readonly<{ answerKey: string; question: string; options: readonly Readonly<{ answerValue: string; label: string }>[] }>[];
}>;

export type QuestionHandoverFailure = Readonly<{ errorCode: string; failureCause?: ActionFailureCauseV1; signInTeamId?: string }>;
export type QuestionHandoverOutcome =
    /** The question is theirs and they have the message. */
    | Readonly<{ state: 'told'; message: SessionQuestionHandoverMessageV1 }>
    /** The asker's computer is away. The old holder keeps the question; call `tellQuestionHolder` once the question shows this message. */
    | Readonly<{ state: 'waiting'; message: SessionQuestionHandoverMessageV1 }>
    /** The question's current holder no longer names this giving. */
    | Readonly<{ state: 'superseded' }>
    /** Nothing changed. */
    | Readonly<{ state: 'refused'; failure: QuestionHandoverFailure }>
    /** The message was refused, and the question came back to the person. `takeBack` is `waiting` while the computer is away. */
    | Readonly<{ state: 'returned'; failure: QuestionHandoverFailure; takeBack: 'done' | 'waiting' | QuestionHandoverFailure }>
    /** The question is theirs, but whether the message exists isn't known. `tellQuestionHolder` again with the same message is safe. */
    | Readonly<{ state: 'notConfirmed'; message: SessionQuestionHandoverMessageV1; failure: QuestionHandoverFailure }>;

type AskingQuestion = Pick<GivenQuestion, 'scope' | 'sessionId' | 'requestId' | 'turnId' | 'requestCreatedAt'>;

type Told = 'told' | 'superseded' | Readonly<{ failure: QuestionHandoverFailure; definite: boolean }>;

const actionContext = (scope: ServerAccountScope) => ({
    surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const },
    serverId: scope.serverId, expectedAccountId: scope.accountId,
});

async function changeHolder(input: AskingQuestion,
    change: Readonly<Record<string, unknown>>): Promise<'done' | Readonly<{ pendingAnswerLocalId: string }> | QuestionHandoverFailure> {
    const result = await createFrontDoorActionExecute()('session.user_action.answer', {
        sessionId: input.sessionId, requestId: input.requestId, requestCreatedAt: input.requestCreatedAt,
        ...(input.turnId ? { turnId: input.turnId } : {}), ...change,
    }, actionContext(input.scope));
    if (!result.ok) return { errorCode: result.errorCode, ...(result.failureCause ? { failureCause: result.failureCause } : {}) };
    if (ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result).success) return { errorCode: 'approval_required' };
    return readRetainedSessionAnswer(result.result) ?? 'done';
}

/** Takes back exactly the giving that `localId` names. A later giving is left alone (`permission_request_not_found`). */
export async function takeBackQuestion(input: AskingQuestion & Readonly<{ localId: string }>) {
    if (await readQuestionHandoverAvailability(input) !== 'yes') return holderUnreadable;
    const changed = await changeHolder(input, { disposition: 'take_back', handoverLocalId: input.localId });
    return changed !== 'done' && 'pendingAnswerLocalId' in changed ? 'waiting' : changed;
}

type AskingSession = Awaited<ReturnType<typeof readSessionSnapshotForAuthority>>['session'];
type StorageState = NonNullable<ReturnType<typeof readRegisteredStorageState>>;

function isAskingOccurrence(input: AskingQuestion, request: Readonly<{ createdAt?: number | null; turnId?: string }> | undefined) {
    return request !== undefined && request.createdAt === input.requestCreatedAt && request.turnId === input.turnId;
}

function readAskingRequest(input: AskingQuestion, session: AskingSession) {
    const request = session.agentState?.requests?.[input.requestId];
    return isAskingOccurrence(input, request) ? request : undefined;
}

function isThisHolder(input: Pick<GivenQuestion, 'scope' | 'to'>, message: SessionQuestionHandoverMessageV1, handler: SessionQuestionHandlerV1 | undefined) {
    const handover = readSessionQuestionHandoverV1(handler);
    if (!handover || handover.localId !== message.localId || handover.discussionId !== message.discussionId
        || handover.byAccountId !== input.scope.accountId) return false;
    return input.to.kind === 'person' ? handler?.kind === 'person' && handler.accountId === input.to.accountId
        : handler?.kind === 'session' && handler.sessionId === input.to.sessionId;
}

const holderUnreadable = { errorCode: 'handover_holder_unreadable' } as const;

async function readQuestionHolder(input: AskingQuestion): Promise<SessionQuestionHandlerV1 | null | undefined> {
    try {
        return await runWithServerRequestAuthorityForServerAccountScope({
            scope: input.scope, activeRequest: async () => { throw new Error('Question handover requires captured Account authority'); },
        }, async authority => {
            const { session } = await readSessionSnapshotForAuthority({ authority, sessionId: input.sessionId,
                includeTurns: false, includeMetadataTupleMutationSnapshot: false });
            if (session.access?.role === 'recipient') return null;
            if (!session.agentState) return undefined;
            return readAskingRequest(input, session)?.currentHandler ?? null;
        });
    } catch {
        return undefined;
    }
}

/** The picking screens and both writes use the same exact, Account-scoped holder read. */
export async function readQuestionHandoverAvailability(input: AskingQuestion): Promise<'yes' | 'no' | 'notKnown'> {
    const holder = await readQuestionHolder(input);
    return holder === undefined ? 'notKnown' : holder === null ? 'no' : 'yes';
}

async function confirmHolder(input: GivenQuestion, message: SessionQuestionHandoverMessageV1): Promise<'current' | 'superseded' | Exclude<Told, string>> {
    const holder = await readQuestionHolder(input);
    if (holder === undefined) return { failure: { errorCode: 'handover_holder_unknown' }, definite: false };
    return isThisHolder(input, message, holder ?? undefined) ? 'current' : 'superseded';
}

async function captureQuestionLifetime(scope: ServerAccountScope): Promise<ServerAccountScopeLifetime | null> {
    const credential = await resolveServerCredentialAccountScope(scope.serverId);
    if (credential.kind !== 'bound' || credential.scope.accountId !== scope.accountId) return null;
    const lifetime = captureServerCredentialAccountScopeLifetime(credential);
    return lifetime.isCurrent() ? lifetime : null;
}

function waitForKeptQuestionChange(input: AskingQuestion, lifetime: ServerAccountScopeLifetime, receiptId: string,
    classify: (session: AskingSession) => 'waiting' | 'accepted' | 'stopped'): Promise<boolean> {
    return new Promise(resolve => {
        let retirement: ReturnType<typeof lifetime.onRetire> | undefined;
        const stop = (accepted: boolean) => { unsubscribe(); retirement?.dispose(); resolve(accepted); };
        const read = (state: StorageState) => {
            if (wasPendingLocalIdDeleted(input.scope, input.sessionId, receiptId)
                || readRetainedSessionAnswerOutcome(state.sessionPending[input.sessionId]?.discarded, receiptId, input.scope, null)) {
                stop(false);
                return;
            }
            const session = selectHomeQualifiedSession(state, input.sessionId, input.scope.serverId, state.sessionLocalStateScope?.serverId);
            if (!session?.agentState) return;
            const result = classify(session);
            if (result !== 'waiting') stop(result === 'accepted');
        };
        const unsubscribe = subscribeRegisteredStorageState(read, { sessions: [input.sessionId], sessionPending: [input.sessionId] });
        retirement = lifetime.onRetire(() => stop(false));
        const initial = readRegisteredStorageState();
        if (initial && lifetime.isCurrent()) read(initial);
    });
}

async function tellWhenAccepted(input: Parameters<typeof giveQuestion>[0], message: SessionQuestionHandoverMessageV1, receiptId: string) {
    const lifetime = await captureQuestionLifetime(input.scope);
    if (!lifetime) return;
    const accepted = await waitForKeptQuestionChange(input, lifetime, receiptId, session => {
        const request = readAskingRequest(input, session);
        if (isThisHolder(input, message, request?.currentHandler)) return 'accepted';
        return request && readSessionQuestionHandoverPredecessorV1(request.currentHandler) === input.replaces ? 'waiting' : 'stopped';
    });
    if (accepted && lifetime.isCurrent()) await tellQuestionHolder(input, message);
}

function readPosted(outcome: DiscussionClientOutcome<unknown> | Readonly<{ kind: 'checking' }>): Told {
    if (outcome.kind === 'succeeded') return 'told';
    if (outcome.kind !== 'failed') return { failure: { errorCode: 'approval_required' }, definite: false };
    return { failure: outcome, definite: outcome.errorCode !== 'outcome_unknown' && outcome.errorCode !== 'canceled' };
}

async function postToHolder(input: GivenQuestion, message: SessionQuestionHandoverMessageV1): Promise<Told> {
    const current = await confirmHolder(input, message);
    if (current !== 'current') return current;
    if (input.to.kind === 'person') {
        if (!message.discussionId) return { failure: { errorCode: 'discussion_not_found' }, definite: true };
        const client = createDiscussionClient({ scope: input.scope, availability: 'available' });
        const participant = { kind: 'account' as const, accountId: input.to.accountId };
        const invited = readPosted(await client.invite({ discussionId: message.discussionId, participant }));
        if (invited !== 'told') return invited;
        const stillCurrent = await confirmHolder(input, message);
        if (stillCurrent !== 'current') return stillCurrent;
        const href = buildSessionQuestionHandoverHref({
            serverId: input.scope.serverId, sessionId: input.sessionId, requestId: input.requestId,
            turnId: input.turnId, requestCreatedAt: input.requestCreatedAt, handoverLocalId: message.localId,
        });
        const link = `${resolveAppUrlProtocol()}//${href}`;
        const content: DiscussionTextMessageContentV1 = { v: 1, parts: [{ t: 'mention', participant }, ...(input.personParts?.(link)
            ?? [{ t: 'text' as const, text: ` ${input.text}\n\n[Answer in the asking Session’s form](${link}).`.normalize('NFC') }])] };
        return readPosted(await client.post({ discussionId: message.discussionId, localId: message.localId, content }));
    }
    const answer = { actionId: 'session.user_action.answer', input: {
        sessionId: input.sessionId, requestId: input.requestId, handoverLocalId: message.localId } };
    const result = await createFrontDoorActionExecute()('session.message.send', {
        sessionId: input.to.sessionId, localId: message.localId, reply: 'none',
        message: [
            input.text,
            'This question is yours to answer; the person who gave it to you can still answer it too. A chat reply does not answer it.',
            'Call the Happier action_execute tool with the arguments below, unchanged, and add answers: [{question: <question id>, values: [<choice id or text>]}] to arguments.input. If you cannot settle it, add disposition: "pass_up" and no answers.',
            JSON.stringify({ tool: 'action_execute', arguments: answer }),
            JSON.stringify({ questions: input.questions.map(question => ({ id: question.answerKey, question: question.question,
                choices: question.options.map(option => ({ id: option.answerValue, label: option.label })) })) }),
        ].join('\n\n'),
    }, { ...actionContext(input.scope), sessionMessageDisplayText: input.text });
    if (!result.ok) return { failure: { errorCode: result.errorCode }, definite: result.errorCode !== 'outcome_unknown' };
    const sent = SessionMessageSendResultV1Schema.safeParse(result.result);
    if (!sent.success || sent.data.status === 'outcomeUnknown') return { failure: { errorCode: 'outcome_unknown' }, definite: false };
    return sent.data.status === 'rejected' ? { failure: { errorCode: sent.data.code }, definite: true } : 'told';
}

/**
 * Posts the same message only while the asking Session names this giving as current.
 */
export async function tellQuestionHolder(input: GivenQuestion, message: SessionQuestionHandoverMessageV1): Promise<QuestionHandoverOutcome> {
    const told = await postToHolder(input, message);
    if (told === 'told') return { state: 'told', message };
    if (told === 'superseded') return { state: 'superseded' };
    if (!told.definite) return { state: 'notConfirmed', message, failure: told.failure };
    return { state: 'returned', failure: told.failure, takeBack: await takeBackQuestion({ ...input, localId: message.localId }) };
}

/**
 * Gives one waiting question to a person, Session or Bot. The giver makes `localId` before the first call and keeps it:
 * calling again with the same input continues the same giving. For a person the giver opens a Discussion that nobody
 * else can read yet; several questions given together name the same `discussion.creationLocalId` and share it.
 */
export async function giveQuestion(input: GivenQuestion & Readonly<{
    localId: string;
    discussion: Readonly<{ creationLocalId: string; title: string }>;
    /** Capture this from readSessionQuestionHandoverPredecessorV1 when choosing a holder, and keep it when retrying. */
    replaces?: string;
}>): Promise<QuestionHandoverOutcome> {
    const holder = await readQuestionHolder(input);
    if (!holder) return { state: 'refused', failure: holderUnreadable };
    const active = readSessionQuestionHandoverV1(holder);
    const predecessor = readSessionQuestionHandoverPredecessorV1(holder);
    let message: SessionQuestionHandoverMessageV1 = { localId: input.localId };
    if (active?.localId === input.localId) {
        if (!isThisHolder(input, active, holder)) return { state: 'refused', failure: { errorCode: 'permission_request_not_found' } };
        // A retry sends the recorded message without creating another Discussion.
        if (active.discussionId) message = { ...message, discussionId: active.discussionId };
    } else if (predecessor !== input.replaces || predecessor === input.localId) {
        return { state: 'refused', failure: { errorCode: !active && predecessor
            ? 'question_handover_taken_back' : 'permission_request_not_found' } };
    }
    if (input.to.kind === 'person' && !message.discussionId) {
        const { accountId } = input.to;
        try {
            const { candidates } = await inspectSessionAccessCandidates({ scope: input.scope,
                sessionId: input.sessionId, subjects: [{ kind: 'account', accountId }], includeRecipientReadAccess: true,
            });
            const candidate = candidates.find(row => row.subject.kind === 'account' && row.subject.accountId === accountId);
            if (candidate?.canReadSession === false || candidate?.canAnswerQuestion === false) {
                return { state: 'refused', failure: { errorCode: 'handover_recipient_ineligible' } };
            }
            if (candidate?.canReadSession !== true || candidate.canAnswerQuestion !== true) {
                return { state: 'refused', failure: { errorCode: 'handover_recipient_access_unknown' } };
            }
        } catch (error) {
            return { state: 'refused', failure: error instanceof SessionAccessApiError
                ? { errorCode: error.code, failureCause: error.failureCause, signInTeamId: error.signInTeamId }
                : { errorCode: 'handover_recipient_access_unknown' } };
        }
        const created = await createDiscussionClient({ scope: input.scope, availability: 'available' }).create({
            creationLocalId: input.discussion.creationLocalId, messageLocalId: `${input.discussion.creationLocalId}:root`,
            title: input.discussion.title, content: { v: 1, parts: [{ t: 'text', text: input.discussion.title.normalize('NFC') }] },
        });
        if (created.kind !== 'succeeded') return { state: 'refused', failure: created.kind === 'failed' ? created : { errorCode: 'approval_required' } };
        message = { ...message, discussionId: created.value.discussion.id };
    }
    const changed = await changeHolder(input, { disposition: 'hand_over', handover: { to: input.to, message },
        ...(input.replaces ? { handoverLocalId: input.replaces } : {}) });
    if (changed !== 'done') {
        if (!('pendingAnswerLocalId' in changed)) return { state: 'refused', failure: changed };
        void tellWhenAccepted(input, message, changed.pendingAnswerLocalId).catch(() => { /* The row can retry. */ });
        return { state: 'waiting', message };
    }
    return tellQuestionHolder(input, message);
}

/** A question that somebody on this device gave to a person, and the thread the two share about it. */
export type OwnGivenQuestion = AskingQuestion & Readonly<{
    to: SessionQuestionHandoverRecipientV1;
    discussionId: string;
    localId: string;
    input: unknown;
}>;

/** Read it before answering: an accepted answer ends the giving. Null when the question isn't with a person. */
export function readOwnGivenQuestion(serverId: string, input: Readonly<{ sessionId: string; requestId: string; turnId?: string; requestCreatedAt?: number }>): OwnGivenQuestion | null {
    const state = readRegisteredStorageState();
    const request = state && selectHomeQualifiedSession(state, input.sessionId, serverId, state.sessionLocalStateScope?.serverId)?.agentState?.requests?.[input.requestId];
    if (request?.createdAt == null || (input.turnId !== undefined && request.turnId !== input.turnId)
        || (input.requestCreatedAt !== undefined && request.createdAt !== input.requestCreatedAt)) return null;
    const to = request.currentHandler;
    const handover = to?.kind === 'person' ? readSessionQuestionHandoverV1(to) : null;
    return handover?.discussionId && to?.kind === 'person' && to.accountId
        ? { scope: { serverId, accountId: handover.byAccountId }, sessionId: input.sessionId, requestId: input.requestId,
            requestCreatedAt: request.createdAt, turnId: request.turnId, to: { kind: to.kind, accountId: to.accountId },
            discussionId: handover.discussionId,
            localId: handover.localId, input: request.arguments }
        : null;
}

/**
 * The giver answered the question themself: the same words go as a reply into the private thread of the two.
 * For a kept answer, only the asking Session can confirm who answered this occurrence.
 */
export async function tellHolderOwnAnswer(given: OwnGivenQuestion, content: DiscussionTextMessageContentV1,
    retained?: Readonly<{ pendingAnswerLocalId: string; described: Readonly<Record<string, string>> }>): Promise<void> {
    const lifetime = await captureQuestionLifetime(given.scope);
    if (!lifetime) return;
    if (retained) {
        const accepted = await waitForKeptQuestionChange(given, lifetime, retained.pendingAnswerLocalId, session => {
            const request = readAskingRequest(given, session);
            if (request) return isThisHolder(given, given, request.currentHandler) ? 'waiting' : 'stopped';

            const completed = session.agentState?.completedRequests?.[given.requestId];
            if (!completed || !isAskingOccurrence(given, completed) || !isThisHolder(given, given, completed.currentHandler)) return 'stopped';
            // A stopped or restarted Agent can still receive a kept answer for a closed question.
            if (completed.status === 'canceled') return 'waiting';
            if (completed.status !== 'approved' || completed.answeredBy?.kind !== 'person'
                || completed.answeredBy.accountId !== given.scope.accountId) return 'stopped';

            const { described } = readCompletedQuestionAnswer(completed);
            return Object.entries(retained.described).every(([key, words]) => (described?.[key] ?? '-') === words)
                ? 'accepted' : 'stopped';
        });
        if (!accepted || !lifetime.isCurrent()) return;
    }
    const client = createDiscussionClient({ scope: given.scope, availability: 'available' });
    const read = await client.read(given.discussionId, { localId: given.localId });
    const asked = read.kind === 'succeeded' ? read.value.messages.find(message => message.localId === given.localId) : undefined;
    if (asked && lifetime.isCurrent()) await client.reply({ discussionId: given.discussionId, localId: `${given.localId}:own-answer`, content,
        replyTarget: { kind: 'message', messageId: asked.id } });
}

/** Whether the holder's message exists. `null` when it can't be read now or the question wasn't given away. */
export async function readQuestionHolderTold(scope: ServerAccountScope, handler: SessionQuestionHandlerV1, signal?: AbortSignal): Promise<boolean | null> {
    const handover = readSessionQuestionHandoverV1(handler);
    if (!handover) return null;
    if (handler.kind === 'person' && handover.discussionId) {
        const read = await createDiscussionClient({ scope, availability: 'available' }).read(handover.discussionId, { localId: handover.localId }, signal);
        return read.kind === 'succeeded' ? read.value.messages.some(message => message.localId === handover.localId) : null;
    }
    if (handler.kind !== 'session') return null;
    try {
        return await runWithServerRequestAuthorityForServerAccountScope({
            scope, signal, activeRequest: async () => { throw new Error('Handover message read requires captured Account authority'); },
        }, async authority => {
            const response = await readSessionMessageByLocalId(authority.request, handler.sessionId, handover.localId, signal);
            const payload = await response.json() as { message?: { localId?: unknown }; error?: unknown } | null;
            if (response.status === 404 && payload?.error === 'Message not found') return false;
            return response.ok && payload?.message?.localId === handover.localId ? true : null;
        });
    } catch {
        return null;
    }
}
