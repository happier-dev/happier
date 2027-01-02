import '../../../../ui/sources/dev/vitestSetup';
import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1, createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { projectSettledSessionInputMeta, readSessionInputRequest, settleSessionInputRequest } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { readMessageDisplayText } from '@happier-dev/session-core/messages';
import { normalizeRawMessages } from '@happier-dev/session-core/raw';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';

import type { StoredCredentials } from '@/persistence';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { encryptSessionPayload, openSessionStoredContent } from '@/session/transport/encryption/sessionStoredContentCodec';
import { createSessionNotificationContextFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { resolvePendingMessageContentPresentation } from '../../../../ui/sources/components/sessions/pending/pendingMessageVisualState';
import { pendingMessageAsUserText } from '../../../../ui/sources/components/sessions/pending/pendingMessageUserText';
import { prepareUserTextMessageBody } from '../../../../ui/sources/components/sessions/transcript/messageDisplayText';
import { serializeTranscript } from '../../../../ui/sources/sync/api/session/serializeTranscript';
import { resolveForkFromMessageSemantics } from '../../../../ui/sources/sync/domains/sessionFork/forkFromMessageSemantics';
import { storage } from '../../../../ui/sources/sync/domains/state/storage';
import { fetchAndApplyPendingMessagesV2 } from '../../../../ui/sources/sync/engine/pending/pendingQueueV2';
import type { AgentState, UserMessage } from '@/api/types';
import type { SessionProviderInputConsumer } from '@/api/session/sessionClientPort';
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { registerPermissionModeMessageQueueBinding } from '@/agent/runtime/permissions/bindModeQueue';
import { combinePermissionModeQueuedPrompts, type PermissionModeQueuedPrompt, type PermissionModeQueuedPromptMode } from '@/agent/runtime/permissions/queuedPrompt';
import { AgentStateRequestStore } from './agentStateRequestStore';
import { deliverRunToolAnswer, registerSessionQuestionAnswerDelivery } from './sessionQuestionAnswerDelivery';
import { buildRunScopedExecutionPermissionRequestId } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { BasePermissionHandler } from './BasePermissionHandler';
import { ServerBoundPermissionRpcHandlerManager } from './testkit/serverBoundPermissionRpcHandlerManager';
import { AgentStateSchema } from '@happier-dev/session-core/state';
import { SessionStoredMessageContentSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { readPendingLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import { listPendingRequests } from '@happier-dev/session-core/pending';
import { buildSessionUserActionDispositionRpcParamsV1 } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { deriveActivitySummaryFromAgentState } from '@/api/session/deriveActivitySummaryFromAgentState';
import { applyAgentStateRequestSettlement, buildAgentStateRequestSettlement } from '@/api/session/agentStateRequestSettlement';
import { getActionSpec } from '@happier-dev/protocol/actions';
import { SESSION_USER_ACTION_ANSWER_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

type Delivery = Parameters<typeof registerSessionQuestionAnswerDelivery>[0];
type Admission = Parameters<NonNullable<Delivery['machineAdmissionTransport']>>[0];
type Dispatch = Parameters<Parameters<Delivery['store']['registerResponseTargetHandler']>[1]>[0];

const sessionId = 'c'.repeat(25);
const secret = new Uint8Array(32).fill(7);
const question = { title: 'Failing test', questions: [
    { id: 'plan', question: 'How should I go on?', selection: 'single', required: true, allowCustom: true, allowNote: true,
        options: [{ id: 'keep', label: 'Leave total() as it is' }, { id: 'fix', label: 'Fix total() too' }] },
    { id: 'checks', question: 'What should I run?', selection: 'multiple', required: false, allowCustom: true,
        options: [{ id: 'unit', label: 'Unit tests' }, { id: 'lint', label: 'Lint' }] },
] };
const context = { mode: 'wait', lasting: false } as const;

async function enqueueOpenedQuestionResponse(params: {
    message: Pick<UserMessage, 'content' | 'meta'>;
    localId: string;
    sessionId: string;
    state?: AgentState;
}) {
    const { message, localId, sessionId, state } = params;
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(() => 'mode', {
        batcher: combinePermissionModeQueuedPrompts,
    });
    let consume: SessionProviderInputConsumer | undefined;
    registerPermissionModeMessageQueueBinding({
        session: {
            sessionId, onUserMessage: handler => { consume = handler; }, updateMetadata() {},
            getAgentStateSnapshot: () => state ?? { requests: {}, completedRequests: {} },
        },
        queue, getCurrentPermissionMode: () => 'default', setCurrentPermissionMode() {},
    });
    const request = readSessionInputRequest(message.meta, 'stored')!;
    const inputAdmissionReceipt = { v: 1, issuer: 'authenticatedMachine' } as const;
    const authority = settleSessionInputRequest({ request, currentSessionPermissionCeiling: 'default', inputAdmissionReceipt });
    const meta = projectSettledSessionInputMeta({ meta: message.meta, request, authority, inputAdmissionReceipt });
    if (!consume) throw new Error('The host did not register its input consumer');
    consume({ role: 'user', localId, content: message.content, pendingRequestedAction: { v: 1, kind: 'enqueue' },
        inputAdmissionReceipt, meta });
    const ordinary = 'ordinary-input';
    consume({ role: 'user', localId: ordinary, content: { type: 'text', text: 'Start a separate task' } });
    return (await queue.waitForMessagesAndGetAsString())?.message;
}

afterEach(() => vi.restoreAllMocks());

/** Answers the question through the real delivery; only Home's HTTP reads and the Machine's admission call are fixtures. */
function setupAnswerTransport(mode: 'plain' | 'e2ee', readPending?: () => ReadonlyArray<Pick<Admission, 'localId' | 'content'>>) {
    const credentials: StoredCredentials = { token: 'token', encryption: mode === 'plain' ? null : { type: 'legacy', secret } };
    const snapshot = mode === 'plain' ? null
        : createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: { type: 'legacy', secret } });
    const metadata = createTestMetadata({ path: '/repo', machineId: 'machine-a' });
    const envelopes = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }),
        credentials, accountEncryptionMode: mode, metadata, agentState: null,
        ...(mode === 'plain' ? { storedContentMode: 'plain' } : { storedContentMode: 'e2ee', encryptionKey: secret, encryptionVariant: 'legacy' }) });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        if (readPending && url.endsWith(`/v2/sessions/${sessionId}/pending`)) return { status: 200, data: { pending: readPending() } };
        if (url.endsWith('/delivery-mutes')) return { status: 200, data: { scopes: [] } };
        if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode, version: 1, signingKeyFingerprint: null,
            contentKeyFingerprint: snapshot ? convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(snapshot.contentPublicKeyFingerprint) : null,
            updatedAt: 1, recipientEnvelopeReadiness: mode === 'plain' ? { status: 'unavailable', reason: 'plain_account' } : { status: 'available' } } };
        if (url.includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: createSessionRecordFixture({
            ...createSessionNotificationContextFixture(sessionId), encryptionMode: mode, active: true, metadataLayoutVersion: 1, metadata: envelopes.sharedMetadata.ciphertext,
            ownerMetadata: envelopes.ownerMetadata, machineId: 'machine-a', dataEncryptionKey: null, metadataVersion: 4 }) } };
        throw new Error(`Unexpected Home read: ${url}`);
    });
    const crypto = mode === 'plain' ? { mode, ctx: null } as const
        : { mode, ctx: { encryptionKey: secret, encryptionVariant: 'legacy' } } as const;
    const open = (content: unknown) => openSessionStoredContent({ ...crypto, content: content as never }) as
        { role: 'user'; content: { type: 'text'; text: string }; meta: Record<string, unknown> };
    return { credentials, open, crypto };
}

