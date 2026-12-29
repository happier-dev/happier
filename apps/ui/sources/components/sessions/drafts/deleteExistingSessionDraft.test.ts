import { beforeEach, describe, expect, it, vi } from 'vitest';

import { readPresentationNotices, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { getSessionDraftSnapshot, resetSessionDraftRepositoryForTests, writeExistingSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';

import { deleteExistingSessionDraft } from './deleteExistingSessionDraft';

const question = vi.hoisted(() => ({ answer: false, asked: 0 }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
    spies: { confirm: async () => { question.asked += 1; return question.answer; } },
}).module);

const scope = { serverId: 'draft-home', accountId: 'draft-account' };
const sessionId = 'session-1';
const draftText = () => {
    const document = getSessionDraftSnapshot(scope, { kind: 'session', sessionId })?.document;
    return document && 'composer' in document ? document.composer.text.value : null;
};

describe('deleting what is written for a Session', () => {
    beforeEach(() => {
        resetSessionDraftRepositoryForTests();
        retirePresentationNotice();
        question.answer = false;
        question.asked = 0;
    });

    it('deletes a text draft at once, and Undo puts the words back below newer ones', async () => {
        writeExistingSessionDraft({ scope, sessionId, patch: { text: 'Fix the flaky release test' } });

        await deleteExistingSessionDraft({ scope, sessionId });

        expect(question.asked).toBe(0);
        expect(draftText()).toBeFalsy();
        writeExistingSessionDraft({ scope, sessionId, patch: { text: 'Typed since' } });
        readPresentationNotices().find((notice) => notice.undo)?.undo?.run();
        expect(draftText()).toMatch(/^Typed since\s+Fix the flaky release test$/);
    });

    it.each([
        ['a chosen recipient', { recipient: { mode: 'manual', recipient: { kind: 'execution_run', runId: 'run-1' } } }],
        ['a plan to continue with another Agent', { agentContinuation: { agentId: 'codex' } }],
    ])('asks first when the draft also holds %s, which Undo cannot bring back', async (_name, routing) => {
        writeExistingSessionDraft({ scope, sessionId, patch: { text: 'Look at this', routing } });

        await deleteExistingSessionDraft({ scope, sessionId });
        expect(question.asked).toBe(1);
        expect(draftText()).toBe('Look at this');

        question.answer = true;
        await deleteExistingSessionDraft({ scope, sessionId });
        expect(draftText()).toBeFalsy();
        expect(readPresentationNotices()).toEqual([]);
    });
});
