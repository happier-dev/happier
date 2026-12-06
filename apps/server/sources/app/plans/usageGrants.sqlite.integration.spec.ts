import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db } from '@/storage/db';
import { createDbMaintenanceClient, onDbClientQuery } from '@/storage/prisma';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { MAX_HOSTED_USAGE_BUCKET_UNITS } from './hostedUsageBucket';
import { readAccountQuotaSnapshotInTx } from './planQuotaSnapshot';
import { applyUsageGrantsInTx, USAGE_GRANT_BATCH_OWNER_CHUNK_SIZE } from './usageGrants';

describe('Bulk usage grants (SQLite integration)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-usage-grants-',
            initAuth: false, initEncrypt: false, initFiles: false });
    }, 120_000);

    afterAll(async () => { await harness.close(); });

    it('inserts a whole provider-bound chunk once and keeps batch retries idempotent', async () => {
        const accounts = await Promise.all(Array.from({ length: 2 }, () => db.account.create({
            data: { publicKey: `pk-${randomUUID()}` }, select: { id: true },
        })));
        const batch = await db.usageGrantBatch.create({ data: {
            meter: 'growth_crawl_pages', amount: 3, status: 'running',
        } });
        const client = await createDbMaintenanceClient('sqlite', undefined, {
            log: [{ emit: 'event', level: 'query' }],
        });
        const statements: string[] = [];
        onDbClientQuery(client, event => statements.push(event.query));
        await client.$connect();
        try {
            const input = { ownerKind: 'account' as const, ownerIds: accounts.map(account => account.id),
                meter: 'growth_crawl_pages' as const, amount: 3, batchId: batch.id,
                now: new Date('2026-12-15T00:00:00.000Z') };
            expect(input.ownerIds.length).toBeLessThanOrEqual(USAGE_GRANT_BATCH_OWNER_CHUNK_SIZE);
            await client.$transaction(tx => applyUsageGrantsInTx(tx, input));
            expect(statements.filter(query => /INSERT INTO "UsageGrant"/.test(query))).toHaveLength(1);
            await client.$transaction(tx => applyUsageGrantsInTx(tx, input));
            expect(await db.usageGrant.count({ where: { batchId: batch.id } })).toBe(2);
            expect(await db.usageGrant.findMany({ where: { batchId: batch.id }, select: {
                period: true, expiresAt: true, status: true,
            } })).toEqual(Array.from({ length: 2 }, () => ({ period: '2026-12',
                expiresAt: new Date('2027-01-01T00:00:00.000Z'), status: 'applied' })));
        } finally { await client.$disconnect(); }
    });

    it('shows the same maximum effective bucket limit as admission', async () => {
        const account = await db.account.create({ data: {
            publicKey: `pk-${randomUUID()}`, plan: 'pro', planSource: 'manual',
        }, select: { id: true } });
        const now = new Date('2026-12-15T00:00:00.000Z');
        await db.usageGrant.create({ data: {
            ownerKind: 'account', ownerId: account.id, accountId: account.id,
            meter: 'hosted_ingress_events', amount: MAX_HOSTED_USAGE_BUCKET_UNITS,
            period: '2026-12', expiresAt: new Date('2027-01-01T00:00:00.000Z'), status: 'applied',
        } });
        const snapshot = await inTx(tx => readAccountQuotaSnapshotInTx(tx, {
            accountId: account.id, env: { HAPPIER_PLANS__CONFIG: 'cloud' }, now,
        }));
        expect(snapshot?.meters.find(meter => meter.metric === 'hosted_ingress_events')).toMatchObject({
            limit: MAX_HOSTED_USAGE_BUCKET_UNITS,
        });
    });
});