async function deliverAnswer(mode: 'plain' | 'e2ee', requestId: string,
    answered: Readonly<{ answers: Record<string, string[]>; answerDetails?: Record<string, { freeText?: string; note?: string }> }>,
    workflowAnswer?: Readonly<{ v: 2; kind: 'workflow_invocation'; runId: string; invocationRecordId: string }>) {
    const { credentials, open, crypto } = setupAnswerTransport(mode);
    let answer: ((dispatch: Dispatch) => Promise<boolean>) | undefined;
    const admitted: Parameters<NonNullable<Delivery['machineAdmissionTransport']>>[0][] = [];
    registerSessionQuestionAnswerDelivery({
        store: { registerResponseTargetHandler: (_kind, handler) => { answer = async dispatch => await handler(dispatch); return () => {}; } },
        sessionId, serverUrl: 'https://home.test', readCredentials: async () => credentials, readAdmittedCause: async () => undefined,
        machineAdmissionTransport: async request => { admitted.push(request); return { status: 'accepted', localId: request.localId }; },
        signal: new AbortController().signal,
    });
    await expect(answer!({ requestId, responseTarget: { kind: 'session_question_answer', sessionId },
        completedRequest: { tool: 'AskUserQuestion', kind: 'user_action', arguments: question, questionV1: context, status: 'approved', turnId: 'turn-answered', createdAt: 123,
            structuredAnswersV1: answered.answers, answerDetails: answered.answerDetails,
            ...(workflowAnswer ? { answeredBy: { kind: 'automation' }, answeredByWorkflow: workflowAnswer }
                : { answeredBy: { kind: 'person', accountId: 'ana' } }),
        } } as unknown as Dispatch)).resolves.toBe(true);
    const request = admitted[0]!;
    return { request, open, crypto };
}

