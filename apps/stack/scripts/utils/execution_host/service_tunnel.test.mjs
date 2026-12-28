import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import test from 'node:test';

import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { LONG_LIVED_SSH_SERVER_ALIVE } from '../dev_targets/ssh_liveness.mjs';
import {
  ensureExecutionHostServiceTunnel,
  inspectExecutionHostStackRuntime,
  stopExecutionHostServiceTunnel,
  superviseExecutionHostServiceTunnel,
  waitForExecutionHostServiceTunnel,
} from './service_tunnel.mjs';

function profile(limaHome) {
  return {
    version: 2,
    mode: 'managed-lima',
    activation: 'active',
    instance: 'primary',
    limaHome,
    profile: 'balanced',
    pressureProfile: 'none',
    guestWorkspaceDir: '/home/guest/.happier-stack/workspace',
    mirrorWorkspaceDir: '/Users/example/.happier-stack/workspace-mirror',
    controllerEntrypoint: '/Users/example/happier/dev/apps/stack/scripts/execution_host_bridge.mjs',
    workspaces: [{
      id: '0.3',
      hostSourceDir: '/Users/example/happier/dev',
      hostMirrorDir: '/Users/example/.happier-stack/workspace-mirror/0.3',
      guestDir: '/home/guest/.happier-stack/workspace/0.3',
    }],
  };
}

function runtimeProjection({
  stackName = 'repo-dev-1234567890',
  serverPort = 52753,
  backendPort = 52754,
  expoPort = 18829,
  startedAt = '',
  expoEnabled = true,
} = {}) {
  return [
    `stackName=${stackName}`,
    `serverPort=${serverPort}`,
    `expoPort=${expoPort}`,
    JSON.stringify({
      stackName,
      ...(startedAt ? { startedAt } : {}),
      ports: { server: serverPort, serverBackend: backendPort },
      serverProxy: { enabled: true, mode: 'proxy' },
      expo: expoEnabled
        ? { port: expoPort, webPort: expoPort, mobilePort: null, webEnabled: true, devClientEnabled: false }
        : null,
    }),
  ].join('\n');
}

function runtimeExecutor(out) {
  const calls = [];
  return {
    calls,
    capture: async (command, args) => {
      calls.push({ command, args });
      return { exitCode: 0, out, err: '' };
    },
  };
}

function tunnelBoundary({ listenerPids, fingerprint = 'darwin-ps:started', marker = 'primary:0.3:repo-dev-1234567890' } = {}) {
  const spawned = [];
  const terminated = [];
  return {
    spawned,
    terminated,
    spawn(command, args, options) {
      const child = { pid: 731, unref() {} };
      spawned.push({ command, args, options, child });
      return child;
    },
    async listListeners(port, options) {
      const pids = typeof listenerPids === 'function'
        ? listenerPids(port, spawned, options)
        : listenerPids.get(port) ?? [];
      return { status: 'ok', supported: true, pids };
    },
    async probePortBinding() {
      return { status: 'free' };
    },
    readFingerprint() {
      return fingerprint;
    },
    async observeProcess(pid) {
      return {
        status: 'ok',
        line: `${pid} ssh HAPPIER_STACK_PROCESS_KIND=execution-host-service-tunnel HAPPIER_STACK_EXECUTION_HOST_TUNNEL=${marker}`,
      };
    },
    async terminate(pid, options) {
      terminated.push({ pid, options });
      return { ok: true, signal: 'SIGTERM' };
    },
    async delay() {},
  };
}

async function waitForTunnelState(statePath, predicate) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const state = JSON.parse(await readFile(statePath, 'utf8'));
      const value = predicate(state);
      if (value) return value;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      const value = predicate(null);
      if (value) return value;
    }
    // Let the separately invoked canonical reconciler reach its next boundary.
    // This deliberately avoids inventing a test-only production hook.
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error(`timed out waiting for service tunnel state: ${statePath}`);
}

test('SSH primary discovers and forwards declared services through enrolled SSH without replacing manual listeners', async t => {
  const fixture = await createTempFixture(t);
  const env = { HAPPIER_STACK_HOME_DIR: fixture.path('home'), HAPPIER_STACK_STORAGE_DIR: fixture.path('stacks') };
  const selected = { ...profile(fixture.path('lima')), mode: 'ssh-dev-target',
    sshPrimary: { targetName: 'nl2', stackName: 'lane' } };
  await mkdir(fixture.path('stacks', 'lane'), { recursive: true });
  await writeFile(fixture.path('stacks', 'lane', 'dev-targets.json'), JSON.stringify({ version: 3,
    targets: [{ name: 'nl2', platform: 'posix', ssh: 'enrolled-nl2', sshConfigFile: fixture.path('ssh-config'),
      repoDir: selected.workspaces[0].guestDir, cliHomeDir: '/home/guest/.happier/cli' }] }));
  const executor = runtimeExecutor(runtimeProjection());
  const boundary = tunnelBoundary({ marker: 'ssh-nl2:0.3:repo-dev-1234567890',
    listenerPids: (_port, spawned) => spawned.length ? [731] : [] });
  const options = { profile: selected, workspaceId: '0.3', executor, env, boundary };
  const result = await ensureExecutionHostServiceTunnel(options);
  assert.equal(executor.calls[0].command, 'ssh');
  assert.ok(executor.calls[0].args.includes('enrolled-nl2'));
  assert.ok(executor.calls[0].args.includes(fixture.path('ssh-config')));
  assert.equal(result.status, 'running');
  assert.equal(result.statePath, fixture.path('home', 'execution-host-tunnels', 'ssh-nl2-0.3.json'));
  assert.ok(boundary.spawned[0].args.includes('enrolled-nl2'));
  assert.ok(boundary.spawned[0].args.includes(fixture.path('ssh-config')));
  assert.ok(boundary.spawned[0].args.includes('*:52753:127.0.0.1:52753'));
  assert.ok(boundary.spawned[0].args.includes('*:18829:127.0.0.1:18829'));
  assert.equal((await stopExecutionHostServiceTunnel(options)).changed, true);
  boundary.spawned.length = 0;
  boundary.terminated.length = 0;
  boundary.observeProcess = async () => ({ status: 'not_found' });
  boundary.probePortBinding = async () => ({ status: 'in_use' });
  await assert.rejects(ensureExecutionHostServiceTunnel(options), { code: 'EXECUTION_HOST_SERVICE_TUNNEL_PORT_CONFLICT' });
  assert.equal(boundary.spawned.length, 0);
  assert.equal(boundary.terminated.length, 0);
});

for (const changedField of ['ssh', 'sshConfigFile']) {
  test(`SSH primary replaces a same-name tunnel when its enrolled ${changedField} changes and reuses an unchanged endpoint`, async t => {
    const fixture = await createTempFixture(t);
    const env = { HAPPIER_STACK_HOME_DIR: fixture.path('home'), HAPPIER_STACK_STORAGE_DIR: fixture.path('stacks') };
    const selected = { ...profile(fixture.path('lima')), mode: 'ssh-dev-target',
      sshPrimary: { targetName: 'nl2', stackName: 'lane-a' } };
    const target = { name: 'nl2', platform: 'posix', ssh: 'enrolled-primary-a',
      sshConfigFile: fixture.path('ssh-config-a'), repoDir: selected.workspaces[0].guestDir,
      cliHomeDir: '/home/guest/.happier/cli' };
    const replacementTarget = { ...target,
      [changedField]: changedField === 'ssh' ? 'enrolled-primary-b' : fixture.path('ssh-config-b') };
    for (const [stackName, enrolledTarget] of [['lane-a', target], ['lane-b', replacementTarget]]) {
      await mkdir(fixture.path('stacks', stackName), { recursive: true });
      await writeFile(fixture.path('stacks', stackName, 'dev-targets.json'), JSON.stringify({
        version: 3, targets: [enrolledTarget],
      }));
    }
    const livePids = new Set();
    const marker = 'ssh-nl2:0.3:repo-dev-1234567890';
    const boundary = tunnelBoundary({ marker, listenerPids: () => [...livePids] });
    const spawn = boundary.spawn.bind(boundary);
    boundary.spawn = (...args) => {
      const child = spawn(...args);
      child.pid = 730 + boundary.spawned.length;
      livePids.add(child.pid);
      return child;
    };
    boundary.readFingerprint = pid => `test-process:${pid}`;
    boundary.observeProcess = async pid => livePids.has(pid)
      ? { status: 'ok', line: `${pid} ssh HAPPIER_STACK_PROCESS_KIND=execution-host-service-tunnel HAPPIER_STACK_EXECUTION_HOST_TUNNEL=${marker}` }
      : { status: 'not_found' };
    const terminate = boundary.terminate.bind(boundary);
    boundary.terminate = async (pid, options) => {
      livePids.delete(pid);
      return await terminate(pid, options);
    };
    const input = { profile: selected, workspaceId: '0.3', executor: runtimeExecutor(runtimeProjection()), env, boundary };
    const first = await ensureExecutionHostServiceTunnel(input);
    const unchanged = await ensureExecutionHostServiceTunnel(input);
    assert.equal(unchanged.changed, false);
    assert.equal(boundary.spawned.length, 1);

    const switchedInput = { ...input, profile: { ...selected,
      sshPrimary: { targetName: 'nl2', stackName: 'lane-b' } } };
    const switched = await ensureExecutionHostServiceTunnel(switchedInput);
    assert.equal(switched.changed, true, 'a healthy tunnel to the previous enrollment must be replaced');
    assert.equal(switched.statePath, first.statePath);
    assert.equal(switched.replacementReason, 'forward_plan_changed');
    assert.deepEqual(boundary.terminated, [{ pid: 731, options: {
      signal: 'SIGTERM', graceMs: 800, processInstanceFingerprint: 'test-process:731',
    } }]);
    assert.equal(boundary.spawned.length, 2);
    assert.ok(boundary.spawned[1].args.includes(replacementTarget.ssh));
    assert.ok(boundary.spawned[1].args.includes(replacementTarget.sshConfigFile));
    const state = JSON.parse(await readFile(switched.statePath, 'utf8'));
    assert.equal(state.pid, 732);
    assert.equal(state.sshHost, replacementTarget.ssh);
    assert.equal(state.sshConfigFile, replacementTarget.sshConfigFile);
    assert.equal((await ensureExecutionHostServiceTunnel(switchedInput)).changed, false);
    assert.equal(boundary.spawned.length, 2);
    assert.deepEqual([...livePids], [732]);
  });
}

