import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { assertDirectSourceServerLoads, isDirectSourceRuntimeMode, resolveDirectSourceRuntimeLaunch } from './directSourceRuntime.mjs';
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

test('direct mode prepares the dev daemon without building a source bundle', async () => {
  const prepared = await prepareDevDaemonSourceRuntime({ sourceRuntimeOptions: { repoDir, stackBaseDir: '/stacks/live' },
    env: { HAPPIER_STACK_RUNTIME_MODE: 'direct' } }, {
    buildSourceRuntimeBundleImpl: async () => assert.fail('direct mode must not build a bundle'),
    logger: { log() {} },
  });
  assert.equal(prepared.launch.entrypoint, join(repoDir, 'apps/cli/src/index.ts'));
});

test('direct mode prepares a Home restart from the checkout without building a source bundle', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-direct-home-' });
  const serverEnv = { HAPPIER_STACK_RUNTIME_MODE: 'direct', HAPPIER_DB_PROVIDER: 'sqlite' };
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
  const fixture = await createTempFixture(t, { prefix: 'hstack-direct-daemon-start-' });
  const env = { HAPPIER_STACK_STACK: 'direct-live', HAPPIER_STACK_STORAGE_DIR: fixture.path('stacks'),
    HAPPIER_STACK_REPO_DIR: fixture.root, HAPPIER_STACK_RUNTIME_MODE: 'direct' };
  // A Stack that previously ran bundles keeps its loaded-identity record; the declaration still wins.
  const activeRuntimeState = { sourceRuntimeIdentities: { daemon: { selected: 'old-bundle', loaded: 'old-bundle' } } };
  const context = await resolveStackRuntimeLaunchContext({ env, purpose: 'daemon-start', activeRuntimeState });
  assert.equal(context.cliLaunchSpec.entrypoint, join(fixture.root, 'apps/cli/src/index.ts'));
  assert.equal(context.sourceRuntimeLaunchUpdate.launch.entrypoint, join(fixture.root, 'apps/cli/src/index.ts'));
});

test('a changed Home source file that does not load is refused before the incumbent is replaced', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-direct-load-' });
  await mkdir(fixture.path('apps/server/sources/app'), { recursive: true });
  await mkdir(fixture.path('packages/shared/src'), { recursive: true });
  const launch = { nodeArgs: [], serverDir: fixture.path('apps/server'), env: {} };
  await assertDirectSourceServerLoads({ repoDir: fixture.root, launch });
  await new Promise(resolve => setTimeout(resolve, 20));
  await writeFile(fixture.path('apps/server/sources/app/route.mjs'), 'export const route = 1;\n');
  await writeFile(fixture.path('packages/shared/src/half.mjs'), 'export const half = (\n');
  await assert.rejects(assertDirectSourceServerLoads({ repoDir: fixture.root, launch }),
    error => error.code === 'direct_source_load_failed' && error.message.includes('half.mjs'));
  await writeFile(fixture.path('packages/shared/src/half.mjs'), 'export const half = 1;\n');
  await assertDirectSourceServerLoads({ repoDir: fixture.root, launch });
});
