import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { ReviewHumanErrorV1Schema, ReviewHumanStateV1Schema } from '@happier-dev/protocol/reviews/reviewHumanV1';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { acquireArtifactPublicationLocksInTx } from '@/app/artifacts/artifactAccessService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { registerReviewHumanRoutes } from './reviewHumanRoutes';

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => {
    if (!process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID) throw new Error('Requires the disposable database contract runner');
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'review-reviewers-concurrency-', initEncrypt: true });
});
afterAll(async () => { await harness?.close(); });

async function createReview() {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const other = await db.account.create({ data: { encryptionMode: 'plain' } });
    const reviewId = randomUUID();
    await db.artifact.create({
        data: {
            id: reviewId, accountId: owner.id, header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array(),
            reviewMetadata: { create: {
                subjectKind: 'comparison', sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1, startedAt: new Date(1),
            } },
        },
    });
    return { owner, other, reviewId };
}
const reviewer = (accountId: string) => ({ principal: { kind: 'account' as const, accountId }, required: true });

it('keeps one complete reviewer list when two are saved at the same time', async () => {
    const { owner, other, reviewId } = await createReview();
    await withAuthenticatedTestApp(registerReviewHumanRoutes, async app => {
        const headers = { 'x-test-user-id': owner.id };
        // Hold each save after it read the list. With one save admitted at a time the second never gets here, so stop waiting.
        const readers = new Set<string>();
        const { promise: bothRead, resolve: release } = Promise.withResolvers<void>();
        const stop = observePrismaRequests(db, { after: async request => {
            if (request.model !== 'ReviewRequestedReviewer' || request.action !== 'findMany' || !request.transactionId) return;
            readers.add(request.transactionId);
            if (readers.size === 2) release();
            await Promise.race([bothRead, delay(1_000)]);
        } });
        const accounts = [owner.id, other.id];
        const responses = await Promise.all(accounts.map(accountId => app.inject({ method: 'POST', url: `/v1/reviews/${reviewId}/reviewers`,
            headers, payload: { roundOrdinal: 1, reviewers: [reviewer(accountId)] } }))).finally(stop);

        expect(responses.map(response => response.statusCode)).toEqual([200, 200]);
        const saved = responses.map(response => ReviewHumanStateV1Schema.parse(response.json()).requests.map(request => request.principal));
        const stored = await db.reviewRequestedReviewer.findMany({ where: { reviewId }, select: { principal: true } });
        expect(saved).toContainEqual(stored.map(row => row.principal));
        expect(stored).toHaveLength(1);
    });
});

it('refuses a reviewer list for a round that was replaced meanwhile', async () => {
    const { owner, reviewId } = await createReview();
    await withAuthenticatedTestApp(registerReviewHumanRoutes, async app => {
        const accessRead = Promise.withResolvers<void>();
        const stop = observePrismaRequests(db, { after: async request => {
            if (request.transactionId && request.model !== 'Account') accessRead.resolve();
        } });
        const response = await inTx(async tx => {
            await acquireArtifactPublicationLocksInTx(tx, reviewId, [owner.id]);
            const pending = app.inject({ method: 'POST', url: `/v1/reviews/${reviewId}/reviewers`,
                headers: { 'x-test-user-id': owner.id }, payload: { roundOrdinal: 1, reviewers: [reviewer(owner.id)] } });
            await accessRead.promise;
            await delay(500);
            await tx.reviewMetadata.update({ where: { artifactId: reviewId }, data: { currentRoundOrdinal: 2 } });
            return { pending };
        }).then(({ pending }) => pending).finally(stop);

        expect(ReviewHumanErrorV1Schema.parse(response.json())).toEqual({ error: 'review_round_not_admitted' });
        expect(await db.reviewRequestedReviewer.count({ where: { reviewId } })).toBe(0);
    });
});
