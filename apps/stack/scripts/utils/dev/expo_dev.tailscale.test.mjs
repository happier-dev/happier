import test from 'node:test';
import assert from 'node:assert/strict';
import { allocateAvailableLocalhostPort } from '../../testkit/core/ephemeral_port.mjs';
import { linkNativeMetroCompiler, nativeMetroServerSource } from '../../testkit/core/native_metro_fixture.mjs';
import { spawnDetachedTestProcess } from '../../testkit/core/spawn_test_process.mjs';
import { once } from 'node:events';
import { writePidState } from '../expo/expo.mjs';
import { resolveMetroConfigFingerprint } from './expo_dev.mjs';
import { withDependencyRefresh } from '../proc/dependency_refresh.mjs';
import { killProcessTree } from '../proc/proc.mjs';

async function retireFixtureExpo(result, children) {
  // The supervisor can still finish readiness publication after the assertions.
  await result?.retire?.();
  // Also cover the incumbent fixture and children of a failed startup.
  for (const child of children) {
    if (child.exitCode == null && child.signalCode == null) {
      const exit = child.completion ?? once(child, 'exit');
      const terminated = await killProcessTree(child, 'SIGTERM');
      assert.ok(terminated.ok || child.exitCode != null || child.signalCode != null, terminated.reason);
      await exit;
    } else {
      await child.completion;
    }
  }
}

// Keep the loopback Metro listener and the simulated Tailscale listener distinct.
const tailscaleIp = '127.0.0.2';

async function recordRunningExpo({ paths, uiDir, port, stackName, envPath, baseEnv, children, state }) {
  await withDependencyRefresh({ installDir: uiDir,
    env: { ...baseEnv, HAPPIER_STACK_SKIP_REFRESH_DEPS: '0', HAPPIER_STACK_DISABLE_REFRESH_DEPS: '0' } }, async () => {});
  const expo = spawnDetachedTestProcess(process.execPath, ['-e', nativeMetroServerSource, uiDir], {
    stdio: ['ignore', 'pipe', 'ignore'],
    env: {
      ...baseEnv,
      TEST_PORT: String(port),
      __UNSAFE_EXPO_HOME_DIRECTORY: paths.expoHomeDir,
      HAPPIER_STACK_PROCESS_KIND: 'expo',
      HAPPIER_STACK_STACK: stackName,
      HAPPIER_STACK_ENV_FILE: envPath,
    },
  });
  children.push(expo);
  await Promise.race([
    once(expo.stdout, 'data'),
    once(expo, 'exit').then(() => { throw new Error('Fixture Metro exited before listening'); }),
  ]);
  await writePidState(paths.statePath, {
    pid: expo.pid,
    port,
    uiDir,
    projectDir: uiDir,
    startedAt: new Date().toISOString(),
    webEnabled: false,
    devClientEnabled: true,
    host: 'localhost',
    scheme: 'happy',
    metroConfigFingerprint: await resolveMetroConfigFingerprint({ projectDir: uiDir, env: baseEnv }),
    ...state,
  });
  return expo;
}

