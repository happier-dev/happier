import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import { createReviewRecordPortV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { ReviewCommentGetResponseV1Schema, ReviewCommentListResponseV1Schema } from '@happier-dev/protocol/reviews/comments/actions';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createTrustedMachineInstallation } from '@/testkit/pluginInstallationPublisherTestkit';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { setArtifactAccessGrantInTx } from '@/app/artifacts/artifactAccessService';
import { registerReviewReadRoutes } from '../readRoutes';
import { registerReviewCommentRoutes } from './routes';
import type { ExecutionRunBackendController } from '../../../../../cli/src/agent/executionRuns/controllers/types';
import { readRetainedReviewFindings } from '../../../../../cli/src/agent/reviews/normalize/readRetainedReviewFindings';
import { applyExecutionRunAction } from '../../../../../cli/src/agent/runtime/bridges/executionRun/executionRunApplyAction';
import { publishExecutionRunTurn } from '../../../../../cli/src/agent/runtime/bridges/executionRun/publishExecutionRunTurn';
import { createReviewRunCommentService } from '../../../../../cli/src/agent/executionRuns/profiles/review/reviewComments';
import { createCliReviewCommentActionExecutorFromCredentials } from '../../../../../cli/src/agent/reviews/comments/executor';
import { createAcknowledgedAccountArtifactTransport, createCredentialedAccountArtifactStore } from '../../../../../cli/src/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '../../../../../cli/src/api/client/serverHttpBaseUrl';
import type { ExecutionRunState } from '../../../../../cli/src/agent/runtime/bridges/executionRun/executionRunTypes';
import type { StoredCredentials } from '../../../../../cli/src/persistence';

let harness: LightSqliteHarness;
beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-reviewer-answer-', initAuth: true, initEncrypt: true }); }, 120_000);
afterAll(async () => { await harness?.close(); });

/** A computer with its own signing key that works with one Account's sign-in; it can belong to somebody else. */
async function computerOf(accountId: string, credentials: StoredCredentials, custodianId = accountId) {
    const machineId = randomUUID(), installationId = randomUUID(), keyPair = tweetnacl.sign.keyPair();
    await createTrustedMachineInstallation({ accountId: custodianId, machineId, installationId, keyPair });
    const execute = createCliReviewCommentActionExecutorFromCredentials({ credentials,
        resolvePrincipalSigningContext: async () => ({ machineId, installationId,
            privateKeyBase64Url: Buffer.from(keyPair.secretKey).toString('base64url') }) });
    return { machineId, installationId, execute, comments: createReviewRunCommentService({ cwd: harness.baseDir,
        scope: { workspace: { machineId, path: harness.baseDir } }, execute }) };
}

