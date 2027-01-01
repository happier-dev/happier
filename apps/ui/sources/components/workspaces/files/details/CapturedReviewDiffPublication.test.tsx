import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { REVIEW_PUBLICATION_PREVIEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ScmComparisonSchema } from '@happier-dev/protocol/scm';
import { createReviewRecordPortV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ReviewCommentListResponseV1Schema } from '@happier-dev/protocol/reviews/comments/actions';
import { type StoredReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/content';
import { deriveReviewCommentStructuralMutationV1, ReviewCommentCommitMutationRequestV1Schema,
    ReviewCommentPrepareMutationRequestV1Schema, ReviewCommentPrepareMutationResponseV1Schema } from '@happier-dev/protocol/reviews/comments/mutation';
import { isReviewPublicationCommentForEntryV1 } from '@happier-dev/protocol/reviews/reviewPublicationPreviewV1';
import { standardCleanup } from '@/dev/testkit';
import { createSessionFilesViewFixture, installSessionFilesViewBoundaries,
    prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { readTriageReviewPublicationPlacementV1 } from '../../../../../../../packages/triage-sources/src/projection/reviewPublicationHeadAnchor';

installSessionFilesViewBoundaries({
    reactNativeOverrides: { useWindowDimensions: () => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }) },
});
await prepareSessionFilesViewTestkit();
const { ReviewCommentInlineComposer } = await import('@/components/ui/code/reviewComments/ReviewCommentInlineComposer');
const { WorkspaceFileDetailsView } = await import('./WorkspaceFileDetailsView');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { createReviewCommentsActions } = await import('@/sync/domains/reviews/comments/actions');
const { createFrontDoorUiActionExecutor } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');

let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
afterEach(async () => { await standardCleanup(); await fixture?.dispose(); });

it('previews a new captured File diff comment on its GitLab line', async () => {
    const reviewId = 'c3ad0cd4-5014-4d15-b208-fdc8c30f78b9';
    const commentId = 'pantry-proposal';
    const url = 'https://gitlab.example.test/qd-lab/pantry/-/merge_requests/2';
    const baseSha = 'c8e4845f1cbd9c7d5937e102519ce5d9fcba910f';
    const headSha = '7001208035d263492f6b10a189f87e9ef1d2f71c';
    const source = { kind: 'pullRequest', locator: { providerId: 'gitlab', repository: 'qd-lab/pantry', number: 2 } } as const;
    const comparison = ScmComparisonSchema.parse({
        id: '2'.repeat(64), source, repository: { rootPath: '/repo' }, endpoints: { before: baseSha, after: headSha },
        pullRequest: { baseOid: 'd'.repeat(40), url },
        inventory: { state: 'complete', reasons: [], files: [{
            path: 'README.md', changeKind: 'modified', binary: false, generated: false, lockfile: false, occurrences: [],
            evidence: { state: 'available', unifiedDiff: '@@ -7,0 +8 @@\n+Use the last item.\n' },
        }] },
    });
    let prepared: ReturnType<typeof ReviewCommentPrepareMutationResponseV1Schema.parse> | undefined;
    let stored: StoredReviewCommentV1 | undefined;
    fixture = await createSessionFilesViewFixture({
        rootPath: '/repo',
        request: async (target, init) => {
            const path = new URL(String(target)).pathname;
            if (path === '/v1/reviews/comments') return Response.json({ items: stored ? [stored] : [], cursor: null });
            if (path === '/v1/reviews/comments/mutations/prepare') {
                const request = ReviewCommentPrepareMutationRequestV1Schema.parse(JSON.parse(String(init?.body)));
                prepared = ReviewCommentPrepareMutationResponseV1Schema.parse({
                    v: 1, request, receipt: 'receipt', replayed: false,
                    ...deriveReviewCommentStructuralMutationV1({ mutation: request.mutation, accountId: 'alice',
                        actor: { kind: 'user', userId: 'alice' }, current: [],
                        runtime: { now: () => 10, createId: () => commentId } }),
                });
                return Response.json(prepared);
            }
            if (path === '/v1/reviews/comments/mutations/commit') {
                const commit = ReviewCommentCommitMutationRequestV1Schema.parse(JSON.parse(String(init?.body)));
                const structural = prepared?.records[0]?.structural;
                const record = commit.records[0];
                if (!record || !structural) throw new Error('Expected the prepared proposal');
                stored = { v: 1, structural, sensitiveEnvelope: record.sensitiveEnvelope };
                return Response.json({ v: 1, replayed: false, failed: [], comments: [stored] });
            }
            return Response.json({}, { status: 404 });
        },
        rpc: request => request.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE
            ? { success: true, comparison, metadata: { sourceKey: comparison.id, source } } : undefined,
    });
    const { scope } = fixture;
    const account = { serverId: scope.serverId, accountId: 'alice' };
    const context = await captureLazyActionAccountContext(scope.serverId);
    const records = createReviewRecordPortV1(context.homeHubArtifactTransport);
    const capture = { target: { kind: 'machine', machineId: scope.machineId }, input: { cwd: '/repo', comparisonId: comparison.id, source } } as const;
    const { reviewRound: { roundOrdinal } } = await records.start({ reviewId, title: 'Review Pantry',
        subjectKind: 'pull_request', sourceKind: 'direct', reviewerIds: [], reviewedHead: headSha, startedAt: 1,
        initialState: 'completed', comparisonCapture: capture });
    const screen = await fixture.render(
        <WorkspaceFileDetailsView scopeId="captured-file:publication" scope={scope} filePath="README.md"
            initialChanges={{ ...source, comparisonId: comparison.id }} initialView={{ view: 'changes' }} evidenceOnly
            review={{ reviewId, roundOrdinal }} />,
    );

    const addComment = 'review-comment-line-affordance';
    await vi.waitFor(() => expect(screen.findHostByTestId(addComment)).not.toBeNull());
    await screen.pressByTestIdAsync(addComment);
    const body = 'Keep the last item.';
    await act(async () => screen.findByType(ReviewCommentInlineComposer).props.onChange(body));
    await screen.pressByTestIdAsync('review-comment-composer-save');
    await vi.waitFor(() => expect(stored?.structural.id).toBe(commentId));

    const execute = createFrontDoorUiActionExecutor(undefined, { serverId: account.serverId, expectedAccountId: account.accountId });
    const { items } = ReviewCommentListResponseV1Schema.parse(
        await createReviewCommentsActions({ execute }).list({ reviewId, commentIds: [commentId] }),
    );
    const proposal = items.find(comment => isReviewPublicationCommentForEntryV1(comment, { kind: 'pullRequest', url }));
    if (!proposal) throw new Error('The saved comment is missing from the merge request preview');
    expect(proposal).toMatchObject({ body, anchor: { kind: 'line', filePath: 'README.md', line: 8, side: 'after' } });
    await expect(execute(REVIEW_PUBLICATION_PREVIEW_ACTION_ID_V1, {
        reviewId, roundOrdinal, headRevision: headSha, pullRequestUrl: url, commentIds: [proposal.id], includeWalkthrough: false,
    }, { confirmed: true })).resolves.toMatchObject({ status: 'current', commentIds: [commentId] });

    // The publication form uses this placement result to choose between the line and the whole merge request.
    expect(readTriageReviewPublicationPlacementV1(proposal, { baseRevision: baseSha, headRevision: headSha }, true))
        .toEqual({ kind: 'exact' });
    expect(proposal.snapshot).toMatchObject({
        kind: 'text', isUncommitted: false, diffContext: { side: 'after', baseSha, headSha },
    });
});
