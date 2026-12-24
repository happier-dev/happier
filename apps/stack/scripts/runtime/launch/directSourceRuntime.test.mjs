import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { assertDirectSourceServerParses, isDirectSourceRuntimeMode, prepareDirectSourceServerDatabase, resolveDirectSourceRuntimeLaunch } from './directSourceRuntime.mjs';
import { resolveCliRuntimeLaunchSpec } from './resolveCliRuntimeLaunchSpec.mjs';
import { resolveServerRuntimeLaunchSpec } from './resolveServerRuntimeLaunchSpec.mjs';
import { resolveStackRuntimeLaunchContext } from './resolveStackRuntimeLaunchContext.mjs';
import { prepareDevDaemonSourceRuntime } from '../../utils/dev/daemon.mjs';
import { preflightDevServerRestart } from '../../utils/dev/server.mjs';
import { resolveDaemonCommandSpec } from '../../daemon.mjs';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { resolveSourceRevisionCliRuntimeFlags } from '../../../../../packages/cli-common/sourceRuntimeDependencies.mjs';

const repoDir = '/work/checkout';
const loaderArgs = ['--conditions=happier-source', '--import',
  pathToFileURL(join(repoDir, 'packages/cli-common/registerSourceRuntime.mjs')).href];

/** A committed checkout whose source loader is a no-op, so plain .mjs files load as written. */
async function createCheckout(t, prefix) {
  const fixture = await createTempFixture(t, { prefix });
  for (const dir of ['packages/cli-common', 'packages/shared/src', 'apps/cli/src', 'apps/server/sources/app']) {
    await mkdir(fixture.path(dir), { recursive: true });
  }
  await writeFile(fixture.path('packages/cli-common/registerSourceRuntime.mjs'), '');
  await writeFile(fixture.path('packages/shared/src/committed.mjs'), 'export const committed = 1;\n');
  const git = (...args) => execFileSync('git', ['-C', fixture.root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'base');
  return fixture;
}

test('only HAPPIER_STACK_RUNTIME_MODE=direct selects direct checkout source', () => {
  assert.equal(isDirectSourceRuntimeMode({ HAPPIER_STACK_RUNTIME_MODE: 'direct' }), true);
  for (const mode of [undefined, 'source', 'live', 'committed', 'source-snapshot']) {
    assert.equal(isDirectSourceRuntimeMode({ HAPPIER_STACK_RUNTIME_MODE: mode }), false, String(mode));
  }
});

test('a direct daemon runs the checkout CLI entry through the source loader', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-direct-cli-' });
  await mkdir(fixture.path('packages/cli-common'), { recursive: true });
  await mkdir(fixture.path('apps/cli/src'), { recursive: true });
  await writeFile(fixture.path('packages/cli-common/registerSourceRuntime.mjs'), '');
  await writeFile(fixture.path('apps/cli/src/index.ts'), '');
  const { launch } = resolveDirectSourceRuntimeLaunch({ repoDir: fixture.root, component: 'daemon' });
  const spec = await resolveCliRuntimeLaunchSpec({ sourceRuntimeLaunch: launch });
  assert.equal(spec.command, process.execPath);
  const fixtureLoaderArgs = ['--conditions=happier-source', '--import',
    pathToFileURL(fixture.path('packages/cli-common/registerSourceRuntime.mjs')).href];
  assert.deepEqual(spec.args, [...fixtureLoaderArgs, fixture.path('apps/cli/src/index.ts')]);
  assert.equal(spec.cliDir, fixture.path('apps/cli'));
  // The CLI's own detached relaunch reads the same flags owner.
  assert.deepEqual(resolveSourceRevisionCliRuntimeFlags(fixture.path('apps/cli/src/index.ts')), fixtureLoaderArgs);
  assert.deepEqual(resolveSourceRevisionCliRuntimeFlags(join(repoDir, 'apps/cli/src/index.ts')), [],
    'without a checkout loader there is nothing to preload');
});

test('stack daemon commands that carry only the CLI entry still preload the checkout source loader', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-direct-cli-command-' });
  await mkdir(fixture.path('packages/cli-common'), { recursive: true });
  await mkdir(fixture.path('apps/cli/src'), { recursive: true });
  await writeFile(fixture.path('packages/cli-common/registerSourceRuntime.mjs'), '');
  const entry = fixture.path('apps/cli/src/index.ts');
  await writeFile(entry, '');
  const loader = ['--conditions=happier-source', '--import',
    pathToFileURL(fixture.path('packages/cli-common/registerSourceRuntime.mjs')).href];
  for (const launch of [{ cliEntrypoint: entry }, { cliNodeEntrypoint: entry }]) {
    const spec = resolveDaemonCommandSpec({ cliBin: fixture.path('apps/cli/bin/happier.mjs'), ...launch,
      env: {} });
    assert.deepEqual(spec.argsPrefix.slice(-4), [...loader, entry], JSON.stringify(launch));
  }
});

