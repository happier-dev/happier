import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';

import { configuration } from '@/configuration';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { spawnInlineNodeTestProcess } from '@/testkit/process/spawn';

const { launchDaemon } = vi.hoisted(() => ({ launchDaemon: vi.fn() }));
// Only the operating system is replaced: the launch of the new daemon process, and this process's own cgroup.
vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  return {
    ...actual,
    spawn: (...args: Parameters<typeof actual.spawn>) =>
      args[1]?.includes('start-sync') ? launchDaemon() : actual.spawn(...args),
  };
});
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readFile: (...args: Parameters<typeof actual.readFile>) =>
      args[0] === '/proc/self/cgroup' ? Promise.resolve('0::/fixture.scope\n') : actual.readFile(...args),
  };
});

let handleDaemonCliCommand: typeof import('./daemon')['handleDaemonCliCommand'];
beforeAll(async () => { ({ handleDaemonCliCommand } = await import('./daemon')); }, 300_000);
afterEach(() => { launchDaemon.mockReset(); });

async function restartAsJson(...flags: string[]) {
  const exit = vi.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`exit ${code}`); });
  const output = captureStdoutJsonOutput();
  try {
    const args = ['daemon', 'restart', '--json', ...flags];
    await expect(handleDaemonCliCommand({ args, rawArgv: args, terminalRuntime: null })).rejects.toThrow('exit 1');
    return output.json();
  } finally {
    output.restore();
    exit.mockRestore();
  }
}

const isolatedEnvironment = {
  HAPPIER_SERVER_URL: 'http://127.0.0.1:1',
  HAPPIER_DAEMON_STARTUP_SOURCE: undefined,
  HAPPIER_DAEMON_SERVICE_TARGET_MODE: undefined,
  HAPPIER_DAEMON_TAKEOVER: undefined,
  HAPPIER_STACK_RUNTIME_STATE_PATH: undefined,
  HAPPIER_CLI_SUBPROCESS_ENTRYPOINT: undefined,
  HAPPIER_CLI_SUBPROCESS_PREFER_TSX: '1',
};

it('names the Session that blocks a restart and starts no second daemon', async () => {
  await withConfiguredDaemonTestHome({ prefix: 'daemon-restart-blocked-', env: isolatedEnvironment }, async () => {
    const incompleteSession = {
      sessionId: 'remaining-session', result: { status: 'incomplete', reason: 'runner_exit_timeout' },
    };
    const controlToken = 'test-control';
    const daemon = spawnInlineNodeTestProcess(`
      const server = require('node:http').createServer((req, res) => {
        req.resume();
        res.end(JSON.stringify(req.url === '/stop'
          ? { status: 'session_cleanup_incomplete', sessionResults: [${JSON.stringify(incompleteSession)}] }
          : { status: 'ok' }));
      });
      server.listen(0, '127.0.0.1', () => process.send(server.address().port));
    `, { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    const exited = once(daemon, 'exit');
    try {
      const [httpPort] = await once(daemon, 'message');
      await mkdir(dirname(configuration.daemonStateFile), { recursive: true });
      await writeFile(configuration.daemonLockFile, String(daemon.pid));
      await writeFile(configuration.daemonStateFile, JSON.stringify({
        pid: daemon.pid, httpPort, controlToken, startupSource: 'manual',
        startedAt: Date.now(), startedWithCliVersion: '0.0.0-old',
      }));

      expect(await restartAsJson('--kill-sessions', '--takeover')).toMatchObject({
        ok: false, error: 'restart_failed', failedPhase: 'stop', daemonStatus: 'running',
        stopError: {
          error: 'daemon_stop_incomplete', reason: 'session_cleanup_incomplete', incompleteSessions: [incompleteSession],
        },
      });
      expect(launchDaemon).not.toHaveBeenCalled();
    } finally {
      daemon.kill();
      await exited;
    }
  });
}, 60_000);

it('reports why the new daemon could not be launched and how to start it', async () => {
  await withConfiguredDaemonTestHome({ prefix: 'daemon-restart-launch-', env: isolatedEnvironment }, async () => {
    launchDaemon.mockImplementation(() => { throw new Error('spawn EAGAIN'); });

    expect(await restartAsJson()).toMatchObject({
      ok: false, error: 'restart_failed', failedPhase: 'start', daemonStatus: 'not-running',
      launchError: 'spawn EAGAIN', recoveryCommand: expect.stringContaining('daemon start'),
    });
  });
}, 60_000);
