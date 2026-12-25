// @happier-test-preparation source-condition
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import os from 'node:os';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createTempFixture } from './testkit/core/temp_fixture.mjs';
import { sanitizeStackTestRunnerEnv } from './utils/test/test_env.mjs';

import {
  cleanupFailedRestartAttempt,
  createOuterStackRuntimeStartPublication,
  inspectExistingStartLikeRuntime,
  runStackScriptWithStackEnv,
  shouldAdoptOccupiedRuntimePortsForRecovery,
  shouldAttachToLiveBackgroundRuntime,
  shouldPreserveBackgroundRunnerAfterReadinessFailure,
  waitForBackgroundStackReadiness,
} from './stack/run_script_with_stack_env.mjs';
import { withPatchedProcessEnv } from './testkit/core/env_scope.mjs';
import { getComponentDir } from './utils/paths/paths.mjs';
import { resolveStackCredentialPaths } from './utils/auth/credentials_paths.mjs';
import {
  readStackRuntimeStateFile,
  recordStackRuntimeServerActivation,
  recordStackRuntimeStart,
  recordStackRuntimeUpdate,
} from './utils/stack/runtime_state.mjs';
import { isTcpPortFree } from './utils/net/ports.mjs';
import {
  isCliDistBuildLockActive,
  resolveCliDistBuildLockPath,
  withCliDistBuildLock,
} from './utils/proc/cliDistBuildLock.mjs';

async function withListeningServer() {
  const server = http.createServer((req, res) => {
    if (req.url === '/health' || req.url === '/ready') {
      res.statusCode = 200;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ status: 'ok', service: 'happier-server' }));
      return;
    }
    res.statusCode = 204;
    res.end();
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? Number(address.port) : 0;
  return {
    port,
    async close() {
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

/** A background start waits for its daemon only when the Stack has credentials for its Server. */
async function signedInStack(dir, serverUrl) {
  const cliHomeDir = join(dir, 'cli');
  const env = { HAPPIER_STACK_CLI_HOME_DIR: cliHomeDir };
  const { serverScopedPath } = resolveStackCredentialPaths({ cliHomeDir, serverUrl, env });
  await mkdir(dirname(serverScopedPath), { recursive: true });
  await writeFile(serverScopedPath, 'fixture-credential', 'utf8');
  return env;
}

async function reserveUnusedPort() {
  const listener = await withListeningServer();
  const port = listener.port;
  await listener.close();
  return port;
}

test('background readiness timeout preserves a live progressing runner but not a hard failure', () => {
  const timeout = Object.assign(new Error('still starting'), { code: 'ESTACKREADINESSPENDING' });
  assert.equal(shouldPreserveBackgroundRunnerAfterReadinessFailure(timeout, { runnerAlive: true }), true);
  assert.equal(shouldPreserveBackgroundRunnerAfterReadinessFailure(timeout, { runnerAlive: false }), false);
  assert.equal(
    shouldPreserveBackgroundRunnerAfterReadinessFailure(new Error('invalid configuration'), {
      runnerAlive: true,
    }),
    false,
  );
});

test('background readiness waits for canonical owned-server publication after health', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-server-publication-' });
  const runtimeStatePath = fixture.path('stack.runtime.json');
  const expectedRuntimeState = await recordStackRuntimeStart(runtimeStatePath, {
    stackName: 'server-publication', script: 'run.mjs', ownerPid: process.pid,
  });
  let healthProbes = 0;
  let runnerObservations = 0;
  const readiness = {
    stackName: 'server-publication', scriptPath: 'run.mjs', args: ['--no-daemon'],
    env: {}, runtimeStatePath, expectedRuntimeState,
    isRunnerAlive: () => { runnerObservations += 1; return true; },
    waitForServerReadyImpl: async () => { healthProbes += 1; },
  };
  await assert.rejects(waitForBackgroundStackReadiness({ ...readiness, timeoutMs: 30 }),
    { code: 'ESTACKREADINESSPENDING' }, 'healthy HTTP must not precede owned-process publication');
  assert.equal(healthProbes, 0, 'HTTP is asked only once an owned process is published');

  // Adoption has no wrapper: its canonical listener publication is sufficient.
  await recordStackRuntimeServerActivation(runtimeStatePath, {
    listenerPid: process.pid, wrapperPid: null, stablePort: 12345,
  });
  await waitForBackgroundStackReadiness(readiness);

  await recordStackRuntimeUpdate(runtimeStatePath, {
    processes: { serverPid: null, serverWrapperPid: process.pid },
  });
  await waitForBackgroundStackReadiness(readiness);

  await assert.rejects(waitForBackgroundStackReadiness({ ...readiness, timeoutMs: 30,
    expectedRuntimeState: { ...expectedRuntimeState, ownerPid: process.pid + 1 },
  }), { code: 'ESTACKREADINESSPENDING' }, 'another owner cannot satisfy this start');
  await recordStackRuntimeServerActivation(runtimeStatePath, {
    managedBackendPid: process.pid, stablePort: 12345, backendPort: 12346, mode: 'managed-backend',
  });
  await assert.rejects(waitForBackgroundStackReadiness({ ...readiness, timeoutMs: 30 }),
    { code: 'ESTACKREADINESSPENDING' }, 'the managed public gateway is not published yet');
  await recordStackRuntimeServerActivation(runtimeStatePath, {
    managedBackendPid: process.pid, managedGatewayPid: process.pid, stablePort: 12345,
    backendPort: 12346, mode: 'managed-gateway',
  });
  await waitForBackgroundStackReadiness(readiness);
  const settledRunnerObservations = runnerObservations;
  const settledHealthProbes = healthProbes;
  // Observe beyond the existing startup loop's cadence: publication ends its
  // liveness reads and HTTP probes rather than leaving an idle readiness task.
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(runnerObservations, settledRunnerObservations);
  assert.equal(healthProbes, settledHealthProbes);
});

test('background readiness uses supervised remote server publication and bypasses an external server', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-remote-server-publication-' });
  const runtimeStatePath = fixture.path('stack.runtime.json');
  const expectedRuntimeState = await recordStackRuntimeStart(runtimeStatePath, {
    stackName: 'remote-server-publication', script: 'dev.mjs', ownerPid: process.pid,
    placement: { server: 'target' },
  }, { env: { HAPPIER_STACK_REPO_DIR: fixture.root } });
  const readiness = {
    stackName: 'remote-server-publication', scriptPath: 'dev.mjs', args: ['--no-daemon'],
    env: {}, runtimeStatePath, expectedRuntimeState, isRunnerAlive: () => true,
    waitForServerReadyImpl: async () => {},
  };
  await assert.rejects(waitForBackgroundStackReadiness({ ...readiness, timeoutMs: 30 }),
    { code: 'ESTACKREADINESSPENDING' });
  await recordStackRuntimeUpdate(runtimeStatePath, {
    remoteTargets: { target: { services: { server: true }, serviceStatus: { server: 'running' } } },
  });
  await waitForBackgroundStackReadiness(readiness);
  await recordStackRuntimeUpdate(runtimeStatePath, {
    remoteTargets: { target: { serviceStatus: { server: 'stopped' } } },
  });
  const externalServerUrl = 'http://127.0.0.1:12345';
  for (const scriptPath of ['run.mjs', 'dev.mjs']) {
    await waitForBackgroundStackReadiness({
      ...readiness, scriptPath,
      args: ['--no-daemon', '--no-server', `--server-url=${externalServerUrl}`],
      internalServerUrl: 'http://127.0.0.1:54321',
      waitForServerReadyImpl: async url => { assert.equal(url, externalServerUrl); },
    });
  }
});

test('a repeated background start attaches to a live canonical owner even before all components are ready', () => {
  assert.equal(typeof shouldAttachToLiveBackgroundRuntime, 'function');
  assert.equal(
    shouldAttachToLiveBackgroundRuntime({
      background: true,
      wantsRestart: false,
      existingRuntimeStatus: { ownerRunning: true, canShortCircuit: false },
    }),
    true,
  );
  assert.equal(
    shouldAttachToLiveBackgroundRuntime({
      background: false,
      wantsRestart: false,
      existingRuntimeStatus: { ownerRunning: true, canShortCircuit: false },
    }),
    false,
  );
  assert.equal(
    shouldAttachToLiveBackgroundRuntime({
      background: true,
      wantsRestart: true,
      existingRuntimeStatus: { ownerRunning: true, canShortCircuit: false },
    }),
    false,
  );
});

test('external Home health cannot settle a background dev before its daemon placement is published', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-external-daemon-publication-' });
  const home = await withListeningServer();
  t.after(() => home.close());
  const internalServerUrl = `http://127.0.0.1:${home.port}`;
  const runtimeStatePath = fixture.path('stack.runtime.json');
  const stackName = 'external-daemon';
  const env = {
    HAPPIER_STACK_REPO_DIR: fixture.root,
    HAPPIER_STACK_STORAGE_DIR: fixture.root,
    HAPPIER_STACK_AUTH_FLOW: '1',
  };
  await recordStackRuntimeStart(runtimeStatePath, {
    stackName, script: 'dev.mjs', ownerPid: process.pid,
    serverConnection: { internalServerUrl, publicServerUrl: internalServerUrl },
  }, { env });
  const expectedRuntimeState = await recordStackRuntimeStart(
    runtimeStatePath,
    createOuterStackRuntimeStartPublication({ stackName, scriptPath: 'dev.mjs', ownerPid: process.pid, env }),
    { env },
  );
  const input = {
    stackName, scriptPath: 'dev.mjs',
    args: ['--no-server', '--no-ui', `--server-url=${internalServerUrl}`],
    env,
    runtimeStatePath, expectedRuntimeState, internalServerUrl,
    checkDaemonStateImpl: async () => ({ status: 'stopped' }),
  };
  await assert.rejects(waitForBackgroundStackReadiness({ ...input, isRunnerAlive: () => false }),
    /runner exited before/, 'an exiting runner cannot borrow an external Home as its readiness');
  await assert.rejects(waitForBackgroundStackReadiness({ ...input, timeoutMs: 30 }),
    { code: 'ESTACKREADINESSPENDING' }, 'a previous owner publication cannot satisfy the new runner');

  await recordStackRuntimeUpdate(runtimeStatePath, {
    serverConnection: { internalServerUrl, publicServerUrl: internalServerUrl },
    placement: { server: 'external', daemon: 'worker' },
    remoteTargets: { worker: {
      status: 'starting', phase: 'credentials', services: { daemon: true },
      serviceStatus: { daemon: 'sign-in-required' },
    } },
  });
  assert.deepEqual(await waitForBackgroundStackReadiness(input), { status: 'sign-in-required' });
});

