import { randomUUID } from 'node:crypto';
import { ReviewHumanErrorV1Schema, ReviewHumanStateV1Schema } from '@happier-dev/protocol/reviews/reviewHumanV1';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { registerReviewHumanRoutes } from './reviewHumanRoutes';

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => {
    if (!process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID) throw new Error('Requires the disposable database contract runner');
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'review-verdict-concurrency-', initEncrypt: true });
});
afterAll(async () => { await harness?.close(); });

it.each([1, 0])('admits one prose write from verdict revision %i', async expectedRevision => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const reviewId = randomUUID();
    await db.artifact.create({
        data: {
            id: reviewId, accountId: owner.id, header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array(),
            reviewMetadata: { create: {
                subjectKind: 'comparison', sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1, startedAt: new Date(1),
            } },
        },
    });
    await withAuthenticatedTestApp(registerReviewHumanRoutes, async app => {
        const headers = { 'x-test-user-id': owner.id };
        const path = `/v1/reviews/${reviewId}`;
        const post = (tail: string, payload: object) => app.inject({ method: 'POST', url: `${path}/${tail}`, headers, payload });
        const base = { roundOrdinal: 1, verdict: 'approve' };
        const prose = (revision: number, body: string) => ({
            t: 'plain', v: { reviewId, accountId: owner.id, roundOrdinal: 1, revision, body },
        });
        expect((await post('reviewers', { roundOrdinal: 1, reviewers: [
            { principal: { kind: 'account', accountId: owner.id }, required: true },
        ] })).statusCode).toBe(200);
        if (expectedRevision === 1) {
            const initial = await post('verdicts', { ...base, expectedRevision: 0, content: prose(1, 'Initial verdict') });
            expect(initial.statusCode).toBe(200);
        }

        // Hold both transactions after the real verdict read, before either can write.
        const readers = new Set<string>();
        const { promise: bothRead, resolve: release } = Promise.withResolvers<void>();
        const stop = observePrismaRequests(db, { after: async request => {
            if (request.model !== 'ReviewVerdict' || request.action !== 'findMany' || !request.transactionId) return;
            readers.add(request.transactionId);
            if (readers.size === 2) release();
            await bothRead;
        } });
        const revision = expectedRevision + 1;
        const bodies = ['First prose edit', 'Second prose edit'];
        const responses = await Promise.all(bodies.map(body => post('verdicts', {
            ...base, expectedRevision, content: prose(revision, body),
        }).finally(() => release()))).finally(stop);

        expect(responses.map(response => response.statusCode).sort()).toEqual([200, 409]);
        const winner = responses.findIndex(response => response.statusCode === 200);
        expect(ReviewHumanErrorV1Schema.parse(responses[1 - winner]!.json())).toEqual({ error: 'review_verdict_revision_mismatch' });
        const saved = ReviewHumanStateV1Schema.parse(responses[winner]!.json()).verdicts;
        expect(saved).toMatchObject([{ revision, content: prose(revision, bodies[winner]!) }]);
        const reread = await app.inject({ url: `${path}/human`, headers });
        expect(reread.statusCode).toBe(200);
        expect(ReviewHumanStateV1Schema.parse(reread.json()).verdicts).toEqual(saved);
        const replay = await post('verdicts', { ...base, expectedRevision: revision });
        expect(replay.statusCode).toBe(200);
        expect(ReviewHumanStateV1Schema.parse(replay.json()).verdicts).toEqual(saved);
    });
});