test('runtime projection reads only the selected guest Stack declaration and maps the stable server gateway plus Expo web', async () => {
  const executor = runtimeExecutor(runtimeProjection());
  const result = await inspectExecutionHostStackRuntime({
    profile: profile('/Users/example/.happier-stack/lima'),
    workspaceId: '0.3',
    stackName: 'repo-dev-1234567890',
    executor,
  });

  assert.equal(result.stackName, 'repo-dev-1234567890');
  assert.deepEqual(result.forwards, [
    { service: 'server', listenHost: '0.0.0.0', listenPort: 52753, targetHost: '127.0.0.1', targetPort: 52753 },
    { service: 'expo-web', listenHost: '0.0.0.0', listenPort: 18829, targetHost: '127.0.0.1', targetPort: 18829 },
  ]);
  assert.deepEqual(executor.calls[0].args.slice(0, 7), [
    'shell', '--workdir', '/home/guest/.happier-stack/workspace/0.3', 'primary', '--', 'sh', '-lc',
  ]);
  assert.match(executor.calls[0].args[7], /HAPPIER_STACK_REPO_DIR/);
  assert.doesNotMatch(executor.calls[0].args[7], /\bnode\b/);
  assert.equal(executor.calls[0].args.at(-1), 'repo-dev-1234567890');
});

test('a Stack asked for by name is found without reading the declarations of the others', async (t) => {
  const fixture = await createTempFixture(t);
  const workspace = '/home/guest/.happier-stack/workspace/0.3';
  const declare = async (name, repo) => {
    await mkdir(fixture.path(`home/.happier/stacks/${name}`), { recursive: true });
    await writeFile(fixture.path(`home/.happier/stacks/${name}/env`), `HAPPIER_STACK_REPO_DIR=${repo}\nHAPPIER_STACK_SERVER_PORT=52753\n`);
  };
  await declare('repo-dev-1234567890', workspace);
  for (const name of ['another', 'elsewhere', 'third']) await declare(name, `${workspace}-${name}`);
  await mkdir(fixture.path('bin'));
  await writeFile(fixture.path('bin/sed'), `#!/bin/sh\nfor last; do :; done; echo "$last" >>${fixture.path('read')}\nPATH=/usr/bin:/bin exec sed "$@"\n`, { mode: 0o755 });
  // The script really runs, in a shell of its own.
  const executor = { capture: async (_command, args) => {
    const { status, stdout, stderr } = spawnSync('sh', ['-c', ...args.slice(args.indexOf('-lc') + 1)],
      { encoding: 'utf8', env: { HOME: fixture.path('home'), PATH: `${fixture.path('bin')}:/usr/bin:/bin` } });
    return { exitCode: status, out: stdout, err: stderr };
  } };
  const inspect = stackName => inspectExecutionHostStackRuntime({ profile: profile(fixture.path('lima')), workspaceId: '0.3', stackName, executor });
  assert.equal((await inspect('repo-dev-1234567890')).stackName, 'repo-dev-1234567890');
  assert.deepEqual([...new Set((await readFile(fixture.path('read'), 'utf8')).trim().split('\n'))], [fixture.path('home/.happier/stacks/repo-dev-1234567890/env')]);
  assert.equal((await inspect('')).stackName, 'repo-dev-1234567890');
  assert.notEqual((await inspect('another'))?.stackName, 'another', 'it belongs to another folder');
});

test('backend rotation leaves the public service tunnel unchanged', async t => {
  const fixture = await createTempFixture(t);
  const env = { HAPPIER_STACK_HOME_DIR: fixture.path('home') };
  const executor = runtimeExecutor(runtimeProjection({ expoEnabled: false }));
  const boundary = tunnelBoundary({ listenerPids: (_port, spawned) => spawned.length > boundary.terminated.length ? [731] : [] });
  const options = { profile: profile(fixture.path('lima')), workspaceId: '0.3', executor, env, boundary };
  const first = await ensureExecutionHostServiceTunnel(options);
  assert.equal(first.status, 'running');
  executor.capture = async () => ({ exitCode: 0, out: runtimeProjection({ backendPort: 52755, expoEnabled: false }), err: '' });
  const afterReload = await ensureExecutionHostServiceTunnel(options);
  assert.equal(afterReload.changed, false);
  assert.equal(boundary.terminated.length, 0);
  const state = JSON.parse(await readFile(afterReload.statePath, 'utf8'));
  assert.equal(state.forwards[0].targetPort, 52753);
});

test('runtime projection exposes the pinned Expo endpoint when Expo runs on a Dev Target', async () => {
  const executor = runtimeExecutor([
    'stackName=repo-dev-1234567890',
    'serverPort=52753',
    'expoPort=18829',
    JSON.stringify({
      stackName: 'repo-dev-1234567890',
      ports: { server: 52753, serverBackend: null },
      serverProxy: { enabled: false, mode: 'direct' },
      placement: { server: 'mac-host', expo: 'mac-host', daemon: 'local' },
      remoteTargets: {
        'mac-host': {
          repoDir: '/Users/example/.happier-stack/workspace-mirror/0.3',
          services: { server: true, expo: true, daemon: true },
          servicePorts: { server: 53103, expo: 39179 },
          serviceStatus: { server: 'running', expo: 'running', daemon: 'running' },
          status: 'running',
        },
      },
      expo: null,
    }),
  ].join('\n'));

  const result = await inspectExecutionHostStackRuntime({
    profile: profile('/Users/example/.happier-stack/lima'),
    workspaceId: '0.3',
    stackName: 'repo-dev-1234567890',
    executor,
  });

  assert.deepEqual(result.forwards, [
    { service: 'server', transport: 'host', listenHost: '0.0.0.0', listenPort: 52753, targetHost: '127.0.0.1', targetPort: 53103 },
    { service: 'expo', transport: 'host', listenHost: '0.0.0.0', listenPort: 18829, targetHost: '127.0.0.1', targetPort: 39179 },
  ]);
});

test('runtime projection keeps the guest tunnel route for predecessor declarations without target-local endpoints', async () => {
  const executor = runtimeExecutor([
    'stackName=repo-dev-1234567890',
    'serverPort=52753',
    'expoPort=18829',
    JSON.stringify({
      stackName: 'repo-dev-1234567890',
      ports: { server: 52753, serverBackend: null },
      placement: { server: 'mac-host', expo: 'mac-host', daemon: 'local' },
      remoteTargets: {
        'mac-host': {
          services: { server: true, expo: true, daemon: true },
          serviceStatus: { server: 'running', expo: 'running', daemon: 'running' },
          status: 'running',
        },
      },
      expo: null,
    }),
  ].join('\n'));

  const result = await inspectExecutionHostStackRuntime({
    profile: profile('/Users/example/.happier-stack/lima'),
    workspaceId: '0.3',
    stackName: 'repo-dev-1234567890',
    executor,
  });

  assert.deepEqual(result.forwards, [
    { service: 'server', listenHost: '0.0.0.0', listenPort: 52753, targetHost: '127.0.0.1', targetPort: 52753 },
    { service: 'expo', listenHost: '0.0.0.0', listenPort: 18829, targetHost: '127.0.0.1', targetPort: 18829 },
  ]);
});

