import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    applyReviewCommentPreparedSensitiveMutationV1,
    buildReviewCommentEventRequestBindingV1,
    encodePlainArtifactStoredContent,
    projectReviewCommentStructuralMutationV1,
    sealReviewCommentEventSensitiveEnvelopeV1,
    sealReviewCommentSensitiveEnvelopeV1,
    type ReviewCommentCreateRequestV1,
    type ReviewCommentPrepareMutationResponseV1,
} from '@happier-dev/protocol';
import { REVIEW_COMMENT_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { buildReviewCommentEventSensitivePayloadV1, reviewCommentMutationInputWithoutEventEnvelopeV1 } from '@happier-dev/protocol/reviews/comments/content';
import {
    ReviewCommentCommitMutationBatchResponseV1Schema,
    ReviewCommentPrepareMutationBatchResponseV1Schema,
} from '@happier-dev/protocol/reviews/comments/transport';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { createAccountTokenForTests } from '@/testkit/lightSqliteHarness';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { registerReviewCommentRoutes } from './routes';

const actionId = REVIEW_COMMENT_CREATE_ACTION_ID_V1;
const digest = (value: string) => createHash('sha256').update(value);

async function createOwner(label: string) {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const reviewId = randomUUID();
    await db.artifact.create({
        data: {
            id: reviewId,
            accountId: account.id,
            kind: 'v1:other:review.v1',
            header: Buffer.from(encodePlainArtifactStoredContent({ kind: 'review.v1' }), 'base64'),
            body: Buffer.from(encodePlainArtifactStoredContent({}), 'base64'),
            dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64'),
            reviewMetadata: { create: {
                subjectKind: 'comparison', sourceKind: 'direct', state: 'completed',
                currentRoundOrdinal: 1, startedAt: new Date(1),
            } },
        },
    });
    const token = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user' });
    return { label, accountId: account.id, reviewId, headers: { authorization: `Bearer ${token}` } };
}

type Owner = Awaited<ReturnType<typeof createOwner>>;

function finding(owner: Owner, index: number, workspace?: ReviewCommentCreateRequestV1['workspace']) {
    return createInput({
        ...(workspace ? { workspace } : { reviewId: owner.reviewId, roundOrdinal: 1 }),
        findingIdentity: digest(`finding-${index}`).digest('hex'),
        anchor: { kind: 'file' as const, filePath: `${owner.label}/finding-${index}.ts` },
        snapshot: { kind: 'none' as const, capturedAt: 1 },
        body: `${owner.label} finding ${index}`,
        authorIntent: 'open' as const,
        clientMutationId: `create-${index}`,
    });
}

function createInput(raw: ReviewCommentCreateRequestV1) {
    const hash = digest(JSON.stringify(raw)).digest('base64url');
    return { raw, input: { v: 1 as const, mutation: projectReviewCommentStructuralMutationV1(actionId, raw),
        createRequestFingerprint: hash, contentCommitment: hash } };
}

function commitItem(accountId: string, item: ReturnType<typeof finding>, prepared: ReviewCommentPrepareMutationResponseV1) {
    const [record] = prepared.records;
    if (!record?.event) throw new Error('Expected the prepared finding and its event');
    const { structural, event } = record;
    const mutation = item.input.mutation;
    const sensitive = applyReviewCommentPreparedSensitiveMutationV1({ mutation, input: item.raw, prepared: record });
    const sensitiveEnvelope = sealReviewCommentSensitiveEnvelopeV1({ structural, sensitive, mode: 'plain' });
    const requestBinding = buildReviewCommentEventRequestBindingV1({
        accountId, reviewId: structural.reviewId, projectId: structural.projectId, workspace: structural.workspace,
        actor: { kind: 'user', userId: accountId }, actionId, input: mutation.input,
    });
    const eventEnvelope = sealReviewCommentEventSensitiveEnvelopeV1({ mode: 'plain',
        payload: buildReviewCommentEventSensitivePayloadV1({ event, requestBinding, details: reviewCommentMutationInputWithoutEventEnvelopeV1(item.raw) }),
    });
    return { input: { v: 1, receipt: prepared.receipt,
        records: [{ commentId: structural.id, sensitiveEnvelope, eventEnvelope }] } };
}

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({
        tempDirPrefix: 'review-comment-prepare-batch-', initAuth: true, initEncrypt: true,
    });
});
afterAll(async () => { await harness?.close(); });

