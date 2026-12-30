import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { questionSet, useQuestionSet, type QuestionSetMember } from '@/components/tools/renderers/workflow/questionSet';
import { retainQuestionForm } from '@/components/tools/renderers/workflow/useQuestionForm';
import { renderScreen } from '@/dev/testkit';
import type { CustomModalChromeConfig } from '@/modal/types';
import { captureServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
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

function Sheet({ onSay }: Readonly<{ onSay?: (words: string) => void }>) {
    const set = useQuestionSet();
    const [chrome, setChrome] = React.useState<CustomModalChromeConfig | null>(null);
    const onClose = React.useCallback(() => {}, []);
    return <>
        <AnswerTogetherSheet set={set} setChrome={setChrome} initialView="one" onClose={onClose}
            renderQuestion={() => null} onOpenAsker={() => {}} onSay={onSay} />
        {chrome?.kind === 'card' ? chrome.footer : null}
    </>;
}

afterEach(async () => {
    await React.act(async () => { questionSet.close(); });
    execute.mockReset();
});

it('skips before Check, sends the ready rows, retries only the refusal, and adds arrivals only on request', async () => {
    captureServerCredentialAccountScopeLifetime({ kind: 'bound', scope });
    const skipped = member('skipped');
    const sent = member('sent');
    const refused = member('refused');
    const arrival = member('arrival');
    questionSet.start([skipped, sent, refused]);
    questionSet.syncOpen([skipped, sent, refused]);
    for (const row of [sent, refused]) {
        const form = retainQuestionForm(scope, row.address.sessionId, row.request);
        form.update(state => ({ ...state, freeformAnswers: new Map([[0, row.key]]) }));
        form.dispose();
    }
    execute.mockImplementation(async (_actionId, input) => input.requestId === refused.key
        ? { ok: false, errorCode: 'permission_response_rejected', error: 'The answer was refused' }
        : { ok: true, result: { ok: true } });
    const screen = await renderScreen(<Sheet />);
    await screen.pressByTestIdAsync('answer-together.skip');
    expect(questionSet.readState().entries[0]?.skipped).toBe(true);
    await screen.pressByTestIdAsync('answer-together.next');
    await screen.pressByTestIdAsync('answer-together.next');
    expect(screen.findByTestId('answer-together.check')).toBeTruthy();

    await screen.pressByTestIdAsync('answer-together.send');
    expect(execute.mock.calls.map(([, input]) => input.requestId)).toEqual([sent.key, refused.key]);
    expect(screen.findByTestId('answer-together.try-again:sent')).toBeFalsy();
    execute.mockResolvedValue({ ok: true, result: { ok: true } });
    await screen.pressByTestIdAsync('answer-together.try-again:refused');
    expect(execute.mock.calls.map(([, input]) => input.requestId)).toEqual([sent.key, refused.key, refused.key]);

    await React.act(async () => { questionSet.syncOpen([skipped, sent, refused, arrival]); });
    expect(screen.findByTestId('answer-together.row:arrival')).toBeFalsy();
    await screen.pressByTestIdAsync('one-by-one.add-arrived');
    expect(screen.findByTestId('answer-together.row:arrival')).toBeTruthy();
    expect(execute).toHaveBeenCalledTimes(3);
});

it('still offers Send, and no result yet, when a question closes before anything was sent', async () => {
    captureServerCredentialAccountScopeLifetime({ kind: 'bound', scope });
    const closed = member('closed-early');
    const open = member('still-open');
    questionSet.start([closed, open]);
    questionSet.syncOpen([closed, open]);
    const form = retainQuestionForm(scope, open.address.sessionId, open.request);
    form.update(state => ({ ...state, freeformAnswers: new Map([[0, 'Here']]) }));
    form.dispose();
    const screen = await renderScreen(<Sheet />);
    await screen.pressByTestIdAsync('answer-together.to-check');
    await React.act(async () => { questionSet.syncOpen([open]); });

    expect(questionSet.readState().entries[0]?.outcome).toBe('replaced');
    expect(screen.findByTestId('answer-together.done')).toBeFalsy();
    execute.mockResolvedValue({ ok: true, result: { ok: true } });
    await screen.pressByTestIdAsync('answer-together.send');
    expect(execute).toHaveBeenCalledTimes(1);
    expect(screen.findByTestId('answer-together.done')).toBeTruthy();
});

it('offers one answer to all of them on the first question only, and hands over the words without an answer of its own', async () => {
    captureServerCredentialAccountScopeLifetime({ kind: 'bound', scope });
    questionSet.start([member('first'), member('second')]);
    const onSay = vi.fn();
    const screen = await renderScreen(<Sheet onSay={onSay} />);
    expect(screen.findByTestId('answer-together.say-who')).toBeFalsy();
    await React.act(async () => { screen.changeTextByTestId('answer-together.say', ' Tuesday, and the tall vase '); });
    await screen.pressByTestIdAsync('answer-together.say-who');
    expect(onSay).toHaveBeenCalledWith('Tuesday, and the tall vase');
    expect(questionSet.readState().entries.map(entry => entry.answered)).toEqual([0, 0]);
    await screen.pressByTestIdAsync('answer-together.skip');
    expect(screen.findByTestId('answer-together.say')).toBeFalsy();
});
