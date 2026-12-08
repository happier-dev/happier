import { describe, expect, it, vi } from 'vitest';
import { retrySideQuestion } from './sessionSideQuestionActions';
import type { Message } from '@happier-dev/session-core/messages';
import { formatExecutionRunTranscriptCallId, SIDE_QUESTION_TRANSCRIPT_META_KEY } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { deriveLastSessionSideQuestion } from './deriveLastSessionSideQuestion';
import {
    collapseSessionSideQuestion,
    dismissSessionSideQuestion,
    markSessionSideQuestionUnread,
    openSessionSideQuestion,
    openSessionSideQuestionRefusal,
    readSessionSideQuestionState,
} from './sessionSideQuestionUiState';

const ref = (runId: string) => ({ runId, sidechainId: formatExecutionRunTranscriptCallId('side_question', runId), question: `Question ${runId}?` });

describe('Side Question recall', () => {
    it('selects the newest unpromoted question for the viewer from synced transcript rows', () => {
        const questions = [
            ['older', 'me', 1],
            ['promoted', 'me', 3],
            ['last', 'me', 2],
            ['member', 'other', 4],
        ] as const;
        const sidechains = new Map(questions.map(([runId, askerAccountId, startedAtMs]) => {
            const { sidechainId, question } = ref(runId);
            return [sidechainId, [{ meta: { [SIDE_QUESTION_TRANSCRIPT_META_KEY]: { runId, startedAtMs, askerAccountId, question } } }]];
        }));
        const marker: Message = {
            kind: 'tool-call', id: 'promotion', localId: null, createdAt: 9, children: [],
            tool: {
                id: ref('promoted').sidechainId, name: 'SubAgentRun', state: 'completed',
                createdAt: 9, startedAt: 9, completedAt: 9, description: null,
                input: { runId: 'promoted', intent: 'side_question', promoted: true }, result: null,
            },
        };
        expect(deriveLastSessionSideQuestion([marker], sidechains, 'me')).toEqual(ref('last'));
        expect(deriveLastSessionSideQuestion([marker], sidechains, 'other')).toEqual(ref('member'));
        expect(deriveLastSessionSideQuestion([marker], sidechains, 'stranger')).toBeNull();
    });
});

describe('Side Question retry', () => {
    it.each([false, true])('only stops the prior Run when it is running (%s)', async running => {
        const previous = ref('prior');
        const next = ref('next');
        const target = { scope: { serverId: 'home', accountId: 'asker' }, sessionId: `retry-${running}` };
        openSessionSideQuestion(target, previous);
        const execute = vi.fn(async (actionId: string) => actionId === 'execution.run.stop'
            ? { ok: true as const, result: null }
            : { ok: true as const, result: { ...next, callId: next.sidechainId } });
        openSessionSideQuestionRefusal(target, { question: previous.question,
            failure: { ok: false, errorCode: 'execution_run_target_unavailable', error: 'unavailable' } });
        await retrySideQuestion(target, { execute }, { isCurrent: () => true,
            isRunRunning: runId => running && runId === previous.runId });
        const stop = execute.mock.calls.filter(([actionId]) => actionId === 'execution.run.stop');
        expect(stop).toHaveLength(running ? 1 : 0);
        expect(readSessionSideQuestionState(target).run?.runId).toBe(next.runId);
        dismissSessionSideQuestion(target, next.runId);
    });
});

describe('device-local Side Question presentation', () => {
    it('collapses, marks unread, reopens and dismisses without changing another Account', () => {
        const target = { scope: { serverId: 'home', accountId: 'asker' }, sessionId: 's1' };
        const run = ref('question');
        openSessionSideQuestion(target, run);
        collapseSessionSideQuestion(target, run.runId);
        markSessionSideQuestionUnread(target, run.runId);
        expect(readSessionSideQuestionState(target)).toEqual({ presentation: 'collapsed', run, unread: true });
        openSessionSideQuestion(target, run);
        expect(readSessionSideQuestionState(target)).toEqual({ presentation: 'open', run, unread: false });
        expect(readSessionSideQuestionState({ ...target, scope: { ...target.scope, accountId: 'member' } }))
            .toEqual({ presentation: 'dismissed', run: null, unread: false });
        dismissSessionSideQuestion(target, 'obsolete-run');
        expect(readSessionSideQuestionState(target).run).toEqual(run);
        dismissSessionSideQuestion(target, run.runId);
        expect(readSessionSideQuestionState(target)).toEqual({ presentation: 'dismissed', run: null, unread: false });
    });
});