test('runtime projection keeps one coherent guest transport when only one target service publishes its host endpoint', async () => {
  const executor = runtimeExecutor([
    'stackName=repo-dev-1234567890',
    'serverPort=52753',
    'expoPort=18829',
    JSON.stringify({
      stackName: 'repo-dev-1234567890',
      ports: { server: 52753, serverBackend: 52754 },
      serverProxy: { enabled: true, mode: 'proxy' },
      placement: { server: 'mac-host', expo: 'mac-host', daemon: 'local' },
      remoteTargets: {
        'mac-host': {
          repoDir: '/Users/example/.happier-stack/workspace-mirror/0.3',
          services: { server: true, expo: true, daemon: true },
          servicePorts: { server: 53103 },
          serviceStatus: { server: 'running', expo: 'running', daemon: 'running' },
          status: 'running',
        },
      },
      expo: null,
    }),
  ].join('\n'));

  const result = await inspectExecutionHostStackRuntime({
    profile: profile('/Users/example/.happier-stack/lima'),
    workspaceId: '0.3',
    stackName: 'repo-dev-1234567890',
    executor,
  });

  assert.deepEqual(result.forwards, [
    { service: 'server', listenHost: '0.0.0.0', listenPort: 52753, targetHost: '127.0.0.1', targetPort: 52753 },
    { service: 'expo', listenHost: '0.0.0.0', listenPort: 18829, targetHost: '127.0.0.1', targetPort: 18829 },
  ]);
});

test('runtime projection uses the workspace-configured Stack identity when callers omit --stack', async () => {
  const configuredProfile = profile('/Users/example/.happier-stack/lima');
  configuredProfile.workspaces[0].stackName = 'repo-dev-1234567890';
  const executor = runtimeExecutor(runtimeProjection());

  await inspectExecutionHostStackRuntime({
    profile: configuredProfile,
    workspaceId: '0.3',
    executor,
  });

  assert.equal(executor.calls[0].args.at(-1), 'repo-dev-1234567890');
});

test('execution-host service tunnel starts one detached SSH transport with all runtime-declared public TCP services and is idempotent', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'execution-host-service-tunnel-' });
  const env = { HAPPIER_STACK_HOME_DIR: fixture.path('home') };
  const listenerPids = (port, spawned) => spawned.length > 0 && (port === 52753 || port === 18829)
    ? [731]
    : [];
  const boundary = tunnelBoundary({ listenerPids });
  const executor = runtimeExecutor(runtimeProjection());
  const input = {
    profile: profile(fixture.path('lima')),
    workspaceId: '0.3',
    executor,
    env,
    boundary,
  };

  const first = await ensureExecutionHostServiceTunnel(input);
  const second = await ensureExecutionHostServiceTunnel(input);

  assert.equal(first.changed, true);
  assert.equal(second.changed, false);
  assert.equal(boundary.spawned.length, 1);
  const spawn = boundary.spawned[0];
  assert.equal(spawn.command, 'ssh');
  assert.equal(spawn.options.detached, true);
  assert.equal(spawn.options.shell, false);
  assert.equal(spawn.options.env.HAPPIER_STACK_PROCESS_KIND, 'execution-host-service-tunnel');
  assert.deepEqual(spawn.args, [
    '-T',
    '-o', 'ControlMaster=no',
    '-o', 'ControlPath=none',
    '-F', `${fixture.path('lima')}/primary/ssh.config`,
    '-o', 'SetEnv=HAPPIER_STACK_EXECUTION_HOST_TUNNEL=primary:0.3:repo-dev-1234567890',
    '-o', 'BatchMode=yes',
    '-o', 'ExitOnForwardFailure=yes',
    '-o', `ServerAliveInterval=${LONG_LIVED_SSH_SERVER_ALIVE.intervalSeconds}`,
    '-o', `ServerAliveCountMax=${LONG_LIVED_SSH_SERVER_ALIVE.countMax}`,
    '-L', '*:52753:127.0.0.1:52753',
    '-L', '*:18829:127.0.0.1:18829',
    '-N', 'lima-primary',
  ]);
  const state = JSON.parse(await readFile(first.statePath, 'utf8'));
  assert.equal(state.pid, 731);
  assert.equal(state.processInstanceFingerprint, 'darwin-ps:started');
  assert.equal(state.transition, undefined, 'steady-state records retain the established active shape');
});

test('execution-host service tunnel preserves its local forwarder when listener discovery times out', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'execution-host-local-service-forwarder-' });
  const env = { HAPPIER_STACK_HOME_DIR: fixture.path('home') };
  const boundary = tunnelBoundary({ listenerPids: new Map([[52753, [731]], [18829, [731]]]) });
  const executor = runtimeExecutor([
    'stackName=repo-dev-1234567890',
    'serverPort=52753',
    'expoPort=18829',
    JSON.stringify({
      stackName: 'repo-dev-1234567890',
      ports: { server: 52753, serverBackend: null },
      placement: { server: 'mac-host', expo: 'mac-host', daemon: 'local' },
      remoteTargets: {
        'mac-host': {
          repoDir: '/Users/example/.happier-stack/workspace-mirror/0.3',
          services: { server: true, expo: true, daemon: true },
          servicePorts: { server: 53103, expo: 39179 },
          serviceStatus: { server: 'running', expo: 'running', daemon: 'running' },
          status: 'running',
        },
      },
      expo: null,
    }),
  ].join('\n'));

  const input = {
    profile: profile(fixture.path('lima')),
    workspaceId: '0.3',
    executor,
    env,
    boundary,
  };
  const result = await ensureExecutionHostServiceTunnel(input);

  assert.equal(result.status, 'running');
  assert.equal(boundary.spawned.length, 1);
  const spawn = boundary.spawned[0];
  assert.equal(spawn.command, process.execPath);
  assert.match(spawn.args[0], /tcp_forward\.mjs$/);
  const forwards = JSON.parse(spawn.args.find((arg) => arg.startsWith('--forwards-json=')).slice('--forwards-json='.length));
  assert.deepEqual(forwards, [
    { listenHost: '0.0.0.0', listenPort: 52753, targetHost: '127.0.0.1', targetPort: 53103 },
    { listenHost: '0.0.0.0', listenPort: 18829, targetHost: '127.0.0.1', targetPort: 39179 },
  ]);
  const state = JSON.parse(await readFile(result.statePath, 'utf8'));
  assert.equal(state.transport, 'host');
  assert.equal(state.sshConfigFile, undefined);

  const listListeners = boundary.listListeners.bind(boundary);
  boundary.listListeners = async () => ({ status: 'timeout', supported: true, pids: [], reason: 'listener-discovery-timeout' });
  const inconclusive = await ensureExecutionHostServiceTunnel(input);
  assert.equal(inconclusive.status, 'running');
  assert.equal(inconclusive.changed, false);
  assert.equal(inconclusive.inspectionReason, 'listener_discovery_unavailable');
  assert.equal(boundary.spawned.length, 1);
  assert.equal(boundary.terminated.length, 0);
  assert.equal(JSON.parse(await readFile(result.statePath, 'utf8')).pid, state.pid);

  boundary.listListeners = listListeners;
  const recovered = await ensureExecutionHostServiceTunnel(input);
  assert.equal(recovered.status, 'running');
  assert.equal(recovered.inspectionReason, undefined);
  assert.equal(boundary.spawned.length, 1);
  assert.equal(boundary.terminated.length, 0);
});

test('service tunnel admits free ports by binding and scopes listener ownership checks to its SSH PID', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'execution-host-service-tunnel-scoped-listeners-' });
  const bindProbes = [];
  const boundary = tunnelBoundary({
    listenerPids: (_port, _spawned, options) => {
      if (!Array.isArray(options?.candidatePids) || options.candidatePids.length !== 1 || options.candidatePids[0] !== 731) {
        throw new Error('service tunnel must not use unscoped listener discovery');
      }
      return [731];
    },
  });
  boundary.probePortBinding = async (port, options) => {
    bindProbes.push({ port, host: options?.host });
    return { status: 'free' };
  };
  const input = {
    profile: profile(fixture.path('lima')),
    workspaceId: '0.3',
    executor: runtimeExecutor(runtimeProjection()),
    env: { HAPPIER_STACK_HOME_DIR: fixture.path('home') },
    boundary,
  };

  const first = await ensureExecutionHostServiceTunnel(input);
  const repeated = await ensureExecutionHostServiceTunnel(input);

  assert.equal(first.status, 'running');
  assert.equal(repeated.status, 'running');
  assert.deepEqual(bindProbes, [
    { port: 52753, host: '0.0.0.0' },
    { port: 18829, host: '0.0.0.0' },
  ]);
});

test('service tunnel recognizes its PID-verified SSH child when macOS hides process environment', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'execution-host-service-tunnel-macos-ownership-' });
  const boundary = tunnelBoundary({
    listenerPids: (port, spawned) => spawned.length > 0 && (port === 52753 || port === 18829) ? [731] : [],
  });
  boundary.observeProcess = async (pid) => ({
    status: 'ok',
    line: `${pid} ssh ${boundary.spawned[0].args.join(' ')}`,
  });
  const input = {
    profile: profile(fixture.path('lima')),
    workspaceId: '0.3',
    executor: runtimeExecutor(runtimeProjection()),
    env: { HAPPIER_STACK_HOME_DIR: fixture.path('home') },
    boundary,
  };

  await ensureExecutionHostServiceTunnel(input);
  const repeated = await ensureExecutionHostServiceTunnel(input);

  assert.equal(repeated.status, 'running');
  assert.equal(repeated.changed, false);
  assert.equal(boundary.spawned.length, 1);
});