test('a direct Home runs the checkout server entry through the source loader with a retained transform cache', () => {
  const { launch } = resolveDirectSourceRuntimeLaunch({ repoDir, component: 'server', stackBaseDir: '/stacks/live',
    serverComponent: 'happier-server-light', dbProvider: 'sqlite' });
  const spec = resolveServerRuntimeLaunchSpec({ sourceRuntimeLaunch: launch, env: {} });
  assert.equal(spec.command, process.execPath);
  assert.deepEqual(spec.args, [...loaderArgs, join(repoDir, 'apps/server/sources/main.light.ts')]);
  assert.equal(spec.serverDir, join(repoDir, 'apps/server'));
  assert.deepEqual(spec.migration, { mode: 'in-process' });
  assert.equal(spec.env.HAPPIER_SOURCE_RUNTIME_TRANSFORM_DIR, join('/stacks/live', 'cache', 'direct-source-tsx'));
  const full = resolveDirectSourceRuntimeLaunch({ repoDir, component: 'server', stackBaseDir: '/stacks/live',
    serverComponent: 'happier-server', dbProvider: 'postgres' });
  assert.equal(full.launch.entrypoint, join(repoDir, 'apps/server/sources/main.ts'));
});

test('direct mode prepares the dev daemon without building a source bundle', async t => {
  const fixture = await createCheckout(t, 'hstack-direct-dev-daemon-');
  const prepared = await prepareDevDaemonSourceRuntime({ sourceRuntimeOptions: { repoDir: fixture.root, stackBaseDir: fixture.path('stack') },
    env: { HAPPIER_STACK_RUNTIME_MODE: 'direct' } }, {
    buildSourceRuntimeBundleImpl: async () => assert.fail('direct mode must not build a bundle'),
    logger: { log() {} },
  });
  assert.equal(prepared.launch.entrypoint, join(fixture.root, 'apps/cli/src/index.ts'));
});

test('direct mode prepares a Home restart from the checkout without building a source bundle', async t => {
  const fixture = await createCheckout(t, 'hstack-direct-home-');
  // The database preparation has its own test below; this one covers the launch.
  const serverEnv = { HAPPIER_STACK_RUNTIME_MODE: 'direct', HAPPIER_DB_PROVIDER: 'sqlite', RUN_MIGRATIONS: '0' };
  const prepared = await preflightDevServerRestart({ serverDir: join(fixture.root, 'apps/server'),
    serverComponentName: 'happier-server-light', serverEnv,
    sourceRuntimeOptions: { repoDir: fixture.root, stackBaseDir: fixture.path('stack'), logger: { log() {} } } });
  assert.equal(prepared.sourceRuntimeLaunchSpec.entrypoint, join(fixture.root, 'apps/server/sources/main.light.ts'));
  assert.equal(prepared.sourceRuntimeLaunchSpec.args.at(-1), join(fixture.root, 'apps/server/sources/main.light.ts'));
  assert.notEqual(prepared.sourceRuntimeLaunchSpec.identity,
    (await preflightDevServerRestart({ serverDir: join(fixture.root, 'apps/server'), serverComponentName: 'happier-server-light',
      serverEnv: { ...serverEnv }, sourceRuntimeOptions: { repoDir: fixture.root, stackBaseDir: fixture.path('stack'),
        logger: { log() {} } } })).sourceRuntimeLaunchSpec.identity,
    'each preparation is a new generation, so the reload owner never skips a changed checkout');
});

test('stack daemon start in direct mode launches the checkout CLI instead of a selected or rebuilt bundle', async t => {
  const fixture = await createCheckout(t, 'hstack-direct-daemon-start-');
  const env = { HAPPIER_STACK_STACK: 'direct-live', HAPPIER_STACK_STORAGE_DIR: fixture.path('stacks'),
    HAPPIER_STACK_REPO_DIR: fixture.root, HAPPIER_STACK_RUNTIME_MODE: 'direct' };
  // A Stack that previously ran bundles keeps its loaded-identity record; the declaration still wins.
  const activeRuntimeState = { sourceRuntimeIdentities: { daemon: { selected: 'old-bundle', loaded: 'old-bundle' } } };
  const context = await resolveStackRuntimeLaunchContext({ env, purpose: 'daemon-start', activeRuntimeState });
  assert.equal(context.cliLaunchSpec.entrypoint, join(fixture.root, 'apps/cli/src/index.ts'));
  assert.equal(context.sourceRuntimeLaunchUpdate.launch.entrypoint, join(fixture.root, 'apps/cli/src/index.ts'));
});