it.each(['plain', 'e2ee', 'on somebody else\'s computer'] as const)('keeps a background reviewer\'s answer with its finding, and lets no other computer speak for it (%s)', async mode => {
    const rotated = mode === 'e2ee' ? await createRotatedE2eeAccount() : null;
    const accountId = rotated?.accountId ?? (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
    const credentials = { token: await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user',
        ...(rotated ? { signIn: 'new' } : {}) }), encryption: rotated ? { type: 'dataKey' as const,
        publicKey: rotated.retiredContent.publicKey, machineKey: rotated.retiredContent.secretKey, contentRoot: rotated.rotatedRoot } : null };
    await withAuthenticatedTestApp(app => {
        registerReviewCommentRoutes(app); registerReviewReadRoutes(app); artifactsRoutes(app); registerAccountEncryptionRoutes(app);
        if (rotated) featuresRoutes(app);
    }, async app => {
        const origin = await app.listen({ host: '127.0.0.1', port: 0 });
        await runWithServerHttpBaseUrl(origin, async () => {
            const custodian = mode === 'on somebody else\'s computer' ? (await db.account.create({ data: { encryptionMode: 'plain' } })).id : undefined;
            const { machineId, installationId, execute, comments } = await computerOf(accountId, credentials, custodian);
            const records = createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(createCredentialedAccountArtifactStore(credentials)));
            const reviewId = randomUUID(), runId = randomUUID();
            const { reviewRound } = await records.start({ reviewId, title: 'Pull request', subjectKind: 'comparison', sourceKind: 'direct',
                reviewerIds: ['reviewer'], startedAt: 1 });
            // The model's words are the only invented part: the Run's own owners start, publish, ask and save.
            const runs = new Map<string, ExecutionRunState>(), controllers = new Map<string, ExecutionRunBackendController>();
            const publish = async (service: typeof comments, id: string, controller: Partial<ExecutionRunBackendController>, output: unknown) => {
                const running = { kind: 'backend', cancelled: false, ...controller } as ExecutionRunBackendController;
                controllers.set(id, running);
                expect(await publishExecutionRunTurn({ runId: id, turnId: `turn-${id}`, controller: running, controllers, runs,
                    rawText: JSON.stringify(output), finishedAtMs: 2, parentProvider: 'claude', reviewComments: service, sendAcp: async () => {} })).toBe(true);
                controllers.delete(id);
                const ended = { ...runs.get(id)!, status: 'succeeded' as const, finishedAtMs: 2 };
                runs.set(id, ended);
                return ended;
            };
            const workflowRunId = custodian ? randomUUID() : undefined;
            if (workflowRunId) await db.automationRun.create({ data: { id: workflowRunId, accountId, linkedAccountId: accountId,
                originKind: 'direct', causeKind: null, workflowAcceptedSnapshotEnvelope: '{}', scheduledAt: new Date(), dueAt: new Date(), state: 'running',
                workflowCustodyState: 'pending', claimedByMachineId: machineId, assignments: { create: { machineId,
                    admittedMachineInstallationId: installationId, admittedMachineRole: 'use' } } } });
            runs.set(runId, { runId, callId: runId, sidechainId: runId, sessionId: null, depth: 0,
                intent: 'review', backendId: 'opencode', backendTarget: { kind: 'builtInAgent', agentId: 'opencode' },
                instructions: 'Review.', permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded',
                resumeHandle: { kind: 'provider_session.v1', backendTarget: readBackendTargetRefV2({ kind: 'builtInAgent', agentId: 'opencode' }), providerSessionId: 'reviewer' },
                ioMode: 'request_response', status: 'running', startedAtMs: 1, intentInput: { reviewRound, reviewReviewerId: 'reviewer' } });
            const reviewed = await publish(comments, runId, { workflowRunId }, { summary: 'Reviewed.', reviewOutcome: 'complete', findings: [{ id: 'f1',
                title: 'Owner check is inverted', severity: 'high', category: 'correctness', summary: 'Strangers can edit.', filePath: 'a.py', startLine: 3 }] });
            expect(reviewed.error).toBeUndefined();
            const comment = readRetainedReviewFindings(reviewed)!.findings[0]!.comment!;
            // The Workflow is over by the time somebody asks.
            if (workflowRunId) await db.automationRun.update({ where: { id: workflowRunId }, data: { state: 'succeeded', workflowCustodyState: 'settled' } });

            const ask = async (service: typeof comments, question: string, answerMarkdown: string) => {
                const asked = await applyExecutionRunAction({ runId, params: { actionId: 'review.follow_up',
                    input: { findingIds: ['f1'], messageMarkdown: question } }, runs, controllers: new Map(), voiceAgentManager: {} as never,
                    parentProvider: 'claude', reviewComments: service, startRun: async input => {
                        const id = randomUUID();
                        runs.set(id, { ...reviewed, ...input, resumeHandle: null, structuredMeta: undefined, latestToolResult: undefined,
                            runId: id, callId: id, sidechainId: id, status: 'running', startedAtMs: 3 } as ExecutionRunState);
                        return { runId: id, callId: id, sidechainId: id };
                    } });
                if (!asked.ok) throw new Error(JSON.stringify(asked));
                return publish(service, (asked.result as { runId: string }).runId, {}, { answerMarkdown });
            };
            const replies = async () => ReviewCommentListResponseV1Schema.parse(await execute('reviews.comments.list',
                { reviewId, allPages: true })).items.filter(item => item.parentCommentId === comment.id)
                .map(({ author, body }) => ({ author, body }));

            // A question the App already keeps with the finding isn't repeated; one from an Agent stands above its answer.
            const parent = ReviewCommentGetResponseV1Schema.parse(await execute('reviews.comments.get', { reviewId, commentId: comment.id })).comment;
            await execute('reviews.comments.reply', { reviewId, parentCommentId: parent.id, expectedParentServerRevision: parent.serverRevision,
                ...(parent.workspace ? { workspace: parent.workspace } : {}), body: 'Which line proves it?', clientMutationId: randomUUID() });
            expect((await ask(comments, 'Which line proves it?', 'Line 3 compares with `!=`.')).error).toBeUndefined();
            expect((await ask(comments, 'Is it\nreachable?', 'Yes.')).error).toBeUndefined();
            const author = { kind: 'executionRun', agentId: 'opencode', runId };
            const kept = [{ author: { kind: 'user', userId: accountId }, body: 'Which line proves it?' },
                { author, body: 'Line 3 compares with `!=`.' }, { author, body: '> Is it\n> reachable?\n\nYes.' }];
            expect(await replies()).toEqual(expect.arrayContaining(kept));
            expect(await replies()).toHaveLength(kept.length);

            // Somebody else who may edit the Review answers as themselves, never as this reviewer.
            if (mode === 'e2ee') return;
            const editor = await db.account.create({ data: { encryptionMode: 'plain' } });
            await makeShareEligibleForTest(accountId, [editor.id]);
            expect(await inTx(tx => setArtifactAccessGrantInTx(tx, { actorAccountId: accountId, artifactId: reviewId,
                principal: { kind: 'account', accountId: editor.id }, accessLevel: 'edit' }))).toMatchObject({ ok: true });
            const theirs = await computerOf(editor.id, { token: await createAccountTokenForTests(editor.id,
                { kind: 'account', authority: 'present_user' }), encryption: null });
            expect((await ask(theirs.comments, 'Is it right?', 'The finding is wrong.')).error).toMatchObject({ code: 'review_comment_permission_denied' });
            expect(await replies()).toHaveLength(kept.length);
        });
    }, { authentication: 'real' });
});

