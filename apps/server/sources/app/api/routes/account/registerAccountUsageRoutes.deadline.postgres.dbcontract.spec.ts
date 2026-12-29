import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { UsageAnalyticsQueryBatchResponseSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { db, getDbProviderFromEnv, initDbPostgres } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { withAuthenticatedTestApp } from '../../testkit/sqliteFastify';
import { registerAccountUsageRoutes } from './registerAccountUsageRoutes';

const query = { granularity: 'day' };
const payload = { queries: [query], contributionQueries: [query] };
const ordinaryTimeoutMs = 1_000;

async function withCountedTableLock(run: () => Promise<void>): Promise<void> {
    const locked = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const holder = db.$transaction(async tx => {
        await tx.$executeRawUnsafe('LOCK TABLE "UsageCounted" IN ACCESS EXCLUSIVE MODE');
        locked.resolve();
        await release.promise;
    }, { timeout: 15_000 });
    try {
        await Promise.race([locked.promise, holder]);
        await run();
    } finally {
        release.resolve();
        await holder;
    }
}

async function blockedCountedReads(): Promise<number[]> {
    const locks = await db.$queryRaw<Array<{ pid: number }>>`
        SELECT DISTINCT activity.pid FROM pg_stat_activity AS activity
        JOIN pg_locks AS locks ON locks.pid = activity.pid
        WHERE activity.datname = current_database() AND locks.granted = false
            AND locks.relation = '"UsageCounted"'::regclass
    `;
    return locks.map(({ pid }) => pid);
}

function request(address: string, accountId: string, signal: AbortSignal, accept: string) {
    return fetch(address + '/v2/usage/query-batch', { method: 'POST', signal, body: JSON.stringify(payload),
        headers: { 'content-type': 'application/json', 'x-test-user-id': accountId, accept } });
}

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')('counted Usage batch deadline', () => {
    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error('Use the disposable PostgreSQL DB-contract harness');
        }
        initDbPostgres();
        await db.$connect();
    });
    afterAll(async () => db.$disconnect());

    it('can finish after the ordinary transaction timeout without changing that timeout', async () => {
        vi.stubEnv('HAPPIER_DB_TX_TIMEOUT_MS', String(ordinaryTimeoutMs));
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const client = new AbortController();
        try {
            await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
                const address = await app.listen({ host: '127.0.0.1', port: 0 });
                const pending = Promise.withResolvers<Response>();
                void pending.promise.catch(() => {});
                await withCountedTableLock(async () => {
                    void request(address, account.id, client.signal, 'application/json').then(pending.resolve, pending.reject);
                    await expect.poll(blockedCountedReads, { timeout: 2_500 }).toHaveLength(1);
                    await expect(inReadSnapshot(tx => tx.$queryRaw`SELECT count(*) FROM "UsageCounted"`))
                        .rejects.toMatchObject({ name: 'TransactionDeadlineExceededError' });
                });
                const response = await pending.promise;
                expect(response.status).toBe(200);
                expect(UsageAnalyticsQueryBatchResponseSchema.parse(await response.json()).results)
                    .toMatchObject([{ value: { totals: { eventCount: 0 } } }]);
            });
        } finally {
            client.abort();
            vi.unstubAllEnvs();
            await db.account.delete({ where: { id: account.id } });
        }
    }, 16_000);

    it.each(['application/json', 'application/x-ndjson'])('stops an active PostgreSQL read when a %s client disconnects', async accept => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const client = new AbortController();
        try {
            await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
                const address = await app.listen({ host: '127.0.0.1', port: 0 });
                await withCountedTableLock(async () => {
                    const pending = request(address, account.id, client.signal, accept);
                    void pending.catch(() => {});
                    try {
                        await expect.poll(blockedCountedReads, { timeout: 2_500 }).toHaveLength(1);
                        client.abort();
                        await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
                        // Read must disappear while PostgreSQL is still holding the lock.
                        await expect.poll(blockedCountedReads, { timeout: 2_500 }).toEqual([]);
                    } finally {
                        client.abort();
                        await pending.catch(() => {});
                    }
                });
            });
        } finally {
            client.abort();
            await db.account.delete({ where: { id: account.id } });
        }
    }, 16_000);
});