test('service tunnel adopts its legacy exact SSH plan when macOS hid the old environment-only marker', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'execution-host-service-tunnel-legacy-macos-ownership-' });
  const boundary = tunnelBoundary({
    listenerPids: (port, spawned) => spawned.length > 0 && (port === 52753 || port === 18829) ? [731] : [],
  });
  boundary.observeProcess = async (pid) => {
    const args = [...boundary.spawned[0].args];
    const markerIndex = args.findIndex((argument) => argument.startsWith('SetEnv=HAPPIER_STACK_EXECUTION_HOST_TUNNEL='));
    args.splice(markerIndex - 1, 2);
    return { status: 'ok', line: `${pid} ssh ${args.join(' ')}` };
  };
  const input = {
    profile: profile(fixture.path('lima')),
    workspaceId: '0.3',
    executor: runtimeExecutor(runtimeProjection()),
    env: { HAPPIER_STACK_HOME_DIR: fixture.path('home') },
    boundary,
  };

  await ensureExecutionHostServiceTunnel(input);
  const repeated = await ensureExecutionHostServiceTunnel(input);

  assert.equal(repeated.status, 'running');
  assert.equal(repeated.changed, false);
  assert.equal(boundary.spawned.length, 1);
});

test('service tunnel readiness waits for a just-started Stack runtime instead of leaving host ports absent', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'execution-host-service-tunnel-readiness-' });
  const calls = [];
  const executor = {
    async capture() {
      calls.push('inspect');
      return calls.filter((call) => call === 'inspect').length === 1
        ? { exitCode: 3, out: '', err: '' }
        : { exitCode: 0, out: runtimeProjection(), err: '' };
    },
  };
  const boundary = tunnelBoundary({
    listenerPids: (port, spawned) => spawned.length > 0 && (port === 52753 || port === 18829) ? [731] : [],
  });
  boundary.delay = async () => { calls.push('delay'); };

  const result = await waitForExecutionHostServiceTunnel({
    profile: profile(fixture.path('lima')),
    workspaceId: '0.3',
    stackName: 'repo-dev-1234567890',
    executor,
    env: { HAPPIER_STACK_HOME_DIR: fixture.path('home') },
    boundary,
  });

  assert.equal(result.status, 'running');
  assert.deepEqual(calls, ['inspect', 'delay', 'inspect']);
  assert.equal(boundary.spawned.length, 1);
});

test('service tunnel readiness waits for a declared remote Expo service to finish starting', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'execution-host-service-tunnel-remote-expo-readiness-' });
  const env = { HAPPIER_STACK_HOME_DIR: fixture.path('home') };
  const remoteProjection = (expoStatus) => [
    'stackName=repo-dev-1234567890',
    'serverPort=52753',
    'expoPort=18829',
    JSON.stringify({
      stackName: 'repo-dev-1234567890',
      ports: { server: 52753, serverBackend: null },
      placement: { server: 'mac-host', expo: 'mac-host', daemon: 'local' },
      remoteTargets: {
        'mac-host': {
          services: { server: true, expo: true, daemon: true },
          serviceStatus: { server: 'running', expo: expoStatus, daemon: 'running' },
          status: expoStatus === 'running' ? 'running' : 'starting',
        },
      },
      expo: null,
    }),
  ].join('\n');
  const executor = {
    calls: 0,
    async capture() {
      this.calls += 1;
      return {
        exitCode: 0,
        out: remoteProjection(this.calls === 1 ? 'starting' : 'running'),
        err: '',
      };
    },
  };
  let activePid = null;
  let nextPid = 731;
  const boundary = tunnelBoundary({
    listenerPids: (_port, _spawned, { candidatePids } = {}) => (
      activePid != null && candidatePids?.includes(activePid) ? [activePid] : []
    ),
  });
  boundary.spawn = (command, args, options) => {
    const child = { pid: nextPid, unref() {} };
    nextPid += 1;
    activePid = child.pid;
    boundary.spawned.push({ command, args, options, child });
    return child;
  };
  boundary.readFingerprint = (pid) => `darwin-ps:${pid}`;
  boundary.observeProcess = async (pid) => (
    pid === activePid
      ? {
          status: 'ok',
          line: `${pid} ssh HAPPIER_STACK_PROCESS_KIND=execution-host-service-tunnel HAPPIER_STACK_EXECUTION_HOST_TUNNEL=primary:0.3:repo-dev-1234567890`,
        }
      : { status: 'not_found' }
  );
  boundary.terminate = async (pid, options) => {
    boundary.terminated.push({ pid, options });
    if (pid === activePid) activePid = null;
    return { ok: true, signal: 'SIGTERM' };
  };

  const result = await waitForExecutionHostServiceTunnel({
    profile: profile(fixture.path('lima')),
    workspaceId: '0.3',
    stackName: 'repo-dev-1234567890',
    executor,
    env,
    boundary,
  });

  assert.equal(result.status, 'running');
  assert.equal(executor.calls, 2, 'startup must keep inspecting while the selected Expo target is still starting');
  assert.deepEqual(boundary.spawned.map(({ child }) => child.pid), [731, 732]);
  assert.deepEqual(boundary.terminated.map(({ pid }) => pid), [731]);
  assert.deepEqual(result.forwards.map(({ service }) => service), ['server', 'expo']);
});

test('service tunnel readiness keeps waiting when the initial Expo projection names a target not published yet', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'execution-host-service-tunnel-initial-remote-expo-' });
  const env = { HAPPIER_STACK_HOME_DIR: fixture.path('home') };
  const initialProjection = [
    'stackName=repo-dev-1234567890',
    'serverPort=52753',
    'expoPort=18829',
    JSON.stringify({
      stackName: 'repo-dev-1234567890',
      ports: { server: 52753 },
      expo: {
        port: 18829,
        webPort: 18829,
        mobilePort: 18829,
        webEnabled: true,
        devClientEnabled: true,
        remoteTarget: 'mac-host',
      },
    }),
  ].join('\n');
  const readyProjection = runtimeProjection({ expoPort: 18829 });
  const executor = {
    calls: 0,
    async capture() {
      this.calls += 1;
      return { exitCode: 0, out: this.calls === 1 ? initialProjection : readyProjection, err: '' };
    },
  };
  const boundary = tunnelBoundary({
    listenerPids: (port, spawned) => spawned.length > 0 && (port === 52753 || port === 18829) ? [731] : [],
  });

  const result = await waitForExecutionHostServiceTunnel({
    profile: profile(fixture.path('lima')),
    workspaceId: '0.3',
    stackName: 'repo-dev-1234567890',
    executor,
    env,
    boundary,
  });

  assert.equal(result.status, 'running');
  assert.equal(executor.calls, 2);
  assert.deepEqual(result.forwards.map(({ service }) => service), ['server', 'expo-web']);
});

test('service tunnel readiness ignores a stale command-only target projection for newly declared remote Expo', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'execution-host-service-tunnel-stale-remote-expo-' });
  const env = { HAPPIER_STACK_HOME_DIR: fixture.path('home') };
  const initialProjection = [
    'stackName=repo-dev-1234567890',
    'serverPort=52753',
    'expoPort=18829',
    JSON.stringify({
      stackName: 'repo-dev-1234567890',
      startedAt: '2026-09-04T05:13:21.224Z',
      ports: { server: 52753 },
      placement: { server: 'mac-host', expo: 'mac3-linux', daemon: 'local' },
      expo: {
        port: 18829,
        webPort: 18829,
        mobilePort: 18829,
        webEnabled: true,
        devClientEnabled: true,
        remoteTarget: 'mac3-linux',
      },
      remoteTargets: {
        'mac3-linux': {
          services: { server: false, expo: false, daemon: false },
          serviceStatus: {},
          status: 'running',
        },
      },
    }),
  ].join('\n');
  const readyProjection = runtimeProjection({
    expoPort: 18829,
    startedAt: '2026-09-04T05:13:21.224Z',
  });
  const executor = {
    calls: 0,
    async capture() {
      this.calls += 1;
      return { exitCode: 0, out: this.calls === 1 ? initialProjection : readyProjection, err: '' };
    },
  };
  const boundary = tunnelBoundary({
    listenerPids: (port, spawned) => spawned.length > 0 && (port === 52753 || port === 18829) ? [731] : [],
  });

  const result = await waitForExecutionHostServiceTunnel({
    profile: profile(fixture.path('lima')),
    workspaceId: '0.3',
    stackName: 'repo-dev-1234567890',
    executor,
    env,
    boundary,
  });

  assert.equal(result.status, 'running');
  assert.equal(executor.calls, 2, 'a stale command-only target must not make the new Expo declaration look complete');
  assert.deepEqual(result.forwards.map(({ service }) => service), ['server', 'expo-web']);
});

