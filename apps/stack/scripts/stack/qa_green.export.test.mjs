// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { withPatchedProcessEnv } from '../testkit/core/env_scope.mjs';
import { ensureMinimalMonorepoLayout } from '../testkit/core/minimal_monorepo_layout.mjs';
import { withStackEnv } from './stack_environment.mjs';
import { createTempFixture } from '../testkit/core/temp_fixture.mjs';
import * as qa from './qa_green.mjs';

test('naming records a cut without proving it; candidate exports require a logged reason', async t => {
  const fixture = await createTempFixture(t, { prefix: 'qa-export-gate-' });
  const repoDir = fixture.path('repo'), stateDir = fixture.path('state');
  await mkdir(repoDir);
  const git = async (...args) => (await promisify(execFile)('git', ['-C', repoDir, ...args])).stdout.trim();
  await git('init', '--quiet');
  await git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'cut', '--quiet');
  const revision = await git('rev-parse', 'HEAD');
  await qa.nameQaCut({ repoDir, stateDir, ref: revision });
  assert.equal(await qa.isNamedQaCut({ stateDir, revision }), true);
  assert.equal(await qa.readQaGreen({ stateDir }), null);
  await qa.admitQaUiExport({ repoDir, stateDir, revision: { revision, overlayDigest: null } });
  await assert.rejects(qa.admitQaUiExport({ repoDir, stateDir, revision: { revision, overlayDigest: 'overlay' } }),
    error => error.code === 'source_ui_export_not_named_cut');
  await assert.rejects(qa.admitQaUiExport({ repoDir, stateDir, revision: { revision: 'f'.repeat(40) }, candidateReason: '  ' }),
    error => error.code === 'source_ui_export_not_named_cut');
  const logged = [];
  await qa.admitQaUiExport({ repoDir, stateDir, revision: { revision: 'f'.repeat(40) },
    candidateReason: 'approved candidate measurement', env: { USER: 'lane-test' }, log: line => logged.push(line) });
  const event = JSON.parse(logged[0]);
  assert.equal(event.requester, 'lane-test');
  assert.equal(event.revision, 'f'.repeat(40));
  assert.equal(event.reason, 'approved candidate measurement');
  await qa.nameQaCut({ repoDir, stateDir, ref: revision });
  assert.equal((await readFile(join(stateDir, 'checks.log'), 'utf8')).trim().split('\n').length, 1);
  await writeFile(join(stateDir, 'checks.log'), `2026-12-05 READY rev=${revision} phase=systemic_ruling\n`);
  assert.equal(await qa.isNamedQaCut({ stateDir, revision }), true);
});


test('temporary Stack reports typed export refusal and candidate admission through the real reload log', async t => {
  const fixture = await createTempFixture(t, { prefix: 'qa-export-reload-' });
  const repoDir = process.cwd(), stackBaseDir = fixture.path('stacks/qa');
  const env = { ...process.env, HAPPIER_STACK_STORAGE_DIR: fixture.path('stacks'), HAPPIER_STACK_STACK: 'qa',
    HAPPIER_STACK_SOURCE_TREES: '0', HAPPIER_STACK_SOURCE_OVERLAY: '', HAPPIER_STACK_QA_TRAIN: '0',
    HAPPIER_STACK_EXPO_SOURCE_STACK: '', HAPPIER_STACK_SOURCE_MIRROR: '0' };
  const { prepareSourceRuntimeReload } = await import('../runtime/launch/prepareSourceRuntimeReload.mjs');
  const options = { repoDir, stackBaseDir, stackName: 'qa', env,
    args: ['--no-dev-targets', '--no-server', '--server-url=http://127.0.0.1:3005', '--no-daemon', '--ui=export'] };
  await assert.rejects(prepareSourceRuntimeReload(options), error => error.code === 'source_ui_export_not_named_cut');
  const refusal = JSON.parse(await readFile(join(stackBaseDir, 'source-runtime/reload.json'), 'utf8'));
  assert.equal(refusal.code, 'source_ui_export_not_named_cut');
  const admitted = await prepareSourceRuntimeReload({ ...options,
    args: [...options.args, '--ui-export-candidate=approved owner-boundary smoke', '--ui-export-functional-qa'] });
  assert.equal(admitted.ui, null);
  const { readdir } = await import('node:fs/promises');
  const logs = await Promise.all((await readdir(join(stackBaseDir, 'logs'))).map(file => readFile(join(stackBaseDir, 'logs', file), 'utf8')));
  const event = logs.join('\n').split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line))
    .find(value => value.event === 'ui_export_candidate');
  assert.equal(event.reason, 'approved owner-boundary smoke');
  assert.equal(event.functionalQa, true);
  assert.match(event.revision, /^[a-f0-9]{40}$/);
  assert.ok(event.requester);
  const admission = await qa.admitQaUiExport({ repoDir, revision: { revision: event.revision },
    candidateReason: 'controller replay', env, log: () => {} });
  await prepareSourceRuntimeReload({ ...options, onHost: true, uiExportAdmission: admission });

  const stateDir = await qa.resolveQaGreenStateDir({ repoDir, env });
  await qa.nameQaCut({ repoDir, stateDir, ref: event.revision });
  await prepareSourceRuntimeReload({ ...options, args: [...options.args, `--rev=${event.revision}`] });
});

