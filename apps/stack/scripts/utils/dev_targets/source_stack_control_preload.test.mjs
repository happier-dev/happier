// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { buildRemoteExecCommand, resolveRemoteCommandPolicy } from './remote_commands.mjs';
import { createRemoteStackControlPreparation } from './source_stack_control.mjs';
import { defaultSpawnProcess } from './executor.mjs';
import { inspectDependencyInputs, publishDependencyRefreshMarker } from '../proc/dependency_refresh.mjs';
import { REVISION_DEPENDENCIES_MISMATCH_CODE } from '../../build/source_revision_install.mjs';

const execFileAsync = promisify(execFile);

test('a pinned preparation worker loads the committed entry and preload before reading the moving product checkout', { skip: process.platform === 'win32' }, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-source-control-' });
  const entry = './apps/stack/scripts/runtime/launch/prepareSourceRuntimeReload.mjs';
  const bootstrap = 'apps/stack/bin/localSourceRuntimeBootstrap.mjs';
  const mirror = fixture.path('mirror');
  const toolingRoot = fixture.path('committed');
  const paths = [
    ['mirror', bootstrap, 'const = movingBootstrap;\n'],
    ['mirror', entry, 'const = movingWorker;\n'],
    ['committed', bootstrap, 'globalThis.loadedCommittedPreload = true;\n'],
    ['committed', entry, `
      import assert from 'node:assert/strict';
      import { fileURLToPath } from 'node:url';
      assert.equal(process.argv[1], fileURLToPath(import.meta.url));
      assert.equal(process.argv[2], '--worker');
      assert.equal(globalThis.loadedCommittedPreload, true);
      console.log(JSON.parse(process.argv[3]).repoDir);
    `],
  ];
  for (const [tree, relative, contents] of paths) {
    const path = fixture.path(tree, relative);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, contents);
  }
  for (const tree of [mirror, toolingRoot]) {
    for (const source of ['remote_execution_custody.sh', 'native_execution_signals.sh',
      '../proc/native_process_identity.sh', '../proc/native_process_priority.sh']) {
      const path = resolve(tree, 'apps/stack/scripts/utils/dev_targets', source);
      await mkdir(dirname(path), { recursive: true });
      await copyFile(new URL(source, import.meta.url), path);
    }
  }
  const target = { name: 'local', platform: 'linux', repoDir: mirror, cliHomeDir: fixture.path('home') };
  const commandArgs = [process.execPath, '--conditions=happier-source',
    `--import=./${bootstrap}`, entry, '--worker', JSON.stringify({ repoDir: mirror })];
  const commandPolicy = resolveRemoteCommandPolicy(commandArgs, { cwd: mirror, repoRoot: mirror });
  const command = buildRemoteExecCommand(target, { executionId: 'pinned-prepare-test', toolingRepoDir: toolingRoot,
    commandArgs, commandPolicy });
  const launched = await execFileAsync('bash', ['-c', command], { env: { ...process.env, NODE_OPTIONS: '' } });
  assert.equal(launched.stdout.trim(), mirror);
});

test('placed tooling refuses an absent exact publication, then holds the shared snapshot through preparation',
  { skip: process.platform === 'win32' }, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-source-control-install-' });
  const repoDir = fixture.path('repository');
  const source = fileURLToPath(new URL('../../../../../', import.meta.url));
  const dependencies = 'node_modules/tooling-fixture/index.mjs';
  const write = async (path, contents) => {
    const file = join(repoDir, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, contents);
  };
  await write('package.json', '{"name":"tooling-fixture","private":true,"packageManager":"pnpm@10.33.0"}');
  await write('pnpm-workspace.yaml', 'packages: []\n');
  await write('pnpm-lock.yaml', "lockfileVersion: '9.0'\n");
  await write('.gitignore', 'node_modules\n');
  await write(dependencies, 'export const witness = "installed";\n');
  for (const path of ['apps/stack/scripts/build', 'apps/stack/scripts/utils', 'packages/cli-common',
    'scripts/workspaces', 'apps/server/scripts/prismaInstallLayout.mjs',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs', '.github/feature-policy']) {
    await cp(join(source, path), join(repoDir, path), { recursive: true,
      filter: file => !/[/\\](?:node_modules|dist|\.git)(?:[/\\]|$)|\.test\./.test(file) });
  }
  const git = (...args) => execFileAsync('git', ['-C', repoDir, ...args]);
  await git('init', '--quiet');
  await git('add', '.');
  await git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'fixture');
  const revision = (await git('rev-parse', 'HEAD')).stdout.trim();
  const target = { name: 'loopback', platform: 'posix', ssh: 'loopback', repoDir, cliHomeDir: fixture.path('state') };
  const env = { ...process.env, NODE_OPTIONS: '' };
  const start = () => createRemoteStackControlPreparation({ repoDir, stackBaseDir: fixture.path('controller'),
    stackName: 'disposable', revision, env, signal: new AbortController().signal }, {
    async runProcess({ args }) {
      await execFileAsync('bash', ['-c', args.at(-1)], { cwd: fixture.root, env });
      return { code: 0 };
    },
    spawnProcess(options) {
      return defaultSpawnProcess({ ...options, command: 'bash', args: ['-c', options.args.at(-1)], persistOutput: false });
    },
    async transferFile({ localPath, remotePath }) { await copyFile(localPath, remotePath); },
  });
  const identity = (await inspectDependencyInputs({ installDir: repoDir })).installIdentity;
  const refused = start();
  try {
    await assert.rejects(refused.toolingRoot(target), { code: REVISION_DEPENDENCIES_MISMATCH_CODE,
      dependencyIdentity: identity, reason: 'tooling_dependencies_unavailable' });
  } finally { await refused.close(); }

  await publishDependencyRefreshMarker({ installDir: repoDir, identity });
  const preparation = start();
  try {
    const [root, second] = await Promise.all([preparation.toolingRoot(target), preparation.toolingRoot(target)]);
    assert.equal(root, second);
    assert.match(await readFile(join(root, dependencies), 'utf8'), /installed/);
    const installDir = fixture.path('state/stack-state/source-revision-trees/installs', identity);
    assert.ok((await readdir(`${installDir}.refs`)).length > 0);
    assert.match(await readFile(join(root, 'packages/protocol/src/features/embeddedFeaturePolicies.generated.ts'), 'utf8'),
      /EMBEDDED_FEATURE_BUILD_POLICY_RAW/);
  } finally { await preparation.close(); }
  assert.equal((await readdir(fixture.path('state/stack-state'))).some(path => path.startsWith('source-tooling-')), false);
});