test('background readiness leaves deferred-auth daemon startup to the inner runner', async () => {
  for (const env of [
    { HAPPIER_STACK_AUTH_FLOW: '1' },
    { HAPPIER_STACK_DAEMON_WAIT_FOR_AUTH: '1' },
    { HAPPIER_STACK_AUTH_FLOW: 'true' },
    { HAPPIER_STACK_DAEMON_WAIT_FOR_AUTH: 'true' },
    { HAPPIER_STACK_TUI: '1' },
  ]) {
    const server = await withListeningServer();
    try {
      await waitForBackgroundStackReadiness({
        stackName: 'deferred-auth', scriptPath: 'run.mjs', env,
        runtimeStatePath: '/missing/stack.runtime.json',
        internalServerUrl: `http://127.0.0.1:${server.port}`, timeoutMs: 1_000,
        checkDaemonStateImpl: async () => null, isRunnerAlive: () => false,
      });
    } finally {
      await server.close();
    }
  }
});

test('background readiness still awaits an ordinarily requested daemon', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-ordinary-daemon-start-' });
  const cliHomeDir = fixture.path('cli');
  const internalServerUrl = 'http://127.0.0.1:1';
  const env = { HAPPIER_STACK_CLI_HOME_DIR: cliHomeDir };
  const credentialPath = resolveStackCredentialPaths({ cliHomeDir, serverUrl: internalServerUrl, env }).serverScopedPath;
  await mkdir(dirname(credentialPath), { recursive: true });
  await writeFile(credentialPath, 'fixture-credential', 'utf8');
  await assert.rejects(waitForBackgroundStackReadiness({
    stackName: 'ordinary-start', scriptPath: 'run.mjs', env,
    runtimeStatePath: fixture.path('stack.runtime.json'), internalServerUrl, timeoutMs: 1_000,
    waitForServerReadyImpl: async () => ({ status: 'ready' }),
    checkDaemonStateImpl: async () => null, isRunnerAlive: () => false,
  }), /runner exited before requested daemon readiness was published/);
});

