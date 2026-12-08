import { expect, it } from 'vitest';

import { readAssistantTurnOutcomeAfterCurrentUserTurn, type AssistantTurnTranscriptReader } from './assistantTurnOutcome.js';

it('keeps main results pending through a metadata-only child completion and still resolves an explicit sidechain', async () => {
    const row = (seq: number, id: string, content: Record<string, unknown>, sidechainId?: string) => ({
        seq,
        id,
        content: { t: 'plain' as const, v: {
            role: 'agent',
            content,
            ...(sidechainId ? { meta: { sidechainId } } : {}),
        } },
    });
    const assistantText = (text: string) => ({ type: 'acp', agentId: 'codex', data: { type: 'text', text } });
    const mainText = row(2, 'main-text', assistantText('Main answer'));
    const childText = row(3, 'child-text', assistantText('Child answer'), 'legacy-child');
    const childCompletion = row(4, 'child-complete', { type: 'event', data: { type: 'task_complete' } }, 'legacy-child');
    const mainCompletion = row(5, 'main-complete', { type: 'event', data: { type: 'task_complete' } });

    const observe = (rows: Awaited<ReturnType<AssistantTurnTranscriptReader['readPage']>>, sidechainId?: string) =>
        readAssistantTurnOutcomeAfterCurrentUserTurn({
            materializedSeq: 1,
            localId: 'input',
            sidechainId,
            transcript: {
                openContent: (content) => content.t === 'plain' ? content.v : null,
                readPage: async ({ afterSeq }) => rows.filter((entry) => entry.seq > afterSeq),
            },
        });

    await expect(observe([mainText, childText, childCompletion])).resolves.toEqual({ kind: 'missing' });
    await expect(observe([mainText, childText, childCompletion, mainCompletion])).resolves.toEqual({
        kind: 'completed', finalAssistantText: 'Main answer', finalAssistantMessageId: 'main-text',
    });
    await expect(observe([childText, childCompletion], 'legacy-child')).resolves.toEqual({
        kind: 'completed', finalAssistantText: 'Child answer', finalAssistantMessageId: 'child-text',
    });
});
