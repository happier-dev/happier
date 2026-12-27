import { afterAll, beforeAll, describe, vi } from 'vitest';
import { db, initDbMysql, shutdownDbClient } from '@/storage/db';
import { initEncrypt } from '@/modules/encrypt';
import { discussionSenderMuteContract } from './discussionReadCosts.testkit';

describe.skipIf(process.env.HAPPIER_DB_PROVIDER !== 'mysql')('Discussion read demand (MySQL)', () => {
    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_MYSQL_DATABASE_URL || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_MYSQL_DATABASE_URL) {
            throw new Error('Run with the disposable MySQL DB-contract harness');
        }
        vi.stubEnv('HANDY_MASTER_SECRET', 'discussion-read-cost-disposable-fixture');
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        await initDbMysql();
        await db.$connect();
        await initEncrypt();
    });
    afterAll(async () => { await shutdownDbClient(); vi.unstubAllEnvs(); });
    discussionSenderMuteContract();
});