it.each([
    { title: 'the owner', answeredBy: { kind: 'person' as const, accountId: 'owner-account' } },
    { title: 'a guest', answeredBy: { kind: 'person' as const, accountId: 'guest-account' } },
    { title: 'an automation', answeredBy: { kind: 'automation' as const, accountId: 'automation-account' } },
    { title: 'another Session', answeredBy: { kind: 'session' as const, sessionId: 'answering-session' } },
])('attributes a native Run answer from $title and acknowledges an exact retry', async ({ answeredBy }) => {
    const { credentials, open } = setupAnswerTransport('plain');
    const runId = 'helper-run';
    const requestId = buildRunScopedExecutionPermissionRequestId({
        runId, controllerOccurrenceId: 'controller-occurrence', providerRequestId: 'host-question',
    });
    const admitted: Admission[] = [];
    const localId = 'provider-stable-reply';
    const text = '<native-answer>Yes</native-answer>';
    const deliver = () => deliverRunToolAnswer({
        requestId, localId, text, sessionId, serverId: 'home', serverUrl: 'https://home.test',
        readCredentials: async () => credentials,
        machineAdmissionTransport: async request => {
            admitted.push(request);
            return { status: admitted.length === 1 ? 'accepted' : 'alreadyAccepted', localId: request.localId };
        },
        row: {
            tool: 'AskUserQuestion', kind: 'user_action', arguments: question, questionV1: context,
            status: 'approved', createdAt: 1, completedAt: 2, answeredBy,
            structuredAnswersV1: { plan: ['fix'] },
            actionRequestAttributionV1: {
                requestRef: 'initial-turn', requester: { serverId: 'home', accountId: 'initial-turn-account' },
                persona: { serverId: 'home', sessionId }, origin: null,
            },
        } as NonNullable<AgentState['completedRequests']>[string],
    });

    await expect(deliver()).resolves.toEqual({ status: 'accepted', localId });
    await expect(deliver()).resolves.toEqual({ status: 'alreadyAccepted', localId });
    for (const request of admitted) {
        expect(request).toMatchObject({ localId, recipient: { kind: 'execution_run', runId } });
        const answer = open(request.content);
        expect(answer.content.text).toBe(text);
        expect(answer.meta.displayText).toBe('How should I go on?\nFix total() too\n\nWhat should I run?\n-');
        const input = readSessionInputRequest(answer.meta, 'stored');
        expect(input?.actionRequestAttributionV1).toEqual({
            requestRef: localId,
            requester: answeredBy.kind === 'person' ? { serverId: 'home', accountId: answeredBy.accountId } : null,
            persona: { serverId: 'home', sessionId }, origin: null,
        });
        expect(input?.v === 1 ? input.returnedAnswer?.answeredBy : undefined).toEqual(answeredBy.kind === 'person'
            ? { v: 1, kind: 'happierApp', actor: answeredBy }
            : answeredBy.kind === 'session'
                ? { v: 1, kind: 'happierSession', sourceSessionId: answeredBy.sessionId, via: 'action' }
                : undefined);
        expect(input?.v === 1 ? input.returnedAnswer?.senderSessionId : undefined).toBe(
            answeredBy.kind === 'session' ? answeredBy.sessionId : undefined,
        );
    }
});

