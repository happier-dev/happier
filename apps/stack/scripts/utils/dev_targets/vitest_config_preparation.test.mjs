// @happier-test-preparation source
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { resolveVitestNodeCommand } from '../../../../../scripts/testing/vitestNodeCommand.mjs';
import { CLI_IN_MEMORY_VITEST_CONFIG, CLI_SOURCE_ONLY_TESTS_ENV } from '../../../../cli/scripts/vitestPreparation.mjs';

const repoRoot = fileURLToPath(new URL('../../../../../', import.meta.url));
const policyOwner = fileURLToPath(new URL('./remote_commands.mjs', import.meta.url));

async function siblingFixture(t) {
  const fixture = await createTempFixture(t, { prefix: 'vitest-sibling-policy-' });
  for (const file of [
    'package.json', 'pnpm-workspace.yaml',
    'apps/cli/package.json', 'apps/ui/package.json', 'apps/server/package.json',
    'apps/cli/vitest.config.ts', 'apps/cli/vitest.inMemory.config.ts',
    'apps/cli/vitest.integration.config.ts',
    'apps/cli/scripts/vitestWorkspacePackageResolution.ts',
    'apps/cli/src/test-setup.unit.ts', 'apps/cli/src/test-setup.integration.ts',
    'apps/ui/vitest.integration.config.ts', 'apps/ui/vitest.config.ts',
    'apps/server/vitest.config.ts', 'apps/server/vitestWorkspacePackageResolution.ts',
    'apps/server/vitest.integration.config.ts', 'apps/server/scripts/prepareIntegrationRedis.ts',
    'apps/server/scripts/resolveRedisAdapterValidationRedisUrl.ts',
  ]) {
    await mkdir(dirname(fixture.path(file)), { recursive: true });
    await copyFile(join(repoRoot, file), fixture.path(file));
  }
  return fixture;
}

function probe(root, component, config, { skipBuild = '' } = {}) {
  const result = spawnSync(process.execPath, [policyOwner, '--vitest-policy', root,
    join(root, component), 'vitest', 'run', '--config', config, 'src/plain.test.ts'], {
    encoding: 'utf8',
    env: { ...process.env, NODE_OPTIONS: '', HAPPIER_CLI_TEST_SKIP_BUILD: skipBuild },
  });
  assert.equal(result.status, 0, `the real policy command must complete: ${result.stderr}`);
  return Object.fromEntries([...result.stdout.matchAll(/^policy_(\w+)='([^']*)'$/gmu)]
    .map(([, key, value]) => [key, value]));
}

test('selected sibling CLI configs receive the same source preparation as the primary checkout', async t => {
  const fixture = await siblingFixture(t);
  for (const config of ['vitest.config.ts', 'vitest.inMemory.config.ts']) {
    const primary = probe(repoRoot, 'apps/cli', config);
    assert.equal(primary.kind, 'source-test', config);
    assert.equal(primary.workspaceLock, '', config);
    assert.deepEqual(probe(fixture.root, 'apps/cli', config), primary, config);
  }
});

// Without the config, the preparation compiles every locale map (about 4 GB) for a test that never loads one.
test('a direct test names its Vitest config from any folder and in every admission class', () => {
  const config = (cwd, ...args) => {
    const result = spawnSync(process.execPath, [policyOwner, '--package-policy', repoRoot, join(repoRoot, cwd), ...args],
      { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '' } });
    assert.equal(result.status, 0, result.stderr);
    return /^policy_vitestConfig='([^']*)'$/mu.exec(result.stdout)?.[1];
  };
  const run = ['exec', 'vitest', 'run'];
  assert.equal(config('.', 'pnpm', '--dir', 'apps/cli', ...run, 'src/api/accountProfile.test.ts'), 'vitest.config.ts');
  assert.equal(config('apps/stack', 'pnpm', '-C', '../ui', ...run, '--config', 'vitest.integration.config.ts', 'sources/a.test.ts'),
    'vitest.integration.config.ts');
  assert.equal(config('packages/tests', 'node', 'scripts/run-vitest-with-heartbeat.mjs', '--config', 'vitest.core.slow.config.ts',
    'suites/core-e2e/runtimeFinish.externalRows.slow.e2e.test.ts'), 'vitest.core.slow.config.ts');
});