function withBatchRoutes(
    test: (routes: {
        prepare: (items: readonly ReturnType<typeof finding>[], actor: Owner) => Promise<{
            reads: number;
            results: ReturnType<typeof ReviewCommentPrepareMutationBatchResponseV1Schema.parse>['items'];
        }>;
        commit: (items: ReturnType<typeof commitItem>[], actor: Owner) => Promise<
            ReturnType<typeof ReviewCommentCommitMutationBatchResponseV1Schema.parse>['items']
        >;
    }) => Promise<void>,
) {
    return withAuthenticatedTestApp(registerReviewCommentRoutes, async app => {
        async function prepare(items: readonly ReturnType<typeof finding>[], actor: Owner) {
            let reads = 0;
            const stop = observePrismaRequests(db, { before: request => {
                if (/^\s*SELECT\b.*\bFROM\s+review_comments\b/is.test(request.rawSql ?? '')) reads += 1;
            } });
            try {
                const response = await app.inject({ method: 'POST', url: '/v1/reviews/comments/mutations/prepareBatch',
                    headers: actor.headers, payload: { items: items.map(({ input }) => ({ input })) } });
                expect(response.statusCode).toBe(200);
                return { reads, results: ReviewCommentPrepareMutationBatchResponseV1Schema.parse(response.json()).items };
            } finally { stop(); }
        }
        async function commit(items: ReturnType<typeof commitItem>[], actor: Owner) {
            const response = await app.inject({ method: 'POST', url: '/v1/reviews/comments/mutations/commitBatch',
                headers: actor.headers, payload: { items } });
            expect(response.statusCode).toBe(200);
            return ReviewCommentCommitMutationBatchResponseV1Schema.parse(response.json()).items;
        }

        await test({ prepare, commit });
    }, { authentication: 'real' });
}

it('keeps create lookup reads independent of batch size across fresh and replayed findings', async () => {
    const owner = await createOwner('first-owner');
    const other = await createOwner('second-owner');
    const allowed = Array.from({ length: 15 }, (_, index) => finding(owner, index));
    const otherFinding = finding(other, 0);
    const mixed = [allowed[0]!, otherFinding, ...allowed.slice(1)];
    await withBatchRoutes(async ({ prepare, commit }) => {
        // Reuse both the client mutation ID and finding identity across Accounts.
        const otherPrepared = (await prepare([otherFinding], other)).results[0];
        if (!otherPrepared?.ok) throw new Error('Second Account must be able to prepare its own Review comment');
        const otherCommitted = (await commit([commitItem(other.accountId, otherFinding, otherPrepared.value)], other))[0];
        if (!otherCommitted?.ok) throw new Error('Second Account must be able to commit its own Review comment');
        const otherCommentId = otherCommitted.value.comments[0]!.structural.id;

        const coldOne = await prepare([allowed[0]!], owner);
        const coldBatch = await prepare(mixed, owner);
        expect(coldBatch.results[1]).toMatchObject({ ok: false, errorCode: 'review_comment_not_found' });
        const commits = coldBatch.results.flatMap((result, index) => {
            if (index === 1) return [];
            expect(result).toMatchObject({ ok: true, value: { replayed: false,
                records: [{ structural: { accountId: owner.accountId, reviewId: owner.reviewId } }] } });
            if (!result.ok) throw new Error('Allowed finding was refused');
            return [commitItem(owner.accountId, mixed[index]!, result.value)];
        });
        const committed = await commit(commits, owner);
        const ids = committed.map(result => {
            if (!result.ok) throw new Error(`Finding commit refused: ${result.errorCode}`);
            expect(result.value.replayed).toBe(false);
            return result.value.comments[0]!.structural.id;
        });
        expect(new Set(ids).size).toBe(allowed.length);
        expect(ids).not.toContain(otherCommentId);

        const replayOne = await prepare([allowed[0]!], owner);
        const replayBatch = await prepare(mixed, owner);
        expect(replayBatch.results[1]).toMatchObject({ ok: false, errorCode: 'review_comment_not_found' });
        expect(replayBatch.results.flatMap((result, index) => {
            if (index === 1) return [];
            expect(result).toMatchObject({ ok: true, value: { replayed: true,
                records: [{ structural: { accountId: owner.accountId, reviewId: owner.reviewId } }] } });
            if (!result.ok) throw new Error('Allowed replay was refused');
            return [result.value.records[0]!.structural.id];
        })).toEqual(ids);
        expect((await prepare([otherFinding], other)).results).toMatchObject([
            { ok: true, value: { replayed: true, records: [{ structural: { id: otherCommentId, accountId: other.accountId } }] } },
        ]);
        expect(await db.reviewComment.count({ where: { accountId: owner.accountId } })).toBe(allowed.length);
        expect(await db.reviewComment.count({ where: { accountId: other.accountId } })).toBe(1);

        const counts = { fresh: [coldOne.reads, coldBatch.reads], replay: [replayOne.reads, replayBatch.reads] };
        console.info('Review comment prepare SELECTs (one, fifteen)', counts);
        expect(coldOne.reads).toBeGreaterThan(0);
        expect(replayOne.reads).toBeGreaterThan(0);
        expect(counts).toEqual({ fresh: [coldOne.reads, coldOne.reads], replay: [replayOne.reads, replayOne.reads] });
    });
});


