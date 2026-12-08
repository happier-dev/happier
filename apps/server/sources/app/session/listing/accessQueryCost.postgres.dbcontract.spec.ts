import { afterAll, beforeAll, describe, it } from 'vitest';
import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { verifySessionAccessQueryCost } from './accessQueryCost.test-support';

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')('Session list and attention work at scale (PostgreSQL)', () => {
    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error('Use the disposable PostgreSQL DB-contract harness');
        }
        initDbPostgres();
        await db.$connect();
    });
    afterAll(async () => { await shutdownDbClient(); });
    it('bounds access and attention query work on populated history', () => verifySessionAccessQueryCost('postgres'), 120_000);
});
