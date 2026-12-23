import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe } from 'vitest';
import { openPgliteMigrationSession, type PgliteMigrationSession } from '../../../scripts/pgliteMigrationSession';
import { applyPostgresMigrations } from '../../../scripts/prismaMigrations';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { applyEnvValues, restoreEnv, snapshotEnv } from '@/testkit/env';
import { copyMigrationsBeforeDetachment, describeErasedRequesterReceipts, finishRunsAndEraseRequester, seedBeforeUpgrade } from './workflowRunErasureUpgrade.testkit';

describe('Workflow receipts across the detachment upgrade and Account erasure (PostgreSQL engine)', () => {
    const originalEnv = snapshotEnv();
    let root: string | undefined;
    let session: PgliteMigrationSession | undefined;
    let migrations: Awaited<ReturnType<typeof copyMigrationsBeforeDetachment>> | undefined;
    let outcome: Awaited<ReturnType<typeof finishRunsAndEraseRequester>>;

    beforeAll(async () => {
        migrations = await copyMigrationsBeforeDetachment('postgres');
        root = await mkdtemp(join(tmpdir(), 'happier-receipt-upgrade-pg-'));
        const databaseDir = join(root, 'pglite');
        const migrate = async (migrationsDir: string) => {
            const database = new PGlite(databaseDir);
            try {
                await database.waitReady;
                await applyPostgresMigrations({ db: database, migrationsDir });
            } finally { await database.close(); }
        };
        const connect = async () => {
            session = await openPgliteMigrationSession(process.env, { purpose: 'workflow-receipt-upgrade' });
            applyEnvValues({ HAPPIER_DB_PROVIDER: 'postgres', HAPPY_DB_PROVIDER: 'postgres', DATABASE_URL: session.databaseUrl });
            initDbPostgres();
            await db.$connect();
        };
        applyEnvValues({ HAPPIER_SERVER_LIGHT_DB_DIR: databaseDir, HAPPIER_SERVER_LIGHT_DATA_DIR: root,
            HAPPIER_FEATURE_TEAMS__ENABLED: '1', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_SERVER_IDENTITY_ID: `srv_${'e'.repeat(32)}` });
        await migrate(migrations.previous);
        await connect();
        const before = await seedBeforeUpgrade();
        await shutdownDbClient();
        await session?.close();
        await migrate(migrations.current);
        await connect();
        outcome = await finishRunsAndEraseRequester(before);
    }, 240_000);
    afterAll(async () => {
        try { await shutdownDbClient(); } finally {
            await session?.close();
            restoreEnv(originalEnv);
            await migrations?.remove();
            if (root) await rm(root, { recursive: true, force: true });
        }
    });

    describeErasedRequesterReceipts(() => outcome);
});
