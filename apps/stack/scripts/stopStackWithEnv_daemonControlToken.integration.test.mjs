import { sanitizeStackTestRunnerEnv } from './utils/test/test_env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { stopStackWithEnv } from './utils/stack/stop.mjs';
import { recordStackRuntimeStart } from './utils/stack/runtime_state.mjs';
import { stopObservedStackForRestart } from './stack/run_script_with_stack_env.mjs';
import { retireStackDevTarget } from './utils/dev_targets/retirement.mjs';
import { resolvePreferredStackDaemonStatePaths } from './utils/auth/credentials_paths.mjs';
import { applyStackDaemonLifecycleScopeEnv } from './utils/auth/stable_scope_id.mjs';
import { spawnOwnedSleep, waitForProcessAlive, waitForProcessExit } from './testkit/stack_stop_sweeps_testkit.mjs';
import { STACK_LISTENER_OBSERVATION_TIMEOUT_MS } from './utils/server/listener_ownership.mjs';

async function readJson(req) {
  return await new Promise((resolve, reject) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      if (!body.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(body));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

async function startDaemonControlServer({ token, stopResult = { status: 'stopped' } }) {
  const calls = [];
  const server = createServer(async (req, res) => {
    const url = req.url || '';
    if (req.method !== 'POST') {
      res.writeHead(404);
      res.end();
      return;
    }

    const seenToken = String(req.headers['x-happier-daemon-token'] || '');
    calls.push({ url, token: seenToken });
    if (seenToken !== token) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }

    if (url === '/ping') {
      if (stopResult.pingDelayMs) {
        await new Promise(resolve => setTimeout(resolve, stopResult.pingDelayMs));
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok' }));
      return;
    }

    if (url === '/stop') {
      assert.equal((await readJson(req)).stopSessions, true);
      if (stopResult.status === 'disconnected') {
        req.socket.destroy();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: stopResult.status === 'stopped' ? 'stopping' : 'session_cleanup_incomplete',
        ...(stopResult.status === 'incomplete' ? { sessionResults: [
          { sessionId: 'failed-session', result: { status: 'incomplete', reason: 'terminal_control_serviceability_retirement_failed' } },
          { sessionId: 'normal-session', result: { status: 'stopped' } },
        ] } : {}), }));
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  assert.ok(port > 0, 'expected an ephemeral port');
  return {
    port,
    calls,
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

for (const stopResult of [
  { status: 'stopped' },
  { status: 'incomplete', reason: 'runner_exit_timeout' },
  { status: 'stopped', pingDelayMs: STACK_LISTENER_OBSERVATION_TIMEOUT_MS + 100 },
]) {
test(`explicit child stop handles ${stopResult.status} before signaling the lifecycle owner (${stopResult.pingDelayMs ? 'slow ping' : 'immediate ping'})`, async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), 'happier-stack-stop-token-'));
  t.after(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  const token = 'token-123';
  const daemon = await startDaemonControlServer({ token, stopResult });
  t.after(async () => {
    await daemon.close();
  });

  const repoRoot = join(tmp, 'repo');
  await mkdir(join(repoRoot, 'apps', 'ui'), { recursive: true });
  await mkdir(join(repoRoot, 'apps', 'cli'), { recursive: true });
  await mkdir(join(repoRoot, 'apps', 'server'), { recursive: true });
  await writeFile(join(repoRoot, 'apps', 'ui', 'package.json'), '{}\n', 'utf8');
  await writeFile(join(repoRoot, 'apps', 'cli', 'package.json'), '{}\n', 'utf8');
  await writeFile(join(repoRoot, 'apps', 'server', 'package.json'), '{}\n', 'utf8');

  const baseDir = join(tmp, 'stack');
  await mkdir(baseDir, { recursive: true });
  const cliHomeDir = join(tmp, 'cli-home');
  await mkdir(cliHomeDir, { recursive: true });
  const env = {
    ...sanitizeStackTestRunnerEnv(process.env),
    HAPPIER_STACK_REPO_DIR: repoRoot,
    HAPPIER_STACK_CLI_HOME_DIR: cliHomeDir,
    HAPPIER_STACK_SERVER_PORT: '4101',
    HAPPIER_STACK_STACK: 'test-stack',
    HAPPIER_STACK_ENV_FILE: join(baseDir, 'env'),
    HAPPIER_HOME_DIR: cliHomeDir,
    HAPPIER_STACK_PROCESS_KIND: 'infra',
  };
  const child = spawnOwnedSleep({ env });
  t.after(() => { try { child.kill('SIGKILL'); } catch {} });
  await waitForProcessAlive({ pid: child.pid });
  const scopedEnv = applyStackDaemonLifecycleScopeEnv({ env, stackName: 'test-stack', cliIdentity: 'default' });
  const { statePath } = resolvePreferredStackDaemonStatePaths({ cliHomeDir, serverUrl: 'http://127.0.0.1:4101', env: scopedEnv });
  await mkdir(join(statePath, '..'), { recursive: true });
  await writeFile(statePath, JSON.stringify({ pid: child.pid, httpPort: daemon.port, controlToken: token }));
  await recordStackRuntimeStart(join(baseDir, 'stack.runtime.json'), { stackName: 'test-stack', ownerPid: child.pid, processes: {} });

  let ownerSignaled = false;
  const res = await stopStackWithEnv({
    rootDir: repoRoot,
    baseDir,
    stackName: 'test-stack',
    env,
    json: true,
    noDocker: true,
  }, {
    requestLifecycleOwnerShutdownImpl: async (pid) => {
      assert.deepEqual(daemon.calls.map((call) => call.url), ['/ping', '/stop']);
      ownerSignaled = true;
      child.kill('SIGTERM');
      await waitForProcessExit({ pid: child.pid });
      return { killed: true, reason: 'killed' };
    },
  });

  assert.equal(res.daemonSessionsStopped?.skipped, false);
  assert.equal(ownerSignaled, true, 'one failed Session must not refuse controller shutdown');
  assert.equal(res.finalization?.finalized, true, res.finalization?.reason);
  assert.deepEqual(res.errors, []);
  assert.deepEqual(res.daemonSessionsStopped?.stoppedSessionIds, stopResult.status === 'incomplete' ? ['normal-session'] : []);
  if (stopResult.status === 'incomplete') {
    assert.deepEqual(res.warnings, [{ code: 'session_cleanup_incomplete', sessionId: 'failed-session',
      reason: 'terminal_control_serviceability_retirement_failed', retryable: true }]);
    // Consume the actual successful native result through the remote owner.
    const target = { name: 'fixture', platform: 'posix', ssh: 'fixture-ssh', repoDir: '/remote/repo', cliHomeDir: '/remote/home' };
    const warnings = [];
    await retireStackDevTarget({ target, options: { stackName: 'test-stack' } }, {
      runProcess: async ({ args }) => String(args.at(-1)).includes('stack stop')
        ? { code: 0, out: JSON.stringify({ ok: true, stopped: res }) } : { code: 1 },
      logger: { warn: warning => warnings.push(warning) },
    });
    assert.ok(warnings.some(warning => warning.includes('fixture') && warning.includes('failed-session')));
  }

  const stopCalls = daemon.calls.filter((c) => c.url === '/stop');
  const listCalls = daemon.calls.filter((c) => c.url === '/list');
  const stopSessionCalls = daemon.calls.filter((c) => c.url === '/stop-session');
  assert.equal(stopCalls.length, 1);
  assert.equal(listCalls.length, 0);
  assert.equal(stopSessionCalls.length, 0);
  assert.ok(daemon.calls.every((call) => call.token === token));
});
}

for (const [status, preparedSource] of [['incomplete', true], ['disconnected', true], ['incomplete', false]]) {
test(`restart completes with a warning when daemon stop is ${status} (prepared=${preparedSource})`, async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'hstack-restart-retirement-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const daemon = await startDaemonControlServer({ token: 'restart-retirement-fixture', stopResult: { status } });
  t.after(() => daemon.close());
  const baseDir = join(tmp, 'stack');
  const cliHomeDir = join(baseDir, 'cli');
  const stackName = 'restart-retirement';
  const env = {
    ...sanitizeStackTestRunnerEnv(process.env), HAPPIER_STACK_REPO_DIR: tmp, HAPPIER_STACK_STACK: stackName,
    HAPPIER_STACK_ENV_FILE: join(baseDir, 'env'), HAPPIER_STACK_CLI_HOME_DIR: cliHomeDir,
    HAPPIER_HOME_DIR: cliHomeDir, HAPPIER_STACK_PROCESS_KIND: 'infra',
    HAPPIER_STACK_STOP_AUTO_SWEEP: '0',
    HAPPIER_STACK_PREPARED_SOURCE_RELOAD: preparedSource ? '1' : '',
    HAPPIER_SERVER_URL: 'http://127.0.0.1:4101',
  };
  for (const path of [cliHomeDir, join(baseDir, 'source-runtime'),
    ...['cli', 'server', 'ui'].map(app => join(tmp, 'apps', app))]) await mkdir(path, { recursive: true });
  const child = spawnOwnedSleep({ env });
  t.after(() => { try { child.kill('SIGKILL'); } catch {} });
  await waitForProcessAlive({ pid: child.pid });
  const scopedEnv = applyStackDaemonLifecycleScopeEnv({ env, stackName, cliIdentity: 'default' });
  const { statePath } = resolvePreferredStackDaemonStatePaths({ cliHomeDir, serverUrl: env.HAPPIER_SERVER_URL, env: scopedEnv });
  await mkdir(join(statePath, '..'), { recursive: true });
  await writeFile(statePath, JSON.stringify({ pid: child.pid, httpPort: daemon.port, controlToken: 'restart-retirement-fixture' }));
  const incumbent = { ownerPid: child.pid, startedAt: new Date().toISOString(), processes: {},
    sourceRuntimeIdentities: { server: { selected: 'incumbent', loaded: 'incumbent' } } };
  const runtimePath = join(baseDir, 'stack.runtime.json');
  await writeFile(runtimePath, JSON.stringify(incumbent));
  const selectedPath = join(baseDir, 'source-runtime', 'selected-server.json');
  const prepared = { identity: 'prepared-replacement', entrypoint: join(tmp, 'prepared', 'server.mjs') };
  await writeFile(selectedPath, JSON.stringify(prepared));
  const stopped = await stopObservedStackForRestart({ rootDir: tmp, stackName, baseDir, env,
    incumbentRuntimeState: incumbent, json: true, preserveDaemon: false });
  assert.equal(stopped.finalization.finalized, true);
  assert.deepEqual(stopped.errors, []);
  assert.ok(stopped.warnings.some(warning => warning.code === 'session_cleanup_incomplete' && warning.retryable === true));
  await assert.rejects(readFile(runtimePath, 'utf8'), { code: 'ENOENT' });
  assert.deepEqual(JSON.parse(await readFile(selectedPath, 'utf8')), prepared);
  assert.deepEqual(daemon.calls.map(call => call.url), ['/ping', '/stop'], 'the next boundary owns the retry');
});
}

test('stopStackWithEnv preserveDaemon skips daemon shutdown and keeps daemon control untouched', async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), 'happier-stack-stop-preserve-daemon-'));
  t.after(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  const token = 'token-keep';
  const daemon = await startDaemonControlServer({ token });
  t.after(async () => {
    await daemon.close();
  });

  const repoRoot = join(tmp, 'repo');
  await mkdir(join(repoRoot, 'apps', 'ui'), { recursive: true });
  await mkdir(join(repoRoot, 'apps', 'cli'), { recursive: true });
  await mkdir(join(repoRoot, 'apps', 'server'), { recursive: true });
  await writeFile(join(repoRoot, 'apps', 'ui', 'package.json'), '{}\n', 'utf8');
  await writeFile(join(repoRoot, 'apps', 'cli', 'package.json'), '{}\n', 'utf8');
  await writeFile(join(repoRoot, 'apps', 'server', 'package.json'), '{}\n', 'utf8');

  const baseDir = join(tmp, 'stack');
  await mkdir(baseDir, { recursive: true });
  const cliHomeDir = join(tmp, 'cli-home');
  await mkdir(cliHomeDir, { recursive: true });
  await writeFile(
    join(cliHomeDir, 'daemon.state.json'),
    JSON.stringify({ pid: process.pid, httpPort: daemon.port, controlToken: token }) + '\n',
    'utf8',
  );
  await writeFile(
    join(baseDir, 'stack.runtime.json'),
    JSON.stringify({
      ownerPid: 999999,
      processes: { daemonPid: process.pid },
    }) + '\n',
    'utf8',
  );

  const env = {
    ...sanitizeStackTestRunnerEnv(process.env),
    HAPPIER_STACK_REPO_DIR: repoRoot,
    HAPPIER_STACK_CLI_HOME_DIR: cliHomeDir,
    HAPPIER_STACK_SERVER_PORT: '4101',
  };

  const res = await stopStackWithEnv({
    rootDir: repoRoot,
    baseDir,
    stackName: 'test-stack',
    env,
    json: true,
    aggressive: true,
    noDocker: true,
    preserveDaemon: true,
  });

  assert.equal(res.daemonStopped, false);
  assert.deepEqual(daemon.calls, []);
});
