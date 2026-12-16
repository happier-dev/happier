import { describe, expect, it } from 'vitest';
import { formatExecutionRunTranscriptCallId } from '@happier-dev/protocol/execution/runs/index';

import { readTranscriptForExport } from './readTranscriptForExport';

function row(seq: number, text: string, sidechainId: string | null = null) {
    return {
        id: `m${seq}`,
        seq,
        localId: null,
        sidechainId,
        createdAt: 1000 + seq,
        updatedAt: 1000 + seq,
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text } } },
    };
}

describe('readTranscriptForExport', () => {
    it('includes promoted side question answers once and excludes unpromoted answers from selected exports', async () => {
        const promotedId = formatExecutionRunTranscriptCallId('side_question', 'promoted');
        const unpublishedId = formatExecutionRunTranscriptCallId('side_question', 'unpublished');
        const marker = {
            ...row(1, ''),
            content: { t: 'plain', v: { role: 'agent', content: { type: 'acp', agentId: 'claude', data: {
                type: 'tool-call', id: 'promotion-marker', callId: promotedId, name: 'SubAgentRun',
                input: { runId: 'run_promoted', intent: 'side_question', sidechainId: promotedId },
            } } } },
        };
        const json = await readTranscriptForExport({
            sessionId: 'session',
            seqs: [2, 3],
            format: 'json',
            encryptionMode: 'plain',
            getSessionEncryption: () => null,
            request: async () => Response.json({ messages: [
                row(3, 'unpromoted answer', unpublishedId), row(2, 'promoted answer', promotedId), marker,
            ], nextBeforeSeq: null, hasMore: false }),
        });
        expect(JSON.parse(json)).toMatchObject([{ seq: 2, text: 'promoted answer' }]);
    });

    it('keeps ordinary standalone sidechains and omits unpromoted side questions from exports', async () => {
        const json = await readTranscriptForExport({
            sessionId: 'session',
            format: 'json',
            encryptionMode: 'plain',
            getSessionEncryption: () => null,
            request: async () => Response.json({ messages: [
                row(4, 'side question answer', 'subagent_run_side_question_0a5'),
                row(3, 'ordinary sidechain', 'subagent_run_0a4'),
                row(2, 'main chat'),
            ], nextBeforeSeq: null, hasMore: false }),
        });
        expect(JSON.parse(json)).toEqual([
            expect.objectContaining({ text: 'main chat' }),
            expect.objectContaining({ text: 'ordinary sidechain' }),
        ]);
    });

    it('selects messages across older pages and includes standalone subagent history', async () => {
        const cursors: Array<string | null> = [];
        const json = await readTranscriptForExport({
            sessionId: 'session',
            seqs: [1, 3],
            format: 'json',
            encryptionMode: 'plain',
            getSessionEncryption: () => null,
            request: async (path) => {
                const cursor = new URL(path, 'https://home.example').searchParams.get('beforeSeq');
                cursors.push(cursor);
                return cursor === null
                    ? Response.json({ messages: [row(3, 'subagent', 'side'), row(2, 'skip')], nextBeforeSeq: 2, hasMore: true })
                    : Response.json({ messages: [row(1, 'earlier')], nextBeforeSeq: null, hasMore: false });
            },
        });
        expect(cursors).toEqual([null, '2']);
        expect(JSON.parse(json)).toMatchObject([{ seq: 1, text: 'earlier' }, { seq: 3, text: 'subagent' }]);
    });

    it('stops reading older pages once every selected message is read', async () => {
        // A long transcript and a few recent messages selected: only the pages that hold them are read (OF-PR-RETENTION R2).
        const cursors: Array<string | null> = [];
        const json = await readTranscriptForExport({
            sessionId: 'session',
            seqs: [5, 6],
            format: 'json',
            encryptionMode: 'plain',
            getSessionEncryption: () => null,
            request: async (path) => {
                const cursor = new URL(path, 'https://home.example').searchParams.get('beforeSeq');
                cursors.push(cursor);
                if (cursor === null) return Response.json({ messages: [row(6, 'newest'), row(5, 'selected')], nextBeforeSeq: 5, hasMore: true });
                if (cursor === '5') return Response.json({ messages: [row(4, 'older'), row(3, 'older')], nextBeforeSeq: 3, hasMore: true });
                return Response.json({ messages: [row(2, 'oldest'), row(1, 'oldest')], nextBeforeSeq: null, hasMore: false });
            },
        });
        expect(cursors).toEqual([null]);
        expect(JSON.parse(json)).toMatchObject([{ seq: 5, text: 'selected' }, { seq: 6, text: 'newest' }]);
    });
});
