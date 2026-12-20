import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';

const preparationEntry = fileURLToPath(new URL('./remote_server_source_preparation.mjs', import.meta.url));

test('Server source preparation reports its declared renderer missing before test admission', async t => {
  const fixture = await createTempFixture(t);
  await mkdir(fixture.path('apps/server'), { recursive: true });
  await writeFile(fixture.path('apps/server/package.json'), JSON.stringify({
    scripts: { 'test:prepare': 'node ./scripts/preparePublicRendererAssets.mjs' },
  }));

  const result = spawnSync(process.execPath, [preparationEntry, fixture.root], { encoding: 'utf8' });

  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /ENOENT/u);
  assert.ok(result.stderr.includes('preparePublicRendererAssets.mjs'), result.stderr);
});

test('Server source preparation permits a checkout that does not declare the renderer', async t => {
  const fixture = await createTempFixture(t);
  await mkdir(fixture.path('apps/server'), { recursive: true });
  await writeFile(fixture.path('apps/server/package.json'), JSON.stringify({ scripts: {} }));

  const result = spawnSync(process.execPath, [preparationEntry, fixture.root], { encoding: 'utf8' });

  assert.equal(result.status, 0, result.stderr);
});