const settle = () => new Promise(resolve => setTimeout(resolve, 20));

test('a half-written Home edit is refused before the incumbent is replaced, without running the checkout', async t => {
  const fixture = await createCheckout(t, 'hstack-direct-parse-');
  // The first preparation starts the Home: there is no incumbent to keep.
  await writeFile(fixture.path('packages/shared/src/old.mjs'), 'export const old = (\n');
  await assertDirectSourceServerParses({ repoDir: fixture.root });
  await settle();
  // Parsing, not importing: a reload costs tens of ms instead of re-loading the Home's graph,
  // so a file that parses is admitted even when it would fail at runtime.
  const ran = fixture.path('ran');
  await writeFile(fixture.path('apps/server/sources/app/route.ts'),
    `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(ran)}, '1');\nexport const route: number = 1;\n`);
  await writeFile(fixture.path('packages/shared/src/half.ts'), 'export const half = (\n');
  await assert.rejects(assertDirectSourceServerParses({ repoDir: fixture.root }),
    error => error.code === 'direct_source_parse_failed' && error.message.includes('keeping the running Home')
      && error.message.includes('half.ts'));
  await writeFile(fixture.path('packages/shared/src/half.ts'), 'export const half: number = 1;\n');
  await assertDirectSourceServerParses({ repoDir: fixture.root });
  assert.equal(existsSync(ran), false, 'the check never executes checkout code');
});

test('a direct Home start deploys committed SQLite migrations and refreshes the Prisma clients when they change', async t => {
  // Observed 2026-12-24 on main-live: direct mode never deployed 20261223220000_pool_preset_members,
  // and Pools answered 500 until the migration and the client were applied by hand.
  const fixture = await createCheckout(t, 'hstack-direct-db-');
  const catalog = 'apps/server/prisma/sqlite/migrations';
  await mkdir(fixture.path(`${catalog}/20260101000000_base`), { recursive: true });
  await writeFile(fixture.path(`${catalog}/20260101000000_base/migration.sql`), 'CREATE TABLE "A" ("id" TEXT);\n');
  await writeFile(fixture.path('apps/server/prisma/schema.prisma'), 'model A { id String @id }\n');
  const git = (...args) => execFileSync('git', ['-C', fixture.root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
  git('add', '-A');
  git('commit', '-qm', 'migrations');
  // Another lane's unfinished migration must not reach the retained database.
  await mkdir(fixture.path(`${catalog}/20260102000000_unfinished`), { recursive: true });
  await writeFile(fixture.path(`${catalog}/20260102000000_unfinished/migration.sql`), 'CREATE TABLE "B" ("id" TEXT);\n');

  const deployed = [];
  const generated = [];
  const boundaries = {
    async deployMigrations({ serverDir, env }) {
      assert.equal(serverDir, fixture.path('apps/server'));
      const { readdir } = await import('node:fs/promises');
      deployed.push((await readdir(env.HAPPIER_SQLITE_MIGRATIONS_DIR)).sort());
    },
    async generateClients(serverDir) { generated.push(serverDir); },
  };
  const prepare = () => prepareDirectSourceServerDatabase({ repoDir: fixture.root, serverDir: fixture.path('apps/server'),
    dbProvider: 'sqlite', env: {} }, boundaries);

  await prepare();
  assert.deepEqual(deployed, [['20260101000000_base']]);
  assert.deepEqual(generated, [fixture.path('apps/server')]);

  await prepare();
  assert.equal(deployed.length, 1, 'an unchanged migration set and schema need no deploy on restart');
  assert.equal(generated.length, 1);

  await mkdir(fixture.path(`${catalog}/20260103000000_pools`), { recursive: true });
  await writeFile(fixture.path(`${catalog}/20260103000000_pools/migration.sql`), 'CREATE TABLE "C" ("id" TEXT);\n');
  await writeFile(fixture.path('apps/server/prisma/schema.prisma'), 'model A { id String @id }\nmodel C { id String @id }\n');
  git('add', `${catalog}/20260103000000_pools`, 'apps/server/prisma/schema.prisma');
  git('commit', '-qm', 'pools');
  await prepare();
  assert.deepEqual(deployed.at(-1), ['20260101000000_base', '20260103000000_pools']);
  assert.equal(generated.length, 2);
});
