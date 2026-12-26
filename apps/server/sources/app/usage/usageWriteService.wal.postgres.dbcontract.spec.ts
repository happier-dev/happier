// Server performance maintainers run this file with HAPPIER_MEASURE_USAGE_WAL=1 using the disposable PostgreSQL DB contract runner.
import { randomUUID } from 'node:crypto';
import { USAGE_NATIVE_EVENT_INGEST_BATCH_PATH } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { afterAll, expect, it } from 'vitest';
import { registerAccountUsageRoutes } from '@/app/api/routes/account/registerAccountUsageRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import type { Tx } from '@/storage/inTx';

type StorageSample = {
    walBytes: number;
    walRecords: number;
    walFullPageImages: number;
    walStatsReset: string | null;
    heapBytes: number;
    indexBytes: number;
    toastBytes: number;
    totalBytes: number;
};

async function readStorageSample(): Promise<StorageSample> {
    const [sample] = await db.$queryRaw<StorageSample[]>`
        SELECT wal_bytes::float8 AS "walBytes",
            wal_records::float8 AS "walRecords",
            wal_fpi::float8 AS "walFullPageImages",
            stats_reset::text AS "walStatsReset",
            pg_relation_size(oid)::float8 AS "heapBytes",
            pg_indexes_size(oid)::float8 AS "indexBytes",
            COALESCE(pg_total_relation_size(NULLIF(reltoastrelid, 0)), 0)::float8 AS "toastBytes",
            pg_total_relation_size(oid)::float8 AS "totalBytes"
        FROM pg_stat_wal CROSS JOIN pg_class
        WHERE oid = '"UsageEvent"'::regclass
    `;
    if (!sample) throw new Error('UsageEvent storage sample missing');
    return sample;
}

afterAll(shutdownDbClient);

// pg_stat_wal is cluster-wide. Select only this file in a dedicated Docker harness run.
it.skipIf(process.env.HAPPIER_MEASURE_USAGE_WAL !== '1')('measures PostgreSQL WAL and UsageEvent growth from native ingestion batches', async () => {
    if (process.env.HAPPIER_DB_PROVIDER !== 'postgres'
        || !process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID
        || !process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
        || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
        throw new Error('Requires the disposable PostgreSQL Docker DB-contract harness');
    }

    initDbPostgres();
    const transaction = db.$transaction;
    db.$transaction = new Proxy(transaction, {
        apply(target, receiver, [run, options]) {
            return Reflect.apply(target, receiver, [async (tx: Tx) => {
                const result: unknown = await run(tx);
                // Flush pending counters on the backend that generated WAL when it goes idle after commit.
                await tx.$queryRaw`SELECT 1 FROM pg_stat_force_next_flush()`;
                return result;
            }, options]);
        },
    });
    try {
        const { accountId, machineId } = await db.$transaction(async tx => {
            const account = await tx.account.create({ data: { encryptionMode: 'plain' } });
            const machine = await tx.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: '{}' } });
            return { accountId: account.id, machineId: machine.id };
        });
        const subject = {
            kind: 'native', machineId, agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
            sourceRootKey: randomUUID(), nativeSessionKey: randomUUID(),
        };
        const batchCount = 8;
        const batchSize = 64;
        const eventCount = batchCount * batchSize;
        const observedAt = Date.now() - eventCount;
        const events = Array.from({ length: eventCount }, (_, index) => ({
            subject, observedAt: observedAt + index, agentId: 'codex', source: 'codex-native',
            scope: 'turn_delta', isCumulative: false, externalKey: `wal-probe-${index}`,
            tokens: { input: 800, output: 200, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1_000 },
            cost: { reportedUsd: 0, estimatedUsd: 0.01, currency: 'USD' },
            accounting: { status: 'available', asOfMs: observedAt + index },
        }));

        await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
            const where = { accountId, machineId };
            expect(await db.usageEvent.count({ where })).toBe(0);
            const idle = await readStorageSample();
            const before = await readStorageSample();
            for (let offset = 0; offset < eventCount; offset += batchSize) {
                const response = await app.inject({
                    method: 'POST', url: USAGE_NATIVE_EVENT_INGEST_BATCH_PATH,
                    headers: { 'x-test-user-id': accountId }, payload: { events: events.slice(offset, offset + batchSize) },
                });
                expect(response.statusCode).toBe(200);
                expect(response.json()).toEqual({ acknowledgedCount: batchSize });
            }
            const after = await readStorageSample();
            expect(await db.usageEvent.count({ where })).toBe(eventCount);
            expect(after.walStatsReset).toBe(before.walStatsReset);

            const delta = {
                walBytes: after.walBytes - before.walBytes,
                walRecords: after.walRecords - before.walRecords,
                walFullPageImages: after.walFullPageImages - before.walFullPageImages,
                heapBytes: after.heapBytes - before.heapBytes,
                indexBytes: after.indexBytes - before.indexBytes,
                toastBytes: after.toastBytes - before.toastBytes,
                totalBytes: after.totalBytes - before.totalBytes,
            };
            expect(delta.walBytes).toBeGreaterThan(0);
            expect(delta.walRecords).toBeGreaterThan(0);
            expect(delta.heapBytes).toBeGreaterThan(0);
            console.info('[usage-native-wal]', JSON.stringify({
                eventCount, batchSize, batchCount, before, after, delta,
                idleWalBytes: before.walBytes - idle.walBytes,
                idleWalRecords: before.walRecords - idle.walRecords,
                walBytesPerEvent: delta.walBytes / eventCount,
                walBytesPerBatch: delta.walBytes / batchCount,
            }));
        });
    } finally {
        db.$transaction = transaction;
    }
});
