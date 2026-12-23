import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
    encodePluginCollectionIndexSortKeyV1,
    type PluginCollectionMutationOperationV1,
} from '@happier-dev/protocol/plugins/data/collectionsV1';

import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import {
    materializePluginCollectionContractsFromManifestTx,
    preparePluginCollectionWritableContractsTx,
} from './contracts';
import {
    measurePluginCollectionStoredRowEncodedBytes,
    mutatePluginCollection,
} from './mutation';
import { backfillPluginCollectionUsageTotalsInTx } from './usageTotals';

const authentication = createPresentUserSessionAccessAuthentication();

type TelemetrySummary = NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>;

function countTableVerb(summary: TelemetrySummary, verb: string, table: string): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

type MeasuredRun<T> = Readonly<{
    result: T;
    summary: TelemetrySummary;
    maxConcurrentTxOps: number;
    overlaps: readonly string[];
}>;

async function measureTxAndSqlTelemetry<T>(label: string, fn: () => Promise<T>): Promise<MeasuredRun<T>> {
    const inFlightByTx = new Map<string, string[]>();
    let maxConcurrentTxOps = 0;
    const overlaps: string[] = [];

    const stop = observeSqliteRequests({
        before: (req) => {
            if (!req.transactionId) return;
            const opName = `${req.model ?? 'raw'}.${req.action}`;
            const active = inFlightByTx.get(req.transactionId) ?? [];
            active.push(opName);
            inFlightByTx.set(req.transactionId, active);
            if (active.length > maxConcurrentTxOps) {
                maxConcurrentTxOps = active.length;
            }
            if (active.length > 1) {
                overlaps.push(`${label} tx=${req.transactionId} concurrent=${active.length} [${active.join(', ')}]`);
            }
        },
        after: (req) => {
            if (!req.transactionId) return;
            const active = inFlightByTx.get(req.transactionId);
            if (!active || active.length === 0) return;
            const opName = `${req.model ?? 'raw'}.${req.action}`;
            const idx = active.lastIndexOf(opName);
            if (idx >= 0) active.splice(idx, 1);
            else active.pop();
        },
    });

    try {
        const captured = await captureSqlTelemetry(fn);
        if (!captured.summary) {
            throw new Error(`Expected SQL telemetry summary for ${label}`);
        }
        return {
            result: captured.result,
            summary: captured.summary,
            maxConcurrentTxOps,
            overlaps,
        };
    } finally {
        stop();
    }
}

