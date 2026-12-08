import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { preflightSourceRuntimeMigrations } from './preflightSourceRuntimeMigrations.mjs';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';

test('PGlite preflight preserves its incumbent-owned exclusive migration lifecycle', async () => {
  // Any attempt to open the database or resolve a sidecar would fail: this
  // provider must wait for the existing exclusive restart to release its lock.
  await preflightSourceRuntimeMigrations({ server: { dbProvider: 'pglite',
    serverDir: 'not-an-accessible-database', migration: { mode: 'external', command: 'must-not-run' } }, env: {} });
});

test('retained server preflight deploys current source migrations and propagates a failed deploy', async t => {
  const { root: repoDir } = await createTempFixture(t, { prefix: 'hstack-retained-migration-' });
  const { packageManager } = JSON.parse(await readFile(new URL('../../../../../package.json', import.meta.url), 'utf8'));
  await writeFile(join(repoDir, 'package.json'), JSON.stringify({ private: true, packageManager }));
  await writeFile(join(repoDir, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n');
  for (const app of ['ui', 'cli', 'server']) {
    await mkdir(join(repoDir, 'apps', app), { recursive: true });
    await writeFile(join(repoDir, 'apps', app, 'package.json'), JSON.stringify({
      name: `fixture-${app}`, scripts: { 'migrate:deploy': 'node migrate-fixture.mjs' },
    }));
  }
  const serverDir = join(repoDir, 'apps/server');
  const marker = join(serverDir, 'deployed');
  const script = join(serverDir, 'migrate-fixture.mjs');
  const catalog = join(serverDir, 'prisma/sqlite/migrations');
  await mkdir(join(catalog, '20261208000000_committed'), { recursive: true });
  await writeFile(join(catalog, '20261208000000_committed/migration.sql'), 'CREATE TABLE committed (id INTEGER); INSERT INTO committed VALUES (1);');
  await writeFile(script, `import { writeFile, readFile, readdir } from 'node:fs/promises';
    import { DatabaseSync } from 'node:sqlite';
    import { join } from 'node:path';
    const folders = await readdir(process.env.HAPPIER_SQLITE_MIGRATIONS_DIR);
    if (JSON.stringify(folders) !== JSON.stringify(['20261208000000_committed'])) process.exit(2);
    const db = new DatabaseSync(':memory:');
    for (const folder of folders) db.exec(await readFile(join(process.env.HAPPIER_SQLITE_MIGRATIONS_DIR, folder, 'migration.sql'), 'utf8'));
    if (db.prepare('SELECT id FROM committed').get().id !== 1) process.exit(3);
    db.close();
    await writeFile(${JSON.stringify(marker)}, process.env.HAPPIER_DB_PROVIDER);\n`);
  const git = (...args) => execFileSync('git', ['-C', repoDir, ...args], { encoding: 'utf8' });
  git('init', '-q'); git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');
  await mkdir(join(catalog, '20261208144500_automation_session_lifecycle_u2_events'));
  await writeFile(join(catalog, '20261208144500_automation_session_lifecycle_u2_events/migration.sql'), 'SELECT 2;');
  const request = { currentServerDir: serverDir, stackBaseDir: repoDir, env: { ...process.env, HAPPIER_DB_PROVIDER: 'sqlite', HAPPIER_STACK_SOURCE_MIRROR: '0' },
    server: { lastGreen: true, serverComponent: 'happier-server-light', dbProvider: 'sqlite',
      serverDir: join(repoDir, 'old-server'), entrypoint: join(repoDir, 'old-server/main.mjs'),
      migration: { mode: 'external', command: 'must-not-run-old-migrations' } } };
  await preflightSourceRuntimeMigrations(request);
  assert.equal(await readFile(marker, 'utf8'), 'sqlite');
  await writeFile(script, 'process.exitCode = 1;\n');
  await assert.rejects(preflightSourceRuntimeMigrations(request));
});

test('ordinary retained startup leaves migration deployment to the current source refresh', async () => {
  await preflightSourceRuntimeMigrations({ stackBaseDir: tmpdir(), env: { HAPPIER_DB_PROVIDER: 'sqlite' },
    server: { lastGreen: true, serverComponent: 'happier-server-light', dbProvider: 'sqlite',
      serverDir: 'not-a-server-directory', migration: { mode: 'external', command: 'must-not-run' } } });
});
