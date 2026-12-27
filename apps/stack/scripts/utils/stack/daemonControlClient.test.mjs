// @happier-test-preparation source-condition
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { once } from 'node:events';
import { sanitizeStackTestRunnerEnv } from '../test/test_env.mjs';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { spawnTestProcess } from '../../testkit/core/spawn_test_process.mjs';

import {
  daemonControlPost,
  pingDaemon,
  readDaemonControlState,
  resolveDaemonRestartConfirmTimeoutMs,
  restartDaemonViaControlServer,
} from './daemonControlClient.mjs';
import { resolvePreferredStackDaemonStatePaths } from '../auth/credentials_paths.mjs';
import { applyStackDaemonLifecycleScopeEnv } from '../auth/stable_scope_id.mjs';
import { createStackRuntimeCleanupIncompleteError, stopStackServiceWithEnv } from './stop.mjs';

async function withServer(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    return await fn({ port });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function writeDaemonState({ cliHomeDir, serverUrl, env, state }) {
  const { statePath } = resolvePreferredStackDaemonStatePaths({ cliHomeDir, serverUrl, env });
  await mkdir(dirname(statePath), { recursive: true });
  await writeFile(statePath, JSON.stringify(state), 'utf8');
}

test('Session cleanup recovery preserves Sessions before retiring the daemon', () => {
  for (const restart of [false, true]) {
    const error = createStackRuntimeCleanupIncompleteError({ stackName: 'session-failure',
      finalization: { finalized: false, reason: 'session_cleanup_incomplete' } }, { restart });
    assert.match(error.recovery, /stack stop session-failure --yes --no-docker --preserve-daemon/);
    assert.match(error.recovery, /&& hstack stack daemon session-failure stop --json/);
    assert.equal(error.recovery.includes('stack start'), restart);
  }
});

for (const sessionResults of [undefined, [], [
  { sessionId: 'session-a', result: { status: 'incomplete', reason: 'runner_exit_timeout' } },
  { sessionId: 'session-b', result: { status: 'incomplete', reason: 'explicit_stop_failed' } },
  { sessionId: 'session-c', result: { status: 'stopped' } },
  { sessionId: 'session-d', result: { status: 'not_found' } },
]]) {
test(`incomplete daemon Session cleanup is reported and the Stack still stops (${sessionResults?.length ? 'per-Session' : sessionResults ? 'empty' : 'legacy'})`, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-session-failure-' });
  const stackName = 'session-failure';
  const cliHomeDir = fixture.path('cli');
  const env = applyStackDaemonLifecycleScopeEnv({ env: {
    ...sanitizeStackTestRunnerEnv(process.env, { isolatedStackRoot: fixture.root }),
    HAPPIER_STACK_REPO_DIR: fixture.root,
    HAPPIER_STACK_CLI_HOME_DIR: cliHomeDir,
    HAPPIER_STACK_ENV_FILE: fixture.path('env'),
  }, stackName, cliIdentity: 'default' });
  const daemon = spawnTestProcess(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    env: { ...env, HAPPIER_STACK_STACK: stackName, HAPPIER_HOME_DIR: cliHomeDir },
  });
  t.after(async () => {
    if (daemon.exitCode !== null || daemon.signalCode !== null) return;
    const exited = once(daemon, 'exit');
    daemon.kill();
    await exited;
  });
  const requests = [];
  await withServer((req, res) => {
    requests.push(req.url);
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      status: req.url === '/ping' ? 'ok' : 'session_cleanup_incomplete',
      ...(req.url === '/stop' && sessionResults ? { sessionResults } : {}),
    }));
  }, async ({ port }) => {
    await writeDaemonState({ cliHomeDir, serverUrl: '', env,
      state: { pid: daemon.pid, httpPort: port, startedAt: Date.now() } });
    const actions = await stopStackServiceWithEnv({ rootDir: fixture.root, baseDir: fixture.root,
      stackName, env, json: true, noDocker: true, autoSweep: false }, async () => {});
    assert.equal(actions.finalization.finalized, true, 'a Session that did not stop must not hold up the Stack');
    assert.equal(actions.daemonSessionsStopped.reason, 'session_cleanup_incomplete');
    assert.deepEqual(actions.daemonSessionsStopped.sessionResults, sessionResults,
      'acknowledgements without Session outcomes must not invent them');
    assert.deepEqual(actions.daemonSessionsStopped.stoppedSessionIds, sessionResults?.length ? ['session-c'] : []);
    assert.deepEqual(actions.warnings, sessionResults?.length
      ? [
        { code: 'session_cleanup_incomplete', sessionId: 'session-a', reason: 'runner_exit_timeout', retryable: true },
        { code: 'session_cleanup_incomplete', sessionId: 'session-b', reason: 'explicit_stop_failed', retryable: true },
      ]
      : [{ code: 'session_cleanup_incomplete', reason: 'session_cleanup_incomplete', retryable: true }]);
  });
  assert.deepEqual(requests, ['/ping', '/stop'], 'an incomplete answer must settle without re-polling');
});
}

