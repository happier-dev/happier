import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { constants } from 'node:fs';
import { chmod, copyFile, mkdir, open, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import test from 'node:test';
import { createTempFixture } from './testkit/core/temp_fixture.mjs';

const repoRoot = resolve(import.meta.dirname, '..', '..', '..');

test('hstack-exec refuses a host pin without explicit override', { skip: process.platform === 'win32' }, () => {
  for (const target of [['--target=long'], ['--target', 'long']]) {
    const result = spawnSync('/bin/sh', [join(repoRoot, 'apps/stack/bin/hstack-exec'), ...target, '--', 'true'],
      { cwd: repoRoot, encoding: 'utf8' });
    assert.equal(result.status, 64, result.stderr);
    assert.match(result.stderr, /automatic dispatcher/u);
  }
});

test('local sibling bootstrap receives the cwd relative to the selected checkout', { skip: process.platform === 'win32' }, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-sibling-policy-' });
  const primary = fixture.path('primary');
  const sibling = fixture.path('lane');
  const bin = join(primary, 'apps/stack/bin');
  await mkdir(bin, { recursive: true });
  const launcher = join(bin, 'hstack-exec');
  await copyFile(join(repoRoot, 'apps/stack/bin/hstack-exec'), launcher);
  await symlink(join(repoRoot, 'apps/stack/scripts'), join(primary, 'apps/stack/scripts'), 'dir');
  const bootstrap = join(sibling, 'apps/stack/scripts/utils/dev_targets/remote_dependency_bootstrap.mjs');
  await mkdir(dirname(bootstrap), { recursive: true });
  await writeFile(join(sibling, 'package.json'), '{}');
  await writeFile(bootstrap, `
    console.log(JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }));
    process.exitCode = 42;
  `);
  const env = { ...process.env };
  delete env.HAPPIER_HSTACK_EXECUTION;
  delete env.HAPPIER_DEV_TARGET_EXECUTION;
  for (const component of ['', 'apps/stack']) {
    const cwd = join(sibling, component);
    const result = spawnSync('/bin/sh', [launcher, `--repo=${sibling}`, '--local',
      '--local-reason=local path fixture', '--', 'pwd'], { cwd, env, encoding: 'utf8' });
    assert.equal(result.status, 42, result.stderr);
    const invocation = JSON.parse(result.stdout);
    assert.equal(invocation.cwd, cwd);
    assert.ok(invocation.args.includes(`--repo-dir=${sibling}`));
    assert.ok(invocation.args.includes(`--component-relative-dir=${component}`), JSON.stringify(invocation));
    await writeFile(join(cwd, 'source.txt'), 'lane source\n');
    const read = spawnSync('/bin/sh', [launcher, `--repo=${sibling}`, '--local',
      '--local-reason=read lane source', '--', 'cat', 'source.txt'], { cwd, env, encoding: 'utf8' });
    assert.equal(read.status, 0, read.stderr);
    assert.equal(read.stdout, 'lane source\n');
    const installed = join(cwd, 'node_modules/typescript');
    await mkdir(installed, { recursive: true });
    await writeFile(join(installed, 'package.json'), '{}');
    for (const [dir, file] of [[cwd, 'node_modules/typescript/package.json'], [installed, 'package.json']]) {
      const dependency = spawnSync('/bin/sh', [launcher, `--repo=${sibling}`, '--local',
        '--local-reason=read installed package', '--', 'cat', file], { cwd: dir, env, encoding: 'utf8' });
      assert.equal(dependency.status, 42, dependency.stderr);
    }
  }
});

