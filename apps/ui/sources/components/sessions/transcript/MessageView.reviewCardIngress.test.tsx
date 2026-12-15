import { afterEach, describe, expect, it, vi } from 'vitest';

import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { normalizeRawMessages } from '@happier-dev/session-core/raw';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { renderWithSessionTranscriptSource as renderScreen, createTestSessionTranscriptSource } from '@/dev/testkit/sessionTranscriptSource';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installMessageViewCommonModuleMocks } from './messageViewTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

installMessageViewCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({ Platform: { OS: 'ios' } });
    },
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({ router: { push: vi.fn() } }).module;
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key: string) => key });
    },
});

vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn() }));
vi.mock('@expo/vector-icons', async () => {
    const { createExpoVectorIconsMock } = await import('@/dev/testkit/mocks/icons');
    return createExpoVectorIconsMock();
});

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
await import('./MessageView');

const finding = { id: 'f1', title: 'Captured finding', severity: 'high', category: 'correctness',
    filePath: 'src/foo.ts', startLine: 3, endLine: 3, summary: 'Check the response.' };

/**
 * Persisted Session records of a settled review Run as its writers stored them: the parent tool call,
 * the published turn (publishExecutionRunTurn.ts: `{ type: 'message', sidechainId }` with `meta.happier`),
 * then the terminal tool result (finishExecutionRun.ts, whose meta materializeReviewFindings.ts gives
 * `happier`). v1 rows come from builds that wrote the legacy ACP `provider` envelope; v2 rows use `agentId`.
 * v1 has no review outcome, so its card rests on the terminal result; v2 also shows from the published turn.
 */
function persistedReviewRecords(kind: 'review_findings.v1' | 'review_findings.v2') {
    const envelope = kind === 'review_findings.v1' ? { provider: 'claude' } : { agentId: 'claude' };
    const payload = {
        runRef: { runId: `run-${kind}`, callId: 'review-call', backendId: 'claude', retentionPolicy: 'resumable' },
        summary: `Reviewed captured changes (${kind}).`,
        findings: [finding],
        triage: { findings: [{ id: 'f1', status: 'accept' }] },
        generatedAtMs: 2,
        ...(kind === 'review_findings.v2' ? { reviewOutcome: 'complete', overviewMarkdown: 'Review overview.' } : {}),
    };
    return { payload, records: [
        { id: 'parent-review', localId: null, createdAt: 1, seq: 1, raw: {
            role: 'agent', content: { type: 'acp', ...envelope, data: { type: 'tool-call', callId: 'review-call', name: 'SubAgentRun',
                input: { runId: payload.runRef.runId, intent: 'review', retentionPolicy: 'resumable', runClass: 'long_lived' } } } } },
        { id: 'published-findings', localId: null, createdAt: 2, seq: 2, raw: {
            role: 'agent', content: { type: 'acp', ...envelope, data: { type: 'message', message: payload.summary, sidechainId: 'review-call' } },
            meta: { happier: { kind, payload } } } },
        { id: 'terminal-result', localId: null, createdAt: 3, seq: 3, raw: {
            role: 'agent', content: { type: 'acp', ...envelope, data: { type: 'tool-result', callId: 'review-call', id: 'terminal',
                output: { status: 'succeeded', summary: payload.summary } } },
            meta: { happier: { kind, payload } } } },
    ] };
}

/** One open of the Session: the stored records through the real normalizer and reducer, as on every cold load. */
function openSession(records: ReturnType<typeof persistedReviewRecords>['records']) {
    return reducer(createReducer(), normalizeRawMessages(records)).messages;
}

describe('persisted review findings reach the Session card', () => {
    afterEach(standardCleanup);

    it.each(['review_findings.v1', 'review_findings.v2'] as const)('renders %s from its stored records, and again after reopening', async (kind) => {
        const { MessageView } = await import('./MessageView');
        const { ReviewFindingsMessageCard } = await import('../reviews/messages/ReviewFindingsMessageCard');
        const { records, payload } = persistedReviewRecords(kind);

        for (const open of [1, 2]) {
            const messages = openSession(records);
            const parent = messages.find((message) => message.kind === 'tool-call');
            if (!parent || parent.kind !== 'tool-call') throw new Error(`open ${open}: the review Run's row must materialize`);
            const source = createTestSessionTranscriptSource({ messages, metadata: null });
            const screen = await renderScreen(<MessageView message={parent} metadata={null} sessionId="s1" />, source);

            const cards = screen.findAllByType(ReviewFindingsMessageCard);
            expect(cards, `open ${open}`).toHaveLength(1);
            expect(screen.getTextContent(), `open ${open}`).toContain(finding.title);
            expect(JSON.stringify(cards[0]!.props), `open ${open}`).toContain(payload.runRef.runId);
            await screen.unmount();
        }
    });
});