for (const [scriptPath, runtimeMode] of [['run.mjs', 'source-snapshot'], ['dev.mjs', 'source']]) {
  test(`background ${scriptPath} readiness accepts the supervised remote daemon without local daemon state`, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-background-remote-ready-' });
    const runtimeStatePath = fixture.path('stack.runtime.json');
    const runtimeModule = new URL('./utils/stack/runtime_state.mjs', import.meta.url).href;
    // The disposable process stands in for a target/controller lifecycle. Real
    // HTTP and runtime publication feed the real outer readiness consumer.
    const child = spawn(process.execPath, ['--input-type=module', '-e', `
      import http from 'node:http';
      import { recordStackRuntimeStart, recordStackRuntimeUpdate } from ${JSON.stringify(runtimeModule)};
      const statePath = ${JSON.stringify(runtimeStatePath)};
      const started = await recordStackRuntimeStart(statePath, {
        stackName: 'remote-ready', script: ${JSON.stringify(scriptPath)}, ownerPid: process.pid,
        runtimeMode: ${JSON.stringify(runtimeMode)}, placement: { daemon: 'target' },
        sourceRuntimeIdentities: {},
      });
      const initialStatus = ${JSON.stringify(runtimeMode === 'source-snapshot' ? 'running' : 'starting')};
      await recordStackRuntimeUpdate(statePath, {
        sourceRuntimeIdentities: { daemon: { selected: 'replacement', loaded: null } },
        remoteTargets: { target: { services: { daemon: true }, status: initialStatus, phase: 'daemon-readiness',
          serviceStatus: { daemon: initialStatus }, runtimeMode: ${JSON.stringify(runtimeMode)},
          sourceRuntimeIdentities: { daemon: { selected: 'replacement', loaded: null } } } },
      });
      const server = http.createServer((_req, res) => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ status: 'ok', service: 'happier-server' }));
      });
      process.on('message', async () => {
        await recordStackRuntimeUpdate(statePath, {
          sourceRuntimeIdentities: { daemon: { selected: 'replacement', loaded: 'replacement' } },
          remoteTargets: { target: { status: 'running', serviceStatus: { daemon: 'running' },
            sourceRuntimeIdentities: { daemon: { selected: 'replacement', loaded: 'replacement' } } } },
        });
        process.send({ ready: true });
      });
      server.listen(0, '127.0.0.1', () => process.send({ port: server.address().port, started }));
    `], { env: sanitizeStackTestRunnerEnv(process.env, { isolatedStackRoot: fixture.root }),
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    t.after(async () => {
      if (child.exitCode != null || child.signalCode != null) return;
      const closed = once(child, 'close');
      child.kill('SIGKILL');
      await closed;
    });
    const [published] = await Promise.race([
      once(child, 'message'),
      once(child, 'exit').then(() => { throw new Error('disposable target exited before publication'); }),
    ]);
    const readiness = {
      stackName: 'remote-ready', scriptPath,
      env: { HAPPIER_STACK_CLI_HOME_DIR: fixture.path('cli'), HAPPIER_STACK_REPO_DIR: fixture.root },
      runtimeStatePath, internalServerUrl: `http://127.0.0.1:${published.port}`, timeoutMs: 750,
      sourceDaemonLaunchAttempt: { ownerPid: child.pid, ownerStartedAt: published.started.startedAt },
      isRunnerAlive: () => child.exitCode == null && child.signalCode == null,
    };
    await assert.rejects(waitForBackgroundStackReadiness({ ...readiness, timeoutMs: 50 }),
      { code: 'ESTACKREADINESSPENDING' }, 'worker startup and healthy HTTP do not prove daemon readiness');
    const ready = once(child, 'message');
    child.send('ready');
    await ready;
    await waitForBackgroundStackReadiness(readiness);
    await assert.rejects(waitForBackgroundStackReadiness({ ...readiness, timeoutMs: 50,
      sourceDaemonLaunchAttempt: { ...readiness.sourceDaemonLaunchAttempt, ownerPid: process.pid },
    }), { code: 'ESTACKREADINESSPENDING' }, 'a different controller cannot authenticate this launch');
  });
}

test('background dev readiness follows the selected external Home, not its unused allocated port', async () => {
  const unusedPort = await reserveUnusedPort();
  const server = await withListeningServer();
  const externalServerUrl = `http://127.0.0.1:${server.port}`;
  const temp = await withTempDir();
  const runtimeStatePath = join(temp.dir, 'stack.runtime.json');
  const daemonPid = 4321;
  try {
    await writeFile(runtimeStatePath, JSON.stringify({ processes: { daemonPid } }), 'utf8');
    for (const selection of [
      { args: ['--no-server', `--server-url=${externalServerUrl}`], env: {} },
      { args: [`--server-url=${externalServerUrl}`], env: {} },
      { args: ['--no-server'], env: { HAPPIER_SERVER_URL: externalServerUrl } },
      { args: ['--no-server', `--server-url=${externalServerUrl}`], env: {}, daemonRequested: true },
    ]) {
      await waitForBackgroundStackReadiness({
        stackName: 'external-relay',
        scriptPath: 'dev.mjs',
        args: [...selection.args, ...(selection.daemonRequested ? [] : ['--no-daemon'])],
        env: selection.env,
        runtimeStatePath,
        internalServerUrl: `http://127.0.0.1:${unusedPort}`,
        timeoutMs: 1_000,
        // Only the external daemon IPC boundary is substituted; endpoint selection and publication stay real.
        checkDaemonStateImpl: async (_cliHomeDir, { serverUrl }) => serverUrl === externalServerUrl
          ? { status: 'running', pid: daemonPid }
          : { status: 'stopped', pid: null },
      });
    }
  } finally {
    await server.close();
    await temp.cleanup();
  }
});

test('background runtime readiness does not await a daemon without credentials', async () => {
  const temp = await withTempDir();
  let daemonObservations = 0;
  try {
    await waitForBackgroundStackReadiness({
      stackName: 'runtime-no-auth',
      scriptPath: 'run.mjs',
      runtimeBackedStart: true,
      env: { HAPPIER_STACK_CLI_HOME_DIR: join(temp.dir, 'cli') },
      runtimeStatePath: join(temp.dir, 'stack.runtime.json'),
      internalServerUrl: 'http://127.0.0.1:4010',
      timeoutMs: 50,
      waitForServerReadyImpl: async () => {},
      isRunnerAlive: () => true,
      checkDaemonStateImpl: async () => {
        daemonObservations += 1;
        return { status: 'stopped', pid: null };
      },
    });

    assert.equal(daemonObservations, 0);
  } finally {
    await temp.cleanup();
  }
});

for (const daemonDistFingerprint of [null, 'aaaaaaaaaaaaaaaa']) {
  test('source background restart readiness rejects the incumbent and accepts the replacement ' + (daemonDistFingerprint ? 'with' : 'without') + ' a build fingerprint', async () => {
    const temp = await withTempDir();
    const runtimeStatePath = join(temp.dir, 'stack.runtime.json');
    const cliHomeDir = join(temp.dir, 'cli');
    const env = { HAPPIER_STACK_CLI_HOME_DIR: cliHomeDir };
    const credentialPath = resolveStackCredentialPaths({
      cliHomeDir, serverUrl: 'http://127.0.0.1:1', env,
    }).serverScopedPath;
    await mkdir(dirname(credentialPath), { recursive: true });
    // This flow tests the presence gate; authenticated daemon IPC is the OS boundary below.
    await writeFile(credentialPath, 'fixture-credential', 'utf8');
    const launchOwnerPid = 4101;
    const launchOwnerStartedAt = '2026-07-27T08:00:00.000Z';
    const launchOwnerFingerprint = 'owner-launch-incarnation';
    const incumbentDaemonPid = 4102;
    const incumbentProcessFingerprint = 'daemon-incumbent-incarnation';
    const replacementDaemonPid = 4103;
    const replacementProcessFingerprint = 'daemon-replacement-incarnation';
    const writeRuntimeDaemon = async ({
      daemonPid,
      daemonProcessFingerprint,
      daemonDistFingerprint,
      loaded = null,
    }) => {
      await writeFile(runtimeStatePath, `${JSON.stringify({
        runtimeMode: 'source-snapshot',
        sourceRuntimeIdentities: { daemon: { selected: 'replacement', loaded } },
        ownerPid: launchOwnerPid,
        startedAt: launchOwnerStartedAt,
        processes: { daemonPid },
        daemon: { distClosureFingerprint: daemonDistFingerprint },
        processInstances: {
          owner: { pid: launchOwnerPid, fingerprint: launchOwnerFingerprint },
          processes: {
            daemonPid: { pid: daemonPid, fingerprint: daemonProcessFingerprint },
          },
        },
      })}\n`, 'utf8');
    };
    await writeRuntimeDaemon({
      daemonPid: incumbentDaemonPid,
      daemonProcessFingerprint: incumbentProcessFingerprint,
      daemonDistFingerprint: daemonDistFingerprint,
    });

    let daemonObservations = 0;
    try {
      const readiness = {
        stackName: 'source-restart-generation-admission',
        scriptPath: 'dev.mjs',
        args: ['--restart'],
        env,
        runtimeStatePath,
        internalServerUrl: 'http://127.0.0.1:1',
        timeoutMs: 1_000,
        waitForServerReadyImpl: async () => {},
        isDaemonPreparationActiveImpl: () => ({ active: false, ownerId: null }),
        checkDaemonStateImpl: async () => {
          daemonObservations += 1;
          if (daemonObservations === 1) {
            return {
              status: 'running',
              pid: incumbentDaemonPid,
              processInstanceFingerprint: incumbentProcessFingerprint,
              distClosureFingerprint: daemonDistFingerprint,
            };
          }
          await writeRuntimeDaemon({
            daemonPid: replacementDaemonPid,
            daemonProcessFingerprint: replacementProcessFingerprint,
            daemonDistFingerprint: daemonDistFingerprint,
            loaded: daemonObservations >= 3 ? 'replacement' : null,
          });
          return {
            status: 'running',
            pid: replacementDaemonPid,
            processInstanceFingerprint: replacementProcessFingerprint,
            distClosureFingerprint: daemonDistFingerprint,
          };
        },
        isRunnerAlive: () => true,
        sourceDaemonLaunchAttempt: {
          ownerPid: launchOwnerPid,
          ownerStartedAt: launchOwnerStartedAt,
          incumbentDaemonPid,
          incumbentDaemonProcessInstanceFingerprint: incumbentProcessFingerprint,
        },
      };
      await waitForBackgroundStackReadiness(readiness);

      assert.equal(daemonObservations, 3, 'a live replacement waits for its loaded identity publication');
      await assert.rejects(waitForBackgroundStackReadiness({
        ...readiness, timeoutMs: 30,
        sourceDaemonLaunchAttempt: { ...readiness.sourceDaemonLaunchAttempt, ownerPid: launchOwnerPid + 1 },
      }), { code: 'ESTACKREADINESSPENDING' }, 'a different launch owner cannot satisfy readiness');
      await assert.rejects(waitForBackgroundStackReadiness({
        ...readiness, timeoutMs: 30, expectedDaemonDistClosureFingerprint: 'bbbbbbbbbbbbbbbb',
      }), { code: 'ESTACKREADINESSPENDING' }, 'an explicitly expected build still has to match');
    } finally {
      await temp.cleanup();
    }
  });
}

test('background readiness gives daemon publication a full bounded budget after slow server health', async () => {
  const temp = await withTempDir();
  const runtimeStatePath = join(temp.dir, 'stack.runtime.json');
  const daemonPid = 4321;
  await writeFile(runtimeStatePath, `${JSON.stringify({ processes: { daemonPid } })}\n`, 'utf8');

  let daemonObservations = 0;
  try {
    await waitForBackgroundStackReadiness({
      stackName: 'slow-server-then-daemon',
      scriptPath: 'run.mjs',
      env: await signedInStack(temp.dir, 'http://127.0.0.1:1'),
      runtimeStatePath,
      internalServerUrl: 'http://127.0.0.1:1',
      timeoutMs: 500,
      waitForServerReadyImpl: async () => {
        await new Promise((resolve) => setTimeout(resolve, 400));
      },
      checkDaemonStateImpl: async () => {
        daemonObservations += 1;
        return daemonObservations === 1
          ? { status: 'stopped', pid: null }
          : { status: 'running', pid: daemonPid };
      },
      isRunnerAlive: () => true,
    });
    assert.equal(daemonObservations, 2);
  } finally {
    await temp.cleanup();
  }
});

test('background readiness waits for canonical server health after a maintenance response', async () => {
  const temp = await withTempDir();
  const runtimeStatePath = join(temp.dir, 'stack.runtime.json');
  const daemonPid = 4876;
  await writeFile(runtimeStatePath, `${JSON.stringify({ processes: { daemonPid } })}\n`, 'utf8');

  let healthRequests = 0;
  let daemonObservations = 0;
  const server = http.createServer((req, res) => {
    if (req.url === '/health') {
      healthRequests += 1;
      res.setHeader('content-type', 'application/json');
      if (healthRequests === 1) {
        res.statusCode = 503;
        res.end(JSON.stringify({ status: 'maintenance' }));
        return;
      }
      res.statusCode = 200;
      res.end(JSON.stringify({ status: 'ok', service: 'happier-server' }));
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? Number(address.port) : 0;

  try {
    await waitForBackgroundStackReadiness({
      stackName: 'maintenance-then-healthy',
      scriptPath: 'run.mjs',
      env: await signedInStack(temp.dir, `http://127.0.0.1:${port}`),
      runtimeStatePath,
      internalServerUrl: `http://127.0.0.1:${port}`,
      timeoutMs: 1_000,
      checkDaemonStateImpl: async () => {
        daemonObservations += 1;
        return { status: 'running', pid: daemonPid };
      },
      isRunnerAlive: () => true,
    });

    assert.equal(healthRequests, 2);
    assert.equal(daemonObservations, 1);
  } finally {
    await new Promise((resolve) => server.close(() => resolve()));
    await temp.cleanup();
  }
});

test('background readiness gives a late-observed CLI preparation its bounded phase before daemon publication', async () => {
  const temp = await withTempDir();
  const runtimeStatePath = join(temp.dir, 'stack.runtime.json');
  const daemonPid = 5432;
  await writeFile(runtimeStatePath, `${JSON.stringify({ processes: { daemonPid } })}\n`, 'utf8');

  let preparationObservations = 0;
  let daemonObservations = 0;
  try {
    await waitForBackgroundStackReadiness({
      stackName: 'late-cli-preparation',
      scriptPath: 'dev.mjs',
      env: await signedInStack(temp.dir, 'http://127.0.0.1:1'),
      runtimeStatePath,
      internalServerUrl: 'http://127.0.0.1:1',
      timeoutMs: 500,
      preparationTimeoutMs: 500,
      waitForServerReadyImpl: async () => {},
      isDaemonPreparationActiveImpl: () => {
        preparationObservations += 1;
        return preparationObservations === 2 || preparationObservations === 3;
      },
      checkDaemonStateImpl: async () => {
        daemonObservations += 1;
        return daemonObservations < 4
          ? { status: 'stopped', pid: null }
          : { status: 'running', pid: daemonPid };
      },
      isRunnerAlive: () => true,
    });

    assert.equal(preparationObservations, 4);
    assert.equal(daemonObservations, 4);
  } finally {
    await temp.cleanup();
  }
});

test('background readiness gives each real CLI build-lock owner a bounded preparation phase', async t => {
  // These temporary lock owners model preparation before admission; they do
  // not compile or publish workspace bytes under the executor's reservation.
  withPatchedProcessEnv(t, { HAPPIER_WORKSPACE_DIST_BUILD_LOCK_WAIT_ALLOWED: undefined });
  const temp = await withTempDir();
  const runtimeStatePath = join(temp.dir, 'stack.runtime.json');
  const lockPath = resolveCliDistBuildLockPath(temp.dir);
  const daemonPid = 5687;
  await writeFile(runtimeStatePath, `${JSON.stringify({ processes: { daemonPid } })}\n`, 'utf8');

  let successorBuildCompleted = false;
  const predecessorBuild = withCliDistBuildLock(
    async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    },
    { lockPath, timeoutMs: 2_000, pollIntervalMs: 5 },
  );
  while (!isCliDistBuildLockActive(lockPath)) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const successorBuild = withCliDistBuildLock(
    async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
      successorBuildCompleted = true;
    },
    { lockPath, timeoutMs: 2_000, pollIntervalMs: 5 },
  );

  try {
    await waitForBackgroundStackReadiness({
      stackName: 'successive-cli-preparation-owners',
      scriptPath: 'dev.mjs',
      env: { HAPPIER_STACK_REPO_DIR: temp.dir },
      runtimeStatePath,
      internalServerUrl: 'http://127.0.0.1:1',
      timeoutMs: 500,
      preparationTimeoutMs: 500,
      waitForServerReadyImpl: async () => {},
      checkDaemonStateImpl: async () =>
        successorBuildCompleted
          ? { status: 'running', pid: daemonPid }
          : { status: 'stopped', pid: null },
      isRunnerAlive: () => true,
    });
  } finally {
    await Promise.allSettled([predecessorBuild, successorBuild]);
    await temp.cleanup();
  }
});

test('background readiness does not await a daemon disabled by --no-daemon', async () => {
  const server = await withListeningServer();
  try {
    await waitForBackgroundStackReadiness({
      stackName: 'server-only', scriptPath: 'run.mjs', args: ['--no-daemon'], env: {},
      runtimeStatePath: '/missing/stack.runtime.json',
      internalServerUrl: `http://127.0.0.1:${server.port}`, timeoutMs: 1_000,
      checkDaemonStateImpl: async () => null, isRunnerAlive: () => false,
    });
  } finally {
    await server.close();
  }
});

test('background readiness rejects a stale target worker projection after child lifecycle publication', async () => {
  const temp = await withTempDir();
  const runtimeStatePath = join(temp.dir, 'stack.runtime.json');
  const stackName = 'target-hosted-daemon';
  const ownerPid = process.pid;
  await recordStackRuntimeStart(runtimeStatePath, {
    stackName,
    script: 'previous-dev.mjs',
    ephemeral: true,
    ownerPid,
    ports: {},
    placement: { daemon: 'mac' },
    remoteTargets: {
      mac: {
        services: { daemon: true },
        status: 'running',
      },
    },
  });
  const expectedRuntimeState = await recordStackRuntimeStart(
    runtimeStatePath,
    createOuterStackRuntimeStartPublication({
      stackName,
      scriptPath: 'dev.mjs',
      ephemeral: true,
      ownerPid,
      ports: { server: 4_201 },
      runtimeSnapshotId: null,
    }),
  );

  await recordStackRuntimeStart(runtimeStatePath, {
    stackName,
    script: 'dev.mjs',
    ephemeral: true,
    ownerPid,
    ports: { server: 4_201 },
  });
  const runtimeAfterChildStart = await readStackRuntimeStateFile(runtimeStatePath);
  assert.equal(runtimeAfterChildStart?.placement?.daemon, 'mac');
  assert.equal(runtimeAfterChildStart?.remoteTargets?.mac?.status, 'running');

  try {
    await assert.rejects(waitForBackgroundStackReadiness({
      stackName,
      scriptPath: 'dev.mjs',
      env: {},
      runtimeStatePath,
      expectedRuntimeState,
      internalServerUrl: 'http://127.0.0.1:1',
      timeoutMs: 50,
      waitForServerReadyImpl: async () => {},
      isDaemonPreparationActiveImpl: () => false,
      isRunnerAlive: () => true,
    }), { code: 'ESTACKREADINESSPENDING' });
  } finally {
    await temp.cleanup();
  }
});

test('background readiness does not treat an unverified target worker as daemon ready', async () => {
  const temp = await withTempDir();
  const runtimeStatePath = join(temp.dir, 'stack.runtime.json');
  const stackName = 'target-worker-without-daemon-ready';
  const ownerPid = process.pid;
  const expectedRuntimeState = await recordStackRuntimeStart(
    runtimeStatePath,
    createOuterStackRuntimeStartPublication({
      stackName,
      scriptPath: 'dev.mjs',
      ephemeral: true,
      ownerPid,
      ports: { server: 4_202 },
      runtimeSnapshotId: null,
    }),
  );

  await recordStackRuntimeStart(runtimeStatePath, {
    stackName,
    script: 'dev.mjs',
    ephemeral: true,
    ownerPid,
    ports: { server: 4_202 },
  });
  await recordStackRuntimeUpdate(runtimeStatePath, {
    placement: { daemon: 'mac' },
    remoteTargets: {
      mac: {
        services: { daemon: true },
        status: 'running',
      },
    },
  });
  const runtimeAfterWorkerSpawn = await readStackRuntimeStateFile(runtimeStatePath);
  assert.equal(runtimeAfterWorkerSpawn?.remoteTargets?.mac?.status, 'running');

  try {
    await assert.rejects(waitForBackgroundStackReadiness({
      stackName,
      scriptPath: 'dev.mjs',
      env: {},
      runtimeStatePath,
      expectedRuntimeState,
      internalServerUrl: 'http://127.0.0.1:1',
      timeoutMs: 50,
      waitForServerReadyImpl: async () => {},
      isDaemonPreparationActiveImpl: () => false,
      isRunnerAlive: () => true,
    }), { code: 'ESTACKREADINESSPENDING' });
  } finally {
    await temp.cleanup();
  }
});

async function withTempDir() {
  const dir = await mkdtemp(join(os.tmpdir(), 'hstack-test-'));
  return {
    dir,
    async cleanup() {
      await rm(dir, { recursive: true, force: true });
    },
  };
}

async function spawnStackOwnedIdleProcess(t, { stackName, envPath }) {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    env: {
      ...sanitizeStackTestRunnerEnv(process.env),
      HAPPIER_STACK_STACK: stackName,
      HAPPIER_STACK_ENV_FILE: envPath,
      HAPPIER_STACK_PROCESS_KIND: 'server',
    },
    stdio: 'ignore',
  });
  t.after(() => {
    try {
      child.kill('SIGKILL');
    } catch {
      // already stopped
    }
  });
  await new Promise((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', reject);
  });
  return child;
}