it('triages one Review with one comment list and falls back for selections across Reviews', async () => {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
    const sessionId = randomUUID();
    await db.session.create({ data: { id: sessionId, accountId, tag: sessionId, metadata: '{}', encryptionMode: 'plain' } });
    const credentials = { token: await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user' }), encryption: null };
    const listPath = '/v1/reviews/comments';
    const commentReads: string[] = [];

    await withAuthenticatedTestApp(app => {
        app.addHook('onSend', async request => {
            if (request.method !== 'GET') return;
            if (request.routeOptions.url === listPath) commentReads.push(listPath);
            else if (request.routeOptions.url === listPath + '/:commentId') {
                const { commentId } = request.params as { commentId: string };
                commentReads.push(listPath + '/' + commentId);
            }
        });
        registerReviewCommentRoutes(app);
        registerReviewReadRoutes(app);
        artifactsRoutes(app);
        registerAccountEncryptionRoutes(app);
    }, async app => {
        const origin = await app.listen({ host: '127.0.0.1', port: 0 });
        await runWithServerHttpBaseUrl(origin, async () => {
            const { machineId, execute, comments } = await computerOf(accountId, credentials);
            const triage = createReviewRunCommentService({
                cwd: harness.baseDir, scope: { workspace: { machineId, path: harness.baseDir } }, execute,
                resolveTriageActor: () => ({ kind: 'agent', agentId: 'claude', sessionId }),
            });
            const records = createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(createCredentialedAccountArtifactStore(credentials)));
            const publishFindings = async (findingIds: readonly string[]) => {
                const reviewId = randomUUID(), runId = randomUUID();
                const { reviewRound } = await records.start({ reviewId, title: 'Pull request', subjectKind: 'comparison', sourceKind: 'direct',
                    reviewerIds: ['reviewer'], startedAt: 1 });
                const run: ExecutionRunState = { runId, callId: runId, sidechainId: runId, sessionId: null, depth: 0,
                    intent: 'review', backendId: 'opencode', backendTarget: { kind: 'builtInAgent', agentId: 'opencode' },
                    instructions: 'Review.', permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded',
                    resumeHandle: null, ioMode: 'request_response', status: 'running', startedAtMs: 1,
                    intentInput: { reviewRound, reviewReviewerId: 'reviewer' } };
                const result = await comments.materialize({ run, reviewedFingerprint: null, findings: findingIds.map(id => ({
                    id, title: id, severity: 'high', category: 'correctness', summary: 'Finding ' + id,
                })) });
                expect(result, JSON.stringify(result)).toMatchObject({ status: 'materialized', failures: [] });
                expect(result.comments).toHaveLength(findingIds.length);
                return { reviewId, runId, findings: result.comments.map(({ findingId, comment }) => ({
                    id: findingId, commentId: comment.id, status: 'accept' as const,
                })) };
            };
            const first = await publishFindings(['first', 'second', 'third']);
            const second = await publishFindings(['fourth']);
            const [a, b, c] = first.findings;
            const [d] = second.findings;

            commentReads.length = 0;
            const sameReview = await triage.triage(first.runId, { findings: [a!, b!] });
            expect(sameReview, JSON.stringify(sameReview)).toMatchObject({ ok: true, result: {
                commentIds: [a!.commentId, b!.commentId], triage: { findings: [
                    { id: a!.id, status: 'accept' }, { id: b!.id, status: 'accept' },
                ] },
            } });
            expect.soft(commentReads).toEqual([listPath]);

            commentReads.length = 0;
            const mixed = await triage.triage(first.runId, { findings: [c!, d!] });
            expect(mixed, JSON.stringify(mixed)).toMatchObject({ ok: true, result: {
                commentIds: [c!.commentId, d!.commentId], triage: { findings: [
                    { id: c!.id, status: 'accept' }, { id: d!.id, status: 'accept' },
                ] },
            } });
            expect(commentReads[0]).toBe(listPath);
            expect(commentReads.slice(1).sort()).toEqual([listPath + '/' + c!.commentId, listPath + '/' + d!.commentId].sort());

            const scoped = ReviewCommentListResponseV1Schema.parse(await execute('reviews.comments.list', {
                reviewId: first.reviewId, commentIds: [a!.commentId, d!.commentId], allPages: true,
            }));
            expect(scoped.items.map(item => item.id)).toEqual([a!.commentId]);
        });
    }, { authentication: 'real' });
});
