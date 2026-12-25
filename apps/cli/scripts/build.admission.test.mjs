import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withWorkspaceBundleLock } from '../../../scripts/workspaces/workspaceBundleLock.mjs';
import { buildRunEnv, holdBuildLock, startBuildProcess } from '../../stack/scripts/testkit/core/build_lock_fixture.mjs';
import { createTempFixture } from '../../stack/scripts/testkit/core/temp_fixture.mjs';

async function createCliFixture(t) {
  const { root } = await createTempFixture(t, { prefix: 'happier-cli-dist-' });
  const packageRoot = join(root, 'apps/cli');
  const lockPath = join(root, '.project/tmp/cli-dist-build.lock');
  await Promise.all([mkdir(join(packageRoot, 'src'), { recursive: true }), mkdir(dirname(lockPath), { recursive: true })]);
  await writeFile(join(root, 'package.json'), '{"private":true}\n');
  await writeFile(join(root, 'pnpm-lock.yaml'), '# fixture\n');
  await writeFile(join(root, 'pnpm-workspace.yaml'), 'packages: []\n');
  await writeFile(join(packageRoot, 'package.json'), JSON.stringify({
    name: '@happier-dev/cli-build-fixture', version: '0.0.0', type: 'module', main: './dist/index.mjs', module: './dist/index.mjs',
  }));
  await writeFile(join(packageRoot, 'src/index.ts'), 'export const published = true;\n');
  await writeFile(join(packageRoot, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, types: [] } }));
  const api = join(root, 'api.mjs');
  await writeFile(api, `import { buildCliDist } from ${JSON.stringify(new URL('./build.mjs', import.meta.url).href)};
    try { await buildCliDist(); } catch (error) { console.error(error.message); process.exitCode = error.exitCode ?? 1; }`);
  const start = (extraEnv = {}, args = [api]) => startBuildProcess(t, process.execPath, args, { cwd: packageRoot,
    env: buildRunEnv({ CI: '', HAPPIER_CLI_BUILD_OUTPUT_DIR: '', HAPPIER_WORKSPACE_BUILD_MODE: 'source-dev',
      npm_lifecycle_event: 'build', ...extraEnv }) });
  return { root, packageRoot, lockPath, start };
}

test('a CLI build waits for the output lock, publishes, and keeps the last good output when it fails or is cancelled',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await createCliFixture(t);
    const output = join(fixture.packageRoot, 'dist/index.mjs');
    let release = await holdBuildLock(t, fixture.lockPath);
    const waiting = fixture.start();
    await waiting.saw('publication lease is busy');
    assert.equal(existsSync(output), false);
    await release();
    assert.deepEqual(await waiting.exited, { status: 0, signal: null }, waiting.stderr());
    const lastGood = await readFile(output, 'utf8');
    assert.match(lastGood, /published = true/);
    assert.equal(existsSync(fixture.lockPath), false);

    await writeFile(join(fixture.packageRoot, 'src/index.ts'), 'export const = ;\n');
    const failed = fixture.start();
    assert.deepEqual(await failed.exited, { status: 1, signal: null }, failed.stderr());
    assert.equal(await readFile(output, 'utf8'), lastGood);
    assert.equal(existsSync(fixture.lockPath), false);

    release = await holdBuildLock(t, fixture.lockPath);
    const cancelled = fixture.start({ npm_lifecycle_event: 'prepack' });
    await cancelled.saw('publication lease is busy');
    process.kill(-cancelled.child.pid, 'SIGTERM');
    assert.notEqual((await cancelled.exited).status, 0);
    await release();
    assert.equal(await readFile(output, 'utf8'), lastGood);
  });

test('the CLI publisher refuses to run without the lock of its own output', { skip: process.platform !== 'linux' }, async t => {
  const fixture = await createCliFixture(t);
  const args = [fileURLToPath(new URL('./build.mjs', import.meta.url)), '--happier-cli-dist-build-worker', '{}'];
  const refuses = async heldLockValue => {
    const run = fixture.start({ HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD: heldLockValue }, args);
    assert.deepEqual(await run.exited, { status: 1, signal: null }, run.stderr());
    assert.match(run.stderr(), /requires its authenticated inherited CLI publication lease/);
  };
  await refuses('');
  await refuses('forged-lease');
  await withWorkspaceBundleLock(({ heldLockValue }) => refuses(heldLockValue), { lockPath: join(fixture.root, 'unrelated.lock'), env: {} });
  assert.equal(existsSync(join(fixture.packageRoot, 'dist')), false);
});