it('delivers the readable answer and the Workflow step that answered', async () => {
    const answeredBy = { v: 2, kind: 'workflow_invocation', runId: 'release-review', invocationRecordId: 'review-step' } as const;
    const { request, open } = await deliverAnswer('plain', 'question-1', { answers: { plan: ['fix'] } }, answeredBy);
    const answer = open(request.content);
    expect(answer.meta.displayText).toBe('How should I go on?\nFix total() too\n\nWhat should I run?\n-');
    expect(readSessionInputRequest(answer.meta, 'stored')?.returnedAnswer?.answeredBy).toEqual(answeredBy);
});

describe.each(['plain', 'e2ee'] as const)('a person\'s answer to the Agent\'s question (%s)', mode => {
    it.each([
        { name: 'one choice', answered: { answers: { plan: ['fix'] } },
            shown: 'How should I go on?\nFix total() too\n\nWhat should I run?\n-' },
        { name: 'choices, own words and a note', answered: { answers: { plan: [], checks: ['unit', 'lint'] },
            answerDetails: { plan: { freeText: 'Ask Ana first', note: 'She wrote it.' }, checks: { freeText: 'the smoke test' } } },
            shown: 'How should I go on?\nAsk Ana first\nShe wrote it.\n\nWhat should I run?\nUnit tests, Lint, the smoke test' },
    ])('reads as question and answer while it waits, once delivered and after reopening: $name', async ({ answered, shown }) => {
        const requestId = 'request-1';
        const { request, open, crypto } = await deliverAnswer(mode, requestId, answered);
        expect(request.content.t).toBe(mode === 'plain' ? 'plain' : 'encrypted');
        const waiting = open(request.content);
        // The Agent's text is its payload, byte for byte.
        expect(JSON.parse(waiting.content.text)).toEqual({ requestId, question, context, ...answered,
            reportsOccurrence: { kind: 'question_answer', requestId, turnId: 'turn-answered', createdAt: 123 },
        });

        // Waiting: the App reads Home's Pending row.
        const outboxScope = { serverId: 'home', accountId: 'ana' };
        await fetchAndApplyPendingMessagesV2({ sessionId, outboxScope, isOutboxScopeCurrent: () => true,
            encryption: { getSessionEncryption: () => ({ decryptRaw: async (c: string) => open({ t: 'encrypted', c }) }) as never },
            request: async () => Response.json({ pending: [{ localId: request.localId, messageRole: 'user', content: request.content,
                status: 'queued', position: 0, createdAt: 1, updatedAt: 1 }] }) });
        const row = storage.getState().sessionPending[sessionId]!.messages[0]!;
        expect(prepareUserTextMessageBody(pendingMessageAsUserText(row), { ownerAccountId: undefined }).text).toBe(shown);
        expect(resolvePendingMessageContentPresentation(row, undefined).returnedAnswer).toBe(true);

        // Delivered: the Session's host replaces the request with its authority and stores the message again.
        const protectedRequest = readSessionInputRequest(waiting.meta, 'stored')!;
        const inputAdmissionReceipt = { v: 1, issuer: 'authenticatedMachine' } as const;
        const settled = { ...waiting, meta: projectSettledSessionInputMeta({ meta: waiting.meta, request: protectedRequest, inputAdmissionReceipt,
            authority: settleSessionInputRequest({ request: protectedRequest, currentSessionPermissionCeiling: 'default', inputAdmissionReceipt }) }) };
        const stored = crypto.mode === 'plain' ? { t: 'plain', v: settled }
            : { t: 'encrypted', c: encryptSessionPayload({ ctx: crypto.ctx, payload: settled }) };
        // Reopening reads the same stored bytes into an empty transcript.
        for (const _opening of ['first', 'again']) {
            const [message] = reducer(createReducer(), normalizeRawMessages([
                { id: 'message-1', localId: request.localId, seq: 4, createdAt: 2, raw: open(JSON.parse(JSON.stringify(stored))) as never }])).messages;
            if (message?.kind !== 'user-text') throw new Error('Expected the delivered answer');
            expect(prepareUserTextMessageBody(message, { ownerAccountId: undefined }).text).toBe(shown);
            // Message box history, rewind and the public link share this reader; fork and export have their own.
            expect(readMessageDisplayText(message)).toBe(shown);
            expect(resolveForkFromMessageSemantics({ message, messageSeqInclusive: 4 }).restoredDraftText).toBe(shown);
            expect(serializeTranscript([message], 'markdown')).toContain(shown);
        }
    });
});

