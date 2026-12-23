import { afterAll, beforeAll, describe } from 'vitest';
import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { defineResourceUsagePerformanceContract } from './resourceUsage.performance.testkit';
import { recordDriverStatements, type DriverStatementEvent } from '@/testkit/driverStatements';

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')('Team usage page cost (PostgreSQL)', () => {
    const queries: DriverStatementEvent[] = [];
    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error('Run with the disposable PostgreSQL DB-contract harness');
        }
        initDbPostgres({ onDriverStatement: recordDriverStatements(event => queries.push(event)) });
        await db.$connect();
    });
    afterAll(shutdownDbClient);
    defineResourceUsagePerformanceContract({ provider: 'postgres', queries });
});