test('daemon control does not contact a reused endpoint from a previous boot', async t => {
  const { root: cliHomeDir } = await createTempFixture(t, { prefix: 'hstack-control-prior-boot-' });
  const serverUrl = 'http://127.0.0.1:3005';
  let requests = 0;
  await withServer((_req, res) => {
    requests++;
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ status: 'ok' }));
  }, async ({ port }) => {
    await writeDaemonState({ cliHomeDir, serverUrl,
      state: { pid: process.pid, httpPort: port, startedAt: 1 } });
    const result = await pingDaemon({ cliHomeDir, serverUrl });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'daemon_not_running');
    assert.equal(requests, 0, 'a retired publication must produce zero requests to the replacement endpoint');
  });
});

for (const outcome of ['ready', 'exited', 'wrong-fingerprint']) {
  test(`restart confirmation follows a live successor lock past its checkpoint until ${outcome}`, { timeout: 10_000 }, async (t) => {
    const { root: cliHomeDir } = await createTempFixture(t, { prefix: 'hstack-restart-checkpoint-' });
    const successor = spawnTestProcess(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
    t.after(async () => {
      if (successor.exitCode !== null || successor.signalCode !== null) return;
      const exited = once(successor, 'exit');
      successor.kill();
      await exited;
    });
    const serverUrl = 'http://127.0.0.1:3009';
    const { lockPath } = resolvePreferredStackDaemonStatePaths({ cliHomeDir, serverUrl });
    let elapsed = 0;
    await withServer(async (req, res) => {
      if (req.headers['x-happier-daemon-token'] !== 'state-token') {
        res.writeHead(401).end();
        return;
      }
      if (req.url === '/restart') {
        await writeFile(lockPath, String(successor.pid));
        res.writeHead(202, { 'content-type': 'application/json' }).end(JSON.stringify({ status: 'restarting' }));
      } else if (req.url === '/ping') {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
          status: 'ok', distClosureFingerprint: outcome === 'wrong-fingerprint' ? '0000000000000000' : 'abcdef1234567890',
        }));
      } else res.writeHead(404).end();
    }, async ({ port }) => {
      const publish = (pid) => writeDaemonState({ cliHomeDir, serverUrl,
        state: { pid, httpPort: port, controlToken: 'state-token' } });
      await publish(process.pid);
      const result = restartDaemonViaControlServer({
        cliHomeDir, serverUrl, timeoutMs: 100, pollMs: 50,
        successorDistClosureFingerprint: 'abcdef1234567890',
        nowImpl: () => elapsed,
        delayImpl: async () => {
          elapsed += 50;
          if (elapsed === 150 && outcome === 'exited') {
            const exited = once(successor, 'exit');
            successor.kill();
            await exited;
          }
          if (elapsed === 200 && outcome !== 'exited') await publish(successor.pid);
        },
      });
      if (outcome === 'ready') {
        assert.equal((await result).pid, successor.pid);
        assert.equal(elapsed, 200);
      } else {
        await assert.rejects(result, /replacement was not confirmed/);
        assert.equal(elapsed, 200);
      }
    });
  });
}

// An edit that did not load kept every reload waiting two minutes for a replacement that had exited.
test('a restart fails as soon as the daemon has taken its lock back', async t => {
  const { root: cliHomeDir } = await createTempFixture(t, { prefix: 'hstack-restart-lock-return-' });
  const serverUrl = 'http://127.0.0.1:3009';
  const { lockPath } = resolvePreferredStackDaemonStatePaths({ cliHomeDir, serverUrl });
  let polls = 0;
  await withServer((req, res) => {
    res.writeHead(202, { 'content-type': 'application/json' }).end(JSON.stringify({ status: req.url === '/restart' ? 'restarting' : 'ok' }));
  }, async ({ port }) => {
    await writeDaemonState({ cliHomeDir, serverUrl, state: { pid: process.pid, httpPort: port, controlToken: 'state-token' } });
    await writeFile(lockPath, String(process.pid));
    await assert.rejects(restartDaemonViaControlServer({
      cliHomeDir, serverUrl, timeoutMs: 60_000, pollMs: 1, nowImpl: () => 0,
      delayImpl: async () => {
        polls += 1;
        assert.ok(polls < 10, 'the wait must end with the failed replacement');
        if (polls === 2) await rm(lockPath);
        if (polls === 4) await writeFile(lockPath, String(process.pid));
      },
    }), /replacement exited/);
    assert.equal(polls, 4);
  });
});

