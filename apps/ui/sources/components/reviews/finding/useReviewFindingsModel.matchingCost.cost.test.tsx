import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { buildReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storage';

import { useReviewFindingsModel, type ReviewFindingsMember } from './useReviewFindingsModel';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

afterEach(standardCleanup);

describe('useReviewFindingsModel finding-to-root matching cost contract', () => {
    it('matches retained findings to durable roots in O(R + F) instead of scanning all roots per finding', async () => {
        const count = 80;
        const reviewId = 'review-cost-1';
        const runId = 'run-cost-1';
        let rootFindingIdReads = 0;

        const comments: ReviewCommentV1[] = Array.from({ length: count }, (_, index) => {
            const findingId = `finding-${index}`;
            const raw = buildReviewCommentFixture({
                id: `root-${index}`,
                reviewId,
                runId,
                findingId,
                findingIdentity: String(index + 1).padStart(64, '0'),
                appearances: [{ roundOrdinal: 1, runId, reviewerId: 'reviewer-1' }],
                finding: {
                    id: findingId,
                    title: `Finding ${index}`,
                    summary: `Summary ${index}`,
                    severity: 'medium',
                    category: 'correctness',
                },
            });
            const tracked = { ...raw };
            Object.defineProperty(tracked, 'findingId', {
                enumerable: true,
                configurable: true,
                get() {
                    rootFindingIdReads += 1;
                    return findingId;
                },
            });
            return tracked;
        });

        const member: ReviewFindingsMember = {
            runId,
            backendId: 'codex',
            reviewerLabel: 'Codex',
            findings: Array.from({ length: count }, (_, index) => ({
                id: `finding-${index}`,
                title: `Finding ${index}`,
                summary: `Summary ${index}`,
                severity: 'medium' as const,
                category: 'correctness' as const,
            })),
            commentByFindingId: new Map(),
            originalByFindingId: {},
            threadsByFindingId: {},
            sessionId: 'session-cost-1',
            followUp: { available: true },
            threadRefsByFindingId: {},
            questions: [],
            assumptions: [],
        };

        const members = [member];
        const record = {
            round: { reviewId, roundOrdinal: 1, startedAt: 1, state: 'completed' as const, reviewerIds: ['reviewer-1'] },
            comments,
        };

        storage.getState().applySessions([createSessionFixture({ id: 'session-cost-1', serverId: 'server-1' })]);
        const hook = await renderHook(() =>
            useReviewFindingsModel({
                members,
                record,
                reviewerCount: 1,
                scope: null,
                accountLifetime: null,
                serverId: 'server-1',
                sessionId: 'session-cost-1',
                canAct: true,
                pending: {},
                onDecideComment: async () => true,
            }),
        );

        try {
            const rows = hook.getCurrent().rows;
            expect(rows).toHaveLength(count);
            expect(rows.every((row) => row.askContext?.draftRunId === runId && row.followUp?.available === true)).toBe(true);
            // O(R + F) pre-indexing reads each root's findingId once (80 reads); O(F * R) linear scan reads ~3,240 times.
            expect(rootFindingIdReads).toBeLessThanOrEqual(count * 2);
        } finally {
            await hook.unmount();
        }
    });
});
