import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { questionSet, type QuestionSetMember } from '@/components/tools/renderers/workflow/questionSet';
import { retainQuestionForm } from '@/components/tools/renderers/workflow/useQuestionForm';
import { renderScreen } from '@/dev/testkit';
import { captureServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';

import type { InboxItem } from '../inboxItems';
import type { InboxQuestion } from './inboxQuestions';
import { SettledInboxQuestions, useSettledInboxQuestions } from './settledInboxQuestions';

const execute = vi.hoisted(() => vi.fn());
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(),
    createFrontDoorActionExecute: () => execute,
}));

const scope = { serverId: 'settled-home', accountId: 'settled-person' };
const item = (key: string): InboxItem => ({ key, title: key, producer: 'live', type: 'decision', view: 'needs_you', context: null, createdAt: 0, read: false,
    pageRoute: '/inbox', focus: { id: key, kind: 'session', serverId: scope.serverId }, source: { id: key, kind: 'session', serverId: scope.serverId } });
const question = (itemKey: string): InboxQuestion => ({ itemKey, member: { key: `${itemKey}-question`, sessionTitle: itemKey,
    address: { serverId: scope.serverId, sessionId: itemKey }, request: { kind: 'user_action', tool: 'AskUserQuestion', id: `${itemKey}-question`, createdAt: 1,
        arguments: { questions: [{ question: 'Where?' }] } } } });

let shown: ReturnType<typeof useSettledInboxQuestions> | undefined;
function Inbox({ items, questions, active = true }: Readonly<{ items: readonly InboxItem[]; questions: readonly InboxQuestion[]; active?: boolean }>) {
    shown = useSettledInboxQuestions(items, questions, active);
    return <>{shown.items.flatMap(row => {
        const settled = shown?.rows.get(row.key);
        return settled ? [<SettledInboxQuestions key={row.key} entries={settled.entries} showDivider={false} />] : [];
    })}</>;
}
const answer = (member: QuestionSetMember) => {
    const form = retainQuestionForm(scope, member.address.sessionId, member.request);
    form.update(state => ({ ...state, freeformAnswers: new Map([[0, 'Here']]) }));
    form.dispose();
};

afterEach(async () => {
    await React.act(async () => { questionSet.close(); });
    execute.mockReset();
});

it('keeps a sent answer in the place of its question until the Inbox is left, and offers a refused one again', async () => {
    captureServerCredentialAccountScopeLifetime({ kind: 'bound', scope });
    const items = ['first', 'second', 'third'].map(item);
    const questions = ['first', 'second', 'third'].map(question);
    const screen = await renderScreen(<Inbox items={items} questions={questions} />);
    await React.act(async () => {
        questionSet.start([questions[1]!.member, questions[2]!.member]);
        answer(questions[1]!.member);
        answer(questions[2]!.member);
    });
    expect(shown?.rows.size).toBe(0);
    execute.mockImplementation(async (_actionId, input) => input.requestId === 'second-question' ? { ok: true, result: { ok: true } }
        : { ok: false, errorCode: 'permission_response_rejected', error: 'The answer was refused' });
    await React.act(async () => { await questionSet.send(); });
    // The answered question leaves the list its Home publishes.
    await screen.update(<Inbox items={[items[0]!, items[2]!]} questions={[questions[0]!, questions[2]!]} />);
    expect(shown?.items.map(row => row.key)).toEqual(['first', 'second', 'third']);
    expect([...shown?.rows ?? []].map(([key, row]) => [key, row.alone])).toEqual([['second', true], ['third', true]]);
    expect(screen.findByTestId('answer-together.settled:second-question')).toBeTruthy();

    execute.mockResolvedValue({ ok: true, result: { ok: true } });
    await screen.pressByTestIdAsync('answer-together.try-again:third-question');
    expect(questionSet.readState().entries.map(entry => entry.outcome)).toEqual(['sent', 'sent']);

    await screen.update(<Inbox items={[items[0]!]} questions={[questions[0]!]} active={false} />);
    expect(shown?.items.map(row => row.key)).toEqual(['first']);
    expect(questionSet.readState().entries).toEqual([]);
});