test('session cleanup can await the daemon lifecycle without a shorter HTTP cutoff', async () => {
  await withServer(async (_req, res) => {
    await new Promise((resolve) => setTimeout(resolve, 200));
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ status: 'stopping' }));
  }, async ({ port }) => {
    const result = await daemonControlPost({
      httpPort: port, path: '/stop', body: { stopSessions: true }, timeoutMs: null,
    });
    assert.deepEqual(result, { status: 'stopping' });
  });
});

test('failed Session drain stops only the daemon launched for identity retirement', async (t) => {
  const { retireDaemonIdentity } = await import('../../stack/retire_daemon_identity.mjs');
  const incomplete = {
    status: 'session_cleanup_incomplete',
    sessionResults: [{ sessionId: 'session-a', result: { status: 'incomplete', reason: 'runner_signal_incomplete' } }],
  };
  await withServer((req, res) => {
    if (req.url === '/ping') return res.end(JSON.stringify({ ok: true }));
    if (req.url === '/stop') return res.end(JSON.stringify(incomplete));
    res.writeHead(404).end();
  }, async ({ port }) => {
    for (const caseName of ['started', 'already-running', 'stop-failed']) {
      const fixture = await createTempFixture(t, { prefix: 'hstack-drain-failed-' });
      const cliHomeDir = fixture.root;
      const internalServerUrl = 'http://127.0.0.1:3009';
      const env = {};
      const state = { pid: process.pid, httpPort: port };
      const publish = () => writeDaemonState({ cliHomeDir, serverUrl: internalServerUrl, env, state });
      const { statePath } = resolvePreferredStackDaemonStatePaths({ cliHomeDir, serverUrl: internalServerUrl, env });
      const result = await retireDaemonIdentity({
        cliHomeDir, internalServerUrl, env,
        identity: 'test-identity',
        runtimePath: join(cliHomeDir, 'stack.runtime.json'),
        startIdentity: async () => {
          await publish();
          return { ok: true, started: caseName !== 'already-running' };
        },
        stopIdentity: async () => {
          if (caseName === 'stop-failed') throw new Error('Could not stop daemon');
          await rm(statePath);
        },
      });
      assert.equal(result.retired, false);
      assert.equal(result.error, incomplete.status);
      assert.deepEqual(result.sessionResults, incomplete.sessionResults);
      const control = await pingDaemon({ cliHomeDir, internalServerUrl, env });
      assert.equal(control.ok, caseName !== 'started');
      if (caseName === 'stop-failed') {
        assert.equal(result.stopCmd, 'hstack stack daemon main stop --identity=test-identity');
      }
    }
  });
});

test('pingDaemon posts /ping with the daemon control token from state', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'hstack-daemon-control-client-'));
  t.after(async () => {
    await rm(home, { recursive: true, force: true });
  });

  let observedToken = '';
  await withServer((req, res) => {
    if (req.method === 'POST' && req.url === '/ping') {
      observedToken = String(req.headers['x-happier-daemon-token'] ?? '');
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok: true, distClosureFingerprint: 'abcdef1234567890' }));
      return;
    }
    res.statusCode = 404;
    res.end();
  }, async ({ port }) => {
    const serverUrl = 'http://127.0.0.1:3009';
    await writeDaemonState({
      cliHomeDir: home,
      serverUrl,
      state: { pid: process.pid, httpPort: port, controlToken: 'state-token' },
    });

    const result = await pingDaemon({ cliHomeDir: home, serverUrl });
    assert.equal(result.ok, true);
    assert.equal(result.distClosureFingerprint, 'abcdef1234567890');
    assert.equal(observedToken, 'state-token');
  });
});

