// Prepare the real normal-command runtime during collection, as before lazy worker dispatch.
import './daemonControl';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { join } from 'node:path';

import type { DaemonRunningInspection } from '@/daemon/controlClient';
import type { RestartDaemonAndWaitFailure } from '@/daemon/restartDaemonAndWait';
import type { DaemonLocallyPersistedState } from '@/persistence';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { writeTextFile } from '@/testkit/fs/fileHelpers';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleText, captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { waitForDaemonRunningWithinBudget } from '@/daemon/waitForDaemonRunningWithinBudget';
import { AuthTokenProvenanceSchema } from '@happier-dev/protocol/auth/authToken';
import { configuration, reloadConfiguration } from '@/configuration';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import { handleDaemonCliCommand } from './daemon';

const { inspectDaemonRunningStateMock, getLatestDaemonLogMock, restartDaemonAndWaitMock } = vi.hoisted(() => ({
  inspectDaemonRunningStateMock: vi.fn<() => Promise<DaemonRunningInspection>>(async () => ({ status: 'not-running' })),
  getLatestDaemonLogMock: vi.fn(async () => null as null | { path: string }),
  restartDaemonAndWaitMock: vi.fn<() => Promise<boolean | RestartDaemonAndWaitFailure>>(async () => true),
}));