test('QA reload selects the proven cut when HEAD has advanced', async t => {
  const fixture = await createTempFixture(t, { prefix: 'qa-proven-reload-' });
  const repoDir = fixture.path('repo');
  const launcherDir = join(repoDir, 'apps/stack/scripts');
  await mkdir(launcherDir, { recursive: true });
  await writeFile(join(launcherDir, 'stack.mjs'), '');
  const git = async (...args) => (await promisify(execFile)('git', ['-C', repoDir, ...args])).stdout.trim();
  await git('init', '--quiet');
  await git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'proven cut', '--quiet');
  const revision = await git('rev-parse', 'HEAD');
  await git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'new HEAD', '--quiet');

  const stackName = 'disposable-qa';
  const stackBaseDir = fixture.path('stacks', stackName);
  const env = { ...process.env, HAPPIER_STACK_STORAGE_DIR: fixture.path('stacks'), HAPPIER_STACK_STACK: stackName,
    HAPPIER_STACK_SOURCE_TREES: '0', HAPPIER_STACK_SOURCE_OVERLAY: '', HAPPIER_STACK_QA_TRAIN: '',
    HAPPIER_STACK_QA_DAEMON_TARGETS: 'nl1,nl3', HAPPIER_STACK_EXPO_SOURCE_STACK: '', HAPPIER_STACK_SOURCE_MIRROR: '0' };
  const stateDir = await qa.resolveQaGreenStateDir({ repoDir, env });
  await qa.nameQaCut({ repoDir, stateDir, ref: revision });
  await writeFile(join(stateDir, 'green.json'), JSON.stringify({ revision, checkedAt: '2026-12-06T00:00:00Z' }));
  const { prepareSourceRuntimeReload } = await import('../runtime/launch/prepareSourceRuntimeReload.mjs');
  const options = { repoDir, stackBaseDir, stackName, env,
    args: ['--no-dev-targets', '--no-server', '--server-url=http://127.0.0.1:3005', '--no-daemon', '--ui=export'] };
  await assert.rejects(prepareSourceRuntimeReload({ ...options, args: [...options.args, '--rev=HEAD'] }),
    { code: 'source_ui_export_not_named_cut' });
  await prepareSourceRuntimeReload(options);
});


test('named candidate reload uses the configured launcher tooling with a sparse source checkout', async t => {
  const fixture = await createTempFixture(t, { prefix: 'qa-export-sparse-source-' });
  const toolingRoot = fileURLToPath(new URL('../../../../', import.meta.url));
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
  await git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'source', '--quiet');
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
  const { prepareSourceRuntimeReload } = await import('../runtime/launch/prepareSourceRuntimeReload.mjs');
  await withStackEnv({ stackName, reconcileDaemonRuntimeState: false, extraEnv: { NODE_OPTIONS: '' },
    fn: ({ env }) => prepareSourceRuntimeReload({ stackName, stackBaseDir, repoDir: env.HAPPIER_STACK_REPO_DIR, env,
      args: ['--no-dev-targets', '--no-server', '--server-url=http://127.0.0.1:3005', '--no-daemon',
        `--rev=${revision}`, '--ui=export', '--ui-export-candidate=sparse source owner-boundary smoke', '--ui-export-functional-qa'],
    }),
  });
  const outcome = JSON.parse(await readFile(join(stackBaseDir, 'source-runtime/reload.json'), 'utf8'));
  assert.equal(outcome.status, 'ready');
  assert.ok((await readFile(outcome.logPath, 'utf8')).includes(`"revision":"${revision}"`));
});