test('pingDaemon bootstraps Windows ownership from an authenticated matching daemon runtime', async () => {
  const state = {
    pid: 4242,
    httpPort: 4321,
    controlToken: 'state-token',
    runtimeId: 'runtime-windows',
  };
  const ownershipAttempts = [];
  const fingerprints = ['win32-cim:stable', 'win32-cim:stable'];

  const result = await pingDaemon(
    {
      cliHomeDir: 'C:/Users/test/.happier/target',
      serverUrl: 'http://127.0.0.1:3009',
      stackName: 'remote-windows',
    },
    {
      platform: 'win32',
      readDaemonControlStateImpl: async (input) => {
        ownershipAttempts.push(input.resolvePidStackOwnershipImpl);
        return input.resolvePidStackOwnershipImpl === null
          ? { ok: true, state, pid: state.pid, httpPort: state.httpPort, controlToken: state.controlToken }
          : {
              ok: false,
              reason: 'daemon_not_owned',
              ownershipReason: 'process-identity-unsupported',
              pid: state.pid,
            };
      },
      daemonControlPostImpl: async () => ({ status: 'ok', runtimeId: state.runtimeId }),
      readProcessInstanceFingerprintImpl: () => fingerprints.shift() ?? null,
    },
  );

  assert.equal(result.ok, true);
  assert.equal(result.pid, state.pid);
  assert.equal(result.processInstanceFingerprint, 'win32-cim:stable');
  assert.equal(ownershipAttempts.length, 2);
  assert.equal(ownershipAttempts[1], null);
});

test('restartDaemonViaControlServer reuses the authenticated Windows runtime proof before restarting', async () => {
  let restartPosted = false;
  const ownershipAttempts = [];
  const fingerprints = [
    'win32-cim:old',
    'win32-cim:old',
    'win32-cim:new',
    'win32-cim:new',
  ];

  const result = await restartDaemonViaControlServer({
    cliHomeDir: 'C:/Users/test/.happier/target',
    internalServerUrl: 'http://127.0.0.1:3009',
    stackName: 'remote-windows',
    timeoutMs: 100,
    pollMs: 1,
    delayImpl: async () => {},
    platform: 'win32',
    readDaemonControlStateImpl: async (input) => {
      ownershipAttempts.push(input.resolvePidStackOwnershipImpl);
      const state = restartPosted
        ? {
            pid: 4343,
            httpPort: 4322,
            controlToken: 'replacement-token',
            runtimeId: 'runtime-new',
          }
        : {
            pid: 4242,
            httpPort: 4321,
            controlToken: 'state-token',
            runtimeId: 'runtime-old',
          };
      return input.resolvePidStackOwnershipImpl === null
        ? {
            ok: true,
            state,
            pid: state.pid,
            httpPort: state.httpPort,
            controlToken: state.controlToken,
          }
        : {
            ok: false,
            reason: 'daemon_not_owned',
            ownershipReason: 'process-identity-unsupported',
            pid: state.pid,
          };
    },
    daemonControlPostImpl: async ({ path, httpPort }) => {
      if (path === '/restart') {
        assert.equal(httpPort, 4321);
        restartPosted = true;
        return { status: 'restarting' };
      }
      if (path === '/ping') {
        return {
          status: 'ok',
          runtimeId: httpPort === 4321 ? 'runtime-old' : 'runtime-new',
        };
      }
      throw new Error(`unexpected path ${path}`);
    },
    readProcessInstanceFingerprintImpl: () => fingerprints.shift() ?? null,
  });

  assert.equal(result.status, 'restarting');
  assert.equal(result.previousPid, 4242);
  assert.equal(result.pid, 4343);
  assert.equal(result.processInstanceFingerprint, 'win32-cim:new');
  assert.ok(ownershipAttempts.includes(null));
});

test('readDaemonControlState rejects a live daemon pid that is not owned by the current stack', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'hstack-daemon-control-unowned-'));
  t.after(async () => {
    await rm(home, { recursive: true, force: true });
  });

  const serverUrl = 'http://127.0.0.1:3009';
  const env = {
    HAPPIER_STACK_STACK: 'remote-dev',
    HAPPIER_STACK_ENV_FILE: join(home, 'env'),
  };
  const ownershipCalls = [];
  await writeDaemonState({
    cliHomeDir: home,
    serverUrl,
    env: applyStackDaemonLifecycleScopeEnv({ env, stackName: 'remote-dev', cliIdentity: 'default' }),
    state: { pid: process.pid, httpPort: 12345, controlToken: 'state-token' },
  });

  const result = await readDaemonControlState({
    cliHomeDir: home,
    serverUrl,
    env,
    stackName: 'remote-dev',
    resolvePidStackOwnershipImpl: async (pid, context) => {
      ownershipCalls.push({ pid: Number(pid), context });
      return { owned: false, reason: 'stack_name_mismatch' };
    },
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, 'daemon_not_owned');
  assert.equal(result.pid, process.pid);
  assert.equal(result.ownershipReason, 'stack_name_mismatch');
  assert.deepEqual(ownershipCalls, [{
    pid: process.pid,
    context: {
      stackName: 'remote-dev',
      envPath: env.HAPPIER_STACK_ENV_FILE,
      cliHomeDir: home,
    },
  }]);
});

