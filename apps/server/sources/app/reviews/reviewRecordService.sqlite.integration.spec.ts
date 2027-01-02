import { randomUUID } from 'node:crypto';
import type { AutomationRunState, WorkflowInvocationLifecycle } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { inTx } from '@/storage/inTx';
import { assertReviewRoundBinding, linkReviewWorkflowRunInTx, writeReviewRoundState } from './reviewRecordService';
import { createArtifact, updateArtifact } from '@/app/artifacts/artifactWriteService';
import { readArtifactForCallerInTx } from '@/app/artifacts/artifactAccessService';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import * as privacyKit from 'privacy-kit';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { listReviewsInTx } from './reviewListService';
import { ReviewCreateMetadataV1Schema, createReviewRecordPortV1, ReviewArtifactHeaderV1Schema, type ReviewArtifactTransportV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { projectReviewFindingRoundStatusV1 } from '@happier-dev/protocol/reviews/comments/findingIdentity';
import { createReviewCommentOperations } from './comments/operations';
import { createSqlReviewCommentStore } from './comments/store';
import { resolveReviewAccessInTx } from './reviewAccess';
import { workflowRunAttentionWhere } from '@/app/workflows/workflowRunAttention';

describe('durable Review lifecycle metadata', () => {
    const accountId = randomUUID();
    const reviewId = randomUUID();
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-review-record-', initEncrypt: true, initAuth: true });
        await db.account.create({ data: { id: accountId, publicKey: `pk-${accountId}`, encryptionMode: 'plain' } });
        await db.artifact.create({ data: { id: reviewId, accountId, kind: 'v1:other:review.v1',
            header: Buffer.from('sealed-header'), body: Buffer.from('sealed-body'), dataEncryptionKey: Buffer.from('key') } });
    }, 180_000);
    afterAll(async () => {
        await harness?.close();
    });
    // Only the Artifact transport is adapted; its real access, CAS and SQLite writers remain in the path.
    function homeReviewRecords() {
        const read: ReviewArtifactTransportV1['read'] = async id => {
            const result = await inTx(tx => readArtifactForCallerInTx(tx, { actorAccountId: accountId, artifactId: id }));
            if (!result.ok) return null;
            const header = ReviewArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(
                privacyKit.encodeBase64(result.artifact.header)));
            const body = decodePlainArtifactStoredContent(privacyKit.encodeBase64(result.artifact.body));
            if (!body || typeof body !== 'object' || !('body' in body) || typeof body.body !== 'string') {
                throw new Error('Review body was not opened');
            }
            return { artifactId: id, header, body: body.body,
                revision: { headerVersion: result.artifact.headerVersion, bodyVersion: result.artifact.bodyVersion } };
        };
        return createReviewRecordPortV1({ read,
            create: async input => {
                const result = await createArtifact({ actorUserId: accountId, artifactId: input.artifactId,
                    header: privacyKit.decodeBase64(encodePlainArtifactStoredContent(input.header)),
                    body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: input.body })),
                    dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                    // As the create route reads it: a new Review never starts with a settlement.
                    reviewMetadata: ReviewCreateMetadataV1Schema.parse(input.reviewMetadata) });
                if (!result.ok) throw new Error(JSON.stringify(result));
                const opened = await read(input.artifactId);
                if (!opened) throw new Error('Created Review unavailable');
                return opened;
            },
            update: async input => {
                const result = await updateArtifact({ actorUserId: accountId, artifactId: input.artifactId,
                    header: { bytes: privacyKit.decodeBase64(encodePlainArtifactStoredContent(input.header)),
                        expectedVersion: input.expectedRevision.headerVersion },
                    body: { bytes: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: input.body })),
                        expectedVersion: input.expectedRevision.bodyVersion }, reviewMetadata: input.reviewMetadata });
                if (!result.ok || !result.header || !result.body) throw new Error(JSON.stringify(result));
                return { ok: true, revision: { headerVersion: result.header.version, bodyVersion: result.body.version } };
            },
        });
    }
    it.each([
        ['a resumed Run', 'failed', 'run-1'],
        ['a Run whose start seemed to have failed', 'unstarted', 'run-1'],
    ] as const)('stores the late result of %s in the Review and its list row', async (_name, loss, runId) => {
        const records = homeReviewRecords();
        const artifactId = randomUUID();
        const start = { reviewId: artifactId, title: 'Late result', subjectKind: 'comparison' as const,
            sourceKind: 'direct' as const, reviewerIds: ['engine'], startedAt: 10 };
        const { reviewRound: first } = await records.start(start);
        const settle = (outcome: 'failed' | 'completed', finishedAt: number, id = runId as string) => records.settle({ ...first, outcome, finishedAt,
            reviewerOutcomes: [{ key: 'engine', runId: id, outcome, ...(outcome === 'completed' ? { materialization: { kind: 'complete' as const } } : {}) }],
            runs: [{ kind: 'execution', runId: id, machineId: 'machine-1' }] });
        if (loss === 'failed') await settle('failed', 20);
        else await records.settle({ ...first, outcome: 'failed', finishedAt: 20, runs: [], reviewerOutcomes: [{ key: 'engine', outcome: 'failed' }] });
        if (loss === 'failed') await expect(settle('completed', 25, 'run-2')).rejects.toMatchObject({ code: 'version_mismatch' });
        await settle('completed', 30);
        expect(await records.read(artifactId)).toMatchObject({ rounds: [{ state: 'completed', finishedAt: 30, runs: [{ runId }] }] });
        expect(await db.reviewMetadata.findUnique({ where: { artifactId } })).toMatchObject({ state: 'completed', finishedAt: new Date(30) });
    });
    it('keeps a replaced round as it ended when its Run is resumed later', async () => {
        const records = homeReviewRecords();
        const artifactId = randomUUID();
        const start = { reviewId: artifactId, title: 'Replaced round', subjectKind: 'comparison' as const,
            sourceKind: 'direct' as const, reviewerIds: ['engine'], startedAt: 10 };
        const { reviewRound: first } = await records.start(start);
        const settle = (outcome: 'failed' | 'completed', finishedAt: number) => records.settle({ ...first, outcome, finishedAt,
            reviewerOutcomes: [{ key: 'engine', runId: 'run-1', outcome }], runs: [{ kind: 'execution', runId: 'run-1', machineId: 'machine-1' }] });
        await settle('failed', 20);
        await records.start({ ...start, startedAt: 30, newRound: true });
        await expect(settle('completed', 40)).resolves.toMatchObject({ state: 'failed', finishedAt: 20 });
        expect(await records.read(artifactId)).toMatchObject({ rounds: [{ state: 'failed', finishedAt: 20 }, { state: 'running' }] });
        expect(await db.reviewMetadata.findUnique({ where: { artifactId } })).toMatchObject({ state: 'running', currentRoundOrdinal: 2, finishedAt: null });
    });
    it('records completed person-only rounds and corrects a refused initial admission without reopening ordinary completed work', async () => {
        const artifactId = randomUUID();
        await db.artifact.create({ data: { id: artifactId, accountId, kind: 'v1:other:review.v1',
            header: Buffer.from('header'), body: Buffer.from('body'), dataEncryptionKey: Buffer.from('key') } });
        const start = { projectSourceId: null, workflowId: null, subjectKind: 'repository' as const,
            sourceKind: 'direct' as const, state: 'completed' as const, currentRoundOrdinal: 1, startedAt: 10, finishedAt: 10 };
        await inTx(tx => writeReviewRoundState(tx, { reviewId: artifactId, actorAccountId: accountId, metadata: start }));
        expect(await db.reviewMetadata.findUnique({ where: { artifactId } })).toMatchObject({
            state: 'completed', startedAt: new Date(10), finishedAt: new Date(10) });
        await inTx(tx => writeReviewRoundState(tx, { reviewId: artifactId, actorAccountId: accountId,
            metadata: { state: 'failed', currentRoundOrdinal: 1, finishedAt: 20 } }));
        expect(await db.reviewMetadata.findUnique({ where: { artifactId } })).toMatchObject({ state: 'failed' });
        await inTx(tx => writeReviewRoundState(tx, { reviewId: artifactId, actorAccountId: accountId,
            metadata: { ...start, currentRoundOrdinal: 2, startedAt: 30, finishedAt: 30 } }));
        expect(await db.reviewMetadata.findUnique({ where: { artifactId } })).toMatchObject({
            state: 'completed', currentRoundOrdinal: 2, startedAt: new Date(30), finishedAt: new Date(30) });
        await db.reviewMetadata.update({ where: { artifactId }, data: { finishedAt: new Date(40) } });
        await expect(inTx(tx => writeReviewRoundState(tx, { reviewId: artifactId, actorAccountId: accountId,
            metadata: { state: 'failed', currentRoundOrdinal: 2, finishedAt: 50 } })))
            .rejects.toMatchObject({ code: 'invalid-params' });
    });
    it('attaches a committed Workflow without restarting or reopening its Review round', async () => {
        const artifactId = randomUUID();
        await db.artifact.create({ data: { id: artifactId, accountId, kind: 'v1:other:review.v1',
            header: Buffer.from('header'), body: Buffer.from('body'), dataEncryptionKey: Buffer.from('key') } });
        const start = { projectSourceId: null, workflowId: null, subjectKind: 'repository' as const,
            sourceKind: 'direct' as const, state: 'running' as const, currentRoundOrdinal: 1, startedAt: 10, finishedAt: null };
        await inTx(tx => writeReviewRoundState(tx, { reviewId: artifactId, actorAccountId: accountId, metadata: start }));
        expect(await inTx(tx => writeReviewRoundState(tx, { reviewId: artifactId, actorAccountId: accountId,
            metadata: { ...start, workflowRunId: 'committed-run' } }))).toBe(true);
        await inTx(tx => writeReviewRoundState(tx, { reviewId: artifactId, actorAccountId: accountId,
            metadata: { state: 'completed', currentRoundOrdinal: 1, finishedAt: 20 } }));
        expect(await inTx(tx => writeReviewRoundState(tx, { reviewId: artifactId, actorAccountId: accountId,
            metadata: { ...start, workflowRunId: 'replacement-run' } }))).toBe(false);
        expect(await db.reviewMetadata.findUnique({ where: { artifactId } })).toMatchObject({
            state: 'completed', currentRoundOrdinal: 1, startedAt: new Date(10), finishedAt: new Date(20) });
        const byRun = await inTx(tx => listReviewsInTx(tx, { actorAccountId: accountId, workflowRunId: 'committed-run', limit: 5 }));
        expect(byRun.items.map(item => item.reviewId)).toEqual([artifactId]);
        expect((await inTx(tx => listReviewsInTx(tx, { actorAccountId: accountId, workflowRunId: 'replacement-run', limit: 5 }))).items).toEqual([]);
    });
    it('ends the waiting Runs of the rounds a new round replaces, and only those', async () => {
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId, metadata: '{}' } });
        const run = async (state: AutomationRunState, lifecycle: WorkflowInvocationLifecycle, data: Readonly<{ sourceArtifactId?: string }> = {}) => {
            const created = await db.automationRun.create({ data: { accountId, originKind: 'direct', causeKind: null, causeOccurredAt: null, state,
                scheduledAt: new Date(), dueAt: new Date(), leaseExpiresAt: new Date(1),
                finishedAt: state === 'failed' ? new Date(50) : null,
                workflowAcceptedSnapshotEnvelope: '{}', workflowCustodyState: state === 'failed' ? 'settled' : 'pending',
                assignments: { create: { machineId: machine.id, priority: 0 } }, ...data } });
            await db.workflowRunInvocation.create({ data: { id: randomUUID(), runId: created.id, sequence: 0n,
                memberOrdinal: 0n, lifecycle, contentEnvelope: '{}' } });
            return created.id;
        };
        const workflow = await db.artifact.create({ data: { id: randomUUID(), accountId, kind: 'v1:other:workflow.v1',
            header: Buffer.from('header'), body: Buffer.from('body'), dataEncryptionKey: Buffer.from('key') } });
        const stuck = await run('interrupted', 'needs_attention');
        const failed = await run('failed', 'failed');
        const working = await run('running', 'running');
        const ownWorkflow = await run('interrupted', 'needs_attention', { sourceArtifactId: workflow.id });
        const calling = await run('interrupted', 'needs_attention');
        const current = await run('interrupted', 'needs_attention');
        const unrelated = await run('interrupted', 'needs_attention');
        const artifactId = randomUUID();
        await db.artifact.create({ data: { id: artifactId, accountId, kind: 'v1:other:review.v1',
            header: Buffer.from('header'), body: Buffer.from('body'), dataEncryptionKey: Buffer.from('key') } });
        const start = (currentRoundOrdinal: number, workflowRunId: string) => inTx(tx => writeReviewRoundState(tx, {
            reviewId: artifactId, actorAccountId: accountId, metadata: { projectSourceId: null, workflowId: null,
                subjectKind: 'repository', sourceKind: 'direct', state: 'running', currentRoundOrdinal,
                startedAt: currentRoundOrdinal, finishedAt: null, workflowRunId } }));
        // Rounds from before this rule kept their Runs waiting; the next round ends them all.
        await db.reviewMetadata.create({ data: { artifactId, subjectKind: 'repository', sourceKind: 'direct', state: 'running',
            currentRoundOrdinal: 5, startedAt: new Date(5), workflowRuns: { create: [
                { roundOrdinal: 1, runId: stuck }, { roundOrdinal: 2, runId: failed }, { roundOrdinal: 3, runId: working },
                { roundOrdinal: 4, runId: ownWorkflow }, { roundOrdinal: 5, runId: calling, composedWorkflowRunId: 'composed' },
            ] } } });
        await start(6, current);
        const needsYou = async () => (await db.automationRun.findMany({ where: { accountId,
            AND: [workflowRunAttentionWhere(accountId)] }, select: { id: true } })).map(({ id }) => id).sort();
        await vi.waitFor(async () => expect(await needsYou()).toEqual([ownWorkflow, calling, current, unrelated].sort()));
        expect(await db.automationRun.findUnique({ where: { id: stuck } })).toMatchObject({ state: 'cancelled' });
        expect(await db.automationRun.findUnique({ where: { id: failed } })).toMatchObject({ state: 'failed' });
        expect(await db.automationRun.findUnique({ where: { id: working } })).toMatchObject({ state: 'running' });
        // The Review keeps every round's Run.
        expect(await db.reviewWorkflowRun.count({ where: { reviewId: artifactId } })).toBe(6);
    });
    it('links only Runs of the person who links them', async () => {
        const other = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: 'plain' } });
        const runOf = async (runAccountId: string) => (await db.automationRun.create({ data: { accountId: runAccountId, originKind: 'direct',
            causeKind: null, causeOccurredAt: null, state: 'interrupted', scheduledAt: new Date(), dueAt: new Date(),
            workflowAcceptedSnapshotEnvelope: '{}', workflowCustodyState: 'pending' } })).id;
        const [foreign, own] = [await runOf(other.id), await runOf(accountId)];
        const artifactId = randomUUID();
        await db.artifact.create({ data: { id: artifactId, accountId, kind: 'v1:other:review.v1',
            header: Buffer.from('header'), body: Buffer.from('body'), dataEncryptionKey: Buffer.from('key') } });
        const write = (currentRoundOrdinal: number, workflowRunId?: string) => inTx(tx => writeReviewRoundState(tx, {
            reviewId: artifactId, actorAccountId: accountId, metadata: { projectSourceId: null, workflowId: null,
                subjectKind: 'repository', sourceKind: 'direct', state: 'running', currentRoundOrdinal,
                startedAt: currentRoundOrdinal, finishedAt: null, ...(workflowRunId ? { workflowRunId } : {}) } }));
        const link = (runId: string) => inTx(tx => linkReviewWorkflowRunInTx(tx, {
            reviewId: artifactId, roundOrdinal: 1, runId, actorAccountId: accountId }));
        const refused = { code: 'invalid-params' };
        await expect(write(1, foreign)).rejects.toMatchObject(refused);
        await write(1);
        await expect(write(1, foreign)).rejects.toMatchObject(refused);
        await expect(link(foreign)).rejects.toMatchObject(refused);
        expect(await link(own)).toBe(true);
        expect(await db.reviewWorkflowRun.findMany({ where: { reviewId: artifactId }, select: { runId: true } })).toEqual([{ runId: own }]);
    });
    it('keeps an absent finding unknown after real partial settlement without changing its decision', async () => {
        const artifactId = randomUUID();
        const records = homeReviewRecords();
        const start = { reviewId: artifactId, title: 'Partial round evidence', subjectKind: 'repository' as const,
            sourceKind: 'direct' as const, reviewerIds: ['reviewer-a', 'reviewer-b'], startedAt: 10 };
        const { reviewRound: first } = await records.start(start);
        const reviewAccess = await inTx(tx => resolveReviewAccessInTx(tx, { actorAccountId: accountId, reviewId: artifactId }));
        if (!reviewAccess) throw new Error('Owner Review admission unavailable');
        const principal = { accountId, actor: { kind: 'user' as const, userId: accountId }, reviewAccess };
        const operations = createReviewCommentOperations(createSqlReviewCommentStore(), { now: () => 15, createId: () => randomUUID() });
        const created = await operations.create({ ...principal, input: { reviewId: artifactId, findingIdentity: 'e'.repeat(64),
            body: 'Retain this finding decision', anchor: { kind: 'file', filePath: 'reader.ts' },
            snapshot: { kind: 'none', capturedAt: 15 }, authorIntent: 'open', clientMutationId: randomUUID(),
            appearance: { roundOrdinal: first.roundOrdinal, runId: 'first-run', reviewerId: 'reviewer-a' } } });
        const ignored = await operations.transition({ ...principal, input: { reviewId: artifactId, commentId: created.comment.id,
            expectedState: 'open', expectedServerRevision: created.comment.serverRevision, toState: 'dismissed',
            reviewTriageStatus: 'reject', reason: 'Not reachable', clientMutationId: randomUUID() } });
        await records.settle({ ...first, outcome: 'completed', finishedAt: 20, runs: [], reviewerOutcomes: start.reviewerIds.map(key => ({
            key, outcome: 'completed', reviewOutcome: 'complete', materialization: { kind: 'complete' } })) });
        const { reviewRound: second } = await records.start({ ...start, startedAt: 30, newRound: true });
        const partial = await records.settle({ ...second, outcome: 'failed', finishedAt: 40, runs: [], reviewerOutcomes: [
            { key: 'reviewer-a', outcome: 'completed', reviewOutcome: 'complete', materialization: { kind: 'complete' } },
            { key: 'reviewer-b', outcome: 'failed', errorCode: 'provider_model_not_found' },
        ] });
        expect(partial.state).toBe('partial');
        const record = await records.read(artifactId);
        expect(record?.rounds.map(round => round.state)).toEqual(['completed', 'partial']);
        expect(await db.reviewMetadata.findUnique({ where: { artifactId } })).toMatchObject({ state: 'partial', currentRoundOrdinal: 2 });
        const retained = (await operations.get({ ...principal, input: { commentId: created.comment.id, includeHistory: true } })).comment;
        expect(retained).toMatchObject({ state: 'dismissed', reviewTriageStatus: 'reject', serverRevision: ignored.comment.serverRevision });
        expect(retained.appearances).toEqual(ignored.comment.appearances);
        const round = { ...second, state: partial.state, reviewerIds: partial.reviewerIds };
        expect(projectReviewFindingRoundStatusV1(retained, round)).toBe('unknown');
        const { reviewRound: third } = await records.start({ ...start, startedAt: 50, newRound: true });
        const completed = await records.settle({ ...third, outcome: 'completed', finishedAt: 60, runs: [],
            reviewerOutcomes: start.reviewerIds.map(key => ({ key, outcome: 'completed', reviewOutcome: 'complete',
                materialization: { kind: 'complete' } })) });
        expect(completed.state).toBe('completed');
        expect(projectReviewFindingRoundStatusV1(retained, { ...third, state: completed.state,
            reviewerIds: completed.reviewerIds })).toBe('looks_addressed');
    });
    it('keeps clean, failed and cancelled rounds queryable independently of findings or runs', async () => {
        const metadata = { projectSourceId: randomUUID(), workflowId: randomUUID(), subjectKind: 'repository' as const,
            sourceKind: 'workflow' as const, currentRoundOrdinal: 1, state: 'running' as const, startedAt: 10, finishedAt: null };
        const writes: string[] = [];
        const restore = observePrismaRequests(db, { before: request => {
            if (request.model === 'ReviewMetadata' && /^(?:create|update|upsert|delete)/.test(request.action)) writes.push(request.action);
        } });
        try {
            expect(await inTx(tx => writeReviewRoundState(tx, { reviewId, actorAccountId: accountId, metadata }))).toBe(true);
            await expect(assertReviewRoundBinding({ reviewId, roundOrdinal: 1 })).resolves.toBeUndefined();
            expect(await inTx(tx => writeReviewRoundState(tx, { reviewId, actorAccountId: accountId, metadata: { currentRoundOrdinal: 1, state: 'completed', finishedAt: 20 } }))).toBe(true);
            expect(writes.length).toBeGreaterThan(0);
            expect(writes.length).toBeLessThanOrEqual(2);
            const settledWrites = writes.length;
            expect(await inTx(tx => writeReviewRoundState(tx, { reviewId, actorAccountId: accountId, metadata: { currentRoundOrdinal: 1, state: 'completed', finishedAt: 20 } }))).toBe(false);
            expect(writes.length - settledWrites).toBe(0);
        } finally { restore(); }
        await expect(inTx(tx => writeReviewRoundState(tx, { reviewId, actorAccountId: accountId,
            metadata: { currentRoundOrdinal: 1, state: 'failed', finishedAt: 21 } }))).rejects.toMatchObject({ code: 'invalid-params' });
        expect(await db.reviewMetadata.findUnique({ where: { artifactId: reviewId } }))
            .toMatchObject({ currentRoundOrdinal: 1, state: 'completed', finishedAt: new Date(20) });
        await inTx(tx => writeReviewRoundState(tx, { reviewId, actorAccountId: accountId, metadata: { ...metadata,
            projectSourceId: null, workflowId: null, subjectKind: 'comparison', sourceKind: 'direct',
            currentRoundOrdinal: 2, startedAt: 30 } }));
        expect(await db.reviewMetadata.findUnique({ where: { artifactId: reviewId } })).toMatchObject({
            ...metadata, currentRoundOrdinal: 2, startedAt: new Date(30),
        });
        await expect(assertReviewRoundBinding({ reviewId, roundOrdinal: 1 })).rejects.toMatchObject({ code: 'invalid-params' });
        await inTx(tx => writeReviewRoundState(tx, { reviewId, actorAccountId: accountId, metadata: { currentRoundOrdinal: 2, state: 'failed', finishedAt: 40 } }));
        expect(await db.reviewMetadata.findUnique({ where: { artifactId: reviewId } })).toMatchObject({ state: 'failed', currentRoundOrdinal: 2 });
        await inTx(tx => writeReviewRoundState(tx, { reviewId, actorAccountId: accountId, metadata: { ...metadata, currentRoundOrdinal: 3, startedAt: 50 } }));
        await inTx(tx => writeReviewRoundState(tx, { reviewId, actorAccountId: accountId, metadata: { currentRoundOrdinal: 3, state: 'cancelled', finishedAt: 60 } }));
        expect(await db.reviewMetadata.findUnique({ where: { artifactId: reviewId } })).toMatchObject({ state: 'cancelled', currentRoundOrdinal: 3 });
        await expect(inTx(tx => writeReviewRoundState(tx, { reviewId, actorAccountId: accountId,
            metadata: { currentRoundOrdinal: 4, state: 'failed', finishedAt: 70 } }))).rejects.toMatchObject({ code: 'invalid-params' });
        await expect(inTx(tx => writeReviewRoundState(tx, { reviewId: randomUUID(), actorAccountId: accountId,
            metadata: { currentRoundOrdinal: 1, state: 'failed', finishedAt: 70 } }))).rejects.toMatchObject({ code: 'invalid-params' });
    });
    it('commits sealed content and queryable round state through the existing Artifact writer', async () => {
        const artifactId = randomUUID();
        const header = privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'review.v1', v: 1, reviewId: artifactId, title: 'Private review' }));
        const body = privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, rounds: [] }) }));
        const metadata = { projectSourceId: null, workflowId: null, subjectKind: 'comparison' as const,
            sourceKind: 'direct' as const, currentRoundOrdinal: 1, state: 'running' as const, startedAt: 10, finishedAt: null };
        expect(await createArtifact({ actorUserId: accountId, artifactId, header, body,
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER), reviewMetadata: metadata })).toMatchObject({ ok: true });
        expect(await db.reviewMetadata.findUnique({ where: { artifactId } })).toMatchObject({ state: 'running' });
        expect(await updateArtifact({ actorUserId: accountId, artifactId,
            header: { bytes: header, expectedVersion: 1 }, body: { bytes: body, expectedVersion: 1 },
            reviewMetadata: { currentRoundOrdinal: 1, state: 'completed', finishedAt: 20 } })).toMatchObject({ ok: true });
        expect(await db.reviewMetadata.findUnique({ where: { artifactId } })).toMatchObject({ state: 'completed' });
        expect(await updateArtifact({ actorUserId: accountId, artifactId,
            header: { bytes: header, expectedVersion: 2 }, body: { bytes: body, expectedVersion: 2 },
            reviewMetadata: { ...metadata, projectSourceId: randomUUID(), workflowId: randomUUID(),
                subjectKind: 'repository', sourceKind: 'workflow', currentRoundOrdinal: 2, startedAt: 30 } })).toMatchObject({ ok: true });
        expect(await db.reviewMetadata.findUnique({ where: { artifactId } })).toMatchObject({
            ...metadata, currentRoundOrdinal: 2, startedAt: new Date(30),
        });
    });
    it.each([
        { outcome: 'failed', latest: 'running' },
        { outcome: 'cancelled', latest: 'running' },
        { outcome: 'completed', latest: 'running' },
        { outcome: 'failed', latest: 'completed' },
    ] as const)('persists an older $outcome round without changing the latest $latest round', async ({ outcome, latest }) => {
        const artifactId = randomUUID();
        const header = privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'review.v1', v: 1, reviewId: artifactId, title: 'Overlapping rounds' }));
        const first = { ordinal: 1, state: 'running', startedAt: 10, finishedAt: null, reviewerIds: [], runs: [] };
        const second = { ...first, ordinal: 2, startedAt: 30 };
        const body = (rounds: readonly unknown[]) => privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, rounds }) }));
        const metadata = { projectSourceId: null, workflowId: null, subjectKind: 'comparison' as const,
            sourceKind: 'direct' as const, currentRoundOrdinal: 1, state: 'running' as const, startedAt: 10, finishedAt: null };
        expect(await createArtifact({ actorUserId: accountId, artifactId, header, body: body([first]),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER), reviewMetadata: metadata })).toMatchObject({ ok: true });
        expect(await updateArtifact({ actorUserId: accountId, artifactId,
            header: { bytes: header, expectedVersion: 1 }, body: { bytes: body([first, second]), expectedVersion: 1 },
            reviewMetadata: { ...metadata, currentRoundOrdinal: 2, startedAt: 30 } })).toMatchObject({ ok: true });
        let version = 2;
        const latestRound = latest === 'running' ? second : { ...second, state: latest, finishedAt: 40 };
        if (latest !== 'running') {
            expect(await updateArtifact({ actorUserId: accountId, artifactId,
                header: { bytes: header, expectedVersion: version }, body: { bytes: body([first, latestRound]), expectedVersion: version },
                reviewMetadata: { currentRoundOrdinal: 2, state: latest, finishedAt: 40 } })).toMatchObject({ ok: true });
            version++;
        }
        const settledBody = body([{ ...first, state: outcome, finishedAt: 50 }, latestRound]);
        expect(await updateArtifact({ actorUserId: accountId, artifactId,
            header: { bytes: header, expectedVersion: version }, body: { bytes: settledBody, expectedVersion: version },
            reviewMetadata: { currentRoundOrdinal: 1, state: outcome, finishedAt: 50 } })).toMatchObject({ ok: true });
        expect(await inTx(tx => readArtifactForCallerInTx(tx, { actorAccountId: accountId, artifactId })))
            .toMatchObject({ ok: true, artifact: { body: settledBody } });
        expect(await db.reviewMetadata.findUnique({ where: { artifactId } })).toMatchObject({
            currentRoundOrdinal: 2, state: latest, startedAt: new Date(30), finishedAt: latest === 'running' ? null : new Date(40),
        });
    });
    it('finds each Workflow Run alongside the Session position and original provenance', async () => {
        const artifactId = randomUUID();
        const header = privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'review.v1', v: 1, reviewId: artifactId, title: 'Session review' }));
        const body = privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, rounds: [] }) }));
        const session = await db.session.create({ data: { accountId, tag: randomUUID(), metadata: '{}', seq: 7 } });
        const start = { projectSourceId: null, workflowId: 'workflow-1', subjectKind: 'comparison' as const,
            sourceKind: 'workflow' as const, currentRoundOrdinal: 1, state: 'running' as const, startedAt: 10, finishedAt: null,
            workflowRunId: 'run-1', sourceSessionId: session.id };
        const directId = randomUUID();
        await db.artifact.create({ data: { id: directId, accountId, kind: 'v1:other:review.v1',
            header: Buffer.from('sealed-header'), body: Buffer.from('sealed-body'), dataEncryptionKey: Buffer.from('key') } });
        expect(await inTx(tx => writeReviewRoundState(tx, { reviewId: directId, actorAccountId: accountId, metadata: start }))).toBe(true);
        expect(await db.reviewMetadata.findUnique({ where: { artifactId: directId } }))
            .toMatchObject({ sourceSessionId: session.id, sourceSessionSeq: 7 });
        expect(await createArtifact({ actorUserId: accountId, artifactId, header, body,
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER), reviewMetadata: start })).toMatchObject({ ok: true });
        await db.session.update({ where: { id: session.id }, data: { seq: 12 } });
        expect(await updateArtifact({ actorUserId: accountId, artifactId,
            header: { bytes: header, expectedVersion: 1 }, body: { bytes: body, expectedVersion: 1 },
            reviewMetadata: { currentRoundOrdinal: 1, state: 'completed', finishedAt: 20 } })).toMatchObject({ ok: true });
        expect(await db.reviewMetadata.findUnique({ where: { artifactId } })).toMatchObject({ sourceSessionSeq: 7 });
        expect(await updateArtifact({ actorUserId: accountId, artifactId,
            header: { bytes: header, expectedVersion: 2 }, body: { bytes: body, expectedVersion: 2 },
            reviewMetadata: { ...start, currentRoundOrdinal: 2, startedAt: 30, workflowRunId: 'run-2' } })).toMatchObject({ ok: true });
        expect(await db.reviewMetadata.findUnique({ where: { artifactId } }))
            .toMatchObject({ sourceSessionId: session.id, sourceSessionSeq: 12 });
        const byRun = await inTx(tx => listReviewsInTx(tx, { actorAccountId: accountId, workflowRunId: 'run-1', limit: 5 }));
        expect(byRun.items.map(item => [item.reviewId, item.sourceSessionSeq]).sort()).toEqual([[artifactId, 12], [directId, 7]].sort());
        const byLaterRun = await inTx(tx => listReviewsInTx(tx, { actorAccountId: accountId, workflowRunId: 'run-2', limit: 5 }));
        expect(byLaterRun.items.map(item => [item.reviewId, item.workflowRunId, item.sourceSessionSeq])).toEqual([[artifactId, 'run-1', 12]]);
        // A Review in a later round also names that round's Run; one in its first round has nothing to add.
        expect(byLaterRun.items[0]?.currentRoundWorkflowRunId).toBe('run-2');
        expect(byRun.items.find(item => item.reviewId === directId)).not.toHaveProperty('currentRoundWorkflowRunId');
        // A round started from the Review's own page names no Session: the Review stays with the one it came from.
        const { sourceSessionId: _named, ...unnamed } = start;
        expect(await inTx(tx => writeReviewRoundState(tx, { reviewId: directId, actorAccountId: accountId,
            metadata: { ...unnamed, currentRoundOrdinal: 2, startedAt: 30, workflowRunId: 'run-3' } }))).toBe(true);
        expect(await db.reviewMetadata.findUnique({ where: { artifactId: directId } }))
            .toMatchObject({ currentRoundOrdinal: 2, sourceSessionId: session.id, sourceSessionSeq: 7 });
        expect((await inTx(tx => listReviewsInTx(tx, { actorAccountId: accountId, sourceSessionId: session.id, limit: 5 })))
            .items.map(item => item.reviewId).sort()).toEqual([artifactId, directId].sort());

        const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
        const foreign = await db.session.create({ data: { accountId: stranger.id, tag: randomUUID(), metadata: '{}', seq: 3 } });
        const refusedId = randomUUID();
        expect(await createArtifact({ actorUserId: accountId, artifactId: refusedId, header, body,
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            reviewMetadata: { ...start, sourceSessionId: foreign.id } })).toMatchObject({ ok: false });
        expect(await db.reviewMetadata.findUnique({ where: { artifactId: refusedId } })).toBeNull();
    });
});
