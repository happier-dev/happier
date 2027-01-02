import { Client } from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { initDbPostgres, shutdownDbClient } from '@/storage/db';
import { assertAllowedActionsReadContract } from './allowedActionsRead.contract';

beforeAll(async () => {
    if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
        || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
        throw new Error('Run with the disposable PostgreSQL DB-contract harness');
    }
    vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
    vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
    vi.stubEnv('HANDY_MASTER_SECRET', 'allowed-action-postgres-contract-only');
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    try {
        await client.connect();
        // Exercise the query against a column explicitly using a non-C collation.
        const result = await client.query<{ collname: string }>(
            `SELECT collname FROM pg_collation WHERE collprovider = 'i' AND collname = 'und-x-icu'`,
        );
        expect(result.rows).toHaveLength(1);
        await client.query(`ALTER TABLE "SessionMessage" ALTER COLUMN "localId" TYPE TEXT COLLATE "und-x-icu"`);
    } finally { await client.end(); }
    initDbPostgres();
    const { auth } = await import('@/app/auth/auth');
    await auth.init();
});
afterAll(async () => {
    await shutdownDbClient();
    vi.unstubAllEnvs();
});

it('reads the merged page and measures the long Session under a non-C collation', async () => {
    await assertAllowedActionsReadContract('postgres (und-x-icu)');
}, 60_000);
