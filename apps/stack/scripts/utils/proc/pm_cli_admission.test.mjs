import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { buildRunEnv, holdBuildLock, startBuildProcess } from '../../testkit/core/build_lock_fixture.mjs';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { writeFakeBin } from '../../testkit/core/fake_bin_harness.mjs';
import { readHappyCliRuntimeInputFreshness } from './cli_runtime_inputs.mjs';

test('Stack CLI readiness builds under the CLI output lock and reuses a current CLI without building',
  { skip: process.platform !== 'linux' }, async t => {
    const { root } = await createTempFixture(t, { prefix: 'happier-pm-cli-' });
    const cliDir = join(root, 'apps/cli');
    const lockPath = join(root, '.project/tmp/cli-dist-build.lock');
    const observedPath = join(root, 'compiler-boundary.json');
    await mkdir(dirname(lockPath), { recursive: true });
    await writeFile(join(root, 'package.json'), JSON.stringify({ private: true, packageManager: 'pnpm@12.14.0' }));
    await writeFile(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n');
    await writeFile(join(root, 'pnpm-lock.yaml'), '# fixture\n');
    for (const name of ['cli', 'ui', 'server']) {
      await mkdir(join(root, 'apps', name), { recursive: true });
      await writeFile(join(root, 'apps', name, 'package.json'), JSON.stringify({ name: `@happier-dev/${name}`, packageManager: 'pnpm@12.14.0' }));
    }
    // The package manager is the external build boundary. Its failure must reach the caller and free the lock.
    writeFakeBin({ root, name: 'pnpm', content: `#!${process.execPath}
import { mkdirSync, writeFileSync } from 'node:fs';
if (process.argv.includes('install')) {
  mkdirSync('node_modules', { recursive: true });
  writeFileSync('node_modules/.modules.yaml', 'layoutVersion: 5\\nnodeLinker: hoisted\\npackageManager: pnpm@12.14.0\\n');
} else if (process.argv.includes('--version')) console.log('12.14.0');
else if (process.argv.includes('build:prepared')) {
  writeFileSync(process.env.FIXTURE_OBSERVED, process.env.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_LEASES || '[]');
  console.error('fixture CLI compiler diagnostic'); process.exitCode = 7;
}
` });
    const api = join(root, 'api.mjs');
    await writeFile(api, `import { ensureCliBuilt } from ${JSON.stringify(new URL('./pm.mjs', import.meta.url).href)};
      try { console.log(JSON.stringify(await ensureCliBuilt(${JSON.stringify(cliDir)}, { buildCli: true, quiet: true }))); }
      catch ({ code, exitCode, message }) { console.log(JSON.stringify({ code, exitCode, message })); }`);
    const start = mode => startBuildProcess(t, process.execPath, [api], { cwd: cliDir, env: buildRunEnv({
      PATH: `${join(root, 'bin')}:${dirname(process.execPath)}:/usr/bin:/bin`, FIXTURE_OBSERVED: observedPath, CI: '',
      HAPPIER_STACK_CLI_BUILD_MODE: mode, HAPPIER_STACK_ENV_FILE: '', HAPPIER_STACK_PM_CACHE_BASE_DIR: '' }) });
    const result = run => JSON.parse(run.stdout().trim().split('\n').at(-1));

    const release = await holdBuildLock(t, lockPath);
    const waiting = start('always');
    await waiting.saw('publication lease is busy');
    assert.equal(existsSync(observedPath), false);
    await release();
    await waiting.exited;
    const failure = result(waiting);
    assert.deepEqual([failure.code, failure.exitCode], ['EEXIT', 7], waiting.stderr());
    assert.match(failure.message, /fixture CLI compiler diagnostic/);
    assert.ok(JSON.parse(await readFile(observedPath, 'utf8')).some(value => JSON.parse(value).path === lockPath));
    assert.equal(existsSync(lockPath), false);

    const entrypoint = join(cliDir, 'dist/index.mjs');
    await mkdir(dirname(entrypoint), { recursive: true });
    await writeFile(entrypoint, 'export const warm = true;\n');
    const { writeCliDistBuildManifest } = createRequire(import.meta.url)('../../../../../packages/cli-common/cliDistBuildManifest.cjs');
    writeCliDistBuildManifest(entrypoint, { inputFingerprint: (await readHappyCliRuntimeInputFreshness(cliDir)).fingerprint });
    await rm(observedPath);
    const warm = start('auto');
    await warm.exited;
    assert.deepEqual(result(warm), { built: false, current: true, reason: 'up_to_date' }, warm.stderr());
    assert.equal(existsSync(observedPath), false);
  });
