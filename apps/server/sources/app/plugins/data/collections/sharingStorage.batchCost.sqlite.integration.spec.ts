import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import {
    endCollectionSharingInTx,
    publishCollectionSharingRowsChangedInTx,
} from './sharingStorage';

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe('Plugin collection sharing batch SQL cost contracts (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-plugin-sharing-batch-cost-',
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    }, 120_000);

    afterEach(async () => {
        await db.pluginCollectionKeyEnvelope.deleteMany();
        await db.pluginCollectionGrant.deleteMany();
        await db.pluginCollectionRow.deleteMany();
        await db.pluginCollectionContract.deleteMany();
        await db.accountChange.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    async function seedSharedCollectionRows(rowCount: number) {
        const owner = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
            select: { id: true },
        });
        const recipient = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
            select: { id: true },
        });
        const pluginId = `example.sharing.cost.${randomUUID()}`;
        const collectionId = 'items';
        const contractDigest = `digest-${randomUUID()}`;
        const contract = await db.pluginCollectionContract.create({
            data: {
                pluginId,
                collectionId,
                schemaVersion: 1,
                contractDigest,
                normalizedSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
                indexes: [],
                relations: [],
                privacyProjection: {},
            },
            select: { id: true },
        });

        const rowDbIds: string[] = [];
        const rowIds: string[] = [];
        for (let i = 0; i < rowCount; i += 1) {
            const rowId = `row-${String(i).padStart(3, '0')}`;
            const created = await db.pluginCollectionRow.create({
                data: {
                    accountId: owner.id,
                    pluginId,
                    collectionId,
                    rowId,
                    schemaVersion: 1,
                    revision: 1,
                    contractId: contract.id,
                    contractDigest,
                    contentEnvelope: { t: 'plain', v: { id: rowId } },
                },
                select: { id: true },
            });
            rowDbIds.push(created.id);
            rowIds.push(rowId);
        }

        await db.pluginCollectionGrant.createMany({
            data: rowDbIds.map((rowDbId) => ({
                rowDbId,
                principalKind: 'account',
                accountId: recipient.id,
                accessLevel: 'view',
                createdByAccountId: owner.id,
            })),
        });

        return { owner, recipient, pluginId, collectionId, rowDbIds, rowIds };
    }

    it('publishes 16 shared rows changed with O(1) PluginCollectionRow reads instead of N per-row findUnique reloads', async () => {
        const { owner, recipient, pluginId, collectionId, rowIds } = await seedSharedCollectionRows(16);

        const { summary } = await captureSqlTelemetry(() =>
            inTx((tx) =>
                publishCollectionSharingRowsChangedInTx(tx, {
                    accountId: owner.id,
                    pluginId,
                    collectionId,
                    rowIds,
                }),
            ),
        );

        const rowSelects = countTableVerb(summary!, 'SELECT', 'PluginCollectionRow');
        const grantSelects = countTableVerb(summary!, 'SELECT', 'PluginCollectionGrant');
        const diag = `publish rows=16 rowSel=${rowSelects} grantSel=${grantSelects} sql=${summary!.sqlCount}`;
        expect(rowSelects, diag).toBeLessThanOrEqual(2);
        expect(grantSelects, diag).toBeLessThanOrEqual(2);

        const recipientChanges = await db.accountChange.findMany({
            where: { accountId: recipient.id, kind: 'pluginDomain' },
            select: { entityId: true },
        });
        expect(recipientChanges.length).toBeGreaterThanOrEqual(1);
    });

    it('ends sharing for 16 shared rows with O(1) PluginCollectionRow reads and deletes all grants', async () => {
        const { recipient, rowDbIds } = await seedSharedCollectionRows(16);

        const { summary } = await captureSqlTelemetry(() =>
            inTx((tx) => endCollectionSharingInTx(tx, rowDbIds)),
        );

        const rowSelects = countTableVerb(summary!, 'SELECT', 'PluginCollectionRow');
        const grantSelects = countTableVerb(summary!, 'SELECT', 'PluginCollectionGrant');
        const diag = `end rows=16 rowSel=${rowSelects} grantSel=${grantSelects} sql=${summary!.sqlCount}`;
        expect(rowSelects, diag).toBeLessThanOrEqual(2);
        expect(grantSelects, diag).toBeLessThanOrEqual(2);

        const remainingGrants = await db.pluginCollectionGrant.count({
            where: { rowDbId: { in: rowDbIds } },
        });
        expect(remainingGrants).toBe(0);

        const recipientChanges = await db.accountChange.findMany({
            where: { accountId: recipient.id, kind: 'pluginDomain' },
            select: { entityId: true },
        });
        expect(recipientChanges.length).toBeGreaterThanOrEqual(1);
    });
});
