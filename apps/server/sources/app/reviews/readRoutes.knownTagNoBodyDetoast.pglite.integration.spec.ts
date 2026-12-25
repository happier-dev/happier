import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import * as privacyKit from 'privacy-kit';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { computeReviewContentArtifactTagV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
} from '@happier-dev/protocol/storage/artifactStoredContent';

import { applyPostgresMigrations } from '../../../scripts/prismaMigrations';
import { openPgliteMigrationSession, type PgliteMigrationSession } from '../../../scripts/pgliteMigrationSession';
import { applyLightDefaultEnv, ensureHandyMasterSecret } from '@/flavors/light/env';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import type { DriverStatement } from '@/storage/prismaDriverAdapters';
import { applyEnvValues, restoreEnv, snapshotEnv } from '@/testkit/env';

import { readAdmittedReviewGetInTx } from './readRoutes';
import type { projectArtifactHttpHeaderRead, projectArtifactHttpRead } from '@/app/artifacts/artifactHttpRead';

/** The answer carries either the document or the word that the reader's copy is still the current one. */
const readReview = (...args: Parameters<typeof readAdmittedReviewGetInTx>): Promise<Readonly<{
    contentArtifact?: ReturnType<typeof projectArtifactHttpRead>;
    contentArtifactUnchanged?: true;
    headerArtifact?: ReturnType<typeof projectArtifactHttpHeaderRead> | null;
}>> => readAdmittedReviewGetInTx(...args);

type ExplainPlanNode = {
    'Node Type': string;
    'Shared Hit Blocks'?: number;
    'Shared Read Blocks'?: number;
    Plans?: ExplainPlanNode[];
};

/** Deterministic incompressible bytes so PostgreSQL must store Artifact.body out-of-line in pg_toast. */
function makeIncompressibleBytes(targetBytes: number, seed: string): Uint8Array<ArrayBuffer> {
    const out = new Uint8Array(new ArrayBuffer(targetBytes));
    let offset = 0;
    let block = 0;
    while (offset < targetBytes) {
        const digest = createHash('sha256').update(`${seed}:${block}`).digest();
        const count = Math.min(digest.length, targetBytes - offset);
        out.set(digest.subarray(0, count), offset);
        offset += count;
        block += 1;
    }
    return out;
}

/** Deterministic incompressible base64 so PostgreSQL cannot compress a Plain JSON body below TOAST. */
function makeIncompressibleBase64(targetBytes: number, seed: string): string {
    const rawLength = Math.ceil((targetBytes * 3) / 4);
    return Buffer.from(makeIncompressibleBytes(rawLength, seed)).toString('base64').slice(0, targetBytes);
}

function buildReviewBodyBytes(mode: 'plain' | 'e2ee', seed: string): Uint8Array<ArrayBuffer> {
    if (mode === 'e2ee') {
        return makeIncompressibleBytes(40 * 1024, seed);
    }
    return privacyKit.decodeBase64(
        encodePlainArtifactStoredContent({ body: makeIncompressibleBase64(48 * 1024, seed) }),
    );
}

function extractSelectClause(sql: string): string {
    const match = sql.match(/^\s*SELECT\b([\s\S]*?)\bFROM\b/i);
    return match ? match[1]! : '';
}

function isArtifactSelectStatement(stmt: DriverStatement): boolean {
    return /^\s*SELECT\b[\s\S]*?\bFROM\s+(?:"public"\.)?"Artifact"(?![A-Za-z0-9_])/i.test(stmt.query);
}

function selectsArtifactBody(sql: string): boolean {
    return /(?:^|[^A-Za-z0-9_"])(?:"Artifact"\.)?"body"(?![A-Za-z0-9_"])|(?:^|[^A-Za-z0-9_"])body(?![A-Za-z0-9_"])/i.test(
        extractSelectClause(sql),
    );
}