test('service tunnel supervision replaces one transiently exited owned SSH transport and stops on cancellation', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'execution-host-service-tunnel-supervision-' });
  const env = { HAPPIER_STACK_HOME_DIR: fixture.path('home') };
  const controller = new AbortController();
  let activePid = null;
  let nextPid = 731;
  let delays = 0;
  const boundary = tunnelBoundary({
    listenerPids: () => activePid == null ? [] : [activePid],
  });
  boundary.spawn = (command, args, options) => {
    const child = { pid: nextPid, unref() {} };
    nextPid += 1;
    activePid = child.pid;
    boundary.spawned.push({ command, args, options, child });
    return child;
  };
  boundary.readFingerprint = (pid) => `darwin-ps:${pid}`;
  boundary.observeProcess = async (pid) => (
    pid === activePid
      ? {
          status: 'ok',
          line: `${pid} ssh HAPPIER_STACK_PROCESS_KIND=execution-host-service-tunnel HAPPIER_STACK_EXECUTION_HOST_TUNNEL=primary:0.3:repo-dev-1234567890`,
        }
      : { status: 'not_found' }
  );
  boundary.delay = async () => {
    delays += 1;
    if (delays === 1) {
      activePid = null;
      return;
    }
    if (delays === 2) {
      activePid = null;
      controller.abort();
    }
  };

  const result = await superviseExecutionHostServiceTunnel({
    profile: profile(fixture.path('lima')),
    workspaceId: '0.3',
    stackName: 'repo-dev-1234567890',
    executor: runtimeExecutor(runtimeProjection()),
    env,
    boundary,
    signal: controller.signal,
  });

  assert.equal(result.status, 'cancelled');
  assert.equal(boundary.spawned.length, 2, 'the exited child should receive exactly one replacement');
  assert.equal(boundary.terminated.length, 0, 'a missing child must not cause any port-owner termination');
  const state = JSON.parse(await readFile(`${fixture.path('home')}/execution-host-tunnels/primary-0.3.json`, 'utf8'));
  assert.equal(state.pid, 732);
});

test('service tunnel supervision retries after one replacement transport fails to start', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'execution-host-service-tunnel-supervision-retry-' });
  const env = { HAPPIER_STACK_HOME_DIR: fixture.path('home') };
  const controller = new AbortController();
  let activePid = null;
  let nextPid = 731;
  let delays = 0;
  const boundary = tunnelBoundary({
    listenerPids: (_port, _spawned, { candidatePids } = {}) => (
      activePid != null && candidatePids?.includes(activePid) ? [activePid] : []
    ),
  });
  boundary.spawn = (command, args, options) => {
    const child = {
      pid: nextPid,
      unref() {},
      kill() {
        if (activePid === this.pid) activePid = null;
      },
    };
    nextPid += 1;
    activePid = child.pid;
    boundary.spawned.push({ command, args, options, child });
    return child;
  };
  boundary.readFingerprint = (pid) => pid === 732 ? '' : `darwin-ps:${pid}`;
  boundary.observeProcess = async (pid) => (
    pid === activePid
      ? {
          status: 'ok',
          line: `${pid} ssh HAPPIER_STACK_PROCESS_KIND=execution-host-service-tunnel HAPPIER_STACK_EXECUTION_HOST_TUNNEL=primary:0.3:repo-dev-1234567890`,
        }
      : { status: 'not_found' }
  );
  boundary.delay = async () => {
    delays += 1;
    if (delays === 1) activePid = null;
    if (delays === 3) controller.abort();
  };

  const result = await superviseExecutionHostServiceTunnel({
    profile: profile(fixture.path('lima')),
    workspaceId: '0.3',
    stackName: 'repo-dev-1234567890',
    executor: runtimeExecutor(runtimeProjection({ startedAt: '2026-09-04T05:13:21.224Z' })),
    env,
    boundary,
    signal: controller.signal,
  });

  assert.equal(result.status, 'cancelled');
  assert.deepEqual(
    boundary.spawned.map(({ child }) => child.pid),
    [731, 732, 733],
    'supervision must retry after one replacement SSH child exits before identity capture',
  );
  const state = JSON.parse(await readFile(`${fixture.path('home')}/execution-host-tunnels/primary-0.3.json`, 'utf8'));
  assert.equal(state.pid, 733);
});

test('service tunnel supervision retries a transient initial runtime inspection failure', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'execution-host-service-tunnel-supervision-initial-retry-' });
  const env = { HAPPIER_STACK_HOME_DIR: fixture.path('home') };
  const controller = new AbortController();
  const warnings = [];
  let captures = 0;
  const executor = {
    async capture() {
      captures += 1;
      if (captures === 1) throw new Error('guest temporarily unavailable');
      return {
        exitCode: 0,
        out: runtimeProjection({ startedAt: '2026-09-04T05:13:21.224Z' }),
        err: '',
      };
    },
  };
  let activePid = null;
  const boundary = tunnelBoundary({
    listenerPids: (_port, _spawned, { candidatePids } = {}) => (
      activePid != null && candidatePids?.includes(activePid) ? [activePid] : []
    ),
  });
  boundary.spawn = (command, args, options) => {
    const child = { pid: 731, unref() {} };
    activePid = child.pid;
    boundary.spawned.push({ command, args, options, child });
    return child;
  };
  boundary.readFingerprint = (pid) => `darwin-ps:${pid}`;
  boundary.reportWarning = (message) => warnings.push(message);
  let delays = 0;
  boundary.delay = async () => {
    delays += 1;
    if (delays === 2) controller.abort();
  };

  const result = await superviseExecutionHostServiceTunnel({
    profile: profile(fixture.path('lima')),
    workspaceId: '0.3',
    stackName: 'repo-dev-1234567890',
    executor,
    env,
    boundary,
    signal: controller.signal,
  });

  assert.equal(result.status, 'cancelled');
  assert.equal(captures, 2);
  assert.equal(boundary.spawned.length, 1);
  assert.match(warnings[0] ?? '', /initial reconciliation failed; retrying: guest temporarily unavailable/);
  assert.match(warnings[1] ?? '', /recovered after a transient initial reconciliation failure/);
});

test('service tunnel supervision rechecks a stable runtime plan without replacing its transport', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'execution-host-service-tunnel-supervision-expo-' });
  const env = { HAPPIER_STACK_HOME_DIR: fixture.path('home') };
  const controller = new AbortController();
  let activePid = null;
  let nextPid = 731;
  let delays = 0;
  const executor = runtimeExecutor(runtimeProjection({
    expoPort: 19364,
    startedAt: '2026-09-04T05:13:21.224Z',
  }));
  const boundary = tunnelBoundary({
    listenerPids: (_port, _spawned, { candidatePids } = {}) => (
      activePid != null && candidatePids?.includes(activePid) ? [activePid] : []
    ),
  });
  boundary.spawn = (command, args, options) => {
    const child = { pid: nextPid, unref() {} };
    nextPid += 1;
    activePid = child.pid;
    boundary.spawned.push({ command, args, options, child });
    return child;
  };
  boundary.readFingerprint = (pid) => `darwin-ps:${pid}`;
  boundary.observeProcess = async (pid) => (
    pid === activePid
      ? {
          status: 'ok',
          line: `${pid} ssh HAPPIER_STACK_PROCESS_KIND=execution-host-service-tunnel HAPPIER_STACK_EXECUTION_HOST_TUNNEL=primary:0.3:repo-dev-1234567890`,
        }
      : { status: 'not_found' }
  );
  boundary.terminate = async (pid, options) => {
    boundary.terminated.push({ pid, options });
    if (pid === activePid) activePid = null;
    return { ok: true, signal: 'SIGTERM' };
  };
  boundary.delay = async () => {
    delays += 1;
    if (delays === 2) controller.abort();
  };

  const result = await superviseExecutionHostServiceTunnel({
    profile: profile(fixture.path('lima')),
    workspaceId: '0.3',
    stackName: 'repo-dev-1234567890',
    executor,
    env,
    boundary,
    signal: controller.signal,
  });

  assert.equal(result.status, 'cancelled');
  assert.equal(executor.calls.length, 2, 'supervision must recheck the runtime plan for newly published services');
  assert.equal(boundary.spawned.length, 1);
  assert.equal(boundary.terminated.length, 0);
  const state = JSON.parse(await readFile(`${fixture.path('home')}/execution-host-tunnels/primary-0.3.json`, 'utf8'));
  assert.deepEqual(state.forwards, [
    { service: 'server', listenHost: '0.0.0.0', listenPort: 52753, targetHost: '127.0.0.1', targetPort: 52753 },
    { service: 'expo-web', listenHost: '0.0.0.0', listenPort: 19364, targetHost: '127.0.0.1', targetPort: 19364 },
  ]);
});

