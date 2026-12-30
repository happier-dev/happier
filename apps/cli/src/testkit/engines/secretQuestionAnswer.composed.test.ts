import { expect, it, vi } from 'vitest';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';

import { withCodexEngine } from './codex';
import { openSession } from './host';

it('delivers a marked answer once and keeps its value out of the Session', () => withCodexEngine(async engine => {
    const answer = ' fixture-secret-value ';
    const ordinary = 'ordinary fixture answer';
    let session = await openSession(engine, 'Ask a question');
    try {
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
        const reply = engine.vendor.requestUserInput([{
            id: 'value',
            header: 'Answer',
            question: 'What value should I use?',
            isSecret: true,
            isOther: true,
            options: null,
        }, {
            id: 'ordinary',
            header: 'Ordinary',
            question: 'What should remain on the card?',
            isSecret: false,
            isOther: true,
            options: null,
        }]);
        await expect(Promise.race([
            reply,
            vi.waitFor(() => expect(session.openAsks).toBe(1)).then(() => 'asked'),
        ])).resolves.toBe('asked');

        await session.answerQuestions!({ answers: { value: [answer], ordinary: [ordinary] } });
        expect(await reply).toEqual({ answers: { value: { answers: [answer] }, ordinary: { answers: [ordinary] } } });
        const before = session.readAppTranscriptSources();
        expect(Object.values(before.agentState.completedRequests ?? {})).toContainEqual(expect.objectContaining({
            structuredAnswersV1: { ordinary: [ordinary] },
            secretAnsweredQuestionIds: ['value'],
        }));
        expect.soft(JSON.stringify(before.agentState).includes(answer.trim()), 'completed request state contains the answer').toBe(false);
        expect.soft(JSON.stringify(before.rows).includes(answer.trim()), 'written transcript contains the answer').toBe(false);
        const liveMessages = reducer(createReducer(), before.rows, before.agentState, [], { mainHistoryStartLoaded: true }).messages;
        expect.soft(JSON.stringify(liveMessages).includes(answer.trim()), 'live transcript projection contains the answer').toBe(false);

        await engine.vendor.say('The answer arrived.');
        await engine.vendor.finishTurn();
        expect(await session.outcome()).toMatchObject({ status: 'completed' });
        session = await session.reopen(null);
        const after = session.readAppTranscriptSources();
        const reopenedMessages = reducer(createReducer(), after.rows, after.agentState, [], { mainHistoryStartLoaded: true }).messages;
        expect(reopenedMessages).toContainEqual(expect.objectContaining({
            tool: expect.objectContaining({ permission: expect.objectContaining({
                questionAnswer: { answers: { ordinary: [ordinary] }, secretAnsweredQuestionIds: ['value'] },
            }) }),
        }));
        expect.soft(JSON.stringify(reopenedMessages).includes(answer.trim()), 'reopened transcript projection contains the answer').toBe(false);
    } finally {
        await session.dispose();
    }
}));

it('withdraws a marked question when its runner leaves and allows a new ask', () => withCodexEngine(async engine => {
    const questions = [{
        id: 'value',
        header: 'Answer',
        question: 'What value should I use?',
        isSecret: true,
        isOther: true,
        options: null,
    }];
    let session = await openSession(engine, 'Ask a question');
    try {
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
        void engine.vendor.requestUserInput(questions);
        await vi.waitFor(() => expect(session.openAsks).toBe(1));
        const [requestId] = Object.keys(session.pendingAsks);

        session = await session.reopen(null);
        expect(session.openAsks).toBe(0);
        const withdrawn = session.readAppTranscriptSources().agentState.completedRequests?.[requestId!];
        expect(withdrawn).toMatchObject({ status: 'canceled' });
        expect(withdrawn?.secretAnsweredQuestionIds).toBeUndefined();

        await session.send('Ask again');
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
        const reply = engine.vendor.requestUserInput(questions);
        await vi.waitFor(() => expect(session.openAsks).toBe(1));
        await session.answerQuestions!({ answers: { value: ['replacement fixture answer'] } });
        expect(await reply).toEqual({ answers: { value: { answers: ['replacement fixture answer'] } } });
    } finally {
        await session.dispose();
    }
}));