test('readDaemonControlState resolves the exact named-stack lifecycle scope instead of ambient state', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'hstack-daemon-control-named-scope-'));
  t.after(async () => {
    await rm(home, { recursive: true, force: true });
  });

  const serverUrl = 'http://127.0.0.1:3009';
  const stackName = 'target-stack';
  const env = {
    HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID: 'stack_ambient__id_default',
    HAPPIER_STACK_CLI_IDENTITY: 'account-b',
  };
  const targetEnv = applyStackDaemonLifecycleScopeEnv({
    env,
    stackName,
    cliIdentity: 'account-b',
  });
  await writeDaemonState({
    cliHomeDir: home,
    serverUrl,
    env: targetEnv,
    state: { pid: process.pid, httpPort: 12345, controlToken: 'target-token' },
  });

  const result = await readDaemonControlState({
    cliHomeDir: home,
    serverUrl,
    env,
    stackName,
    resolvePidStackOwnershipImpl: async () => ({ owned: true }),
  });

  assert.equal(result.ok, true);
  assert.equal(result.controlToken, 'target-token');
  assert.equal(result.statePath, resolvePreferredStackDaemonStatePaths({
    cliHomeDir: home,
    serverUrl,
    env: targetEnv,
  }).statePath);
});

test('restartDaemonViaControlServer posts /restart without leaking token in failures', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'hstack-daemon-control-restart-'));
  t.after(async () => {
    await rm(home, { recursive: true, force: true });
  });

  await withServer((req, res) => {
    if (req.method === 'POST' && req.url === '/restart') {
      res.statusCode = 500;
      res.end('nope');
      return;
    }
    res.statusCode = 404;
    res.end();
  }, async ({ port }) => {
    const serverUrl = 'http://127.0.0.1:3009';
    await writeDaemonState({
      cliHomeDir: home,
      serverUrl,
      state: { pid: process.pid, httpPort: port, controlToken: 'super-secret-token' },
    });

    await assert.rejects(
      () => restartDaemonViaControlServer({ cliHomeDir: home, internalServerUrl: serverUrl }),
      (error) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /daemon control \/restart failed/);
        assert.doesNotMatch(error.message, /super-secret-token/);
        return true;
      },
    );
  });
});

test('restartDaemonViaControlServer leaves an absent incumbent to the canonical start owner', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-restart-missing-' });
  assert.equal(await restartDaemonViaControlServer({
    cliHomeDir: fixture.path('cli'), serverUrl: 'http://127.0.0.1:3009',
    env: {}, stackName: 'restart-missing',
  }), null);
});

test('restartDaemonViaControlServer leaves a dead incumbent without a control port to the start owner', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-restart-dead-incomplete-' });
  const input = { cliHomeDir: fixture.path('cli'), serverUrl: 'http://127.0.0.1:3009', env: {} };
  await writeDaemonState({ ...input, state: { pid: process.pid, startedAt: Date.now() } });
  // The OS signal probe is the boundary; exercise the real control-state and restart owners.
  const kill = process.kill;
  t.mock.method(process, 'kill', (pid, signal) => {
    if (pid === process.pid && signal === 0) throw Object.assign(new Error('process absent'), { code: 'ESRCH' });
    return kill.call(process, pid, signal);
  });
  assert.equal(await restartDaemonViaControlServer(input), null);
  assert.equal((await readDaemonControlState(input)).reason, 'daemon_not_running');
});

test('restartDaemonViaControlServer reports a live incumbent without a control port', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-restart-live-incomplete-' });
  const input = { cliHomeDir: fixture.path('cli'), serverUrl: 'http://127.0.0.1:3009', env: {} };
  await writeDaemonState({ ...input, state: { pid: process.pid, startedAt: Date.now() } });
  await assert.rejects(restartDaemonViaControlServer(input), /unavailable \(missing_http_port\)/);
  assert.equal((await readDaemonControlState(input)).reason, 'missing_http_port');
});