test('service tunnel supervision replaces a healthy transport when the runtime publishes an additional service', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'execution-host-service-tunnel-supervision-plan-drift-' });
  const env = { HAPPIER_STACK_HOME_DIR: fixture.path('home') };
  const controller = new AbortController();
  const startedAt = '2026-09-22T08:25:15.669Z';
  let projection = runtimeProjection({ startedAt, expoEnabled: false });
  const executor = {
    calls: 0,
    async capture() {
      this.calls += 1;
      return { exitCode: 0, out: projection, err: '' };
    },
  };
  let activePid = null;
  let nextPid = 731;
  let delays = 0;
  const boundary = tunnelBoundary({
    listenerPids: (_port, _spawned, { candidatePids } = {}) => (
      activePid != null && candidatePids?.includes(activePid) ? [activePid] : []
    ),
  });
  boundary.spawn = (command, args, options) => {
    const child = { pid: nextPid, unref() {} };
    nextPid += 1;
    activePid = child.pid;
    boundary.spawned.push({ command, args, options, child });
    return child;
  };
  boundary.readFingerprint = (pid) => `darwin-ps:${pid}`;
  boundary.observeProcess = async (pid) => (
    pid === activePid
      ? {
          status: 'ok',
          line: `${pid} ssh HAPPIER_STACK_PROCESS_KIND=execution-host-service-tunnel HAPPIER_STACK_EXECUTION_HOST_TUNNEL=primary:0.3:repo-dev-1234567890`,
        }
      : { status: 'not_found' }
  );
  boundary.terminate = async (pid, options) => {
    boundary.terminated.push({ pid, options });
    if (pid === activePid) activePid = null;
    return { ok: true, signal: 'SIGTERM' };
  };
  boundary.delay = async () => {
    delays += 1;
    if (delays === 1) {
      projection = runtimeProjection({ startedAt, expoPort: 19364 });
      return;
    }
    controller.abort();
  };

  const result = await superviseExecutionHostServiceTunnel({
    profile: profile(fixture.path('lima')),
    workspaceId: '0.3',
    stackName: 'repo-dev-1234567890',
    executor,
    env,
    boundary,
    signal: controller.signal,
  });

  assert.equal(result.status, 'cancelled');
  assert.equal(executor.calls, 2);
  assert.deepEqual(boundary.spawned.map(({ child }) => child.pid), [731, 732]);
  assert.deepEqual(boundary.terminated.map(({ pid }) => pid), [731]);
  const state = JSON.parse(await readFile(`${fixture.path('home')}/execution-host-tunnels/primary-0.3.json`, 'utf8'));
  assert.deepEqual(state.forwards, [
    { service: 'server', listenHost: '0.0.0.0', listenPort: 52753, targetHost: '127.0.0.1', targetPort: 52753 },
    { service: 'expo-web', listenHost: '0.0.0.0', listenPort: 19364, targetHost: '127.0.0.1', targetPort: 19364 },
  ]);
});

test('service tunnel supervision replaces a pre-dispatch plan after the guest publishes its successor runtime', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'execution-host-service-tunnel-supervision-successor-runtime-' });
  const env = { HAPPIER_STACK_HOME_DIR: fixture.path('home') };
  const controller = new AbortController();
  const previousRuntimeStartedAt = '2026-08-28T18:23:59.000Z';
  const successorRuntimeStartedAt = '2026-08-28T18:24:00.000Z';
  let projection = runtimeProjection({
    startedAt: previousRuntimeStartedAt,
    expoEnabled: false,
  });
  const executor = {
    calls: [],
    async capture() {
      this.calls.push('inspect');
      return { exitCode: 0, out: projection, err: '' };
    },
  };
  let activePid = null;
  let nextPid = 731;
  let delays = 0;
  const boundary = tunnelBoundary({
    listenerPids: (_port, _spawned, { candidatePids } = {}) => (
      activePid != null && candidatePids?.includes(activePid) ? [activePid] : []
    ),
  });
  boundary.spawn = (command, args, options) => {
    const child = { pid: nextPid, unref() {} };
    nextPid += 1;
    activePid = child.pid;
    boundary.spawned.push({ command, args, options, child });
    return child;
  };
  boundary.readFingerprint = (pid) => `darwin-ps:${pid}`;
  boundary.observeProcess = async (pid) => (
    pid === activePid
      ? {
          status: 'ok',
          line: `${pid} ssh HAPPIER_STACK_PROCESS_KIND=execution-host-service-tunnel HAPPIER_STACK_EXECUTION_HOST_TUNNEL=primary:0.3:repo-dev-1234567890`,
        }
      : { status: 'not_found' }
  );
  boundary.terminate = async (pid, options) => {
    boundary.terminated.push({ pid, options });
    if (pid === activePid) activePid = null;
    return { ok: true, signal: 'SIGTERM' };
  };
  boundary.delay = async () => {
    delays += 1;
    if (delays === 1) {
      projection = runtimeProjection({ expoEnabled: false });
      return;
    }
    if (delays === 2) {
      projection = runtimeProjection({ startedAt: successorRuntimeStartedAt });
      return;
    }
    controller.abort();
  };

  const result = await superviseExecutionHostServiceTunnel({
    profile: profile(fixture.path('lima')),
    workspaceId: '0.3',
    stackName: 'repo-dev-1234567890',
    executor,
    env,
    boundary,
    signal: controller.signal,
    previousRuntimeStartedAt,
  });

  assert.equal(result.status, 'cancelled');
  assert.equal(executor.calls.length, 3, 'the bounded startup wait should require a valid successor declaration');
  assert.deepEqual(boundary.spawned.map(({ child }) => child.pid), [731, 732]);
  assert.deepEqual(boundary.terminated.map(({ pid }) => pid), [731]);
  const state = JSON.parse(await readFile(`${fixture.path('home')}/execution-host-tunnels/primary-0.3.json`, 'utf8'));
  assert.deepEqual(state.forwards, [
    { service: 'server', listenHost: '0.0.0.0', listenPort: 52753, targetHost: '127.0.0.1', targetPort: 52753 },
    { service: 'expo-web', listenHost: '0.0.0.0', listenPort: 18829, targetHost: '127.0.0.1', targetPort: 18829 },
  ]);
});

test('service tunnel supervision treats an untimestamped pre-start declaration as provisional', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'execution-host-service-tunnel-supervision-untimestamped-runtime-' });
  const env = { HAPPIER_STACK_HOME_DIR: fixture.path('home') };
  const controller = new AbortController();
  let projection = runtimeProjection({ expoEnabled: false });
  const executor = {
    calls: 0,
    async capture() {
      this.calls += 1;
      return { exitCode: 0, out: projection, err: '' };
    },
  };
  let activePid = null;
  let nextPid = 731;
  let delays = 0;
  const boundary = tunnelBoundary({
    listenerPids: (_port, _spawned, { candidatePids } = {}) => (
      activePid != null && candidatePids?.includes(activePid) ? [activePid] : []
    ),
  });
  boundary.spawn = (command, args, options) => {
    const child = { pid: nextPid, unref() {} };
    nextPid += 1;
    activePid = child.pid;
    boundary.spawned.push({ command, args, options, child });
    return child;
  };
  boundary.readFingerprint = (pid) => `darwin-ps:${pid}`;
  boundary.observeProcess = async (pid) => (
    pid === activePid
      ? {
          status: 'ok',
          line: `${pid} ssh HAPPIER_STACK_PROCESS_KIND=execution-host-service-tunnel HAPPIER_STACK_EXECUTION_HOST_TUNNEL=primary:0.3:repo-dev-1234567890`,
        }
      : { status: 'not_found' }
  );
  boundary.terminate = async (pid, options) => {
    boundary.terminated.push({ pid, options });
    if (pid === activePid) activePid = null;
    return { ok: true, signal: 'SIGTERM' };
  };
  boundary.delay = async () => {
    delays += 1;
    if (delays === 1) {
      projection = runtimeProjection({ startedAt: '2026-09-04T05:13:21.224Z' });
      return;
    }
    controller.abort();
  };

  const result = await superviseExecutionHostServiceTunnel({
    profile: profile(fixture.path('lima')),
    workspaceId: '0.3',
    stackName: 'repo-dev-1234567890',
    executor,
    env,
    boundary,
    signal: controller.signal,
  });

  assert.equal(result.status, 'cancelled');
  assert.equal(executor.calls, 2, 'startup must wait for the first timestamped declaration');
  assert.deepEqual(boundary.spawned.map(({ child }) => child.pid), [731, 732]);
  assert.deepEqual(boundary.terminated.map(({ pid }) => pid), [731]);
  const state = JSON.parse(await readFile(`${fixture.path('home')}/execution-host-tunnels/primary-0.3.json`, 'utf8'));
  assert.deepEqual(state.forwards, [
    { service: 'server', listenHost: '0.0.0.0', listenPort: 52753, targetHost: '127.0.0.1', targetPort: 52753 },
    { service: 'expo-web', listenHost: '0.0.0.0', listenPort: 18829, targetHost: '127.0.0.1', targetPort: 18829 },
  ]);
});

