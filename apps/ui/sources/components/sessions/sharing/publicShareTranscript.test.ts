import { describe, expect, it } from 'vitest';
import type { Message } from '@happier-dev/session-core/messages';
import type { NormalizedMessage } from '@happier-dev/session-core/raw';
import { AgentStateSchema } from '@happier-dev/session-core/state';
import { createPublicSharePresentationAgentState, reducePublicShareTranscript } from './publicShareTranscript';
import { projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { parsePlainSessionMetadata } from '@/sync/engine/sessions/parsePlainSessionPayload';

// Public layout-v1 metadata carries completion outcomes, without private arguments or answers.
const sourceAgentState = AgentStateSchema.parse({
    completedRequests: {
        question: { tool: 'AskUserQuestion', arguments: {}, createdAt: 1, completedAt: 2, status: 'approved' },
    },
});
const sharedMetadata = projectSessionSharedMetadataV1({ metadata: {}, agentState: sourceAgentState });
const presentationAgentState = createPublicSharePresentationAgentState(
    parsePlainSessionMetadata(JSON.stringify(sharedMetadata), 1), 1,
);
if (!presentationAgentState) throw new Error('The shared metadata fixture has no completed request presentation');

function textRow(seq: number, createdAt: number): NormalizedMessage {
    return {
        id: `row-${seq}`, localId: null, seq, createdAt, role: 'user', isSidechain: false,
        content: { type: 'text', text: `row ${seq}` },
    };
}

describe('public share transcript reduction', () => {
    it('defers historical completion facts and retains them when the terminal page adds no rows', () => {
        expect(presentationAgentState.completedRequests?.question).not.toHaveProperty('arguments');
        const acceptedHistory = [textRow(3, 20), textRow(2, 30)];
        const partial = reducePublicShareTranscript(null, acceptedHistory, presentationAgentState);
        expect(partial.messages.map((message) => message.seq)).toEqual([2, 3]);
        expect(acceptedHistory.map((message) => message.seq)).toEqual([3, 2]);

        const complete = reducePublicShareTranscript(null, acceptedHistory, presentationAgentState, true);
        expect(complete.messages.filter((message) => message.kind === 'tool-call')).toEqual([
            expect.objectContaining({ tool: expect.objectContaining({
                permission: expect.objectContaining({ id: 'question', status: 'approved' }),
                state: 'completed', result: 'Approved',
            }) }),
        ]);
        expect(complete.messages.filter((message) => message.kind === 'user-text').map((message) => message.seq))
            .toEqual([2, 3]);
    });

    it('retains metadata-only completion facts in a complete empty history', () => {
        expect(reducePublicShareTranscript(null, [], presentationAgentState).messages).toEqual([]);
        expect(reducePublicShareTranscript(null, [], presentationAgentState, false).messages).toEqual([]);
        expect(reducePublicShareTranscript(null, [], presentationAgentState, true).messages).toEqual([
            expect.objectContaining({ tool: expect.objectContaining({
                permission: expect.objectContaining({ id: 'question', status: 'approved' }),
                result: 'Approved',
            }) }),
        ]);
    });

    it('retains real transcript answers instead of replacing them with public approval metadata', () => {
        const result: NormalizedMessage = {
            id: 'question-result', localId: null, seq: 3, createdAt: 100,
            role: 'agent', isSidechain: false,
            content: [{ type: 'tool-result', tool_use_id: 'question',
                content: { answers: { choice: 'actual answer' } }, is_error: false,
                uuid: 'result-uuid', parentUUID: null }],
        };
        const reduced = reducePublicShareTranscript(null, [result], presentationAgentState, true);
        expect(reduced.messages).toEqual([
            expect.objectContaining({ tool: expect.objectContaining({
                permission: expect.objectContaining({ id: 'question', status: 'approved' }),
                state: 'completed', result: { answers: { choice: 'actual answer' } },
            }) }),
        ]);
    });

    /** What a reader sees, without the generated row ids. */
    const readable = (messages: readonly Message[]) => messages.map((message) => JSON.parse(JSON.stringify(
        message, (key, value) => (key === 'id' && value === message.id ? undefined : value),
    )));

    function agentRow(seq: number, content: Extract<NormalizedMessage, { role: 'agent' }>['content']): NormalizedMessage {
        return { id: `row-${seq}`, localId: null, seq, createdAt: seq * 10, role: 'agent', isSidechain: false, content };
    }

    it('keeps the rows on screen when an older page arrives, so the reader stays in place', () => {
        const newest = reducePublicShareTranscript(null, [textRow(3, 30), textRow(4, 40)], presentationAgentState);
        const idsOnScreen = newest.messages.map((message) => message.id);

        const both = reducePublicShareTranscript(newest, [textRow(1, 10), textRow(2, 20)], presentationAgentState, true);

        expect(both.messages.filter((message) => message.kind === 'user-text').map((message) => message.seq)).toEqual([1, 2, 3, 4]);
        expect(both.messages.map((message) => message.id)).toEqual(expect.arrayContaining(idsOnScreen));
    });

    it('reads the same in pages as in one piece, also where a page ends inside a tool call or a thought', () => {
        const rows: NormalizedMessage[] = [
            textRow(1, 10),
            agentRow(2, [{ type: 'thinking', thinking: 'older thought', uuid: 'u2', parentUUID: null }]),
            agentRow(3, [{ type: 'tool-call', id: 'call-1', name: 'Read', input: { file_path: '/a' }, description: null, uuid: 'u3', parentUUID: null }]),
            agentRow(4, [{ type: 'tool-result', tool_use_id: 'call-1', content: 'file text', is_error: false, uuid: 'u4', parentUUID: null }]),
            agentRow(5, [{ type: 'thinking', thinking: 'newer thought', uuid: 'u5', parentUUID: null }]),
            agentRow(6, [{ type: 'text', text: 'answer', uuid: 'u6', parentUUID: null }]),
        ];
        const whole = reducePublicShareTranscript(null, rows, presentationAgentState, true);
        for (const pageStart of [1, 2, 3, 4, 5]) {
            const newest = reducePublicShareTranscript(null, rows.slice(pageStart), presentationAgentState);
            const paged = reducePublicShareTranscript(newest, rows.slice(0, pageStart), presentationAgentState, true);
            expect(readable(paged.messages), `page starting at row ${pageStart + 1}`).toEqual(readable(whole.messages));
        }
    });
});
