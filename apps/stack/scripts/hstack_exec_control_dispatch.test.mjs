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
