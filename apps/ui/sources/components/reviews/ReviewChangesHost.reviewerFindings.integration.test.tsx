import * as React from 'react';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { act } from 'react-test-renderer';
import axios from 'axios';
import nacl from 'tweetnacl';
import { afterEach, expect, it, vi } from 'vitest';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ScmComparisonSchema, type ScmComparison } from '@happier-dev/protocol/scm/comparison';
import { ScmDiffFileResponseSchema, type ScmDiffFileResponse } from '@happier-dev/protocol/scm';
import { ReviewCommentPrincipalHeaderV1Schema, ReviewCommentPublicationPlanV1Schema, buildReviewCommentPublicationEntryV1,
    preflightReviewCommentPublicationRoutingV1 } from '@happier-dev/protocol/reviews/comments/actions';
import { ReviewCommentSnapshotV1Schema, type ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import { StoredReviewCommentV1Schema, type StoredReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/content';
import { deriveReviewCommentStructuralMutationV1, ReviewCommentCommitMutationRequestV1Schema,
    ReviewCommentPrepareMutationRequestV1Schema, type ReviewCommentPreparedRecordV1 } from '@happier-dev/protocol/reviews/comments/mutation';
import { ReviewCommentMutationBatchRequestV1Schema } from '@happier-dev/protocol/reviews/comments/transport';
import type { ReviewFinding } from '@happier-dev/protocol/reviews/ReviewFinding';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createPlainArtifactHttpFixture, projectArtifactBoundaryReadRow } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createAccountKvHttpFixture } from '@/dev/testkit/fixtures/accountKvHttpFixture';
import { prepareReviewRoundV1 } from '@happier-dev/protocol/reviews/prepareReviewRoundV1';
import { createReviewRecordPortV1, type ReviewArtifactTransportV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { standardCleanup } from '@/dev/testkit';
import { createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { createReviewRunCommentService } from '../../../../cli/src/agent/executionRuns/profiles/review/reviewComments';
import { createCliReviewCommentActionExecutorFromCredentials } from '../../../../cli/src/agent/reviews/comments/executor';
import { normalizeParsedReviewContent } from '../../../../cli/src/agent/reviews/normalize/normalizeStrictJsonReviewOutput';
import type { ExecutionRunState } from '../../../../cli/src/agent/runtime/bridges/executionRun/executionRunTypes';
import { readSliceFinding } from '../../../../../packages/plugins/review-slices/src/agent/reviews/state';
import { normalizeRoborevReview } from '../../../../../packages/plugins/review-panels/src/agent/reviews/document';
import { normalizeDeepSecFindings } from '../../../../../packages/plugins/review-deepsec/src/agent/reviews/findings';
import { parseDeepSecExport } from '../../../../../packages/plugins/review-deepsec/src/agent/reviews/exportOutput';
import { createCodeRabbitAgentOutput } from '../../../../../packages/plugins/review-coderabbit/src/agent/reviews/agentOutput';
import { createLocalScmRepositoryFixture, runScmExecutable } from '../../../../cli/src/testkit/scm/scmBackendContractFixtures';
import { captureScmComparison, deleteCapturedScmComparison } from '../../../../cli/src/scm/comparisons/captureScmComparison';
import { executeScmActionOperation } from '../../../../cli/src/scm/actions/executeScmActionOperation';
import { runWithScmAccountScope } from '../../../../cli/src/scm/accountScope';
import { ScmComparisonCaptureInputSchema } from '@happier-dev/protocol/scm/diffSummary';
import { runWithRealGitScmRuntime } from '../../../../../packages/plugins/scm-git/src/testkit/scmRuntime.test-support';

// The daemon-to-Home HTTP boundary is substituted; normalization, signing,
// materialization, captured evidence and the mounted Changes reader remain real.
vi.mock('axios', async importOriginal => {
    const actual = await importOriginal<typeof import('axios')>();
    return { ...actual, default: { ...actual.default, post: vi.fn(), get: vi.fn(), patch: vi.fn() } };
});
installSessionFilesViewBoundaries({ platformOS: 'web' });
await prepareSessionFilesViewTestkit();
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
const repositories: string[] = [];
const captures: Array<{ cwd: string; comparisonId: string }> = [];
function withCaptureScope<T>(run: () => Promise<T>) {
    return runWithScmAccountScope('review-carrying-capture', () => runWithRealGitScmRuntime(run));
}

async function saveCapturedRound(cwd: string, baseOid: string, headOid: string) {
    // Keep only the Home's storage boundary in memory. The round admission and
    // the record writer produce the capture address and the bytes the App opens.
    let stored: Awaited<ReturnType<ReviewArtifactTransportV1['read']>> = null;
    const transport: ReviewArtifactTransportV1 = {
        read: async () => stored,
        create: async input => (stored = { ...input, revision: { headerVersion: 1, bodyVersion: 1 } }),
        update: async input => {
            if (!stored || stored.revision.bodyVersion !== input.expectedRevision.bodyVersion) {
                return { ok: false, errorCode: 'conflict' };
            }
            const revision = { headerVersion: stored.revision.headerVersion + 1, bodyVersion: stored.revision.bodyVersion + 1 };
            stored = { ...input, revision };
            return { ok: true, revision };
        },
    };
    const records = createReviewRecordPortV1(transport);
    const previous = await records.start({
        reviewId: 'review', title: 'Pinned changes', subjectKind: 'comparison', sourceKind: 'direct',
        reviewerIds: ['claude'], reviewedHead: baseOid, startedAt: 1, initialState: 'completed',
    });
    const source = { kind: 'revisionRange', baseOid, headOid } as const;
    const prepared = await prepareReviewRoundV1({
        reviewRound: previous.reviewRound,
        reviewInput: ReviewStartInputSchema.parse({ cwd, source, instructions: 'Review the total.',
            reviewers: [{ kind: 'engine', engineId: 'codex' }] }),
        comparisonCapture: { cwd, source },
        previousRoundContext: {},
    }, {
        reviewRecords: records, comparisonTarget: { kind: 'machine', machineId: 'm1' }, sourceKind: 'direct', startedAt: 2,
        captureComparison: async input => {
            const { source: requestedSource } = input;
            if (!requestedSource) throw new Error('Expected the review comparison source');
            const { comparison } = await withCaptureScope(() => captureScmComparison({ ...input, source: requestedSource }));
            captures.push({ cwd, comparisonId: comparison.id });
            return comparison;
        },
    });
    await records.settle({ ...prepared.reviewRound, outcome: 'completed', finishedAt: 3, runs: [] });
    const artifact = await transport.read(prepared.reviewRound.reviewId);
    if (!prepared.comparison || !artifact || typeof artifact.body !== 'string') {
        throw new Error('Review admission did not persist the captured round');
    }
    return { comparison: prepared.comparison, reviewRound: prepared.reviewRound, artifact: { ...artifact, body: artifact.body } };
}

afterEach(async () => {
    standardCleanup(); await fixture?.dispose(); vi.clearAllMocks();
    try {
        for (const capture of captures.splice(0)) await withCaptureScope(() => deleteCapturedScmComparison(capture));
    } finally {
        await Promise.all(repositories.splice(0).map(path => rm(path, { recursive: true, force: true })));
    }
});

type Reviewer = 'claude' | 'codex' | 'clawpatch' | 'roborev' | 'deepsec' | 'coderabbit' | 'hunt';
const finding = { id: 'finding', title: 'Total subtracts prices', summary: 'Addition is required.',
    severity: 'high', category: 'correctness', filePath: 'total.ts', startLine: 2 } satisfies ReviewFinding;

function reviewerFindings(reviewer: Reviewer, startLine = 2, fileOnly = false): readonly ReviewFinding[] {
    if (reviewer === 'clawpatch') return [readSliceFinding({ schemaVersion: 1, findingId: 'native', featureId: 'totals',
        category: 'bug', severity: 'high', confidence: 'high', title: finding.title, reasoning: finding.summary,
        evidence: [{ path: 'total.ts', ...(fileOnly ? { startLine: null, endLine: null } : { startLine, endLine: startLine }) }], recommendation: 'Add each price.' }, 'native', 'run', 0).finding];
    if (reviewer === 'roborev') return normalizeRoborevReview({ structured_output: { schema_version: 3,
        summary: 'Reviewed', verdict: 'fail', findings: [{ problem: finding.title, severity: 'high', fix: 'Add each price.',
            file: 'total.ts', start_line: startLine, end_line: startLine }] } }).findings;
    if (reviewer === 'deepsec') return normalizeDeepSecFindings(parseDeepSecExport(JSON.stringify([{
        title: finding.title, description: finding.summary, severity: 'HIGH', metadata: { filePath: 'total.ts', lineNumbers: [startLine] } }])));
    if (reviewer === 'coderabbit') {
        const chunks: string[] = [];
        const output = createCodeRabbitAgentOutput(chunk => chunks.push(chunk));
        output.write(new TextEncoder().encode([
            JSON.stringify({ type: 'finding', title: finding.title, comment: finding.summary, severity: 'major', fileName: 'total.ts', startLine, endLine: startLine }),
            JSON.stringify({ type: 'complete', status: 'review_completed', findings: 1 }), '',
        ].join('\n')));
        expect(output.finish(0).hasReviewResult).toBe(true);
        const content = normalizeParsedReviewContent({ value: JSON.parse(chunks.join('')), generatedAtMs: 1 });
        if (!content) throw new Error('CodeRabbit fixture did not normalize');
        return content.findings;
    }
    const content = normalizeParsedReviewContent({ value: { summary: 'Reviewed', reviewOutcome: 'complete',
        findings: [{ ...finding, startLine: fileOnly ? undefined : startLine }] }, generatedAtMs: 1 });
    if (!content) throw new Error('Agent fixture did not normalize');
    return content.findings;
}

it.each([
    ...(['claude', 'codex', 'clawpatch', 'roborev', 'deepsec', 'coderabbit', 'hunt'] as const)
        .map(reviewer => ({ reviewer, scope: 'comparison' as const, fileOnly: false })),
    ...(['clawpatch', 'hunt'] as const).flatMap(reviewer => [false, true]
        .map(fileOnly => ({ reviewer, scope: 'repository' as const, fileOnly }))),
])('materializes $reviewer $scope findings into Changes (file-only: $fileOnly)', async ({ reviewer, scope, fileOnly }) => {
        const realCapture = reviewer === 'claude' && scope === 'comparison';
        const repository = scope === 'repository' || realCapture
            ? createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-review-inline-' }) : null;
        const cwd = repository?.rootPath ?? '/repo';
        const startLine = scope === 'repository' ? 12 : 2;
        if (repository) repositories.push(cwd);
        if (scope === 'repository') {
            await writeFile(join(cwd, 'total.ts'), `${'// Existing context\n'.repeat(10)}export function total(prices: number[]) {\n  return prices.reduce((sum, price) => sum - price, 0);\n}\n`);
            runScmExecutable(cwd, 'git', ['add', 'total.ts']);
            runScmExecutable(cwd, 'git', ['commit', '-m', 'Existing repository total']);
            expect(runScmExecutable(cwd, 'git', ['status', '--porcelain'])).toBe('');
        }
        let comparison: ScmComparison;
        let retained: Awaited<ReturnType<typeof saveCapturedRound>> | undefined;
        if (realCapture) {
            const writeTotal = (operator: '+' | '-') => writeFile(join(cwd, 'total.ts'),
                `export function total(prices: number[]) {\n  return prices.reduce((sum, price) => sum ${operator} price, 0);\n}\n`);
            const commit = (message: string) => {
                runScmExecutable(cwd, 'git', ['add', 'total.ts']);
                runScmExecutable(cwd, 'git', ['commit', '-m', message]);
                return runScmExecutable(cwd, 'git', ['rev-parse', 'HEAD']).trim();
            };
            await writeTotal('+');
            const baseOid = commit('Add the total');
            await writeTotal('-');
            const headOid = commit('Change the total calculation');
            retained = await saveCapturedRound(cwd, baseOid, headOid);
            comparison = retained.comparison;
            expect(comparison.endpoints).toMatchObject({ before: baseOid, after: headOid });
            await writeTotal('+');
            commit('Change the live branch after capture');
        } else comparison = ScmComparisonSchema.parse({ id: 'a'.repeat(64), source: { kind: 'pullRequest', locator: {
            providerId: 'github', repository: 'qa/review', number: 1 } }, repository: { rootPath: '/repo' },
            endpoints: { before: 'b'.repeat(40), after: 'c'.repeat(40) },
            inventory: { state: 'complete', reasons: [], files: [{ path: 'total.ts', changeKind: 'modified', binary: false,
                generated: false, lockfile: false, occurrences: [{ id: 'total-change', alias: 'total-change', path: 'total.ts', position: 0,
                    before: { startLine: 2, lineCount: 1 }, after: { startLine: 2, lineCount: 1 } }], evidence: { state: 'available', unifiedDiff:
                    '@@ -1,3 +1,3 @@\n export function total(prices: number[]) {\n-  return prices.reduce((sum, price) => sum + price, 0);\n+  return prices.reduce((sum, price) => sum - price, 0);\n }\n' } }] } });
        const artifact = retained && createPlainArtifactHttpFixture({
            id: retained.artifact.artifactId, title: 'Pinned changes', isDecrypted: true,
            rawHeader: retained.artifact.header, body: retained.artifact.body, ...retained.artifact.revision,
            ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', seq: 1, createdAt: 1, updatedAt: 3,
        }, 'alice');
        vi.mocked(axios.get).mockImplementation(async url => {
            const path = new URL(url).pathname;
            if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
            if (artifact && path === `/v1/artifacts/${artifact.id}`) return { status: 200, data: artifact };
            throw new Error(`Unexpected daemon GET ${path}`);
        });
        const prepared = new Map<string, ReviewCommentPreparedRecordV1[]>();
        const stored: StoredReviewCommentV1[] = [];
        let nextReceipt = 0;
        vi.mocked(axios.post).mockImplementation(async (url, body) => {
            const path = new URL(url).pathname;
            const { items } = ReviewCommentMutationBatchRequestV1Schema.parse(body);
            if (path === '/v1/reviews/comments/mutations/prepareBatch') {
                return { status: 200, data: { items: items.map(({ input, principalHeader }) => {
                    const request = ReviewCommentPrepareMutationRequestV1Schema.parse(input);
                    if (!principalHeader) throw new Error('Review materialization did not send its signed principal');
                    const principal = ReviewCommentPrincipalHeaderV1Schema.parse(JSON.parse(
                        Buffer.from(principalHeader, 'base64url').toString('utf8')));
                    const receipt = `receipt-${++nextReceipt}`;
                    const derived = deriveReviewCommentStructuralMutationV1({
                        mutation: request.mutation, accountId: 'alice', actor: principal.actor, current: [],
                        runtime: { now: () => 1, createId: prefix => prefix === 'review-comment'
                            ? `saved-${reviewer}` : `${prefix}-${nextReceipt}` },
                        ...(principal.actor.kind === 'workflow' ? { workflowOriginSessionId: 's1' } : {}),
                    });
                    // The Home projects the appearance relation onto the stored comment; the derivation alone omits it.
                    const appearance = 'appearance' in request.mutation.input ? request.mutation.input.appearance : undefined;
                    const records = appearance === undefined ? derived.records : derived.records.map(record => ({
                        ...record, structural: { ...record.structural, appearances: [appearance] } }));
                    prepared.set(receipt, records);
                    return { ok: true, value: { v: 1, receipt, request, records, replayed: false, failed: derived.failed } };
                }) } };
            }
            if (path === '/v1/reviews/comments/mutations/commitBatch') {
                return { status: 200, data: { items: items.map(({ input }) => {
                    const commit = ReviewCommentCommitMutationRequestV1Schema.parse(input);
                    const records = prepared.get(commit.receipt);
                    if (!records || records.length !== commit.records.length) throw new Error('No matching prepared Review Comment');
                    const comments = commit.records.map((record, index) => StoredReviewCommentV1Schema.parse({
                        v: 1, structural: records[index]!.structural, sensitiveEnvelope: record.sensitiveEnvelope,
                    }));
                    stored.push(...comments);
                    return { ok: true, value: { v: 1, comments, replayed: false, failed: [] } };
                }) } };
            }
            throw new Error(`Unexpected daemon POST ${path}`);
        });
        const signingKeys = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(7));
        const execute = createCliReviewCommentActionExecutorFromCredentials({ credentials: { token: createAccountTokenForTests('alice', { currentAccount: true }), encryption: null },
                resolveAccountId: () => 'alice',
                resolveAccountStorage: async () => ({ mode: 'plain', material: null, admittedWritePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }) }),
                resolvePrincipalSigningContext: async () => ({ machineId: 'm1', installationId: 'installation',
                    privateKeyBase64Url: Buffer.from(signingKeys.secretKey).toString('base64url') }) });
        const saved: ReviewCommentV1[] = [];
        const batch = execute.createBatch;
        if (!batch) throw new Error('The native Review Comment executor lacks batch support');
        execute.createBatch = async (...args) => {
            const result = await batch(...args);
            for (const item of result) if (item.ok) saved.push(item.comment);
            return result;
        };
        const service = createReviewRunCommentService({ cwd, scope: { workspace: { machineId: 'm1', path: cwd } }, execute });
        const run = { runId: 'run', callId: 'call', sidechainId: 'sidechain', sessionId: 's1', depth: 0,
            intent: 'review', backendId: reviewer, backendTarget: { kind: 'builtInAgent', agentId: reviewer },
            instructions: 'Review', permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded',
            ioMode: 'request_response', status: 'running', startedAtMs: 1, intentInput: { reviewReviewerId: reviewer,
                ...(scope === 'repository' ? { scope } : {}) },
        } satisfies ExecutionRunState;
        const producer = reviewer === 'hunt' ? { session: { sessionId: 's1', localInputId: 'input', workflowRunId: 'workflow',
            stepId: 'review', invocationId: 'invocation', agentId: 'codex', reviewerId: reviewer } } : { run };
        const result = await service.materialize({ ...producer, findings: reviewerFindings(reviewer, startLine, fileOnly),
            reviewedFingerprint: null, ...(retained ? { review: retained.reviewRound } : {}),
            ...(scope === 'comparison' ? { comparison } : {}) });
        expect(result).toMatchObject({ status: 'materialized', failures: [] });
        expect(saved).toHaveLength(1);
        expect(saved[0]?.anchor).toEqual(fileOnly ? { kind: 'file', filePath: 'total.ts' }
            : { kind: 'line', filePath: 'total.ts', line: startLine, ...(scope === 'comparison' ? { side: 'after' } : {}) });
        expect(saved[0]).toMatchObject({
            snapshot: { kind: 'text', source: scope === 'comparison' ? 'diffSide' : 'workingTree',
                selectedLines: [fileOnly ? '// Existing context' : '  return prices.reduce((sum, price) => sum - price, 0);'] } });
        if (repository) await writeFile(join(cwd, 'total.ts'), 'CURRENT FILE MUST NOT REPLACE THE SAVED EVIDENCE\n');
        if (scope === 'comparison' && !retained) {
            const plan = ReviewCommentPublicationPlanV1Schema.parse({ target: { providerId: 'github', configuredAccountId: 'forge',
                entryRef: { sourceId: 'github', kindId: 'pull-request', collisionScope: 'qa/review', entryId: '1' }, subtarget: null },
                baseRevision: comparison.endpoints.before, headRevision: comparison.endpoints.after,
                entries: saved.map(comment => {
                    if (typeof comment.body !== 'string') throw new Error('Expected the saved plain finding body');
                    return buildReviewCommentPublicationEntryV1({
                        ...comment, body: comment.body, snapshot: ReviewCommentSnapshotV1Schema.parse(comment.snapshot),
                    });
                }), verdict: null });
            expect(preflightReviewCommentPublicationRoutingV1(plan)).toMatchObject({ kind: 'ready', inlineEntryIndexes: [0], verdictSummaryEntryIndexes: [] });
        }

        let capturedFile: ScmDiffFileResponse | undefined;
        const commentRequests: Array<string | null> = [];
        let testCommentRecovery = Boolean(retained);
        const createFixture = async (savedRound?: Awaited<ReturnType<typeof saveCapturedRound>>) => {
            const kv = savedRound ? createAccountKvHttpFixture() : null;
            const view = await createSessionFilesViewFixture({
                rootPath: cwd,
                request: async (url, init) => {
                    const path = new URL(String(url)).pathname;
                    if (path === '/v1/reviews/get' && artifact && savedRound) {
                        const { reviewId, roundOrdinal } = savedRound.reviewRound;
                        return Response.json({
                            review: { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'comparison',
                                sourceKind: 'direct', state: 'completed', currentRoundOrdinal: roundOrdinal, startedAt: 1,
                                finishedAt: 3, createdAt: 1, updatedAt: 3, counts: { total: 1, needsDecision: 1 } },
                            human: { reviewId, roundOrdinal, requests: [], verdicts: [], needsYou: {
                                reviewId, roundOrdinal, reason: 'review_needs_you', needsYou: true,
                                requestedVerdict: false, pendingDecisions: true, canSubmitVerdict: false } },
                            contentArtifact: projectArtifactBoundaryReadRow(artifact),
                        });
                    }
                    if (path === '/v1/reviews/comments') {
                        if (testCommentRecovery) {
                            const cursor = new URL(String(url)).searchParams.get('cursor');
                            commentRequests.push(cursor);
                            if (commentRequests.length === 1 || commentRequests.length === 3) {
                                return Response.json({ error: 'unavailable' }, { status: 500 });
                            }
                            if (!cursor) return Response.json({ items: [], cursor: 'next' });
                        }
                        return Response.json({ items: stored, cursor: null });
                    }
                    return kv ? kv.handleFetch(url, init) : Response.json({}, { status: 404 });
                },
                rpc: request => {
                    if (!savedRound) return request.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE
                        ? { success: true, comparison, metadata: { sourceKey: comparison.id, source: comparison.source } }
                        : undefined;
                    const operation = { input: request.payload, workingDirectory: cwd };
                    switch (request.method) {
                        case RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE: {
                            const input = ScmComparisonCaptureInputSchema.parse(request.payload);
                            expect(input.comparisonId).toBe(comparison.id);
                            return withCaptureScope(() => executeScmActionOperation({
                                ...operation, actionId: 'scm.diffSummary.capture',
                            }));
                        }
                        case RPC_METHODS.SCM_DIFF_FILE: {
                            expect(request.payload).toMatchObject({ cwd, captured: { comparisonId: comparison.id, path: 'total.ts' } });
                            return withCaptureScope(async () => {
                                const result = await executeScmActionOperation({ ...operation, actionId: 'scm.diff.file' });
                                capturedFile = ScmDiffFileResponseSchema.parse(result);
                                return capturedFile;
                            });
                        }
                        case RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_LIST:
                            return withCaptureScope(() => executeScmActionOperation({
                                ...operation, actionId: 'scm.diffSummary.result.list',
                            }));
                        default:
                            return undefined;
                    }
                },
            });
            if (artifact) view.artifacts.replaceStoredRow(artifact);
            return view;
        };
        const { ReviewChangesHost } = await import('./ReviewChangesHost');
        const { WorkspaceScmReviewBody } = await import('@/components/projects/scm/WorkspaceScmReviewBody');
        if (retained) {
            fixture = await createFixture(retained);
            const { createPluginUiPrivatePresentationHost } = await import('@/components/plugins/surfaces/pluginUiPrivatePresentationHost');
            const { HappierReviewRoundChanges } = await import('@happier-dev/plugin-ui/components');
            const { PluginUiPresentationHostProviderInternal } = await import('../../../../../packages/plugin-ui/src/presentationHost/context');
            const host = createPluginUiPrivatePresentationHost(undefined, { markdownWorkspace: {
                target: { kind: 'session', sessionId: 's1' }, serverId: fixture.scope.serverId,
            } });
            const round = { reviewId: retained.reviewRound.reviewId, roundOrdinal: retained.reviewRound.roundOrdinal, observedHead: comparison.endpoints.after ?? undefined };
            const view = fixture;
            const openFilesAndFindSavedFinding = async (props: React.ComponentProps<typeof HappierReviewRoundChanges>) => {
                const panel = await view.render(
                    <PluginUiPresentationHostProviderInternal host={host}>
                        <HappierReviewRoundChanges {...props} />
                    </PluginUiPresentationHostProviderInternal>,
                );
                try {
                    const filesTab = 'scm-comparison-view:files';
                    await expect.poll(() => panel.findByTestId(filesTab) !== null, { message: 'the saved round exposes Files' }).toBe(true);
                    await panel.pressByTestIdAsync(filesTab);
                    const body = panel.findByType(WorkspaceScmReviewBody);
                    const viewport = body.findAll(node => typeof node.props.onLayout === 'function')[0];
                    expect(viewport, 'the opened Files viewport can be measured').toBeDefined();
                    await act(async () => viewport!.props.onLayout({ nativeEvent: { layout: { width: 900, height: 360 } } }));
                    await expect.poll(() => ({
                        files: panel.findByTestId('captured-comparison-files') !== null,
                        reads: view.requests.map(request => request.method),
                    }), { message: 'Files renders the saved capture' }).toMatchObject({
                        files: true,
                        reads: expect.arrayContaining([RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE]),
                    });
                    await expect.poll(() => ({
                        requested: view.requests.some(request => request.method === RPC_METHODS.SCM_DIFF_FILE),
                        result: capturedFile,
                    }), { message: 'the mounted Changes pane receives saved B from the daemon' }).toMatchObject({
                        requested: true, result: { success: true, diff: expect.stringContaining('+  return prices.reduce((sum, price) => sum - price, 0);') },
                    });
                    if (testCommentRecovery) {
                        const comparisonReads = [...view.requests];
                        const retry = 'review-round-changes:comments-retry';
                        const more = 'review-round-changes:comments-more';
                        await expect.poll(() => panel.findByTestId(retry) !== null).toBe(true);
                        await panel.pressByTestIdAsync(retry);
                        await expect.poll(() => panel.findByTestId(more) !== null).toBe(true);
                        expect(commentRequests).toEqual([null, null]);
                        await panel.pressByTestIdAsync(more);
                        await expect.poll(() => ({
                            requests: [...commentRequests],
                            recoveryVisible: panel.findByTestId(more) != null && panel.getTextContent().includes('Retry'),
                        })).toEqual({ requests: [null, null, 'next'], recoveryVisible: true });
                        expect(panel.findByTestId('captured-comparison-files')).not.toBeNull();
                        await panel.pressByTestIdAsync(more);
                        expect(commentRequests).toEqual([null, null, 'next', 'next']);
                        await expect.poll(() => panel.findByTestId('review-finding-anchor:saved-claude')).not.toBeNull();
                        expect(view.requests).toEqual(comparisonReads);
                        testCommentRecovery = false;
                    }
                    await expect.poll(() => panel.findByTestId('review-finding-anchor:saved-claude') !== null,
                        { message: 'the finding is visible in the captured gutter' }).toBe(true);
                } finally {
                    await panel.unmount();
                }
            };
            await openFilesAndFindSavedFinding(round);
            // A Review opened as its own entry names no round: its current one opens.
            await openFilesAndFindSavedFinding({ reviewId: round.reviewId });
            expect(fixture.requests.some(request => request.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE)).toBe(true);
            expect(fixture.requests.some(request => request.method === RPC_METHODS.SCM_DIFF_FILE)).toBe(true);
            return;
        }
        fixture = await createFixture();
        const onOpenComment = vi.fn();
        const screen = await fixture.render(<ReviewChangesHost reviewId="review" roundOrdinal={1} scope={{ serverId: fixture.scope.serverId, accountId: 'alice' }}
            capture={scope === 'comparison' ? { target: { kind: 'machine', machineId: 'm1' }, input: { cwd, comparisonId: comparison.id, source: comparison.source } } : null}
            comments={saved} view="files" onSelectView={() => {}} onOpenComment={onOpenComment} />);
        if (scope === 'comparison') {
            await vi.waitFor(() => expect(screen.findAllByType(WorkspaceScmReviewBody)).toHaveLength(1));
            await act(async () => screen.findByType(WorkspaceScmReviewBody).findAll(node => typeof node.props.onLayout === 'function')[0]
                ?.props.onLayout({ nativeEvent: { layout: { width: 900, height: 360 } } }));
        } else {
            expect(screen.getTextContent()).toContain(fileOnly ? '// Existing context' : 'sum - price');
            expect(screen.getTextContent()).not.toContain('CURRENT FILE');
            expect(fixture.requests).toEqual([]);
        }
        await vi.waitFor(() => expect(screen.findByTestId(`review-finding-anchor:saved-${reviewer}`)).not.toBeNull());
        await screen.pressByTestIdAsync(`review-finding-anchor:saved-${reviewer}`);
        expect(onOpenComment).toHaveBeenCalledWith(`saved-${reviewer}`);
        await screen.unmount();
    });
