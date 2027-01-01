import { afterEach, expect, it, vi } from 'vitest';

import { SESSION_USER_ACTION_ANSWER_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { captureServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { questionSet, questionSetExclusion, type QuestionSetMember } from './questionSet';

const execute = vi.hoisted(() => vi.fn());
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(),
    // Replace the Action transport. Session actions, payload construction and result decoding stay on their normal path.
    createFrontDoorActionExecute: () => execute,
}));

const scope = { serverId: 'question-set-home', accountId: 'question-set-account' };
const success = { ok: true, result: { ok: true } };

function member(index: number, version = 1): QuestionSetMember {
    const id = `question-${index}`;
    return {
        key: `${id}:${version}`,
        address: { serverId: scope.serverId, sessionId: `session-${index === 2 ? 1 : index}` },
        sessionTitle: `Session ${index}`,
        request: {
            id, tool: 'AskUserQuestion', kind: 'user_action', turnId: `turn-${version}`, createdAt: version,
            arguments: { questions: [{ question: 'Where?' }, ...(index === 1 ? [{ question: 'When?' }] : [])] },
        },
    };
}

function publishReceipt(member: QuestionSetMember, createdAt = member.request.createdAt) {
    const { request } = member;
    const session = createSessionFixture({ id: member.address.sessionId, serverId: scope.serverId, agentState: {
        requests: {}, completedRequests: {
            [request.id]: { tool: request.tool, arguments: request.arguments, status: 'approved',
                createdAt: createdAt ?? undefined, turnId: request.turnId, completedAt: 3 },
        },
    } });
    storage.setState(state => ({ sessions: { ...state.sessions, [session.id]: session } }));
}

afterEach(() => {
    questionSet.close();
    execute.mockReset();
});

it('sends independent answers from ten held drafts, retries only the refusal, and waits for the Home receipt', async () => {
    captureServerCredentialAccountScopeLifetime({ kind: 'bound', scope });
    const members = Array.from({ length: 10 }, (_, index) => member(index + 1));
    const elsewhere = member(11);
    const [first, second, refused, replaced, asleep] = members;
    const updated = member(4, 2);
    questionSet.start(members, first.key);
    questionSet.syncOpen([...members, elsewhere]);
    expect(questionSet.readState().entries.map(entry => entry.key)).toEqual(members.map(entry => entry.key));

    const { retainQuestionForm } = await import('./useQuestionForm');
    for (const [index, item] of members.entries()) {
        const form = retainQuestionForm(scope, item.address.sessionId, item.request);
        form.update(state => ({ ...state, freeformAnswers: new Map([
            [0, `  Draft ${index + 1}  `], ...(index === 0 ? [[1, 'Tomorrow'] as const] : []),
        ]) }));
        form.dispose();
    }
    const row = (item: QuestionSetMember) => questionSet.readState().entries.find(entry => entry.key === item.key);
    expect(row(first)).toMatchObject({ answered: 2, total: 2, ready: true, words: ['Draft 1', 'Tomorrow'] });
    questionSet.skip(first.key);
    questionSet.next();
    questionSet.previous();
    expect(row(first)?.skipped).toBe(false);

    questionSet.go(replaced.key);
    publishReceipt(elsewhere);
    questionSet.syncOpen([...members.filter(item => item !== replaced), updated]);
    expect(questionSet.readState()).toMatchObject({ currentKey: replaced.key, arrivals: [updated] });
    expect(row(elsewhere)).toBeUndefined();
    expect(row(replaced)).toMatchObject({ outcome: 'replaced', heldText: ['  Draft 4  '], ready: false });

    let finishFirst!: (result: typeof success) => void;
    const firstAnswer = new Promise<typeof success>(resolve => { finishFirst = resolve; });
    execute.mockImplementation(async (_actionId, input) => {
        if (input.requestId === first.request.id) return await firstAnswer;
        if (input.requestId === refused.request.id) {
            return { ok: false, errorCode: 'permission_response_rejected', error: 'The answer was refused' };
        }
        if (input.requestId === asleep.request.id) return { ok: true, result: { ok: true, pendingAnswerLocalId: 'retained' } };
        return success;
    });
    const sending = questionSet.send();
    await vi.waitFor(() => {
        expect(row(second)?.outcome).toBe('sent');
        expect(row(asleep)?.outcome).toBe('waiting');
    });
    await questionSet.send([first.key, second.key, asleep.key]);
    expect(row(first)?.sending).toBe(true);
    // The asker took the answer, so its question left the open list before its own reply came back.
    questionSet.syncOpen([...members.filter(item => item !== replaced && item !== first), updated]);
    expect(row(first)).toMatchObject({ sending: true, outcome: null });
    finishFirst(success);
    await sending;

    expect(row(first)?.outcome).toBe('sent');
    expect(row(refused)?.outcome).toEqual({ failure: expect.any(String) });
    expect(execute.mock.calls).toEqual(members.filter(item => item !== replaced).map(item => [
        SESSION_USER_ACTION_ANSWER_ACTION_ID_V1, {
            sessionId: item.address.sessionId,
            requestId: item.request.id,
            turnId: item.request.turnId,
            requestCreatedAt: item.request.createdAt,
            answers: [{ question: 'Where?', values: [`Draft ${members.indexOf(item) + 1}`] },
                ...(item === first ? [{ question: 'When?', values: ['Tomorrow'] }] : [])],
        },
        { surface: 'ui', defaultSessionId: item.address.sessionId, serverId: scope.serverId, expectedAccountId: scope.accountId },
    ]));

    execute.mockImplementation(async () => success);
    await questionSet.send();
    expect(execute.mock.calls.slice(-1)[0]?.[1]).toMatchObject({ requestId: refused.request.id });
    expect(execute).toHaveBeenCalledTimes(10);
    expect(row(asleep)?.outcome).toBe('waiting');

    publishReceipt(asleep, 2);
    questionSet.syncOpen([...members.filter(item => item !== replaced && item !== asleep), updated]);
    expect(row(asleep)?.outcome).toBe('waiting');
    publishReceipt(asleep);
    expect(row(asleep)?.outcome).toBe('sent');

    questionSet.includeArrivals();
    expect(row(updated)).toMatchObject({ words: [''], ready: false });
    questionSet.close();
    questionSet.start([updated, replaced], replaced.key);
    expect(row(updated)?.words).toEqual(['']);
    expect(row(replaced)?.words).toEqual(['Draft 4']);
});