test('restartDaemonViaControlServer does not treat an inconclusive incumbent probe as absence', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-restart-inconclusive-' });
  const cliHomeDir = fixture.path('cli');
  const serverUrl = 'http://127.0.0.1:3009';
  await writeDaemonState({ cliHomeDir, serverUrl, env: {},
    state: { pid: process.pid, httpPort: 3009, startedAt: Date.now() } });
  // OS signal probes are a system boundary. A probe failure proves neither
  // absence nor authority to launch a replacement.
  const kill = process.kill;
  t.mock.method(process, 'kill', (pid, signal) => {
    if (pid === process.pid && signal === 0) throw Object.assign(new Error('probe failed'), { code: 'EIO' });
    return kill.call(process, pid, signal);
  });
  await assert.rejects(restartDaemonViaControlServer({ cliHomeDir, serverUrl, env: {} }),
    /daemon_liveness_inconclusive/);
});

test('restartDaemonViaControlServer resolves only after the replacement daemon is pingable', async () => {
  const observed = [];
  let readCount = 0;

  const result = await restartDaemonViaControlServer({
    cliHomeDir: '/tmp/hstack-home',
    internalServerUrl: 'http://127.0.0.1:3009',
    timeoutMs: 100,
    pollMs: 1,
    delayImpl: async () => {},
    readDaemonControlStateImpl: async () => {
      readCount += 1;
      const pid = readCount < 3 ? 111 : 222;
      const httpPort = pid === 111 ? 5001 : 5002;
      observed.push(`read:${pid}`);
      return {
        ok: true,
        statePath: '/tmp/daemon.state.json',
        state: { pid, httpPort, controlToken: 'state-token' },
        pid,
        httpPort,
        controlToken: 'state-token',
      };
    },
    daemonControlPostImpl: async ({ path, httpPort }) => {
      observed.push(`${path}:${httpPort}`);
      if (path === '/restart') return { status: 'restarting' };
      if (path === '/ping') return { status: 'ok' };
      throw new Error(`unexpected path ${path}`);
    },
  });

  assert.equal(result.status, 'restarting');
  assert.equal(result.pid, 222);
  assert.deepEqual(observed, [
    'read:111',
    '/restart:5001',
    'read:111',
    'read:222',
    '/ping:5002',
  ]);
});

test('restartDaemonViaControlServer probes readiness at the confirmation deadline', async () => {
  let now = 0;
  let readCount = 0;
  const result = await restartDaemonViaControlServer({
    cliHomeDir: '/tmp/hstack-home',
    internalServerUrl: 'http://127.0.0.1:3009',
    timeoutMs: 100,
    pollMs: 100,
    nowImpl: () => now,
    delayImpl: async () => {
      await new Promise((resolve) => setTimeout(resolve, 150));
      now += 100;
    },
    readDaemonControlStateImpl: async () => {
      readCount += 1;
      const pid = readCount < 3 ? 111 : 222;
      return {
        ok: true,
        statePath: '/tmp/daemon.state.json',
        state: { pid, httpPort: 5000 + readCount, controlToken: 'state-token' },
        pid,
        httpPort: 5000 + readCount,
        controlToken: 'state-token',
      };
    },
    daemonControlPostImpl: async ({ path }) => {
      if (path === '/restart') return { status: 'restarting' };
      if (path === '/ping') return { status: 'ok' };
      throw new Error(`unexpected path ${path}`);
    },
  });

  assert.equal(result.pid, 222);
  assert.equal(now, 100);
});

test('restartDaemonViaControlServer posts the normalized successor dist fingerprint and confirms it', async () => {
  const observedBodies = [];
  let readCount = 0;

  await restartDaemonViaControlServer({
    cliHomeDir: '/tmp/hstack-home',
    internalServerUrl: 'http://127.0.0.1:3009',
    successorDistClosureFingerprint: ' ABC123DEF4567890 ',
    timeoutMs: 100,
    pollMs: 1,
    delayImpl: async () => {},
    readDaemonControlStateImpl: async () => {
      readCount += 1;
      const pid = readCount < 3 ? 111 : 222;
      return {
        ok: true,
        statePath: '/tmp/daemon.state.json',
        state: { pid, httpPort: 5000 + readCount, controlToken: 'state-token' },
        pid,
        httpPort: 5000 + readCount,
        controlToken: 'state-token',
      };
    },
    daemonControlPostImpl: async ({ path, body }) => {
      if (path === '/restart') {
        observedBodies.push(body);
        return { status: 'restarting' };
      }
      if (path === '/ping') return { status: 'ok', distClosureFingerprint: 'abc123def4567890' };
      throw new Error(`unexpected path ${path}`);
    },
  });

  assert.deepEqual(observedBodies, [{ successorDistClosureFingerprint: 'abc123def4567890' }]);
});

