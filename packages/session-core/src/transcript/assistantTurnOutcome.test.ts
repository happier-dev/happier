import { expect, it } from 'vitest';

import { readAssistantTurnOutcomeAfterCurrentUserTurn, type AssistantTurnTranscriptReader } from './assistantTurnOutcome.js';
import { readSessionInputResult } from './readSessionInputResult.js';
import { parseTranscriptLookupMessageFromUnknown } from './sessionInputOriginal.js';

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

it.each([
    { name: 'keeps the Agent answer before a peer message', ownAnswer: 'Main answer' },
    { name: 'completes without an answer when only a peer spoke', ownAnswer: null },
])('$name', async ({ ownAnswer }) => {
    const row = (seq: number, id: string, content: Record<string, unknown>, role = 'agent') => ({
        seq, id, content: { t: 'plain' as const, v: { role, content } },
    });
    const message = (message: string, peer?: { name: string | null; handback: boolean }) => ({
        type: 'acp', agentId: 'claude', data: { type: 'message', message, ...(peer ? { peer } : {}) },
    });
    const rows = [
        { ...row(1, 'prompt', { type: 'text', text: 'What is it?' }, 'user'), localId: 'input' },
        ...(ownAnswer ? [row(2, 'answer', message(ownAnswer))] : []),
        row(3, 'peer', message('A teammate reported green.', { name: null, handback: true })),
        row(4, 'complete', { type: 'event', data: { type: 'task_complete' } }),
    ];

    await expect(readAssistantTurnOutcomeAfterCurrentUserTurn({
        materializedSeq: 1,
        localId: 'input',
        transcript: {
            openContent: content => content.t === 'plain' ? content.v : null,
            readPage: async ({ afterSeq }) => rows.filter(entry => entry.seq > afterSeq),
        },
    })).resolves.toEqual({
        kind: 'completed',
        finalAssistantText: ownAnswer,
        ...(ownAnswer ? { finalAssistantMessageId: 'answer' } : {}),
    });
});

it('preserves the exact failed Turn when its transcript page is unavailable', async () => {
    const runtimeIssue = {
        v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error', code: 'model_not_found',
        occurredAt: 3, sanitizedPreview: 'Requested model is unavailable',
    } as const;
    const observe = (materializedSeq: number) => readAssistantTurnOutcomeAfterCurrentUserTurn({
        localId: 'original-input', materializedSeq,
        readTurns: async () => ({ turns: [{
            turnId: 'original-turn', status: 'failed', startedAt: 2, updatedAt: 3, terminalAt: 3,
            lastRuntimeIssue: runtimeIssue, transcriptAnchors: { startUserMessageSeq: 7, userMessageSeqs: [7] },
        }] }),
        transcript: {
            openContent: content => content.t === 'plain' ? content.v : null,
            readPage: async () => { throw new Error('Transcript unavailable'); },
        },
    });

    await expect(observe(8)).resolves.toEqual({ kind: 'missing' });
    await expect(observe(7)).resolves.toMatchObject({ kind: 'failed', runtimeIssueV1: runtimeIssue });
});

it.each([
    { name: 'accepted steer without its own start', acceptedTurnId: 'incumbent-turn', turnStartWitnessId: undefined, related: true },
    { name: 'unrelated accepted Turn', acceptedTurnId: 'other-turn', turnStartWitnessId: undefined, related: false },
    { name: 'conflicting start witness', acceptedTurnId: 'incumbent-turn', turnStartWitnessId: 'other-turn', related: false },
])('projects only the exact late input result for $name', async ({ acceptedTurnId, turnStartWitnessId, related }) => {
    const address = { serverId: 'home', sessionId: 'session' };
    const localId = 'steer-input';
    const turnId = 'incumbent-turn';
    const final = { id: 'incumbent-answer', seq: 5, content: { t: 'plain' as const, v: {
        role: 'agent', content: { type: 'acp', agentId: 'opencode', data: { type: 'text', text: 'exact steer marker' } },
    } } };
    const original = { id: 'steer-message', seq: 7, localId, sidechainId: null, createdAt: 7, updatedAt: 7,
        content: { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text: 'steer' } } } };
    const rows = [final, original, { ...final, id: 'later-answer', seq: 9 }];

    const result = await readSessionInputResult({ localId }, {
        resolveSession: async () => ({ ok: true, address, transcript: {
            openContent: content => content.t === 'plain' ? content.v : null,
            readPage: async ({ afterSeq }) => rows.filter(row => row.seq > afterSeq),
        } }),
        readOriginal: async () => ({ type: 'found', message: { ...original, acceptedTurnId,
            ...(turnStartWitnessId ? { turnStartWitnessId } : {}), turn: { turnId, status: 'completed', startedAt: 1, updatedAt: 6,
                transcriptAnchors: { startUserMessageSeq: 1, endSeqInclusive: 6, finalAssistantMessageSeq: 5 } } } }),
        readReply: async () => { throw new Error('Unexpected discussion reply read'); },
    });
    expect(result).toEqual(related ? {
        ok: true, localId, sessionId: address.sessionId, acceptedTurnId: turnId, turnStatus: 'completed',
        result: { kind: 'final_text', text: 'exact steer marker',
            messageRef: { kind: 'session', session: address, messageId: final.id } },
    } : {
        ok: false, code: 'result_read_failed',
    });
});

