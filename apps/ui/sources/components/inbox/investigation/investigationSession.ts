import { projectSessionSpawnHomeV2, type SessionServerStartSpawnDraftV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SessionMessageReplyMutationResultV1Schema, type SessionMessageReplyProgressV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import type { Message } from '@happier-dev/session-core/messages';
import { readStreamSegmentMetaV1 } from '@happier-dev/session-core/reducer';
import { matchesPendingRequestOccurrence, pendingRequestOccurrenceFacts } from '@happier-dev/session-core/pending';

import { resolveDiscussionMessageAuthorLabel } from '@/components/discussions/discussionTimelineProjection';
import { markSessionPendingAnswer } from '@/activity/source/pendingNavigationRuntime';
import { createAppSessionTranscriptActions } from '@/components/sessions/transcript/source/appSessionTranscriptActions';
import { clearPermissionAnswerUnconfirmedAfterPendingRead, isPermissionAnswerUnconfirmed } from '@/components/tools/shell/permissions/permissionActionFailure';
import { describeRecordedAnswers, isRecord, normalizeAskUserQuestionInput, readRecordedAnswerDetails, readRecordedChoiceValues } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import { buildQuestionFormAnswers } from '@/components/tools/renderers/workflow/questionAnswers';
import { questionSetExclusion } from '@/components/tools/renderers/workflow/questionSet';
import { sendQuestionAnswer, sessionQuestionAnswerKey } from '@/components/tools/renderers/workflow/sendQuestionAnswer';
import type { SessionCollaborationAvailability } from '@/hooks/session/useSessionCollaborationAvailability';
import { createDiscussionClient } from '@/sync/api/discussions/discussionActions';
import { readSessionTranscriptForAction } from '@/sync/api/session/sessionTranscriptActions';
import { readSessionMessageReply } from '@/sync/api/session/sessionMessageReplyApi';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { areServerAccountScopesEqual, readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { readSessionPresentationRequestCompletionDetails } from '@/sync/domains/session/presentation/readSessionPresentationCompletedRequests';
import { readRegisteredStorageState, subscribeRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
import type { Session } from '@/sync/domains/state/storageTypes';
import { isSessionStoppedOrArchived } from '@/sync/domains/session/control/sessionStopHold';
import { readSessionListRowForServerId, resolveSessionListHomeSubscriptionKeys } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { withRequestsHeldByAwayMachine } from '@/sync/domains/session/pending/listPendingSessionRequests';
import { readRetainedSessionAnswerOutcome, readWaitingSessionAnswerMessage } from '@/sync/engine/pending/readWaitingSessionAnswer';
import { serverFetch } from '@/sync/http/client';
import { sync } from '@/sync/sync';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import {
    buildManualSessionCreationKey, executeManualSessionSpawnNewAction, readCommittedSessionSpawnNewActionResult,
    type SessionSpawnNewActionObservation,
} from '@/sync/ops/actions/sessionSpawnNewAction';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { isSessionRetiredForServer } from '@/sync/store/domains/sessions';
import { readSessionSnapshotForAuthority, SessionSnapshotReadError } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';
import { t } from '@/text';
import { listPendingUserActionRequests, readSessionNameOnceRead } from '@/utils/sessions/sessionUtils';
import { registerInboxInvestigation } from './inboxInvestigationMembership';
import { readInvestigationAnswer } from './investigationAnswer';
import { createInvestigation, investigationPrompt, readInvestigationSources, type InvestigationCheck,
    type InvestigationDelivery, type InvestigationReturn, type InvestigationSource } from './investigation';

/** Confirm a preview using one stable attempt ID from the ordinary Session launch owner. */
export async function startInvestigation(input: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    sources: readonly InvestigationSource[];
    launch: SessionServerStartSpawnDraftV1;
    userAttemptId: string;
    machineHomeDir: string;
    observation?: SessionSpawnNewActionObservation;
}>) {
    const { lifetime, sources, launch, userAttemptId } = input;
    const { scope } = lifetime;
    const text = investigationPrompt(t('investigation.question', { count: sources.length }), sources);
    const isSameHome = (serverId: string) => areServerProfileIdentifiersEquivalent(serverId, scope.serverId);
    if (!lifetime.isCurrent() || !readInvestigationSources(text)
        || !isSameHome(launch.executionTarget.serverId)) return { kind: 'unavailable' } as const;

    const executionTarget = { ...launch.executionTarget, serverId: scope.serverId };
    const readOnly = 'read-only' as const;
    const draft = projectSessionSpawnHomeV2({
        ...launch,
        permissionMode: readOnly,
        ...(launch.configuration ? { configuration: { ...launch.configuration,
            permissionIntent: { ...launch.configuration.permissionIntent, value: readOnly },
        } } : {}),
    }, executionTarget, isSameHome);
    const itemKeys = sources.map(source => source.itemKey ?? source.id);
    const state = readRegisteredStorageState();
    const machine = state && resolveServerScopedMachine(state, scope.serverId, executionTarget.machineId);
    const observation: SessionSpawnNewActionObservation = {
        ...input.observation,
        operationProtocolCapabilities: input.observation?.operationProtocolCapabilities ?? machine?.operationProtocolCapabilities,
        onCommitted: async receipt => {
            if (lifetime.isCurrent()) registerInboxInvestigation(scope, receipt.sessionId, itemKeys);
            await input.observation?.onCommitted?.(receipt);
        },
    };
    const outcome = await executeManualSessionSpawnNewAction({
        ...draft,
        creationKey: buildManualSessionCreationKey(userAttemptId),
        initialInput: { text },
    }, { surface: 'ui', serverId: scope.serverId, expectedAccountId: scope.accountId, actionRequestId: userAttemptId },
    {
        scope, machineHomeDir: input.machineHomeDir, userAttemptId, sourceAccountLifetime: lifetime,
        observation,
    });
    const committed = outcome.status === 'executed' ? readCommittedSessionSpawnNewActionResult(outcome.action) : null;
    if (committed && lifetime.isCurrent()) registerInboxInvestigation(scope, committed.sessionId, itemKeys);
    return { kind: 'launch', outcome } as const;
}

function refused(cause: unknown): InvestigationDelivery {
    return { status: 'refused', cause };
}

type QuestionSource = Extract<InvestigationReturn, { kind: 'question' }>;
/** The question as its Session still asks it. A computer that is away took nothing back. */
function findAskedQuestion(session: Session, source: QuestionSource) {
    const occurrence = { sessionId: source.sessionId, requestId: source.requestId, ...source.facts };
    return listPendingUserActionRequests(withRequestsHeldByAwayMachine(session, !isSessionStoppedOrArchived(session)))
        .find(candidate => matchesPendingRequestOccurrence(occurrence, { sessionId: source.sessionId, requestId: candidate.id,
            ...pendingRequestOccurrenceFacts(candidate) }));
}

const readCompletion = (session: Parameters<typeof readSessionPresentationRequestCompletionDetails>[0], source: QuestionSource) =>
    readSessionPresentationRequestCompletionDetails(session, { sessionId: source.sessionId, requestId: source.requestId, ...source.facts });

/** Whether this App already shows that nobody waits for the answer. Its list row can know that before the Session's details are here. */
function isQuestionSettledHere(state: NonNullable<ReturnType<typeof readRegisteredStorageState>>, serverId: string, source: QuestionSource): boolean {
    if (isSessionRetiredForServer(state.deletedSessionIds, source.sessionId, serverId)) return true;
    const stored = state.sessions[source.sessionId];
    const session = stored && areServerProfileIdentifiersEquivalent(stored.serverId ?? serverId, serverId) ? stored : null;
    const row = readSessionListRowForServerId(state.sessionListRowsByServerId, serverId, source.sessionId);
    if (session?.agentState && (!row || session.agentStateVersion >= row.agentStateVersion)) return !findAskedQuestion(session, source);
    return row?.hasPendingUserActionRequests === false;
}

const goneMessage = { status: 'gone', cause: 'released' } as const;
const withdrawnQuestion = { status: 'gone', cause: 'withdrawn' } as const;
const closedQuestion = { status: 'gone', cause: 'replaced' } as const;
/** No longer asked: its Session took it back, no longer names it, or was deleted. Null while the Session's own list couldn't be read. */
function goneQuestion({ session, completion }: Readonly<{ session: Pick<Session, 'agentState'> | null; completion: unknown }>) {
    if (completion) return withdrawnQuestion;
    return !session || session.agentState ? closedQuestion : null;
}

function createReturns(lifetime: ServerAccountScopeLifetime, availability: SessionCollaborationAvailability) {
    const { scope } = lifetime;
    const context = { surface: 'ui' as const, serverId: scope.serverId, expectedAccountId: scope.accountId };
    const discussion = createDiscussionClient({ scope, availability });
    const execute = createFrontDoorActionExecute();
    const reviewedAudiences = new Map<string, string>();
    const retainedAnswers = new Map<string, string>();
    const waitingAddressedReplies = new Set<string>();

    const readSession = (sessionId: string) =>
        runWithServerRequestAuthorityForServerAccountScope({ scope, activeRequest: serverFetch }, async authority => {
            const { session } = await readSessionSnapshotForAuthority({ authority, sessionId,
                isCurrent: lifetime.isCurrent, includeTurns: false, claimUnopenedStepSession: false, includeMetadataTupleMutationSnapshot: false });
            return session;
        });
    const readQuestion = async (source: QuestionSource) => {
        const session = await readSession(source.sessionId).catch((error: unknown) => {
            if (error instanceof SessionSnapshotReadError && error.errorCode === 'not_found') return null;
            throw error;
        });
        if (!session) return { session, request: undefined, completion: undefined };
        const request = findAskedQuestion({ ...session, presence: session.presence ?? 0 }, source);
        return { session, request, completion: readCompletion(session, source) };
    };
    /** An answer that was kept for this question and hasn't reached its computer yet. Its receipt is looked for under the same id. */
    const readWaitingAnswer = (source: QuestionSource, request: Parameters<typeof readWaitingSessionAnswerMessage>[1]) => {
        const waiting = readWaitingSessionAnswerMessage(readRegisteredStorageState()?.sessionPending[source.sessionId]?.messages, request, scope);
        if (waiting?.localId) retainedAnswers.set(source.id, waiting.localId);
        return waiting;
    };
    /** What became of the kept answer: applied, why it was refused, or null while it still waits. */
    const readReceipt = (source: QuestionSource, completion: ReturnType<typeof readCompletion> | undefined) =>
        readRetainedSessionAnswerOutcome(readRegisteredStorageState()?.sessionPending[source.sessionId]?.discarded,
            retainedAnswers.get(source.id), scope, completion?.status ?? null);
    const readAddressed = (source: Extract<InvestigationReturn, { kind: 'addressed' }>) =>
        readSessionMessageReply({ scope, sessionId: source.sessionId, localId: source.requestLocalId, isCurrent: lifetime.isCurrent });
    const readDiscussionPost = (source: Extract<InvestigationReturn, { kind: 'discussion' }>) =>
        discussion.read(source.discussionId, { localId: source.postLocalId });

    const questionAnswer = (completion: NonNullable<Awaited<ReturnType<typeof readQuestion>>['completion']>) => {
        const details = readRecordedAnswerDetails(completion);
        const questions = normalizeAskUserQuestionInput(completion.question)?.questions.filter(question =>
            readRecordedChoiceValues(question, completion).length > 0 || details?.[question.answerKey] !== undefined);
        const answers = isRecord(completion.answers) ? completion.answers : {};
        const words = questions && describeRecordedAnswers(questions, { ...completion, answers });
        const answer = words && Object.values(words).join('\n');
        return { status: 'alreadyAnswered' as const, ...(completion.at !== undefined ? { at: completion.at } : {}),
            ...(answer ? { answer } : {}) };
    };
    const addressedAnswer = async (outcome: Extract<NonNullable<SessionMessageReplyProgressV1['outcome']>, { kind: 'answer' }>)
        : Promise<Extract<InvestigationDelivery, { status: 'alreadyAnswered' }>> => {
        const answer = { status: 'alreadyAnswered' as const };
        let target: { sessionId: string; messageId: string };
        if ('result' in outcome) {
            target = outcome.result;
        } else {
            const ref = outcome.publicationRef;
            if (ref.kind === 'discussion') {
                if (!areServerProfileIdentifiersEquivalent(ref.discussion.serverId, scope.serverId)) return answer;
                const publication = await discussion.read(ref.discussion.discussionId, { messageId: ref.messageId });
                const message = publication.kind === 'succeeded' ? publication.value.messages.find(entry => entry.id === ref.messageId) : undefined;
                if (!message) return answer;
                const parts = message.content && 'parts' in message.content ? message.content.parts : [];
                const text = parts.flatMap(part => part.t === 'text' ? [part.text] : []).join('\n');
                return { ...answer, at: message.createdAt, ...(text ? { answer: text } : {}) };
            }
            if (!areServerProfileIdentifiersEquivalent(ref.session.serverId, scope.serverId)) return answer;
            target = { sessionId: ref.session.sessionId, messageId: ref.messageId };
        }
        const result = await readSessionTranscriptForAction(target, scope, { passive: true });
        const message = result.ok ? result.items[0] : undefined;
        return message ? { ...answer, at: message.createdAt, ...(message.text ? { answer: message.text } : {}) } : answer;
    };
    const findOwnDiscussionPost = async (source: Extract<InvestigationReturn, { kind: 'discussion' }>) => {
        const read = await readDiscussionPost(source);
        return read.kind === 'succeeded'
            ? { post: read.value.messages.find(entry => entry.localId === source.postLocalId && entry.authorAccountId === scope.accountId
                && entry.replyTarget?.kind === 'message' && entry.replyTarget.messageId === source.messageId) }
            : null;
    };

    return {
        readReceipt,
        async readOpening(source: InvestigationReturn): Promise<{ source: InvestigationReturn; outcome: InvestigationCheck }> {
            if (source.kind === 'question') {
                const current = await readQuestion(source);
                const name = current.session ? readSessionNameOnceRead(current.session, scope.serverId) : source.name;
                const { completion, request } = current;
                // Opened anew, the App may not have read what waits in this Session's queue. Sending checks it once more.
                const queueKnown = request && !completion && await sync.fetchPendingMessages(source.sessionId, undefined, undefined,
                    { reason: 'session_open', accountLifetime: lifetime }).then(() => {
                    // Only a read that brought the whole queue leaves its snapshot; a refused one keeps just what was known here.
                    const snapshot = readRegisteredStorageState()?.sessionPending[source.sessionId]?.mainSnapshot;
                    return snapshot !== undefined && areServerAccountScopesEqual(snapshot.scope, scope);
                }, () => false);
                const outcome = completion?.status === 'approved' || completion?.status === 'denied'
                    ? questionAnswer(completion)
                    : request && !questionSetExclusion(request) && !completion
                        ? { status: readWaitingAnswer(source, request) ? 'waiting' : queueKnown ? 'ready' : 'unconfirmed' } as const
                        : goneQuestion(current) ?? { status: 'unconfirmed' } as const;
                return { source: { ...source, name }, outcome };
            }
            if (source.kind === 'addressed') {
                const result = await readAddressed(source);
                if (result.status !== 'available') return { source, outcome: { status: 'unconfirmed' } };
                const { progress } = result;
                const recipient = progress.sourceSession?.sourceSessionId ?? progress.humanOrigin?.sessionId;
                const [name, outcome] = await Promise.all([
                    recipient ? readSession(recipient).then(session => readSessionNameOnceRead(session, scope.serverId), () => recipient)
                        : source.sessionId,
                    progress.disposition === 'return_pending' ? { status: 'waiting' } as const
                        : progress.outcome?.kind === 'answer' ? addressedAnswer(progress.outcome)
                        : progress.outcome || progress.disposition === 'released' ? goneMessage : { status: 'ready' } as const,
                ]);
                return { source: { ...source, name, recipient: name }, outcome };
            }
            const [written, origin] = await Promise.all([
                findOwnDiscussionPost(source),
                discussion.read(source.discussionId, { messageId: source.messageId }),
            ]);
            const message = origin.kind === 'succeeded' ? origin.value.messages.find(entry => entry.id === source.messageId) : undefined;
            return { source: { ...source, name: message ? resolveDiscussionMessageAuthorLabel(message) : source.discussionId },
                outcome: written?.post ? { status: 'sent', at: written.post.createdAt } : { status: message && written ? 'ready' : 'unconfirmed' } };
        },
        async reviewDiscussion(source: Extract<InvestigationReturn, { kind: 'discussion' }>, signal?: AbortSignal) {
            if (!lifetime.isCurrent()) return null;
            reviewedAudiences.delete(source.id);
            const outcome = await discussion.participants(source.discussionId, signal, true);
            if (!lifetime.isCurrent() || signal?.aborted) return null;
            const preview = outcome.kind === 'succeeded' ? outcome.value.audiencePreview : undefined;
            if (preview?.reviewedAudience) reviewedAudiences.set(source.id, preview.reviewedAudience);
            return outcome;
        },
        async deliver(source: InvestigationReturn, text: string): Promise<InvestigationDelivery> {
            if (!lifetime.isCurrent()) return refused('not_authenticated');
            if (source.kind === 'question') {
                let current: Awaited<ReturnType<typeof readQuestion>>;
                try { current = await readQuestion(source); } catch (cause) { return refused(cause); }
                if (!lifetime.isCurrent()) return refused('not_authenticated');
                if (current.completion?.status === 'approved' || current.completion?.status === 'denied') return questionAnswer(current.completion);
                const { request } = current;
                const question = request && !questionSetExclusion(request) ? normalizeAskUserQuestionInput(request.arguments) : null;
                if (current.completion || !request || !question) return goneQuestion(current) ?? refused('permission_request_not_found');
                const answer = readInvestigationAnswer(question.questions, text);
                if ('refusal' in answer) return refused(answer.refusal);
                const address = { serverId: scope.serverId, sessionId: source.sessionId };
                const requestKey = sessionQuestionAnswerKey(address, scope.accountId, request);
                if (isPermissionAnswerUnconfirmed(requestKey)) return { status: 'unconfirmed' };
                const waiting = readWaitingAnswer(source, request);
                if (waiting) {
                    if (waiting.localId) retainedAnswers.set(source.id, waiting.localId);
                    return { status: 'waiting' };
                }
                const actions = createAppSessionTranscriptActions(source.sessionId, scope.serverId, { expectedAccountId: scope.accountId,
                    onRetainedAnswer: localId => { retainedAnswers.set(source.id, localId); } });
                let cause: unknown;
                const outcome = await sendQuestionAnswer({ answer: actions.answerUserAction, request,
                    payload: buildQuestionFormAnswers(question.questions, answer.form), requestKey,
                    reportFailure: error => { cause = error; },
                    onAccepted: () => {
                        if (lifetime.isCurrent()) markSessionPendingAnswer(address, source.requestId,
                            { ...source.facts, accountId: scope.accountId });
                    },
                });
                if (outcome === 'sent') return { status: 'sent', at: Date.now() };
                if (outcome === 'waiting' || outcome === 'unconfirmed') return { status: outcome };
                if (outcome === 'replaced') {
                    // A concurrent answer can win after we prepared the form. Ask the same owner which occurred.
                    try {
                        const after = await readQuestion(source);
                        if (after.completion?.status === 'approved' || after.completion?.status === 'denied') return questionAnswer(after.completion);
                        const gone = goneQuestion(after);
                        if (gone) return gone;
                    } catch { /* Preserve the original typed refusal. */ }
                }
                return refused(cause ?? outcome);
            }
            if (source.kind === 'addressed') {
                const before = await readAddressed(source);
                if (!lifetime.isCurrent()) return refused('not_authenticated');
                if (before.status !== 'available') return refused(before);
                if (before.progress.disposition === 'return_pending') return { status: 'waiting' };
                if (before.progress.outcome?.kind === 'answer') return addressedAnswer(before.progress.outcome);
                if (before.progress.outcome || before.progress.disposition === 'released') return goneMessage;
                const result = await execute('session.message.reply', {
                    sessionId: source.sessionId, requestLocalId: source.requestLocalId, reply: { kind: 'answer', message: text },
                }, context);
                if (!result.ok) return isActionOutcomeUnknownErrorCodeV1(result.errorCode) ? { status: 'unconfirmed' } : refused(result);
                const reply = SessionMessageReplyMutationResultV1Schema.safeParse(result.result);
                if (!reply.success) return { status: 'unconfirmed' };
                if (reply.data.ok) {
                    if (reply.data.progress.disposition !== 'return_pending') return { status: 'sent', at: Date.now() };
                    waitingAddressedReplies.add(source.id);
                    return { status: 'waiting' };
                }
                if (reply.data.error === 'conflict') {
                    const after = await readAddressed(source);
                    if (after.status === 'available' && after.progress.outcome?.kind === 'answer') {
                        return after.progress.disposition === 'return_pending' ? { status: 'waiting' } : addressedAnswer(after.progress.outcome);
                    }
                }
                return refused(reply.data);
            }
            const reviewedAudience = reviewedAudiences.get(source.id);
            if (!reviewedAudience) return refused('discussion_audience_unreviewed');
            const written = await discussion.post({ discussionId: source.discussionId, localId: source.postLocalId,
                replyTarget: { kind: 'message', messageId: source.messageId }, reviewedAudience,
                content: { v: 1, parts: [{ t: 'text', text }] } });
            if (written.kind === 'failed' && written.errorCode === 'discussion_audience_changed') reviewedAudiences.delete(source.id);
            if (written.kind === 'succeeded') return { status: 'sent', at: written.value.message.createdAt };
            if (written.kind === 'approval_request_created') return { status: 'waiting' };
            return isActionOutcomeUnknownErrorCodeV1(written.errorCode) ? { status: 'unconfirmed' } : refused(written);
        },
        async check(source: InvestigationReturn, priorStatus: 'waiting' | 'unconfirmed'): Promise<InvestigationCheck> {
            if (source.kind === 'question') {
                const current = await readQuestion(source);
                if (!current.session) return closedQuestion;
                if (priorStatus === 'waiting') {
                    const settled = readReceipt(source, current.completion);
                    if (settled === 'applied') return { status: 'sent', at: current.completion?.at ?? Date.now() };
                    return settled ? refused(settled) : { status: 'waiting' };
                }
                if (current.completion?.status === 'approved' || current.completion?.status === 'denied') return questionAnswer(current.completion);
                if (current.completion?.status === 'canceled') return withdrawnQuestion;
                if (!current.request || !lifetime.isCurrent()) return { status: 'unconfirmed' };
                const address = { serverId: scope.serverId, sessionId: source.sessionId };
                clearPermissionAnswerUnconfirmedAfterPendingRead(sessionQuestionAnswerKey(address, scope.accountId, current.request));
                return { status: 'ready' };
            }
            if (source.kind === 'addressed') {
                const result = await readAddressed(source);
                if (result.status !== 'available') return { status: priorStatus };
                if (result.progress.disposition === 'return_pending') return { status: 'waiting' };
                if (result.progress.outcome?.kind === 'answer') {
                    const resolved = await addressedAnswer(result.progress.outcome);
                    return result.progress.disposition === 'returned' && waitingAddressedReplies.delete(source.id)
                        ? { status: 'sent', at: resolved.at ?? Date.now() } : resolved;
                }
                if (result.progress.outcome || result.progress.disposition === 'released') return goneMessage;
                return { status: 'unconfirmed' };
            }
            const own = await findOwnDiscussionPost(source);
            if (own?.post) return { status: 'sent', at: own.post.createdAt };
            return { status: priorStatus };
        },
    };
}

function bindInvestigation(sources: readonly InvestigationSource[], lifetime: ServerAccountScopeLifetime, availability: SessionCollaborationAvailability) {
    const returns = createReturns(lifetime, availability);
    const namedSources = sources.map(source => {
        if (source.kind === 'addressed') return { ...source, name: source.sessionId, recipient: source.sessionId };
        if (source.kind === 'discussion') return { ...source, name: source.discussionId };
        return source;
    });
    const review = createInvestigation(namedSources, returns.deliver, returns.check, lifetime.isCurrent, returns.readOpening);
    const observed = new Set<string>();
    const { serverId } = lifetime.scope;
    const questions = sources.flatMap((source, index) => source.kind === 'question' ? [{ source, position: index + 1 }] : []);
    const sessionIds = [...new Set(questions.map(({ source }) => source.sessionId))];
    const settledHere = new Set<number>();
    const readSettled = (state: ReturnType<typeof readRegisteredStorageState>) => {
        if (!state || !lifetime.isCurrent()) return;
        for (const { source, position } of questions) {
            const status = review.compare(position)?.status;
            const session = state.sessions[source.sessionId];
            if (status === 'waiting' && returns.readReceipt(source, session && areServerProfileIdentifiersEquivalent(session.serverId ?? serverId, serverId)
                ? readCompletion(session, source) : undefined)) {
                void review.checkAgain(position);
                continue;
            }
            if (!isQuestionSettledHere(state, serverId, source)) settledHere.delete(position);
            else if (!settledHere.has(position) && (status === 'ready' || status === 'refused' || status === 'waiting')) {
                settledHere.add(position);
                void (status === 'waiting' ? review.checkAgain(position) : review.readSettled(position));
            }
        }
    };
    let open = 0;
    let stopWatching = () => {};
    return {
        ...review,
        /** While somebody looks, a question settled elsewhere is read again, and so is one whose kept answer has its receipt. */
        subscribe(listener: () => void) {
            const close = review.subscribe(listener);
            if (open++ === 0 && questions.length > 0) {
                stopWatching = subscribeRegisteredStorageState(readSettled, { sessions: sessionIds, sessionPending: sessionIds, deletedSessionIds: sessionIds,
                    sessionListRowsByServerId: resolveSessionListHomeSubscriptionKeys(serverId) });
                readSettled(readRegisteredStorageState());
            }
            let closed = false;
            return () => {
                close();
                if (closed) return;
                closed = true;
                if (--open === 0) stopWatching();
            };
        },
        updateTranscript(messages: readonly Message[]) {
            for (const message of messages) {
                if (message.kind !== 'agent-text' || message.seq === undefined || message.isThinking || message.peer || observed.has(message.id)) continue;
                const segment = readStreamSegmentMetaV1(message.meta)?.segmentState;
                if (segment === 'streaming') continue;
                observed.add(message.id);
                if (segment !== 'interrupted') review.applyFinding(message.text, message.seq);
            }
        },
        reviewDiscussion(position: number, signal?: AbortSignal) {
            const source = review.compare(position)?.source;
            return source?.kind === 'discussion' ? returns.reviewDiscussion(source, signal) : Promise.resolve(null);
        },
    };
}

const investigations = new WeakMap<ServerAccountScopeLifetime, Map<string, ReturnType<typeof bindInvestigation>>>();

/** Read the beginning from Home independently of the currently loaded transcript. `onMissing`: the Home has no such Session. */
export async function readInvestigationFirstUserMessage(input: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    sessionId: string;
    signal?: AbortSignal;
    onMissing?: () => void;
}>): Promise<Extract<Message, { kind: 'user-text' }> | null> {
    const { lifetime, sessionId, signal } = input;
    if (!lifetime.isCurrent() || signal?.aborted) return null;
    const result = await readSessionTranscriptForAction({ sessionId, direction: 'after', limit: 1, signal }, lifetime.scope,
        { includeLocalIds: true, includeAccountActor: true, passive: true, storedRole: 'user' });
    if (!lifetime.isCurrent() || signal?.aborted) return null;
    if (!result.ok && result.errorCode === 'not_found') input.onMissing?.();
    if (!result.ok || result.items.length !== 1) return null;
    const first = result.items[0];
    if (!first || first.storedMessageRole !== 'user' || first.kind !== 'user_message' || typeof first.text !== 'string') return null;
    return { kind: 'user-text', id: first.id, seq: first.seq, localId: first.localId ?? null,
        createdAt: first.createdAt, text: first.text, accountActor: first.accountActor };
}

/**
 * The caller supplies the first committed user message from ordered Session history.
 * Cold opening reconstructs proposals from history. This entry point only reads.
 */
export function openInvestigation(input: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    sessionId: string;
    firstUserMessage: Extract<Message, { kind: 'user-text' }>;
    availability: SessionCollaborationAvailability;
}>) {
    const lifetime = readServerAccountScopeOwnerLifetime(input.lifetime);
    const { accountActor, seq } = input.firstUserMessage;
    if (!input.lifetime.isCurrent() || !lifetime.isCurrent() || seq === undefined
        || accountActor?.accountId !== lifetime.scope.accountId
        || !areServerProfileIdentifiersEquivalent(accountActor.serverId, lifetime.scope.serverId)) return null;
    const sources = readInvestigationSources(input.firstUserMessage.text);
    if (!sources) return null;
    let retained = investigations.get(lifetime);
    if (!retained) {
        retained = new Map();
        investigations.set(lifetime, retained);
        lifetime.onRetire(() => investigations.delete(lifetime));
    }
    const existing = retained.get(input.sessionId);
    if (existing) return existing;
    const opened = bindInvestigation(sources, lifetime, input.availability);
    retained.set(input.sessionId, opened);
    return opened;
}