async function runDaemonStartAndCapture(expectedExitCode: number): Promise<string> {
  const output = captureConsoleText();

  try {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit:${code ?? ''}`);
    });

    try {
      reloadConfiguration();
      await handleDaemonCliCommand({ args: ['daemon', 'start'], rawArgv: [], terminalRuntime: null });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const expectedToken = `exit:${expectedExitCode}`;
      if (msg.includes(expectedToken)) {
        // ok
      } else {
        const vitestExitMatch = msg.match(/process\.exit unexpectedly called with "(\d+)"/u);
        if (vitestExitMatch && vitestExitMatch[1] === String(expectedExitCode)) {
          // ok (Vitest intercepted process.exit before our spy)
        } else {
          throw err;
        }
      }
    } finally {
      exitSpy.mockRestore();
    }

    return output.text();
  } finally {
    output.restore();
  }
}

function buildJwtWithSub(sub: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  // This output-only fixture exercises the real stored-credential reader, not
  // server signature verification. An Account bearer is intentionally retired;
  // the CLI stores a terminal credential after interactive enrollment.
  const provenance = AuthTokenProvenanceSchema.parse({
    v: 1,
    kind: 'terminal',
    authority: 'account_automation',
  });
  const payload = Buffer.from(JSON.stringify({ sub, provenance })).toString('base64url');
  return `${header}.${payload}.x`;
}

function publishReadyDaemonAfterLaunch() {
  inspectDaemonRunningStateMock.mockResolvedValueOnce({ status: 'not-running' }).mockResolvedValue({
    status: 'running',
    state: { pid: 12345, httpPort: 43111, startedAt: Date.now(), startedWithCliVersion: '0.0.0-test' },
    machineControlReady: true,
  });
}

const { spawnDetachedDaemonStartSyncMock } = vi.hoisted(() => ({
  spawnDetachedDaemonStartSyncMock: vi.fn(async (): Promise<{ pid?: number; exitCode?: number; unref: () => void }> => ({ unref: () => {} })),
}));

vi.mock('@/daemon/runtime/spawnDetachedDaemonStartSync', () => ({
  spawnDetachedDaemonStartSync: () => spawnDetachedDaemonStartSyncMock(),
}));

vi.mock('@/daemon/controlClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/daemon/controlClient')>();
  return {
    ...actual,
    inspectDaemonRunningStateAndCleanupStaleState: () => inspectDaemonRunningStateMock(),
  };
});

// What is installed on this computer. The checkout's own native build must not decide the case.
vi.mock('@/packagedRuntime/installables/optionalRuntimes', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/packagedRuntime/installables/optionalRuntimes')>(),
  resolveInstalledOptionalRuntime: async () => null,
}));

vi.mock('@/ui/logger', () => ({
  getLatestDaemonLog: () => getLatestDaemonLogMock(),
}));

vi.mock('@/daemon/restartDaemonAndWait', () => ({
  restartDaemonAndWait: () => restartDaemonAndWaitMock(),
}));

describe('happier daemon start output', () => {
  beforeEach(() => {
    inspectDaemonRunningStateMock.mockReset();
    inspectDaemonRunningStateMock.mockResolvedValue({ status: 'not-running' });
    getLatestDaemonLogMock.mockReset();
    getLatestDaemonLogMock.mockResolvedValue(null);
    restartDaemonAndWaitMock.mockReset();
    restartDaemonAndWaitMock.mockResolvedValue(true);
    spawnDetachedDaemonStartSyncMock.mockReset();
    spawnDetachedDaemonStartSyncMock.mockResolvedValue({ unref: () => {} });
  });

  afterEach(() => {
    vi.useRealTimers();
    reloadConfiguration();
  });

  it('honors HAPPIER_DAEMON_START_WAIT_TIMEOUT_MS to bound polling (fail-closed)', async () => {
    vi.useFakeTimers();

    const isRunning = vi.fn(async () => false);
    const startedPromise = waitForDaemonRunningWithinBudget({
      isRunning,
      timeoutMs: 1,
      pollMs: 1,
    });

    await Promise.resolve();
    await vi.runAllTimersAsync();

    expect(await startedPromise).toBe(false);
    expect(isRunning).toHaveBeenCalledTimes(2);

    vi.useRealTimers();
  }, 20_000);

  it('prints server url, active server id, and account subject', async () => {
    // Defensive: other test files may enable fake timers and forget to restore them.
    // This command uses real setTimeout polling when the daemon isn't immediately detected.
    vi.useRealTimers();

    const envScope = createEnvKeyScope([
      'HAPPIER_HOME_DIR',
      'HAPPIER_SERVER_URL',
      'HAPPIER_WEBAPP_URL',
      'HAPPIER_ACTIVE_SERVER_ID',
      'HAPPIER_DAEMON_START_WAIT_TIMEOUT_MS',
    ]);
    const tmp = await createTempDir('happier-daemon-start-');

    try {
      envScope.patch({
        HAPPIER_HOME_DIR: tmp,
        HAPPIER_SERVER_URL: 'http://localhost:4321',
        HAPPIER_WEBAPP_URL: 'http://localhost:9999',
        HAPPIER_ACTIVE_SERVER_ID: 'env_test',
        HAPPIER_DAEMON_START_WAIT_TIMEOUT_MS: '1',
      });

      const credDir = join(tmp, 'servers', 'env_test');
      await writeTextFile(
        join(credDir, 'access.key'),
        JSON.stringify(
          {
            token: buildJwtWithSub('account-123'),
          },
          null,
          2,
        ),
      );

      publishReadyDaemonAfterLaunch();
      const stdout = await runDaemonStartAndCapture(0);

      expect(stdout).toContain('- [..] Starting daemon');
      expect(stdout).toContain('- [✓] Started daemon');
      expect(stdout).toContain('Home: http://localhost:4321');
      expect(stdout).toContain('Account: account-123');
    } finally {
      envScope.restore();
      await removeTempDir(tmp);
    }
  }, 60_000);

  it('prints structured JSON for daemon start --json on success', async () => {
    vi.useRealTimers();

    const envScope = createEnvKeyScope([
      'HAPPIER_HOME_DIR',
      'HAPPIER_SERVER_URL',
      'HAPPIER_WEBAPP_URL',
      'HAPPIER_ACTIVE_SERVER_ID',
      'HAPPIER_DAEMON_START_WAIT_TIMEOUT_MS',
    ]);
    const tmp = await createTempDir('happier-daemon-start-json-');

    try {
      envScope.patch({
        HAPPIER_HOME_DIR: tmp,
        HAPPIER_SERVER_URL: 'http://localhost:4321',
        HAPPIER_WEBAPP_URL: 'http://localhost:9999',
        HAPPIER_ACTIVE_SERVER_ID: 'env_test',
        HAPPIER_DAEMON_START_WAIT_TIMEOUT_MS: '1',
      });

      const credDir = join(tmp, 'servers', 'env_test');
      await writeTextFile(
        join(credDir, 'access.key'),
        JSON.stringify(
          {
            encryption: { publicKey: Buffer.from('a').toString('base64'), machineKey: Buffer.from('b').toString('base64') },
            token: buildJwtWithSub('account-123'),
          },
          null,
          2,
        ),
      );

      const output = captureStdoutJsonOutput<{
        ok: boolean;
        status: string;
        relay: string;
        relayId: string;
        account?: string;
      }>();
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code) => {
        throw new Error(`exit:${code ?? ''}`);
      });
      try {
        reloadConfiguration();
        publishReadyDaemonAfterLaunch();
        await expect(handleDaemonCliCommand({
          args: ['daemon', 'start', '--json'],
          rawArgv: [],
          terminalRuntime: null,
        })).rejects.toThrow(/exit:0/);

        expect(output.json()).toEqual(expect.objectContaining({
          ok: true,
          status: 'started',
          relay: 'http://localhost:4321',
          relayId: 'env_test',
          account: 'account-123',
        }));
      } finally {
        exitSpy.mockRestore();
        output.restore();
      }
    } finally {
      envScope.restore();
      await removeTempDir(tmp);
    }
  }, 60_000);

  it('marks the start step failed when the daemon cannot be spawned', async () => {
    vi.useRealTimers();
    spawnDetachedDaemonStartSyncMock.mockRejectedValueOnce(new Error('spawn EACCES'));
    const output = captureConsoleText();
    try {
      reloadConfiguration();
      await expect(handleDaemonCliCommand({ args: ['daemon', 'start'], rawArgv: [], terminalRuntime: null }))
        .rejects.toThrow('spawn EACCES');
      expect(output.text()).toContain('- [x] Starting daemon');
    } finally {
      output.restore();
    }
  }, 60_000);

  it('prints the daemon log path when startup does not succeed', async () => {
    vi.useRealTimers();
    getLatestDaemonLogMock.mockResolvedValue({ path: '/tmp/happier-daemon.log' });

    const envScope = createEnvKeyScope(['HAPPIER_DAEMON_START_WAIT_TIMEOUT_MS']);
    try {
      envScope.patch({ HAPPIER_DAEMON_START_WAIT_TIMEOUT_MS: '1' });

      const stdout = await runDaemonStartAndCapture(1);

      expect(stdout).toContain('Failed to start daemon');
      expect(stdout).toContain('/tmp/happier-daemon.log');
    } finally {
      envScope.restore();
    }
  }, 60_000);

  it.each([
    { route: 'only over Iroh', endpoints: [{ kind: 'iroh', endpointId: 'c'.repeat(64) }], reason: 'native_unavailable' },
    { route: 'over HTTPS too', endpoints: [{ kind: 'iroh', endpointId: 'c'.repeat(64) }, { kind: 'https', url: 'https://home.example' }], reason: 'not_authenticated' },
  ] as const)('says why the first start failed when Iroh is not installed and the Home is reached $route', async ({ endpoints, reason }) => {
    vi.useRealTimers();
    const tmp = await createTempDir('happier-daemon-start-iroh-');
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_ACTIVE_SERVER_ID']);
    const output = captureConsoleText();
    const json = captureStdoutJsonOutput<Record<string, unknown>>();
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`exit:${code ?? ''}`); });
    try {
      env.patch({ HAPPIER_HOME_DIR: tmp, HAPPIER_SERVER_URL: 'https://home.example', HAPPIER_LOCAL_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: 'https://home.example', HAPPIER_ACTIVE_SERVER_ID: 'first-home' });
      reloadConfiguration();
      await seedTestServerProfile({ id: 'first-home', homeId: 'srv_first', serverUrl: 'https://home.example', endpoints: [...endpoints] });
      spawnDetachedDaemonStartSyncMock.mockResolvedValue({ pid: 12345, exitCode: 1, unref: () => {} });
      await expect(handleDaemonCliCommand({ args: ['daemon', 'start'], rawArgv: [], terminalRuntime: null })).rejects.toThrow('exit:1');
      expect(output.text()).toContain('Failed to start daemon');
      expect(output.text().includes('Iroh component isn’t installed')).toBe(reason === 'native_unavailable');
      json.chunks.length = 0;
      await expect(handleDaemonCliCommand({ args: ['daemon', 'start', '--json'], rawArgv: [], terminalRuntime: null })).rejects.toThrow('exit:1');
      expect(json.json()).toMatchObject({ ok: false, error: 'start_failed' });
      expect(json.json().reason).toBe(reason);
    } finally {
      exitSpy.mockRestore();
      json.restore();
      output.restore();
      env.restore();
      await removeTempDir(tmp);
    }
  }, 60_000);

  it('says the sign-in ended when the start process ended and the Home refuses the saved sign-in', async () => {
    vi.useRealTimers();
    const tmp = await createTempDir('happier-daemon-start-refused-');
    const home = createServer((_request, response) => {
      response.writeHead(401, { 'content-type': 'application/json' }).end('{"error":"unauthorized"}');
    });
    await new Promise<void>(resolve => home.listen(0, '127.0.0.1', resolve));
    const address = home.address();
    if (!address || typeof address === 'string') throw new Error('no port');
    const url = `http://127.0.0.1:${address.port}`;
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_ACTIVE_SERVER_ID']);
    const output = captureConsoleText();
    const json = captureStdoutJsonOutput<Record<string, unknown>>();
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`exit:${code ?? ''}`); });
    try {
      env.patch({ HAPPIER_HOME_DIR: tmp, HAPPIER_SERVER_URL: url, HAPPIER_LOCAL_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: url, HAPPIER_ACTIVE_SERVER_ID: 'refusing-home' });
      reloadConfiguration();
      await writeTextFile(join(tmp, 'servers', 'refusing-home', 'access.key'), JSON.stringify({
        token: buildJwtWithSub('refused-account'), secret: Buffer.alloc(32, 7).toString('base64'),
      }));
      spawnDetachedDaemonStartSyncMock.mockResolvedValue({ pid: 12345, exitCode: 1, unref: () => {} });
      await expect(handleDaemonCliCommand({ args: ['daemon', 'start'], rawArgv: [], terminalRuntime: null })).rejects.toThrow('exit:1');
      expect(output.text()).toContain('happier auth login --force');
      json.chunks.length = 0;
      await expect(handleDaemonCliCommand({ args: ['daemon', 'start', '--json'], rawArgv: [], terminalRuntime: null })).rejects.toThrow('exit:1');
      expect(json.json()).toMatchObject({ ok: false, error: 'start_failed', reason: 'not_authenticated' });
    } finally {
      exitSpy.mockRestore();
      json.restore();
      output.restore();
      env.restore();
      await new Promise(resolve => home.close(resolve));
      await removeTempDir(tmp);
    }
  }, 60_000);

  it('reports starting instead of failed when the daemon is still within startup grace after the wait budget', async () => {
    vi.useRealTimers();
    const startingState = {
      pid: 12345,
      httpPort: 43111,
      controlToken: 'daemon-token',
      startedAt: Date.now(),
      startedWithCliVersion: '0.0.0-test',
    } satisfies DaemonLocallyPersistedState;
    inspectDaemonRunningStateMock
      .mockResolvedValueOnce({ status: 'not-running' })
      .mockResolvedValue({ status: 'starting', state: startingState });
    getLatestDaemonLogMock.mockResolvedValue({ path: '/tmp/happier-daemon.log' });

    const envScope = createEnvKeyScope(['HAPPIER_DAEMON_START_WAIT_TIMEOUT_MS']);
    try {
      envScope.patch({ HAPPIER_DAEMON_START_WAIT_TIMEOUT_MS: '1' });

      const stdout = await runDaemonStartAndCapture(0);

      expect(stdout).toContain('Daemon is still starting in the background');
      expect(stdout).toContain('Home:');
      expect(stdout).toContain('/tmp/happier-daemon.log');
    } finally {
      envScope.restore();
    }
  }, 60_000);

  it.each([
    { homeRoute: { carrier: null, certificateReason: 'rejected' } as const, text: 'The Home gateway refused the configured client certificate.' },
    { homeRoute: { carrier: null, certificateReason: 'expired' } as const, text: 'outside its validity period' },
  ])('ends the wait and names the repair once the daemon waits for its Home: $homeRoute.certificateReason', async ({ homeRoute, text }) => {
    vi.useRealTimers();
    inspectDaemonRunningStateMock
      .mockResolvedValueOnce({ status: 'not-running' })
      .mockResolvedValue({ status: 'starting', state: {
        pid: 12345, httpPort: 0, startedAt: Date.now(), startedWithCliVersion: '0.0.0-test', homeRoute,
      } });
    const envScope = createEnvKeyScope(['HAPPIER_DAEMON_START_WAIT_TIMEOUT_MS', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL']);
    try {
      // The default checkpoint is a minute; the published reason ends the wait long before it.
      envScope.patch({ HAPPIER_DAEMON_START_WAIT_TIMEOUT_MS: undefined, HAPPIER_ACTIVE_SERVER_ID: 'cert_home',
        HAPPIER_SERVER_URL: 'https://home.example.test' });

      const output = await runDaemonStartAndCapture(0);

      expect(output).not.toContain('Daemon is still starting in the background');
      expect(output).toContain(text);
      expect(output).toContain('happier server set --server-id cert_home --client-certificate <pem> --client-key <pem>');
    } finally {
      envScope.restore();
    }
  }, 10_000);

  it('fails with the recovery step when the start process exited on a PID-only lock of another program', async () => {
    vi.useRealTimers();
    const homeDir = await createTempDir('happier-daemon-start-pid-only-lock-');
    const envScope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_DAEMON_START_WAIT_TIMEOUT_MS']);
    try {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_DAEMON_START_WAIT_TIMEOUT_MS: '1' });
      reloadConfiguration();
      // 0.2 wrote only the PID; after an unclean exit this live test process can own that number.
      await writeTextFile(configuration.daemonLockFile, String(process.pid));
      inspectDaemonRunningStateMock
        .mockResolvedValueOnce({ status: 'not-running' })
        .mockResolvedValue({ status: 'starting', pid: process.pid });
      spawnDetachedDaemonStartSyncMock.mockResolvedValue({ pid: 4242, exitCode: 1, unref: () => {} });

      const output = await runDaemonStartAndCapture(1);

      expect(output).not.toContain('Daemon is still starting in the background');
      expect(output).toContain(configuration.daemonLockFile);
      expect(output).toContain(`process ${process.pid}`);
    } finally {
      envScope.restore();
      await removeTempDir(homeDir);
    }
  }, 60_000);

  it('prints structured JSON for daemon start --json when startup is still in progress after the wait budget', async () => {
    vi.useRealTimers();
    const startingState = {
      pid: 12345,
      httpPort: 43111,
      controlToken: 'daemon-token',
      startedAt: Date.now(),
      startedWithCliVersion: '0.0.0-test',
    } satisfies DaemonLocallyPersistedState;
    inspectDaemonRunningStateMock
      .mockResolvedValueOnce({ status: 'not-running' })
      .mockResolvedValue({ status: 'starting', state: startingState });
    getLatestDaemonLogMock.mockResolvedValue({ path: '/tmp/happier-daemon.log' });

    const envScope = createEnvKeyScope([
      'HAPPIER_HOME_DIR',
      'HAPPIER_SERVER_URL',
      'HAPPIER_WEBAPP_URL',
      'HAPPIER_ACTIVE_SERVER_ID',
      'HAPPIER_DAEMON_START_WAIT_TIMEOUT_MS',
    ]);
    const tmp = await createTempDir('happier-daemon-starting-json-');

    try {
      envScope.patch({
        HAPPIER_HOME_DIR: tmp,
        HAPPIER_SERVER_URL: 'http://localhost:4321',
        HAPPIER_WEBAPP_URL: 'http://localhost:9999',
        HAPPIER_ACTIVE_SERVER_ID: 'env_test',
        HAPPIER_DAEMON_START_WAIT_TIMEOUT_MS: '1',
      });

      const output = captureStdoutJsonOutput<{
        ok: boolean;
        status: string;
        relay: string;
        relayId: string;
        latestDaemonLogPath?: string;
      }>();
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code) => {
        throw new Error(`exit:${code ?? ''}`);
      });
      try {
        reloadConfiguration();
        await expect(handleDaemonCliCommand({
          args: ['daemon', 'start', '--json'],
          rawArgv: [],
          terminalRuntime: null,
        })).rejects.toThrow(/exit:0/);

        expect(output.json()).toEqual(expect.objectContaining({
          ok: true,
          status: 'starting',
          relay: 'http://localhost:4321',
          relayId: 'env_test',
          latestDaemonLogPath: '/tmp/happier-daemon.log',
        }));
      } finally {
        exitSpy.mockRestore();
        output.restore();
      }
    } finally {
      envScope.restore();
      await removeTempDir(tmp);
    }
  }, 60_000);

  it.each([
    ['stop', 'running', 'status', 'saved'],
    ['start', 'starting', 'status', 'saved'],
    ['start', 'not-running', 'start', 'saved'],
    ['start', 'not-running', 'start', 'url'],
  ] as const)('points terminal and JSON recovery at the selected Home after %s (%s, %s, %s)', async (failedPhase, daemonStatusAfterFailure, command, selection) => {
    const tmp = await createTempDir('happier-daemon-restart-home-');
    const env = createEnvKeyScope([
      'HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_WEBAPP_URL',
      'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_DAEMON_STARTUP_SOURCE', 'HAPPIER_CLI_INVOKER_NAME',
      'HAPPIER_PUBLIC_SERVER_URL',
    ]);
    const defaultHome = {
      HAPPIER_HOME_DIR: tmp,
      HAPPIER_SERVER_URL: 'https://default-home.example',
      HAPPIER_LOCAL_SERVER_URL: undefined,
      HAPPIER_PUBLIC_SERVER_URL: undefined,
      HAPPIER_WEBAPP_URL: 'https://default-home.example',
      HAPPIER_ACTIVE_SERVER_ID: 'default-home',
      HAPPIER_DAEMON_STARTUP_SOURCE: 'background-service',
      HAPPIER_CLI_INVOKER_NAME: 'happier',
    };
    const serverUrl = 'https://selected-home.example';
    const localServerUrl = 'http://localhost:20435';
    const webappUrl = 'https://selected-app.example';
    try {
      env.patch(defaultHome);
      reloadConfiguration();
      await seedTestServerProfile({ id: 'selected-home', homeId: 'srv_selected', serverUrl, localServerUrl, webappUrl });
      const { dispatchCli } = await import('@/cli/dispatch');
      const selector = selection === 'saved' ? ['--server', 'selected-home']
        : ['--server-url', serverUrl, '--local-server-url', localServerUrl, '--webapp-url', webappUrl];
      const recoveryCommand = ['happier', ...selector, 'daemon', command].join(' ');
      restartDaemonAndWaitMock.mockResolvedValue({ ok: false, failedPhase, daemonStatusAfterFailure });
      for (const json of [false, true]) {
        env.patch(defaultHome);
        reloadConfiguration();
        const consoleOutput = captureConsoleText();
        const output = json ? captureStdoutJsonOutput<unknown>() : null;
        const exit = vi.spyOn(process, 'exit').mockImplementation(code => { throw new Error(`exit:${code}`); });
        const args = [...selector, 'daemon', 'restart', ...(json ? ['--json'] : [])];
        try {
          await expect(dispatchCli({ args, rawArgv: args, terminalRuntime: null })).rejects.toThrow('exit:1');
          if (output) expect(output.json()).toMatchObject({ ok: false, relay: serverUrl, recoveryCommand });
          else expect(consoleOutput.text()).toContain(recoveryCommand);
        } finally {
          exit.mockRestore();
          output?.restore();
          consoleOutput.restore();
        }
      }
    } finally {
      env.restore();
      await removeTempDir(tmp);
    }
  }, 60_000);

  it('prints structured JSON for daemon restart --json when restart fails', async () => {
    vi.useRealTimers();
    restartDaemonAndWaitMock.mockResolvedValue(false);
    getLatestDaemonLogMock.mockResolvedValue({ path: '/tmp/happier-daemon.log' });

    const envScope = createEnvKeyScope([
      'HAPPIER_SERVER_URL',
      'HAPPIER_WEBAPP_URL',
      'HAPPIER_ACTIVE_SERVER_ID',
      'HAPPIER_DAEMON_STARTUP_SOURCE',
    ]);

    try {
      envScope.patch({
        HAPPIER_SERVER_URL: 'http://localhost:4321',
        HAPPIER_WEBAPP_URL: 'http://localhost:9999',
        HAPPIER_ACTIVE_SERVER_ID: 'env_test',
        HAPPIER_DAEMON_STARTUP_SOURCE: 'background-service',
      });

      // `captureConsoleText` also spies `process.stdout.write`, so it has to be
      // installed BEFORE the stdout JSON capture: the last spy installed owns the
      // stream. Installed the other way round it swallowed the JSON envelope this
      // test reads, and `output.json()` saw an empty stdout.
      const consoleOutput = captureConsoleText();
      const output = captureStdoutJsonOutput<{
        ok: boolean;
        error: string;
        message: string;
        relay: string;
        relayId: string;
        latestDaemonLogPath?: string;
      }>();
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code) => {
        throw new Error(`exit:${code ?? ''}`);
      });
      try {
        reloadConfiguration();
        await expect(handleDaemonCliCommand({
          args: ['daemon', 'restart', '--json'],
          rawArgv: [],
          terminalRuntime: null,
        })).rejects.toThrow(/exit:1/);

        expect(output.json()).toEqual({
          ok: false,
          error: 'restart_failed',
          message: 'Failed to restart daemon',
          relay: 'http://localhost:4321',
          relayId: 'env_test',
          latestDaemonLogPath: '/tmp/happier-daemon.log',
        });
        expect(consoleOutput.text()).toBe('');
      } finally {
        exitSpy.mockRestore();
        output.restore();
        consoleOutput.restore();
      }
    } finally {
      envScope.restore();
    }
  }, 60_000);
});
