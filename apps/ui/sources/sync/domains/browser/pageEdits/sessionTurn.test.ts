import { describe, expect, it } from 'vitest';
import type { AgentTextMessage } from '@happier-dev/session-core/messages';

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
