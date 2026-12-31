import { randomUUID } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { REVIEW_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ReviewListResponseV1Schema } from '@happier-dev/protocol/reviews/reviewListV1';
import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { db } from '@/storage/db';
import { getActivePrismaRuntime } from '@/storage/prisma';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { setArtifactAccessGrantInTx, removeArtifactAccessGrantInTx } from '@/app/artifacts/artifactAccessService';
import { writeReviewRoundState } from './reviewRecordService';
import { registerReviewHumanRoutes } from './reviewHumanRoutes';
import { registerReviewReadRoutes } from './readRoutes';
import { registerReviewHandoverRoutes } from './reviewHandoverRoutes';

describe('Review handover Home routes', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'happier-review-handover-home-', initAuth: true, initEncrypt: true });
    }, 120_000);

    afterAll(async () => {
        await harness?.close();
    });

    it('gives, replaces, takes back, advances rounds, and hides sealed notes from non-recipients', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const recipient = await db.account.create({ data: { encryptionMode: 'plain' } });
        const secondRecipient = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        await makeShareEligibleForTest(owner.id, [recipient.id, secondRecipient.id]);

        const reviewId = randomUUID();
        await db.artifact.create({ data: {
            id: reviewId,
            accountId: owner.id,
            kind: 'v1:other:review.v1',
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'review.v1' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: '' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        } });
        const taskId = randomUUID();
        await db.userKVStore.create({ data: { accountId: owner.id, key: `todo.${taskId}`, version: 1,
            value: Buffer.from(JSON.stringify({ t: 'plain', v: { id: taskId, title: 'Review the task', done: false,
                createdAt: 1, updatedAt: 1 } })) } });
        await inTx(tx => writeReviewRoundState(tx, { isCreate: true, reviewId, actorAccountId: owner.id, metadata: {
            projectSourceId: null, workflowId: null, subjectKind: 'comparison', sourceKind: 'direct',
            state: 'running', currentRoundOrdinal: 1, startedAt: 1, finishedAt: null,
            owningTask: { ownerAccountId: owner.id, taskId },
        } }));
        for (const accountId of [recipient.id, secondRecipient.id]) {
            expect(await inTx(tx => setArtifactAccessGrantInTx(tx, {
                actorAccountId: owner.id,
                artifactId: reviewId,
                principal: { kind: 'account', accountId },
                accessLevel: accountId === recipient.id ? 'edit' : 'view',
            }))).toMatchObject({ ok: true });
        }

        const noteFor = (toAccountId: string, roundOrdinal: number, message: string) => ({
            t: 'plain' as const,
            v: { reviewId, roundOrdinal, fromAccountId: owner.id, toAccountId, message },
        });
        const headers = (accountId: string) => ({ 'x-test-user-id': accountId });
        const handoverPath = `/v1/reviews/${reviewId}/handover`;
        const listPath = '/v1/reviews/list';
        const detailPath = homeDomainActionPathForMethod(REVIEW_GET_ACTION_ID_V1, 'POST');

        await withAuthenticatedTestApp(app => {
            registerReviewReadRoutes(app);
            registerReviewHumanRoutes(app);
            registerReviewHandoverRoutes(app);
        }, async app => {
            const setHandover = (accountId: string, payload: unknown) => app.inject({
                method: 'POST',
                url: handoverPath,
                headers: headers(accountId),
                payload,
            });
            const list = async (accountId: string, scope?: 'needsYou') => {
                const response = await app.inject({ method: 'POST', url: listPath, headers: headers(accountId),
                    payload: { ...(scope === undefined ? {} : { scope }), limit: 50 } });
                expect(response.statusCode, response.body).toBe(200);
                return ReviewListResponseV1Schema.parse(response.json());
            };
            const detail = async (accountId: string) => {
                const response = await app.inject({ method: 'POST', url: detailPath, headers: headers(accountId),
                    payload: { reviewId } });
                expect(response.statusCode, response.body).toBe(200);
                return response.json().review;
            };

            const taskOwned = await setHandover(owner.id, { recipientAccountId: recipient.id, roundOrdinal: 1, note: noteFor(recipient.id, 1, 'Please review this round') });
            expect(taskOwned.statusCode).toBe(409);
            expect(taskOwned.json()).toMatchObject({ error: 'review_handover_task_owned' });
            await db.reviewMetadata.update({ where: { artifactId: reviewId }, data: { owningTask: getActivePrismaRuntime().DbNull } });

            const note = noteFor(recipient.id, 1, 'Please review this round');
            const beforeGive = await db.account.findUniqueOrThrow({ where: { id: recipient.id }, select: { seq: true } });
            const forged = await setHandover(owner.id, { recipientAccountId: recipient.id, note: noteFor(secondRecipient.id, 1, 'Wrong recipient') });
            expect(forged.statusCode).toBe(400);
            expect(forged.json()).toMatchObject({ error: 'review_handover_content_mismatch' });
            const injectedTask = await setHandover(owner.id, { recipientAccountId: recipient.id, note, owningTask: { ownerAccountId: owner.id, taskId: 'made-up' } });
            expect(injectedTask.statusCode).toBe(400);
            const viewOnly = await setHandover(secondRecipient.id, { recipientAccountId: null });
            expect(viewOnly.statusCode).toBe(403);
            const given = await setHandover(recipient.id, { recipientAccountId: recipient.id, roundOrdinal: 1, note: { ...note, v: { ...note.v, fromAccountId: recipient.id } } });
            expect(given.statusCode, given.body).toBe(200);
            expect(given.json()).toMatchObject({ handover: { recipientAccountId: recipient.id, giverAccountId: recipient.id,
                roundOrdinal: 1, note: { ...note, v: { ...note.v, fromAccountId: recipient.id } } } });

            const recipientFirst = await list(recipient.id, 'needsYou');
            expect(recipientFirst.items).toHaveLength(1);
            expect(recipientFirst.items[0]).toMatchObject({ reviewId, needsYou: { needsYou: true, continuationRequested: true },
                handover: { recipientAccountId: recipient.id, note: { ...note, v: { ...note.v, fromAccountId: recipient.id } } } });
            expect((await db.account.findUniqueOrThrow({ where: { id: recipient.id }, select: { seq: true } })).seq).toBeGreaterThan(beforeGive.seq);
            expect((await list(secondRecipient.id, 'needsYou')).items).toEqual([]);
            const secondReader = await list(secondRecipient.id);
            expect(secondReader.items).toHaveLength(1);
            expect(secondReader.items[0]).toMatchObject({ reviewId, handover: { recipientAccountId: recipient.id } });
            expect(secondReader.items[0]?.handover).not.toHaveProperty('note');
            expect(await detail(recipient.id)).toMatchObject({ reviewId, handover: { note: { ...note, v: { ...note.v, fromAccountId: recipient.id } } } });

            const reviewers = await app.inject({ method: 'POST', url: `/v1/reviews/${reviewId}/reviewers`,
                headers: headers(recipient.id), payload: { roundOrdinal: 1, reviewers: [] } });
            expect(reviewers.statusCode, reviewers.body).toBe(200);
            expect(reviewers.json()).toMatchObject({ needsYou: { needsYou: true, continuationRequested: true } });

            const refused = await setHandover(outsider.id, { recipientAccountId: recipient.id, roundOrdinal: 1, note });
            expect(refused.statusCode).toBe(404);
            expect(refused.json()).toMatchObject({ error: 'review_not_found' });

            const verdict = await app.inject({ method: 'POST', url: `/v1/reviews/${reviewId}/verdicts`,
                headers: headers(recipient.id), payload: { roundOrdinal: 1, verdict: 'approve', expectedRevision: 0 } });
            expect(verdict.statusCode, verdict.body).toBe(200);
            expect((await list(recipient.id, 'needsYou')).items).toEqual([]);
            expect(await detail(recipient.id)).toMatchObject({ reviewId, handover: { roundOrdinal: 1 } });

            await inTx(tx => writeReviewRoundState(tx, { reviewId, actorAccountId: owner.id, metadata: {
                projectSourceId: null,
                workflowId: null,
                subjectKind: 'comparison',
                sourceKind: 'direct',
                state: 'running',
                currentRoundOrdinal: 2,
                startedAt: 10,
                finishedAt: null,
            } }));
            const afterNewRound = (await list(recipient.id, 'needsYou')).items[0];
            expect(afterNewRound?.needsYou).toMatchObject({ requestedVerdict: true });
            expect(afterNewRound?.needsYou).not.toHaveProperty('continuationRequested');
            expect(await detail(owner.id)).toMatchObject({ reviewId, currentRoundOrdinal: 2 });
            expect(await detail(owner.id)).not.toHaveProperty('handover');

            const freshGive = await setHandover(owner.id, { recipientAccountId: recipient.id, roundOrdinal: 2,
                note: noteFor(recipient.id, 2, 'Please check the new round') });
            expect(freshGive.statusCode, freshGive.body).toBe(200);
            expect((await list(recipient.id, 'needsYou')).items[0]?.needsYou).toMatchObject({ continuationRequested: true });
            const replaced = await setHandover(owner.id, { recipientAccountId: secondRecipient.id, roundOrdinal: 2,
                note: noteFor(secondRecipient.id, 2, 'Second pass'), });
            expect(replaced.statusCode).toBe(200);
            expect((await list(recipient.id, 'needsYou')).items[0]?.needsYou).not.toHaveProperty('continuationRequested');
            expect((await list(secondRecipient.id)).items[0]).toMatchObject({ handover: {
                recipientAccountId: secondRecipient.id, roundOrdinal: 2,
            } });

            const beforeTakeback = await db.account.findUniqueOrThrow({ where: { id: secondRecipient.id }, select: { seq: true } });
            const takenBack = await setHandover(owner.id, { recipientAccountId: null });
            expect(takenBack.statusCode, takenBack.body).toBe(200);
            expect((await db.account.findUniqueOrThrow({ where: { id: secondRecipient.id }, select: { seq: true } })).seq)
                .toBeGreaterThan(beforeTakeback.seq);
            expect(await list(secondRecipient.id, 'needsYou')).toMatchObject({ items: [] });
            expect(await detail(owner.id)).toMatchObject({ reviewId, currentRoundOrdinal: 2 });

            await setHandover(owner.id, { recipientAccountId: secondRecipient.id, roundOrdinal: 2,
                note: noteFor(secondRecipient.id, 2, 'Access ends'), });
            expect((await list(secondRecipient.id)).items).toHaveLength(1);
            expect(await inTx(tx => removeArtifactAccessGrantInTx(tx, { actorAccountId: owner.id, artifactId: reviewId,
                principal: { kind: 'account', accountId: secondRecipient.id } }))).toMatchObject({ ok: true });
            expect(await list(secondRecipient.id)).toMatchObject({ items: [] });
        });
    });

    it.each(['any sign-in', 'a required sign-in'] as const)('lets a Team Review editor give to a Team reader when the Team accepts %s', async accepted => {
        const editor = await db.account.create({ data: { encryptionMode: 'plain', publicKey: randomUUID() } });
        const reader = await db.account.create({ data: { encryptionMode: 'plain', publicKey: randomUUID() } });
        const signedIn = { kind: 'home_method', methodId: 'key_challenge' };
        const team = await db.team.create({ data: { name: 'Review owners',
            ...(accepted === 'any sign-in' ? {} : { authenticationPolicy: { v: 1, mode: 'restricted', accepted: [signedIn] } }) } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: editor.id, role: 'admin' },
            { teamId: team.id, accountId: reader.id, role: 'member' },
        ] });
        const reviewId = randomUUID();
        await db.artifact.create({ data: {
            id: reviewId,
            ownerTeamId: team.id,
            teamEncryptionMode: 'plain',
            kind: 'v1:other:review.v1',
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'review.v1' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: '' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        } });
        await inTx(tx => writeReviewRoundState(tx, { isCreate: true, reviewId, actorAccountId: editor.id, metadata: {
            projectSourceId: null, workflowId: null, subjectKind: 'comparison', sourceKind: 'direct',
            state: 'running', currentRoundOrdinal: 1, startedAt: 1, finishedAt: null,
        } }));
        await withAuthenticatedTestApp(registerReviewHandoverRoutes, async app => {
            const response = await app.inject({
                method: 'POST',
                url: `/v1/reviews/${reviewId}/handover`,
                headers: { 'x-test-user-id': editor.id, 'x-test-authentication-evidence': JSON.stringify([signedIn]) },
                payload: {
                    recipientAccountId: reader.id,
                    note: { t: 'plain', v: { reviewId, roundOrdinal: 1, fromAccountId: editor.id,
                        toAccountId: reader.id, message: 'Please continue this Team Review' } },
                },
            });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ handover: { giverAccountId: editor.id, recipientAccountId: reader.id } });
        });
    });
});
