import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import type { Prisma } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { applyPostgresMigrations } from '../../../../../scripts/prismaMigrations';
import { openPgliteMigrationSession, type PgliteMigrationSession } from '../../../../../scripts/pgliteMigrationSession';
import { readPluginsFeatureEnv } from '@/app/features/catalog/readFeatureEnv';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import type { DriverStatement } from '@/storage/prismaDriverAdapters';
import { applyEnvValues, restoreEnv, snapshotEnv } from '@/testkit/env';

import { materializePluginCollectionContractsFromManifestTx } from './contracts';
import {
    measurePluginCollectionStoredRowEncodedBytes,
    readPluginCollectionAccountActivationUsageInTx,
    readPluginCollectionAccountCandidateStageUsageInTx,
} from './quota';

type PlanNode = {
    'Node Type': string;
    'Index Name'?: string;
    'Relation Name'?: string;
    'Actual Rows'?: number;
    'Actual Loops'?: number;
    'Shared Hit Blocks'?: number;
    'Shared Read Blocks'?: number;
    'Rows Removed by Filter'?: number;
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

function topLevelFromMatches(sql: string, tableName: string): boolean {
    let topLevel = '';
    let depth = 0;
    for (const ch of sql) {
        if (ch === '(') depth += 1;
        else if (ch === ')') depth = Math.max(0, depth - 1);
        else if (depth === 0) topLevel += ch;
    }
    const pattern = new RegExp(
        `^\\s*SELECT\\b[\\s\\S]*?\\bFROM\\s+(?:[\`"]?public[\`"]?\\.)?[\`"]?${tableName}[\`"]?(?![A-Za-z0-9_])`,
        'i',
    );
    return pattern.test(topLevel);
}

function isSelectStatement(stmt: DriverStatement): boolean {
    return /^\s*(?:WITH\b|SELECT\b)/i.test(stmt.query);
}

describe('PluginCollection activation quota contract PK lookup, measured buffers, access & order (PGlite)', () => {
    const originalEnv = snapshotEnv();
    let root: string | undefined;
    let session: PgliteMigrationSession | undefined;
    const captured: DriverStatement[] = [];
    let captureActive = false;

    beforeAll(async () => {
        root = await mkdtemp(join(tmpdir(), 'happier-coll-quota-contract-pg-'));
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
        });
        session = await openPgliteMigrationSession(process.env, { purpose: 'plugin-collection-quota-contract-index-scan' });
        applyEnvValues({
            HAPPIER_DB_PROVIDER: 'postgres',
            HAPPY_DB_PROVIDER: 'postgres',
            DATABASE_URL: session.databaseUrl,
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

    async function captureSelects<T>(fn: () => Promise<T>): Promise<{ result: T; selects: DriverStatement[] }> {
        captured.length = 0;
        captureActive = true;
        try {
            const result = await fn();
            return { result, selects: captured.filter(isSelectStatement) };
        } finally {
            captureActive = false;
        }
    }

    it('seeks PluginCollectionContract by PK with measured statement & buffer drops while preserving tenant access, order, and deduplication', async () => {
        const suffix = randomUUID().slice(0, 8);
        const pluginId = `example.quota.idx.${suffix}`;
        const manifestV1 = {
            schemaVersion: 2,
            id: pluginId,
            version: '1.0.0',
            displayName: 'Quota contract index scan v1',
            engines: { happier: '^1.0.0' },
            runtime: { apiVersion: 1 },
            contributes: {
                accountCollections: ['tasks', 'retired', 'foreign'].map((id) => ({
                    id,
                    schemaVersion: 1,
                    rowIdField: 'id',
                    schema: {
                        type: 'object',
                        properties: {
                            id: { type: 'string', maxLength: 64 },
                            text: { type: 'string', maxLength: 256 },
                        },
                        required: ['id', 'text'],
                        additionalProperties: false,
                    },
                    serverReadable: ['id'],
                    indexes: [],
                    relations: [],
                })),
            },
        };
        const manifestV2 = {
            ...manifestV1,
            version: '2.0.0',
            contributes: {
                accountCollections: [{
                    ...manifestV1.contributes.accountCollections[0]!,
                    schemaVersion: 2,
                    readableSchemaVersions: [1],
                    migrations: [{ id: 'upgrade', fromSchemaVersion: 1, toSchemaVersion: 2 }],
                }],
            },
        };

        await inTx(async (tx) => {
            await materializePluginCollectionContractsFromManifestTx({ tx, manifest: manifestV1 });
            await materializePluginCollectionContractsFromManifestTx({ tx, manifest: manifestV2 });
        });
        const ownContracts = await db.pluginCollectionContract.findMany({ where: { pluginId } });
        const sourceContract = ownContracts.find((c) => c.collectionId === 'tasks' && c.schemaVersion === 1)!;
        const targetContract = ownContracts.find((c) => c.collectionId === 'tasks' && c.schemaVersion === 2)!;
        const retiredContract = ownContracts.find((c) => c.collectionId === 'retired')!;
        const foreignContract = ownContracts.find((c) => c.collectionId === 'foreign')!;

        // Seed 600 unrelated global contracts across noise plugins so PostgreSQL prefers PK seeks over Seq Scan.
        const noiseContracts: Prisma.PluginCollectionContractCreateManyInput[] = Array.from({ length: 600 }, (_, index) => ({
            id: randomUUID(),
            pluginId: `example.noise.plugin.${suffix}.${index}`,
            collectionId: 'noise',
            schemaVersion: 1,
            contractDigest: createHash('sha256').update(`noise-digest-${suffix}-${index}`).digest('base64url'),
            normalizedSchema: {},
            indexes: [],
            relations: [],
            privacyProjection: {},
        }));
        await db.pluginCollectionContract.createMany({ data: noiseContracts });

        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const otherAccount = await db.account.create({ data: { encryptionMode: 'plain' } });
        const emptyAccount = await db.account.create({ data: { encryptionMode: 'plain' } });

        const liveEnvelopeA = { t: 'plain', v: { id: 'live-1', text: 'hello' } } as const;
        const liveEnvelopeB = { t: 'plain', v: { id: 'live-2', text: 'hello-longer-payload' } } as const;
        const liveRowIdA = randomUUID();
        const stagedEnvelope = { t: 'plain', v: { id: 'live-1', text: 'hello-v2-staged-payload' } } as const;
        const foreignEnvelope = { t: 'plain', v: { id: 'foreign-1', text: 'other-tenant' } } as const;

        await db.pluginCollectionRow.createMany({
            data: [
                {
                    id: liveRowIdA,
                    accountId: account.id,
                    pluginId,
                    collectionId: 'tasks',
                    rowId: 'live-1',
                    schemaVersion: 1,
                    revision: 1,
                    contractId: sourceContract.id,
                    contractDigest: sourceContract.contractDigest,
                    contentEnvelope: liveEnvelopeA,
                    deletedAt: null,
                },
                {
                    id: randomUUID(),
                    accountId: account.id,
                    pluginId,
                    collectionId: 'tasks',
                    rowId: 'live-2',
                    schemaVersion: 1,
                    revision: 1,
                    contractId: sourceContract.id,
                    contractDigest: sourceContract.contractDigest,
                    contentEnvelope: liveEnvelopeB,
                    deletedAt: null,
                },
                {
                    id: randomUUID(),
                    accountId: account.id,
                    pluginId,
                    collectionId: 'retired',
                    rowId: 'deleted-1',
                    schemaVersion: 1,
                    revision: 1,
                    contractId: retiredContract.id,
                    contractDigest: retiredContract.contractDigest,
                    contentEnvelope: { t: 'plain', v: { id: 'deleted-1', text: 'gone' } },
                    deletedAt: new Date(),
                },
                {
                    id: randomUUID(),
                    accountId: otherAccount.id,
                    pluginId,
                    collectionId: 'foreign',
                    rowId: 'foreign-1',
                    schemaVersion: 1,
                    revision: 1,
                    contractId: foreignContract.id,
                    contractDigest: foreignContract.contractDigest,
                    contentEnvelope: foreignEnvelope,
                    deletedAt: null,
                },
            ],
        });

        await db.pluginCollectionCandidatePreparationStage.create({
            data: {
                accountId: account.id,
                pluginId,
                collectionId: 'tasks',
                rowId: 'live-1',
                candidateIdentity: createHash('sha256').update(`cand-${suffix}`).digest('base64url'),
                sourceRowDbId: liveRowIdA,
                sourceContractId: sourceContract.id,
                sourceSchemaVersion: 1,
                sourceContractDigest: sourceContract.contractDigest,
                sourceRevision: 1,
                targetContractId: targetContract.id,
                targetSchemaVersion: 2,
                targetContractDigest: targetContract.contractDigest,
                candidateReleaseVersion: '2.0.0',
                candidateArtifactDigest: `sha256:${'a'.repeat(64)}`,
                targetContentEnvelope: stagedEnvelope,
                targetProjection: {},
            },
        });

        await db.$executeRawUnsafe('ANALYZE');

        const expectedLiveBytesA = measurePluginCollectionStoredRowEncodedBytes({
            rowId: 'live-1',
            contentEnvelope: liveEnvelopeA,
            projections: [],
        });
        const expectedLiveBytesB = measurePluginCollectionStoredRowEncodedBytes({
            rowId: 'live-2',
            contentEnvelope: liveEnvelopeB,
            projections: [],
        });
        const expectedLiveBytes = expectedLiveBytesA + expectedLiveBytesB;
        const expectedLiveMaxBytes = Math.max(expectedLiveBytesA, expectedLiveBytesB);
        const expectedStagedBytes = measurePluginCollectionStoredRowEncodedBytes({
            rowId: 'live-1',
            contentEnvelope: stagedEnvelope,
            projections: [],
        });
        const expectedForeignBytes = measurePluginCollectionStoredRowEncodedBytes({
            rowId: 'foreign-1',
            contentEnvelope: foreignEnvelope,
            projections: [],
        });

        const assertContractQueryUsesPkSeek = async (
            label: string,
            stmts: readonly DriverStatement[],
            expectedMatchedContracts: number,
        ) => {
            expect(stmts.length, `${label}: expected exactly 2 SELECT statements (aggregate CTE + PK contract lookup)`).toBe(2);
            const contractSelects = stmts.filter((stmt) => topLevelFromMatches(stmt.query, 'PluginCollectionContract'));
            expect(contractSelects.length, `${label}: expected exactly 1 PluginCollectionContract SELECT`).toBe(1);

            for (const stmt of contractSelects) {
                const explained = await db.$queryRawUnsafe<Array<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>>(
                    `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${stmt.query}`,
                    ...stmt.params,
                );
                const rootPlan = explained[0]!['QUERY PLAN'][0]!.Plan;
                const nodes = collectPlanNodes(rootPlan);
                const seqScans = nodes.filter(
                    (node) => node['Node Type'] === 'Seq Scan' && node['Relation Name'] === 'PluginCollectionContract',
                );
                expect(seqScans, `${label}: unexpected Seq Scan on PluginCollectionContract:\nSQL: ${stmt.query}`).toEqual([]);

                const rescanRelations = nodes.filter(
                    (node) =>
                        node['Relation Name'] === 'PluginCollectionRow'
                        || node['Relation Name'] === 'PluginCollectionCandidatePreparationStage',
                );
                expect(
                    rescanRelations,
                    `${label}: contract lookup must not re-scan PluginCollectionRow or PluginCollectionCandidatePreparationStage:\nSQL: ${stmt.query}`,
                ).toEqual([]);

                const totalBlocks = (rootPlan['Shared Hit Blocks'] ?? 0) + (rootPlan['Shared Read Blocks'] ?? 0);
                expect(
                    totalBlocks,
                    `${label}: PK lookup shared blocks must stay bounded (got ${totalBlocks})`,
                ).toBeLessThanOrEqual(12);
                expect(rootPlan['Actual Rows']).toBe(expectedMatchedContracts);
                const removedByFilter = nodes.reduce((sum, node) => sum + (node['Rows Removed by Filter'] ?? 0), 0);
                expect(removedByFilter, `${label}: PK seek must not filter unrelated contracts`).toBe(0);
            }
        };

        const deployment = readPluginsFeatureEnv(process.env).collectionLimits;

        // 0. Empty account control: short-circuits with 0 PluginCollectionContract statements (1 total SELECT).
        const emptyRun = await captureSelects(() =>
            inTx((tx) => readPluginCollectionAccountActivationUsageInTx({
                tx,
                accountId: emptyAccount.id,
                deployment,
            })),
        );
        expect(emptyRun.result.rows).toBe(0);
        expect(emptyRun.result.encodedBytes).toBe(0);
        expect(emptyRun.result.contracts.size).toBe(0);
        expect(emptyRun.result.collections.size).toBe(0);
        expect(emptyRun.selects.length).toBe(1);
        expect(emptyRun.selects.filter((stmt) => topLevelFromMatches(stmt.query, 'PluginCollectionContract'))).toEqual([]);

        // 1. Live activation usage (includeStages = false): deduplicates 2 live rows sharing 1 contractId.
        const liveRun = await captureSelects(() =>
            inTx((tx) => readPluginCollectionAccountActivationUsageInTx({
                tx,
                accountId: account.id,
                deployment,
            })),
        );
        expect(liveRun.result.rows).toBe(2);
        expect(liveRun.result.encodedBytes).toBe(expectedLiveBytes);
        expect(liveRun.result.collections.get(`${pluginId}\u0000tasks`)).toEqual({
            rows: 2,
            encodedBytes: expectedLiveBytes,
        });
        expect(liveRun.result.maximumRowEncodedBytesByContractId).toEqual(new Map([
            [sourceContract.id, expectedLiveMaxBytes],
        ]));
        expect([...liveRun.result.contracts.keys()].sort()).toEqual([sourceContract.id]);
        expect(liveRun.result.contracts.has(retiredContract.id)).toBe(false);
        expect(liveRun.result.contracts.has(foreignContract.id)).toBe(false);
        await assertContractQueryUsesPkSeek('live-activation', liveRun.selects, 1);

        // 2. Candidate stage usage (includeStages = true): fetches both source and target contracts in 1 PK lookup.
        const stagedRun = await captureSelects(() =>
            inTx((tx) => readPluginCollectionAccountCandidateStageUsageInTx({
                tx,
                accountId: account.id,
            })),
        );
        expect(stagedRun.result.rows).toBe(3);
        expect(stagedRun.result.encodedBytes).toBe(expectedLiveBytes + expectedStagedBytes);
        expect(stagedRun.result.collections.get(`${pluginId}\u0000tasks`)).toEqual({
            rows: 3,
            encodedBytes: expectedLiveBytes + expectedStagedBytes,
        });
        expect(stagedRun.result.maximumRowEncodedBytesByContractId).toEqual(new Map([
            [sourceContract.id, expectedLiveMaxBytes],
            [targetContract.id, expectedStagedBytes],
        ]));
        expect([...stagedRun.result.contracts.keys()].sort()).toEqual([sourceContract.id, targetContract.id].sort());
        expect(stagedRun.result.contracts.has(retiredContract.id)).toBe(false);
        expect(stagedRun.result.contracts.has(foreignContract.id)).toBe(false);
        await assertContractQueryUsesPkSeek('candidate-stage-activation', stagedRun.selects, 2);

        // 3. Cross-tenant access control: otherAccount sees only foreignContract, never account's live or staged contracts.
        const foreignRun = await captureSelects(() =>
            inTx((tx) => readPluginCollectionAccountActivationUsageInTx({
                tx,
                accountId: otherAccount.id,
                deployment,
            })),
        );
        expect(foreignRun.result.rows).toBe(1);
        expect(foreignRun.result.encodedBytes).toBe(expectedForeignBytes);
        expect([...foreignRun.result.contracts.keys()]).toEqual([foreignContract.id]);
        await assertContractQueryUsesPkSeek('foreign-tenant-isolation', foreignRun.selects, 1);
    });
});
