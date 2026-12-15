// @happier-test-preparation source
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { COMMAND_MEMORY_MEASUREMENTS, HEAVYWEIGHT_COMMAND_RESOURCES } from './command_resources.mjs';
import { resolvePackageCommandPolicy, resolveHeavyweightMemoryFloorKiB } from './remote_commands.mjs';
import { resolveTypeScriptCliInvocation } from '../../../../../scripts/workspaces/resolveTypeScriptCliInvocation.mjs';

test('peak-calibrated floors round up to the first increment covering the measured maximum', () => {
  for (const [className, measurement] of Object.entries(COMMAND_MEMORY_MEASUREMENTS)) {
    // Declaration comparison records a single cgroup peak rather than a sampled distribution.
    if (className !== 'gate-declaration-comparison') assert.ok(measurement.samples >= 10, className);
    const floor = resolveHeavyweightMemoryFloorKiB(className);
    if (className === 'gate-entry-loads') {
      // Speculative preparation has its own measurement. Cold admission shares the entry-load budget.
      assert.equal(floor, resolveHeavyweightMemoryFloorKiB('entry-loads'));
      continue;
    }
    assert.equal(floor % measurement.roundingKiB, 0, className);
    assert.ok(floor >= measurement.maxKiB && floor - measurement.roundingKiB < measurement.maxKiB, className);
  }
});

test('cold package builds cover the windows2-linux peak at half-GiB granularity', () => {
  const measurement = COMMAND_MEMORY_MEASUREMENTS['package-dist'];
  assert.ok(measurement.maxKiB >= 7_290_444);
  assert.equal(measurement.roundingKiB, 512 * 1024);
});

test('source producers retain the startup envelope', () => {
  assert.equal(resolveHeavyweightMemoryFloorKiB('source-bundle'), 12 * 1024 * 1024,
    'producer startup has no separate heavy reservation; retain the source envelope');
});

for (const [compiler, expectedClass, defaultPlatforms] of [
  ['tsrs', 'compilation-ui-tsrs', [['linux', 'x64'], ['linux', 'arm64'], ['darwin', 'arm64']]],
  ['microsoft', 'compilation-ui', [['darwin', 'x64'], ['win32', 'x64']]],
]) {
  test(`UI admission consumes the canonical ${compiler} compiler selection at public and leaf entries`, async t => {
    const fixture = await createTempFixture(t, { prefix: 'happier-compiler-resources-' });
    const cwd = fixture.path('apps/ui');
    await mkdir(cwd, { recursive: true });
    const args = ['--project', 'tsconfig.json'];
    await writeFile(join(cwd, 'tsconfig.json'), JSON.stringify({ compilerOptions: { noEmit: true }, files: [] }));
    await writeFile(join(cwd, 'package.json'), JSON.stringify({ scripts: {
      typecheck: 'node ../../scripts/workspaces/runTypeScriptCli.mjs --project tsconfig.json',
    } }));
    const env = { HAPPIER_TYPESCRIPT_COMPILER: compiler };
    const invocation = resolveTypeScriptCliInvocation({ args, workspaceDir: cwd, repoRoot: fixture.root, env,
      platform: 'linux', arch: 'x64' });
    const admissionClass = invocation.argsPrefix.find(arg => arg.startsWith('--class=')).slice('--class='.length);
    assert.equal(admissionClass, expectedClass);
    const expectedKiB = HEAVYWEIGHT_COMMAND_RESOURCES[expectedClass].memoryKiB;
    if (compiler === 'microsoft') assert.equal(expectedKiB, 20 * 1024 * 1024);
    for (const command of [
      ['node', '../../scripts/workspaces/runTypeScriptCli.mjs', ...args],
      ['pnpm', 'run', 'typecheck'],
    ]) {
      const policy = await resolvePackageCommandPolicy(command, { cwd, repoRoot: fixture.root, env });
      assert.equal(policy.heavyClass, admissionClass);
      assert.equal(resolveHeavyweightMemoryFloorKiB(policy.heavyClass), expectedKiB);
    }
    const overridden = await resolvePackageCommandPolicy(
      ['env', `HAPPIER_TYPESCRIPT_COMPILER=${compiler}`, 'pnpm', 'run', 'typecheck'],
      { cwd, repoRoot: fixture.root, env: { HAPPIER_TYPESCRIPT_COMPILER: compiler === 'tsrs' ? 'microsoft' : 'tsrs' } });
    assert.equal(overridden.heavyClass, expectedClass,
      'command environment assignments must select the same compiler as execution');
    await writeFile(join(cwd, 'package.json'), JSON.stringify({ scripts: {
      typecheck: `env HAPPIER_TYPESCRIPT_COMPILER=${compiler} node ../../scripts/workspaces/runTypeScriptCli.mjs --project tsconfig.json`,
    } }));
    const manifestOverride = await resolvePackageCommandPolicy(['pnpm', 'run', 'typecheck'],
      { cwd, repoRoot: fixture.root, env: { HAPPIER_TYPESCRIPT_COMPILER: compiler === 'tsrs' ? 'microsoft' : 'tsrs' } });
    assert.equal(manifestOverride.heavyClass, expectedClass,
      'manifest environment assignments must reach the compiler selection owner');
    // The finalizer and builds use the calibrated general compilation class.
    const build = resolveTypeScriptCliInvocation({ args: ['--build'], admissionClass: 'compilation', env,
      platform: 'linux', arch: 'x64' });
    assert.ok(build.argsPrefix.includes('--class=compilation'));
    assert.equal(resolveHeavyweightMemoryFloorKiB('compilation'), 17 * 1024 * 1024);
    const general = resolveTypeScriptCliInvocation({ args: ['--noEmit'], admissionClass: 'compilation', env,
      platform: 'linux', arch: 'x64' });
    assert.ok(general.argsPrefix.includes('--class=compilation'));
    for (const [platform, arch] of defaultPlatforms) {
      const automatic = resolveTypeScriptCliInvocation({ args, workspaceDir: cwd, repoRoot: fixture.root,
        platform, arch, env: {} });
      assert.equal(automatic.admissionClass, expectedClass, `${platform}/${arch} automatic compiler selection`);
    }
  });
}