test('a second detached background attachment preserves the existing owner and does not spawn another dev runner', async (t) => {
  const temp = await withTempDir();
  const storageDir = join(temp.dir, 'storage');
  const rootDir = join(temp.dir, 'repo');
  const stackName = 'background-attach-owner';
  const baseDir = join(storageDir, stackName);
  const envPath = join(baseDir, 'env');
  const launchMarkerPath = join(temp.dir, 'unexpected-dev-launch');
  const restore = withPatchedProcessEnv(t, { HAPPIER_STACK_STORAGE_DIR: storageDir });

  try {
    await Promise.all([
      mkdir(join(rootDir, 'scripts'), { recursive: true }),
      mkdir(join(rootDir, 'apps', 'server'), { recursive: true }),
      mkdir(join(rootDir, 'apps', 'cli'), { recursive: true }),
      mkdir(join(rootDir, 'apps', 'ui'), { recursive: true }),
      mkdir(baseDir, { recursive: true }),
    ]);
    await Promise.all([
      writeFile(join(rootDir, 'package.json'), '{"private":true}\n', 'utf8'),
      writeFile(join(rootDir, 'apps', 'server', 'package.json'), '{"private":true}\n', 'utf8'),
      writeFile(join(rootDir, 'apps', 'cli', 'package.json'), '{"private":true}\n', 'utf8'),
      writeFile(join(rootDir, 'apps', 'ui', 'package.json'), '{"private":true}\n', 'utf8'),
      writeFile(join(rootDir, 'scripts', 'dev.mjs'), `import { writeFile } from 'node:fs/promises'; await writeFile(${JSON.stringify(launchMarkerPath)}, 'launched\\n');\n`, 'utf8'),
      writeFile(
        envPath,
        [
          `HAPPIER_STACK_REPO_DIR=${rootDir}`,
          'HAPPIER_STACK_SERVER_COMPONENT=happier-server-light',
          'HAPPIER_STACK_DAEMON=0',
          'HAPPIER_STACK_MANAGED_INFRA=0',
        ].join('\n') + '\n',
        'utf8',
      ),
    ]);
    const incumbent = await spawnStackOwnedIdleProcess(t, { stackName, envPath });
    const runtimeStatePath = join(baseDir, 'stack.runtime.json');
    const initial = await recordStackRuntimeStart(runtimeStatePath, {
      stackName,
      script: 'dev.mjs',
      ephemeral: true,
      ownerPid: incumbent.pid,
      ports: {},
      logs: { runner: join(baseDir, 'logs', 'dev.existing.log') },
    });

    await runStackScriptWithStackEnv({
      rootDir,
      stackName,
      scriptPath: 'dev.mjs',
      args: ['--no-ui', '--no-daemon', '--no-dev-targets'],
      background: true,
    });

    await assert.rejects(readFile(launchMarkerPath, 'utf8'), { code: 'ENOENT' });
    const retained = await readStackRuntimeStateFile(runtimeStatePath);
    assert.equal(retained?.ownerPid, incumbent.pid);
    assert.equal(retained?.startedAt, initial.startedAt);
    assert.doesNotThrow(() => process.kill(incumbent.pid, 0));
  } finally {
    restore();
    await temp.cleanup();
  }
});

async function spawnStackOwnedHealthServer(t, { stackName, envPath }) {
  const child = spawn(process.execPath, ['-e', `
    const http = require('node:http');
    const server = http.createServer((req, res) => {
      if (req.url === '/health' || req.url === '/ready') {
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ status: 'ok', service: 'happier-server' }));
        return;
      }
      res.statusCode = 204;
      res.end();
    });
    server.listen(0, '127.0.0.1', () => process.stdout.write(String(server.address().port) + '\\n'));
    setInterval(() => {}, 1000);
  `], {
    env: {
      ...sanitizeStackTestRunnerEnv(process.env),
      HAPPIER_STACK_STACK: stackName,
      HAPPIER_STACK_ENV_FILE: envPath,
      HAPPIER_STACK_PROCESS_KIND: 'server',
    },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const port = await new Promise((resolve, reject) => {
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      output += String(chunk);
      const value = Number(output.split(/\r?\n/).find(Boolean));
      if (Number.isInteger(value) && value > 0) resolve(value);
    });
    child.once('error', reject);
    child.once('exit', (code) => reject(new Error(`stack-owned health server exited early (${code ?? 'unknown'})`)));
  });
  const close = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    child.stdout?.destroy();
  };
  t.after(close);
  return { child, pid: child.pid, port, close };
}

async function spawnMetroLikeServer({ includeNeedle = '' } = {}) {
  const needle = String(includeNeedle ?? '').trim();
  const script = `
    const http = require('http');
    const needle = process.argv[2] || '';
    const srv = http.createServer((req, res) => {
      if (req.url === '/status') {
        res.statusCode = 200;
        res.end('packager-status:running');
        return;
      }
      res.statusCode = 200;
      res.end('ok');
    });
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      console.log(JSON.stringify({ port, pid: process.pid, needle }));
    });
    setInterval(() => {}, 1000);
  `.trim();
  const args = ['-e', script, ...(needle ? [needle] : [])];
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'ignore'] });
  const line = await new Promise((resolve, reject) => {
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d.toString();
      const idx = buf.indexOf('\n');
      if (idx >= 0) resolve(buf.slice(0, idx));
    });
    child.on('error', reject);
    child.on('exit', (code) => reject(new Error(`[test] metro-like child exited unexpectedly (code=${code ?? 'unknown'})`)));
  });
  const meta = JSON.parse(String(line ?? '').trim());
  return {
    child,
    port: Number(meta.port),
    needle: String(meta.needle ?? ''),
    async kill() {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
    },
  };
}

