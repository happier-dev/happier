import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';

import { db } from '@/storage/db';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { createHostedGrowthStore } from './growthStore';

it('writes only changed Search Console dimensions while replacing the property snapshot', async () => {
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
        const dimension = (property: string, key: number, clicks = 4, syncedAt = 1) => ({
            kind: 'gscDimension' as const,
            id: JSON.stringify([property, 'query', String(key)]),
            value: { property, dimension: 'query', key: String(key), clicks, impressions: 100,
                ctr: clicks / 100, position: 5, windowStart: '2026-11-01', windowEnd: '2026-11-30', syncedAt },
        });
        const snapshot = Array.from({ length: 1_200 }, (_, index) => dimension(property, index));
        const otherRow = dimension(otherProperty, 0);
        await expect(store.writeGscSnapshot(site, 1, property, snapshot)).resolves.toEqual({ ok: true });
        await expect(store.writeGscSnapshot(site, 1, otherProperty, [otherRow])).resolves.toEqual({ ok: true });

        const readStoredRows = () => db.userKVStore.findMany({
            where: { accountId: owner.id, key: { contains: '/gscDimension/' } },
            select: { id: true, key: true, version: true },
        });
        const before = new Map((await readStoredRows()).map(row => [row.key, row]));
        expect(before.size).toBe(snapshot.length + 1);

        const amended = dimension(property, 0, 5, 2);
        const dropped = snapshot[1]!;
        const inserted = dimension(property, snapshot.length, 2, 2);
        const refreshed = [amended, inserted, ...snapshot.slice(2).map(row => ({
            ...row, value: { ...row.value, syncedAt: 2 },
        }))];
        const startedAt = performance.now();
        const correction = await captureSqlTelemetry(() => store.writeGscSnapshot(site, 1, property, refreshed));
        const elapsedMs = performance.now() - startedAt;
        expect(correction.result).toEqual({ ok: true });
        await expect(store.readSiteRow(site, amended.kind, amended.id)).resolves.toEqual(amended);
        await expect(store.readSiteRow(site, inserted.kind, inserted.id)).resolves.toEqual(inserted);
        await expect(store.readSiteRow(site, dropped.kind, dropped.id)).resolves.toBeNull();
        await expect(store.readSiteRow(site, otherRow.kind, otherRow.id)).resolves.toEqual(otherRow);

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
        await expect(store.writeGscSnapshot(site, 1, property, refreshed.map(row => ({
            ...row, value: { ...row.value, syncedAt: 3 },
        })))).resolves.toEqual({ ok: true });
        expect(await cursor()).toEqual(afterChange);
    } finally {
        await harness.close();
    }
});