it('delivers both occurrences of a reused question ID when the first acknowledgement arrives late', async () => {
    const { credentials, open } = setupAnswerTransport('plain');
    let state: AgentState = { requests: {}, completedRequests: {} };
    const firstSettled = Promise.withResolvers<void>();
    let releasedFirstAcknowledgement = false;
    const store = new AgentStateRequestStore({ logPrefix: '[Reused question]', session: {
        sessionId,
        getAgentStateSnapshot: () => state,
        updateAgentState: updater => {
            state = updater(state);
            if (releasedFirstAcknowledgement) firstSettled.resolve();
        },
        updateAgentStateRequestSettlement: async updater => { state = updater(state); },
    } });
    const firstAcknowledgement = Promise.withResolvers<void>();
    const firstRecorded = Promise.withResolvers<void>();
    const secondRejected = Promise.withResolvers<void>();
    const attempts: Admission[] = [];
    const arrived = new Map<string, Admission>();
    let connected = false;
    const requestId = 'same-question';
    const target = { kind: 'session_question_answer', sessionId, sourceTurnId: 'same-turn' };
    const completed = () => state.completedRequests?.[requestId];
    const secondQuestion = { ...question, title: 'Updated plan' };
    registerSessionQuestionAnswerDelivery({
        store, sessionId, serverUrl: 'https://home.test', readCredentials: async () => credentials,
        readAdmittedCause: async () => undefined, signal: new AbortController().signal,
        machineAdmissionTransport: async admission => {
            attempts.push(admission);
            const first = attempts.length === 1;
            if (!first && !connected) {
                secondRejected.resolve();
                return { status: 'rejected', code: 'session_input_target_unavailable' };
            }
            const alreadyAccepted = arrived.has(admission.localId);
            if (!alreadyAccepted) arrived.set(admission.localId, admission);
            if (first) {
                firstRecorded.resolve();
                await firstAcknowledgement.promise;
            }
            return { status: alreadyAccepted ? 'alreadyAccepted' : 'accepted', localId: admission.localId };
        },
    });
    try {
        const answer = async (createdAt: number, form: typeof question, choice: string) => {
            await store.publishRequestAndWait({ requestId, turnId: 'same-turn', createdAt, toolName: 'AskUserQuestion',
                toolInput: form, questionV1: context, kind: 'user_action', responseTarget: target });
            await expect(store.completeRequest({ requestId, status: 'approved', decision: 'approved',
                structuredAnswersV1: { plan: [choice] } })).resolves.toBe(true);
        };
        await answer(123, question, 'fix');
        await firstRecorded.promise;
        expect(completed()).toMatchObject({ createdAt: 123, responseTarget: target, structuredAnswersV1: { plan: ['fix'] } });

        await answer(124, secondQuestion, 'keep');
        await secondRejected.promise;
        expect(completed()).toMatchObject({ createdAt: 124, responseTarget: target, structuredAnswersV1: { plan: ['keep'] } });
        expect(attempts).toHaveLength(2);
        expect.soft(attempts[1]!.localId).not.toBe(attempts[0]!.localId);

        releasedFirstAcknowledgement = true;
        firstAcknowledgement.resolve();
        await firstSettled.promise;
        expect.soft(completed()).toMatchObject({ createdAt: 124, responseTarget: target });

        connected = true;
        store.replayCompletedResponseTargets();
        await vi.waitFor(() => expect(arrived.size).toBe(2));
        expect([...arrived.values()].map(admission => JSON.parse(open(admission.content).content.text))).toEqual([
            expect.objectContaining({ requestId, question, answers: { plan: ['fix'] },
                reportsOccurrence: expect.objectContaining({ turnId: 'same-turn', createdAt: 123 }) }),
            expect.objectContaining({ requestId, question: secondQuestion, answers: { plan: ['keep'] },
                reportsOccurrence: expect.objectContaining({ turnId: 'same-turn', createdAt: 124 }) }),
        ]);
        expect(completed()).toMatchObject({ createdAt: 124, structuredAnswersV1: { plan: ['keep'] } });
        await vi.waitFor(() => expect(completed()).not.toHaveProperty('responseTarget'));
        expect(attempts.map(attempt => attempt.localId)).toEqual([
            attempts[0]!.localId, attempts[1]!.localId, attempts[1]!.localId,
        ]);
        store.replayCompletedResponseTargets();
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(attempts).toHaveLength(3);
    } finally {
        firstAcknowledgement.resolve();
        store.dispose();
    }
});

