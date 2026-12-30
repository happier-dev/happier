import { createHash, randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { readPluginsFeatureEnv } from '@/app/features/catalog/readFeatureEnv';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';

import { materializePluginCollectionContractsFromManifestTx } from './contracts';
import {
    measurePluginCollectionStoredRowEncodedBytes,
    readPluginCollectionAccountActivationUsageInTx,
} from './quota';

describe('PluginCollection activation quota portable SQLite fallback control', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-coll-quota-fallback-sqlite-',
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    }, 600_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it('preserves portable SQLite census statements, keyset order, tenant isolation, and byte parity', async () => {
        const suffix = randomUUID().slice(0, 8);
        const pluginId = `example.quota.sqlite.${suffix}`;
        const manifest = {
            schemaVersion: 2,
            id: pluginId,
            version: '1.0.0',
            displayName: 'SQLite portable fallback control',
            engines: { happier: '^1.0.0' },
            runtime: { apiVersion: 1 },
            contributes: {
                accountCollections: ['tasks', 'notes', 'retired', 'foreign'].map((id) => ({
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

        await inTx((tx) => materializePluginCollectionContractsFromManifestTx({ tx, manifest }));
        const contracts = await db.pluginCollectionContract.findMany({ where: { pluginId } });
        const tasksContract = contracts.find((c) => c.collectionId === 'tasks')!;
        const notesContract = contracts.find((c) => c.collectionId === 'notes')!;
        const retiredContract = contracts.find((c) => c.collectionId === 'retired')!;
        const foreignContract = contracts.find((c) => c.collectionId === 'foreign')!;

        // Seed unrelated noise contracts so contract isolation is genuinely exercised.
        const noiseContracts: Prisma.PluginCollectionContractCreateManyInput[] = Array.from({ length: 50 }, (_, index) => ({
            id: randomUUID(),
            pluginId: `example.noise.sqlite.${suffix}.${index}`,
            collectionId: 'noise',
            schemaVersion: 1,
            contractDigest: createHash('sha256').update(`sqlite-noise-${suffix}-${index}`).digest('base64url'),
            normalizedSchema: {},
            indexes: [],
            relations: [],
            privacyProjection: {},
        }));
        await db.pluginCollectionContract.createMany({ data: noiseContracts });

        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const otherAccount = await db.account.create({ data: { encryptionMode: 'plain' } });
        const emptyAccount = await db.account.create({ data: { encryptionMode: 'plain' } });

        const tasksEnvelope = { t: 'plain', v: { id: 'task-1', text: 'portable-task' } } as const;
        const notesEnvelope = { t: 'plain', v: { id: 'note-1', text: 'portable-note-longer' } } as const;
        const foreignEnvelope = { t: 'plain', v: { id: 'foreign-1', text: 'other-tenant' } } as const;

        await db.pluginCollectionRow.createMany({
            data: [
                {
                    id: randomUUID(),
                    accountId: account.id,
                    pluginId,
                    collectionId: 'tasks',
                    rowId: 'task-1',
                    schemaVersion: 1,
                    revision: 1,
                    contractId: tasksContract.id,
                    contractDigest: tasksContract.contractDigest,
                    contentEnvelope: tasksEnvelope,
                    deletedAt: null,
                },
                {
                    id: randomUUID(),
                    accountId: account.id,
                    pluginId,
                    collectionId: 'notes',
                    rowId: 'note-1',
                    schemaVersion: 1,
                    revision: 1,
                    contractId: notesContract.id,
                    contractDigest: notesContract.contractDigest,
                    contentEnvelope: notesEnvelope,
                    deletedAt: null,
                },
                {
                    id: randomUUID(),
                    accountId: account.id,
                    pluginId,
                    collectionId: 'retired',
                    rowId: 'retired-1',
                    schemaVersion: 1,
                    revision: 1,
                    contractId: retiredContract.id,
                    contractDigest: retiredContract.contractDigest,
                    contentEnvelope: { t: 'plain', v: { id: 'retired-1', text: 'deleted' } },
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

        const deployment = readPluginsFeatureEnv(process.env).collectionLimits;
        const expectedTaskBytes = measurePluginCollectionStoredRowEncodedBytes({
            rowId: 'task-1',
            contentEnvelope: tasksEnvelope,
            projections: [],
        });
        const expectedNoteBytes = measurePluginCollectionStoredRowEncodedBytes({
            rowId: 'note-1',
            contentEnvelope: notesEnvelope,
            projections: [],
        });
        const expectedForeignBytes = measurePluginCollectionStoredRowEncodedBytes({
            rowId: 'foreign-1',
            contentEnvelope: foreignEnvelope,
            projections: [],
        });

        const observed: Array<{ model?: string; action: string; args: unknown }> = [];
        const stop = observeSqliteRequests({
            before: (req) => {
                observed.push({ model: req.model, action: req.action, args: req.args });
            },
        });
        try {
            // 1. Empty account issues zero contract reads.
            observed.length = 0;
            const emptyUsage = await inTx((tx) => readPluginCollectionAccountActivationUsageInTx({
                tx,
                accountId: emptyAccount.id,
                deployment,
            }));
            expect(emptyUsage.rows).toBe(0);
            expect(emptyUsage.encodedBytes).toBe(0);
            expect(emptyUsage.contracts.size).toBe(0);
            expect(observed.filter((r) => r.model === 'PluginCollectionContract')).toEqual([]);
            expect(observed.filter((r) => r.model === 'PluginCollectionRow').length).toBe(1);

            // 2. Populated account preserves keyset order, bounded statements, exact bytes, and tenant/deleted isolation.
            observed.length = 0;
            const usage = await inTx((tx) => readPluginCollectionAccountActivationUsageInTx({
                tx,
                accountId: account.id,
                deployment,
            }));
            expect(usage.rows).toBe(2);
            expect(usage.encodedBytes).toBe(expectedTaskBytes + expectedNoteBytes);
            expect(usage.collections.get(`${pluginId}\u0000tasks`)).toEqual({
                rows: 1,
                encodedBytes: expectedTaskBytes,
            });
            expect(usage.collections.get(`${pluginId}\u0000notes`)).toEqual({
                rows: 1,
                encodedBytes: expectedNoteBytes,
            });
            expect(usage.maximumRowEncodedBytesByContractId).toEqual(new Map([
                [tasksContract.id, expectedTaskBytes],
                [notesContract.id, expectedNoteBytes],
            ]));
            expect([...usage.contracts.keys()].sort()).toEqual([tasksContract.id, notesContract.id].sort());
            expect(usage.contracts.has(retiredContract.id)).toBe(false);
            expect(usage.contracts.has(foreignContract.id)).toBe(false);

            const rowReads = observed.filter((r) => r.model === 'PluginCollectionRow' && r.action === 'findMany');
            const contractReads = observed.filter((r) => r.model === 'PluginCollectionContract' && r.action === 'findMany');
            expect(rowReads.length).toBe(1);
            expect(contractReads.length).toBe(1);
            expect((rowReads[0]!.args as { orderBy?: unknown }).orderBy).toEqual([
                { accountId: 'asc' },
                { deletedAt: 'asc' },
                { id: 'asc' },
            ]);

            // 3. Foreign tenant isolation control.
            observed.length = 0;
            const foreignUsage = await inTx((tx) => readPluginCollectionAccountActivationUsageInTx({
                tx,
                accountId: otherAccount.id,
                deployment,
            }));
            expect(foreignUsage.rows).toBe(1);
            expect(foreignUsage.encodedBytes).toBe(expectedForeignBytes);
            expect([...foreignUsage.contracts.keys()]).toEqual([foreignContract.id]);
        } finally {
            stop();
        }
    });
});
