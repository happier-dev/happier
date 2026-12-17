// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseSourceReloadRefusalLine } from '../shared/source_reload_refusal.mjs';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { buildStackFixtureEnv } from '../../testkit/core/env_scope.mjs';

for (const disconnected of [false, true]) {
  test(`a placed reload reports its refusal ${disconnected ? 'after losing the output reader' : 'to its controller'}`, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-reload-output-' });
    const stackName = 'agent-qa-reload-output';
    const stackBaseDir = fixture.path(stackName);
    const env = buildStackFixtureEnv({ stripStackEnv: true, storageDir: fixture.root, stackName,
      extraEnv: { HAPPIER_STACK_RUNTIME_MODE: 'source-snapshot', HAPPIER_STACK_SOURCE_MIRROR: '1' } });
    const worker = spawn(process.execPath, [
      '--conditions=happier-source',
      `--import=${new URL('../../../bin/localSourceRuntimeBootstrap.mjs', import.meta.url).href}`,
      fileURLToPath(new URL('./prepareSourceRuntimeReload.mjs', import.meta.url)),
      '--worker', JSON.stringify({ stackName, stackBaseDir, repoDir: fixture.root,
        args: ['--no-ui', '--no-server', '--server-url=http://127.0.0.1:3005', '--no-daemon'] }),
    ], { env, stdio: ['ignore', 'ignore', 'pipe'] });
    const closed = once(worker, 'close');
    let stderr = '';
    if (disconnected) worker.stderr.destroy();
    else worker.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    assert.deepEqual(await closed, [1, null], stderr);

    const outcome = JSON.parse(await readFile(fixture.path(stackName, 'source-runtime/reload.json'), 'utf8'));
    assert.equal(outcome.status, 'failed');
    assert.equal(outcome.code, 'source_revision_required');
    await assert.rejects(readFile(fixture.path(stackName, 'source-runtime/start.pending.json')), { code: 'ENOENT' });
    if (!disconnected) {
      const refusal = stderr.split('\n').map(line => parseSourceReloadRefusalLine(line)).find(Boolean);
      assert.equal(refusal?.code, outcome.code, stderr);
    }
  });
}