test('service tunnel supervision waits through a canonical replacement without starting a competing SSH transport', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'execution-host-service-tunnel-supervision-replacement-' });
  const env = { HAPPIER_STACK_HOME_DIR: fixture.path('home') };
  const statePath = `${fixture.path('home')}/execution-host-tunnels/primary-0.3.json`;
  const spawned = [];
  const terminated = [];
  let activePid = null;
  let nextPid = 731;
  let replacementListenersReady = false;
  let releaseReplacementListeners;
  const replacementListenersReleased = new Promise((resolve) => {
    releaseReplacementListeners = resolve;
  });
  let projection = runtimeProjection();
  const executor = { capture: async () => ({ exitCode: 0, out: projection, err: '' }) };
  const sharedBoundary = {
    spawn(command, args, options) {
      const child = { pid: nextPid, unref() {} };
      nextPid += 1;
      activePid = child.pid;
      spawned.push({ command, args, options, child });
      return child;
    },
    async listListeners() {
      return {
        status: 'ok',
        supported: true,
        pids: activePid != null && (activePid === 731 || replacementListenersReady) ? [activePid] : [],
      };
    },
    async probePortBinding() {
      return { status: 'free' };
    },
    readFingerprint(pid) {
      return `darwin-ps:${pid}`;
    },
    async observeProcess(pid) {
      return pid === activePid
        ? {
            status: 'ok',
            line: `${pid} ssh HAPPIER_STACK_PROCESS_KIND=execution-host-service-tunnel HAPPIER_STACK_EXECUTION_HOST_TUNNEL=primary:0.3:repo-dev-1234567890`,
          }
        : { status: 'not_found' };
    },
    async terminate(pid, options) {
      terminated.push({ pid, options });
      if (pid === activePid) activePid = null;
      return { ok: true, signal: 'SIGTERM' };
    },
  };
  const input = {
    profile: profile(fixture.path('lima')),
    workspaceId: '0.3',
    stackName: 'repo-dev-1234567890',
    executor,
    env,
  };
  await ensureExecutionHostServiceTunnel({
    ...input,
    boundary: { ...sharedBoundary, delay: async () => {} },
  });

  projection = runtimeProjection({ expoPort: 19364 });
  const replacement = ensureExecutionHostServiceTunnel({
    ...input,
    boundary: {
      ...sharedBoundary,
      async delay() {
        await replacementListenersReleased;
      },
    },
  });
  const phase = await waitForTunnelState(statePath, (state) => {
    if (state?.transition === 'replacing') return 'replacing';
    return state == null ? 'absent' : '';
  });
  assert.equal(phase, 'replacing', 'a replacement must retain a visible owner record while the new child binds');

  const controller = new AbortController();
  let monitorDelays = 0;
  const supervision = superviseExecutionHostServiceTunnel({
    ...input,
    boundary: {
      ...sharedBoundary,
      async delay() {
        monitorDelays += 1;
        if (monitorDelays === 1) {
          controller.abort();
        }
      },
    },
    signal: controller.signal,
  });

  // The supervisor started while the replacement owns the state lock. Finish
  // that canonical operation independently so its initial reconcile can
  // re-read the successor rather than start a competing transport.
  replacementListenersReady = true;
  releaseReplacementListeners();
  await replacement;
  const result = await supervision;

  assert.equal(result.status, 'cancelled');
  assert.deepEqual(spawned.map(({ child }) => child.pid), [731, 732]);
  assert.equal(terminated.length, 1);
});

test('service tunnel supervision treats an explicit stop as terminal for its current lifetime', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'execution-host-service-tunnel-supervision-stop-' });
  const env = { HAPPIER_STACK_HOME_DIR: fixture.path('home') };
  const controller = new AbortController();
  let activePid = null;
  let delays = 0;
  const boundary = tunnelBoundary({
    listenerPids: () => activePid == null ? [] : [activePid],
  });
  boundary.terminate = async (pid, options) => {
    boundary.terminated.push({ pid, options });
    if (pid === activePid) activePid = null;
    return { ok: true, signal: 'SIGTERM' };
  };
  boundary.observeProcess = async (pid) => (
    pid === activePid
      ? {
          status: 'ok',
          line: `${pid} ssh HAPPIER_STACK_PROCESS_KIND=execution-host-service-tunnel HAPPIER_STACK_EXECUTION_HOST_TUNNEL=primary:0.3:repo-dev-1234567890`,
        }
      : { status: 'not_found' }
  );
  boundary.spawn = (command, args, options) => {
    const child = { pid: 731, unref() {} };
    activePid = child.pid;
    boundary.spawned.push({ command, args, options, child });
    return child;
  };
  const input = {
    profile: profile(fixture.path('lima')),
    workspaceId: '0.3',
    stackName: 'repo-dev-1234567890',
    executor: runtimeExecutor(runtimeProjection({ startedAt: '2026-09-04T05:13:21.224Z' })),
    env,
    boundary,
  };
  boundary.delay = async () => {
    delays += 1;
    if (delays === 1) {
      const stopped = await stopExecutionHostServiceTunnel(input);
      assert.equal(stopped.changed, true);
      return;
    }
    controller.abort();
  };

  const result = await superviseExecutionHostServiceTunnel({ ...input, signal: controller.signal });

  assert.equal(result.status, 'stopped');
  assert.equal(boundary.spawned.length, 1, 'an explicit stop must not be recreated by supervision');
  assert.equal(boundary.terminated.length, 1);
  assert.equal(boundary.terminated[0].pid, 731);
  const stoppedState = JSON.parse(await readFile(`${fixture.path('home')}/execution-host-tunnels/primary-0.3.json`, 'utf8'));
  assert.equal(stoppedState.transition, 'stopping');
});

test('a queued explicit stop observes a failed replacement as already stopped', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'execution-host-service-tunnel-replacement-stop-' });
  const env = { HAPPIER_STACK_HOME_DIR: fixture.path('home') };
  const spawned = [];
  const terminated = [];
  let activePid = null;
  let projection = runtimeProjection();
  let replacement = false;
  let queuedStop = null;
  let input;
  const boundary = {
    spawn(command, args, options) {
      const child = { pid: 731, unref() {} };
      activePid = child.pid;
      spawned.push({ command, args, options, child });
      return child;
    },
    async listListeners() {
      if (activePid != null) return { status: 'ok', supported: true, pids: [activePid] };
      if (!replacement) return { status: 'ok', supported: true, pids: [] };
      return { status: 'ok', supported: true, pids: [999] };
    },
    async probePortBinding() {
      if (!replacement) return { status: 'free' };
      queuedStop ??= stopExecutionHostServiceTunnel(input);
      return { status: 'in_use', reason: 'address-in-use' };
    },
    readFingerprint(pid) {
      return `darwin-ps:${pid}`;
    },
    async observeProcess(pid) {
      return pid === activePid
        ? {
            status: 'ok',
            line: `${pid} ssh HAPPIER_STACK_PROCESS_KIND=execution-host-service-tunnel HAPPIER_STACK_EXECUTION_HOST_TUNNEL=primary:0.3:repo-dev-1234567890`,
          }
        : { status: 'not_found' };
    },
    async terminate(pid, options) {
      terminated.push({ pid, options });
      if (pid === activePid) activePid = null;
      return { ok: true, signal: 'SIGTERM' };
    },
    async delay() {},
  };
  input = {
    profile: profile(fixture.path('lima')),
    workspaceId: '0.3',
    stackName: 'repo-dev-1234567890',
    executor: { capture: async () => ({ exitCode: 0, out: projection, err: '' }) },
    env,
    boundary,
  };
  await ensureExecutionHostServiceTunnel(input);

  projection = runtimeProjection({ expoPort: 19364 });
  replacement = true;
  await assert.rejects(
    ensureExecutionHostServiceTunnel(input),
    (error) => error?.code === 'EXECUTION_HOST_SERVICE_TUNNEL_PORT_CONFLICT',
  );

  const stopped = await queuedStop;
  assert.equal(stopped.reason, 'not_found');
  await assert.rejects(
    readFile(`${fixture.path('home')}/execution-host-tunnels/primary-0.3.json`, 'utf8'),
    (error) => error?.code === 'ENOENT',
  );
  assert.equal(spawned.length, 1);
  assert.equal(terminated.length, 1);
});

