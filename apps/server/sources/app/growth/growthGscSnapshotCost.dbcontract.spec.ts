import { randomUUID } from 'node:crypto';
import { growthGscDimensionRowId, growthGscDimensionRowPrefix } from '@happier-dev/protocol/growth/gscRowsV1';
import { expect, it } from 'vitest';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { createHostedGrowthStore } from './growthStore';

it('writes only changed Search Console dimensions while correcting one observation', async () => {
    const harness = await createDatabaseIntegrationHarness({
        tempDirPrefix: 'growth-gsc-snapshot-cost-',
        initAuth: false,
        initEncrypt: true,
        env: { HAPPIER_SQL_TELEMETRY: '1' },
    });
    try {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const store = createHostedGrowthStore(owner.id);
        const site = randomUUID();
        const property = 'sc-domain:example.com';
        const otherProperty = 'sc-domain:example.org';
        await expect(store.createPlacement(site, { kind: 'cloud' })).resolves.toMatchObject({ ok: true, revision: 1 });
        const window = { windowStart: '2026-11-01', windowEnd: '2026-11-28' };
        // The undated legacy identity fits MySQL for this term. Adding clear-text dates to it does not.
        const longTerm = 'x'.repeat(190);
        const dimension = (key: number, clicks = 4) => ({ dimension: 'query' as const, key: key === 0 ? longTerm : String(key), clicks,
            impressions: 100, ctr: clicks / 100, position: 5 });
        const snapshot = Array.from({ length: 1_200 }, (_, index) => dimension(index));
        const otherRow = dimension(0);
        const write = (property: string, dimensions: readonly ReturnType<typeof dimension>[], syncedAt = 1) =>
            inTx(tx => store.writeGscSnapshotInTx(tx, site, 1, { property, window, latestFinalDate: window.windowEnd, syncedAt, daily: [], dimensions }));
        await expect(write(property, snapshot)).resolves.toEqual({ ok: true });
        await expect(write(otherProperty, [otherRow])).resolves.toEqual({ ok: true });

        const readStoredRows = () => db.userKVStore.findMany({
            where: { accountId: owner.id, key: { contains: '/gscDimension/' } },
            select: { id: true, key: true, version: true },
        });
        const before = new Map((await readStoredRows()).map(row => [row.key, row]));
        expect(before.size).toBe(snapshot.length + 1);

        const amended = dimension(0, 5);
        const dropped = snapshot[1]!;
        const inserted = dimension(snapshot.length, 2);
        const refreshed = [amended, inserted, ...snapshot.slice(2)];
        const startedAt = performance.now();
        const correction = await captureSqlTelemetry(() => write(property, refreshed, 2));
        const elapsedMs = performance.now() - startedAt;
        expect(correction.result).toEqual({ ok: true });
        const read = (scope: string, row: ReturnType<typeof dimension>) =>
            store.readSiteRow(site, 'gscDimension', growthGscDimensionRowId(growthGscDimensionRowPrefix(scope, row.dimension, window), row.key));
        await expect(read(property, amended)).resolves.toMatchObject({ value: { ...amended, key: longTerm, syncedAt: 2 } });
        await expect(read(property, inserted)).resolves.toMatchObject({ value: { ...inserted, syncedAt: 2 } });
        await expect(read(property, dropped)).resolves.toBeNull();
        await expect(read(otherProperty, otherRow)).resolves.toMatchObject({ value: { ...otherRow, syncedAt: 1 } });

        const after = await readStoredRows();
        expect(after).toHaveLength(before.size);
        const rowsWritten = after.filter(row => {
            const previous = before.get(row.key);
            return !previous || previous.id !== row.id || previous.version !== row.version;
        });
        console.info('Search Console snapshot correction', {
            rowsWritten: rowsWritten.length,
            sqlStatements: correction.summary?.sqlCount,
            elapsedMs: Math.round(elapsedMs),
        });
        expect(rowsWritten.length).toBe(2);

        // A provider timestamp alone does not publish an Account change or rewrite storage.
        const cursor = () => db.accountChange.findFirstOrThrow({
            where: { accountId: owner.id }, orderBy: { cursor: 'desc' }, select: { cursor: true },
        });
        const afterChange = await cursor();
        await expect(write(property, refreshed, 3)).resolves.toEqual({ ok: true });
        expect(await cursor()).toEqual(afterChange);
    } finally {
        await harness.close();
    }
});
