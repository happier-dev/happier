// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { createTempFixture } from '../testkit/core/temp_fixture.mjs';
import * as owner from './build_source_runtime.mjs';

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