it.each(['plain', 'e2ee'] as const)('puts one Bot question away until explicitly opened (%s)', async mode => {
    const admitted = new Map<string, Pick<Admission, 'localId' | 'content'>>();
    const { credentials, open } = setupAnswerTransport(mode, () => [...admitted.values()]);
    const rpc = new ServerBoundPermissionRpcHandlerManager(sessionId);
    let state: AgentState = { requests: {}, completedRequests: {} };
    let store!: AgentStateRequestStore;
    const runtimeYields: string[] = [];
    const signals = new AbortController();
    let admit = false;
    let save = true;
    const holdPending = (pending: Pick<Admission, 'localId' | 'content'>) => {
        if (admitted.has(pending.localId)) return false;
        admitted.set(pending.localId, pending);
        return true;
    };
    // Plain host input can go straight to Home. E2EE and returned answers use authenticated Machine admission.
    vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
        expect(url).toBe(`https://home.test/v2/sessions/${sessionId}/pending`);
        if (!admit) throw Object.assign(new Error('Home refused the input'), {
            response: { status: 404, data: { error: 'session_input_target_unavailable' } },
        });
        const localId = body && typeof body === 'object' && 'localId' in body && readPendingLocalId(body.localId);
        if (!localId || !body || typeof body !== 'object' || !('content' in body)) throw new Error('Pending input was malformed');
        const content = SessionStoredMessageContentSchema.parse(body.content);
        return { status: 200, data: { didWrite: holdPending({ localId, content }), message: { localId } } };
    });
    class Host extends BasePermissionHandler {
        protected getLogPrefix() { return '[Bot question]'; }
    }
    new Host({
        sessionId, rpcHandlerManager: rpc,
        bindAgentStateRequestStore: (value: AgentStateRequestStore) => { store = value; },
        getMetadataSnapshot: () => ({ bot: { kind: 'bot' } }),
        getAgentStateSnapshot: () => state,
        updateAgentState: (update: (value: AgentState) => AgentState) => {
            if (!save) return Promise.reject(new Error('Home did not acknowledge the write'));
            state = update(state);
            return Promise.resolve();
        },
        updateAgentStateRequestSettlement: async (update: (value: AgentState) => AgentState) => {
            state = applyAgentStateRequestSettlement(state, buildAgentStateRequestSettlement(state, update(state)));
        },
        getServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
            features: {}, capabilities: { accountStoredContentCompatibility: { v: 1, minimumProtocolVersion: 2,
                currentProtocolVersion: 4, declarationTransport: 'http-header-and-socket-auth-v1' } },
        }) }),
        prepareQuestionTurnYield: (turnId: string) => async () => { runtimeYields.push(turnId); return true; },
    } as never);
    registerSessionQuestionAnswerDelivery({
        store, sessionId, serverUrl: 'https://home.test', readCredentials: async () => credentials,
        readAdmittedCause: async () => undefined, signal: signals.signal,
        machineAdmissionTransport: async admission => {
            if (!admit) return { status: 'rejected', code: 'session_input_target_unavailable' };
            return { status: holdPending(admission) ? 'accepted' : 'alreadyAccepted', localId: admission.localId };
        },
    });
    try {
        const raise = rpc.handlers.get('session.needs_you.raise')!;
        const respond = rpc.handlers.get('session.user_action.answer')!;
        const asking = (requestId: string, sourceTurnId: string) => ({
            signal: signals.signal, sessionActionOrigin: {
                v: 1 as const, caller: { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 },
                sourceTurnId, sourceInputId: `input-${requestId}`, callerPermissionMode: 'default' as const, requestId,
            },
        });
        const form = { type: 'decision', questions: [{ id: 'revision', type: 'text', prompt: 'Which revision?' }] };
        expect(await raise({ ...form, mode: 'wait' }, asking('put-away', 'waiting-turn'))).toMatchObject({ ok: true });
        expect(await raise({ ...form, mode: 'continue', assumption: 'Use revision 3' }, asking('still-asking', 'another-turn'))).toMatchObject({ ok: true });
        const actor = (relationship: 'owner' | 'sharedApprover') => ({
            signal: signals.signal, callerAuthority: 'present_user' as const, authorization: {
                kind: 'session.permission.respond' as const, sessionId,
                actor: { kind: 'accountUser' as const, accountId: 'ana', relationship },
            },
        });
        const original = state.requests!['put-away']!;
        const select = { id: 'put-away', turnId: 'waiting-turn', requestCreatedAt: original.createdAt };
        const items = (includeDeferredQuestions = false) => listPendingRequests({
            sessionId, active: true, agentState: AgentStateSchema.parse(JSON.parse(JSON.stringify(state))),
            permissionRelationship: 'owner', actionConfirmations: null, presentationCompletedRequests: null, projected: null,
        }, [], undefined, { includeDeferredQuestions });
        expect(items().map(request => request.id)).toEqual(['put-away', 'still-asking']);
        const rawLater = { ...select, disposition: 'later' };
        expect(await respond(rawLater, actor('sharedApprover'))).toMatchObject({ ok: false, errorCode: 'question_later_owner_required' });
        expect(await respond({ ...rawLater, requestCreatedAt: select.requestCreatedAt + 1 }, actor('owner')))
            .toMatchObject({ ok: false, errorCode: 'permission_request_not_found' });

        const action = getActionSpec(SESSION_USER_ACTION_ANSWER_ACTION_ID_V1);
        expect(action.inputSchema.safeParse({ sessionId, requestId: select.id, turnId: select.turnId,
            requestCreatedAt: select.requestCreatedAt, disposition: 'later' }).success).toBe(true);
        const later = buildSessionUserActionDispositionRpcParamsV1({ ...select, disposition: 'later' });
        expect(await respond(later, actor('owner'))).toMatchObject({ ok: false, errorCode: 'question_later_delivery_unavailable' });
        expect(items().map(request => request.id)).toEqual(['put-away', 'still-asking']);
        admit = true;
        save = false;
        expect(await respond(later, actor('owner'))).toMatchObject({ ok: false, errorCode: 'question_later_save_unavailable' });
        expect(items().map(request => request.id)).toEqual(['put-away', 'still-asking']);
        save = true;
        await expect(respond(later, actor('owner'))).resolves.toBeUndefined();
        await expect(respond(later, actor('owner'))).resolves.toBeUndefined();
        expect(await raise({ ...form, mode: 'wait' }, asking('put-away', 'waiting-turn'))).toMatchObject({ ok: true });

        // A fresh read shows no nag, while the Bot list can deliberately open the original occurrence and form.
        expect(items().map(request => request.id)).toEqual(['still-asking']);
        expect(deriveActivitySummaryFromAgentState(state).pendingUserActionRequestCount).toBe(1);
        expect(state.completedRequests).toEqual({});
        const deferred = items(true).find(request => request.id === 'put-away')!;
        expect(deferred).toMatchObject({ id: select.id, turnId: select.turnId, createdAt: select.requestCreatedAt,
            deferred: true, arguments: { questions: [{ question: 'Which revision?' }] } });
        expect(items(true).filter(request => request.id === deferred.id)).toHaveLength(1);
        expect(runtimeYields).toEqual(['waiting-turn']);

        const [notification] = [...admitted.values()];
        expect(admitted.size).toBe(1);
        const opened = open(notification!.content);
        expect(notification!.content.t).toBe(mode === 'e2ee' ? 'encrypted' : 'plain');
        expect(JSON.parse(opened.content.text)).toMatchObject({ requestId: deferred.id, disposition: 'later' });
        expect(readSessionInputRequest(opened.meta, 'stored')).toMatchObject({ caller: { kind: 'host' } });
        expect(readSessionInputRequest(opened.meta, 'stored')?.returnedAnswer).toBeUndefined();
        const restoredState = AgentStateSchema.parse(JSON.parse(JSON.stringify(state)));
        expect(await enqueueOpenedQuestionResponse({
            message: opened, localId: notification!.localId, sessionId, state: restoredState,
        })).toMatchObject({ localId: notification!.localId, continuesTurnId: 'waiting-turn' });

        await expect(respond({ id: deferred.id, turnId: deferred.turnId, requestCreatedAt: deferred.createdAt,
            approved: true, answers: { revision: ['Revision 4'] } }, actor('owner'))).resolves.toBeUndefined();
        await vi.waitFor(() => expect(admitted.size).toBe(2));
        const [notice, answer] = [...admitted.values()];
        expect(answer!.localId).not.toBe(notice!.localId);
        const openedAnswer = open(answer!.content);
        expect(JSON.parse(openedAnswer.content.text)).toMatchObject({ requestId: deferred.id, answers: { revision: ['Revision 4'] } });
        const readResumedHost = (target: string) => enqueueOpenedQuestionResponse({
            sessionId: target, message: openedAnswer, localId: answer!.localId,
        });
        expect(await readResumedHost(sessionId)).toMatchObject({ localId: answer!.localId, continuesTurnId: 'waiting-turn' });
        expect((await readResumedHost('another-session'))?.continuesTurnId).toBeUndefined();
        expect(items(true).map(request => request.id)).toEqual(['still-asking']);
        expect(runtimeYields).toEqual(['waiting-turn']);
    } finally {
        signals.abort();
        store.dispose();
    }
});