it('returns a create mutation conflict only for the reused batch item', async () => {
    const owner = await createOwner('partial-conflict');
    const items = [finding(owner, 1), finding(owner, 2), finding(owner, 3)];
    await withBatchRoutes(async ({ prepare, commit }) => {
        const prepared = await prepare(items, owner);
        const committed = await commit(prepared.results.map((result, index) => {
            if (!result.ok) throw new Error(`Fixture prepare refused: ${result.errorCode}`);
            return commitItem(owner.accountId, items[index]!, result.value);
        }), owner);
        const ids = committed.map(result => {
            if (!result.ok) throw new Error(`Fixture commit refused: ${result.errorCode}`);
            return result.value.comments[0]!.structural.id;
        });
        const [first, second, third] = items;
        const conflicting = createInput({ ...second!.raw, body: 'Different body with the same mutation ID' });

        const one = await prepare([first!], owner);
        const mixed = await prepare([first!, conflicting, third!], owner);
        expect(mixed.results).toMatchObject([
            { ok: true, value: { replayed: true, records: [{ structural: { id: ids[0] } }] } },
            { ok: false, errorCode: 'review_comment_idempotency_conflict' },
            { ok: true, value: { replayed: true, records: [{ structural: { id: ids[2] } }] } },
        ]);
        expect(await db.reviewComment.count({ where: { accountId: owner.accountId } })).toBe(items.length);
        const counts = [one.reads, mixed.reads];
        console.info('Review comment conflict prepare SELECTs (one, three)', counts);
        expect(one.reads).toBeGreaterThan(0);
        expect(counts).toEqual([one.reads, one.reads]);
    });
});

it('replays personal findings by scope with new create mutation IDs', async () => {
    const owner = await createOwner('personal-owner');
    const other = await createOwner('personal-other-account');
    const workspace = { machineId: 'personal-machine', path: '/work/repo' };
    const items = [finding(owner, 1, workspace), finding(owner, 2, workspace), finding(owner, 3, workspace)];
    await withBatchRoutes(async ({ prepare, commit }) => {
        const otherItem = finding(other, 1, workspace);
        const otherPrepared = (await prepare([otherItem], other)).results[0];
        if (!otherPrepared?.ok) throw new Error('Second Account could not prepare its personal finding');
        const otherCommitted = (await commit([commitItem(other.accountId, otherItem, otherPrepared.value)], other))[0];
        if (!otherCommitted?.ok) throw new Error('Second Account could not commit its personal finding');

        const prepared = await prepare(items, owner);
        const committed = await commit(prepared.results.map((result, index) => {
            if (!result.ok) throw new Error(`Fixture prepare refused: ${result.errorCode}`);
            return commitItem(owner.accountId, items[index]!, result.value);
        }), owner);
        const ids = committed.map(result => {
            if (!result.ok) throw new Error(`Fixture commit refused: ${result.errorCode}`);
            expect(result.value.replayed).toBe(false);
            expect(result.value.comments[0]?.structural.reviewId).toBeUndefined();
            return result.value.comments[0]!.structural.id;
        });
        expect(ids).not.toContain(otherCommitted.value.comments[0]!.structural.id);
        const replay = items.map(({ raw }) => createInput({ ...raw, clientMutationId: `retry-${raw.clientMutationId}` }));
        const one = await prepare([replay[0]!], owner);
        const batch = await prepare(replay, owner);
        expect(batch.results).toMatchObject(ids.map(id => ({
            ok: true, value: { replayed: true, records: [{ structural: { id, accountId: owner.accountId, workspace } }] },
        })));
        expect(await db.reviewComment.count({ where: { accountId: owner.accountId } })).toBe(items.length);
        const counts = [one.reads, batch.reads];
        console.info('Personal finding replay SELECTs (one, three)', counts);
        expect(one.reads).toBeGreaterThan(0);
        expect(counts).toEqual([one.reads, one.reads]);
    });
});
