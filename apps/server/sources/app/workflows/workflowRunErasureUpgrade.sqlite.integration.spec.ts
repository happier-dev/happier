import { afterAll, beforeAll, describe } from 'vitest';
import { applySqliteMigrations } from '../../../scripts/prismaMigrations';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { copyMigrationsBeforeDetachment, describeErasedRequesterReceipts, finishRunsAndEraseRequester, seedBeforeUpgrade } from './workflowRunErasureUpgrade.testkit';

describe('Workflow receipts across the detachment upgrade and Account erasure (SQLite)', () => {
    let harness: LightSqliteHarness | undefined;
    let migrations: Awaited<ReturnType<typeof copyMigrationsBeforeDetachment>> | undefined;
    let outcome: Awaited<ReturnType<typeof finishRunsAndEraseRequester>>;
    beforeAll(async () => {
        migrations = await copyMigrationsBeforeDetachment('sqlite');
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-receipt-upgrade-', initEncrypt: true, initAuth: true, initFiles: true,
            env: { HAPPIER_SQLITE_MIGRATIONS_DIR: migrations.previous } });
        const before = await seedBeforeUpgrade();
        await applySqliteMigrations({ databasePath: harness.dbPath, migrationsDir: migrations.current, busyTimeoutMs: 5_000 });
        outcome = await finishRunsAndEraseRequester(before);
    }, 240_000);
    afterAll(async () => { await harness?.close(); await migrations?.remove(); });

    describeErasedRequesterReceipts(() => outcome);
});
