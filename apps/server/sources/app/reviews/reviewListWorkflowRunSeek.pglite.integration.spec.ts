import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import type { Prisma } from '@prisma/client';
import { encodeArtifactKindV1, REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { applyPostgresMigrations } from '../../../scripts/prismaMigrations';
import { openPgliteMigrationSession, type PgliteMigrationSession } from '../../../scripts/pgliteMigrationSession';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import type { DriverStatement } from '@/storage/prismaDriverAdapters';
import { applyEnvValues, restoreEnv, snapshotEnv } from '@/testkit/env';

import { listReviewsInTx } from './reviewListService';

type PlanNode = {
    'Node Type': string;
    'Index Name'?: string;
    'Relation Name'?: string;
    Plans?: PlanNode[];
};

function collectPlanNodes(root: PlanNode): PlanNode[] {
    const out: PlanNode[] = [];
    const visit = (node: PlanNode) => {
        out.push(node);
        node.Plans?.forEach(visit);
    };
    visit(root);
    return out;
}

function countTopLevelFromTable(statements: readonly DriverStatement[], tableName: string): number {
    const pattern = new RegExp(
        `^\\s*SELECT\\b[\\s\\S]*?\\bFROM\\s+(?:[\`"]?public[\`"]?\\.)?[\`"]?${tableName}[\`"]?(?![A-Za-z0-9_])`,
        'i',
    );
    return statements.filter(stmt => {
        let topLevel = '';
        let depth = 0;
        for (const ch of stmt.query) {
            if (ch === '(') depth += 1;
            else if (ch === ')') depth = Math.max(0, depth - 1);
            else if (depth === 0) topLevel += ch;
        }
        return pattern.test(topLevel);
    }).length;
}

function referencesArtifactOrReviewMetadata(stmt: DriverStatement): boolean {
    return /^\s*SELECT\b/i.test(stmt.query)
        && /[`"]?(?:Artifact|ReviewMetadata)[`"]?(?![A-Za-z0-9_])/.test(stmt.query);
}

describe('Review list workflowRunId PostgreSQL EXPLAIN (FORMAT JSON) & parity (PGlite)', () => {
    const originalEnv = snapshotEnv();
    let root: string | undefined;
    let session: PgliteMigrationSession | undefined;
    const captured: DriverStatement[] = [];
    let captureActive = false;

    beforeAll(async () => {
        root = await mkdtemp(join(tmpdir(), 'happier-review-wf-seek-pg-'));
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
            HAPPIER_FEATURE_TEAMS__ENABLED: '1',
        });
        session = await openPgliteMigrationSession(process.env, { purpose: 'review-list-workflow-run-seek' });
        applyEnvValues({
            HAPPIER_DB_PROVIDER: 'postgres',
            HAPPY_DB_PROVIDER: 'postgres',
            DATABASE_URL: session.databaseUrl,
            HAPPIER_FEATURE_TEAMS__ENABLED: '1',
        });
        initDbPostgres({
            onDriverStatement: (stmt) => {
                if (captureActive) captured.push(stmt);
            },
        });
        await db.$connect();
    }, 600_000);

    beforeEach(() => {
        captured.length = 0;
        captureActive = false;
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

    it('uses index seeks with zero Seq Scan or correlated ReviewWorkflowRun EXISTS, short-circuits empty matches, and preserves access and My Work pagination parity', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const teammate = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const projectSourceId = randomUUID();
        const targetRunId = `pg-run-${randomUUID()}`;
        const composedRunId = `pg-composed-${randomUUID()}`;
        const myWorkRunId = `pg-mywork-${randomUUID()}`;
        const reviewKind = encodeArtifactKindV1({ kind: 'other', kindHint: REVIEW_ARTIFACT_KIND_V1 });

        const makeReview = async (opts: Readonly<{
            accountId: string;
            atMs: number;
            runId?: string;
            composedWorkflowRunId?: string | null;
            shareWithAccountId?: string;
        }>): Promise<string> => {
            const id = randomUUID();
            const at = new Date(opts.atMs);
            await db.artifact.create({
                data: {
                    id,
                    accountId: opts.accountId,
                    kind: reviewKind,
                    header: new Uint8Array(256),
                    body: new Uint8Array(256),
                    dataEncryptionKey: new Uint8Array(32),
                    createdAt: at,
                    updatedAt: at,
                    reviewMetadata: {
                        create: {
                            projectSourceId,
                            subjectKind: 'comparison',
                            sourceKind: 'workflow',
                            state: 'completed',
                            currentRoundOrdinal: 1,
                            startedAt: at,
                        },
                    },
                },
            });
            if (opts.runId) {
                await db.reviewWorkflowRun.create({
                    data: {
                        reviewId: id,
                        roundOrdinal: 1,
                        runId: opts.runId,
                        composedWorkflowRunId: opts.composedWorkflowRunId ?? null,
                    },
                });
            }
            if (opts.shareWithAccountId) {
                await db.artifactGrant.create({
                    data: {
                        artifactId: id,
                        principalKind: 'account',
                        accountId: opts.shareWithAccountId,
                        accessLevel: 'view',
                        createdByAccountId: opts.accountId,
                    },
                });
            }
            return id;
        };

        const targetReviewId = await makeReview({ accountId: owner.id, atMs: 1_700_000_010_000, runId: targetRunId });
        const composedReviewId = await makeReview({
            accountId: owner.id,
            atMs: 1_700_000_015_000,
            runId: `pg-inner-${randomUUID()}`,
            composedWorkflowRunId: composedRunId,
        });
        await makeReview({ accountId: outsider.id, atMs: 1_700_000_005_000, runId: targetRunId });

        const myWorkOwnedId = await makeReview({ accountId: owner.id, atMs: 1_700_000_020_000, runId: myWorkRunId });
        const myWorkOpenSharedId = await makeReview({
            accountId: teammate.id,
            atMs: 1_700_000_030_000,
            runId: myWorkRunId,
            shareWithAccountId: owner.id,
        });
        await db.reviewRequestedReviewer.create({
            data: {
                reviewId: myWorkOpenSharedId,
                roundOrdinal: 1,
                required: true,
                principalKey: randomUUID(),
                principal: { kind: 'account', accountId: owner.id },
                eligibleAccounts: { create: [{ accountId: owner.id }] },
            },
        });
        await makeReview({
            accountId: teammate.id,
            atMs: 1_700_000_025_000,
            runId: myWorkRunId,
            shareWithAccountId: owner.id,
        });

        // Seed 600 noise reviews so PostgreSQL planner strongly prefers index seeks over Seq Scans.
        const noiseArtifacts: Prisma.ArtifactCreateManyInput[] = [];
        const noiseMetadata: Prisma.ReviewMetadataCreateManyInput[] = [];
        const noiseRuns: Prisma.ReviewWorkflowRunCreateManyInput[] = [];
        for (let i = 0; i < 600; i += 1) {
            const id = randomUUID();
            const at = new Date(1_700_000_000_000 + i * 10);
            noiseArtifacts.push({
                id,
                accountId: owner.id,
                kind: reviewKind,
                header: new Uint8Array(256),
                body: new Uint8Array(256),
                dataEncryptionKey: new Uint8Array(32),
                createdAt: at,
                updatedAt: at,
            });
            noiseMetadata.push({
                artifactId: id,
                projectSourceId,
                subjectKind: 'comparison',
                sourceKind: 'workflow',
                state: 'completed',
                currentRoundOrdinal: 1,
                startedAt: at,
            });
            noiseRuns.push({
                reviewId: id,
                roundOrdinal: 1,
                runId: `pg-noise-run-${i}-${randomUUID()}`,
                composedWorkflowRunId: i % 2 === 0 ? `pg-noise-composed-${i}-${randomUUID()}` : null,
            });
        }
        await db.artifact.createMany({ data: noiseArtifacts });
        await db.reviewMetadata.createMany({ data: noiseMetadata });
        await db.reviewWorkflowRun.createMany({ data: noiseRuns });

        await db.$executeRawUnsafe('ANALYZE');

        // 1. Direct workflowRunId query: indexed seeks, zero Seq Scan, zero correlated ReviewWorkflowRun EXISTS.
        captured.length = 0;
        captureActive = true;
        const wfList = await (async () => {
            try {
                return await db.$transaction(tx => listReviewsInTx(tx, {
                    actorAccountId: owner.id,
                    workflowRunId: targetRunId,
                    limit: 10,
                }));
            } finally {
                captureActive = false;
            }
        })();
        expect(wfList.items.map(item => item.reviewId)).toEqual([targetReviewId]);
        expect(countTopLevelFromTable(captured, 'ReviewWorkflowRun')).toBeGreaterThanOrEqual(2);

        const wfStatements = captured.filter(stmt =>
            /^\s*SELECT\b/i.test(stmt.query)
            && (stmt.query.includes('"ReviewWorkflowRun"') || stmt.query.includes('"Artifact"') || stmt.query.includes('"ReviewMetadata"')),
        );
        expect(wfStatements.length).toBeGreaterThan(0);

        for (const stmt of wfStatements) {
            const explained = await db.$queryRawUnsafe<Array<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>>(
                `EXPLAIN (FORMAT JSON) ${stmt.query}`,
                ...stmt.params,
            );
            const nodes = collectPlanNodes(explained[0]!['QUERY PLAN'][0]!.Plan);
            const seqScans = nodes.filter(
                node =>
                    node['Node Type'] === 'Seq Scan'
                    && (
                        node['Relation Name'] === 'ReviewWorkflowRun'
                        || node['Relation Name'] === 'Artifact'
                        || node['Relation Name'] === 'ReviewMetadata'
                    ),
            );
            expect(seqScans, `Unexpected Seq Scan in workflowRunId list:\nSQL: ${stmt.query}`).toEqual([]);
            if (referencesArtifactOrReviewMetadata(stmt)) {
                const correlatedWf = nodes.filter(node => node['Relation Name'] === 'ReviewWorkflowRun');
                expect(
                    correlatedWf,
                    `Artifact/ReviewMetadata query must not embed correlated ReviewWorkflowRun EXISTS:\nSQL: ${stmt.query}`,
                ).toEqual([]);
            }
        }

        // 2. Empty-match short-circuit: ZERO Artifact/ReviewMetadata queries when workflowRunId matches 0 rows.
        captured.length = 0;
        captureActive = true;
        const emptyList = await (async () => {
            try {
                return await db.$transaction(tx => listReviewsInTx(tx, {
                    actorAccountId: owner.id,
                    workflowRunId: `pg-missing-${randomUUID()}`,
                    limit: 10,
                }));
            } finally {
                captureActive = false;
            }
        })();
        expect(emptyList).toEqual({ items: [], cursor: null });
        expect(captured.filter(referencesArtifactOrReviewMetadata).length).toBe(0);

        // 3. Composed workflowRunId, My Work pagination, and outsider fail-closed parity.
        const composedList = await db.$transaction(tx => listReviewsInTx(tx, {
            actorAccountId: owner.id,
            workflowRunId: composedRunId,
            limit: 10,
        }));
        expect(composedList.items.map(item => item.reviewId)).toEqual([composedReviewId]);

        const page1 = await db.$transaction(tx => listReviewsInTx(tx, {
            actorAccountId: owner.id,
            workflowRunId: myWorkRunId,
            scope: 'myWork',
            limit: 1,
        }));
        expect(page1.items.map(item => item.reviewId)).toEqual([myWorkOpenSharedId]);
        expect(page1.cursor).toBeTypeOf('string');

        const page2 = await db.$transaction(tx => listReviewsInTx(tx, {
            actorAccountId: owner.id,
            workflowRunId: myWorkRunId,
            scope: 'myWork',
            limit: 1,
            cursor: page1.cursor!,
        }));
        expect(page2.items.map(item => item.reviewId)).toEqual([myWorkOwnedId]);
        expect(page2.cursor).toBeNull();

        const outsiderList = await db.$transaction(tx => listReviewsInTx(tx, {
            actorAccountId: outsider.id,
            workflowRunId: composedRunId,
            limit: 10,
        }));
        expect(outsiderList).toEqual({ items: [], cursor: null });
    });
});
