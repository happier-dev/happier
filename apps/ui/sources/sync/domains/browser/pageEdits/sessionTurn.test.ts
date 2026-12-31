import { describe, expect, it } from 'vitest';
import type { AgentTextMessage, ToolCallMessage } from '@happier-dev/session-core/messages';

import { prepareTranscriptMessageBody } from '@/components/sessions/transcript/messageDisplayText';

import { readPageEditorSessionTurn, type PageEditorSessionTurnSource } from './sessionTurn';

const session = {
    id: 'editor-session',
    latestTurnId: 'editor-turn',
    latestTurnStatus: 'in_progress',
    sessionTurns: { v: 1, sessionId: 'editor-session', latestTurnId: 'editor-turn', updatedAt: 20, turns: [
        { turnId: 'previous-turn', agentId: 'claude', status: 'completed', startedAt: 1, updatedAt: 10 },
        { turnId: 'editor-turn', agentId: 'codex', status: 'in_progress', startedAt: 11, updatedAt: 20,
            transcriptAnchors: { finalAssistantMessageSeq: 13 } },
    ] },
} as const satisfies PageEditorSessionTurnSource;

describe('the page editor Session turn', () => {
    it('follows pushed lifecycle and attributes the turn to the agent that actually ran it', () => {
        expect(readPageEditorSessionTurn({ ...session, latestTurnId: null })).toBeNull();
        const nowClaude = { ...session, metadata: { flavor: 'claude' } };
        expect(readPageEditorSessionTurn(nowClaude)).toEqual({
            sessionId: 'editor-session', agentId: 'codex', turnId: 'editor-turn',
            state: 'working', currentStep: null, answer: null,
        });
        expect(readPageEditorSessionTurn({ ...session, latestTurnStatus: 'completed' })?.state).toBe('done');
        expect(readPageEditorSessionTurn({ ...session, latestTurnStatus: 'cancelled' })?.state).toBe('stopped');
    });

    it('keeps waiting work distinct from a stop or a request for code', () => {
        expect(readPageEditorSessionTurn({ ...session, latestTurnStatus: 'waiting' })?.state).toBe('working');
        expect(readPageEditorSessionTurn({ ...session, latestTurnStatus: 'failed' })?.state).toBe('stopped');
        expect(readPageEditorSessionTurn({ ...session, latestTurnStatus: null })).toBeNull();
    });

    it('says only what the observed turn actually answered', () => {
        const answer = (seq: number, text: string): AgentTextMessage => ({
            id: `message-${seq}`, kind: 'agent-text', localId: null, seq, createdAt: seq, text,
        });
        const completed = { ...session, latestTurnStatus: 'completed' } as const;
        const earlier = answer(12, 'A reply from another turn');
        const later = answer(14, 'A reply that arrived later');
        expect(readPageEditorSessionTurn(completed, [earlier, later])?.answer).toBeNull();
        expect(readPageEditorSessionTurn(completed, [earlier, answer(13, 'Updated the label'), later])?.answer)
            .toBe('Updated the label');
    });
});

it('offers only a trailing request in the final answer and reads it again from the same transcript', () => {
    const completed = { ...session, latestTurnStatus: 'completed' } as const;
    const finalMessage: AgentTextMessage = {
        id: 'm', localId: null, kind: 'agent-text', seq: 13, createdAt: 13,
        text: 'I can explain the change.\n\n<needs_code>Build a server endpoint.</needs_code>',
    };
    const transcript = Object.freeze([Object.freeze(finalMessage)]);
    const expected = { state: 'needsCode', wish: 'Build a server endpoint.', answer: 'I can explain the change.' };
    expect(readPageEditorSessionTurn(completed, transcript)).toMatchObject(expected);
    expect(prepareTranscriptMessageBody(finalMessage, { ownerAccountId: undefined }).text).toBe('I can explain the change.\n\nBuild a server endpoint.');
    const next = { ...session, latestTurnId: 'new-turn', sessionTurns: { ...session.sessionTurns, latestTurnId: 'new-turn',
        turns: [...session.sessionTurns.turns, { turnId: 'new-turn', agentId: 'codex', status: 'in_progress', startedAt: 21, updatedAt: 21 }] } } as const;
    expect(readPageEditorSessionTurn(next, transcript)).toMatchObject({ state: 'working', answer: null });
    expect(readPageEditorSessionTurn(next, transcript)?.wish).toBeUndefined();
    expect(readPageEditorSessionTurn(completed, transcript)).toMatchObject(expected);

    for (const text of [
        'This needs code.', '> <needs_code>A quoted page.</needs_code>',
        '```xml\n<needs_code>Example</needs_code>\n```',
        '```xml\n<needs_code>Unclosed example</needs_code>',
        '<needs_code>Incomplete', '<needs_code>Not final</needs_code>\nMore text.',
    ]) {
        expect(readPageEditorSessionTurn(completed, [{ ...finalMessage, text }])).toMatchObject({ state: 'done', answer: text });
    }
    expect(readPageEditorSessionTurn(completed, [{ ...finalMessage, isThinking: true }])?.wish).toBeUndefined();
    expect(readPageEditorSessionTurn(completed, [{ ...finalMessage, kind: 'user-text' }])?.wish).toBeUndefined();
    const toolResult: ToolCallMessage = {
        kind: 'tool-call', id: 'tool-result', localId: null, seq: 13, createdAt: 13, children: [],
        tool: { name: 'read-page', state: 'completed', input: {}, createdAt: 11,
            startedAt: 12, completedAt: 13, description: null, result: finalMessage.text },
    };
    expect(readPageEditorSessionTurn(completed, [toolResult])).toMatchObject({ state: 'done', answer: null });
    expect(readPageEditorSessionTurn(completed, [{ ...finalMessage, seq: 12 }])?.wish).toBeUndefined();
});
