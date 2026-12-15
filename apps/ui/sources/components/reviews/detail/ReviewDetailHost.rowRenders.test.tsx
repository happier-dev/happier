import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';

import { standardCleanup } from '@/dev/testkit';
import { buildReviewCommentFixture, storePlainReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createCommittedFiberRenderCounter, readTestRendererRoot } from '@/dev/testkit/performance/committedFiberCounts';
import { createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { resetReviewRunCommentsForTests } from '@/sync/domains/reviews/comments/reviewRunComments';

installSessionFilesViewBoundaries({ platformOS: 'web' });
await prepareSessionFilesViewTestkit();

let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
afterEach(async () => {
    vi.restoreAllMocks();
    standardCleanup();
    resetReviewRunCommentsForTests();
    await fixture?.dispose();
    fixture = undefined;
});

function makeFindingComment(reviewId: string, accountId: string, index: number): ReviewCommentV1 {
    return {
        ...buildReviewCommentFixture({
            id: `finding-comment-${index}`,
            sessionId: 'sess-review-perf',
            runId: 'run-review-perf',
            state: 'open',
            serverRevision: 1,
        }),
        accountId,
        reviewId,
        roundOrdinal: 1,
        findingId: `f-${index}`,
        findingIdentity: index.toString(16).padStart(64, '0'),
        findingSeverity: 'high',
        finding: {
            id: `f-${index}`,
            title: `Finding ${index}`,
            summary: `Summary for finding ${index}`,
            severity: 'high',
            category: 'correctness',
            filePath: `src/file-${index}.ts`,
            startLine: index + 1,
            endLine: index + 1,
        },
        appearances: [{ roundOrdinal: 1, runId: 'run-review-perf', reviewerId: 'claude-reviewer' }],
    };
}

describe('ReviewDetailHost finding row render locality', () => {
    it('isolates open, switch and close to affected rows in a twelve-finding Review', { timeout: 180_000 }, async () => {
        const reviewId = 'perf-finding-rows';
        const storedComments = Array.from({ length: 12 }, (_, i) =>
            storePlainReviewCommentFixture(makeFindingComment(reviewId, 'alice', i)),
        );
        fixture = await createSessionFilesViewFixture({
            serverUrl: 'https://review-rows.test',
            request: async (url) => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/reviews/comments') {
                    return Response.json({ items: storedComments, cursor: null });
                }
                if (path === '/v1/reviews/get') {
                    return Response.json({
                        review: {
                            reviewId,
                            projectSourceId: null,
                            workflowId: null,
                            workflowRunId: null,
                            sourceSessionId: null,
                            sourceSessionSeq: null,
                            subjectKind: 'repository',
                            sourceKind: 'direct',
                            state: 'completed',
                            currentRoundOrdinal: 1,
                            startedAt: 1,
                            finishedAt: 2,
                            createdAt: 1,
                            updatedAt: 2,
                            counts: { total: 12, needsDecision: 12 },
                        },
                        human: {
                            reviewId,
                            roundOrdinal: 1,
                            requests: [],
                            verdicts: [],
                            needsYou: {
                                reviewId,
                                roundOrdinal: 1,
                                reason: 'review_needs_you',
                                needsYou: false,
                                requestedVerdict: false,
                                pendingDecisions: true,
                                canSubmitVerdict: false,
                            },
                        },
                    });
                }
                if (path.includes('/v1/reviews/') && path.includes('history')) {
                    return Response.json({ items: [] });
                }
                return null;
            },
        });

        const artifact: DecryptedArtifact = {
            id: reviewId,
            sourceServerId: fixture.scope.serverId,
            title: 'Row render perf review',
            isDecrypted: true,
            header: { kind: 'review.v1', v: 1, reviewId, title: 'Row render perf review' },
            body: JSON.stringify({
                v: 1,
                rounds: [{
                    ordinal: 1,
                    state: 'completed',
                    startedAt: 1,
                    finishedAt: 2,
                    reviewerIds: ['claude-reviewer'],
                    reviewerDisplayNames: { 'claude-reviewer': 'Claude' },
                    runs: [],
                }],
            }),
            ownerAccountId: 'alice',
            access: 'owner',
            storageMode: 'plain',
            headerVersion: 1,
            bodyVersion: 1,
            seq: 1,
            createdAt: 1,
            updatedAt: 2,
        };
        fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));

        const { ReviewDetailHost } = await import('./ReviewDetailHost');
        const { ReviewFindingsList } = await import('./ReviewFindingsList');
        const { ReviewFindingRow } = await import('@/components/sessions/reviews/findings/ReviewFindingRow');

        const counter = createCommittedFiberRenderCounter();
        let readRoot: ReturnType<typeof readTestRendererRoot> | undefined;
        const screen = await fixture.render(
            <React.Profiler id="review-detail-rows" onRender={() => {
                if (readRoot) counter.onCommitRoot(readRoot());
            }}>
                <ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />
            </React.Profiler>,
        );
        try {
            const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
            await waitForHomeGovernance(() => {
                expect(screen.findAllByType(ReviewFindingRow)).toHaveLength(12);
            });
            readRoot = readTestRendererRoot(screen.tree.root);
            async function toggle(rowId: string, expandedIds: readonly string[], maximumRowCommits: number) {
                const row = screen.findAllByType(ReviewFindingRow).find(item => item.props.rowId === rowId);
                if (!row) throw new Error(`Missing finding ${rowId}`);
                counter.start();
                await act(async () => {
                    row.props.onToggleExpanded(rowId);
                });
                const snapshot = counter.read();
                const counts = {
                    list: snapshot.rendersFor(ReviewFindingsList),
                    listRows: snapshot.renders.get('FindingRow') ?? 0,
                    findingRows: snapshot.rendersFor(ReviewFindingRow),
                };
                console.info('Review finding expansion renders (12 rows)', { rowId, expandedIds, ...counts });
                expect(screen.findAllByType(ReviewFindingRow).filter(item => item.props.expanded).map(item => item.props.rowId))
                    .toEqual(expandedIds);
                expect(counts.list).toBe(0);
                expect(counts.listRows).toBe(0);
                expect(counts.findingRows).toBeGreaterThan(0);
                expect(counts.findingRows).toBeLessThanOrEqual(maximumRowCommits);
            }
            // An opened row can update again when its history settles.
            await toggle('finding-comment-0', ['finding-comment-0'], 2);
            await toggle('finding-comment-1', ['finding-comment-1'], 3);
            await toggle('finding-comment-1', [], 1);
        } finally {
            await screen.unmount();
        }
    });
});
