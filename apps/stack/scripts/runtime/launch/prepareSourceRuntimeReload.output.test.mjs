// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { parseSourceReloadRefusalLine } from '../shared/source_reload_refusal.mjs';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { buildStackFixtureEnv, withPatchedProcessEnv } from '../../testkit/core/env_scope.mjs';
import { ensureMinimalMonorepoLayout } from '../../testkit/core/minimal_monorepo_layout.mjs';
import { withStackEnv } from '../../stack/stack_environment.mjs';

const toolingRoot = fileURLToPath(new URL('../../../../../', import.meta.url));

for (const disconnected of [false, true]) {
  test(`a placed reload reports its refusal ${disconnected ? 'after losing the output reader' : 'to its controller'}`, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-reload-output-' });
    const stackName = 'agent-qa-reload-output';
    const stackBaseDir = fixture.path(stackName);
    await ensureMinimalMonorepoLayout(fixture.root);
    const env = buildStackFixtureEnv({ stripStackEnv: true, storageDir: fixture.root, stackName,
      extraEnv: {
        HAPPIER_STACK_RUNTIME_MODE: 'source-snapshot',
        HAPPIER_STACK_SOURCE_MIRROR: '1',
        HAPPIER_STACK_COMMITTED_TOOLING_REPO: toolingRoot,
        HAPPIER_STACK_TOOLING_PACKAGES: 'live',
      } });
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

test('a web export reload uses the configured launcher tooling with a sparse source checkout', async t => {
  const fixture = await createTempFixture(t, { prefix: 'qa-export-sparse-source-' });
  const repoDir = fixture.path('sparse-source');
  const stackName = 'qa-sparse-export';
  const storageDir = fixture.path('stacks');
  const stackBaseDir = join(storageDir, stackName);
  await ensureMinimalMonorepoLayout(repoDir);
  await mkdir(join(repoDir, 'apps/stack/scripts'), { recursive: true });
  await writeFile(join(repoDir, 'apps/stack/scripts/stack.mjs'), 'export {};');
  await mkdir(join(repoDir, 'packages/cli-common'), { recursive: true });
  for (const name of ['registerSourceRuntime.mjs', 'tsx-esbuild-proxy.cjs', 'sourceRuntimeEntries.mjs', 'sourceRuntimeDependencies.mjs',
    'cliRuntimeSidecars.mjs', 'packageExportMatch.cjs']) {
    await cp(join(toolingRoot, 'packages/cli-common', name), join(repoDir, 'packages/cli-common', name));
  }
  const git = async (...args) => (await promisify(execFile)('git', ['-C', repoDir, ...args])).stdout.trim();
  await git('init', '--quiet');
  await git('add', 'pnpm-workspace.yaml');
  await git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'source', '--quiet');
  const revision = await git('rev-parse', 'HEAD');
  await mkdir(stackBaseDir, { recursive: true });
  await writeFile(join(stackBaseDir, 'env'), [
    `HAPPIER_STACK_REPO_DIR=${repoDir}`,
    `HAPPIER_STACK_COMMITTED_TOOLING_REPO=${toolingRoot}`,
    'HAPPIER_STACK_SOURCE_TREES=0',
    '',
  ].join('\n'));
  withPatchedProcessEnv(t, {
    HAPPIER_STACK_HOME_DIR: fixture.path('home'),
    HAPPIER_STACK_STORAGE_DIR: storageDir,
    HAPPIER_STACK_STACK: null,
    HAPPIER_STACK_ENV_FILE: null,
    HAPPIER_STACK_REPO_DIR: toolingRoot,
    HAPPIER_STACK_COMMITTED_TOOLING_REPO: null,
  });
  const { prepareSourceRuntimeReload } = await import('./prepareSourceRuntimeReload.mjs');
  await withStackEnv({ stackName, reconcileDaemonRuntimeState: false, extraEnv: { NODE_OPTIONS: '' },
    fn: ({ env }) => prepareSourceRuntimeReload({ stackName, stackBaseDir, repoDir: env.HAPPIER_STACK_REPO_DIR, env,
      args: ['--no-dev-targets', '--no-server', '--server-url=http://127.0.0.1:3005', '--no-daemon',
        `--rev=${revision}`, '--ui=export', '--ui-export-functional-qa'],
    }),
  });
  const outcome = JSON.parse(await readFile(join(stackBaseDir, 'source-runtime/reload.json'), 'utf8'));
  assert.equal(outcome.status, 'ready');
  assert.ok((await readFile(outcome.logPath, 'utf8')).includes(`source revision ${revision}`));
});
