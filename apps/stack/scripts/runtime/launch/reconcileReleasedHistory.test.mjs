import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { runNodeCapture } from '../../testkit/core/run_node_capture.mjs';
import { preflightSourceRuntimeMigrations } from './preflightSourceRuntimeMigrations.mjs';

const repo = fileURLToPath(new URL('../../../../../', import.meta.url));
const serverRoot = join(repo, 'apps/server');
const requireServer = createRequire(join(serverRoot, 'package.json'));
const command = join(serverRoot, 'scripts/migrations/reconcileReleasedHistory.mjs');
const migration = '20261127131000_add_supporter_discord_user_id';
const restored = '20261122100000_add_android_action_presentation';
const released = JSON.parse(await readFile(join(serverRoot, 'scripts/migrationsConsistency.released.json'), 'utf8'));
const intermediate = {
    sqlite: '06cf179e0ad1ec17a8137f47bf3d28b0c608b3aa48673b2f1ccfe9036386766f',
    mysql: 'de24c7130f110b2586bc529f94529260f2b22f146f59f9e5fb5cf5dc77d16873',
};
const intermediateSql = {
    sqlite: 'ALTER TABLE "SupporterRecord" ADD COLUMN "discordUserId" TEXT;\nCREATE UNIQUE INDEX "SupporterRecord_discordUserId_key" ON "SupporterRecord"("discordUserId");\n',
    mysql: 'ALTER TABLE `SupporterRecord` ADD COLUMN `discordUserId` VARCHAR(191) NULL,\n    ADD UNIQUE INDEX `SupporterRecord_discordUserId_key`(`discordUserId`);\n',
};

