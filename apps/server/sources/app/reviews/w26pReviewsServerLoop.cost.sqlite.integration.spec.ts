import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { listReviewsInTx } from './reviewListService';
import { readAdmittedReviewGetInTx } from './readRoutes';
import { setAdmittedReviewersInTx, submitAdmittedReviewVerdictInTx } from './reviewHumanService';
import { resolveReviewAccessInTx } from './reviewAccess';

function countTableVerb(
    fingerprints: readonly Readonly<{ verb: string; table: string | null; count: number; callSite: string | null }>[] | undefined,
    verb: string,
    table: string,
): number {
    return (fingerprints ?? [])
        .filter((entry) => entry.verb === verb && entry.table === table)
        .reduce((sum, entry) => sum + entry.count, 0);
}

describe('W26-P Server Reviews Full-Loop SQL Cost Contracts (SQLite)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w26p-reviews-sqlcost-',
            initAuth: false,
            initEncrypt: true,
            env: {
                HAPPIER_SQL_TELEMETRY: '1',
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
            },
        });
    }, 120_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it('eliminates redundant access/verdict queries on owned reviews.list and post-write re-reads on reviewers/verdict mutations', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const reviewerA = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const reviewerB = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });

        const createOwnedReview = async (rounds: number) => {
            const reviewId = randomUUID();
            const now = new Date();
            await db.artifact.create({
                data: {
                    id: reviewId,
                    accountId: owner.id,
                    header: new Uint8Array(),
                    body: new Uint8Array(),
                    dataEncryptionKey: new Uint8Array(),
                    updatedAt: now,
                },
            });
            await db.reviewMetadata.create({
                data: {
                    artifactId: reviewId,
                    projectSourceId: 'proj-w26p',
                    subjectKind: 'comparison',
                    sourceKind: 'direct',
                    state: 'completed',
                    currentRoundOrdinal: rounds,
                    startedAt: now,
                },
            });
            return reviewId;
        };

        const reviewIds: string[] = [];
        for (let i = 0; i < 6; i += 1) {
            reviewIds.push(await createOwnedReview(1));
        }

        // Create a multi-round review with historical reviewer requests in rounds 1..4 and current round 5.
        const multiRoundReviewId = await createOwnedReview(5);
        for (let r = 1; r <= 5; r += 1) {
            const reqId = randomUUID();
            await db.reviewRequestedReviewer.create({
                data: {
                    id: reqId,
                    reviewId: multiRoundReviewId,
                    roundOrdinal: r,
                    principalKey: `account:${owner.id}`,
                    principal: { kind: 'account', accountId: owner.id },
                    required: true,
                    eligibleAccounts: { create: [{ accountId: owner.id }] },
                },
            });
        }

        // Warm reader pool before capturing telemetry.
        await inReadSnapshot((tx) => tx.account.findUniqueOrThrow({ where: { id: owner.id }, select: { id: true } }));

        // 1. Owned reviews.list (no pending reviewer requests on proj-w26p for reviewerA, or owned list for owner):
        // Filter to a fresh project with 4 owned reviews and zero reviewer requests.
        const cleanProjectId = `proj-clean-${randomUUID()}`;
        for (let i = 0; i < 4; i += 1) {
            const id = randomUUID();
            const at = new Date();
            await db.artifact.create({
                data: { id, accountId: owner.id, header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array(), updatedAt: at },
            });
            await db.reviewMetadata.create({
                data: { artifactId: id, projectSourceId: cleanProjectId, subjectKind: 'comparison', sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1, startedAt: at },
            });
        }

        const separateVerdictReads: string[] = [];
        const stopObserving = observeSqliteRequests({ before: ({ model, action, rawSql }) => {
            if (model === 'ReviewVerdict'
                || (rawSql?.includes('FROM "ReviewVerdict"') && !rawSql.includes('AS "openContinuationAccountId"'))) {
                separateVerdictReads.push(model ?? action);
            }
        } });
        const listTelemetry = await (async () => {
            try {
                return await captureSqlTelemetry(() =>
                    inReadSnapshot((tx) => listReviewsInTx(tx, { actorAccountId: owner.id, projectSourceId: cleanProjectId, limit: 10 })),
                );
            } finally {
                stopObserving();
            }
        })();
        expect(listTelemetry.result.items).toHaveLength(4);
        expect(listTelemetry.summary).toBeDefined();
        expect(countTableVerb(listTelemetry.summary!.sqlFingerprints, 'SELECT', 'ArtifactGrant')).toBe(0);
        // The list page checks handover in its own SELECT. It needs no separate verdict read.
        expect(separateVerdictReads).toEqual([]);

        // 2. setAdmittedReviewersInTx (mutation + no-op):
        const targetReviewId = reviewIds[0]!;
        const setReviewersTelemetry = await captureSqlTelemetry(() =>
            inTx(async (tx) => {
                const access = (await resolveReviewAccessInTx(tx, { actorAccountId: owner.id, reviewId: targetReviewId }))!;
                return setAdmittedReviewersInTx(tx, {
                    actorAccountId: owner.id,
                    access,
                    request: {
                        reviewId: targetReviewId,
                        roundOrdinal: 1,
                        reviewers: [
                            { principal: { kind: 'account', accountId: owner.id }, required: true },
                            { principal: { kind: 'account', accountId: reviewerA.id }, required: false },
                        ],
                    },
                });
            }),
        );
        expect(setReviewersTelemetry.result.requests).toHaveLength(2);
        expect(setReviewersTelemetry.summary).toBeDefined();
        // BEFORE: 2 SELECTs on ReviewRequestedReviewer (pre-read + post-write re-read).
        // AFTER: 1 SELECT on ReviewRequestedReviewer (zero post-write re-read!).
        expect(countTableVerb(setReviewersTelemetry.summary!.sqlFingerprints, 'SELECT', 'ReviewRequestedReviewer')).toBe(1);

        // No-op setAdmittedReviewersInTx must issue 0 writes and 1 SELECT on review_requested_reviewers.
        const setReviewersNoopTelemetry = await captureSqlTelemetry(() =>
            inTx(async (tx) => {
                const access = (await resolveReviewAccessInTx(tx, { actorAccountId: owner.id, reviewId: targetReviewId }))!;
                return setAdmittedReviewersInTx(tx, {
                    actorAccountId: owner.id,
                    access,
                    request: {
                        reviewId: targetReviewId,
                        roundOrdinal: 1,
                        reviewers: [
                            { principal: { kind: 'account', accountId: owner.id }, required: true },
                            { principal: { kind: 'account', accountId: reviewerA.id }, required: false },
                        ],
                    },
                });
            }),
        );
        expect(setReviewersNoopTelemetry.result.requests).toHaveLength(2);
        expect(setReviewersNoopTelemetry.summary).toBeDefined();
        expect(countTableVerb(setReviewersNoopTelemetry.summary!.sqlFingerprints, 'SELECT', 'ReviewRequestedReviewer')).toBe(1);
        expect(countTableVerb(setReviewersNoopTelemetry.summary!.sqlFingerprints, 'INSERT', 'ReviewRequestedReviewer')).toBe(0);

        // 3. submitAdmittedReviewVerdictInTx (mutation + no-op retry):
        const submitVerdictTelemetry = await captureSqlTelemetry(() =>
            inTx(async (tx) => {
                const access = (await resolveReviewAccessInTx(tx, { actorAccountId: owner.id, reviewId: targetReviewId }))!;
                return submitAdmittedReviewVerdictInTx(tx, {
                    actorAccountId: owner.id,
                    access,
                    request: {
                        reviewId: targetReviewId,
                        roundOrdinal: 1,
                        verdict: 'approve',
                    },
                });
            }),
        );
        expect(submitVerdictTelemetry.result.verdicts).toHaveLength(1);
        expect(submitVerdictTelemetry.result.verdicts[0]?.verdict).toBe('approve');
        expect(submitVerdictTelemetry.summary).toBeDefined();
        // BEFORE: 2 SELECTs on ReviewRequestedReviewer AND 2 SELECTs on ReviewVerdict (pre + post re-read).
        // AFTER: 1 SELECT on ReviewRequestedReviewer AND 1 SELECT on ReviewVerdict (0 post-write re-reads!).
        expect(countTableVerb(submitVerdictTelemetry.summary!.sqlFingerprints, 'SELECT', 'ReviewRequestedReviewer')).toBe(1);
        expect(countTableVerb(submitVerdictTelemetry.summary!.sqlFingerprints, 'SELECT', 'ReviewVerdict')).toBe(1);

        // Idempotent no-op verdict retry: still 1 SELECT each and 0 writes.
        const retryVerdictTelemetry = await captureSqlTelemetry(() =>
            inTx(async (tx) => {
                const access = (await resolveReviewAccessInTx(tx, { actorAccountId: owner.id, reviewId: targetReviewId }))!;
                return submitAdmittedReviewVerdictInTx(tx, {
                    actorAccountId: owner.id,
                    access,
                    request: {
                        reviewId: targetReviewId,
                        roundOrdinal: 1,
                        verdict: 'approve',
                    },
                });
            }),
        );
        expect(retryVerdictTelemetry.result.verdicts[0]?.revision).toBe(1);
        expect(retryVerdictTelemetry.summary).toBeDefined();
        expect(countTableVerb(retryVerdictTelemetry.summary!.sqlFingerprints, 'SELECT', 'ReviewRequestedReviewer')).toBe(1);
        expect(countTableVerb(retryVerdictTelemetry.summary!.sqlFingerprints, 'SELECT', 'ReviewVerdict')).toBe(1);
        expect(countTableVerb(retryVerdictTelemetry.summary!.sqlFingerprints, 'UPDATE', 'ReviewVerdict')).toBe(0);

        // 4. Multi-round readAdmittedReviewGetInTx: must query ONLY current round's requested reviewers (1 row, not all 5).
        const getTelemetry = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) => readAdmittedReviewGetInTx(tx, {
                actorAccountId: owner.id,
                reviewId: multiRoundReviewId,
                includeContentArtifact: false,
            })),
        );
        expect(getTelemetry.result.human.roundOrdinal).toBe(5);
        expect(getTelemetry.result.human.requests).toHaveLength(1);
        // Verify reviewerB unused warning suppression & add a second mutation check:
        expect(reviewerB.id).toBeTypeOf('string');
    });
});
