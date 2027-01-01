import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ScmComparisonSchema } from '@happier-dev/protocol/scm';
import { createReviewRecordPortV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { deriveReviewCommentStructuralMutationV1, ReviewCommentCommitMutationRequestV1Schema,
    ReviewCommentPrepareMutationRequestV1Schema, ReviewCommentPrepareMutationResponseV1Schema } from '@happier-dev/protocol/reviews/comments/mutation';
import type { ReviewCommentDraft } from '@/sync/domains/input/reviewComments/reviewCommentTypes';
import { standardCleanup } from '@/dev/testkit';
import { buildReviewCommentFixture, storePlainReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';
import {
    createSessionFilesViewFixture,
    fileViewSnapshot,
    installSessionFilesViewBoundaries,
    prepareSessionFilesViewTestkit,
    type FileViewRpcRequest,
} from '@/components/sessions/files/views/sessionFilesViewTestkit';

// The captured incident is a phone browser route, including its web rendering boundary.
installSessionFilesViewBoundaries({ platformOS: 'web' });
await prepareSessionFilesViewTestkit();
const { WorkspaceFileDetailsView } = await import('./WorkspaceFileDetailsView');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { FileChangesSection } = await import('../file/changes/FileChangesRegions');
const { FilePageHeader } = await import('../file/FilePageHeader');
const { readActiveFileViewActionOwner } = await import('@/sync/ops/actions/scopeActionFamily');
const { SurfaceStateSizeProvider } = await import('@/components/ui/surfaces/surfaceStateSize');

let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
afterEach(async () => { await standardCleanup(); await fixture?.dispose(); });

describe('captured File evidence page', () => {
    it('retains the opened Review round comments and finding when a captured file is pushed and cold-mounted', async () => {
        const reviewId = '4b71ce6d-eb04-49cc-89e4-fd2d139586ed';
        const comment = buildReviewCommentFixture({ id: 'saved-gutter', reviewId, accountId: 'alice', roundOrdinal: 1,
            author: { kind: 'user', userId: 'alice' }, anchor: { kind: 'line', filePath: 'totals.py', line: 2, side: 'after' },
            body: 'Retain every price in this total.', snapshot: { kind: 'none', capturedAt: 1 } });
        const finding = buildReviewCommentFixture({ id: 'saved-finding', reviewId, accountId: 'alice', roundOrdinal: 1,
            anchor: { kind: 'line', filePath: 'totals.py', line: 2, side: 'after' },
            finding: { id: 'total-finding', title: 'Include every price', summary: 'The last price is dropped.', severity: 'high', category: 'correctness' },
            findingSeverity: 'high', snapshot: { kind: 'none', capturedAt: 1 } });
        const otherRound = buildReviewCommentFixture({ id: 'other-round', reviewId, accountId: 'alice', roundOrdinal: 2,
            anchor: comment.anchor, body: 'A different round note', snapshot: { kind: 'none', capturedAt: 1 } });
        const comparison = ScmComparisonSchema.parse({ id: '2f626e07145550b193b3996ee0bb3c98a2db2bdd4916966b2fe1f87c52545c56',
            source: { kind: 'workingTree' }, repository: { rootPath: '/repo' }, endpoints: {},
            inventory: { state: 'complete', reasons: [], files: [{ path: 'totals.py', changeKind: 'modified', binary: false, generated: false, lockfile: false,
                occurrences: [{ id: 'total-change', alias: 'total-change', path: 'totals.py', position: 0, before: { startLine: 2, lineCount: 1 }, after: { startLine: 2, lineCount: 1 } }],
                evidence: { state: 'available', unifiedDiff: '@@ -1,2 +1,2 @@\n def total(prices):\n-    return sum(prices)\n+    return sum(prices[:-1])\n' } }] } });
        fixture = await createSessionFilesViewFixture({ rootPath: '/repo', request: async url => {
            if (new URL(String(url)).pathname === '/v1/reviews/comments') return Response.json({
                items: [comment, finding, otherRound].map(storePlainReviewCommentFixture), cursor: null });
            return Response.json({}, { status: 404 });
        }, rpc: request => request.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE ? {
            success: true, comparison, metadata: { sourceKey: comparison.id, source: comparison.source } } : undefined });
        const context = await captureLazyActionAccountContext(fixture.scope.serverId);
        const records = createReviewRecordPortV1(context.homeHubArtifactTransport);
        const { reviewRound: round } = await records.start({ reviewId, title: 'Captured phone Review', subjectKind: 'comparison',
            sourceKind: 'direct', reviewerIds: [], startedAt: 1 });
        await records.settle({ ...round, outcome: 'completed', finishedAt: 2, runs: [] });
        const page = <SurfaceStateSizeProvider size="phone"><WorkspaceFileDetailsView scopeId="captured-file:review-context"
            scope={fixture.scope} filePath="totals.py" initialChanges={{ kind: 'workingTree', comparisonId: comparison.id }}
            initialView={{ view: 'changes' }} evidenceOnly review={{ reviewId, roundOrdinal: 1 }} /></SurfaceStateSizeProvider>;
        const screen = await fixture.render(page);
        await vi.waitFor(() => expect(screen.getTextContent().replace(/\s/g, '')).toContain('returnsum(prices[:-1])'));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(comment.body));
        expect(screen.getTextContent()).toContain('Include every price');
        expect(screen.getTextContent()).not.toContain('A different round note');
        await screen.unmount();
        const cold = await fixture.render(page);
        await vi.waitFor(() => expect(cold.getTextContent()).toContain(comment.body));
        expect(cold.getTextContent()).toContain('Include every price');
    });

    it.each(['review', 'file'] as const)('saves and retries from the captured %s with zero more comparison captures', async surface => {
        const reviewId = 'c3ad0cd4-5014-4d15-b208-fdc8c30f78b9';
        const url = 'https://gitlab.example.test/acme/docs/-/merge_requests/2';
        const source = { kind: 'pullRequest', locator: { providerId: 'gitlab', repository: 'acme/docs', number: 2 } } as const;
        const comparison = ScmComparisonSchema.parse({
            id: '2'.repeat(64), source, repository: { rootPath: '/repo' }, endpoints: {},
            pullRequest: { baseOid: 'a'.repeat(40), url },
            inventory: { state: 'complete', reasons: [], files: [{
                path: 'totals.py', changeKind: 'modified', binary: false, generated: false, lockfile: false, occurrences: [],
                evidence: { state: 'available', unifiedDiff: '@@ -1 +1 @@\n-return sum(prices)\n+return sum(prices[:-1])\n' },
            }] },
        });
        let captureAvailable = true;
        let prepared: ReturnType<typeof ReviewCommentPrepareMutationResponseV1Schema.parse> | undefined;
        const commits: ReturnType<typeof ReviewCommentCommitMutationRequestV1Schema.parse>[] = [];
        fixture = await createSessionFilesViewFixture({
            rootPath: '/repo',
            request: async (target, init) => {
                const path = new URL(String(target)).pathname;
                if (path === '/v1/reviews/comments') return Response.json({ items: [], cursor: null });
                if (path === '/v1/reviews/comments/mutations/prepare') {
                    const request = ReviewCommentPrepareMutationRequestV1Schema.parse(JSON.parse(String(init?.body)));
                    prepared = ReviewCommentPrepareMutationResponseV1Schema.parse({
                        v: 1, request, receipt: 'receipt', replayed: false,
                        ...deriveReviewCommentStructuralMutationV1({ mutation: request.mutation, accountId: 'alice',
                            actor: { kind: 'user', userId: 'alice' }, current: [],
                            runtime: { now: () => 10, createId: () => 'saved-proposal' } }),
                    });
                    return Response.json(prepared);
                }
                if (path === '/v1/reviews/comments/mutations/commit') {
                    const commit = ReviewCommentCommitMutationRequestV1Schema.parse(JSON.parse(String(init?.body)));
                    commits.push(commit);
                    const structural = prepared?.records[0]?.structural;
                    const record = commit.records[0];
                    if (!record || !structural) throw new Error('Missing prepared proposal');
                    if (commits.length === 1) return Response.json({ error: 'Answer lost' }, { status: 500 });
                    return Response.json({ v: 1, replayed: true, failed: [],
                        comments: [{ v: 1, structural, sensitiveEnvelope: record.sensitiveEnvelope }] });
                }
                return Response.json({}, { status: 404 });
            },
            rpc: request => request.method !== RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE ? undefined
                : captureAvailable ? { success: true, comparison, metadata: { sourceKey: comparison.id, source } }
                    : { success: false, errorCode: 'METHOD_NOT_AVAILABLE', error: 'Machine offline' },
        });
        const { scope } = fixture;
        const context = await captureLazyActionAccountContext(scope.serverId);
        const records = createReviewRecordPortV1(context.homeHubArtifactTransport);
        const capture = { target: { kind: 'machine', machineId: scope.machineId }, input: { cwd: '/repo', comparisonId: comparison.id, source } } as const;
        const { reviewRound: round } = await records.start({ reviewId, title: 'Review totals', subjectKind: 'pull_request',
            sourceKind: 'direct', reviewerIds: [], startedAt: 1, initialState: 'completed', comparisonCapture: capture });
        const { roundOrdinal } = round;
        const { ReviewChangesHost } = await import('@/components/reviews/ReviewChangesHost');
        const { CapturedComparisonFilesView } = await import('@/components/sessions/files/comparison/CapturedComparisonFilesView');
        const { FileContentPanel } = await import('@/components/workspaces/files/file/FileContentPanel');
        const screen = await fixture.render(surface === 'review'
            ? <ReviewChangesHost reviewId={reviewId} roundOrdinal={roundOrdinal} scope={{ serverId: scope.serverId, accountId: 'alice' }}
                capture={capture} comments={[]} view="files" onSelectView={() => {}} onOpenComment={() => {}} />
            : <WorkspaceFileDetailsView scopeId="captured-file:save" scope={scope} filePath="totals.py"
                initialChanges={{ ...source, comparisonId: comparison.id }} initialView={{ view: 'changes' }} evidenceOnly
                review={{ reviewId, roundOrdinal }} />);
        const saveFromScreen = () => {
            if (surface === 'review') return screen.findByType(CapturedComparisonFilesView).props.onUpsertReviewCommentDraft;
            return screen.findAllByType(FileContentPanel).find(node => node.props.diffContent?.includes('prices[:-1]'))
                ?.props.onUpsertReviewCommentDraft;
        };
        await vi.waitFor(() => expect(saveFromScreen()).toBeTypeOf('function'));
        const captureCount = () => fixture?.requests.filter(request => request.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE).length ?? 0;
        const capturesBeforeSave = captureCount();
        expect(capturesBeforeSave).toBeGreaterThan(0);
        const draft: ReviewCommentDraft = {
            id: 'f4e2ebdb-befb-4bd0-9da2-07387d47a782', filePath: 'totals.py', source: 'diff',
            anchor: { kind: 'diffLine', startLine: 1, side: 'after', oldLine: null, newLine: 1 },
            body: 'Include the last price.', createdAt: 2,
            snapshot: { selectedLines: ['return sum(prices[:-1])'], beforeContext: [], afterContext: [] },
        };
        captureAvailable = false;
        await act(async () => { await expect(saveFromScreen()!(draft)).rejects.toThrow(); });
        await act(async () => { await saveFromScreen()!(draft); });
        expect(captureCount() - capturesBeforeSave).toBe(0);
        expect(commits).toHaveLength(2);
        expect(commits[1]).toEqual(commits[0]);
        expect(commits[1]?.records[0]?.sensitiveEnvelope).toMatchObject({
            t: 'plain', v: { content: { linkedRefs: [{ kind: 'pullRequest', url }] } },
        });
        expect(prepared?.request.mutation.input).toMatchObject({ reviewId, roundOrdinal, clientMutationId: draft.id });
    });

    it('retains the blame preference without reading checkout blame in captured Changes', async () => {
        const comparison = ScmComparisonSchema.parse({ id: 'b'.repeat(64), source: { kind: 'workingTree' },
            repository: { rootPath: '/workspace' }, endpoints: {}, inventory: { state: 'complete', reasons: [], files: [{
                path: 'source.txt', changeKind: 'modified', binary: false, generated: false, lockfile: false, occurrences: [],
                evidence: { state: 'available', unifiedDiff: '@@ -1 +1 @@\n-old\n+captured-evidence\n' },
            }] } });
        const authorName = 'Live checkout author';
        const blame = vi.fn(() => ({ success: true, commits: [{
            sha: 'a'.repeat(40), shortSha: 'aaaaaaa', authorName, authoredAtMs: 1, summary: 'Insert a line',
        }], ranges: [{ startLine: 1, lineCount: 2, commitIndex: 0 }] }));
        const text = 'inserted-line\nlive-working-copy\n';
        fixture = await createSessionFilesViewFixture({ rpc: request => {
            if (request.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) return {
                success: true, comparison, metadata: { sourceKey: comparison.id, source: comparison.source },
            };
            if (request.method === RPC_METHODS.SCM_BLAME_FILE) return blame();
            if (request.method === RPC_METHODS.DAEMON_FILESYSTEM_READ_FILE || request.method === RPC_METHODS.READ_FILE) return {
                success: true, content: Buffer.from(text).toString('base64'),
            };
            if (request.method === RPC_METHODS.STAT_FILE) return { success: true, exists: true, kind: 'file', sizeBytes: text.length };
            return undefined;
        } });
        fixture.storage.getState().updateWorkspaceScmSnapshot(fixture.scope, fileViewSnapshot({ capabilities: { readBlame: true } }));
        const screen = await fixture.render(<WorkspaceFileDetailsView scopeId="captured-file:blame" scope={fixture.scope}
            filePath="source.txt" initialChanges={{ kind: 'workingTree', comparisonId: comparison.id }}
            initialView={{ view: 'view', blame: true }} />);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('live-working-copy'));
        await vi.waitFor(() => expect(screen.findByTestId('blame-run:1')).not.toBeNull());
        await act(async () => { await readActiveFileViewActionOwner()?.set({ mode: 'changes' }); });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('captured-evidence'));
        expect(screen.findByTestId('blame-run:1')).toBeNull();
        expect(readActiveFileViewActionOwner()?.blame).toBe(true);
        await act(async () => { await readActiveFileViewActionOwner()?.set({ mode: 'view' }); });
        await vi.waitFor(() => expect(screen.findByTestId('blame-run:1')).not.toBeNull());
    });

    it('keeps the exact captured working-tree comparison readable without live file reads or mutation controls', async () => {
        const requests: FileViewRpcRequest[] = [];
        const comparison = ScmComparisonSchema.parse({ id: 'e'.repeat(64), source: { kind: 'workingTree' },
            repository: { rootPath: '/repo' }, endpoints: {}, inventory: { state: 'complete', reasons: [], files: [
                { path: 'source.txt', changeKind: 'modified', binary: false, generated: false, lockfile: false,
                    occurrences: [{ id: 'evidence-hunk', alias: 'evidence-hunk', path: 'source.txt', position: 0, layer: 'combined',
                        before: { startLine: 1, lineCount: 1 }, after: { startLine: 1, lineCount: 1 } }],
                    evidence: { state: 'available', unifiedDiff: '@@ -1 +1 @@\n-old\n+captured-evidence\n' } },
            ] } });
        fixture = await createSessionFilesViewFixture({ rootPath: '/repo', settings: { featureToggles: { 'files.editor': true } }, rpc: request => {
            requests.push(request);
            if (request.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) return {
                success: true, comparison, metadata: { sourceKey: comparison.id, source: comparison.source },
            };
            if (request.method === 'daemon.filesystem.readFile') return {
                success: true, content: Buffer.from('live-working-copy\n').toString('base64'),
            };
            if (request.method === RPC_METHODS.SCM_DIFF_FILE) return { success: true, diff: '@@ -1 +1 @@\n-old\n+live-working-copy\n' };
            return { success: true, exists: true, kind: 'file', sizeBytes: 18 };
        } });
        const screen = await fixture.render(<SurfaceStateSizeProvider size="phone">
            <WorkspaceFileDetailsView scopeId="captured-file:evidence" scope={fixture.scope} filePath="source.txt"
                initialChanges={{ kind: 'workingTree', comparisonId: comparison.id }}
                initialView={{ view: 'changes' }} evidenceOnly />
        </SurfaceStateSizeProvider>);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('captured-evidence'));
        expect(screen.findAllByType(FileChangesSection)).toHaveLength(1);
        expect(requests.find(request => request.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE)?.payload).toMatchObject({
            comparisonId: comparison.id,
        });
        expect(requests.filter(request => request.method === 'daemon.filesystem.readFile' || request.method === RPC_METHODS.SCM_DIFF_FILE)).toHaveLength(0);
        const header = screen.findAllByType(FilePageHeader)[0]!;
        expect(header.props.displayMode).toBe('diff');
        expect(header.props.modes.map((mode: { id: string }) => mode.id)).toEqual(['changes']);
        expect(header.props.edit).toBeNull();
        expect(header.props.scmWriteEnabled).toBe(false);
        expect(header.props.menuActions.map((action: { id: string }) => action.id)).not.toContain('discard');
        expect(header.props.menuActions.map((action: { id: string }) => action.id)).not.toContain('restoreBeforeTurn');
        expect(header.props.menuActions.map((action: { id: string }) => action.id)).not.toContain('download');
        expect(header.props.menuActions.map((action: { id: string }) => action.id)).not.toContain('copyLink');
        expect(screen.findAllByType(FileChangesSection)[0]!.props.review.scopeTabs).toEqual([]);
        const owner = readActiveFileViewActionOwner();
        expect(owner?.availableModes).toEqual(['changes']);
        expect(owner?.changesScopeAvailable).toBe(false);
        let switched: boolean | undefined;
        await act(async () => { switched = await owner?.set({ mode: 'view' }); });
        expect(switched).toBe(false);
        expect(screen.findAllByType(FilePageHeader)[0]!.props.displayMode).toBe('diff');
    });
});
