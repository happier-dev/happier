import * as React from 'react';
import { Text, View } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';

import { questionSet, useQuestionSet, type QuestionSetMember } from '@/components/tools/renderers/workflow/questionSet';
import { retainQuestionForm } from '@/components/tools/renderers/workflow/useQuestionForm';
import { renderScreen } from '@/dev/testkit';
import type { CustomModalChromeConfig } from '@/modal/types';
import { captureServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { t } from '@/text';
import { AnswerTogetherSheet } from './AnswerTogetherSheet';

const execute = vi.hoisted(() => vi.fn());
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(),
    createFrontDoorActionExecute: () => execute,
}));

const scope = { serverId: 'answer-together-sheet', accountId: 'answer-together-person' };
function member(key: string): QuestionSetMember {
    return { key, address: { serverId: scope.serverId, sessionId: 'asking-session' }, sessionTitle: 'Asking Session',
        request: { kind: 'user_action', tool: 'AskUserQuestion', id: key, createdAt: 123,
            arguments: { questions: [{ question: 'Where?' }] } } };
}

function Sheet({ closeOnSend, onSent, onClose = () => {}, view = 'one' }: Readonly<{ closeOnSend?: boolean; onSent?: () => void; onClose?: () => void; view?: 'one' | 'check' }>) {
    const set = useQuestionSet();
    const [chrome, setChrome] = React.useState<CustomModalChromeConfig | null>(null);
    const close = React.useRef(onClose).current;
    return <>
        <AnswerTogetherSheet set={set} setChrome={setChrome} initialView={view} onClose={close} closeOnSend={closeOnSend} onSent={onSent}
            renderQuestion={entry => <View testID={`question:${entry.key}`} />} onOpenAsker={() => {}} />
        {chrome?.kind === 'card' ? <><Text testID="window-title">{chrome.title}</Text>{chrome.footer}</> : null}
    </>;
}

function type(row: QuestionSetMember, text: string) {
    const form = retainQuestionForm(scope, row.address.sessionId, row.request);
    form.update(state => ({ ...state, freeformAnswers: new Map([[0, text]]) }));
    form.dispose();
}

afterEach(async () => {
    await React.act(async () => { questionSet.close(); });
    execute.mockReset();
});

it('skips in the walk, sends the ready rows from the list, sends only the refusal again, and adds arrivals only on request', async () => {
    captureServerCredentialAccountScopeLifetime({ kind: 'bound', scope });
    const [skipped, sent, refused, arrival] = ['skipped', 'sent', 'refused', 'arrival'].map(member) as [QuestionSetMember, QuestionSetMember, QuestionSetMember, QuestionSetMember];
    questionSet.start([skipped, sent, refused]);
    questionSet.syncOpen([skipped, sent, refused]);
    for (const row of [sent, refused]) type(row, row.key);
    execute.mockImplementation(async (_actionId, input) => input.requestId === refused.key
        ? { ok: false, errorCode: 'permission_response_rejected', error: 'The answer was refused' }
        : { ok: true, result: { ok: true } });
    const screen = await renderScreen(<Sheet />);
    await screen.pressByTestIdAsync('answer-together.skip');
    expect(questionSet.readState().entries[0]?.skipped).toBe(true);
    await screen.pressByTestIdAsync('answer-together.next');
    await screen.pressByTestIdAsync('answer-together.next');
    // In the list the skipped question stands with its choices like the others.
    expect(screen.findByTestId('question:skipped')).toBeTruthy();
    expect(questionSet.readState().entries[0]?.skipped).toBe(false);

    await screen.pressByTestIdAsync('answer-together.send');
    expect(execute.mock.calls.map(([, input]) => input.requestId)).toEqual([sent.key, refused.key]);
    expect(screen.findByTestId('answer-together.settled:sent')).toBeTruthy();
    // A refused answer can still be changed where it stands, and counts among what stays open.
    expect(screen.findByTestId('question:refused')).toBeTruthy();
    const note = () => screen.findByTestId('answer-together.note')?.props.children;
    expect(note()).toBe(t('answerTogether.staysOpen', { count: 2 }));
    execute.mockResolvedValue({ ok: true, result: { ok: true } });
    await screen.pressByTestIdAsync('answer-together.try-again:refused');
    expect(execute.mock.calls.map(([, input]) => input.requestId)).toEqual([sent.key, refused.key, refused.key]);
    expect(note()).toBe(t('answerTogether.staysOpen', { count: 1 }));

    await React.act(async () => { questionSet.syncOpen([skipped, sent, refused, arrival]); });
    expect(screen.findByTestId('answer-together.row:arrival')).toBeFalsy();
    await screen.pressByTestIdAsync('one-by-one.add-arrived');
    expect(screen.findByTestId('question:arrival')).toBeTruthy();
    expect(execute).toHaveBeenCalledTimes(3);
});

it('offers Send, never a result over everything, while an answer is still to go', async () => {
    captureServerCredentialAccountScopeLifetime({ kind: 'bound', scope });
    const [closed, open, later] = ['closed-early', 'still-open', 'answered-later'].map(member) as [QuestionSetMember, QuestionSetMember, QuestionSetMember];
    questionSet.start([closed, open, later]);
    questionSet.syncOpen([closed, open, later]);
    type(open, 'Here');
    const screen = await renderScreen(<Sheet view="check" />);
    const title = () => screen.findByTestId('window-title')?.props.children;
    const whole = title();
    await React.act(async () => { questionSet.syncOpen([open, later]); });
    expect(questionSet.readState().entries[0]?.outcome).toBe('replaced');
    expect(screen.findByTestId('answer-together.done')).toBeFalsy();
    execute.mockResolvedValue({ ok: true, result: { ok: true } });
    await screen.pressByTestIdAsync('answer-together.send');
    expect(execute).toHaveBeenCalledTimes(1);
    expect(screen.findByTestId('answer-together.done')).toBeTruthy();

    // One more answer after that: the window offers to send it and still names what it holds, not what went out.
    await React.act(async () => { type(later, 'There'); });
    expect(screen.findByTestId('answer-together.send')).toBeTruthy();
    expect(screen.findByTestId('answer-together.done')).toBeFalsy();
    expect(title()).toEqual(whole);
});

it('closes on Send when the Inbox behind it shows the results, and lets the picked rows go', async () => {
    captureServerCredentialAccountScopeLifetime({ kind: 'bound', scope });
    const row = member('from-the-inbox');
    questionSet.start([row, member('left-open')]);
    type(row, 'Here');
    execute.mockResolvedValue({ ok: true, result: { ok: true } });
    const onClose = vi.fn();
    let picked = true;
    const screen = await renderScreen(<Sheet view="check" closeOnSend onSent={() => { picked = false; }} onClose={onClose} />);
    expect(picked).toBe(true);
    await screen.pressByTestIdAsync('answer-together.send');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(picked).toBe(false);
    expect(questionSet.readState().entries.map(entry => entry.outcome)).toEqual(['sent', null]);
});