test('ordinary literal tests capture sparse lane source from both launcher entry points', { skip: process.platform !== 'linux' }, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-sparse-focused-' });
  const primary = fixture.path('primary');
  const sparse = fixture.path('lane');
  const tests = ['apps/ui/sources/a.test.tsx', 'apps/cli/src/b.test.ts'];
  for (const checkout of [primary, sparse]) {
    const bin = join(checkout, 'apps/stack/bin');
    await mkdir(bin, { recursive: true });
    await copyFile(join(repoRoot, 'apps/stack/bin/hstack-exec'), join(bin, 'hstack-exec'));
    await symlink(join(repoRoot, 'apps/stack/scripts'), join(checkout, 'apps/stack/scripts'), 'dir');
    await symlink(join(repoRoot, 'scripts'), join(checkout, 'scripts'), 'dir');
    await writeFile(join(checkout, 'package.json'), '{"private":true,"packageManager":"pnpm@12.28.0"}\n');
    for (const file of tests) {
      await mkdir(dirname(join(checkout, file)), { recursive: true });
      await writeFile(join(checkout, file), 'export {};\n');
    }
    await writeFile(join(checkout, 'apps/ui/package.json'), '{"name":"@happier-dev/ui"}\n');
    await writeFile(join(checkout, 'apps/cli/package.json'), '{"name":"@happier-dev/cli"}\n');
    const git = (...args) => {
      const result = spawnSync('git', args, { cwd: checkout, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    git('init', '-q');
    git('add', '--', ...tests);
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Fixture source');
    if (checkout === sparse) git('sparse-checkout', 'set', 'apps');
  }
  await writeFile(join(sparse, tests[0]), 'export const sparseEdit = true;\n');

  const config = fixture.path('execution.json');
  await writeFile(config, JSON.stringify({ version: 3,
    targets: [{ name: 'fixture', platform: 'posix', ssh: 'fixture.invalid',
      repoDir: '/var/tmp/fixture/repo', cliHomeDir: '/var/tmp/fixture/cli' }],
    commandExecution: { mode: 'auto', targets: ['fixture'], includeLocal: false, fallback: 'error' },
  }));
  const fakeBin = fixture.path('bin');
  await mkdir(fakeBin);
  await writeExecutable(join(fakeBin, 'ssh'), '#!/bin/sh\nexit 255\n');
  // Resolve the test fixture's symlinked entry points. Their main checks
  // compare argv[1] against the real, checked-in module path.
  await writeExecutable(join(fakeBin, 'node'), `#!/bin/sh
case "$1" in /*.mjs) entry=$(realpath -- "$1") || exit $?; shift; set -- "$entry" "$@" ;; esac
exec ${JSON.stringify(process.execPath)} "$@"
`);
  const env = { ...process.env, HAPPIER_EXEC_CONFIG_PATH: config,
    HAPPIER_STACK_STORAGE_DIR: fixture.path('storage'), HAPPIER_HSTACK_DISPATCH_CONTROL: '1',
    HAPPIER_COMMIT_TYPECHECK_WORKERS: 'missing', PATH: `${fakeBin}:${process.env.PATH}` };
  for (const key of ['CI', 'HAPPIER_HSTACK_EXECUTION', 'HAPPIER_DEV_TARGET_EXECUTION', 'HAPPIER_PREFERRED_EXECUTION',
    'HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT', 'HAPPIER_HEAVYWEIGHT_ADMISSION_TOKEN']) delete env[key];
  for (const [launcher, cwd, args, relativeFile] of [
    [join(primary, 'apps/stack/bin/hstack-exec'), primary, [`--repo=${sparse}`, '--cwd=apps/cli'], 'src/b.test.ts'],
    ['../stack/bin/hstack-exec', join(sparse, 'apps/ui'), [], 'sources/a.test.tsx'],
    ['../stack/bin/hstack-exec', join(sparse, 'apps/ui'), [`--repo=${sparse}`], 'sources/a.test.tsx'],
  ]) {
    const result = spawnSync('/bin/sh', [launcher, ...args, '--', 'pnpm', 'exec', 'vitest', 'run', relativeFile],
      { cwd, env, encoding: 'utf8' });
    const tree = /HSTACK_FOCUSED_WORKTREE base=[a-f0-9]+ tree=([a-f0-9]+)/u.exec(result.stderr)?.[1];
    assert.ok(tree, `${launcher} ${args.join(' ')}\n${result.stdout}\n${result.stderr}`);
    const edit = spawnSync('git', ['show', `${tree}:${tests[0]}`], { cwd: sparse, env, encoding: 'utf8' });
    assert.equal(edit.stdout, 'export const sparseEdit = true;\n', edit.stderr);
  }
});

async function writeExecutable(path, contents) {
  await writeFile(path, contents, 'utf8');
  await chmod(path, 0o755);
}

function waitForText(state, text, timeoutMs = 5_000) {
  if (state.output.includes(text)) return Promise.resolve();
  return new Promise((resolvePromise, reject) => {
    const started = Date.now();
    const check = () => {
      if (state.output.includes(text)) {
        resolvePromise();
        return;
      }
      if (Date.now() - started >= timeoutMs) {
        reject(new Error(`timed out waiting for ${JSON.stringify(text)}; output=${JSON.stringify(state.output)} error=${JSON.stringify(state.error)}`));
        return;
      }
      setTimeout(check, 10);
    };
    check();
  });
}

async function assertControlDispatch(t, { cancel = false } = {}) {
  const fixture = await createTempFixture(t, { prefix: 'hstack-control-dispatch-' });
  const bin = fixture.path('bin');
  const machineHome = fixture.path('machine-home');
  const stackStorage = fixture.path('stacks');
  await mkdir(bin, { recursive: true });
  await mkdir(machineHome, { recursive: true });
  await mkdir(stackStorage, { recursive: true });
  await mkdir(fixture.path('stacks/mutagen/data'), { recursive: true });
  await mkdir(fixture.path('stacks/mutagen/openssh'), { recursive: true });

  await writeExecutable(fixture.path('bin/mutagen'), `#!/bin/sh
case "$*" in
  sync\\ list*) printf '%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0|WatchModeWatch|WatchModeWatch|proj\\n' "$3" ;;
esac
exit 0
`);
  await writeExecutable(fixture.path('bin/ssh'), `#!/bin/sh
case "$*" in
  *getconf*) printf '8 12 0.9 22000000 20 0 28000000 30000000 0 0 0 0 0 0 linux\\n' ;;
  *'&& command -v '*) exit 0 ;;
  *'-O check'*) exit 1 ;;
  *'-MNf'*) exit 1 ;;
  *) remote_command=; for argument do remote_command=$argument; done; exec /bin/bash -lc "$remote_command" ;;
esac
`);

  const configPath = fixture.path('config.json');
  await writeFile(configPath, JSON.stringify({ version: 1, targets: [] }), 'utf8');
  const projectionPath = fixture.path('dev-target-exec-v1.sh');
  await writeFile(projectionPath, `projection_config_path=${JSON.stringify(configPath)}
projection_mutagen_data_dir=${JSON.stringify(fixture.path('stacks/mutagen/data'))}
projection_mutagen_ssh_path=${JSON.stringify(fixture.path('stacks/mutagen/openssh'))}
HSTACK_EXEC_PROJECTION_VERSION='2'
projection_repo_root=${JSON.stringify(repoRoot)}
command_mode='auto'
include_local='0'
fallback_mode='error'
load_ttl_seconds='300'
unavailable_ttl_seconds='120'
target_count='1'
target_1_name='fake'
target_1_ssh='fake-host'
target_1_ssh_config=''
target_1_repo_dir=${JSON.stringify(repoRoot)}
target_1_cli_home=${JSON.stringify(machineHome)}
target_1_remote_path='/usr/bin:/bin'
`, 'utf8');

  const firstLine = 'first-control-request\n';
  const rest = '  later \\ control packet  \n'.repeat(1024);
  const bytes = Buffer.byteLength(firstLine + rest);
  const digest = createHash('sha256').update(firstLine).update(rest).digest('hex');
  let callerInput;
  if (cancel) {
    // Keep an upstream writer open independently of ChildProcess.stdin.
    const inputPath = fixture.path('caller-input');
    const fifo = spawnSync('mkfifo', [inputPath], { encoding: 'utf8' });
    assert.equal(fifo.status, 0, fifo.stderr);
    callerInput = await open(inputPath, constants.O_RDWR);
    t.after(() => callerInput.close());
  }
  const child = spawn(join(repoRoot, 'apps/stack/bin/hstack-exec'), [
    '--control-stdin', '--allow-target', '--target=fake', '--', 'node', '-e',
    `const hash = require('node:crypto').createHash('sha256');
      let received = 0;
      console.log('READY');
      process.stdin.on('data', chunk => {
        received += chunk.length;
        hash.update(chunk);
        if (received === ${bytes}) console.log('BODY:' + hash.digest('hex'));
      });`,
  ], {
    cwd: repoRoot,
    env: (() => {
      const { HAPPIER_DEV_TARGET_EXECUTION, HAPPIER_HSTACK_EXECUTION, ...parentEnv } = process.env;
      return {
      ...parentEnv,
      CI: '1',
      HOME: fixture.root,
      PATH: `${bin}:/usr/bin:/bin:${process.env.PATH ?? ''}`,
      HAPPIER_EXEC_CONFIG_PATH: configPath,
      HAPPIER_STACK_STORAGE_DIR: stackStorage,
      TMPDIR: fixture.root,
      };
    })(),
    stdio: [callerInput?.fd ?? 'pipe', 'pipe', 'pipe'],
  });
  t.after(() => {
    if (!child.killed && child.exitCode === null) child.kill('SIGTERM');
  });

  const state = { output: '', error: '' };
  child.stdout.on('data', chunk => { state.output += chunk; });
  child.stderr.on('data', chunk => { state.error += chunk; });
  const closed = once(child, 'close');
  const writeControl = text => callerInput ? callerInput.writeFile(text) : child.stdin.write(text);
  await writeControl(firstLine);
  await waitForText(state, 'READY\n');
  await writeControl(rest);
  await waitForText(state, `BODY:${digest}\n`);
  if (cancel) child.kill('SIGTERM');
  else child.stdin.end();
  const [status, signal] = await closed;
  assert.equal(signal, null, state.error);
  assert.equal(status, 130, state.error);
}

test('control dispatch preserves the first line and later input, then cancels on EOF',
  { skip: process.platform === 'win32', timeout: 15_000 }, t => assertControlDispatch(t));

test('cancelling control dispatch closes the transport while caller input stays open',
  { skip: process.platform === 'win32', timeout: 15_000 }, t => assertControlDispatch(t, { cancel: true }));
