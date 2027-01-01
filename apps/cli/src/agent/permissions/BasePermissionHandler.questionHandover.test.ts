import { describe, expect, it } from 'vitest';
import { readPendingNativeAnswerV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import type { AgentState } from '@/api/types';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { ProviderEnforcedPermissionHandler } from './providerEnforced/handler';
import { ServerBoundPermissionRpcHandlerManager } from './testkit/serverBoundPermissionRpcHandlerManager';
import type { QuestionSessionSnapshot } from './sessionQuestionManager';

const occurrence = { id: 'question', turnId: 'turn-1', requestCreatedAt: 100 };
const answers = { 'Which picture?': ['The red one'] };
const sam = (localId: string) => ({ to: { kind: 'person', accountId: 'sam' }, message: { localId, discussionId: 'talk' } });
const bot = (localId: string) => ({ to: { kind: 'session', sessionId: 'bot' }, message: { localId } });

/** The authenticated Session read and the Home's transport are the boundaries; admission, custody and the store are real. */
function askingComputer(facts: Readonly<Record<string, unknown>> = {}, isSecret = false, lifetime?: 'occurrence') {
    const { questionKind, ...questionV1 } = { questionKind: 'pictures', ...facts };
    const snapshot = (sessionId: string, accountId: string): QuestionSessionSnapshot => ({ sessionId, accountId,
        managerSessionId: null, managerPolicy: null, available: true, answersWorkerQuestions: false });
    const sessions = new Map([snapshot('asker', 'alex'), snapshot('bot', 'alex'), snapshot('other-bot', 'alex'), snapshot('sams-bot', 'sam')]
        .map(row => [row.sessionId, row]));
    let onLeadChange: ((previousManagerSessionId: string | null) => Promise<void>) | undefined;
    let applyKept!: (answer: unknown, params: unknown) => Promise<string>;
    const session = {
        sessionId: 'asker',
        rpcHandlerManager: new ServerBoundPermissionRpcHandlerManager('asker'),
        agentState: { completedRequests: {}, requests: { question: {
            tool: 'AskUserQuestion', kind: 'user_action', createdAt: 100, turnId: 'turn-1',
            arguments: { questions: [{ question: 'Which picture?', options: [{ label: 'The red one' }, { label: 'The blue one' }], multiSelect: false, isSecret }] },
            questionV1: { mode: 'wait', lasting: false, ...questionV1 }, questionKind, currentHandler: { kind: 'person' },
            ...(lifetime && { lifetime, owner: { kind: 'plugin', pluginId: 'agent' } }),
        } } } as AgentState,
        getAgentStateSnapshot() { return this.agentState; },
        getMetadataSnapshot: () => null,
        updateAgentState(update: (state: AgentState) => AgentState) { this.agentState = update(this.agentState); },
        async updateAgentStateRequestSettlement(update: (state: AgentState) => AgentState) { this.updateAgentState(update); },
        readQuestionSessionSnapshot: async (id: string) => sessions.get(id) ?? null,
        subscribeQuestionManagerChanged(listener: NonNullable<typeof onLeadChange>) {
            onLeadChange = listener;
            return () => { onLeadChange = undefined; };
        },
        bindPendingNativeAnswerHandler(handler: typeof applyKept) { applyKept = handler; },
    };
    const handler = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Handover]' });
    const rpc = session.rpcHandlerManager.handlers.get('session.user_action.answer')!;
    const authorization = (accountId: string) => ({ kind: 'session.permission.respond' as const, sessionId: 'asker',
        actor: { kind: 'accountUser' as const, accountId, relationship: accountId === 'alex' ? 'owner' as const : 'sharedApprover' as const } });
    const person = (accountId: string): RpcHandlerContext => ({ signal: new AbortController().signal,
        callerAuthority: 'present_user', authorization: authorization(accountId) });
    const agent = (sessionId: string, accountId = 'alex'): RpcHandlerContext => ({ signal: new AbortController().signal,
        authorization: authorization(accountId), sessionActionOrigin: { v: 1,
            caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 }, sourceTurnId: 'bot-turn',
            callerPermissionMode: 'default', requestId: 'bot-action' } });
    return {
        rpc, person, agent,
        setLead: async (id: string, previous: string | null) => {
            sessions.set('asker', { ...sessions.get('asker')!, managerSessionId: id, managerPolicy: { preset: 'everything' } });
            sessions.set(id, { ...sessions.get(id)!, answersWorkerQuestions: true });
            await onLeadChange?.(previous);
        },
        rejoin: () => handler.handleToolCall(occurrence.id, 'AskUserQuestion', session.agentState.requests!.question!.arguments, { turnId: occurrence.turnId }),
        kept: (accountId: string, params: unknown) => {
            const storedFrame = JSON.stringify({ localId: 'a'.repeat(32), method: RPC_METHODS.SESSION_USER_ACTION_ANSWER,
                content: { t: 'plain', v: params }, authorization: authorization(accountId) });
            const received = readPendingNativeAnswerV1(JSON.parse(storedFrame));
            if (received?.content.t !== 'plain') throw new Error('Expected a stored plaintext answer frame');
            return applyKept(received, received.content.v);
        },
        restart: () => handler.cancelByPlugin('agent', 'agent_runtime_replaced'),
        stop: () => handler.reset({ scope: 'foreground' }),
        reopen: () => new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Resumed question]' }),
        reconnect: () => {
            const reconnected = { ...session, rpcHandlerManager: new ServerBoundPermissionRpcHandlerManager('asker'),
                agentState: structuredClone(session.agentState),
                updateAgentState(update: (state: AgentState) => AgentState) {
                    this.agentState = update(this.agentState);
                    session.agentState = this.agentState;
                },
            };
            handler.updateSession(reconnected as never);
            return reconnected.rpcHandlerManager.handlers.get(RPC_METHODS.SESSION_USER_ACTION_ANSWER)!;
        },
        holder: () => session.agentState.requests?.question?.currentHandler,
        settled: () => session.agentState.completedRequests?.question,
    };
}

