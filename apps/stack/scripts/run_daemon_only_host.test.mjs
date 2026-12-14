import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { allocateAvailableLocalhostPort } from './testkit/core/ephemeral_port.mjs';
import { spawnTestProcess } from './testkit/core/spawn_test_process.mjs';
import { createTempFixture } from './testkit/core/temp_fixture.mjs';
import { sanitizeStackTestRunnerEnv } from './utils/test/test_env.mjs';

const repoDir = fileURLToPath(new URL('../../../', import.meta.url));
const runScript = fileURLToPath(new URL('./run.mjs', import.meta.url));

// ORCH-INFRA-W2DAEMON-1214: a source stack whose default daemon is placed alone on
// a worker with no sign-in there. Its runner is the worker's real `run.mjs`; the
// server it points at is simply absent (an unused loopback port).
async function startDaemonOnlyHost(t, { selections, selectedDaemon = null }) {
  const fixture = await createTempFixture(t, { prefix: 'hstack-daemon-only-host-' });
  const storage = fixture.path('stacks');
  const stackName = 'qa-daemon-only';
  const sourceRoot = join(storage, stackName, 'source-runtime');
  await mkdir(sourceRoot, { recursive: true });
  if (selections) await writeFile(join(sourceRoot, 'rollback.json'), JSON.stringify({ selections }));
  if (selectedDaemon) await writeFile(join(sourceRoot, 'selected-daemon.json'), JSON.stringify(selectedDaemon));
  const runtimeStatePath = fixture.path('runtime.json');
  const serverPort = await allocateAvailableLocalhostPort();
  const child = spawnTestProcess(process.execPath, [runScript, '--runtime=source', '--no-dev-targets', '--no-browser',
    '--restart', '--reuse-source-runtime', '--no-server', `--server-url=http://127.0.0.1:${serverPort}`, '--no-ui'], {
    cwd: repoDir, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...sanitizeStackTestRunnerEnv(process.env, { isolatedStackRoot: fixture.root, repoDir }),
      HAPPIER_STACK_STORAGE_DIR: storage, HAPPIER_STACK_STACK: stackName,
      HAPPIER_STACK_RUNTIME_MODE: 'source-snapshot', HAPPIER_STACK_RUNTIME_STATE_PATH: runtimeStatePath,
      HAPPIER_STACK_ENV_FILE: fixture.path('env'), HAPPIER_STACK_CLI_HOME_DIR: fixture.path('cli-home'),
      HAPPIER_DEV_TARGET_EXECUTION: '1', HAPPIER_STACK_PREPARED_SOURCE_RELOAD: '1',
      HAPPIER_STACK_DAEMON_WAIT_FOR_AUTH: '1', HAPPIER_STACK_SERVER_COMPONENT: 'happier-server-light',
      HAPPIER_STACK_DB_PROVIDER: 'sqlite', HAPPIER_STACK_QA_DAEMON_TARGETS: '', HAPPIER_STACK_EXPO_SOURCE_STACK: '',
      ...(selections ? { HAPPIER_STACK_SOURCE_SELECTION_ROLLBACK: '1' } : {}) },
  });
  t.after(() => stopProcessGroup(child));
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  const exited = new Promise(resolve => child.once('exit', code => resolve({ code })));
  return { child, exited, runtimeStatePath, output: () => output };
}

/** Settles once the runner published itself as the Stack's owner, or exited first. */
async function waitForOwnerOrExit(host) {
  let exited = false;
  void host.exited.then(() => { exited = true; });
  const owned = (async () => {
    while (!exited) {
      const state = await readFile(host.runtimeStatePath, 'utf8').then(JSON.parse, () => null);
      if (state?.ownerPid === host.child.pid) return { owner: true };
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return await new Promise(() => {});
  })();
  return await Promise.race([owned, host.exited.then(result => ({ owner: false, ...result }))]);
}

async function stopProcessGroup(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise(resolve => child.once('exit', resolve));
  try { process.kill(-child.pid, 'SIGTERM'); } catch {}
  await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 2_000))]);
  if (child.exitCode === null && child.signalCode === null) {
    try { process.kill(-child.pid, 'SIGKILL'); } catch {}
    await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 500))]);
  }
}

test('an incumbent restart on a daemon-only host does not start the daemon the incumbent never ran', {
  skip: process.platform === 'win32', timeout: 60_000,
}, async t => {
  const host = await startDaemonOnlyHost(t, { selections: { server: null, daemon: null, ui: null } });
  const result = await waitForOwnerOrExit(host);
  assert.equal(result.owner, true, `runner exited (${result.code}) instead of keeping the host:\n${host.output()}`);
  assert.doesNotMatch(host.output(), /bundle is unavailable/);
  assert.match(host.output(), /daemon: not started \(the incumbent revision ran no daemon on this host\)/);
  assert.equal(host.child.exitCode, null);
});

test('a daemon-only host with no sign-in keeps its owner and reports sign-in-required', {
  skip: process.platform === 'win32', timeout: 60_000,
}, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-daemon-only-bundle-' });
  const entrypoint = fixture.path('bundle-daemon/apps/cli/dist/index.mjs');
  await mkdir(join(fixture.path('bundle-daemon'), 'apps/cli/dist'), { recursive: true });
  await writeFile(entrypoint, 'export {};\n');
  await writeFile(fixture.path('bundle-daemon/source-bundle.json'), JSON.stringify({ component: 'daemon',
    identity: 'daemon-incumbent', entrypoint, cliDir: fixture.path('bundle-daemon/apps/cli'),
    runtimeDependencyClosure: { captured: true } }));
  const host = await startDaemonOnlyHost(t, { selectedDaemon: { entrypoint } });
  const result = await waitForOwnerOrExit(host);
  assert.equal(result.owner, true, `runner exited (${result.code}) instead of waiting for sign-in:\n${host.output()}`);
  assert.match(host.output(), /HSTACK_DAEMON_READINESS=\{"state":"sign-in-required"\}/);
  assert.doesNotMatch(host.output(), /daemon: ready|daemon=.*running/);
  assert.equal(host.child.exitCode, null);
});
