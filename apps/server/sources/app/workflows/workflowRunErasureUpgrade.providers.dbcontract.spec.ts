import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe } from 'vitest';
import { db, initDbMysql, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { DETACHMENT_MIGRATION, describeErasedRequesterReceipts, finishRunsAndEraseRequester, seedBeforeUpgrade } from './workflowRunErasureUpgrade.testkit';

const provider = process.env.HAPPIER_DB_PROVIDER;

/** The disposable database starts migrated, so return this one table to its previous shape first. */
const PREVIOUS_SHAPE = provider === 'mysql' ? [
    'ALTER TABLE `AutomationRun` DROP FOREIGN KEY `AutomationRun_linkedAccountId_fkey`',
    'ALTER TABLE `AutomationRun` DROP COLUMN `linkedAccountId`, DROP COLUMN `detachedOwnerCurrentness`',
    'ALTER TABLE `AutomationRun` ADD CONSTRAINT `AutomationRun_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE',
] : [
    'ALTER TABLE "AutomationRun" DROP COLUMN "linkedAccountId", DROP COLUMN "detachedOwnerCurrentness"',
    'ALTER TABLE "AutomationRun" ADD CONSTRAINT "AutomationRun_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE',
];

describe.skipIf(provider !== 'postgres' && provider !== 'mysql')('Workflow receipts across the detachment upgrade and Account erasure (database server)', () => {
    let outcome: Awaited<ReturnType<typeof finishRunsAndEraseRequester>>;
    beforeAll(async () => {
        const url = provider === 'mysql' ? process.env.HAPPIER_TEST_MYSQL_DATABASE_URL : process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
        if (!url || process.env.DATABASE_URL !== url) throw new Error('Use the disposable database contract harness');
        process.env.HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY = 'optional';
        process.env.HAPPIER_SERVER_IDENTITY_ID = `srv_${'e'.repeat(32)}`;
        if (provider === 'mysql') await initDbMysql();
        else initDbPostgres();
        await db.$connect();
        const migration = await readFile(join(process.cwd(), 'prisma', ...(provider === 'mysql' ? ['mysql'] : []), 'migrations', DETACHMENT_MIGRATION, 'migration.sql'), 'utf8');
        const apply = async (statements: readonly string[]) => { for (const statement of statements) await db.$executeRawUnsafe(statement); };
        await apply(PREVIOUS_SHAPE);
        const before = await seedBeforeUpgrade();
        await apply(migration.replace(/^--.*$/gm, '').split(';').map(statement => statement.trim()).filter(Boolean));
        outcome = await finishRunsAndEraseRequester(before);
    }, 240_000);
    afterAll(async () => { await shutdownDbClient(); });

    describeErasedRequesterReceipts(() => outcome);
});