test('dev restart delegates source preparation to the development owner for every server topology', async (t) => {
  const temp = await withTempDir();
  const storageDir = join(temp.dir, 'storage');
  const rootDir = join(temp.dir, 'repo');
  const serverDir = join(rootDir, 'apps', 'server');
  const restore = withPatchedProcessEnv(t, { HAPPIER_STACK_STORAGE_DIR: storageDir });

  try {
    await mkdir(join(rootDir, 'scripts'), { recursive: true });
    await mkdir(serverDir, { recursive: true });
    await mkdir(join(rootDir, 'apps', 'cli'), { recursive: true });
    await mkdir(join(rootDir, 'apps', 'ui'), { recursive: true });
    await writeFile(join(rootDir, 'package.json'), '{"private":true}\n', 'utf8');
    await writeFile(
      join(rootDir, 'scripts', 'dev.mjs'),
      "import { writeFile } from 'node:fs/promises';\nimport { setTimeout as delay } from 'node:timers/promises';\nawait writeFile(process.env.DEV_START_MARKER, 'started\\n');\nawait delay(50);\nprocess.exit(17);\n",
      'utf8',
    );
    await writeFile(
      join(serverDir, 'preflight.mjs'),
      "import { writeFile } from 'node:fs/promises';\nawait writeFile(process.env.PREFLIGHT_MARKER, 'ran\\n');\nif (process.env.PREFLIGHT_FAIL === '1') process.exit(42);\n",
      'utf8',
    );
    await writeFile(join(serverDir, 'package.json'), JSON.stringify({
      name: '@happier-dev/server',
      private: true,
      scripts: { 'typecheck:runtime': 'node ./preflight.mjs' },
    }) + '\n', 'utf8');
    await writeFile(join(rootDir, 'apps', 'cli', 'package.json'), '{"name":"@happier-dev/cli","private":true}\n', 'utf8');
    await writeFile(join(rootDir, 'apps', 'ui', 'package.json'), '{"name":"@happier-dev/app","private":true}\n', 'utf8');

    const cases = [
      {
        name: 'no-server-env',
        args: ['--no-server'],
        env: ['HAPPIER_SERVER_URL=https://external.example.test'],
      },
      {
        name: 'explicit-server-url',
        args: ['--server-url=https://external.example.test'],
        env: [],
      },
      {
        name: 'local-server',
        args: [],
        env: [],
      },
      {
        name: 'local-server-watch-admits-prior-outputs',
        args: ['--watch'],
        env: ['PREFLIGHT_FAIL=1'],
      },
    ];
    for (const scenario of cases) {
      const stackName = `external-${scenario.name}`;
      const stackDir = join(storageDir, stackName);
      const markerPath = join(temp.dir, `${scenario.name}.preflight`);
      const devStartMarkerPath = join(temp.dir, `${scenario.name}.dev-start`);
      await mkdir(stackDir, { recursive: true });
      await writeFile(
        join(stackDir, 'env'),
        [
          `HAPPIER_STACK_REPO_DIR=${rootDir}`,
          'HAPPIER_STACK_SERVER_COMPONENT=happier-server',
          'HAPPIER_STACK_MANAGED_INFRA=0',
          `PREFLIGHT_MARKER=${markerPath}`,
          `DEV_START_MARKER=${devStartMarkerPath}`,
          ...scenario.env,
        ].join('\n') + '\n',
        'utf8',
      );

      await assert.rejects(
        runStackScriptWithStackEnv({
          rootDir,
          stackName,
          scriptPath: 'dev.mjs',
          args: [...scenario.args, '--no-ui', '--no-browser', '--no-daemon', '--no-dev-targets', '--restart'],
        }),
        /exited \(code=17/,
      );
      assert.equal(await readFile(devStartMarkerPath, 'utf8'), 'started\n');
      await assert.rejects(readFile(markerPath, 'utf8'), { code: 'ENOENT' });
    }
  } finally {
    restore();
    await temp.cleanup();
  }
});

test('background dev readiness follows the selected external server for ephemeral and pinned stacks', async (t) => {
  const temp = await withTempDir();
  const storageDir = join(temp.dir, 'storage');
  const rootDir = join(temp.dir, 'repo');
  const externalServer = await withListeningServer();
  const restore = withPatchedProcessEnv(t, {
    HAPPIER_STACK_STORAGE_DIR: storageDir,
    HAPPIER_STACK_STACK_BACKGROUND_READY_TIMEOUT_MS: '300',
  });

  try {
    await mkdir(join(rootDir, 'scripts'), { recursive: true });
    await mkdir(join(rootDir, 'apps', 'server'), { recursive: true });
    await mkdir(join(rootDir, 'apps', 'cli'), { recursive: true });
    await mkdir(join(rootDir, 'apps', 'ui'), { recursive: true });
    await writeFile(join(rootDir, 'package.json'), '{"private":true}\n', 'utf8');
    await writeFile(
      join(rootDir, 'scripts', 'dev.mjs'),
      "process.on('SIGTERM', () => process.exit(0)); setInterval(() => {}, 1000);\n",
      'utf8',
    );

    const externalServerUrl = `http://127.0.0.1:${externalServer.port}`;
    const cases = [
      { name: 'ephemeral-explicit', pinned: false, args: [`--server-url=${externalServerUrl}`], env: [] },
      { name: 'ephemeral-env', pinned: false, args: ['--no-server'], env: [`HAPPIER_SERVER_URL=${externalServerUrl}`] },
      { name: 'pinned-explicit', pinned: true, args: [`--server-url=${externalServerUrl}`], env: [] },
      { name: 'pinned-env', pinned: true, args: ['--no-server'], env: [`HAPPIER_SERVER_URL=${externalServerUrl}`] },
    ];

    for (const scenario of cases) {
      await t.test(scenario.name, async () => {
        const stackName = `background-external-${scenario.name}`;
        const stackDir = join(storageDir, stackName);
        const pinnedPort = scenario.pinned ? await reserveUnusedPort() : null;
        await mkdir(stackDir, { recursive: true });
        await writeFile(
          join(stackDir, 'env'),
          [
            `HAPPIER_STACK_REPO_DIR=${rootDir}`,
            'HAPPIER_STACK_SERVER_COMPONENT=happier-server-light',
            'HAPPIER_STACK_MANAGED_INFRA=0',
            ...(pinnedPort ? [`HAPPIER_STACK_SERVER_PORT=${pinnedPort}`] : []),
            ...scenario.env,
          ].join('\n') + '\n',
          'utf8',
        );

        try {
          await runStackScriptWithStackEnv({
            rootDir,
            stackName,
            scriptPath: 'dev.mjs',
            args: [...scenario.args, '--no-ui', '--no-browser', '--no-daemon', '--no-dev-targets'],
            background: true,
          });
        } finally {
          const runtimeState = await readFile(join(stackDir, 'stack.runtime.json'), 'utf8')
            .then((value) => JSON.parse(value))
            .catch(() => null);
          const ownerPid = Number(runtimeState?.ownerPid);
          if (Number.isFinite(ownerPid) && ownerPid > 1) {
            try {
              process.kill(process.platform === 'win32' ? ownerPid : -ownerPid, 'SIGTERM');
            } catch {
              // The failed readiness path already terminates its runner.
            }
          }
        }
      });
    }
  } finally {
    restore();
    await externalServer.close();
    await temp.cleanup();
  }
});

test('failed restart cleanup preserves a same-pid successor with a new lifecycle incarnation', async () => {
  const temp = await withTempDir();
  try {
    const stackName = 'restart-cleanup-incarnation-race';
    const baseDir = join(temp.dir, 'stack');
    const cliHomeDir = join(baseDir, 'cli');
    const envPath = join(baseDir, 'env');
    const runtimeStatePath = join(baseDir, 'stack.runtime.json');
    await mkdir(cliHomeDir, { recursive: true });
    await writeFile(envPath, `HAPPIER_STACK_STACK=${stackName}\n`, 'utf8');
    const predecessor = {
      version: 1,
      stackName,
      ownerPid: 999_999,
      startedAt: '2026-07-17T08:00:00.000Z',
      processes: {},
    };
    const successor = {
      ...predecessor,
      startedAt: '2026-07-17T08:00:00.001Z',
      sentinel: 'successor',
    };
    await writeFile(runtimeStatePath, `${JSON.stringify(successor)}\n`, 'utf8');

    await cleanupFailedRestartAttempt({
      rootDir: temp.dir,
      stackName,
      baseDir,
      env: {
        ...sanitizeStackTestRunnerEnv(process.env),
        HAPPIER_STACK_STACK: stackName,
        HAPPIER_STACK_ENV_FILE: envPath,
        HAPPIER_STACK_CLI_HOME_DIR: cliHomeDir,
        HAPPIER_STACK_SERVER_COMPONENT: 'happier-server-light',
      },
      runtimeStatePath,
      expectedRuntimeState: predecessor,
      wantsJson: true,
    });

    assert.deepEqual(JSON.parse(await readFile(runtimeStatePath, 'utf8')), successor);
  } finally {
    await temp.cleanup();
  }
});

test('failed restart cleanup finalizes a definitively unowned reused runner without signaling it', { timeout: 15_000 }, async (t) => {
  if (process.platform === 'win32') {
    t.skip('POSIX process-group signal observation');
    return;
  }

  const temp = await withTempDir();
  const stackName = 'restart-cleanup-process-tree-owner';
  const baseDir = join(temp.dir, 'stack');
  const cliHomeDir = join(baseDir, 'cli');
  const envPath = join(baseDir, 'env');
  const runtimeStatePath = join(baseDir, 'stack.runtime.json');
  const leaderSignalPath = join(temp.dir, 'leader-signal.txt');
  const listenerSignalPath = join(temp.dir, 'listener-signal.txt');
  await mkdir(cliHomeDir, { recursive: true });
  await writeFile(envPath, `HAPPIER_STACK_STACK=${stackName}\n`, 'utf8');

  const listenerSource = `
    const fs = require('fs');
    const net = require('net');
    const signalPath = process.argv[1];
    process.on('SIGTERM', () => {});
    process.on('SIGINT', () => {
      fs.writeFileSync(signalPath, 'SIGINT');
      process.exit(0);
    });
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      process.stdout.write(JSON.stringify({ listenerPid: process.pid, port: server.address().port }) + '\\n');
    });
  `;
  const leaderSource = `
    const fs = require('fs');
    const { spawn } = require('child_process');
    const leaderSignalPath = process.argv[1];
    const listenerSignalPath = process.argv[2];
    const listenerSource = process.argv[3];
    process.on('SIGTERM', () => {});
    process.on('SIGINT', () => {
      fs.writeFileSync(leaderSignalPath, 'SIGINT');
      process.exit(0);
    });
    spawn(process.execPath, ['-e', listenerSource, listenerSignalPath], {
      stdio: ['ignore', 'inherit', 'ignore'],
      env: { PATH: process.env.PATH },
    });
    setInterval(() => {}, 1000);
  `;
  const owner = spawn(
    process.execPath,
    ['-e', leaderSource, leaderSignalPath, listenerSignalPath, listenerSource],
    {
      detached: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { PATH: process.env.PATH },
    },
  );
  const listenerMeta = await new Promise((resolve, reject) => {
    let output = '';
    owner.stdout.on('data', (chunk) => {
      output += chunk.toString();
      const newline = output.indexOf('\n');
      if (newline >= 0) resolve(JSON.parse(output.slice(0, newline)));
    });
    owner.once('error', reject);
    owner.once('exit', (code) => reject(new Error(`fixture owner exited early (${code ?? 'unknown'})`)));
  });
  owner.unref();

  t.after(async () => {
    try {
      process.kill(-owner.pid, 'SIGKILL');
    } catch {
      // already stopped
    }
    await temp.cleanup();
  });

  const expectedRuntimeState = {
    version: 1,
    stackName,
    ownerPid: owner.pid,
    startedAt: '2026-07-20T09:30:00.000Z',
    processes: {},
  };
  await writeFile(runtimeStatePath, `${JSON.stringify(expectedRuntimeState)}\n`, 'utf8');

  const result = await cleanupFailedRestartAttempt({
    rootDir: temp.dir,
    stackName,
    baseDir,
    env: {
      ...sanitizeStackTestRunnerEnv(process.env),
      HAPPIER_STACK_STACK: stackName,
      HAPPIER_STACK_ENV_FILE: envPath,
      HAPPIER_STACK_CLI_HOME_DIR: cliHomeDir,
      HAPPIER_STACK_SERVER_COMPONENT: 'happier-server-light',
      HAPPIER_SERVER_SHUTDOWN_DEADLINE_MS: '100',
    },
    runtimeStatePath,
    expectedRuntimeState,
    wantsJson: true,
  });

  assert.equal(result.cleaned, true);
  assert.equal(result.reason, 'deleted');
  await assert.rejects(() => readFile(leaderSignalPath, 'utf8'), (error) => error?.code === 'ENOENT');
  await assert.rejects(() => readFile(listenerSignalPath, 'utf8'), (error) => error?.code === 'ENOENT');
  await assert.rejects(() => readFile(runtimeStatePath, 'utf8'), (error) => error?.code === 'ENOENT');
  assert.equal(Number(listenerMeta.listenerPid) > 1, true);
});

test('inspectExistingStartLikeRuntime does not short-circuit dev when server is up but Expo UI is down', async (t) => {
  const stackName = 'test-stack-ui-down';
  const temp = await withTempDir();
  const envPath = join(temp.dir, 'env');
  await writeFile(envPath, `HAPPIER_STACK_STACK=${stackName}\n`, 'utf8');
  const server = await spawnStackOwnedHealthServer(t, { stackName, envPath });
  const staleUiPort = await reserveUnusedPort();
  try {
    const runtimeState = {
      ownerPid: 999_999_999,
      ports: { server: server.port },
      processes: {
        serverPid: server.pid,
        expoPid: 999_999_997,
      },
      expo: {
        webPort: staleUiPort,
        port: staleUiPort,
        webEnabled: true,
      },
    };

    const status = await inspectExistingStartLikeRuntime({
      stackName,
      envPath,
      scriptPath: 'dev.mjs',
      args: [],
      runtimeState,
    });

    assert.equal(status.serverRunning, true);
    assert.equal(status.uiRunning, false);
    assert.equal(status.canShortCircuit, false);
    assert.equal(status.wasRunning, true);
    assert.equal(shouldAdoptOccupiedRuntimePortsForRecovery(status), true);
  } finally {
    await server.close();
    await temp.cleanup();
  }
});

test('partial runtime recovery refuses to adopt an occupied foreign backend port', async (t) => {
  const temp = await withTempDir();
  const storageDir = join(temp.dir, 'storage');
  const rootDir = join(temp.dir, 'repo');
  const stackName = 'partial-recovery-foreign-backend';
  const baseDir = join(storageDir, stackName);
  const envPath = join(baseDir, 'env');
  const markerPath = join(temp.dir, 'child-env.json');
  const restore = withPatchedProcessEnv(t, { HAPPIER_STACK_STORAGE_DIR: storageDir });
  const foreignBackend = await withListeningServer();

  try {
    await Promise.all([
      mkdir(join(rootDir, 'scripts'), { recursive: true }),
      mkdir(join(rootDir, 'apps', 'server'), { recursive: true }),
      mkdir(join(rootDir, 'apps', 'cli'), { recursive: true }),
      mkdir(join(rootDir, 'apps', 'ui'), { recursive: true }),
      mkdir(baseDir, { recursive: true }),
    ]);
    await Promise.all([
      writeFile(join(rootDir, 'package.json'), '{"private":true}\n', 'utf8'),
      writeFile(join(rootDir, 'apps', 'server', 'package.json'), '{"name":"@happier-dev/server","private":true}\n', 'utf8'),
      writeFile(join(rootDir, 'apps', 'cli', 'package.json'), '{"name":"@happier-dev/cli","private":true}\n', 'utf8'),
      writeFile(join(rootDir, 'apps', 'ui', 'package.json'), '{"name":"@happier-dev/app","private":true}\n', 'utf8'),
      writeFile(
        join(rootDir, 'scripts', 'dev.mjs'),
        "import { writeFile } from 'node:fs/promises'; await writeFile(process.env.PARTIAL_RECOVERY_MARKER, JSON.stringify({ backend: process.env.HAPPIER_STACK_SERVER_BACKEND_PORT }) + '\\n');\n",
        'utf8',
      ),
      writeFile(
        envPath,
        [
          `HAPPIER_STACK_REPO_DIR=${rootDir}`,
          'HAPPIER_STACK_SERVER_COMPONENT=happier-server',
          'HAPPIER_STACK_MANAGED_INFRA=0',
          'HAPPIER_STACK_DAEMON=0',
          `PARTIAL_RECOVERY_MARKER=${markerPath}`,
        ].join('\n') + '\n',
        'utf8',
      ),
    ]);
    const server = await spawnStackOwnedHealthServer(t, { stackName, envPath });
    await writeFile(
      join(baseDir, 'stack.runtime.json'),
      JSON.stringify({
        version: 1,
        stackName,
        ephemeral: true,
        ownerPid: 999_999,
        startedAt: '2026-08-13T08:00:00.000Z',
        ports: { server: server.port, backend: foreignBackend.port },
        processes: { serverPid: server.pid },
      }) + '\n',
      'utf8',
    );

    await assert.rejects(
      runStackScriptWithStackEnv({
        rootDir,
        stackName,
        scriptPath: 'dev.mjs',
        args: ['--no-ui', '--mobile', '--no-browser', '--no-daemon'],
      }),
      /cannot recover.*backend.*stack-owned/i,
    );
    await assert.rejects(readFile(markerPath, 'utf8'), { code: 'ENOENT' });
    assert.equal(await isTcpPortFree(foreignBackend.port), false, 'foreign backend listener must remain untouched');
  } finally {
    restore();
    await foreignBackend.close();
    await temp.cleanup();
  }
});

test('partial runtime recovery preserves a proven stack-owned light-server port', async (t) => {
  const temp = await withTempDir();
  const storageDir = join(temp.dir, 'storage');
  const rootDir = join(temp.dir, 'repo');
  const stackName = 'partial-recovery-light-server';
  const baseDir = join(storageDir, stackName);
  const envPath = join(baseDir, 'env');
  const markerPath = join(temp.dir, 'child-env.json');
  const restore = withPatchedProcessEnv(t, { HAPPIER_STACK_STORAGE_DIR: storageDir });

  try {
    await Promise.all([
      mkdir(join(rootDir, 'scripts'), { recursive: true }),
      mkdir(join(rootDir, 'apps', 'server'), { recursive: true }),
      mkdir(join(rootDir, 'apps', 'cli'), { recursive: true }),
      mkdir(join(rootDir, 'apps', 'ui'), { recursive: true }),
      mkdir(baseDir, { recursive: true }),
    ]);
    await Promise.all([
      writeFile(join(rootDir, 'package.json'), '{"private":true}\n', 'utf8'),
      writeFile(join(rootDir, 'apps', 'server', 'package.json'), '{"name":"@happier-dev/server","private":true}\n', 'utf8'),
      writeFile(join(rootDir, 'apps', 'cli', 'package.json'), '{"name":"@happier-dev/cli","private":true}\n', 'utf8'),
      writeFile(join(rootDir, 'apps', 'ui', 'package.json'), '{"name":"@happier-dev/app","private":true}\n', 'utf8'),
      writeFile(
        join(rootDir, 'scripts', 'dev.mjs'),
        "import { writeFile } from 'node:fs/promises'; await writeFile(process.env.PARTIAL_RECOVERY_MARKER, JSON.stringify({ server: process.env.HAPPIER_STACK_SERVER_PORT }) + '\\n');\n",
        'utf8',
      ),
      writeFile(
        envPath,
        [
          `HAPPIER_STACK_REPO_DIR=${rootDir}`,
          'HAPPIER_STACK_SERVER_COMPONENT=happier-server-light',
          'HAPPIER_STACK_MANAGED_INFRA=0',
          'HAPPIER_STACK_DAEMON=0',
          `PARTIAL_RECOVERY_MARKER=${markerPath}`,
        ].join('\n') + '\n',
        'utf8',
      ),
    ]);
    const server = await spawnStackOwnedHealthServer(t, { stackName, envPath });
    await writeFile(
      join(baseDir, 'stack.runtime.json'),
      JSON.stringify({
        version: 1,
        stackName,
        ephemeral: true,
        ownerPid: 999_999,
        startedAt: '2026-08-13T08:00:00.000Z',
        ports: { server: server.port },
        processes: { serverPid: server.pid },
      }) + '\n',
      'utf8',
    );

    await runStackScriptWithStackEnv({
      rootDir,
      stackName,
      scriptPath: 'dev.mjs',
      args: ['--no-server', '--no-ui', '--mobile', '--no-browser', '--no-daemon'],
    });
    assert.deepEqual(JSON.parse(await readFile(markerPath, 'utf8')), { server: String(server.port) });
  } finally {
    restore();
    await temp.cleanup();
  }
});

test('inspectExistingStartLikeRuntime does not short-circuit run when only Expo-side processes are alive', async () => {
  const status = await inspectExistingStartLikeRuntime({
    scriptPath: 'run.mjs',
    args: [],
    runtimeState: {
      processes: {
        expoPid: process.pid,
        expoTailscaleForwarderPid: process.pid,
      },
    },
  });

  assert.equal(status.serverRunning, false);
  assert.equal(status.uiRunning, false);
  assert.equal(status.wasRunning, true);
  assert.equal(status.canShortCircuit, false);
});

// A plain start of a stopped Stack that names a revision, or that has never selected
// source (its first start), selects it like a restart: the controller resolves the
// committed revision plus declared overlay, never a capture of the shared checkout
// (P03-QA-BED 2026-11-16). A bare plain start must refuse rather than recapture
// unrelated edits when either this host or a remote reload recorded source.
for (const [selection, prepared, recorded] of [[['--restart'], '1', true], [['--rev=HEAD'], '1', true], [[], '1', false], [[], null, true], [[], null, 'remote'], [['--ui=export'], null, true], [['--reuse-source-runtime'], null, true]]) {
test(`local source start ${JSON.stringify(selection)}${recorded ? '' : ' (first start)'} ${prepared ? 'attests an admitted replacement' : 'protects the retained selection'}`, async (t) => {
  const temp = await withTempDir();
  const storageDir = join(temp.dir, 'storage');
  const rootDir = join(temp.dir, 'repo');
  const stackName = 'prepared-local-source-restart';
  const baseDir = join(storageDir, stackName);
  const markerPath = join(temp.dir, 'inner-run.json');
  const restore = withPatchedProcessEnv(t, { HAPPIER_STACK_STORAGE_DIR: storageDir, HAPPIER_DEV_TARGET_EXECUTION: '0' });

  try {
    await Promise.all([
      mkdir(join(rootDir, 'scripts'), { recursive: true }),
      mkdir(join(rootDir, 'apps', 'stack', 'scripts'), { recursive: true }),
      mkdir(join(rootDir, 'apps', 'server'), { recursive: true }),
      mkdir(join(rootDir, 'apps', 'cli'), { recursive: true }),
      mkdir(join(rootDir, 'apps', 'ui'), { recursive: true }),
      mkdir(join(baseDir, 'source-runtime'), { recursive: true }),
    ]);
    if (recorded === 'remote') {
      await writeFile(join(baseDir, 'source-runtime', 'reload.json'), JSON.stringify({ status: 'ready',
        sourceCaptures: { server: { revision: 'recorded-revision', overlayDigest: 'lane-overlay' } } }));
    } else if (recorded) {
      const entrypoint = join(baseDir, 'source-runtime', 'recorded', 'main.mjs');
      await mkdir(dirname(entrypoint), { recursive: true });
      await writeFile(entrypoint, '', 'utf8');
      await writeFile(join(baseDir, 'source-runtime', 'selected-server.json'), JSON.stringify({ entrypoint }), 'utf8');
    }
    await Promise.all([
      writeFile(join(rootDir, 'package.json'), '{"private":true}\n', 'utf8'),
      // The launcher import probe is an OS-process boundary; this fixture
      // launches a minimal inner runner rather than a real server/daemon.
      writeFile(join(rootDir, 'apps', 'stack', 'scripts', 'stack.mjs'), '', 'utf8'),
      writeFile(join(rootDir, 'apps', 'server', 'package.json'), '{"name":"@happier-dev/server","private":true}\n', 'utf8'),
      writeFile(join(rootDir, 'apps', 'cli', 'package.json'), '{"name":"@happier-dev/cli","private":true}\n', 'utf8'),
      writeFile(join(rootDir, 'apps', 'ui', 'package.json'), '{"name":"@happier-dev/app","private":true}\n', 'utf8'),
      writeFile(join(rootDir, 'scripts', 'run.mjs'), `import {writeFile} from 'node:fs/promises';
        await import(${JSON.stringify(new URL('./utils/env/env.mjs', import.meta.url).href)});
        await writeFile(${JSON.stringify(markerPath)}, JSON.stringify({args:process.argv.slice(2),prepared:process.env.HAPPIER_STACK_PREPARED_SOURCE_RELOAD??null}));\n`, 'utf8'),
      writeFile(join(baseDir, 'env'), [
        `HAPPIER_STACK_REPO_DIR=${rootDir}`,
        'HAPPIER_STACK_SERVER_COMPONENT=happier-server-light',
        'HAPPIER_STACK_DAEMON=0',
      ].join('\n') + '\n', 'utf8'),
    ]);

    // A source start selects a revision of the pnpm workspace.
    await writeFile(join(rootDir, 'pnpm-workspace.yaml'), 'packages: []\n', 'utf8');
    const git = (...args) => execFileSync('git', ['-c', 'user.name=Lane', '-c', 'user.email=lane@example.invalid', ...args], { cwd: rootDir });
    git('init', '-q');
    git('add', '-A');
    git('commit', '-q', '-m', 'fixture');

    const start = () => runStackScriptWithStackEnv({
      rootDir,
      stackName,
      scriptPath: 'run.mjs',
      args: ['--runtime=source', ...selection, '--no-dev-targets', '--no-server',
        '--server-url=http://fixture.invalid', '--no-daemon', '--no-ui', '--no-browser'],
    });
    if (recorded && !selection.some(arg => arg === '--restart' || arg.startsWith('--rev=') || arg === '--reuse-source-runtime')) {
      await assert.rejects(start, error => error.code === 'source_start_requires_explicit_selection');
      await assert.rejects(readFile(markerPath), { code: 'ENOENT' });
      return;
    }
    await start();
    const observed = JSON.parse(await readFile(markerPath, 'utf8'));
    assert.equal(observed.prepared, prepared);
    assert.equal(observed.args.includes('--reuse-source-runtime'), Boolean(prepared) || selection.includes('--reuse-source-runtime'));
  } finally {
    restore();
    await temp.cleanup();
  }
});
}

test('inspectExistingStartLikeRuntime does not short-circuit run for an untrusted live server pid', async () => {
  const staleServerPort = await reserveUnusedPort();
  const status = await inspectExistingStartLikeRuntime({
    stackName: 'test-stack',
    envPath: join(os.tmpdir(), 'hstack-untrusted-server-env'),
    scriptPath: 'run.mjs',
    args: [],
    runtimeState: {
      ports: { server: staleServerPort },
      processes: {
        serverPid: process.pid,
      },
    },
  });

  assert.equal(status.serverRunning, false);
  assert.equal(status.wasRunning, false);
  assert.equal(status.canShortCircuit, false);
});

test('inspectExistingStartLikeRuntime does not short-circuit run for a healthy foreign endpoint with stale runtime state', async () => {
  const server = await withListeningServer();
  try {
    const status = await inspectExistingStartLikeRuntime({
      stackName: 'foreign-runtime-endpoint',
      envPath: join(os.tmpdir(), 'hstack-foreign-runtime-endpoint-env'),
      scriptPath: 'run.mjs',
      args: [],
      runtimeState: {
        ownerPid: 999_999_999,
        runtimeSnapshotId: 'snap-stale',
        ports: { server: server.port },
        processes: { serverPid: process.pid },
      },
    });

    assert.equal(status.serverRunning, false);
    assert.equal(status.wasRunning, false);
    assert.equal(status.canShortCircuit, false);
  } finally {
    await server.close();
  }
});

test('inspectExistingStartLikeRuntime does not adopt a foreign healthy endpoint from a trusted non-listening server pid', async (t) => {
  const stackName = 'foreign-runtime-endpoint-trusted-pid';
  const temp = await withTempDir();
  const envPath = join(temp.dir, 'env');
  await writeFile(envPath, `HAPPIER_STACK_STACK=${stackName}\n`, 'utf8');
  const recordedServer = await spawnStackOwnedIdleProcess(t, { stackName, envPath });
  const foreignServer = await withListeningServer();
  try {
    const status = await inspectExistingStartLikeRuntime({
      stackName,
      envPath,
      scriptPath: 'run.mjs',
      args: [],
      runtimeState: {
        ownerPid: 999_999_999,
        runtimeSnapshotId: 'snap-stale',
        ports: { server: foreignServer.port },
        processes: { serverPid: recordedServer.pid },
      },
    });

    assert.equal(status.serverRunning, false);
    assert.equal(status.canShortCircuit, false);
  } finally {
    await foreignServer.close();
    await temp.cleanup();
  }
});

test('inspectExistingStartLikeRuntime allows dev short-circuit when stack Expo state is running', async (t) => {
  const stackName = 'test-stack';
  const metroNeedle = join(os.tmpdir(), 'hstack-metro-needle');
  const metro = await spawnMetroLikeServer({ includeNeedle: metroNeedle });
  const temp = await withTempDir();
  const envPath = join(temp.dir, 'env');
  await writeFile(envPath, `HAPPIER_STACK_STACK=${stackName}\n`, 'utf8');
  const server = await spawnStackOwnedHealthServer(t, { stackName, envPath });
  try {
    const expoDevRoot = join(temp.dir, 'expo-dev', 'abc123');
    await mkdir(expoDevRoot, { recursive: true });
    await writeFile(
      join(expoDevRoot, 'expo.state.json'),
      JSON.stringify({ pid: 999999, port: metro.port, projectDir: metroNeedle, webEnabled: true }, null, 2) + '\n',
      'utf8'
    );

    const staleUiPort = await reserveUnusedPort();
    const runtimeState = {
      ownerPid: 999_999_999,
      ports: { server: server.port },
      processes: {
        serverPid: server.pid,
        expoPid: 999_999_997,
      },
      expo: {
        webPort: staleUiPort,
        port: staleUiPort,
        webEnabled: true,
      },
    };

    const status = await inspectExistingStartLikeRuntime({
      stackName,
      envPath,
      baseDir: temp.dir,
      scriptPath: 'dev.mjs',
      args: [],
      runtimeState,
    });

    assert.equal(status.serverRunning, true);
    assert.equal(status.uiRunning, true);
    assert.equal(status.canShortCircuit, true);
    assert.equal(shouldAdoptOccupiedRuntimePortsForRecovery(status), false);
  } finally {
    await server.close();
    await metro.kill();
    await temp.cleanup();
  }
});

test('inspectExistingStartLikeRuntime allows mobile-only dev short-circuit when Expo state is running without web', async (t) => {
  const stackName = 'test-stack';
  const metroNeedle = join(os.tmpdir(), 'hstack-mobile-metro-needle');
  const metro = await spawnMetroLikeServer({ includeNeedle: metroNeedle });
  const temp = await withTempDir();
  const envPath = join(temp.dir, 'env');
  await writeFile(envPath, `HAPPIER_STACK_STACK=${stackName}\n`, 'utf8');
  const server = await spawnStackOwnedHealthServer(t, { stackName, envPath });
  try {
    const expoDevRoot = join(temp.dir, 'expo-dev', 'abc123');
    await mkdir(expoDevRoot, { recursive: true });
    await writeFile(
      join(expoDevRoot, 'expo.state.json'),
      JSON.stringify({ pid: 999999, port: metro.port, projectDir: metroNeedle, webEnabled: false }, null, 2) + '\n',
      'utf8',
    );

    const runtimeState = {
      ownerPid: 999_999_999,
      ports: { server: server.port },
      processes: {
        serverPid: server.pid,
        expoPid: 999_999_997,
      },
      expo: {
        port: metro.port,
        webEnabled: false,
      },
    };

    const status = await inspectExistingStartLikeRuntime({
      stackName,
      envPath,
      baseDir: temp.dir,
      scriptPath: 'dev.mjs',
      args: ['--no-ui', '--mobile'],
      runtimeState,
    });

    assert.equal(status.serverRunning, true);
    assert.equal(status.uiRunning, true);
    assert.equal(status.canShortCircuit, true);
    assert.equal(shouldAdoptOccupiedRuntimePortsForRecovery(status), false);
  } finally {
    await server.close();
    await metro.kill();
    await temp.cleanup();
  }
});

test('runStackScriptWithStackEnv reports the verified running Expo port instead of stale runtime UI metadata', async (t) => {
  const stackName = 'test-stack';
  const metroNeedle = getComponentDir(process.cwd(), 'happier-ui', {
    ...sanitizeStackTestRunnerEnv(process.env),
    HAPPIER_STACK_REPO_DIR: process.cwd(),
  });
  const metro = await spawnMetroLikeServer({ includeNeedle: metroNeedle });
  const staleUiPort = await reserveUnusedPort();
  const temp = await withTempDir();
  const storageDir = join(temp.dir, 'storage');
  const baseDir = join(storageDir, stackName);
  const logs = [];
  const originalLog = console.log;
  const restore = withPatchedProcessEnv(t, { HAPPIER_STACK_STORAGE_DIR: storageDir });
  let server = null;

  try {
    await mkdir(join(baseDir, 'expo-dev', 'abc123'), { recursive: true });
    const envPath = join(baseDir, 'env');
    await writeFile(envPath, `HAPPIER_STACK_STACK=${stackName}\n`, 'utf8');
    server = await spawnStackOwnedHealthServer(t, { stackName, envPath });
    await writeFile(
      envPath,
      [
        `HAPPIER_STACK_REPO_DIR=${process.cwd()}`,
        `HAPPIER_STACK_SERVER_PORT=${server.port}`,
      ].join('\n') + '\n',
      'utf8',
    );
    await writeFile(
      join(baseDir, 'stack.runtime.json'),
      JSON.stringify({
        version: 1,
        stackName,
        ownerPid: 999_999_999,
        ports: { server: server.port },
        processes: {
          serverPid: server.pid,
          expoPid: 999_999_997,
        },
        expo: {
          webPort: staleUiPort,
          port: staleUiPort,
          webEnabled: true,
        },
      }) + '\n',
      'utf8',
    );
    await writeFile(
      join(baseDir, 'expo-dev', 'abc123', 'expo.state.json'),
      JSON.stringify({ pid: 999_999, port: metro.port, projectDir: metroNeedle, webEnabled: true }, null, 2) + '\n',
      'utf8',
    );

    console.log = (...args) => {
      logs.push(args.join(' '));
    };

    await runStackScriptWithStackEnv({
      rootDir: process.cwd(),
      stackName,
      scriptPath: 'dev.mjs',
      args: ['--no-browser'],
    });

    const output = logs.join('\n');
    assert.match(output, new RegExp(`:${metro.port}\\b`));
    assert.doesNotMatch(output, new RegExp(`:${staleUiPort}\\b`));
  } finally {
    console.log = originalLog;
    restore();
    await metro.kill();
    await server?.close();
    await temp.cleanup();
  }
});

test('runStackScriptWithStackEnv does not report stale UI metadata when dev short-circuits without UI requested', async (t) => {
  const stackName = 'test-stack';
  const staleUiPort = await reserveUnusedPort();
  const temp = await withTempDir();
  const storageDir = join(temp.dir, 'storage');
  const baseDir = join(storageDir, stackName);
  const logs = [];
  const originalLog = console.log;
  const restore = withPatchedProcessEnv(t, { HAPPIER_STACK_STORAGE_DIR: storageDir });
  let server = null;

  try {
    await mkdir(baseDir, { recursive: true });
    const envPath = join(baseDir, 'env');
    await writeFile(envPath, `HAPPIER_STACK_STACK=${stackName}\n`, 'utf8');
    server = await spawnStackOwnedHealthServer(t, { stackName, envPath });
    await writeFile(
      envPath,
      [
        `HAPPIER_STACK_REPO_DIR=${process.cwd()}`,
        `HAPPIER_STACK_SERVER_PORT=${server.port}`,
      ].join('\n') + '\n',
      'utf8',
    );
    await writeFile(
      join(baseDir, 'stack.runtime.json'),
      JSON.stringify({
        version: 1,
        stackName,
        ownerPid: 999_999_999,
        ports: { server: server.port },
        processes: {
          serverPid: server.pid,
          expoPid: 999_999_997,
        },
        expo: {
          webPort: staleUiPort,
          port: staleUiPort,
          webEnabled: true,
        },
      }) + '\n',
      'utf8',
    );

    console.log = (...args) => {
      logs.push(args.join(' '));
    };

    await runStackScriptWithStackEnv({
      rootDir: process.cwd(),
      stackName,
      scriptPath: 'dev.mjs',
      args: ['--no-ui', '--no-browser'],
    });

    const output = logs.join('\n');
    assert.match(output, new RegExp(`server=${server.port}\\b`));
    assert.doesNotMatch(output, new RegExp(`:${staleUiPort}\\b`));
    assert.doesNotMatch(output, new RegExp(`ui=${staleUiPort}\\b`));
  } finally {
    console.log = originalLog;
    restore();
    await server?.close();
    await temp.cleanup();
  }
});

test('inspectExistingStartLikeRuntime does not treat an unrelated Metro as stack UI', async (t) => {
  const stackName = 'test-stack';
  const temp = await withTempDir();
  const envPath = join(temp.dir, 'env');
  await writeFile(envPath, `HAPPIER_STACK_STACK=${stackName}\n`, 'utf8');
  const server = await spawnStackOwnedHealthServer(t, { stackName, envPath });
  const metro = await spawnMetroLikeServer();
  try {
    const runtimeState = {
      ownerPid: 999_999_999,
      ports: { server: server.port },
      processes: {
        serverPid: server.pid,
        expoPid: 999_999_997,
      },
      expo: {
        webPort: metro.port,
        port: metro.port,
        webEnabled: true,
      },
    };

    const status = await inspectExistingStartLikeRuntime({
      stackName,
      envPath,
      baseDir: temp.dir,
      scriptPath: 'dev.mjs',
      args: [],
      runtimeState,
    });

    assert.equal(status.serverRunning, true);
    assert.equal(status.uiRunning, false);
    assert.equal(status.canShortCircuit, false);
    assert.equal(shouldAdoptOccupiedRuntimePortsForRecovery(status), true);
  } finally {
    await metro.kill();
    await server.close();
    await temp.cleanup();
  }
});

test('inspectExistingStartLikeRuntime does not short-circuit dev when Expo state is for a different UI dir', async (t) => {
  const stackName = 'test-stack';
  const temp = await withTempDir();
  const envPath = join(temp.dir, 'env');
  await writeFile(envPath, `HAPPIER_STACK_STACK=${stackName}\n`, 'utf8');
  const server = await spawnStackOwnedHealthServer(t, { stackName, envPath });

  const stateProjectDir = join(os.tmpdir(), 'hstack-metro-project-a');
  const expectedUiDir = join(os.tmpdir(), 'hstack-metro-project-b');
  const metro = await spawnMetroLikeServer({ includeNeedle: stateProjectDir });
  try {
    const expoDevRoot = join(temp.dir, 'expo-dev', 'abc123');
    await mkdir(expoDevRoot, { recursive: true });
    await writeFile(
      join(expoDevRoot, 'expo.state.json'),
      JSON.stringify({ pid: 999999, port: metro.port, projectDir: stateProjectDir, webEnabled: true }, null, 2) + '\n',
      'utf8'
    );

    const runtimeState = {
      ownerPid: 999_999_999,
      ports: { server: server.port },
      processes: { serverPid: server.pid, expoPid: 999_999_997 },
      expo: { webPort: metro.port, port: metro.port, webEnabled: true },
    };

    const status = await inspectExistingStartLikeRuntime({
      stackName,
      envPath,
      baseDir: temp.dir,
      expectedUiDir,
      scriptPath: 'dev.mjs',
      args: [],
      runtimeState,
    });

    assert.equal(status.serverRunning, true);
    assert.equal(status.uiRunning, false);
    assert.equal(status.canShortCircuit, false);
  } finally {
    await metro.kill();
    await server.close();
    await temp.cleanup();
  }
});