test('ensureDevExpoServer exports the Tailscale proxy URL before spawning Expo', async () => {
  const { mkdtemp, mkdir, rm, writeFile, chmod, readFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { ensureDevExpoServer } = await import('./expo_dev.mjs');

  const tmp = await mkdtemp(join(tmpdir(), 'hstack-expo-ts-proxy-'));
  const children = [];
  let result;

  try {
    const metroPort = await allocateAvailableLocalhostPort();
    const uiDir = join(tmp, 'ui');
    const expoBin = join(uiDir, 'node_modules', '.bin', 'expo');
    const tailscaleBin = join(tmp, 'tailscale');
    const envOut = join(tmp, 'expo-env.json');
    await mkdir(join(uiDir, 'node_modules', '.bin'), { recursive: true });
    await linkNativeMetroCompiler(uiDir);
    await writeFile(join(uiDir, 'package.json'), JSON.stringify({ name: 'fake-ui', private: true }) + '\n', 'utf-8');
    await writeFile(
      expoBin,
      `#!${process.execPath}
const { writeFileSync } = require('node:fs');
writeFileSync(process.env.TEST_EXPO_ENV_OUT, JSON.stringify({
  EXPO_PACKAGER_PROXY_URL: process.env.EXPO_PACKAGER_PROXY_URL ?? '',
  EXPO_PUBLIC_HAPPIER_SERVER_URL: process.env.EXPO_PUBLIC_HAPPIER_SERVER_URL ?? ''
}));
${nativeMetroServerSource}
`,
      'utf-8'
    );
    await writeFile(
      tailscaleBin,
      `#!${process.execPath}
if (process.argv.slice(2).join(' ') === 'ip -4') {
  console.log(${JSON.stringify(tailscaleIp)});
  process.exit(0);
}
process.exit(1);
`,
      'utf-8'
    );
    if (process.platform !== 'win32') {
      await chmod(expoBin, 0o755);
      await chmod(tailscaleBin, 0o755);
    }

    result = await ensureDevExpoServer({
      startUi: false,
      startMobile: true,
      uiDir,
      autostart: { baseDir: tmp },
      baseEnv: {
        ...process.env,
        HAPPIER_STACK_EXPO_RESTART_MAX_ATTEMPTS: '0',
        HAPPIER_STACK_SKIP_REFRESH_DEPS: '1',
        HAPPIER_TAILSCALE_BIN: tailscaleBin,
        HAPPIER_STACK_EXPO_DEV_PORT: String(metroPort),
        HAPPIER_STACK_EXPO_HOST: 'localhost',
        TEST_EXPO_ENV_OUT: envOut,
      },
      apiServerUrl: 'http://localhost:3005',
      restart: false,
      stackMode: true,
      runtimeStatePath: null,
      stackName: 'qa-agent-tailscale',
      envPath: join(tmp, 'stack.env'),
      children,
      expoTailscale: true,
      quiet: true,
    });

    assert.equal(result.ok, true);
    let envSnapshotRaw = '';
    const deadline = Date.now() + 2_000;
    while (!envSnapshotRaw && Date.now() < deadline) {
      try {
        envSnapshotRaw = await readFile(envOut, 'utf-8');
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
    assert.ok(envSnapshotRaw, `expected Expo stub to write env snapshot at ${envOut}`);
    const envSnapshot = JSON.parse(envSnapshotRaw);
    assert.equal(envSnapshot.EXPO_PACKAGER_PROXY_URL, `http://${tailscaleIp}:${metroPort}`);
    assert.equal(envSnapshot.EXPO_PUBLIC_HAPPIER_SERVER_URL, `http://${tailscaleIp}:3005`);
  } finally {
    await retireFixtureExpo(result, children);
    await rm(tmp, { recursive: true, force: true });
  }
});

test('ensureDevExpoServer keeps existing Expo when requested Tailscale is unavailable', async () => {
  const { mkdtemp, mkdir, rm, writeFile, chmod, access } = await import('node:fs/promises');
  const { constants } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { ensureDevExpoServer } = await import('./expo_dev.mjs');
  const { getExpoStatePaths } = await import('../expo/expo.mjs');

  const tmp = await mkdtemp(join(tmpdir(), 'hstack-expo-ts-unavailable-'));
  const children = [];
  let result;

  try {
    const uiDir = join(tmp, 'ui');
    const expoBin = join(uiDir, 'node_modules', '.bin', 'expo');
    const tailscaleBin = join(tmp, 'tailscale');
    const spawnOut = join(tmp, 'expo-spawned');
    await mkdir(join(uiDir, 'node_modules', '.bin'), { recursive: true });
    await linkNativeMetroCompiler(uiDir);
    await writeFile(join(uiDir, 'package.json'), JSON.stringify({ name: 'fake-ui', private: true }) + '\n', 'utf-8');
    await writeFile(
      expoBin,
      `#!${process.execPath}
const { writeFileSync } = require('node:fs');
writeFileSync(process.env.TEST_EXPO_SPAWN_OUT, 'spawned');
setInterval(() => {}, 1000);
`,
      'utf-8'
    );
    await writeFile(
      tailscaleBin,
      `#!${process.execPath}
process.exit(1);
`,
      'utf-8'
    );
    if (process.platform !== 'win32') {
      await chmod(expoBin, 0o755);
      await chmod(tailscaleBin, 0o755);
    }

    const paths = getExpoStatePaths({
      baseDir: tmp,
      kind: 'expo-dev',
      projectDir: uiDir,
      stateFileName: 'expo.state.json',
    });
    const port = await allocateAvailableLocalhostPort();
    const stackName = 'qa-agent-tailscale-unavailable';
    const envPath = join(tmp, 'stack.env');
    const baseEnv = {
      ...process.env,
      HAPPIER_STACK_EXPO_RESTART_MAX_ATTEMPTS: '0',
      HAPPIER_STACK_SKIP_REFRESH_DEPS: '1',
      HAPPIER_STACK_EXPO_DEV_PORT: String(port),
      HAPPIER_STACK_EXPO_DEV_PORT_STRATEGY: 'ephemeral',
      HAPPIER_TAILSCALE_BIN: tailscaleBin,
      HAPPIER_STACK_EXPO_HOST: 'localhost',
      HAPPIER_STACK_LAN_IP: '10.10.10.10',
      TEST_EXPO_SPAWN_OUT: spawnOut,
    };
    const existing = await recordRunningExpo({
      paths, uiDir, port, stackName, envPath, baseEnv, children,
      state: { apiServerUrl: 'http://10.10.10.10:3005', tailscaleEnabled: false },
    });

    result = await ensureDevExpoServer({
      startUi: false,
      startMobile: true,
      uiDir,
      autostart: { baseDir: tmp },
      baseEnv,
      apiServerUrl: 'http://localhost:3005',
      restart: false,
      stackMode: true,
      runtimeStatePath: null,
      stackName,
      envPath,
      children,
      expoTailscale: true,
      quiet: true,
    });

    assert.equal(result.ok, true);
    assert.equal(result.skipped, true);
    assert.equal(result.reason, 'already_running');
    assert.equal(result.pid, existing.pid);
    await assert.rejects(() => access(spawnOut, constants.F_OK));
  } finally {
    await retireFixtureExpo(result, children);
    await rm(tmp, { recursive: true, force: true });
  }
});

test('ensureDevExpoServer records Tailscale disabled when the forwarder is unavailable', async () => {
  const { mkdtemp, mkdir, rm, writeFile, chmod, readFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { ensureDevExpoServer } = await import('./expo_dev.mjs');
  const { getExpoStatePaths } = await import('../expo/expo.mjs');

  const tmp = await mkdtemp(join(tmpdir(), 'hstack-expo-ts-state-'));
  const children = [];
  let result;

  try {
    const uiDir = join(tmp, 'ui');
    const expoBin = join(uiDir, 'node_modules', '.bin', 'expo');
    const tailscaleBin = join(tmp, 'tailscale');
    await mkdir(join(uiDir, 'node_modules', '.bin'), { recursive: true });
    await linkNativeMetroCompiler(uiDir);
    await writeFile(join(uiDir, 'package.json'), JSON.stringify({ name: 'fake-ui', private: true }) + '\n', 'utf-8');
    await writeFile(
      expoBin,
      `#!${process.execPath}
${nativeMetroServerSource}
`,
      'utf-8'
    );
    await writeFile(
      tailscaleBin,
      `#!${process.execPath}
process.exit(1);
`,
      'utf-8'
    );
    if (process.platform !== 'win32') {
      await chmod(expoBin, 0o755);
      await chmod(tailscaleBin, 0o755);
    }

    result = await ensureDevExpoServer({
      startUi: false,
      startMobile: true,
      uiDir,
      autostart: { baseDir: tmp },
      baseEnv: {
        ...process.env,
        HAPPIER_STACK_EXPO_RESTART_MAX_ATTEMPTS: '0',
        HAPPIER_STACK_SKIP_REFRESH_DEPS: '1',
        HAPPIER_STACK_EXPO_DEV_PORT_STRATEGY: 'ephemeral',
        HAPPIER_TAILSCALE_BIN: tailscaleBin,
        HAPPIER_STACK_EXPO_HOST: 'localhost',
      },
      apiServerUrl: 'http://localhost:3005',
      restart: false,
      stackMode: true,
      runtimeStatePath: null,
      stackName: 'qa-agent-tailscale-state',
      envPath: join(tmp, 'stack.env'),
      children,
      expoTailscale: true,
      quiet: true,
    });

    assert.equal(result.ok, true);
    assert.equal(result.skipped, false);
    assert.equal(result.tailscale?.ok, false);

    const paths = getExpoStatePaths({
      baseDir: tmp,
      kind: 'expo-dev',
      projectDir: uiDir,
      stateFileName: 'expo.state.json',
    });
    const state = JSON.parse(await readFile(paths.statePath, 'utf-8'));
    assert.equal(state.tailscaleEnabled, false);
    assert.equal(state.tailscaleForwarderPid, null);
    assert.equal(state.tailscaleIp, null);
  } finally {
    await retireFixtureExpo(result, children);
    await rm(tmp, { recursive: true, force: true });
  }
});

test('ensureDevExpoServer restarts when recorded Tailscale forwarder is dead', async () => {
  const { mkdtemp, mkdir, rm, writeFile, chmod, readFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { ensureDevExpoServer } = await import('./expo_dev.mjs');
  const { getExpoStatePaths } = await import('../expo/expo.mjs');

  const tmp = await mkdtemp(join(tmpdir(), 'hstack-expo-ts-dead-forwarder-'));
  const children = [];
  let result;

  try {
    const uiDir = join(tmp, 'ui');
    const expoBin = join(uiDir, 'node_modules', '.bin', 'expo');
    const tailscaleBin = join(tmp, 'tailscale');
    const spawnOut = join(tmp, 'expo-spawned');
    await mkdir(join(uiDir, 'node_modules', '.bin'), { recursive: true });
    await linkNativeMetroCompiler(uiDir);
    await writeFile(join(uiDir, 'package.json'), JSON.stringify({ name: 'fake-ui', private: true }) + '\n', 'utf-8');
    await writeFile(
      expoBin,
      `#!${process.execPath}
const { writeFileSync } = require('node:fs');
writeFileSync(process.env.TEST_EXPO_SPAWN_OUT, 'spawned');
${nativeMetroServerSource}
`,
      'utf-8'
    );
    await writeFile(
      tailscaleBin,
      `#!${process.execPath}
if (process.argv.slice(2).join(' ') === 'status --json') {
  console.log(JSON.stringify({ BackendState: 'Running', Self: { TailscaleIPs: [${JSON.stringify(tailscaleIp)}] } }));
  process.exit(0);
}
if (process.argv.slice(2).join(' ') === 'ip -4') {
  console.log(${JSON.stringify(tailscaleIp)});
  process.exit(0);
}
process.exit(1);
`,
      'utf-8'
    );
    if (process.platform !== 'win32') {
      await chmod(expoBin, 0o755);
      await chmod(tailscaleBin, 0o755);
    }

    const paths = getExpoStatePaths({
      baseDir: tmp,
      kind: 'expo-dev',
      projectDir: uiDir,
      stateFileName: 'expo.state.json',
    });
    const port = await allocateAvailableLocalhostPort();
    const stackName = 'qa-agent-tailscale-dead-forwarder';
    const envPath = join(tmp, 'stack.env');
    const baseEnv = {
      ...process.env,
      HAPPIER_STACK_EXPO_RESTART_MAX_ATTEMPTS: '0',
      HAPPIER_STACK_SKIP_REFRESH_DEPS: '1',
      HAPPIER_STACK_EXPO_DEV_PORT: String(port),
      HAPPIER_STACK_EXPO_DEV_PORT_STRATEGY: 'ephemeral',
      HAPPIER_TAILSCALE_BIN: tailscaleBin,
      HAPPIER_STACK_EXPO_HOST: 'localhost',
      TEST_EXPO_SPAWN_OUT: spawnOut,
    };
    const existing = await recordRunningExpo({
      paths, uiDir, port, stackName, envPath, baseEnv, children,
      state: {
        apiServerUrl: `http://${tailscaleIp}:3005`,
        tailscaleEnabled: true,
        tailscaleForwarderPid: 999_999_999,
        tailscaleIp,
      },
    });

    result = await ensureDevExpoServer({
      startUi: false,
      startMobile: true,
      uiDir,
      autostart: { baseDir: tmp },
      baseEnv,
      apiServerUrl: 'http://127.0.0.1:3005',
      restart: false,
      stackMode: true,
      runtimeStatePath: null,
      stackName,
      envPath,
      children,
      expoTailscale: true,
      quiet: true,
    });

    assert.equal(result.ok, true);
    assert.equal(result.skipped, false);
    assert.notEqual(result.pid, existing.pid);
    let spawnRaw = '';
    const deadline = Date.now() + 2_000;
    while (!spawnRaw && Date.now() < deadline) {
      try {
        spawnRaw = await readFile(spawnOut, 'utf-8');
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
    assert.equal(spawnRaw, 'spawned');
  } finally {
    await retireFixtureExpo(result, children);
    await rm(tmp, { recursive: true, force: true });
  }
});
