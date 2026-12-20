// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { link, lstat, mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { createStackArchiveFixture } from './testkit/stack_archive_command_testkit.mjs';
import { runNodeCapture } from './testkit/stack_script_command_testkit.mjs';
import { getExpoStatePaths } from './utils/expo/expo.mjs';
import { writeStackRuntimeStateFile } from './utils/stack/runtime_state.mjs';

const processCensusUnavailable = !['linux', 'darwin'].includes(process.platform);
const stackScript = fileURLToPath(new URL('./stack.mjs', import.meta.url));

async function setup(t, { date } = {}) {
  const fixture = await createStackArchiveFixture(t, { attachStack: false });
  const { baseEnv, stackName } = fixture;
  await mkdir(fixture.storageDir, { recursive: true });
  const storageDir = await realpath(fixture.storageDir);
  const stackDir = date ? join(storageDir, '.archived', date, stackName) : join(storageDir, stackName);
  const write = async (relativePath, value) => {
    const path = join(stackDir, relativePath);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, value);
  };
  const preserved = {
    env: `HAPPIER_STACK_STACK=${stackName}\n`,
    'stack.json': '{}',
    'cli/access.key': 'fixture credential',
    'cli/sessions/saved.jsonl': 'fixture history',
    'logs/server.log': 'fixture log',
    'server-light/happier-server-light.sqlite': 'fixture database',
  };
  for (const [path, content] of Object.entries(preserved)) await write(path, content);

  const retire = (...args) => runNodeCapture(
    [stackScript, 'retire', stackName, ...(date ? [`--date=${date}`] : []), '--json', ...args],
    { cwd: fixture.repoDir, env: baseEnv },
  );
  return { ...fixture, storageDir, stackDir, retire, write, preserved };
}

for (const date of [undefined, '2000-01-04']) {
  test(`retires generated output of a stopped ${date ? 'archived' : 'active-directory'} Stack`, { skip: processCensusUnavailable }, async t => {
    const { stackDir, retire, write, preserved, repoDir } = await setup(t, { date });
    const selection = { entrypoint: join(stackDir, 'source-runtime/tree-server-01234567/start.mjs') };
    await write('source-runtime/selected-server.json', JSON.stringify(selection));
    await write('source-runtime/rollback.json', JSON.stringify({
      selections: { server: { entrypoint: join(stackDir, 'source-runtime/tree-server-fedcba98/start.mjs') } },
    }));
    const expo = getExpoStatePaths({ baseDir: stackDir, kind: 'expo-dev', projectDir: repoDir });
    const expoToken = relative(stackDir, join(expo.expoHomeDir, 'state.json'));
    preserved[expoToken] = 'fixture Expo state';
    await write(expoToken, preserved[expoToken]);
    const generated = [
      relative(stackDir, join(expo.tmpDir, 'metro-cache', 'cached.bin')),
      'source-runtime/tree-server-01234567/start.mjs',
      'source-runtime/tree-server-fedcba98/start.mjs',
      'source-runtime/bundle-old/server.mjs',
      'source-runtime/tree-server-01234567/node_modules/.cache/output.bin',
      'runtime/builds/snapshot/server.mjs',
      'runtime/current.json',
      'artifacts/server/snapshot/server.mjs',
      'ui/index.html',
    ];
    for (const path of generated) await write(path, Buffer.alloc(8192, 1));
    await symlink(repoDir, join(stackDir, 'source-runtime/tree-server-01234567/external'));
    await link(join(repoDir, 'README.md'), join(stackDir, 'source-runtime/linked-readme'));

    const preview = await retire('--dry-run');
    assert.equal(preview.code, 0, preview.stderr);
    const plan = JSON.parse(preview.stdout);
    assert.ok(plan.bytes > 0);
    for (const path of generated) {
      const absolute = join(stackDir, path);
      assert.ok(plan.paths.some(root => absolute === root || absolute.startsWith(root + sep)), absolute);
      assert.ok(await lstat(absolute));
    }

    const applied = await retire();
    assert.equal(applied.code, 0, applied.stderr);
    const result = JSON.parse(applied.stdout);
    assert.equal(result.bytes, plan.bytes);
    assert.deepEqual(result.paths, plan.paths);
    for (const path of [...generated, 'source-runtime/selected-server.json', 'source-runtime/rollback.json']) {
      await assert.rejects(lstat(join(stackDir, path)), { code: 'ENOENT' });
    }
    for (const [path, content] of Object.entries(preserved)) {
      assert.equal(await readFile(join(stackDir, path), 'utf8'), content);
    }
    assert.equal(await readFile(join(repoDir, 'README.md'), 'utf8'), 'hello\n');

    const again = await retire();
    assert.equal(again.code, 0, again.stderr);
    assert.equal(JSON.parse(again.stdout).bytes, 0);
  });

  test(`retirement preserves configured logs inside generated output (${date ? 'archived' : 'active directory'})`, { skip: processCensusUnavailable }, async t => {
    const { storageDir, stackDir, stackName, retire, write } = await setup(t, { date });
    const relativeLogDir = 'ui/retained-logs';
    const originalLogDir = join(storageDir, stackName, relativeLogDir);
    const logPath = join(relativeLogDir, 'server.log');
    await write('env', `HAPPIER_STACK_STACK=${stackName}\nHAPPIER_STACK_LOG_TEE_DIR=${originalLogDir}\n`);
    await write(logPath, 'retained override log');

    const result = await retire();
    assert.equal(result.code, 1, result.stderr);
    assert.equal(await readFile(join(stackDir, logPath), 'utf8'), 'retained override log');
  });
}

test('retirement refuses a live Stack process without signalling it or deleting output', { skip: processCensusUnavailable }, async t => {
  const { baseEnv, stackDir, stackName, retire, write } = await setup(t);
  const child = spawn(process.execPath, ['-e', 'console.log("ready"); setInterval(() => {}, 1000)'], {
    env: { ...baseEnv, HAPPIER_STACK_STACK: stackName, HAPPIER_STACK_ENV_FILE: join(stackDir, 'env') },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const closed = once(child, 'close');
  t.after(async () => { child.kill(); await closed; });
  await once(child.stdout, 'data');
  await writeStackRuntimeStateFile(join(stackDir, 'stack.runtime.json'), { stackName, processes: { serverPid: child.pid } });
  await write('source-runtime/tree-server-01234567/start.mjs', 'fixture output');

  for (const args of [[], ['--dry-run']]) {
    const result = await retire(...args);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /Stack is live/i);
    assert.equal(child.exitCode, null);
    assert.equal(await readFile(join(stackDir, 'source-runtime/tree-server-01234567/start.mjs'), 'utf8'), 'fixture output');
  }
});

test('retirement leaves local output in place when another Stack selects its snapshot', { skip: processCensusUnavailable }, async t => {
  const { storageDir, stackDir, stackName, retire, write } = await setup(t);
  const witness = 'runtime/builds/snapshot/server.mjs';
  await write(witness, 'fixture output');
  const consumerRuntime = join(storageDir, 'consumer', 'runtime');
  await mkdir(consumerRuntime, { recursive: true });
  await writeFile(join(consumerRuntime, 'current.json'), JSON.stringify({ producerStackName: stackName, snapshotId: 'snapshot' }));

  const result = await retire();
  assert.equal(result.code, 1);
  assert.match(result.stderr, /consumer/);
  assert.equal(await readFile(join(stackDir, witness), 'utf8'), 'fixture output');
});
