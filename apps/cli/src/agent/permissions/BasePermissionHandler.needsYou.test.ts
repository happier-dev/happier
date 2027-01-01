import { EventEmitter } from 'node:events';
import { z } from 'zod';
import { describe, expect, it, vi } from 'vitest';
import { listPendingRequests } from '@happier-dev/session-core/pending';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { normalizeRawMessage } from '@happier-dev/session-core/raw';
import type { ACPMessageData } from '@/api/session/sessionMessageTypes';
import type { CommittedTranscriptMessageOptions } from '@/api/session/transcriptPort';
import { AgentStateSchema } from '@happier-dev/session-core/state';
import type { AgentState } from '@/api/types';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { BasePermissionHandler } from './BasePermissionHandler';
import { ServerBoundPermissionRpcHandlerManager } from './testkit/serverBoundPermissionRpcHandlerManager';
import type { QuestionSessionSnapshot } from './sessionQuestionManager';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import type { AgentStateRequestStore } from './agentStateRequestStore';
import { createDeferred } from '@/testkit/async/deferred';
import type { SessionTurnMutationV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import { readAgentQuestionAnswerRefusalV1 } from '@happier-dev/protocol/sessions/permissions/questionV1';
import { registerTranscriptSecret, TRANSCRIPT_SECRET_REDACTED } from '@/api/session/client/transport/transcriptSecretRedaction';

class QuestionSession {
    sessionId = 'worker';
    rpcHandlerManager = new ServerBoundPermissionRpcHandlerManager(this.sessionId);
    state: AgentState = { requests: {}, completedRequests: {} };
    yielded: string[] = [];
    waitingTurnId: string | null = null;
    stoppedQuestionTurnIds: string[] = [];
    turnMutations: SessionTurnMutationV1[] = [];
    async enqueueSessionTurnMutation(mutation: SessionTurnMutationV1) { this.turnMutations.push(mutation); }
    requestStore!: AgentStateRequestStore;
    bindAgentStateRequestStore(store: AgentStateRequestStore) { this.requestStore = store; }
    private readonly archiveEvents = new EventEmitter();
    private archivedAt: number | null = null;
    getArchivedAtSnapshot() { return this.archivedAt; }
    onArchivedAtChange(listener: (archivedAt: number | null) => void) {
        this.archiveEvents.on('archive', listener);
        return () => this.archiveEvents.off('archive', listener);
    }
    publishArchiveSnapshot(archivedAt: number | null) {
        if (this.archivedAt === archivedAt) return;
        this.archivedAt = archivedAt;
        this.archiveEvents.emit('archive', archivedAt);
    }
    wireProtocolVersion: number | undefined = 4;
    getServerFeaturesSnapshot(): CliServerFeaturesSnapshot | undefined {
        return this.wireProtocolVersion === undefined ? undefined : { status: 'ready', features: FeaturesResponseSchema.parse({
            features: {}, capabilities: { accountStoredContentCompatibility: { v: 1,
                minimumProtocolVersion: 2, currentProtocolVersion: this.wireProtocolVersion,
                declarationTransport: 'http-header-and-socket-auth-v1' } },
        }) };
    }
    clearQuestionWaitTurn(turnIds: readonly string[] = []) {
        this.waitingTurnId = null;
        this.stoppedQuestionTurnIds.push(...turnIds);
    }
    getAgentStateSnapshot() { return this.state; }
    getMetadataSnapshot() { return null; }
    updateAgentState(update: (state: AgentState) => AgentState) { this.state = update(this.state); }
    async updateAgentStateRequestSettlement(update: (state: AgentState) => AgentState) { this.updateAgentState(update); }
    async readQuestionSessionSnapshot(sessionId: string): Promise<QuestionSessionSnapshot | null> {
        return { sessionId, accountId: 'account', managerSessionId: sessionId === 'worker' ? 'manager' : null,
            managerPolicy: { preset: 'important' }, available: true, answersWorkerQuestions: true };
    }
    prepareQuestionTurnYield(turnId: string) {
        return async () => {
            // Model the runtime boundary only: ending a turn cannot precede persistence.
            expect(Object.values(this.state.requests ?? {}).some(request => request.turnId === turnId)).toBe(true);
            this.yielded.push(turnId);
            this.waitingTurnId = turnId;
            return true;
        };
    }
    async call(input: unknown, context: RpcHandlerContext) {
        const handler = this.rpcHandlerManager.handlers.get('session.needs_you.raise');
        return handler ? await handler(input, context) : { ok: false, errorCode: 'rpc_method_not_found' };
    }
}

class QuestionHandler extends BasePermissionHandler {
    protected getLogPrefix() { return '[Needs you]'; }
    request(id: string) { return this.requestPermissionDecision(id, 'AskUserQuestion', { questions: [{ question: 'Native?' }] }); }
}

const origin: RpcHandlerContext = { signal: new AbortController().signal, sessionActionOrigin: {
    v: 1, caller: { kind: 'session', sessionId: 'worker', starterDepth: 0, turnDepth: 0 },
    sourceTurnId: 'turn', sourceInputId: 'bob-input', callerPermissionMode: 'default', requestId: 'action',
} };
const managerAnswerContext: RpcHandlerContext = { ...origin, callerAuthority: 'account_automation',
    sessionActionOrigin: { ...origin.sessionActionOrigin!,
        caller: { kind: 'session', sessionId: 'manager', starterDepth: 0, turnDepth: 0 } },
};
const form = { type: 'decision', questions: [{ id: 'revision', type: 'text', prompt: 'Which revision?' }] };
const proposal = { sentence: 'Send accepted answers into the support conversation.', actionRef: 'happier.channels/actions/conversation/send-answer-v1' };
const proposalOrigin: RpcHandlerContext = {
    ...origin,
    readAnswerConsentProposal: async draft => ({
        actionRef: draft.actionRef,
        sentence: draft.sentence,
        accountName: 'Support',
        ownerName: 'Acme',
        people: 'The support conversation',
        scope: { kind: 'plugin_target', targetKey: 'conversation-support' },
    }),
};

describe('needs-you at the registered question owner', () => {
    describe('a question about a Task that gives the Project a key', () => {
        const about = { type: 'decision', mode: 'continue', assumption: 'the pages without prices', task: { taskId: 'job' },
            projectSecret: { name: 'PRODUCTS_API_KEY', choiceId: 'add' },
            questions: [{ id: 'key', type: 'singleChoice', prompt: 'I need the key.',
                choices: [{ id: 'add', label: 'The key' }, { id: 'later', label: 'Not now' }] }] };
        const raise = async (task: { taskId: string; ownerAccountId?: string }, authenticated: () => Promise<string | null>) => {
            const session = Object.assign(new QuestionSession(), { getAuthenticatedAccountId: authenticated });
            new QuestionHandler(session as never);
            const result = await session.call({ ...about, task }, origin);
            return { result, requests: Object.values(session.state.requests ?? {}) };
        };

        it('stores whose Task it is: the Account the Session works for, not the installed one', async () => {
            // The Session's own manager snapshot carries the installed Account, `account`.
            const { result, requests } = await raise({ taskId: 'job' }, async () => 'requester');
            expect(result).toMatchObject({ ok: true });
            expect(requests).toMatchObject([{ arguments: { task: { taskId: 'job', ownerAccountId: 'requester' }, projectSecret: about.projectSecret } }]);
            expect(requests[0]!.questionV1).not.toHaveProperty('task');
            expect(readAgentQuestionAnswerRefusalV1({ kind: 'user_action', questionV1: requests[0]!.questionV1, questionKind: requests[0]!.questionKind }))
                .toBe('question_kind_unknown');
        });
        it('keeps the owner the Agent named', async () => {
            const { requests } = await raise({ taskId: 'job', ownerAccountId: 'jonas' }, async () => 'requester');
            expect(requests).toMatchObject([{ arguments: { task: { taskId: 'job', ownerAccountId: 'jonas' } } }]);
        });
        it.each([
            ['is not known', async () => null],
            ['cannot be read', async () => { throw new Error('offline'); }],
        ])('asks nothing when the Task’s owner %s', async (_, authenticated) => {
            const { result, requests } = await raise({ taskId: 'job' }, authenticated);
            expect(result).toEqual({ ok: false, errorCode: 'question_task_owner_unavailable' });
            expect(requests).toEqual([]);
        });
    });

    it('publishes the agent proposal on its own Session question and refuses an agent answer', async () => {
        const session = new QuestionSession();
        new QuestionHandler(session as never);
        await expect(session.call({ ...form, mode: 'wait', proposal }, proposalOrigin)).resolves.toMatchObject({ ok: true });
        const id = origin.sessionActionOrigin!.requestId;
        expect(AgentStateSchema.parse(session.state).requests?.[id]?.questionV1).toMatchObject({ lasting: true, proposal });
        const answer = session.rpcHandlerManager.handlers.get('session.user_action.answer');
        expect(await answer?.({ id, approved: true, answers: { revision: ['Allow'] } }, managerAnswerContext)).toMatchObject({ ok: false });
        expect(session.state.requests?.[id]?.questionV1).toMatchObject({ proposal });
    });

    it.each(['allowed', 'keep_asking'] as const)('records %s on the same proposed question when reopened', async answerConsentOutcome => {
        const transcript: NonNullable<ReturnType<typeof normalizeRawMessage>>[] = [];
        const session = Object.assign(new QuestionSession(), {
            enqueueAgentMessageCommitted: async (agentId: string, data: ACPMessageData, options: CommittedTranscriptMessageOptions) => {
                const seq = transcript.length + 1;
                const row = normalizeRawMessage(`message-${seq}`, options.localId, options.createdAt ?? 0, {
                    role: 'agent', content: { type: 'acp', agentId, data },
                }, { seq });
                if (!row) throw new Error('Question transcript row did not normalize');
                transcript.push(row);
                return { persisted: true, delivered: true };
            },
        });
        new QuestionHandler(session as never);
        await expect(session.call({ type: 'decision', mode: 'wait', proposal }, proposalOrigin)).resolves.toMatchObject({ ok: true });
        const id = origin.sessionActionOrigin!.requestId;
        const request = session.state.requests![id]!;
        const answer = session.rpcHandlerManager.handlers.get('session.user_action.answer')!;
        const actor = { kind: 'accountUser' as const, accountId: 'account', relationship: 'owner' as const };
        const owner = { signal: new AbortController().signal, callerAuthority: 'present_user' as const,
            authorization: { kind: 'session.permission.respond' as const, sessionId: session.sessionId, actor } };
        const submitted = { id, turnId: request.turnId, requestCreatedAt: request.createdAt, approved: true, answerConsentOutcome };
        expect(await answer(submitted, managerAnswerContext)).toMatchObject({ ok: false });
        expect(await answer(submitted, { ...owner, authorization: { ...owner.authorization,
            actor: { ...actor, accountId: 'collaborator', relationship: 'sharedApprover' },
        } })).toMatchObject({ ok: false });
        expect(await answer({ ...submitted, requestCreatedAt: request.createdAt + 1 }, owner))
            .toMatchObject({ ok: false, errorCode: 'permission_request_not_found' });
        expect(session.state.requests?.[id]).toEqual(request);
        expect(await answer(submitted, owner)).toBeUndefined();

        const loaded = AgentStateSchema.parse(JSON.parse(JSON.stringify(session.state)));
        expect(loaded.requests?.[id]).toBeUndefined();
        expect(loaded.completedRequests?.[id]).toMatchObject({ status: 'approved', answerConsentOutcome });
        const reopened = reducer(createReducer(), transcript, loaded);
        expect(reopened.messages.filter(row => row.kind === 'tool-call' && row.tool.permission?.id === id)).toMatchObject([{ tool: {
            permission: { id, status: 'approved', questionAnswer: { answerConsentOutcome } },
        } }]);
    });

    it.each(['answered', 'canceled', 'passed back then answered', 'secret answer refused after yield'] as const)('shows a raised question once and settles it in the shared transcript when %s', async outcome => {
        const transcript: NonNullable<ReturnType<typeof normalizeRawMessage>>[] = [];
        const published: ACPMessageData[] = [];
        const session = Object.assign(new QuestionSession(), {
            enqueueAgentMessageCommitted: async (agentId: string, data: ACPMessageData, options: CommittedTranscriptMessageOptions) => {
                published.push(data);
                const seq = transcript.length + 1;
                const row = normalizeRawMessage(`message-${seq}`, options.localId, options.createdAt ?? 0, {
                    role: 'agent', content: { type: 'acp', agentId, data },
                }, { seq });
                if (!row) throw new Error('Question transcript row did not normalize');
                transcript.push(row);
                return { persisted: true, delivered: true };
            },
        });
        new QuestionHandler(session as never);
        const facts = { sessionId: session.sessionId, active: true, agentState: null, permissionRelationship: 'sharedApprover' as const,
            actionConfirmations: null, presentationCompletedRequests: null, projected: { permissionCount: 0, userActionCount: 1, observedAt: null } };
        const privateValue = 'private-test-prefill';
        const privateAnswer = 'private-test-answer';
        const secret = outcome !== 'passed back then answered';
        const questions = secret ? [...form.questions, {
            id: 'secret', type: 'text', prompt: 'Private note?', required: false, isSecret: true, initialValue: privateValue,
        }] : form.questions;
        await expect(session.call({ ...form, questions, mode: 'wait', questionKind: 'pictures' }, origin)).resolves.toMatchObject({ ok: true });
        const requestId = origin.sessionActionOrigin!.requestId;
        const request = session.state.requests![requestId]!;
        const shown = { id: requestId, kind: 'user_action', arguments: { questions: [
            { question: 'Which revision?' }, ...(secret ? [{ question: 'Private note?', isSecret: true }] : []),
        ] } };
        const messages = () => reducer(createReducer(), transcript).messages;
        expect(transcript).toHaveLength(1);
        const recipientRows = messages();
        const source = recipientRows.find(row => row.kind === 'tool-call' && row.tool.permission?.id === requestId);
        expect(source).toBeDefined();
        expect(listPendingRequests(facts, recipientRows)).toMatchObject([{ ...shown, messageId: source!.id }]);
        const ownerState = AgentStateSchema.parse(session.state);
        const ownerView = createReducer();
        const ownerFacts = { ...facts, agentState: ownerState, permissionRelationship: 'owner' as const };
        const beforeSource = reducer(ownerView, [], ownerState).messages;
        const requestsWithoutSource = listPendingRequests(ownerFacts, beforeSource);
        expect(requestsWithoutSource).toMatchObject([shown]);
        expect(requestsWithoutSource[0]).not.toHaveProperty('messageId');

        const ownerRows = reducer(ownerView, transcript, ownerState).messages
            .filter(row => row.kind === 'tool-call' && row.tool.permission?.id === requestId);
        expect(ownerRows).toHaveLength(1);
        expect(listPendingRequests(ownerFacts, ownerRows)).toMatchObject([{ ...shown, messageId: ownerRows[0]!.id }]);
        expect(listPendingRequests({ ...facts, active: false }, messages())).toEqual([]);

        const answer = session.rpcHandlerManager.handlers.get('session.user_action.answer')!;
        const authorization = { kind: 'session.permission.respond' as const, sessionId: session.sessionId,
            actor: { kind: 'accountUser' as const, accountId: 'account', relationship: 'owner' as const } };
        const owner = { signal: new AbortController().signal, callerAuthority: 'present_user' as const, authorization };
        const occurrence = { id: requestId, turnId: request.turnId, requestCreatedAt: request.createdAt };
        if (outcome === 'passed back then answered') {
            expect(await answer({ ...occurrence, disposition: 'hand_over', handover: {
                to: { kind: 'session', sessionId: 'manager' }, message: { localId: 'sent-to-manager' },
            } }, owner)).toBeUndefined();
            expect(await answer({ id: requestId, disposition: 'pass_up', handoverLocalId: 'sent-to-manager' },
                { ...managerAnswerContext, authorization })).toBeUndefined();
            expect(listPendingRequests(facts, messages())).toMatchObject([shown]);
        }
        const secretRefused = outcome === 'secret answer refused after yield';
        if (outcome === 'canceled') {
            await expect(session.call({ requestId, withdraw: 'Already resolved' }, origin)).resolves.toMatchObject({ ok: true });
            expect(session.turnMutations).toMatchObject([{
                sessionId: session.sessionId, turnId: request.turnId, action: 'cancel', reason: 'question_withdrawn',
            }]);
        } else {
            const answers = { revision: [privateAnswer], ...(secretRefused ? { secret: [privateValue] } : {}) };
            const response = await answer({ ...occurrence, approved: true, answers }, owner);
            if (secretRefused) expect(response).toMatchObject({ ok: false, errorCode: 'permission_request_not_found' });
            else expect(response).toBeUndefined();
        }
        // Hold attention constant to prove the settlement row closes the prompt.
        const settled = messages();
        expect(listPendingRequests(facts, settled)).toEqual([]);
        expect(settled).toMatchObject([{ kind: 'tool-call', tool: {
            input: shown.arguments, permission: { id: requestId, status: outcome === 'canceled' || secretRefused ? 'canceled' : 'approved' },
        } }]);
        expect(transcript).toHaveLength(2);
        const data = JSON.stringify(published);
        expect(data).not.toContain(privateValue);
        expect(data).not.toContain(privateAnswer);
        expect(data).not.toContain('sent-to-manager');
    });
    it.each([undefined, 3])('refuses wait before publication on a Home with wire version %s while keeping continue usable', async version => {
        const session = new QuestionSession();
        session.wireProtocolVersion = version;
        new QuestionHandler(session as never);
        expect(await session.call({ ...form, mode: 'wait' }, origin)).toMatchObject({
            ok: false, errorCode: 'question_turn_yield_unavailable',
        });
        expect(session.state.requests).toEqual({});
        expect(session.yielded).toEqual([]);
        expect(await session.call({ ...form, mode: 'continue', assumption: 'Revision 3' }, origin))
            .toMatchObject({ ok: true, mode: 'continue' });
    });
    it('keeps the author reason with the existing durable question', async () => {
        const session = new QuestionSession();
        new QuestionHandler(session as never);
        expect(await session.call({ ...form, mode: 'continue', assumption: 'Revision 3', reason: 'The API versions disagree' }, origin))
            .toMatchObject({ ok: true });
        expect(session.state.requests?.action).toMatchObject({ questionV1: { reason: 'The API versions disagree' } });
    });
    it.each([
        ['ordinary text', 'Revision 3', 'Revision 3'],
        ['a registered secret', 'Use synthetic-question-secret-789', `Use ${TRANSCRIPT_SECRET_REDACTED}`],
    ])('stores the agent recommendation with %s in pending and completed questions', async (_case, recommendation, expected) => {
        const session = new QuestionSession();
        new QuestionHandler(session as never);
        const unregister = registerTranscriptSecret('synthetic-question-secret-789');
        try {
            expect(await session.call({ ...form, mode: 'wait', recommendation }, origin)).toMatchObject({ ok: true });
            // The synced reader of this record (session-core AgentState) keeps it for the question card.
            expect(AgentStateSchema.parse(session.state).requests?.action?.questionV1).toMatchObject({ recommendation: expected });
            expect(await session.call({ requestId: 'action', withdraw: 'Already resolved' }, origin)).toMatchObject({ ok: true });
            expect(AgentStateSchema.parse(session.state).completedRequests?.action?.questionV1).toMatchObject({ recommendation: expected });
        } finally {
            unregister();
        }
    });
    it('persists a recorded kind on both rows without breaking an older phone’s request decoder', async () => {
        const session = new QuestionSession();
        new QuestionHandler(session as never);
        // Earlier v0.3 used a tolerant request row surrounding a strict question context.
        const oldQuestion = z.strictObject({
            mode: z.enum(['wait', 'continue']), type: z.enum(['decision', 'blocked']).optional(),
            lasting: z.boolean(), assumption: z.string().optional(), recommendation: z.string().optional(),
            reason: z.string().optional(),
        });
        const oldRow = z.object({ tool: z.string(), questionV1: oldQuestion.optional() });
        const oldState = z.object({ requests: z.record(z.string(), oldRow),
            completedRequests: z.record(z.string(), oldRow.loose()) });
        await expect(session.call({ ...form, mode: 'wait', questionKind: 'wording' }, origin))
            .resolves.toMatchObject({ ok: true });
        const pending = { ...session.state, requests: { unrelated: { tool: 'Bash' }, ...session.state.requests } };
        expect(Object.keys(oldState.parse(JSON.parse(JSON.stringify(pending))).requests)).toEqual(['unrelated', 'action']);
        expect(AgentStateSchema.parse(pending).requests?.action).toMatchObject({ questionKind: 'wording' });
        await expect(session.call({ requestId: 'action', withdraw: 'Already resolved' }, origin))
            .resolves.toMatchObject({ ok: true });
        expect(oldState.parse(JSON.parse(JSON.stringify(session.state))).completedRequests.action?.questionV1)
            .toMatchObject({ mode: 'wait' });
        expect(AgentStateSchema.parse(session.state).completedRequests?.action).toMatchObject({ questionKind: 'wording' });
    });

    it.each([
        { questionKind: undefined, refusal: 'question_kind_unknown' },
        { questionKind: 'money', refusal: 'question_money' },
        { questionKind: 'customer_message', refusal: 'question_customer_message' },
    ] as const)('leaves $refusal questions with the person and refuses a verified Workflow', async ({ questionKind, refusal }) => {
        const session = new QuestionSession();
        new QuestionHandler(session as never);
        await expect(session.call({ ...form, mode: 'wait', questionKind }, origin)).resolves.toMatchObject({ ok: true });
        expect(session.state.requests?.action?.currentHandler).toEqual({ kind: 'person' });
        const answer = session.rpcHandlerManager.handlers.get('session.user_action.answer')!;
        await expect(answer({ id: 'action', approved: true, answers: { revision: ['main'] } }, {
            signal: new AbortController().signal,
            callerAuthority: 'account_automation',
            localActionContext: {
                authority: 'account_automation',
                actionCaller: {
                    kind: 'workflowRun', runId: 'earlier-run', workflowId: 'saved-starter',
                    authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
                },
            },
            authorization: {
                kind: 'session.permission.respond', sessionId: session.sessionId,
                actor: { kind: 'accountUser', accountId: 'account', relationship: 'owner' },
            },
        } satisfies RpcHandlerContext)).resolves.toMatchObject({
            ok: false, errorCode: 'present_user_required', failureCause: { errorCode: refusal },
        });
        expect(session.state.requests?.action).toBeDefined();
        expect(session.state.completedRequests?.action).toBeUndefined();
    });

    it('replays an explicit Ask Action identity before and after settlement in the same turn', async () => {
        const session = new QuestionSession();
        new QuestionHandler(session as never);
        const ask = { ...form, mode: 'continue', assumption: 'Revision 3' };
        const requestId = origin.sessionActionOrigin!.requestId;
        await expect(session.call(ask, origin)).resolves.toMatchObject({ ok: true, requestId });
        const original = session.state.requests?.[requestId];
        expect(original).toMatchObject({ turnId: 'turn' });
        const secondAsk = { ...ask, questions: [{ id: 'tag', type: 'text', prompt: 'Which tag?' }] };
        await expect(session.call(secondAsk, origin)).resolves.toMatchObject({ ok: true, requestId });
        expect(session.state.requests?.[requestId]).toEqual(original);

        await expect(session.call({ requestId, withdraw: 'Already resolved' }, origin)).resolves.toMatchObject({ ok: true });
        const completed = session.state.completedRequests?.[requestId];
        expect(completed).toMatchObject({ status: 'canceled', createdAt: original?.createdAt });
        await expect(session.call(secondAsk, origin)).resolves.toMatchObject({ ok: true, requestId });
        expect(session.state.requests?.[requestId]).toBeUndefined();
        expect(session.state.completedRequests?.[requestId]).toEqual(completed);
    });
    it('keeps a marked question with the person when an online manager could answer its recorded kind', async () => {
        const session = new QuestionSession();
        new QuestionHandler(session as never);
        const id = origin.sessionActionOrigin!.requestId;
        expect(await session.call({ ...form, mode: 'wait', questionKind: 'wording',
            questions: [...form.questions, { id: 'private-note', type: 'text', prompt: 'Private note?', required: false, isSecret: true }],
        }, origin)).toMatchObject({ ok: true, requestId: id });
        expect(session.state.requests?.[id]?.currentHandler).toEqual({ kind: 'person' });

        const answer = session.rpcHandlerManager.handlers.get('session.user_action.answer')!;
        const answers = { revision: ['Revision 3'] };
        await expect(answer({ id, approved: true, answers })).resolves.toBeUndefined();
        expect(session.state.requests?.[id]).toBeUndefined();
        expect(session.state.completedRequests?.[id]).toMatchObject({ status: 'approved', structuredAnswersV1: answers });
    });

    it('does not publish a classified Ask question after Stop during initial handler facts', async () => {
        let releaseFacts!: (snapshot: QuestionSessionSnapshot | null) => void;
        let factsEntered!: () => void;
        const entered = new Promise<void>(resolve => { factsEntered = resolve; });
        const facts = new Promise<QuestionSessionSnapshot | null>(resolve => { releaseFacts = resolve; });
        class PreparingSession extends QuestionSession {
            override async readQuestionSessionSnapshot() {
                factsEntered();
                return facts;
            }
        }
        const session = new PreparingSession();
        const handler = new QuestionHandler(session as never);
        const pending = session.call({ ...form, mode: 'continue', questionKind: 'wording', assumption: 'Revision 3' }, origin);
        // Attach the rejection observer before Stop can reject the preparation.
        const outcome = pending.then(value => ({ value }), error => ({ error }));
        await entered;
        await handler.abortPendingRequestsAndFlush('Explicit person Stop');
        releaseFacts(null);
        // Drain the released facts so the failure is visible in the persisted state.
        await new Promise<void>(resolve => setImmediate(resolve));
        const requestsAfterStop = { ...session.state.requests };
        await handler.abortPendingRequestsAndFlush('Test cleanup');
        expect(requestsAfterStop).toEqual({});
        expect(await outcome).toMatchObject({ error: expect.objectContaining({ message: 'Explicit person Stop' }) });
        expect(session.state.completedRequests).toEqual({});
        expect(session.yielded).toEqual([]);
    });

    it.each(['wait', 'continue'] as const)('returns one durable %s request and ends only a wait turn', async (mode) => {
        const session = new QuestionSession();
        new QuestionHandler(session as never);
        const result = await session.call({ ...form, mode, questionKind: 'wording', ...(mode === 'continue' ? { assumption: 'Revision 3' } : {}) }, origin);
        expect(result).toMatchObject({ ok: true, mode, requestId: expect.any(String) });
        const entries = Object.entries(session.state.requests ?? {});
        expect(entries).toHaveLength(1);
        expect(entries[0]![1]).toMatchObject({ tool: 'AskUserQuestion', kind: 'user_action',
            questionV1: { mode, lasting: false, type: 'decision' },
            currentHandler: mode === 'wait' ? { kind: 'session', sessionId: 'manager' } : { kind: 'person' },
            responseTarget: { kind: 'session_question_answer', sessionId: 'worker', sourceTurnId: 'turn', sourceInputId: 'bob-input' },
            arguments: { questions: [{ id: 'revision', question: 'Which revision?', selection: 'text' }] } });
        expect(session.yielded).toEqual(mode === 'wait' ? ['turn'] : []);
    });

    it('does not yield a stopped turn when question publication acknowledgement arrives late', async () => {
        let releasePublication!: () => void;
        class PublishingSession extends QuestionSession {
            override updateAgentState(update: (state: AgentState) => AgentState): void | Promise<void> {
                super.updateAgentState(update);
                if (Object.keys(this.state.requests ?? {}).length > 0 && !releasePublication) {
                    return new Promise<void>(resolve => { releasePublication = resolve; });
                }
            }
            override prepareQuestionTurnYield(turnId: string) {
                return async () => {
                    this.yielded.push(turnId);
                    return true;
                };
            }
        }
        const session = new PublishingSession();
        const handler = new QuestionHandler(session as never);
        const pending = session.call({ ...form, mode: 'wait' }, origin);
        const outcome = pending.then(value => ({ value }), error => ({ error }));
        await vi.waitFor(() => expect(session.state.requests?.action).toBeDefined());
        await handler.abortPendingRequestsAndFlush('Explicit person Stop');
        releasePublication();
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(await outcome).toMatchObject({ error: expect.objectContaining({ message: 'Explicit person Stop' }) });
        expect(session.state.requests).toEqual({});
        expect(session.state.completedRequests?.action).toMatchObject({ status: 'canceled', reason: 'Explicit person Stop' });
        expect(session.yielded).toEqual([]);
    });

    it.each([false, true])('retains host question-wait intent only for incidental cleanup=%s', async preserveQuestions => {
        const session = new QuestionSession();
        const handler = new QuestionHandler(session as never);
        await session.call({ ...form, mode: 'wait' }, origin);
        expect(session.waitingTurnId).toBe('turn');
        await handler.abortPendingRequestsAndFlush(preserveQuestions ? 'Runtime replaced' : 'Explicit person Stop', { preserveQuestions });
        expect(session.waitingTurnId).toBe(preserveQuestions ? 'turn' : null);
        expect(Boolean(session.state.requests?.action)).toBe(preserveQuestions);
        if (!preserveQuestions) {
            expect(session.state.completedRequests?.action).toMatchObject({
                status: 'canceled', reason: 'Explicit person Stop',
            });
            const stopped = structuredClone(session.state);
            const answer = session.rpcHandlerManager.handlers.get('session.user_action.answer');
            expect(await answer?.({ id: 'action', approved: true, answers: { revision: ['main'] } }, managerAnswerContext))
                .toMatchObject({ ok: false, errorCode: 'permission_request_not_found' });
            expect(session.state).toEqual(stopped);
        }
    });

    it('settles the durable waiting turn after runtime rejoin has lost its local yield intent', async () => {
        const session = new QuestionSession();
        const handler = new QuestionHandler(session as never);
        await session.call({ ...form, mode: 'wait' }, origin);
        // Only the host-local intent is lost; the canonical request retains its
        // causal turn through reload, just as the durable request rejoin does.
        session.waitingTurnId = null;
        await handler.abortPendingRequestsAndFlush('Explicit person Stop');
        expect(session.stoppedQuestionTurnIds).toEqual(['turn']);
        expect(session.state.requests).toEqual({});
        expect(session.state.completedRequests?.action).toMatchObject({ status: 'canceled' });
    });

    it('settles both retained waits on Archive and keeps the Inbox clear through replay and Unarchive', async () => {
        const session = new QuestionSession();
        new QuestionHandler(session as never);
        const inbox = () => listPendingRequests({
            sessionId: session.sessionId, active: false, agentState: AgentStateSchema.parse(session.state),
            permissionRelationship: 'owner', actionConfirmations: null, presentationCompletedRequests: null, projected: null,
        });
        for (const turnId of ['first-wait', 'second-wait']) {
            const result = await session.call({ ...form, mode: 'wait' }, { ...origin, sessionActionOrigin: {
                ...origin.sessionActionOrigin!, sourceTurnId: turnId, requestId: turnId,
            } });
            expect(result).toMatchObject({ ok: true, requestId: turnId });
        }
        expect(inbox()).toHaveLength(2);

        session.publishArchiveSnapshot(42);
        await vi.waitFor(() => expect(session.state.requests).toEqual({}));
        for (const requestId of ['first-wait', 'second-wait']) {
            expect(session.state.completedRequests?.[requestId]).toMatchObject({
                status: 'canceled', decision: 'abort', reason: 'Session archived',
            });
        }
        await vi.waitFor(() => expect(session.stoppedQuestionTurnIds).toEqual(['first-wait', 'second-wait']));
        expect(session.waitingTurnId).toBeNull();
        expect(inbox()).toEqual([]);
        const closed = structuredClone(session.state);

        session.publishArchiveSnapshot(42);
        session.publishArchiveSnapshot(null);
        for (const id of ['first-wait', 'second-wait']) {
            const answer = session.rpcHandlerManager.handlers.get('session.user_action.answer');
            expect(await answer?.({ id, approved: true, answers: { revision: ['main'] } }, managerAnswerContext))
                .toMatchObject({ ok: false, errorCode: 'permission_request_not_found' });
        }
        expect(session.state).toEqual(closed);
        expect(session.stoppedQuestionTurnIds).toEqual(['first-wait', 'second-wait']);
        expect(inbox()).toEqual([]);
    });

    it('archives a Session without a question or waiting Turn', async () => {
        const session = new QuestionSession();
        new QuestionHandler(session as never);
        session.publishArchiveSnapshot(42);
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(session.state.requests).toEqual({});
        expect(session.state.completedRequests).toEqual({});
        expect(session.stoppedQuestionTurnIds).toEqual([]);
    });

    it.each(['native', 'authored'] as const)('withdraws an asking agent\'s %s question and retains its reason', async (source) => {
        const session = new QuestionSession();
        const handler = new QuestionHandler(session as never);
        const native = source === 'native' ? handler.request('native').catch(error => error) : null;
        if (source === 'native') {
            await vi.waitFor(() => expect(session.state.requests?.native).toBeDefined());
            expect(session.state.requests?.native?.source).toBeUndefined();
        } else await session.call({ ...form, mode: 'continue', assumption: 'Revision 3' }, origin);
        const requestId = Object.keys(session.state.requests ?? {})[0]!;
        expect(await session.call({ requestId, withdraw: 'Revision settled elsewhere' }, origin)).toMatchObject({ ok: true, requestId, withdrawn: true });
        expect(session.state.requests?.[requestId]).toBeUndefined();
        expect(session.state.completedRequests?.[requestId]).toMatchObject({ status: 'canceled', reason: 'Revision settled elsewhere' });
        if (native) expect(await native).toMatchObject({ message: 'Revision settled elsewhere' });
    });

    it('does not let question withdrawal cancel an approval wrapper', async () => {
        const session = new QuestionSession();
        session.state.requests!.approval = { tool: 'AskUserQuestion', kind: 'permission', source: 'happier_action',
            arguments: {}, createdAt: 1 };
        new QuestionHandler(session as never);
        expect(await session.call({ requestId: 'approval', withdraw: 'Not a question' }, origin))
            .toMatchObject({ ok: false, errorCode: 'permission_request_not_found' });
        expect(session.state.requests?.approval).toBeDefined();
        expect(session.state.completedRequests?.approval).toBeUndefined();
    });

    it('refuses another Session author without publishing', async () => {
        const session = new QuestionSession();
        new QuestionHandler(session as never);
        expect(await session.call({ ...form, mode: 'wait' }, { ...origin, sessionActionOrigin: {
            ...origin.sessionActionOrigin!, caller: { kind: 'session', sessionId: 'stranger', starterDepth: 0, turnDepth: 0 },
        } })).toMatchObject({ ok: false, errorCode: 'question_author_forbidden' });
        expect(session.state.requests).toEqual({});
    });

    it.each(['workflow first', 'human first'] as const)('FD3-1/FD3-2: settles a verified Workflow answer when %s', async (first) => {
        const session = new QuestionSession();
        new QuestionHandler(session as never);
        const raised = await session.call({ ...form, mode: 'wait', questionKind: 'wording' }, origin);
        expect(raised).toMatchObject({ ok: true });
        const requestId = Object.keys(session.state.requests ?? {})[0]!;
        const request = session.state.requests![requestId]!;
        const answer = session.rpcHandlerManager.handlers.get('session.user_action.answer');
        if (first === 'human first') {
            await expect(answer?.({
                id: requestId,
                approved: true,
                answers: { revision: ['person'] },
            })).resolves.toBeUndefined();
        }
        const result = await answer?.({
            id: requestId,
            approved: true,
            answers: { revision: ['main'] },
            reason: 'Matches the approved revision',
            turnId: request.turnId,
            requestCreatedAt: request.createdAt,
            automationAttribution: {
                workflowRunId: 'spoofed-body-run',
                workflowDefinitionId: 'spoofed-def',
            },
        }, {
            signal: new AbortController().signal,
            callerAuthority: 'account_automation',
            localActionContext: {
                authority: 'account_automation',
                actionCaller: {
                    kind: 'workflowRun',
                    runId: 'wf-run-42',
                    workflowId: 'builtin:triage-session-questions',
                    automation: {
                        automationId: 'auto-99',
                        cause: {
                            kind: 'trigger',
                            triggerId: 'trig-7',
                            triggerRevision: 1,
                            triggerKind: 'sessionLifecycle',
                            occurrenceKey: 'A'.repeat(43),
                            occurredAt: request.createdAt,
                            evidence: {
                                event: 'userActionRequired',
                                sourceSessionId: session.sessionId,
                                sourceTurnId: request.turnId ?? 'turn-1',
                                requestId,
                                requestKind: 'user_action',
                                attentionKind: 'decision',
                                policy: { kind: 'everyMatch' },
                            },
                        },
                    },
                    authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
                },
            },
            authorization: {
                kind: 'session.permission.respond',
                sessionId: session.sessionId,
                actor: { kind: 'accountUser', accountId: 'acct-owner', relationship: 'owner' },
            },
        });
        if (first === 'human first') {
            expect(result).toMatchObject({ ok: false, errorCode: 'permission_request_not_found', requestId });
            expect(session.state.completedRequests?.[requestId]).toMatchObject({
                status: 'approved', structuredAnswersV1: { revision: ['person'] },
            });
            return;
        }
        expect(result).toBeUndefined();
        expect(session.state.completedRequests?.[requestId]).toMatchObject({
            status: 'approved',
            reason: 'Matches the approved revision',
            permissionDecisionActorV1: {
                kind: 'automation',
                accountId: 'acct-owner',
                workflowRunId: 'wf-run-42',
                workflowDefinitionId: 'builtin:triage-session-questions',
                automationId: 'auto-99',
                triggerId: 'trig-7',
            },
            answeredBy: {
                kind: 'automation',
                accountId: 'acct-owner',
                workflowRunId: 'wf-run-42',
                automationId: 'auto-99',
            },
        });
    });

    it('refuses an admitted Workflow answer after a pending question is replaced without answering the replacement', async () => {
        const writing = createDeferred<void>();
        const release = createDeferred<void>();
        class ReplacingSession extends QuestionSession {
            pauseNextWrite = false;
            override updateAgentState(update: (state: AgentState) => AgentState): void | Promise<void> {
                if (!this.pauseNextWrite) return super.updateAgentState(update);
                this.pauseNextWrite = false;
                writing.resolve();
                return release.promise.then(() => super.updateAgentState(update));
            }
        }
        const session = new ReplacingSession();
        new QuestionHandler(session as never);
        expect(await session.call({ ...form, mode: 'wait', questionKind: 'wording' }, origin)).toMatchObject({ ok: true });
        const requestId = origin.sessionActionOrigin!.requestId;
        const original = session.requestStore.readOutstandingRequest(requestId)!;
        const answer = session.rpcHandlerManager.handlers.get('session.user_action.answer')!;
        const workflowContext: RpcHandlerContext = {
            signal: new AbortController().signal,
            callerAuthority: 'account_automation',
            localActionContext: {
                authority: 'account_automation',
                actionCaller: {
                    kind: 'workflowRun', runId: 'replacement-workflow-run', workflowId: 'answer-worker',
                    authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
                },
            },
            authorization: {
                kind: 'session.permission.respond', sessionId: session.sessionId,
                actor: { kind: 'accountUser', accountId: 'acct-owner', relationship: 'owner' },
            },
        };
        try {
            // Hold only the persistence boundary after the real question owner admits the Workflow answer.
            session.pauseNextWrite = true;
            const staleAnswer = answer({ id: requestId, turnId: original.turnId,
                requestCreatedAt: original.createdAt, approved: true, answers: { revision: ['stale'] } }, workflowContext);
            await writing.promise;
            await session.requestStore.publishRequestAndWait({ ...original, createdAt: original.createdAt + 1,
                toolInput: { questions: [{ id: 'revision', question: 'Which replacement revision?', selection: 'text' }] } });
            const replacement = structuredClone(session.state.requests![requestId]);
            expect(replacement.createdAt).toBe(original.createdAt + 1);
            release.resolve();
            await expect(staleAnswer).resolves.toEqual({ ok: false, errorCode: 'permission_request_not_found', requestId });
            expect(session.state.requests![requestId]).toEqual(replacement);
            expect(session.state.completedRequests?.[requestId]).toBeUndefined();

            await expect(answer({ id: requestId, turnId: original.turnId,
                requestCreatedAt: replacement.createdAt, approved: true, answers: { revision: ['fresh'] } }, workflowContext))
                .resolves.toBeUndefined();
            expect(session.state.requests?.[requestId]).toBeUndefined();
            expect(session.state.completedRequests?.[requestId]).toMatchObject({
                createdAt: replacement.createdAt, status: 'approved', structuredAnswersV1: { revision: ['fresh'] },
                answeredBy: { kind: 'automation', workflowRunId: 'replacement-workflow-run' },
            });
        } finally {
            release.resolve();
            session.requestStore.dispose();
        }
    });

    it('D3-R12-AUTHORITY: does not relabel a present_user answer from untrusted body automationAttribution and blocks Workflow from lasting person-only questions', async () => {
        const session = new QuestionSession();
        new QuestionHandler(session as never);
        const raised = await session.call({ ...form, mode: 'wait' }, origin);
        expect(raised).toMatchObject({ ok: true });
        const requestId = Object.keys(session.state.requests ?? {})[0]!;
        const answer = session.rpcHandlerManager.handlers.get('session.user_action.answer');
        expect(await answer?.({
            id: requestId,
            approved: true,
            answers: { revision: ['main'] },
            automationAttribution: {
                workflowRunId: 'spoofed-run',
            },
        }, {
            signal: new AbortController().signal,
            callerAuthority: 'present_user',
            authorization: {
                kind: 'session.permission.respond',
                sessionId: session.sessionId,
                actor: { kind: 'accountUser', accountId: 'acct-owner', relationship: 'owner' },
            },
        })).toBeUndefined();
        expect(session.state.completedRequests?.[requestId]).toMatchObject({
            status: 'approved',
            permissionDecisionActorV1: {
                kind: 'accountUser',
                accountId: 'acct-owner',
                relationship: 'owner',
            },
            answeredBy: {
                kind: 'person',
                accountId: 'acct-owner',
            },
        });

        // A lasting person-only question must refuse verified Workflow callers with present_user_required.
        const lastingSession = new QuestionSession();
        new QuestionHandler(lastingSession as never);
        const raisedLasting = await lastingSession.call({ ...form, lasting: true, mode: 'wait' }, origin);
        expect(raisedLasting).toMatchObject({ ok: true });
        const lastingId = Object.keys(lastingSession.state.requests ?? {})[0]!;
        const lastingAnswer = lastingSession.rpcHandlerManager.handlers.get('session.user_action.answer');
        expect(await lastingAnswer?.({
            id: lastingId,
            approved: true,
            answers: { revision: ['main'] },
        }, {
            signal: new AbortController().signal,
            callerAuthority: 'account_automation',
            localActionContext: {
                authority: 'account_automation',
                actionCaller: {
                    kind: 'workflowRun',
                    runId: 'wf-run-99',
                    workflowId: 'wf-def',
                    authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
                },
            },
            authorization: {
                kind: 'session.permission.respond',
                sessionId: lastingSession.sessionId,
                actor: { kind: 'accountUser', accountId: 'acct-owner', relationship: 'owner' },
            },
        })).toMatchObject({
            ok: false,
            errorCode: 'present_user_required',
        });
    });
});