test('restartDaemonViaControlServer posts only the explicit successor server URL binding', async () => {
  const observedBodies = [];
  let readCount = 0;

  await restartDaemonViaControlServer({
    cliHomeDir: '/tmp/hstack-home',
    internalServerUrl: 'http://127.0.0.1:3009',
    successorServerUrls: {
      serverUrl: 'http://127.0.0.1:4301',
      webappUrl: 'http://qa-stack.localhost:4301',
    },
    timeoutMs: 100,
    pollMs: 1,
    delayImpl: async () => {},
    readDaemonControlStateImpl: async () => {
      readCount += 1;
      const pid = readCount < 3 ? 111 : 222;
      return {
        ok: true,
        statePath: '/tmp/daemon.state.json',
        state: { pid, httpPort: 5000 + readCount, controlToken: 'state-token' },
        pid,
        httpPort: 5000 + readCount,
        controlToken: 'state-token',
      };
    },
    daemonControlPostImpl: async ({ path, body }) => {
      if (path === '/restart') {
        observedBodies.push(body);
        return { status: 'restarting' };
      }
      if (path === '/ping') return { status: 'ok' };
      throw new Error(`unexpected path ${path}`);
    },
  });

  assert.deepEqual(observedBodies, [{
    successorServerUrls: {
      serverUrl: 'http://127.0.0.1:4301',
      webappUrl: 'http://qa-stack.localhost:4301',
    },
  }]);
});

test('restartDaemonViaControlServer rejects malformed successor fingerprints before control mutation', async () => {
  let readCalls = 0;
  let postCalls = 0;

  await assert.rejects(
    () => restartDaemonViaControlServer({
      cliHomeDir: '/tmp/hstack-home',
      internalServerUrl: 'http://127.0.0.1:3009',
      successorDistClosureFingerprint: 'not-a-fingerprint',
      readDaemonControlStateImpl: async () => {
        readCalls += 1;
        throw new Error('must not read daemon state');
      },
      daemonControlPostImpl: async () => {
        postCalls += 1;
      },
    }),
    /successor dist closure fingerprint/i,
  );

  assert.equal(readCalls, 0);
  assert.equal(postCalls, 0);
});

test('restartDaemonViaControlServer keeps the empty request compatible when no fingerprint is provided', async () => {
  const observedBodies = [];
  let readCount = 0;

  await restartDaemonViaControlServer({
    cliHomeDir: '/tmp/hstack-home',
    internalServerUrl: 'http://127.0.0.1:3009',
    timeoutMs: 100,
    pollMs: 1,
    delayImpl: async () => {},
    readDaemonControlStateImpl: async () => {
      readCount += 1;
      const pid = readCount < 3 ? 111 : 222;
      return {
        ok: true,
        statePath: '/tmp/daemon.state.json',
        state: { pid, httpPort: 5000 + readCount, controlToken: 'state-token' },
        pid,
        httpPort: 5000 + readCount,
        controlToken: 'state-token',
      };
    },
    daemonControlPostImpl: async ({ path, body }) => {
      if (path === '/restart') {
        observedBodies.push(body);
        return { status: 'restarting' };
      }
      if (path === '/ping') return { status: 'ok' };
      throw new Error(`unexpected path ${path}`);
    },
  });

  assert.deepEqual(observedBodies, [{}]);
});

test('restartDaemonViaControlServer does not confirm a successor with a different dist fingerprint', async () => {
  let readCount = 0;

  await assert.rejects(
    () => restartDaemonViaControlServer({
      cliHomeDir: '/tmp/hstack-home',
      internalServerUrl: 'http://127.0.0.1:3009',
      successorDistClosureFingerprint: 'abcdef1234567890',
      timeoutMs: 1,
      pollMs: 0,
      delayImpl: async () => {},
      readDaemonControlStateImpl: async () => {
        readCount += 1;
        const pid = readCount === 1 ? 111 : 222;
        return {
          ok: true,
          statePath: '/tmp/daemon.state.json',
          state: { pid, httpPort: 5000 + readCount, controlToken: 'state-token' },
          pid,
          httpPort: 5000 + readCount,
          controlToken: 'state-token',
        };
      },
      daemonControlPostImpl: async ({ path }) => {
        if (path === '/restart') return { status: 'restarting' };
        if (path === '/ping') {
          return { status: 'ok', distClosureFingerprint: '0000000000000000' };
        }
        throw new Error(`unexpected path ${path}`);
      },
    }),
    /fingerprint/i,
  );
});