it('says that an unconfirmed answer arrived once its question is settled with it, and never that it stayed here', async () => {
    captureServerCredentialAccountScopeLifetime({ kind: 'bound', scope });
    const [item, other] = [member(21), member(22)];
    const { retainQuestionForm } = await import('./useQuestionForm');
    questionSet.start([item, other]);
    for (const { address, request } of [item, other]) {
        const form = retainQuestionForm(scope, address.sessionId, request);
        form.update(state => ({ ...state, freeformAnswers: new Map([[0, 'Yes']]) }));
        form.dispose();
    }
    execute.mockImplementation(async () => ({ ok: false, errorCode: 'outcome_unknown', error: 'The reply was lost' }));
    await questionSet.send();
    const outcome = (key: string) => questionSet.readState().entries.find(entry => entry.key === key)?.outcome;
    expect(outcome(item.key)).toBe('unconfirmed');

    questionSet.syncOpen([other]);
    expect(outcome(item.key)).toBe('unconfirmed');
    publishReceipt(item);
    expect(outcome(item.key)).toBe('sent');
    expect(outcome(other.key)).toBe('unconfirmed');
});

it('keeps a prepared answer and a waiting arrival while their computer is away, and closes the question once it is settled', () => {
    captureServerCredentialAccountScopeLifetime({ kind: 'bound', scope });
    const [prepared, arrival] = [member(21), member(22)];
    const publishAway = (item: QuestionSetMember) => {
        const { request } = item;
        const session = createSessionFixture({ id: item.address.sessionId, serverId: scope.serverId, active: false, agentState: {
            requests: { [request.id]: { tool: request.tool, arguments: request.arguments, createdAt: request.createdAt ?? undefined, turnId: request.turnId } },
            completedRequests: {},
        } });
        storage.setState(state => ({ sessions: { ...state.sessions, [session.id]: session } }));
    };
    questionSet.start([prepared]);
    questionSet.syncOpen([prepared]);
    questionSet.syncOpen([prepared, arrival]);

    publishAway(prepared);
    publishAway(arrival);
    questionSet.syncOpen([]);
    expect(questionSet.readState()).toMatchObject({ entries: [{ key: prepared.key, outcome: null }], arrivals: [arrival] });

    publishReceipt(prepared);
    questionSet.syncOpen([arrival]);
    expect(questionSet.readState().entries).toMatchObject([{ outcome: 'replaced' }]);
});

it('leaves a question that gives a Project a key to its own card', () => {
    const { request } = member(1);
    const withKey = { ...request, arguments: {
        projectSecret: { name: 'SHOP_KEY', choiceId: 'give' },
        questions: [{ id: 'key', question: 'Can I have the key?', required: true, selection: 'single', options: [{ id: 'give', label: 'The key' }, { id: 'without', label: 'Go on without' }] }],
    } };
    expect(questionSetExclusion(withKey)).toBe('secret');
});
