import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { db } from '@/storage/db';
import { snapshotEnv, restoreEnv } from './env';
import { createLightSqliteHarness, type LightSqliteSetupPhase } from './lightSqliteHarness';

describe('SQLite harness migration work', () => {
    it('migrates once across isolated module loads while copying independent databases', async () => {
        const environment = snapshotEnv();
        const root = await mkdtemp(join(tmpdir(), 'happier-light-template-contract-'));
        let migrations = 0;
        const observeSetup = (phase: LightSqliteSetupPhase) => {
            if (phase === 'sqlite_migration_started') migrations += 1;
        };
        let close: (() => Promise<void>) | undefined;
        try {
            const migrationsDir = join(root, 'migrations');
            const migration = join(migrationsDir, '20260101000000_harness_value');
            await mkdir(migration, { recursive: true });
            await writeFile(join(migration, 'migration.sql'), 'CREATE TABLE HarnessValue (value TEXT NOT NULL);');
            process.env.HAPPIER_SQLITE_MIGRATIONS_DIR = migrationsDir;
            process.env.HAPPIER_E2E_SERVER_LIGHT_TEMPLATE_CACHE_DIR = join(root, 'templates');
            const first = await createLightSqliteHarness({
                tempDirPrefix: 'happier-light-template-first-', homeIdentity: false, observeSetup,
            });
            close = first.close;
            await db.$executeRawUnsafe("INSERT INTO HarnessValue (value) VALUES ('first-only')");
            await first.close();
            close = undefined;
            expect(migrations).toBe(1);

            // Vitest isolates modules per file. Re-importing proves reuse is
            // owned by the template on disk rather than a module-local promise.
            vi.resetModules();
            const next = await import('./lightSqliteHarness');
            const storage = await import('@/storage/db');
            const second = await next.createLightSqliteHarness({
                tempDirPrefix: 'happier-light-template-second-', homeIdentity: false, observeSetup,
            });
            close = second.close;
            expect(await storage.db.$queryRawUnsafe('SELECT value FROM HarnessValue')).toEqual([]);
            expect(second.dbPath).not.toBe(first.dbPath);
            expect(migrations, 'later test files must apply zero migrations').toBe(1);
        } finally {
            await close?.();
            restoreEnv(environment);
            await rm(root, { recursive: true, force: true });
        }
    });
});