describe('W26-1 plugin collection incoming relation delete cascade batching (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w26-1-relation-delete-cascade-',
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
            env: {
                HAPPIER_SQL_TELEMETRY: '1',
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            },
        });
    }, 120_000);

    afterEach(async () => {
        await db.pluginCollectionKeyEnvelope.deleteMany();
        await db.pluginCollectionIndexEntry.deleteMany();
        await db.pluginCollectionIndexState.deleteMany();
        await db.pluginCollectionProjection.deleteMany();
        await db.pluginCollectionRelation.deleteMany();
        await db.pluginCollectionRow.deleteMany();
        await db.pluginCollectionUsage.deleteMany();
        await db.pluginCollectionContractUsage.deleteMany();
        await db.pluginCollectionAbsenceEpoch.deleteMany();
        await db.pluginCollectionContract.deleteMany();
        await db.accountPluginRelease.deleteMany();
        await db.accountPluginIntent.deleteMany();
        await db.accountChange.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    async function seedRelationalCollections() {
        const pluginId = `example.rel.cascade.${randomUUID().slice(0, 8)}`;
        const manifest = {
            schemaVersion: 2,
            id: pluginId,
            version: '1.0.0',
            displayName: 'Relation delete cascade batch cost',
            engines: { happier: '^1.0.0' },
            runtime: { apiVersion: 1 },
            contributes: {
                accountCollections: [
                    {
                        id: 'projects',
                        schemaVersion: 1,
                        rowIdField: 'id',
                        schema: {
                            type: 'object',
                            properties: {
                                id: { type: 'string', maxLength: 64 },
                                title: { type: 'string', maxLength: 128 },
                                body: { type: 'string', maxLength: 256 },
                            },
                            required: ['id', 'title', 'body'],
                            additionalProperties: false,
                        },
                        serverReadable: ['id', 'title'],
                        indexes: [
                            { id: 'by-title', fields: [{ field: 'title', direction: 'asc' }] },
                        ],
                    },
                    {
                        id: 'categories',
                        schemaVersion: 1,
                        rowIdField: 'id',
                        schema: {
                            type: 'object',
                            properties: {
                                id: { type: 'string', maxLength: 64 },
                                name: { type: 'string', maxLength: 128 },
                                body: { type: 'string', maxLength: 256 },
                            },
                            required: ['id', 'name', 'body'],
                            additionalProperties: false,
                        },
                        serverReadable: ['id', 'name'],
                        indexes: [],
                    },
                    {
                        id: 'tasks',
                        schemaVersion: 1,
                        rowIdField: 'id',
                        schema: {
                            type: 'object',
                            properties: {
                                id: { type: 'string', maxLength: 64 },
                                body: { type: 'string', maxLength: 256 },
                                status: { type: 'string', enum: ['open', 'closed'] },
                                projectId: { type: 'string', maxLength: 64 },
                                categoryId: { type: 'string', maxLength: 64 },
                            },
                            required: ['id', 'body', 'status'],
                            additionalProperties: false,
                        },
                        serverReadable: ['id', 'status', 'projectId', 'categoryId'],
                        indexes: [
                            { id: 'by-project', fields: [{ field: 'projectId', direction: 'asc' }] },
                            { id: 'by-status', fields: [{ field: 'status', direction: 'asc' }] },
                        ],
                        relations: [
                            {
                                id: 'project',
                                kind: 'collection',
                                field: 'projectId',
                                collectionId: 'projects',
                                required: false,
                                unique: false,
                                onDelete: 'nullify',
                            },
                            {
                                id: 'category',
                                kind: 'collection',
                                field: 'categoryId',
                                collectionId: 'categories',
                                required: false,
                                unique: false,
                                onDelete: 'nullify',
                            },
                        ],
                    },
                    {
                        id: 'notes',
                        schemaVersion: 1,
                        rowIdField: 'id',
                        schema: {
                            type: 'object',
                            properties: {
                                id: { type: 'string', maxLength: 64 },
                                body: { type: 'string', maxLength: 256 },
                                tag: { type: 'string', maxLength: 64 },
                                linkedProjectId: { type: 'string', maxLength: 64 },
                            },
                            required: ['id', 'body', 'tag'],
                            additionalProperties: false,
                        },
                        serverReadable: ['id', 'tag', 'linkedProjectId'],
                        indexes: [
                            { id: 'by-linked-project', fields: [{ field: 'linkedProjectId', direction: 'asc' }] },
                        ],
                        relations: [
                            {
                                id: 'linked-project',
                                kind: 'collection',
                                field: 'linkedProjectId',
                                collectionId: 'projects',
                                required: false,
                                unique: false,
                                onDelete: 'nullify',
                            },
                        ],
                    },
                ],
            },
        };

        const refs = await inTx((tx) => materializePluginCollectionContractsFromManifestTx({ tx, manifest }));
        const refByCollection = new Map(refs.map((ref) => [ref.collectionId, ref]));
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain', seq: 0 },
            select: { id: true },
        });
        await db.accountPluginIntent.create({
            data: {
                accountId: account.id,
                pluginId,
                desiredVersion: '1.0.0',
                enabled: true,
                offlineUiHosting: 'disabled',
                writableCollections: [...refs],
            },
        });
        await db.accountPluginRelease.create({
            data: {
                accountId: account.id,
                pluginId,
                version: '1.0.0',
                archiveDigestSha256: `sha256:${'b'.repeat(64)}`,
                normalizedManifest: manifest,
                collectionContracts: [...refs],
                uiSlots: [],
            },
        });
        await inTx(async (tx) => {
            await preparePluginCollectionWritableContractsTx({ tx, accountId: account.id, pluginId, contracts: refs });
            await backfillPluginCollectionUsageTotalsInTx({ tx, accountId: account.id });
        });

        const mutate = (collectionId: string, operations: PluginCollectionMutationOperationV1[]) => {
            const ref = refByCollection.get(collectionId);
            if (!ref) throw new Error(`Unknown collection ${collectionId}`);
            return mutatePluginCollection({
                accountId: account.id,
                authentication,
                request: {
                    pluginId,
                    collectionId,
                    writerContext: {
                        schemaVersion: ref.schemaVersion,
                        contractDigest: ref.contractDigest,
                    },
                    operations,
                },
            });
        };

        return { accountId: account.id, pluginId, mutate };
    }

    async function computeLiveCollectionEncodedBytes(accountId: string, pluginId: string, collectionId: string): Promise<bigint> {
        const rows = await db.pluginCollectionRow.findMany({
            where: { accountId, pluginId, collectionId, deletedAt: null },
            select: {
                rowId: true,
                contentEnvelope: true,
                projections: { select: { fieldId: true, typedEncodedValue: true } },
            },
        });
        let total = 0n;
        for (const row of rows) {
            total += BigInt(measurePluginCollectionStoredRowEncodedBytes({
                rowId: row.rowId,
                contentEnvelope: row.contentEnvelope,
                projections: row.projections,
            }));
        }
        return total;
    }

    it('keeps incoming nullify relation delete cascade O(1) from N=2 to N=10 with serialized interactive tx', async () => {
        async function measureCascadeDelete(dependentCount: number) {
            const { mutate } = await seedRelationalCollections();
            expect((await mutate('projects', [{
                kind: 'put',
                rowId: 'proj-1',
                expectedRevision: 'absent',
                expectedAbsenceEpoch: 0,
                content: { t: 'plain', v: { body: 'Target project' } },
                projection: { id: 'proj-1', title: 'Alpha' },
            }])).status).toBe('updated');
            expect((await mutate('categories', [{
                kind: 'put',
                rowId: 'cat-1',
                expectedRevision: 'absent',
                expectedAbsenceEpoch: 0,
                content: { t: 'plain', v: { body: 'Surviving category' } },
                projection: { id: 'cat-1', name: 'General' },
            }])).status).toBe('updated');

            const taskOps: PluginCollectionMutationOperationV1[] = Array.from({ length: dependentCount }, (_, i) => {
                const rowId = `task-${String(i).padStart(2, '0')}`;
                return {
                    kind: 'put' as const,
                    rowId,
                    expectedRevision: 'absent' as const,
                    expectedAbsenceEpoch: 0,
                    content: { t: 'plain' as const, v: { body: `Task body ${i}` } },
                    projection: {
                        id: rowId,
                        status: i % 2 === 0 ? 'open' : 'closed',
                        projectId: 'proj-1',
                        categoryId: 'cat-1',
                    },
                };
            });
            expect((await mutate('tasks', taskOps)).status).toBe('updated');

            return await measureTxAndSqlTelemetry(
                `cascade-delete-N=${dependentCount}`,
                () => mutate('projects', [{
                    kind: 'delete',
                    rowId: 'proj-1',
                    expectedRevision: 1,
                }]),
            );
        }

        const run2 = await measureCascadeDelete(2);
        const run10 = await measureCascadeDelete(10);

        expect(run2.result.status).toBe('updated');
        expect(run10.result.status).toBe('updated');
        expect(run2.maxConcurrentTxOps, JSON.stringify(run2.overlaps)).toBe(1);
        expect(run10.maxConcurrentTxOps, JSON.stringify(run10.overlaps)).toBe(1);

        const rowUpd10 = countTableVerb(run10.summary, 'UPDATE', 'PluginCollectionRow');
        const projUpd10 = countTableVerb(run10.summary, 'UPDATE', 'PluginCollectionProjection');
        const idxDel10 = countTableVerb(run10.summary, 'DELETE', 'PluginCollectionIndexEntry');
        const idxIns10 = countTableVerb(run10.summary, 'INSERT', 'PluginCollectionIndexEntry');
        const relUpd10 = countTableVerb(run10.summary, 'UPDATE', 'PluginCollectionRelation');
        const relIns10 = countTableVerb(run10.summary, 'INSERT', 'PluginCollectionRelation');
        const idxStateSel10 = countTableVerb(run10.summary, 'SELECT', 'PluginCollectionIndexState');
        const diag = [
            `sqlCount(N=2)=${run2.summary.sqlCount}`,
            `sqlCount(N=10)=${run10.summary.sqlCount}`,
            `rowUpd10=${rowUpd10}`,
            `projUpd10=${projUpd10}`,
            `idxDel10=${idxDel10}`,
            `idxIns10=${idxIns10}`,
            `relUpd10=${relUpd10}`,
            `relIns10=${relIns10}`,
            `idxStateSel10=${idxStateSel10}`,
        ].join(' ');

        // O(1) scaling: N=10 emits the same constant statement shape as N=2
        // (HEAD emitted 70+ extra statements at N=10 due to per-row cascade loops).
        expect(run10.summary.sqlCount, diag).toBeLessThanOrEqual(run2.summary.sqlCount + 2);
        expect(rowUpd10, diag).toBeLessThanOrEqual(2);
        expect(projUpd10, diag).toBeLessThanOrEqual(2);
        expect(idxDel10, diag).toBeLessThanOrEqual(2);
        expect(idxIns10, diag).toBeLessThanOrEqual(1);
        expect(relUpd10, diag).toBeLessThanOrEqual(2);
        expect(relIns10, diag).toBeLessThanOrEqual(1);
        expect(idxStateSel10, diag).toBeLessThanOrEqual(3);
    });

    it('preserves full row, projection, index, relation, and quota parity across batched and single-row cascades', async () => {
        const { accountId, pluginId, mutate } = await seedRelationalCollections();

        expect((await mutate('projects', [
            {
                kind: 'put',
                rowId: 'proj-del',
                expectedRevision: 'absent',
                expectedAbsenceEpoch: 0,
                content: { t: 'plain', v: { body: 'Deleted project' } },
                projection: { id: 'proj-del', title: 'DeleteMe' },
            },
            {
                kind: 'put',
                rowId: 'proj-keep',
                expectedRevision: 'absent',
                expectedAbsenceEpoch: 0,
                content: { t: 'plain', v: { body: 'Surviving project' } },
                projection: { id: 'proj-keep', title: 'KeepMe' },
            },
            {
                kind: 'put',
                rowId: 'proj-single',
                expectedRevision: 'absent',
                expectedAbsenceEpoch: 0,
                content: { t: 'plain', v: { body: 'Single dependent project' } },
                projection: { id: 'proj-single', title: 'SingleDep' },
            },
        ])).status).toBe('updated');
        expect((await mutate('categories', [{
            kind: 'put',
            rowId: 'cat-keep',
            expectedRevision: 'absent',
            expectedAbsenceEpoch: 0,
            content: { t: 'plain', v: { body: 'Category body' } },
            projection: { id: 'cat-keep', name: 'Work' },
        }])).status).toBe('updated');

        const tasksToCreate: PluginCollectionMutationOperationV1[] = [
            ...Array.from({ length: 4 }, (_, i) => {
                const rowId = `task-del-${i}`;
                return {
                    kind: 'put' as const,
                    rowId,
                    expectedRevision: 'absent' as const,
                    expectedAbsenceEpoch: 0,
                    content: { t: 'plain' as const, v: { body: `Affected task ${i}` } },
                    projection: {
                        id: rowId,
                        status: i % 2 === 0 ? 'open' : 'closed',
                        projectId: 'proj-del',
                        categoryId: 'cat-keep',
                    },
                };
            }),
            {
                kind: 'put',
                rowId: 'task-keep-0',
                expectedRevision: 'absent',
                expectedAbsenceEpoch: 0,
                content: { t: 'plain', v: { body: 'Untouched task' } },
                projection: {
                    id: 'task-keep-0',
                    status: 'open',
                    projectId: 'proj-keep',
                    categoryId: 'cat-keep',
                },
            },
            {
                kind: 'put',
                rowId: 'task-single-0',
                expectedRevision: 'absent',
                expectedAbsenceEpoch: 0,
                content: { t: 'plain', v: { body: 'Single cascade task' } },
                projection: {
                    id: 'task-single-0',
                    status: 'closed',
                    projectId: 'proj-single',
                    categoryId: 'cat-keep',
                },
            },
        ];
        expect((await mutate('tasks', tasksToCreate)).status).toBe('updated');

        const tasksUsageBefore = await db.pluginCollectionUsage.findUniqueOrThrow({
            where: { accountId_pluginId_collectionId: { accountId, pluginId, collectionId: 'tasks' } },
        });

        // 1. Multi-row cascade delete (4 dependent rows)
        const batchDel = await measureTxAndSqlTelemetry('batch-parity-delete', () => mutate('projects', [{
            kind: 'delete',
            rowId: 'proj-del',
            expectedRevision: 1,
        }]));
        expect(batchDel.result.status).toBe('updated');
        expect(batchDel.maxConcurrentTxOps, JSON.stringify(batchDel.overlaps)).toBe(1);

        const taskRows = await db.pluginCollectionRow.findMany({
            where: { accountId, pluginId, collectionId: 'tasks' },
            include: { projections: true },
            orderBy: { rowId: 'asc' },
        });
        const taskByRowId = new Map(taskRows.map((row) => [row.rowId, row]));

        for (let i = 0; i < 4; i += 1) {
            const rowId = `task-del-${i}`;
            const row = taskByRowId.get(rowId)!;
            expect(row.revision).toBe(2);
            expect(row.deletedAt).toBeNull();
            expect(row.contentEnvelope).toEqual({ t: 'plain', v: { body: `Affected task ${i}` } });

            const projByField = new Map(row.projections.map((p) => [p.fieldId, p]));
            expect(row.projections).toHaveLength(4);
            for (const proj of row.projections) {
                expect(proj.rowRevision).toBe(2);
            }
            expect(projByField.get('projectId')!.typedEncodedValue).toBe('null');
            expect(projByField.get('categoryId')!.typedEncodedValue).toBe('"cat-keep"');
            expect(projByField.get('status')!.typedEncodedValue).toBe(i % 2 === 0 ? '"open"' : '"closed"');
            expect(projByField.get('id')!.typedEncodedValue).toBe(JSON.stringify(rowId));
        }

        const untouchedRow = taskByRowId.get('task-keep-0')!;
        expect(untouchedRow.revision).toBe(1);
        expect(untouchedRow.projections.every((p) => p.rowRevision === 1)).toBe(true);
        expect(untouchedRow.projections.find((p) => p.fieldId === 'projectId')!.typedEncodedValue).toBe('"proj-keep"');

        // Verify index states & index entries updated for all 4 nullified tasks
        const taskIndexStates = await db.pluginCollectionIndexState.findMany({
            where: { accountId, pluginId, collectionId: 'tasks' },
        });
        const byProjectState = taskIndexStates.find((s) => s.indexId === 'by-project')!;
        const byStatusState = taskIndexStates.find((s) => s.indexId === 'by-status')!;
        expect(byProjectState.indexedThroughRevision).toBe(2);
        expect(byStatusState.indexedThroughRevision).toBe(2);

        const affectedEntries = await db.pluginCollectionIndexEntry.findMany({
            where: {
                indexStateId: { in: [byProjectState.id, byStatusState.id] },
                rowId: { in: ['task-del-0', 'task-del-1', 'task-del-2', 'task-del-3'] },
            },
        });
        expect(affectedEntries).toHaveLength(8);
        for (let i = 0; i < 4; i += 1) {
            const rowId = `task-del-${i}`;
            const projEntry = affectedEntries.find((e) => e.indexStateId === byProjectState.id && e.rowId === rowId)!;
            const statusEntry = affectedEntries.find((e) => e.indexStateId === byStatusState.id && e.rowId === rowId)!;
            expect(projEntry.rowRevision).toBe(2);
            expect(Buffer.from(projEntry.encodedSortKey)).toEqual(Buffer.from(encodePluginCollectionIndexSortKeyV1({
                fields: [{ kind: 'string', value: null, direction: 'asc' }],
                rowId,
            })));
            expect(statusEntry.rowRevision).toBe(2);
            expect(Buffer.from(statusEntry.encodedSortKey)).toEqual(Buffer.from(encodePluginCollectionIndexSortKeyV1({
                fields: [{ kind: 'string', value: i % 2 === 0 ? 'open' : 'closed', direction: 'asc' }],
                rowId,
            })));
        }

        // Verify relation edges removed for project and retained at revision 2 for category
        const affectedRowDbIds = Array.from({ length: 4 }, (_, i) => taskByRowId.get(`task-del-${i}`)!.id);
        const activeAffectedEdges = await db.pluginCollectionRelation.findMany({
            where: { sourceRowDbId: { in: affectedRowDbIds }, deletedAt: null },
            orderBy: [{ sourceRowId: 'asc' }, { relationId: 'asc' }],
        });
        expect(activeAffectedEdges).toHaveLength(4);
        expect(activeAffectedEdges.map((edge) => ({
            sourceRowId: edge.sourceRowId,
            relationId: edge.relationId,
            targetRowId: edge.targetRowId,
            sourceRevision: edge.sourceRevision,
        }))).toEqual(Array.from({ length: 4 }, (_, i) => ({
            sourceRowId: `task-del-${i}`,
            relationId: 'category',
            targetRowId: 'cat-keep',
            sourceRevision: 2,
        })));

        // Verify quota accounting matches exact stored encoded bytes after cascade
        const tasksUsageAfter = await db.pluginCollectionUsage.findUniqueOrThrow({
            where: { accountId_pluginId_collectionId: { accountId, pluginId, collectionId: 'tasks' } },
        });
        const expectedTasksBytes = await computeLiveCollectionEncodedBytes(accountId, pluginId, 'tasks');
        expect(tasksUsageAfter.rows).toBe(6n);
        expect(tasksUsageAfter.encodedBytes).toBe(expectedTasksBytes);
        expect(tasksUsageBefore.encodedBytes - tasksUsageAfter.encodedBytes).toBeGreaterThan(0n);
        expect(tasksUsageBefore.encodedBytes - tasksUsageAfter.encodedBytes).toBe(32n);

        const projectsUsageAfter = await db.pluginCollectionUsage.findUniqueOrThrow({
            where: { accountId_pluginId_collectionId: { accountId, pluginId, collectionId: 'projects' } },
        });
        expect(projectsUsageAfter.rows).toBe(2n);
        expect(projectsUsageAfter.encodedBytes).toBe(await computeLiveCollectionEncodedBytes(accountId, pluginId, 'projects'));

        // 2. Single-row cascade fast path (N=1) parity
        expect((await mutate('projects', [{
            kind: 'delete',
            rowId: 'proj-single',
            expectedRevision: 1,
        }])).status).toBe('updated');
        const singleTask = await db.pluginCollectionRow.findFirstOrThrow({
            where: { accountId, pluginId, collectionId: 'tasks', rowId: 'task-single-0' },
            include: { projections: true },
        });
        expect(singleTask.revision).toBe(2);
        expect(singleTask.projections.every((p) => p.rowRevision === 2)).toBe(true);
        expect(singleTask.projections.find((p) => p.fieldId === 'projectId')!.typedEncodedValue).toBe('null');
        expect(singleTask.projections.find((p) => p.fieldId === 'categoryId')!.typedEncodedValue).toBe('"cat-keep"');
        const tasksUsageAfterSingle = await db.pluginCollectionUsage.findUniqueOrThrow({
            where: { accountId_pluginId_collectionId: { accountId, pluginId, collectionId: 'tasks' } },
        });
        expect(tasksUsageAfterSingle.encodedBytes).toBe(await computeLiveCollectionEncodedBytes(accountId, pluginId, 'tasks'));
    });

    it('batches multi-collection incoming nullify cascade across tasks and notes in O(C) with full parity', async () => {
        const { accountId, pluginId, mutate } = await seedRelationalCollections();

        expect((await mutate('projects', [{
            kind: 'put',
            rowId: 'proj-shared',
            expectedRevision: 'absent',
            expectedAbsenceEpoch: 0,
            content: { t: 'plain', v: { body: 'Shared target project' } },
            projection: { id: 'proj-shared', title: 'Shared' },
        }])).status).toBe('updated');
        expect((await mutate('categories', [{
            kind: 'put',
            rowId: 'cat-shared',
            expectedRevision: 'absent',
            expectedAbsenceEpoch: 0,
            content: { t: 'plain', v: { body: 'Shared category' } },
            projection: { id: 'cat-shared', name: 'SharedCat' },
        }])).status).toBe('updated');

        const taskOps: PluginCollectionMutationOperationV1[] = Array.from({ length: 5 }, (_, i) => ({
            kind: 'put' as const,
            rowId: `mc-task-${i}`,
            expectedRevision: 'absent' as const,
            expectedAbsenceEpoch: 0,
            content: { t: 'plain' as const, v: { body: `MC task ${i}` } },
            projection: {
                id: `mc-task-${i}`,
                status: 'open',
                projectId: 'proj-shared',
                categoryId: 'cat-shared',
            },
        }));
        const noteOps: PluginCollectionMutationOperationV1[] = Array.from({ length: 5 }, (_, i) => ({
            kind: 'put' as const,
            rowId: `mc-note-${i}`,
            expectedRevision: 'absent' as const,
            expectedAbsenceEpoch: 0,
            content: { t: 'plain' as const, v: { body: `MC note ${i}` } },
            projection: {
                id: `mc-note-${i}`,
                tag: `tag-${i}`,
                linkedProjectId: 'proj-shared',
            },
        }));
        expect((await mutate('tasks', taskOps)).status).toBe('updated');
        expect((await mutate('notes', noteOps)).status).toBe('updated');

        const measured = await measureTxAndSqlTelemetry('multi-collection-cascade-10', () => mutate('projects', [{
            kind: 'delete',
            rowId: 'proj-shared',
            expectedRevision: 1,
        }]));
        expect(measured.result.status).toBe('updated');
        expect(measured.maxConcurrentTxOps, JSON.stringify(measured.overlaps)).toBe(1);

        const rowUpd = countTableVerb(measured.summary, 'UPDATE', 'PluginCollectionRow');
        const projUpd = countTableVerb(measured.summary, 'UPDATE', 'PluginCollectionProjection');
        const idxDel = countTableVerb(measured.summary, 'DELETE', 'PluginCollectionIndexEntry');
        const idxIns = countTableVerb(measured.summary, 'INSERT', 'PluginCollectionIndexEntry');
        const relUpd = countTableVerb(measured.summary, 'UPDATE', 'PluginCollectionRelation');
        const idxStateSel = countTableVerb(measured.summary, 'SELECT', 'PluginCollectionIndexState');
        const diag = `multi-coll C=2 N=10 sql=${measured.summary.sqlCount} rowUpd=${rowUpd} projUpd=${projUpd} idxDel=${idxDel} idxIns=${idxIns} relUpd=${relUpd} idxStateSel=${idxStateSel}`;

        // 1 target delete + 1 cross-collection batched CASE update for all 10 rows
        expect(rowUpd, diag).toBeLessThanOrEqual(2);
        // 1 cross-collection rowRevision CASE update + 2 distinct nullified fields (projectId, linkedProjectId)
        expect(projUpd, diag).toBeLessThanOrEqual(3);
        // 1 target + 2 source collections (+ 1 quota index-usage transition read)
        expect(idxDel, diag).toBeLessThanOrEqual(3);
        expect(idxIns, diag).toBeLessThanOrEqual(2);
        expect(relUpd, diag).toBeLessThanOrEqual(3);
        expect(idxStateSel, diag).toBeLessThanOrEqual(4);

        // Verify all 5 tasks and all 5 notes updated with exact projections, indexes, relations, and quota
        const tasks = await db.pluginCollectionRow.findMany({
            where: { accountId, pluginId, collectionId: 'tasks' },
            include: { projections: true },
            orderBy: { rowId: 'asc' },
        });
        expect(tasks).toHaveLength(5);
        for (const task of tasks) {
            expect(task.revision).toBe(2);
            expect(task.projections.every((p) => p.rowRevision === 2)).toBe(true);
            expect(task.projections.find((p) => p.fieldId === 'projectId')!.typedEncodedValue).toBe('null');
            expect(task.projections.find((p) => p.fieldId === 'categoryId')!.typedEncodedValue).toBe('"cat-shared"');
        }

        const notes = await db.pluginCollectionRow.findMany({
            where: { accountId, pluginId, collectionId: 'notes' },
            include: { projections: true },
            orderBy: { rowId: 'asc' },
        });
        expect(notes).toHaveLength(5);
        for (let i = 0; i < 5; i += 1) {
            const note = notes[i]!;
            expect(note.revision).toBe(2);
            expect(note.projections.every((p) => p.rowRevision === 2)).toBe(true);
            expect(note.projections.find((p) => p.fieldId === 'linkedProjectId')!.typedEncodedValue).toBe('null');
            expect(note.projections.find((p) => p.fieldId === 'tag')!.typedEncodedValue).toBe(JSON.stringify(`tag-${i}`));
        }

        const activeNoteEdges = await db.pluginCollectionRelation.findMany({
            where: { accountId, sourcePluginId: pluginId, sourceCollectionId: 'notes', deletedAt: null },
        });
        expect(activeNoteEdges).toHaveLength(0);

        const activeTaskEdges = await db.pluginCollectionRelation.findMany({
            where: { accountId, sourcePluginId: pluginId, sourceCollectionId: 'tasks', deletedAt: null },
        });
        expect(activeTaskEdges).toHaveLength(5);
        expect(activeTaskEdges.every((e) => e.relationId === 'category' && e.targetRowId === 'cat-shared' && e.sourceRevision === 2)).toBe(true);

        const noteIndexState = await db.pluginCollectionIndexState.findFirstOrThrow({
            where: { accountId, pluginId, collectionId: 'notes', indexId: 'by-linked-project' },
        });
        expect(noteIndexState.indexedThroughRevision).toBe(2);
        const noteIndexEntries = await db.pluginCollectionIndexEntry.findMany({
            where: { indexStateId: noteIndexState.id },
            orderBy: { rowId: 'asc' },
        });
        expect(noteIndexEntries).toHaveLength(5);
        expect(noteIndexEntries.every((e) => e.rowRevision === 2)).toBe(true);
        for (const entry of noteIndexEntries) {
            expect(Buffer.from(entry.encodedSortKey)).toEqual(Buffer.from(encodePluginCollectionIndexSortKeyV1({
                fields: [{ kind: 'string', value: null, direction: 'asc' }],
                rowId: entry.rowId,
            })));
        }

        let expectedAccountBytes = await computeLiveCollectionEncodedBytes(accountId, pluginId, 'categories');
        for (const collectionId of ['projects', 'tasks', 'notes'] as const) {
            const usage = await db.pluginCollectionUsage.findUniqueOrThrow({
                where: { accountId_pluginId_collectionId: { accountId, pluginId, collectionId } },
            });
            const expectedRows = collectionId === 'projects' ? 0n : 5n;
            const expectedBytes = await computeLiveCollectionEncodedBytes(accountId, pluginId, collectionId);
            expectedAccountBytes += expectedBytes;
            expect(usage.rows).toBe(expectedRows);
            expect(usage.encodedBytes).toBe(expectedBytes);
        }
        const accountUsage = await db.account.findUniqueOrThrow({
            where: { id: accountId },
            select: { pluginCollectionRows: true, pluginCollectionEncodedBytes: true },
        });
        expect(accountUsage.pluginCollectionRows).toBe(11n);
        expect(accountUsage.pluginCollectionEncodedBytes).toBe(expectedAccountBytes);
    });
});