it('settles the exact withdrawn original while its sibling and discussion reply keep their own outcomes', async () => {
    const runtimeIssue = {
        v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
        code: 'model_not_found', occurredAt: 3,
    } as const;
    const cases = [
        { localId: 'withdrawn', notDelivered: {}, kind: 'cancelled' },
        { localId: 'moved', notDelivered: { reason: 'moved_to_new_session' }, kind: 'cancelled' },
        { localId: 'refused', notDelivered: { reason: 'provider_rejected_before_acceptance', runtimeIssueV1: runtimeIssue }, kind: 'failed' },
        { localId: 'pending', kind: 'pending' },
    ] as const;
    const address = { serverId: 'home', sessionId: 'session' };
    const read = (localId: string, projection?: 'reply') => readSessionInputResult({ localId, projection }, {
        resolveSession: async () => ({ ok: true, address, transcript: {
            openContent: content => content.t === 'plain' ? content.v : null,
            readPage: async () => [],
        } }),
        readOriginal: async (_sessionId, requestedLocalId) => {
            const original = cases.find(entry => entry.localId === requestedLocalId);
            const message = parseTranscriptLookupMessageFromUnknown({
                ...original, id: requestedLocalId, seq: 1, createdAt: 1, updatedAt: 2,
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: requestedLocalId } } },
            });
            return message ? { type: 'found', message } : { type: 'not_found' };
        },
        readReply: async () => ({ v: 1, status: 'unavailable' }),
    });
    for (const { localId, kind } of cases) {
        expect.soft(await read(localId)).toMatchObject({ ok: true, localId, result: { kind,
            ...(kind === 'failed' ? { runtimeIssueV1: runtimeIssue } : {}) } });
    }
    await expect(read('withdrawn', 'reply')).resolves.toEqual({
        ok: true, sessionId: address.sessionId, localId: 'withdrawn', projection: 'reply',
        reply: { v: 1, status: 'unavailable' },
    });
});

it('sums measured Workflow usage beside a context gauge, and withholds it beside an unmeasured reply', async () => {
    const row = (seq: number, data: Record<string, unknown>, meta?: Record<string, unknown>) => ({
        seq, id: `row-${seq}`,
        content: { t: 'plain' as const, v: { role: 'agent', content: { type: 'acp', agentId: 'opencode', data }, ...(meta ? { meta } : {}) } },
    });
    const measured = row(2, { type: 'token_count', input_tokens: 10, output_tokens: 5 });
    const gauge = row(3, { type: 'token_count', context_used_tokens: 900, context_window_tokens: 1000 });
    const unmeasured = row(3, { type: 'token_count', scope: 'turn_delta', context_used_tokens: 900 });
    const text = row(4, { type: 'text', text: 'Answer' });
    const done = { seq: 5, id: 'row-5', content: { t: 'plain' as const, v: { role: 'agent', content: { type: 'event', data: { type: 'task_complete' } } } } };
    const observe = async (rows: Awaited<ReturnType<AssistantTurnTranscriptReader['readPage']>>) =>
        await readAssistantTurnOutcomeAfterCurrentUserTurn({ materializedSeq: 1, localId: 'input', transcript: {
            openContent: content => content.t === 'plain' ? content.v : null,
            readPage: async ({ afterSeq }) => rows.filter(entry => entry.seq > afterSeq),
        } });

    expect(await observe([measured, gauge, text, done])).toMatchObject({ kind: 'completed', usage: { inputTokens: 10, outputTokens: 5 } });
    expect(await observe([measured, unmeasured, text, done])).not.toHaveProperty('usage');
});