const replaced = { ok: false, errorCode: 'permission_request_not_found' };
const give = (handover: unknown, handoverLocalId?: string) => ({ ...occurrence, disposition: 'hand_over', handover, ...(handoverLocalId ? { handoverLocalId } : {}) });
const takeBack = (handoverLocalId: string) => ({ ...occurrence, disposition: 'take_back', handoverLocalId });
const answer = (handoverLocalId?: string) => ({ ...occurrence, approved: true, answers, ...(handoverLocalId ? { handoverLocalId } : {}) });

describe('giving a waiting question away', () => {
    it('takes nothing from the first giving after a kept take back and a second giving to the same person', async () => {
        const computer = askingComputer();
        await expect(computer.rpc(give(sam('note-1')), computer.person('alex'))).resolves.toBeUndefined();
        const first = { kind: 'person', accountId: 'sam', handover: { localId: 'note-1', discussionId: 'talk', byAccountId: 'alex' } };
        expect(computer.holder()).toEqual(first);
        // The giver repeats the same giving after a lost reply.
        await expect(computer.rpc(give(sam('note-1')), computer.person('alex'))).resolves.toBeUndefined();

        // Kept while the computer was away; Sam holds it until the computer applies it.
        await expect(computer.kept('alex', takeBack('note-1'))).resolves.toBe('applied');
        expect(computer.holder()).toMatchObject({ kind: 'person', retiredHandoverLocalId: 'note-1' });
        await expect(computer.rpc(give(sam('note-1')), computer.person('alex'))).resolves.toMatchObject({ errorCode: 'question_handover_taken_back' });
        await expect(computer.kept('alex', give(sam('note-2'), 'note-1'))).resolves.toBe('applied');
        const second = { ...first, handover: { ...first.handover, localId: 'note-2' } };
        const declineFirst = { ...occurrence, approved: false, handoverLocalId: 'note-1' };

        await expect(computer.kept('alex', give(sam('note-1')))).resolves.toBe('question_handover_taken_back');
        await expect(computer.rpc(answer('note-1'), computer.person('sam'))).resolves.toMatchObject(replaced);
        await expect(computer.rpc(declineFirst, computer.person('sam'))).resolves.toMatchObject(replaced);
        await expect(computer.kept('sam', declineFirst)).resolves.toBe('permission_request_not_found');
        await expect(computer.rpc(takeBack('note-1'), computer.person('alex'))).resolves.toMatchObject(replaced);
        await expect(computer.rpc(give(bot('late')), computer.person('alex'))).resolves.toMatchObject(replaced);
        await expect(computer.kept('sam', answer('note-1'))).resolves.toBe('permission_request_not_found');
        await expect(computer.kept('alex', takeBack('note-1'))).resolves.toBe('permission_request_not_found');
        await expect(computer.rpc({ ...takeBack('note-2'), requestCreatedAt: 99 }, computer.person('alex'))).resolves.toMatchObject(replaced);
        await expect(computer.rpc({ ...takeBack('note-2'), turnId: 'turn-0' }, computer.person('alex'))).resolves.toMatchObject(replaced);
        expect(computer.holder()).toMatchObject(second);
        await expect(computer.kept('alex', takeBack('note-2'))).resolves.toBe('applied');
        await expect(computer.kept('alex', give(sam('note-1')))).resolves.toBe('question_handover_taken_back');
        expect(computer.holder()).toEqual({ kind: 'person', retiredHandoverLocalId: 'note-2' });
        expect(computer.settled()).toBeUndefined();
        await expect(computer.rpc(answer(), computer.person('sam'))).resolves.toBeUndefined();
        expect(computer.settled()?.answeredBy).toEqual({ kind: 'person', accountId: 'sam' });
    });

    it('refuses live and kept custody changes from a shared approver', async () => {
        const computer = askingComputer();
        await computer.rpc(give(sam('first')), computer.person('alex'));
        const holder = computer.holder();
        for (const change of [takeBack('first'), give(sam('second'), 'first')]) {
            await expect(computer.rpc(change, computer.person('sam'))).resolves.toMatchObject({
                ok: false, errorCode: 'present_user_required',
            });
            await expect(computer.kept('sam', change)).resolves.toBe('permission_response_invalid');
            expect(computer.holder()).toEqual(holder);
        }
    });

    it('accepts a retry of the active ID and refuses a different message with that ID', async () => {
        const computer = askingComputer();
        const handover = sam('active');
        await computer.rpc(give(handover), computer.person('alex'));
        const holder = computer.holder();
        await expect(computer.kept('alex', give(handover))).resolves.toBe('applied');
        const changed = { ...handover, message: { ...handover.message, discussionId: 'other-talk' } };
        await expect(computer.rpc(give(changed, 'active'), computer.person('alex'))).resolves.toMatchObject(replaced);
        expect(computer.holder()).toEqual(holder);
    });

    it('recovers only the exact holder’s kept answer from the question closed by restart', async () => {
        const computer = askingComputer({}, false, 'occurrence');
        await computer.rpc(give(sam('first')), computer.person('alex'));
        await computer.rpc(takeBack('first'), computer.person('alex'));
        await computer.rpc(give(sam('second'), 'first'), computer.person('alex'));
        await computer.restart();
        expect(computer.settled()).toMatchObject({ status: 'canceled', reason: 'agent_runtime_replaced' });
        await expect(computer.kept('sam', answer('first'))).resolves.toBe('permission_request_not_found');
        await expect(computer.kept('alex', answer('second'))).resolves.toBe('permission_request_not_found');
        await expect(computer.kept('sam', { ...answer('second'), requestCreatedAt: 99 })).resolves.toBe('permission_request_not_found');
        expect(computer.settled()?.status).toBe('canceled');
        await expect(computer.kept('sam', answer('second'))).resolves.toBe('applied');
        await expect(computer.kept('sam', answer('second'))).resolves.toBe('applied');
        expect(computer.settled()).toMatchObject({
            status: 'approved', answeredBy: { kind: 'person', accountId: 'sam' }, structuredAnswersV1: answers,
            responseTarget: { kind: 'session_question_answer' },
        });
    });

    it('sends the exact kept answer to the Session after Stop closed its question', async () => {
        const computer = askingComputer({}, false, 'occurrence');
        await computer.stop();
        expect(computer.settled()).toMatchObject({ status: 'canceled', reason: 'Foreground turn stopped' });
        computer.reopen();

        await expect(computer.kept('alex', { ...answer(), requestCreatedAt: 99 })).resolves.toBe('permission_request_not_found');
        await expect(computer.kept('alex', answer())).resolves.toBe('applied');
        await expect(computer.kept('alex', answer())).resolves.toBe('applied');
        expect(computer.settled()).toMatchObject({ status: 'approved', structuredAnswersV1: answers,
            responseTarget: { kind: 'session_question_answer', sessionId: 'asker', sourceTurnId: occurrence.turnId },
        });
    });

    it.each(['sam first', 'owner first'] as const)('rejects a recalled answer and accepts the owner answer (%s)', async order => {
        const computer = askingComputer();
        await computer.rpc(give(sam('note')), computer.person('alex'));
        await computer.rpc(takeBack('note'), computer.person('alex'));
        const bySam = () => computer.rpc(answer('note'), computer.person('sam'));
        const byOwner = () => computer.rpc(answer(), computer.person('alex'));
        if (order === 'sam first') await expect(bySam()).resolves.toMatchObject(replaced);
        await expect(byOwner()).resolves.toBeUndefined();
        if (order === 'owner first') await expect(bySam()).resolves.toMatchObject(replaced);
        expect(computer.settled()).toMatchObject({ answeredBy: { kind: 'person', accountId: 'alex' } });
    });

    it.each(['sam first', 'owner first'] as const)('counts one of two racing answers and names its author (%s)', async order => {
        const computer = askingComputer();
        await computer.rpc(give(sam('note')), computer.person('alex'));
        const bySam = () => computer.rpc(answer('note'), computer.person('sam'));
        const byOwner = () => computer.rpc(answer(), computer.person('alex'));
        const [won, lost] = await Promise.all(order === 'sam first' ? [bySam(), byOwner()] : [byOwner(), bySam()]);
        expect(won).toBeUndefined();
        expect(lost).toMatchObject(replaced);
        expect(computer.settled()).toMatchObject({ status: 'approved',
            answeredBy: { kind: 'person', accountId: order === 'sam first' ? 'sam' : 'alex' } });
        expect(computer.settled()?.answeredBy).not.toHaveProperty('handover');
    });

    it.each([
        { selected: sam('selected-person'), answerBy: 'person' },
        { selected: bot('selected-session'), answerBy: 'session' },
    ] as const)('leaves the deliberately selected $answerBy in charge after a lead move', async ({ selected, answerBy }) => {
        const computer = askingComputer();
        await computer.setLead('bot', null);
        await expect(computer.rpc(give(selected), computer.person('alex'))).resolves.toBeUndefined();
        const holder = computer.holder();
        await computer.setLead('other-bot', 'bot');
        expect(computer.holder()).toEqual(holder);
        const actor = answerBy === 'person' ? computer.person('sam') : computer.agent('bot');
        await expect(computer.rpc(answer(selected.message.localId), actor)).resolves.toBeUndefined();
        expect(computer.settled()).toMatchObject({ answeredBy: { kind: answerBy } });
    });

    it('settles a given question once in either race order with an Agent and passes up a third giving once after reconnect', async () => {
        for (const winner of ['agent', 'giver', 'pass-up'] as const) {
            const computer = askingComputer();
            const invitation = bot('agent-invitation');
            await expect(computer.rpc(give(invitation), computer.person('alex'))).resolves.toBeUndefined();
            const actor = computer.agent('bot');
            if (winner === 'pass-up') {
                const respond = computer.reconnect();
                expect(computer.holder()).toMatchObject({ kind: 'session', sessionId: 'bot' });
                const passUp = { id: occurrence.id, disposition: 'pass_up', handoverLocalId: invitation.message.localId };
                expect(await respond(passUp, actor)).toBeUndefined();
                expect(await respond(passUp, actor)).toMatchObject(replaced);
                expect(computer.holder()).toEqual({ kind: 'person', retiredHandoverLocalId: invitation.message.localId });
                expect(computer.settled()).toBeUndefined();
                continue;
            }

            const agentAnswer = { ...answer(invitation.message.localId), answers: { 'Which picture?': ['The blue one'] } };
            const giverAnswer = answer();
            const [accepted, refused] = await Promise.all(winner === 'agent'
                ? [computer.rpc(agentAnswer, actor), computer.rpc(giverAnswer, computer.person('alex'))]
                : [computer.rpc(giverAnswer, computer.person('alex')), computer.rpc(agentAnswer, actor)]);
            expect(accepted).toBeUndefined();
            expect(refused).toMatchObject(replaced);
            expect(computer.settled()).toMatchObject({
                status: 'approved',
                answeredBy: winner === 'agent' ? { kind: 'session', sessionId: 'bot' } : { kind: 'person', accountId: 'alex' },
                structuredAnswersV1: winner === 'agent' ? agentAnswer.answers : giverAnswer.answers,
            });
            expect(computer.holder()).toBeUndefined();
        }
    });

    it('lets only the named Bot answer, with the message it got, and keeps it as the author', async () => {
        const computer = askingComputer();
        await computer.rpc(give(bot('ask-bot')), computer.person('alex'));
        await expect(computer.rpc(answer('ask-bot'), computer.agent('other-bot'))).resolves.toMatchObject({ ok: false, errorCode: 'present_user_required' });
        await expect(computer.rpc(answer('earlier'), computer.agent('bot'))).resolves.toMatchObject(replaced);
        await expect(computer.rpc(answer(), computer.agent('bot'))).resolves.toMatchObject(replaced);
        expect(computer.settled()).toBeUndefined();
        await expect(computer.rpc(answer('ask-bot'), computer.agent('bot'))).resolves.toBeUndefined();
        expect(computer.settled()).toMatchObject({ answeredBy: { kind: 'session', sessionId: 'bot' } });
        expect(computer.settled()?.answeredBy).not.toHaveProperty('handover');
    });

    it('keeps a marked question open after a Bot handover is refused and lets an eligible person answer', async () => {
        const computer = askingComputer({}, true);
        const change = give(bot('private-question'));
        await expect(computer.rpc(change, computer.person('alex'))).resolves.toMatchObject({
            ok: false, errorCode: 'present_user_required', failureCause: { errorCode: 'question_secret' },
        });
        await expect(computer.kept('alex', change)).resolves.toBe('question_secret');
        expect(computer.holder()).toEqual({ kind: 'person' });
        expect(computer.settled()).toBeUndefined();

        const pending = computer.rejoin();
        await expect(computer.rpc(give(sam('private-note')), computer.person('alex'))).resolves.toBeUndefined();
        await expect(computer.rpc(answer('private-note'), computer.person('sam'))).resolves.toBeUndefined();
        await expect(pending).resolves.toMatchObject({ decision: 'approved', answers });
        expect(computer.settled()).toMatchObject({ status: 'approved', answeredBy: { kind: 'person', accountId: 'sam' },
            structuredAnswersV1: {} });
        expect(computer.holder()).toBeUndefined();
    });

    it('returns a declined question to the person and never lets an agent give one away', async () => {
        const computer = askingComputer();
        await computer.rpc(give(bot('ask-bot')), computer.person('alex'));
        await expect(computer.rpc(give(bot('mine'), 'ask-bot'), computer.agent('bot'))).resolves.toMatchObject({ ok: false, errorCode: 'present_user_required' });
        await expect(computer.rpc(takeBack('ask-bot'), { ...computer.person('alex'), callerAuthority: 'account_automation' }))
            .resolves.toMatchObject({ ok: false, errorCode: 'present_user_required' });
        await expect(computer.rpc({ id: 'question', disposition: 'pass_up' }, computer.agent('bot'))).resolves.toMatchObject(replaced);
        expect(computer.holder()).toMatchObject({ kind: 'session', sessionId: 'bot' });
        await expect(computer.rpc({ id: 'question', disposition: 'pass_up', handoverLocalId: 'ask-bot' }, computer.agent('bot'))).resolves.toBeUndefined();
        expect(computer.holder()).toMatchObject({ kind: 'person', retiredHandoverLocalId: 'ask-bot' });
        await expect(computer.kept('alex', give(bot('ask-bot')))).resolves.toBe('question_handover_taken_back');
    });

    it.each([
        ['a lasting question', { lasting: true }, bot('m'), 'alex', 'question_lasting'],
        ['a question about money', { questionKind: 'money' }, bot('m'), 'alex', 'question_money'],
        ['a question without a recorded kind', { questionKind: undefined }, bot('m'), 'alex', 'question_kind_unknown'],
        ['a customer message', { questionKind: 'customer_message' }, bot('m'), 'alex', 'question_customer_message'],
        ["another Account's Bot", {}, { ...bot('m'), to: { kind: 'session', sessionId: 'sams-bot' } }, 'alex', undefined],
        ["the owner's Bot when a guest gives", {}, bot('m'), 'sam', undefined],
        ['the asking Session itself', {}, { ...bot('m'), to: { kind: 'session', sessionId: 'asker' } }, 'alex', undefined],
    ] as const)('does not give %s to an agent', async (_case, questionV1, handover, giver, code) => {
        const computer = askingComputer(questionV1);
        await expect(computer.rpc(give(handover), computer.person(giver))).resolves.toMatchObject({
            ok: false, errorCode: 'present_user_required', ...(code ? { failureCause: { errorCode: code } } : {}),
        });
        await expect(computer.kept(giver, give(handover))).resolves.toBe(code ?? 'permission_response_invalid');
        expect(computer.holder()).toEqual({ kind: 'person' });
    });
});