test('service tunnel serializes a stale reconciliation before a successor can publish its transport', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'execution-host-service-tunnel-handoff-' });
  const env = { HAPPIER_STACK_HOME_DIR: fixture.path('home') };
  const statePath = `${fixture.path('home')}/execution-host-tunnels/primary-0.3.json`;
  const spawned = [];
  let activePid = null;
  let nextPid = 731;
  let releaseStaleInspection;
  const staleInspectionReleased = new Promise((resolve) => { releaseStaleInspection = resolve; });
  let staleInspectionEntered;
  const staleInspectionStarted = new Promise((resolve) => { staleInspectionEntered = resolve; });
  let successorInspectionEntered = false;
  let successorInspectionStarted;
  const successorInspection = new Promise((resolve) => { successorInspectionStarted = resolve; });

  const makeBoundary = ({ stale = false, successor = false } = {}) => ({
    spawn(command, args, options) {
      const child = { pid: nextPid, unref() {} };
      nextPid += 1;
      activePid = child.pid;
      spawned.push({ command, args, options, child });
      return child;
    },
    async listListeners(_port, { candidatePids } = {}) {
      return {
        status: 'ok',
        supported: true,
        pids: candidatePids?.includes(activePid) ? [activePid] : [],
      };
    },
    async probePortBinding() {
      return activePid == null
        ? { status: 'free' }
        : { status: 'in_use', reason: 'address-in-use' };
    },
    readFingerprint(pid) {
      return `darwin-ps:${pid}`;
    },
    async observeProcess(pid) {
      if (stale && pid === 731) {
        staleInspectionEntered();
        await staleInspectionReleased;
        if (activePid === pid) activePid = null;
        return { status: 'not_found' };
      }
      if (successor && pid === 731) {
        successorInspectionEntered = true;
        successorInspectionStarted();
        if (activePid === pid) activePid = null;
        return { status: 'not_found' };
      }
      return pid === activePid
        ? {
            status: 'ok',
            line: `${pid} ssh HAPPIER_STACK_PROCESS_KIND=execution-host-service-tunnel HAPPIER_STACK_EXECUTION_HOST_TUNNEL=primary:0.3:repo-dev-1234567890`,
          }
        : { status: 'not_found' };
    },
    async terminate(pid) {
      if (pid === activePid) activePid = null;
      return { ok: true, signal: 'SIGTERM' };
    },
    async delay() {},
  });
  const input = {
    profile: profile(fixture.path('lima')),
    workspaceId: '0.3',
    stackName: 'repo-dev-1234567890',
    executor: runtimeExecutor(runtimeProjection()),
    env,
  };
  await ensureExecutionHostServiceTunnel({ ...input, boundary: makeBoundary() });

  const stale = ensureExecutionHostServiceTunnel({ ...input, boundary: makeBoundary({ stale: true }) });
  await staleInspectionStarted;
  const successor = ensureExecutionHostServiceTunnel({ ...input, boundary: makeBoundary({ successor: true }) });
  await Promise.race([
    successorInspection,
    new Promise((resolve) => setTimeout(resolve, 100)),
  ]);
  releaseStaleInspection();
  const outcomes = await Promise.allSettled([stale, successor]);

  assert.equal(successorInspectionEntered, false, 'the successor must wait until the incumbent reconciliation releases its state ownership');
  assert.deepEqual(outcomes.map((outcome) => outcome.status), ['fulfilled', 'fulfilled']);
  assert.deepEqual(spawned.map(({ child }) => child.pid), [731, 732]);
  const state = JSON.parse(await readFile(statePath, 'utf8'));
  assert.equal(state.pid, 732);
});

test('a cancelled reconciliation waiting behind an incumbent cannot replace its successor', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'execution-host-service-tunnel-cancelled-handoff-' });
  const env = { HAPPIER_STACK_HOME_DIR: fixture.path('home') };
  const spawned = [];
  let activePid = null;
  let nextPid = 731;
  let releaseIncumbentInspection;
  const incumbentInspectionReleased = new Promise((resolve) => { releaseIncumbentInspection = resolve; });
  let incumbentInspectionEntered;
  const incumbentInspectionStarted = new Promise((resolve) => { incumbentInspectionEntered = resolve; });

  const makeBoundary = ({ blockOldPid = false } = {}) => ({
    spawn(command, args, options) {
      const child = { pid: nextPid, unref() {} };
      nextPid += 1;
      activePid = child.pid;
      spawned.push({ command, args, options, child });
      return child;
    },
    async listListeners(_port, { candidatePids } = {}) {
      return {
        status: 'ok',
        supported: true,
        pids: candidatePids?.includes(activePid) ? [activePid] : [],
      };
    },
    async probePortBinding() {
      return activePid == null
        ? { status: 'free' }
        : { status: 'in_use', reason: 'address-in-use' };
    },
    readFingerprint(pid) {
      return `darwin-ps:${pid}`;
    },
    async observeProcess(pid) {
      if (blockOldPid && pid === 731) {
        incumbentInspectionEntered();
        await incumbentInspectionReleased;
        if (activePid === pid) activePid = null;
        return { status: 'not_found' };
      }
      return pid === activePid
        ? {
            status: 'ok',
            line: `${pid} ssh HAPPIER_STACK_PROCESS_KIND=execution-host-service-tunnel HAPPIER_STACK_EXECUTION_HOST_TUNNEL=primary:0.3:repo-dev-1234567890`,
          }
        : { status: 'not_found' };
    },
    async terminate(pid) {
      if (pid === activePid) activePid = null;
      return { ok: true, signal: 'SIGTERM' };
    },
    async delay() {},
  });
  const base = {
    profile: profile(fixture.path('lima')),
    workspaceId: '0.3',
    stackName: 'repo-dev-1234567890',
    env,
  };
  await ensureExecutionHostServiceTunnel({
    ...base,
    executor: runtimeExecutor(runtimeProjection()),
    boundary: makeBoundary(),
  });

  const incumbent = ensureExecutionHostServiceTunnel({
    ...base,
    executor: runtimeExecutor(runtimeProjection({ backendPort: 52755 })),
    boundary: makeBoundary({ blockOldPid: true }),
  });
  await incumbentInspectionStarted;

  const controller = new AbortController();
  const cancelledExecutor = runtimeExecutor(runtimeProjection({ backendPort: 52756 }));
  const cancelled = ensureExecutionHostServiceTunnel({
    ...base,
    executor: cancelledExecutor,
    boundary: makeBoundary(),
    signal: controller.signal,
  });
  controller.abort();
  releaseIncumbentInspection();

  const [replaced, cancelledResult] = await Promise.all([incumbent, cancelled]);

  assert.equal(replaced.status, 'running');
  assert.equal(cancelledResult.status, 'cancelled');
  assert.equal(cancelledExecutor.calls.length, 0, 'a cancelled waiter must not read or act on the successor plan');
  assert.deepEqual(spawned.map(({ child }) => child.pid), [731, 732]);
  const state = JSON.parse(await readFile(`${fixture.path('home')}/execution-host-tunnels/primary-0.3.json`, 'utf8'));
  assert.equal(state.pid, 732);
  assert.equal(state.forwards[0].targetPort, 52753);
});

test('service tunnel fails closed on a foreign listener and never terminates it', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'execution-host-service-tunnel-conflict-' });
  const boundary = tunnelBoundary({ listenerPids: new Map([[52753, [999]], [18829, []]]) });
  boundary.probePortBinding = async (port) => (
    port === 52753
      ? { status: 'in_use', reason: 'address-in-use' }
      : { status: 'free' }
  );
  await assert.rejects(
    ensureExecutionHostServiceTunnel({
      profile: profile(fixture.path('lima')),
      workspaceId: '0.3',
      executor: runtimeExecutor(runtimeProjection()),
      env: { HAPPIER_STACK_HOME_DIR: fixture.path('home') },
      boundary,
    }),
    (error) => error?.code === 'EXECUTION_HOST_SERVICE_TUNNEL_PORT_CONFLICT' && error?.port === 52753,
  );
  assert.equal(boundary.spawned.length, 0);
  assert.equal(boundary.terminated.length, 0);
});

test('service tunnel refuses to stop when its saved PID has a different process incarnation', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'execution-host-service-tunnel-successor-' });
  const env = { HAPPIER_STACK_HOME_DIR: fixture.path('home') };
  const listeners = (port, spawned) => spawned.length > 0 && (port === 52753 || port === 18829)
    ? [731]
    : [];
  const setup = tunnelBoundary({ listenerPids: listeners });
  const input = {
    profile: profile(fixture.path('lima')),
    workspaceId: '0.3',
    executor: runtimeExecutor(runtimeProjection()),
    env,
    boundary: setup,
  };
  await ensureExecutionHostServiceTunnel(input);

  const replacement = tunnelBoundary({ listenerPids: listeners, fingerprint: 'darwin-ps:replacement' });
  const stopped = await stopExecutionHostServiceTunnel({ ...input, boundary: replacement });

  assert.equal(stopped.changed, false);
  assert.equal(stopped.reason, 'process_instance_changed');
  assert.equal(replacement.terminated.length, 0);
});

test('service tunnel replaces only its PID-verified SSH child when a Stack runtime declares a changed Expo endpoint', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'execution-host-service-tunnel-reconcile-' });
  const env = { HAPPIER_STACK_HOME_DIR: fixture.path('home') };
  let expoPort = 18829;
  const executor = {
    async capture() {
      return { exitCode: 0, out: runtimeProjection({ expoPort }), err: '' };
    },
  };
  const boundary = tunnelBoundary({
    listenerPids: (port, spawned) => spawned.length > boundary.terminated.length && (port === 52753 || port === 18829 || port === 19364)
      ? [731]
      : [],
  });
  const warnings = [];
  boundary.reportWarning = (message) => warnings.push(message);
  const input = {
    profile: profile(fixture.path('lima')),
    workspaceId: '0.3',
    executor,
    env,
    boundary,
  };

  await ensureExecutionHostServiceTunnel(input);
  expoPort = 19364;
  const reconciled = await ensureExecutionHostServiceTunnel(input);

  assert.equal(reconciled.changed, true);
  assert.equal(reconciled.replacementReason, 'forward_plan_changed');
  assert.equal(warnings.some((message) => message.includes('reason=forward_plan_changed')), true);
  assert.equal(boundary.spawned.length, 2);
  assert.equal(boundary.terminated.length, 1);
  assert.equal(boundary.terminated[0].pid, 731);
});