describe('PDH2-REVIEW-TOAST: review.get knownContentArtifactTag PostgreSQL TOAST detoast avoidance & access/tag parity (PGlite)', () => {
    const originalEnv = snapshotEnv();
    let root: string | undefined;
    let session: PgliteMigrationSession | undefined;
    const captured: DriverStatement[] = [];
    let captureActive = false;

    beforeAll(async () => {
        root = await mkdtemp(join(tmpdir(), 'happier-review-toast-pglite-'));
        const databaseDir = join(root, 'pglite');
        const database = new PGlite(databaseDir);
        try {
            await database.waitReady;
            await applyPostgresMigrations({ db: database, migrationsDir: join(process.cwd(), 'prisma/migrations') });
        } finally {
            await database.close();
        }
        applyEnvValues({
            HAPPIER_SERVER_LIGHT_DB_DIR: databaseDir,
            HAPPIER_SERVER_LIGHT_DATA_DIR: root,
            HAPPY_SERVER_LIGHT_DATA_DIR: root,
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        });
        applyLightDefaultEnv(process.env);
        await ensureHandyMasterSecret(process.env);
        session = await openPgliteMigrationSession(process.env, { purpose: 'review-known-tag-toast' });
        applyEnvValues({
            HAPPIER_DB_PROVIDER: 'postgres',
            HAPPY_DB_PROVIDER: 'postgres',
            DATABASE_URL: session.databaseUrl,
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        });
        initDbPostgres({
            onDriverStatement: (stmt) => {
                if (captureActive) captured.push(stmt);
            },
        });
        await db.$connect();
    }, 600_000);

    afterEach(async () => {
        captureActive = false;
        captured.length = 0;
        await db.artifactGrant.deleteMany();
        await db.reviewMetadata.deleteMany();
        await db.artifact.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        try {
            await shutdownDbClient();
        } finally {
            await session?.close();
            restoreEnv(originalEnv);
            if (root) await rm(root, { recursive: true, force: true });
        }
    });

    async function captureStatements<T>(fn: () => Promise<T>): Promise<{ result: T; statements: DriverStatement[] }> {
        captured.length = 0;
        captureActive = true;
        try {
            const result = await fn();
            return { result, statements: [...captured] };
        } finally {
            captureActive = false;
        }
    }

    async function measureDetoastSql(stmt: DriverStatement): Promise<{ shippedBytes: number; sharedBlocks: number }> {
        const cleanSql = stmt.query.replace(/;\s*$/, '');
        const rows = await db.$queryRawUnsafe<Array<{ shippedBytes: number }>>(
            `SELECT octet_length(row_to_json(q)::text)::int AS "shippedBytes" FROM (${cleanSql}) AS q`,
            ...stmt.params,
        );
        const shippedBytes = rows[0]!.shippedBytes;
        const explained = await db.$queryRawUnsafe<Array<{ 'QUERY PLAN': Array<{ Plan: ExplainPlanNode }> }>>(
            `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT octet_length(row_to_json(q)::text)::int FROM (${cleanSql}) AS q`,
            ...stmt.params,
        );
        const rootPlan = explained[0]!['QUERY PLAN'][0]!.Plan;
        const sharedBlocks = (rootPlan['Shared Hit Blocks'] ?? 0) + (rootPlan['Shared Read Blocks'] ?? 0);
        return { shippedBytes, sharedBlocks };
    }

    it.each(['plain', 'e2ee'] as const)(
        'skips PostgreSQL TOAST detoast on matching knownContentArtifactTag while retaining exact access, revocation, and stale-tag body reads (%s)',
        async (encryptionMode) => {
            const owner = await db.account.create({ data: { encryptionMode } });
            const grantee = await db.account.create({ data: { encryptionMode } });
            const outsider = await db.account.create({ data: { encryptionMode } });
            const reviewId = randomUUID();
            const initialBody = buildReviewBodyBytes(encryptionMode, `initial-${encryptionMode}-${reviewId}`);
            const initialHeader = encryptionMode === 'e2ee'
                ? makeIncompressibleBytes(64, `header-${reviewId}`)
                : privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: 'PostgreSQL TOAST Review' }));
            const initialDataKey = encryptionMode === 'e2ee'
                ? makeIncompressibleBytes(32, `key-${reviewId}`)
                : privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER);

            await db.artifact.create({
                data: {
                    id: reviewId,
                    accountId: owner.id,
                    header: initialHeader,
                    body: initialBody,
                    dataEncryptionKey: initialDataKey,
                    reviewMetadata: {
                        create: {
                            subjectKind: 'repository',
                            sourceKind: 'direct',
                            state: 'completed',
                            currentRoundOrdinal: 1,
                            startedAt: new Date(1000),
                            finishedAt: new Date(2000),
                        },
                    },
                },
            });

            // 1. Prove PostgreSQL actually stored Artifact.body out-of-line in pg_toast.
            const [toastFacts] = await db.$queryRawUnsafe<Array<{
                bodyStoredBytes: number;
                bodyOctetBytes: number;
                toastHeapBytes: number;
            }>>(
                `SELECT
                    pg_column_size("body")::int AS "bodyStoredBytes",
                    octet_length("body")::int AS "bodyOctetBytes",
                    COALESCE(pg_relation_size(NULLIF(c.reltoastrelid, 0)), 0)::int AS "toastHeapBytes"
                 FROM "Artifact" AS a
                 CROSS JOIN pg_class AS c
                 WHERE a."id" = $1
                   AND c.relname = 'Artifact'
                   AND c.relnamespace = 'public'::regnamespace`,
                reviewId,
            );
            expect(toastFacts).toBeDefined();
            expect(toastFacts!.bodyStoredBytes).toBeGreaterThanOrEqual(32_768);
            expect(toastFacts!.bodyOctetBytes).toBeGreaterThanOrEqual(32_768);
            expect(toastFacts!.toastHeapBytes).toBeGreaterThanOrEqual(32_768);

            // 2. Cold read (absent knownContentArtifactTag) returns full >= 32 KiB body in 1 Artifact SELECT.
            const { result: cold, statements: coldStatements } = await captureStatements(() =>
                inReadSnapshot((tx) =>
                    readReview(tx, {
                        actorAccountId: owner.id,
                        reviewId,
                        includeContentArtifact: true,
                    }),
                ),
            );
            expect(cold.contentArtifact?.body).toBe(privacyKit.encodeBase64(initialBody));
            expect(cold.contentArtifactUnchanged).toBeUndefined();
            const coldArtifactReads = coldStatements.filter(isArtifactSelectStatement);
            expect(coldArtifactReads).toHaveLength(1);
            expect(selectsArtifactBody(coldArtifactReads[0]!.query)).toBe(true);
            const coldMeasured = await measureDetoastSql(coldArtifactReads[0]!);
            expect(coldMeasured.shippedBytes).toBeGreaterThanOrEqual(32_768);

            // 3. Warm read (matching knownContentArtifactTag) omits Artifact.body, saves >= 4 shared TOAST blocks & >= 30,000 shipped bytes.
            const ownerTag = computeReviewContentArtifactTagV1(cold.contentArtifact!);
            const { result: retained, statements: retainedStatements } = await captureStatements(() =>
                inReadSnapshot((tx) =>
                    readReview(tx, {
                        actorAccountId: owner.id,
                        reviewId,
                        includeContentArtifact: true,
                        includeHeaderArtifact: true,
                        knownContentArtifactTag: ownerTag,
                    }),
                ),
            );
            expect(retained.contentArtifactUnchanged).toBe(true);
            expect(retained.contentArtifact).toBeUndefined();
            const { body: _coldBody, ...expectedHeader } = cold.contentArtifact!;
            expect(retained.headerArtifact).toEqual(expectedHeader);
            const retainedArtifactReads = retainedStatements.filter(isArtifactSelectStatement);
            expect(retainedArtifactReads).toHaveLength(1);
            expect(retainedArtifactReads.filter((stmt) => selectsArtifactBody(stmt.query))).toHaveLength(0);

            const warmMeasured = await measureDetoastSql(retainedArtifactReads[0]!);
            expect(coldMeasured.shippedBytes - warmMeasured.shippedBytes).toBeGreaterThanOrEqual(30_000);
            expect(warmMeasured.sharedBlocks).toBeLessThan(coldMeasured.sharedBlocks);
            expect(coldMeasured.sharedBlocks - warmMeasured.sharedBlocks).toBeGreaterThanOrEqual(4);

            // 4. Unauthorized / cross-account outsider passing owner's knownContentArtifactTag is refused identically with 0 body detoasts.
            captured.length = 0;
            captureActive = true;
            try {
                await expect(
                    inReadSnapshot((tx) =>
                        readReview(tx, {
                            actorAccountId: outsider.id,
                            reviewId,
                            includeContentArtifact: true,
                            includeHeaderArtifact: true,
                            knownContentArtifactTag: ownerTag,
                        }),
                    ),
                ).rejects.toMatchObject({ code: 'review_not_found' });
            } finally {
                captureActive = false;
            }
            expect(captured.filter(isArtifactSelectStatement).filter((stmt) => selectsArtifactBody(stmt.query))).toHaveLength(0);

            // 5. Granted viewer passing owner's tag: E2EE grantee without recipient envelope stays locked (0 body detoasts);
            //    Plain grantee misses owner's tag (access='view' != 'owner'), receives full >= 32 KiB body, then hits on own tag.
            await db.artifactGrant.create({
                data: {
                    artifactId: reviewId,
                    principalKind: 'account',
                    accountId: grantee.id,
                    accessLevel: 'view',
                    createdByAccountId: owner.id,
                },
            });
            const { result: granteeWithOwnerTag, statements: granteeStatements } = await captureStatements(() =>
                inReadSnapshot((tx) =>
                    readReview(tx, {
                        actorAccountId: grantee.id,
                        reviewId,
                        includeContentArtifact: true,
                        includeHeaderArtifact: true,
                        knownContentArtifactTag: ownerTag,
                    }),
                ),
            );
            expect(granteeWithOwnerTag.contentArtifactUnchanged).toBeUndefined();
            let granteeSavedTag = ownerTag;
            if (encryptionMode === 'e2ee') {
                expect(granteeWithOwnerTag.contentArtifact).toBeUndefined();
                expect(granteeWithOwnerTag.headerArtifact).toBeNull();
                expect(
                    granteeStatements.filter(isArtifactSelectStatement).filter((stmt) => selectsArtifactBody(stmt.query)),
                ).toHaveLength(0);
            } else {
                expect(granteeWithOwnerTag.contentArtifact?.access).toBe('view');
                expect(granteeWithOwnerTag.contentArtifact?.body).toBe(privacyKit.encodeBase64(initialBody));
                granteeSavedTag = computeReviewContentArtifactTagV1(granteeWithOwnerTag.contentArtifact!);
                const { result: granteeWarm, statements: granteeWarmStatements } = await captureStatements(() =>
                    inReadSnapshot((tx) =>
                        readReview(tx, {
                            actorAccountId: grantee.id,
                            reviewId,
                            includeContentArtifact: true,
                            knownContentArtifactTag: granteeSavedTag,
                        }),
                    ),
                );
                expect(granteeWarm.contentArtifactUnchanged).toBe(true);
                expect(granteeWarm.contentArtifact).toBeUndefined();
                const granteeWarmReads = granteeWarmStatements.filter(isArtifactSelectStatement);
                expect(granteeWarmReads).toHaveLength(1);
                expect(selectsArtifactBody(granteeWarmReads[0]!.query)).toBe(false);
                const granteeWarmMeasured = await measureDetoastSql(granteeWarmReads[0]!);
                expect(coldMeasured.shippedBytes - granteeWarmMeasured.shippedBytes).toBeGreaterThanOrEqual(30_000);
                expect(coldMeasured.sharedBlocks - granteeWarmMeasured.sharedBlocks).toBeGreaterThanOrEqual(4);
            }

            // 6. Revoked grantee passing previously valid tag is refused identically with 0 body detoasts.
            await db.artifactGrant.deleteMany({
                where: { artifactId: reviewId, accountId: grantee.id },
            });
            captured.length = 0;
            captureActive = true;
            try {
                await expect(
                    inReadSnapshot((tx) =>
                        readReview(tx, {
                            actorAccountId: grantee.id,
                            reviewId,
                            includeContentArtifact: true,
                            knownContentArtifactTag: granteeSavedTag,
                        }),
                    ),
                ).rejects.toMatchObject({ code: 'review_not_found' });
            } finally {
                captureActive = false;
            }
            expect(captured.filter(isArtifactSelectStatement).filter((stmt) => selectsArtifactBody(stmt.query))).toHaveLength(0);

            // 7. Mismatched knownContentArtifactTag still delivers full exact >= 32 KiB body inside same inReadSnapshot.
            const { result: mismatched, statements: mismatchedStatements } = await captureStatements(() =>
                inReadSnapshot((tx) =>
                    readReview(tx, {
                        actorAccountId: owner.id,
                        reviewId,
                        includeContentArtifact: true,
                        includeHeaderArtifact: true,
                        knownContentArtifactTag: '0'.repeat(64),
                    }),
                ),
            );
            expect(mismatched.contentArtifactUnchanged).toBeUndefined();
            expect(mismatched.contentArtifact?.body).toBe(privacyKit.encodeBase64(initialBody));
            expect(mismatched.headerArtifact).toEqual(expectedHeader);
            expect(
                mismatchedStatements.filter(isArtifactSelectStatement).filter((stmt) => selectsArtifactBody(stmt.query)),
            ).toHaveLength(1);

            // 8. After body update (bodyVersion + 1), stale ownerTag misses and returns exact updated >= 32 KiB body.
            const updatedBody = buildReviewBodyBytes(encryptionMode, `updated-${encryptionMode}-${reviewId}`);
            await db.artifact.update({
                where: { id: reviewId },
                data: { body: updatedBody, bodyVersion: { increment: 1 } },
            });
            const { result: refreshed, statements: refreshedStatements } = await captureStatements(() =>
                inReadSnapshot((tx) =>
                    readReview(tx, {
                        actorAccountId: owner.id,
                        reviewId,
                        includeContentArtifact: true,
                        includeHeaderArtifact: true,
                        knownContentArtifactTag: ownerTag,
                    }),
                ),
            );
            expect(refreshed.contentArtifactUnchanged).toBeUndefined();
            expect(refreshed.contentArtifact?.body).toBe(privacyKit.encodeBase64(updatedBody));
            expect(refreshed.contentArtifact?.bodyVersion).toBe(cold.contentArtifact!.bodyVersion + 1);
            expect(refreshed.headerArtifact?.bodyVersion).toBe(cold.contentArtifact!.bodyVersion + 1);
            expect(
                refreshedStatements.filter(isArtifactSelectStatement).filter((stmt) => selectsArtifactBody(stmt.query)),
            ).toHaveLength(1);

            // 9. E2EE rekey invalidates the updated tag and delivers full exact >= 32 KiB body with new dataEncryptionKey.
            if (encryptionMode === 'e2ee') {
                const updatedTag = computeReviewContentArtifactTagV1(refreshed.contentArtifact!);
                const rekeyedDataKey = makeIncompressibleBytes(32, `rekey-${reviewId}`);
                await db.artifact.update({
                    where: { id: reviewId },
                    data: { dataEncryptionKey: rekeyedDataKey },
                });
                const { result: rekeyed } = await captureStatements(() =>
                    inReadSnapshot((tx) =>
                        readReview(tx, {
                            actorAccountId: owner.id,
                            reviewId,
                            includeContentArtifact: true,
                            knownContentArtifactTag: updatedTag,
                        }),
                    ),
                );
                expect(rekeyed.contentArtifactUnchanged).toBeUndefined();
                expect(rekeyed.contentArtifact?.dataEncryptionKey).toBe(privacyKit.encodeBase64(rekeyedDataKey));
                expect(rekeyed.contentArtifact?.body).toBe(privacyKit.encodeBase64(updatedBody));
            }
        },
    );
});
