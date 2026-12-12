// @happier-test-preparation source
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';

const launcher = fileURLToPath(new URL('./remote_validation_preparation.mjs', import.meta.url));

test('routed preparation retains a source-load failure and points to the isolated retry', async t => {
  const fixture = await createTempFixture(t);
  const producer = fixture.path('apps/ui/scripts/prepareUiBrowserBundles.mjs');
  await mkdir(dirname(producer), { recursive: true });
  await writeFile(producer, "import './unpublished-producer.mjs';\n");

  const result = spawnSync(process.execPath, [launcher, `--repo-dir=${fixture.root}`,
    '--component-relative-dir=apps/ui', '--validation-kind=source-test', '--focused-test'], { encoding: 'utf8' });

  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /ERR_MODULE_NOT_FOUND[\s\S]*unpublished-producer\.mjs/u);
  assert.match(result.stderr, /docs\/testing\.md#routed-development-worktrees/u);
  assert.match(result.stderr, /hstack-exec --repo/u);
});
