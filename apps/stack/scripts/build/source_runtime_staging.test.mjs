// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs, { existsSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { mkdir, readdir, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { createTempFixture } from '../testkit/core/temp_fixture.mjs';
import * as owner from './build_source_runtime.mjs';

test('the next source preparation reaps abandoned stages but preserves live owners and recent allocations',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-interrupted-staging-' });
    const readFileSync = fs.readFileSync;
    fs.readFileSync = (path, ...args) => /^\/proc\/\d+\/environ$/.test(String(path)) ? '' : readFileSync(path, ...args);
    syncBuiltinESMExports();
    t.after(() => { fs.readFileSync = readFileSync; syncBuiltinESMExports(); });
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
    const names = ['shared-inputs-legacy', 'revision-2147483647-orphan', `shared-inputs-${process.pid}-live`, 'shared-inputs-recent', 'unrelated'];
    for (const name of names) {
      await mkdir(fixture.path(name));
      await writeFile(fixture.path(name, 'input'), 'payload');
      if (name !== 'shared-inputs-recent') {
        await utimes(fixture.path(name, 'input'), old, old);
        await utimes(fixture.path(name), old, old);
      }
    }
    await owner.withSourceRuntimeStaging(fixture.root, async allocate => {
      assert.equal(existsSync(fixture.path(names[0])), false, 'legacy interrupted capture is reclaimed at entry');
      assert.equal(existsSync(fixture.path(names[1])), false, 'dead revision descriptor stage is reclaimed');
      for (const name of names.slice(2)) assert.equal(existsSync(fixture.path(name)), true, name);
      assert.match(await allocate('shared-inputs-'), new RegExp(`shared-inputs-${process.pid}-`), 'new allocations identify their process owner');
    });
  });

test('shared staging is removed on success, failure, and explicit worker exit', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-staging-cleanup-' });
  for (const failure of [false, true]) {
    const work = owner.withSourceRuntimeStaging(fixture.root, async allocate => {
      const directory = await allocate('shared-inputs-');
      await writeFile(join(directory, 'input'), 'payload');
      if (failure) throw new Error('capture failed');
      return 42;
    });
    if (failure) await assert.rejects(work, /capture failed/);
    else assert.equal(await work, 42);
    assert.deepEqual(await readdir(fixture.root), []);
  }
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { withSourceRuntimeStaging } from ${JSON.stringify(new URL('./build_source_runtime.mjs', import.meta.url).href)};
    await withSourceRuntimeStaging(${JSON.stringify(fixture.root)}, async allocate => {
      await allocate('shared-inputs-');
      process.exit(23);
    });
  `], { encoding: 'utf8' });
  assert.equal(result.status, 23, result.stderr);
  assert.deepEqual(await readdir(fixture.root), []);
  if (process.platform !== 'win32') {
    for (const existingHandler of [false, true]) {
      const interrupted = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { withSourceRuntimeStaging } from ${JSON.stringify(new URL('./build_source_runtime.mjs', import.meta.url).href)};
      if (${existingHandler}) process.once('SIGTERM', () => process.exit(27));
      await withSourceRuntimeStaging(${JSON.stringify(fixture.root)}, async allocate => {
        await allocate('shared-inputs-');
        process.kill(process.pid, 'SIGTERM');
        await new Promise(() => setInterval(() => {}, 1000));
      });
      `], { encoding: 'utf8' });
      if (existingHandler) assert.equal(interrupted.status, 27, interrupted.stderr);
      else assert.equal(interrupted.signal, 'SIGTERM', interrupted.stderr);
      assert.deepEqual(await readdir(fixture.root), [], 'signal exit also releases staging');
    }
  }
});
