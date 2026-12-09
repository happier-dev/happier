import { expect, it } from 'vitest';

import { readAssistantTurnOutcomeAfterCurrentUserTurn, type AssistantTurnTranscriptReader } from './assistantTurnOutcome.js';
import { readSessionInputResult } from './readSessionInputResult.js';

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

it('projects final_text for an accepted steer materialized after the same turn’s final message', async () => {
    const address = { serverId: 'home', sessionId: 'session' };
    const localId = 'steer-input';
    const turnId = 'incumbent-turn';
    const final = { id: 'incumbent-answer', seq: 5, content: { t: 'plain' as const, v: {
        role: 'agent', content: { type: 'acp', agentId: 'opencode', data: { type: 'text', text: 'exact steer marker' } },
    } } };
    const original = { id: 'steer-message', seq: 7, localId, sidechainId: null, createdAt: 7, updatedAt: 7,
        content: { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text: 'steer' } } } };
    const rows = [final, original, { ...final, id: 'later-answer', seq: 9 }];

    await expect(readSessionInputResult({ localId }, {
        resolveSession: async () => ({ ok: true, address, transcript: {
            openContent: content => content.t === 'plain' ? content.v : null,
            readPage: async ({ afterSeq }) => rows.filter(row => row.seq > afterSeq),
        } }),
        readOriginal: async () => ({ type: 'found', message: { ...original, acceptedTurnId: turnId,
            turnStartWitnessId: turnId, turn: { turnId, status: 'completed', startedAt: 1, updatedAt: 6,
                transcriptAnchors: { startUserMessageSeq: 1, endSeqInclusive: 6, finalAssistantMessageSeq: 5 } } } }),
        readReply: async () => { throw new Error('Unexpected discussion reply read'); },
    })).resolves.toMatchObject({
        ok: true, localId, acceptedTurnId: turnId, turnStartWitnessId: turnId, turnStatus: 'completed',
        result: { kind: 'final_text', text: 'exact steer marker', messageRef: { messageId: final.id } },
    });
});
