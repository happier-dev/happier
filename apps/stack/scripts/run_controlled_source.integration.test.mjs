import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createTempFixture } from './testkit/core/temp_fixture.mjs';
import { runNodeCapture } from './testkit/core/run_node_capture.mjs';
import { sanitizeStackTestRunnerEnv } from './utils/test/test_env.mjs';

const repoDir = fileURLToPath(new URL('../../../', import.meta.url));

test('unprepared authored activation asks for a revision selection before contacting the compiled producer', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-unprepared-authored-start-' });
  const storage = fixture.path('stacks');
  const stackName = 'qa-unprepared';
  const isolatedRepo = fixture.path('repo');
  await mkdir(isolatedRepo, { recursive: true });
  await mkdir(join(storage, stackName), { recursive: true });
  const result = await runNodeCapture([join(repoDir, 'apps/stack/scripts/run.mjs'), '--runtime=source',
    '--no-daemon', '--no-dev-targets', '--no-ui', '--no-browser'], {
    cwd: repoDir,
    env: { ...sanitizeStackTestRunnerEnv(process.env, { isolatedStackRoot: fixture.root, repoDir: isolatedRepo }),
      HAPPIER_STACK_STORAGE_DIR: storage, HAPPIER_STACK_STACK: stackName,
      HAPPIER_STACK_DB_PROVIDER: 'sqlite', HAPPIER_STACK_CLI_HOME_DIR: fixture.path('cli-home'),
    },
  });
  assert.equal(result.code, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /code="source_start_requires_explicit_selection"/);
});

async function placedSourceFixture(t) {
  const fixture = await createTempFixture(t, { prefix: 'hstack-controlled-source-' });
  const bin = fixture.path('bin');
  const storage = fixture.path('stacks');
  await mkdir(bin, { recursive: true });
  // SSH is the substituted OS transport boundary. Run its generated read-only
  // host probe locally; configuration, placement and source selection stay real.
  await writeFile(join(bin, 'ssh'), '#!/bin/bash\nexec bash -c "${@: -1}"\n', { mode: 0o755 });
  const target = { name: 'worker', platform: 'posix', ssh: 'fixture-ssh', repoDir,
    cliHomeDir: fixture.path('worker-home') };
  const config = { version: 3, targets: [target], runtimePlacement: {
    server: { mode: 'prefer-target', target: 'worker', fallback: 'error' },
    daemon: { mode: 'local' }, qa: { mode: 'local' },
  } };
  for (const name of ['consumer', 'producer']) {
    const base = join(storage, name);
    await mkdir(base, { recursive: true });
    await writeFile(join(base, 'dev-targets.json'), JSON.stringify(config));
  }
  return {
    cwd: repoDir,
    env: { ...sanitizeStackTestRunnerEnv(process.env, { isolatedStackRoot: fixture.root, repoDir }),
      PATH: `${bin}:${process.env.PATH}`, HAPPIER_STACK_STORAGE_DIR: storage,
      HAPPIER_STACK_STACK: 'consumer', HAPPIER_STACK_RUNTIME_MODE: 'source-snapshot',
      HAPPIER_STACK_RUNTIME_BUILD_AUTHORITY_STACK: 'producer',
      HAPPIER_STACK_PREPARED_SOURCE_RELOAD: '1',
      HAPPIER_STACK_CLI_HOME_DIR: fixture.path('consumer-cli'),
      HAPPIER_STACK_QA_DAEMON_TARGETS: '', HAPPIER_STACK_EXPO_SOURCE_STACK: '',
    },
  };
}

test('placed source start replaces a remembered controller port occupied by another listener', {
  skip: process.platform === 'win32',
}, async t => {
  const options = await placedSourceFixture(t);
  const listener = createServer((_req, response) => response.writeHead(404).end());
  await new Promise((resolve, reject) => listener.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => listener.close(resolve)));
  const port = listener.address().port;
  const state = join(options.env.HAPPIER_STACK_STORAGE_DIR, 'consumer', 'stack.runtime.json');
  await writeFile(state, JSON.stringify({ ports: { server: port } }));
  options.env.HAPPIER_STACK_RUNTIME_STATE_PATH = state;
  const result = await runNodeCapture([join(repoDir, 'apps/stack/scripts/run.mjs'),
    '--runtime=source', '--no-ui', '--no-browser', '--json'], options);
  assert.equal(result.code, 0, result.stderr);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.target, 'worker');
  assert.ok(plan.serverPort > 0);
  assert.notEqual(plan.serverPort, port);
  assert.equal(listener.listening, true);
});

test('controlled source start reaches local daemon selection with a remote server and source boundary', {
  skip: process.platform === 'win32',
}, async t => {
  const result = await runNodeCapture([join(repoDir, 'apps/stack/scripts/run.mjs'), '--runtime=source', '--no-ui',
    '--no-browser', '--source-after=2026-11-10T12:00:00.000Z'], await placedSourceFixture(t));
  assert.equal(result.code, 1, result.stdout + result.stderr);
  // An absent prepared daemon must reach the source owner and its recoverable
  // unavailable result, rather than crashing in the caller's option handoff.
  assert.match(result.stderr, /selected source daemon bundle is unavailable/, result.stdout + result.stderr);
});