test('restartDaemonViaControlServer passes stack identity to initial and replacement control-state reads', async () => {
  const observedContexts = [];
  let readCount = 0;
  const env = {
    HAPPIER_STACK_STACK: 'remote-dev',
    HAPPIER_STACK_ENV_FILE: '/tmp/remote-dev-env',
  };

  await restartDaemonViaControlServer({
    cliHomeDir: '/tmp/hstack-home',
    internalServerUrl: 'http://127.0.0.1:3009',
    stackName: 'remote-dev',
    env,
    timeoutMs: 100,
    pollMs: 1,
    delayImpl: async () => {},
    readDaemonControlStateImpl: async (context) => {
      observedContexts.push(context);
      readCount += 1;
      const pid = readCount < 3 ? 111 : 222;
      return {
        ok: true,
        statePath: '/tmp/daemon.state.json',
        state: { pid, httpPort: 5000 + readCount, controlToken: 'state-token' },
        pid,
        httpPort: 5000 + readCount,
        controlToken: 'state-token',
      };
    },
    daemonControlPostImpl: async ({ path }) => {
      if (path === '/restart') return { status: 'restarting' };
      if (path === '/ping') return { status: 'ok' };
      throw new Error(`unexpected path ${path}`);
    },
  });

  assert.equal(observedContexts.length, 3);
  for (const context of observedContexts) {
    assert.equal(context.cliHomeDir, '/tmp/hstack-home');
    assert.equal(context.serverUrl, 'http://127.0.0.1:3009');
    assert.equal(context.stackName, 'remote-dev');
    assert.equal(context.env, env);
  }
});

test('restartDaemonViaControlServer keeps daemon control posts bounded but long enough for loaded local daemons', async () => {
  const observedPosts = [];
  let readCount = 0;

  await restartDaemonViaControlServer({
    cliHomeDir: '/tmp/hstack-home',
    internalServerUrl: 'http://127.0.0.1:3009',
    env: { HAPPIER_DAEMON_RESTART_VERIFY_TIMEOUT_MS: '45000' },
    pollMs: 1,
    delayImpl: async () => {},
    readDaemonControlStateImpl: async () => {
      readCount += 1;
      const pid = readCount < 3 ? 111 : 222;
      return {
        ok: true,
        statePath: '/tmp/daemon.state.json',
        state: { pid, httpPort: 5000 + readCount, controlToken: 'state-token' },
        pid,
        httpPort: 5000 + readCount,
        controlToken: 'state-token',
      };
    },
    daemonControlPostImpl: async ({ path, timeoutMs }) => {
      observedPosts.push({ path, timeoutMs });
      if (path === '/restart') return { status: 'restarting' };
      if (path === '/ping') return { status: 'ok' };
      throw new Error(`unexpected path ${path}`);
    },
  });

  assert.deepEqual(observedPosts, [
    { path: '/restart', timeoutMs: 10_000 },
    { path: '/ping', timeoutMs: 10_000 },
  ]);
});

test('resolveDaemonRestartConfirmTimeoutMs shares the stack daemon readiness budget', () => {
  assert.equal(resolveDaemonRestartConfirmTimeoutMs({}), 120_000);
  assert.equal(resolveDaemonRestartConfirmTimeoutMs({ HAPPIER_STACK_DAEMON_START_VERIFY_TIMEOUT_MS: '90000' }), 90_000);
  assert.equal(
    resolveDaemonRestartConfirmTimeoutMs({ HAPPIER_DAEMON_RESTART_VERIFY_TIMEOUT_MS: '45000' }),
    45_000,
  );
  assert.equal(
    resolveDaemonRestartConfirmTimeoutMs({ HAPPIER_DAEMON_RESTART_VERIFY_TIMEOUT_MS: 'not-a-number' }),
    120_000,
  );
  assert.equal(
    resolveDaemonRestartConfirmTimeoutMs({}, 250),
    250,
  );
});
