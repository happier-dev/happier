import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '@happier-dev/session-core/messages';
import { standardCleanup } from '@/dev/testkit';
import { installToolShellCommonModuleMocks } from '@/components/tools/shell/views/ToolView.testHelpers';
import { createTestSessionTranscriptSource, renderWithSessionTranscriptSource } from '@/dev/testkit/sessionTranscriptSource';
import * as resolveEffectiveModule from './resolveEffectiveReviewFindings';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

installToolShellCommonModuleMocks();
vi.mock('expo-image', () => ({ Image: (props: any) => React.createElement('Image', props, null) }));
vi.mock('@/sync/ops/sessionExecutionRuns', () => ({
    sessionExecutionRunAction: vi.fn(async () => ({ ok: true })),
    sessionExecutionRunList: vi.fn(async () => ({ runs: [] })),
    sessionExecutionRunGet: vi.fn(async () => ({ ok: false, error: 'not found' })),
}));

import { ReviewFindingsMessageCard } from './ReviewFindingsMessageCard';

afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
});

describe('ReviewFindingsMessageCard follow-up projection cost', () => {
    it('does no historical probes on ordinary appends and only updates the card for the exact parent', async () => {
        let historicalProbes = 0;
        const history: Message[] = Array.from({ length: 40 }, (_, i) => ({
            id: `history-${i}`, seq: i, kind: 'agent-text', localId: null, createdAt: i, text: 'History',
            get meta() { historicalProbes++; return undefined; },
        }));
        const payload = {
            runRef: { runId: 'run-stream-1', callId: 'call-1', backendId: 'claude', retentionPolicy: 'resumable' as const },
            summary: 'Found 10 issues.',
            overviewMarkdown: 'Overview.',
            generatedAtMs: 1,
            findings: Array.from({ length: 10 }, (_, i) => ({
                id: `f-${i}`,
                title: `Finding ${i}`,
                severity: 'high' as const,
                category: 'correctness' as const,
                summary: `Summary ${i}`,
                filePath: `src/file-${i}.ts`,
                startLine: i + 1,
            })),
            questions: [],
            assumptions: [],
        };

        const sibling = { ...payload, runRef: { ...payload.runRef, callId: 'sibling-call' } };
        const source = createTestSessionTranscriptSource({ messages: history });
        const resolve = vi.spyOn(resolveEffectiveModule, 'resolveEffectiveReviewFindings');
        const screen = await renderWithSessionTranscriptSource(<>
            <ReviewFindingsMessageCard sessionId={source.sessionId} payload={payload} canSendMessages={false} />
            <ReviewFindingsMessageCard sessionId={source.sessionId} payload={sibling} canSendMessages={false} />
        </>, source);
        const snapshot = { reducerState: null, metadata: null, agentState: null };
        const ordinary: Message = { id: 'ordinary', seq: 40, kind: 'agent-text', localId: null, createdAt: 40, text: 'Ordinary reply' };
        resolve.mockClear();
        historicalProbes = 0;
        await act(async () => source.update({ ...snapshot, messages: [...history, ordinary] }));
        expect(historicalProbes).toBe(0);
        expect(resolve).toHaveBeenCalledTimes(0);
        await act(async () => source.update({ ...snapshot, messages: [...history, { ...ordinary, text: 'Streaming reply' }] }));
        expect(historicalProbes).toBe(0);
        expect(resolve).toHaveBeenCalledTimes(0);

        const updated = { ...payload.findings[0]!, title: 'Updated by reviewer' };
        const answer: Message = { ...ordinary, id: 'answer', seq: 41, meta: { happier: {
            kind: 'review_follow_up.v1', payload: { parentRunRef: payload.runRef, threadId: 'answer',
                findingIds: [updated.id], requestMarkdown: 'What changed?', answerMarkdown: 'Clarified the finding.',
                generatedAtMs: 41, updatedFindings: [updated] },
        } } };
        await act(async () => source.update({ ...snapshot, messages: [...history, ordinary, answer] }));
        expect(resolve).toHaveBeenCalledTimes(1);
        expect(resolve.mock.calls[0]?.[0].runRef).toEqual(payload.runRef);
        expect(screen.getTextContent()).toContain('Updated by reviewer');
        expect(historicalProbes).toBe(0);
    });
});