for (const provider of ['sqlite', 'mysql']) {
    const mysqlUrl = process.env.HAPPIER_TEST_RECONCILE_MYSQL_URL;
    test(`Cut 91 ${provider} preflight and guarded owner reconciliation`, {
        skip: provider === 'mysql' && !mysqlUrl ? 'requires a disposable MySQL reconcile_fixture' : false,
    }, async t => {
        if (provider === 'mysql') {
            assert.match(mysqlUrl, /^mysql:\/\/[^/]+@127\.0\.0\.1:\d+\/reconcile_fixture$/u);
        }
        const fixture = await createTempFixture(t);
        const stack = 'agent-qa-reconcile-fixture';
        const stackBaseDir = fixture.path('stacks', stack);
        const dataDir = join(stackBaseDir, 'server-light');
        const serverDir = fixture.path('server');
        const dialect = join(serverDir, 'prisma', provider);
        const catalog = join(dialect, 'migrations');
        const fixtureBase = '20261101000000_fixture_base';
        const migrationFile = join(catalog, migration, 'migration.sql');
        const sidecar = join(serverDir, 'scripts', 'migrate.mjs');
        const launchOwner = provider === 'sqlite'
            ? `const { runSqliteMigrationDeploy } = await import(${JSON.stringify(pathToFileURL(join(serverRoot, 'scripts/migrate.sqlite.deploy.ts')).href)}); await runSqliteMigrationDeploy({serverRoot:${JSON.stringify(serverDir)},runSchemaSync:async()=>{}});`
            : `const { runPrismaMigrateCli } = await import(${JSON.stringify(pathToFileURL(join(serverRoot, 'scripts/prismaMigrateCli.ts')).href)}); await runPrismaMigrateCli({serverRoot:${JSON.stringify(serverRoot)},schemaPath:${JSON.stringify(join(dialect, 'schema.prisma'))},args:['deploy']});`;
        for (const dir of [dataDir, join(serverDir, 'scripts'), join(catalog, migration), join(catalog, fixtureBase)]) {
            await mkdir(dir, { recursive: true });
        }
        await writeFile(sidecar, `await import(${JSON.stringify(pathToFileURL(join(repo, 'packages/cli-common/registerSourceRuntime.mjs')).href)});\n${launchOwner}\n`);
        await writeFile(join(catalog, 'migration_lock.toml'), `provider = "${provider}"\n`);
        await writeFile(join(dialect, 'schema.prisma'), 'datasource db {\n  provider = "' + provider + '"\n  url = env("DATABASE_URL")\n}\n');
        await writeFile(join(catalog, fixtureBase, 'migration.sql'),
            'CREATE TABLE SupporterRecord (id VARCHAR(191) PRIMARY KEY);\nINSERT INTO SupporterRecord (id) VALUES (\'retained\');\n');
        assert.equal(createHash('sha256').update(intermediateSql[provider]).digest('hex'), intermediate[provider]);
        await writeFile(migrationFile, intermediateSql[provider]);

        const databaseUrl = provider === 'sqlite' ? pathToFileURL(join(dataDir, 'happier-server-light.sqlite')).href : mysqlUrl;
        const stackEnv = `HAPPIER_STACK_SERVER_COMPONENT=happier-server-light\nHAPPIER_DB_PROVIDER=${provider}\n`
            + (provider === 'mysql' ? `DATABASE_URL=${databaseUrl}\n` : '');
        await writeFile(join(stackBaseDir, 'env'), stackEnv);
        const env = { ...process.env, TSX_TSCONFIG_PATH: join(serverRoot, 'tsconfig.exec.json'),
            HAPPIER_STACK_SHARED_DB_SOURCE_STACK: '', DATABASE_URL: databaseUrl,
            HAPPIER_DB_PROVIDER: provider, HAPPIER_SERVER_LIGHT_DATA_DIR: dataDir,
            HAPPIER_SQLITE_MIGRATIONS_DIR: catalog };
        const preflight = () => preflightSourceRuntimeMigrations({ server: {
            serverComponent: 'happier-server-light', dbProvider: provider, serverDir,
            entrypoint: join(serverDir, 'sources/main.mjs'), migration: { mode: 'external', command: sidecar, cwd: serverDir },
        }, env, stackBaseDir });
        const reconcile = () => runNodeCapture([command, '--stack', stack], { cwd: repo,
            env: { ...process.env, HAPPIER_STACK_STORAGE_DIR: fixture.path('stacks'),
                DATABASE_URL: 'untrusted-shell-db-url' } });

        await preflight();
        const db = provider === 'sqlite' ? new DatabaseSync(new URL(databaseUrl))
            : await requireServer('mariadb').createConnection(mysqlUrl.replace(/^mysql:/u, 'mariadb:'));
        t.after(() => provider === 'sqlite' ? db.close() : db.end());
        const query = provider === 'sqlite' ? (sql, ...args) => db.prepare(sql).all(...args)
            : (sql, ...args) => db.query(sql, args);
        const write = provider === 'sqlite' ? (sql, ...args) => db.prepare(sql).run(...args) : query;
        const ledger = async () => (await query('SELECT id, migration_name, checksum, finished_at, rolled_back_at FROM _prisma_migrations ORDER BY migration_name'))
            .map(row => ({ ...row }));
        const checksum = async () => (await ledger()).find(row => row.migration_name === migration).checksum;
        assert.equal(await checksum(), intermediate[provider]);
        await writeFile(migrationFile, await readFile(join(serverRoot, 'prisma', provider, 'migrations', migration, 'migration.sql')));
        if (provider === 'sqlite') {
            await assert.rejects(preflight(), { code: 'ERUNTIMESERVERMIGRATIONFAILED' });
            t.diagnostic('RED: SQLite Cut 91 preflight refused the exact intermediate checksum');
        } else {
            // The production Prisma deploy entry admits an already applied migration with changed bytes.
            await preflight();
            assert.equal(await checksum(), intermediate.mysql);
            t.diagnostic('MySQL Cut 91 deploy accepted the old ledger checksum and kept it unchanged');
        }

        const before = await ledger();
        const result = await reconcile();
        assert.equal(result.code, 0, result.stderr);
        assert.match(result.stdout, /reconciled/u);
        assert.deepEqual(await ledger(), before.map(row => row.migration_name === migration
            ? { ...row, checksum: released.providers[provider][migration] } : row));
        await preflight();
        assert.equal((await query("SELECT id FROM SupporterRecord WHERE id = 'retained'"))[0].id, 'retained');
        t.diagnostic('GREEN: Cut 91 preflight passed with only the intended checksum changed');

        const after = await ledger();
        const rerun = await reconcile();
        assert.equal(rerun.code, 0, rerun.stderr);
        assert.match(rerun.stdout, /already reconciled/u);
        assert.deepEqual(await ledger(), after);

        await write('UPDATE _prisma_migrations SET checksum = ? WHERE migration_name = ?', intermediate[provider].toUpperCase(), migration);
        const unknown = await ledger();
        const unknownResult = await reconcile();
        assert.equal(unknownResult.code, 1, unknownResult.stderr);
        assert.match(unknownResult.stderr, /unexpected checksum/u);
        assert.deepEqual(await ledger(), unknown);
        await write('UPDATE _prisma_migrations SET checksum = ? WHERE migration_name = ?', intermediate[provider], migration);

        await write('INSERT INTO _prisma_migrations (id, checksum, migration_name, finished_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP)',
            'restored-row', 'f'.repeat(64), restored);
        const badRestored = await ledger();
        const badRestoredResult = await reconcile();
        assert.equal(badRestoredResult.code, 1, badRestoredResult.stderr);
        assert.match(badRestoredResult.stderr, new RegExp(restored, 'u'));
        assert.deepEqual(await ledger(), badRestored);
        await write('DELETE FROM _prisma_migrations WHERE id = ?', 'restored-row');

        const dropIndex = provider === 'sqlite' ? 'DROP INDEX SupporterRecord_discordUserId_key'
            : 'DROP INDEX SupporterRecord_discordUserId_key ON SupporterRecord';
        await write(dropIndex);
        await write('CREATE UNIQUE INDEX SupporterRecord_discordUserId_key ON SupporterRecord(id, discordUserId)');
        const beforeRefusal = await ledger();
        const refused = await reconcile();
        assert.equal(refused.code, 1, refused.stderr);
        assert.match(refused.stderr, /schema differs/u);
        assert.deepEqual(await ledger(), beforeRefusal);
    });
}