test('CLI source-only collection stays within the approved literal files', async t => {
  const fixture = await createTempFixture(t, { prefix: 'vitest-cli-exact-collection-' });
  const cwd = fixture.path('apps/cli');
  const { command, argsPrefix } = resolveVitestNodeCommand(join(repoRoot, 'apps/cli'));
  for (const file of [`apps/cli/${CLI_IN_MEMORY_VITEST_CONFIG}`, 'apps/cli/scripts/vitestPreparation.mjs']) {
    await mkdir(dirname(fixture.path(file)), { recursive: true });
    await copyFile(join(repoRoot, file), fixture.path(file));
  }
  await mkdir(fixture.path('node_modules'));
  await symlink(dirname(argsPrefix[0]), fixture.path('node_modules/vitest'), 'junction');
  // Use the real in-memory overlay with a small Vitest project instead of
  // the CLI app's workspace resolver and generated feature policy.
  await writeFile(join(cwd, 'vitest.config.ts'), "export default { test: { include: ['src/**/*.test.ts'] } };");
  const selected = 'src/utils/proxy/parseProxyUrl.test.ts';
  const overlap = `src/overlap/${selected}`;
  for (const file of [selected, overlap]) {
    await mkdir(dirname(join(cwd, file)), { recursive: true });
    await writeFile(join(cwd, file), 'throw new Error("collection must not run a test body");');
  }
  const files = value => {
    const env = { ...process.env };
    if (value === undefined) delete env[CLI_SOURCE_ONLY_TESTS_ENV];
    else env[CLI_SOURCE_ONLY_TESTS_ENV] = JSON.stringify(value);
    const result = spawnSync(command, [...argsPrefix, 'list', '--filesOnly',
      '--config', CLI_IN_MEMORY_VITEST_CONFIG, selected], { cwd, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim().split('\n').sort();
  };
  assert.deepEqual(files(undefined), [overlap, selected].sort(), 'ordinary Vitest filters match path substrings');
  assert.deepEqual(files([selected]), [selected]);
});

test('sibling inherited configs retain source preparation only with the complete resolver and known setup', async t => {
  const fixture = await siblingFixture(t);
  for (const [body, expected] of [
    ['...base, test: { ...base.test, globalSetup: [] }', 'source-test'],
    ['...base, plugins: [...(base.plugins ?? []), { name: "extra" }]', 'source-test'],
    // QA-RUNS-A 2026-11-17: forwarding the base resolver after another plugin list keeps it.
    ['...base, plugins: [...(extraHooks().plugins ?? []), ...(base.plugins ?? [])]', 'source-test'],
    ['...base, plugins: []', 'runtime'],
    ['...base, test: { ...base.test, globalSetup: chooseSetup() }', 'runtime'],
  ]) {
    await writeFile(fixture.path('apps/cli/vitest.future.config.ts'),
      `import base from './vitest.config'; export default { ${body} };`);
    const policy = probe(fixture.root, 'apps/cli', 'vitest.future.config.ts');
    assert.equal(policy.kind, expected, body);
    assert.equal(policy.workspaceLock, expected === 'source-test' ? '' : '.project/tmp/cli-dist-build.lock', body);
  }
  // The source integration shape: packaged integration options with the unit
  // resolver forwarded behind another plugin list and the source-only setup.
  await writeFile(fixture.path('apps/cli/vitest.composed.config.ts'),
    `import integration from './vitest.integration.config'; import source from './vitest.config';
     export default { ...integration, plugins: [...(extraHooks().plugins ?? []), ...(source.plugins ?? [])],
       test: { ...integration.test, globalSetup: ['./src/test-setup.unit.ts'] } };`);
  for (const skipBuild of ['', '1']) {
    const composed = probe(fixture.root, 'apps/cli', 'vitest.composed.config.ts', { skipBuild });
    assert.equal(composed.kind, 'source-test', `composed source integration (skip=${skipBuild || 'unset'})`);
    assert.equal(composed.workspaceLock, '');
  }
  // A plugin with the right name at another path is not the canonical resolver.
  await writeFile(fixture.path('apps/cli/vitest.replaced.config.ts'),
    `import { workspacePackageSourcesPlugin } from './otherResolver';
     export default { plugins: [workspacePackageSourcesPlugin] };`);
  for (const config of ['vitest.replaced.config.ts', 'vitest.unknown.config.ts', 'vitest.integration.config.ts']) {
    const policy = probe(fixture.root, 'apps/cli', config);
    assert.equal(policy.kind, 'runtime', config);
    assert.equal(policy.workspaceLock, '.project/tmp/cli-dist-build.lock', config);
  }
});

test('UI and server focused policies agree between primary and sibling checkouts', async t => {
  const fixture = await siblingFixture(t);
  for (const [component, config] of [
    ['apps/ui', 'vitest.integration.config.ts'], ['apps/server', 'vitest.config.ts'],
  ]) {
    const primary = probe(repoRoot, component, config);
    assert.equal(primary.kind, 'source-test', component);
    assert.equal(primary.workspaceLock, '', component);
    assert.deepEqual(probe(fixture.root, component, config), primary, component);
    assert.equal(probe(fixture.root, component, 'vitest.unknown.config.ts').kind, 'runtime', component);
  }
});

// Server integration runs rebuilt Protocol and its dependents behind one lock although the tests read source.
test('a global setup that uses no workspace package leaves the packages unbuilt', async t => {
  const fixture = await siblingFixture(t);
  const config = 'vitest.integration.config.ts';
  assert.equal(probe(repoRoot, 'apps/server', config).kind, 'source-test');
  assert.equal(probe(fixture.root, 'apps/server', config).kind, 'source-test');
  const helper = fixture.path('apps/server/scripts/resolveRedisAdapterValidationRedisUrl.ts');
  for (const use of ["import { value } from '@happier-dev/protocol';", "import { spawn } from 'node:child_process';",
    "import { build } from './missing';"]) {
    await writeFile(helper, use);
    assert.equal(probe(fixture.root, 'apps/server', config).kind, 'runtime', use);
  }
});

// The 0.2 predecessor retains shared-only setup; targeted debugging can skip it.
test('shared-only sibling setup honors the existing explicit skip-build contract', async t => {
  const fixture = await siblingFixture(t);
  await writeFile(fixture.path('apps/cli/src/test-setup.unit.ts'),
    `import { setup } from './test-setup'; export default () => setup({ buildMode: 'shared-only' });`);
  assert.equal(probe(fixture.root, 'apps/cli', 'vitest.config.ts').kind, 'runtime');
  const skipped = probe(fixture.root, 'apps/cli', 'vitest.config.ts', { skipBuild: '1' });
  assert.equal(skipped.kind, 'source-test');
  assert.equal(skipped.workspaceLock, '');
});

// SOURCE-TEST-CLASS-1112: selection must follow the installed resolver, not a package list.
test('shared source resolver configs skip package-dist preparation in both dispatchers', async t => {
  const { resolveRemoteCommandPolicy, renderNativeCommandPolicy } = await import('./remote_commands.mjs');
  const fixture = await createTempFixture(t, { prefix: 'shared-source-policy-' });
  await writeFile(fixture.path('policy.sh'), renderNativeCommandPolicy());
  for (const [component, config] of [
    ['packages/plugins/channel-telegram', 'vitest.config.ts'],
    ['packages/triage-sources', 'vitest.config.ts'],
    ['packages/plugin-sdk', 'vitest.source.config.ts'],
  ]) {
    const args = ['pnpm', '--dir', component, 'exec', 'vitest', 'run', '--config', config, 'src/plain.test.ts'];
    assert.equal(resolveRemoteCommandPolicy(args, { repoRoot, cwd: repoRoot }).kind, 'source-test', component);
    if (process.platform === 'win32') continue;
    const native = spawnSync('/bin/sh', ['-c',
      '. "$1"; repo_root=$2; invoked_cwd=$2; shift 2; resolve_native_command_policy "$@"; printf "%s" "$policy_kind"',
      'policy', fixture.path('policy.sh'), repoRoot, ...args], { encoding: 'utf8' });
    assert.equal(native.status, 0, native.stderr);
    assert.equal(native.stdout, 'source-test', component);
  }
});

test('composed core configs skip package publication only in source mode', async () => {
  const { resolveRemoteCommandPolicy } = await import('./remote_commands.mjs');
  const cliSource = 'HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT=1';
  const skipServerBuild = 'HAPPIER_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD=yes';
  const cwd = join(repoRoot, 'packages/tests');
  for (const [config, selection] of [
    ['vitest.core.fast.config.ts', 'src/testkit/process/extendedDbDocker.plan.spec.ts'],
    ['vitest.core.slow.config.ts', 'suites/core-e2e/triage.savedViews.journey.slow.e2e.test.ts'],
  ]) {
    const args = ['vitest', 'run', '--config', config, selection];
    const policy = (...assignments) => resolveRemoteCommandPolicy(
      assignments.length ? ['env', ...assignments, ...args] : args, { repoRoot, cwd, env: {} });
    const source = policy(cliSource, skipServerBuild);
    assert.equal(source.kind, 'source-test', config);
    assert.equal(source.workspaceLock, '', config);
    // P03 2026-12-14 r328: core-slow defaults to source mode; strict dist stays an explicit opt-in.
    const slow = config === 'vitest.core.slow.config.ts';
    const defaults = policy();
    assert.equal(defaults.kind, slow ? 'source-test' : 'runtime', config);
    if (slow) {
      assert.equal(defaults.preparationScope, 'host-native');
      assert.deepEqual(defaults.requiredTools.split(' ').sort(), source.requiredTools.split(' ').sort());
      assert.ok(defaults.requiredTools.split(' ').includes('go'));
    }
    assert.equal((policy(cliSource)).kind, slow ? 'source-test' : 'runtime', config);
    assert.equal((policy(skipServerBuild)).kind, slow ? 'source-test' : 'runtime', config);
    assert.equal((policy(cliSource, 'HAPPY_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD=1',
      'HAPPIER_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD=0')).kind, 'runtime', config);
    assert.equal((policy('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT=0')).kind, 'runtime', config);
  }
});
