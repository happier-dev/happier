// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import test from 'node:test';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { inspectDependencyRefresh, markDependencyMutation, publishDependencyRefreshMarker, withDependencyConsumption,
  withDependencyRefreshLock } from '../proc/dependency_refresh.mjs';

for (const mode of ['uninstalled', 'borrowed', 'different-basis', 'borrowed-refresh']) {
  test(`external Protocol preparation releases lender custody during ${mode} build`, async t => {
    const { root } = await createTempFixture(t, { prefix: 'hstack-protocol-lease-' });
    const lender = join(root, 'lender');
    const repository = join(root, 'target');
    const env = { ...process.env, HAPPIER_STACK_HOME_DIR: join(root, 'home'),
      HAPPIER_STACK_STORAGE_DIR: join(root, 'storage'), HAPPIER_STACK_SKIP_REFRESH_DEPS: '1' };
    for (const repo of [lender, repository]) {
      await mkdir(join(repo, 'packages/protocol/scripts'), { recursive: true });
      await writeFile(join(repo, 'package.json'), '{"private":true,"packageManager":"pnpm@12.14.0"}');
      await writeFile(join(repo, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n');
      await writeFile(join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
      await writeFile(join(repo, 'packages/protocol/package.json'), '{"name":"@happier-dev/protocol","type":"module"}');
    }
    const tool = join(lender, 'node_modules/generator-tool');
    await mkdir(tool, { recursive: true });
    await writeFile(join(tool, 'package.json'), '{"type":"module","exports":"./index.js"}');
    await writeFile(join(tool, 'index.js'), 'export const ready = "lender";');
    const { installIdentity } = await inspectDependencyRefresh({ installDir: lender, env });
    await publishDependencyRefreshMarker({ installDir: lender, identity: installIdentity });
    if (mode !== 'uninstalled') await symlink(join(lender, 'node_modules'), join(repository, 'node_modules'), 'dir');
    if (mode === 'different-basis') {
      await writeFile(join(repository, 'pnpm-lock.yaml'), 'lockfileVersion: 9\nsettings: {}\n');
      // Only the external installer is a fixture; all custody and mounting is real.
      const bin = join(root, 'bin');
      await mkdir(bin);
      await writeFile(join(bin, 'pnpm'), `#!${process.execPath}
        const fs = require('node:fs');
        if (process.argv.includes('--version')) { console.log('12.14.0'); process.exit(0); }
        if (!process.argv.includes('install')) process.exit(8);
        fs.mkdirSync('node_modules/generator-tool', { recursive: true });
        fs.writeFileSync('node_modules/generator-tool/package.json', '{"type":"module","exports":"./index.js"}');
        fs.writeFileSync('node_modules/generator-tool/index.js', 'export const ready = "basis";');
      `, { mode: 0o755 });
      env.PATH = bin + delimiter + process.env.PATH;
      env.npm_execpath = '';
    }
    await writeFile(join(repository, 'packages/protocol/scripts/generate-exports.mjs'), `
      import { once } from 'node:events';
      import { ready } from 'generator-tool';
      export async function prepareProtocolExports() {
        process.send({ ready });
        await once(process, 'message');
      }
    `);
    const entry = new URL('./native_execution_projection.mjs', import.meta.url).href;
    const child = spawn(process.execPath, ['--input-type=module', '-e', `
      import { prepareCommandProtocolExports } from ${JSON.stringify(entry)};
      try { await prepareCommandProtocolExports(${JSON.stringify({ repository, executorRepository: lender })}); }
      catch (error) { process.send({ error: error.code ?? error.message }); process.exitCode = 1; }
      finally { process.disconnect(); }
    `], { env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    const exited = once(child, 'exit');
    const [message] = await once(child, 'message');
    const changed = mode === 'borrowed-refresh';
    const failure = changed ? once(child, 'message') : null;
    try {
      assert.deepEqual(message, { ready: mode === 'different-basis' ? 'basis' : 'lender' }, stderr);
      // Same boundary that refuses commit freshness and routed test admission.
      await withDependencyConsumption({ installDir: lender, env, wait: false }, async () => {});
      // A real refresh can acquire custody before the target build completes.
      await withDependencyRefreshLock({ installDir: lender, env, wait: false }, async () => {
        if (changed) await markDependencyMutation({ installDir: lender, env });
      });
    } finally {
      child.send('finish');
      const [code] = await exited;
      assert.equal(code, changed ? 1 : 0, stderr);
    }
    if (failure) assert.deepEqual((await failure)[0], { error: 'BUILD_INPUTS_CHANGED' });
    assert.equal(await readFile(join(tool, 'index.js'), 'utf8'), 'export const ready = "lender";');
  });
}
