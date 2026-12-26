import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

import { isPidPresent } from '@happier-dev/cli-common/process';
import { SessionSpawnNewResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { configuration } from '@/configuration';
import { projectSessionSpawnFailure } from '@/session/creation/projectSessionSpawnFailure';
import {
  formatSessionRunnerFailureCause,
  projectSpawnSessionControlErrorResponse,
  SpawnSessionControlErrorResponseSchema,
} from '@/session/shared/spawnSessionContract';
import { withTempDir } from '@/testkit/fs/tempDir';

import { createDaemonSessionHost } from './daemonSessionHost';

// Model a daemon outside the worker's finite jobs slice. The launch composer stays real.
vi.mock('node:fs/promises', async (importOriginal) => {
  const filesystem = await importOriginal<typeof import('node:fs/promises')>();
  return { ...filesystem, readFile: (...args: Parameters<typeof filesystem.readFile>) =>
    args[0] === '/proc/self/cgroup' ? Promise.resolve('0::/\n') : filesystem.readFile(...args) };
});

it('retains a host exit cause through the public Session spawn failure instead of losing it before readiness', async () => {
  await withTempDir('happier-host-launch-failure-', async directory => {
    const entrypoint = join(directory, 'failed-host.mjs');
    const failureCause = { code: 'EACCES', phase: 'client_start' as const, failureReason: 'permission_denied' as const };
    // Genuine process boundary: the host executable refuses startup before publishing its ready line.
    await writeFile(entrypoint, `process.stderr.write(${JSON.stringify(formatSessionRunnerFailureCause(failureCause) + '\n')}); process.exitCode = 1;\n`);
    const host = createDaemonSessionHost({
      directory,
      processEnv: { ...process.env, PATH: directory, HAPPIER_MANAGED_NODE_BIN: process.execPath },
      runnerLaunchOptions: {
        runtimeDecision: { runtime: 'node', argvPrefix: [entrypoint] },
        environment: { ...process.env, HAPPIER_MANAGED_NODE_BIN: process.execPath },
      },
      logDebug: () => {},
    });
    const add = (trackingKey: string) => host.addSession({ trackingKey,
      argv: ['codex', '--started-by', 'daemon', '--existing-session', 'reserved-session'], env: {}, cwd: directory });
    const [added, joining] = await Promise.all([add('failed-host-session'), add('joining-failed-host')]);
    expect(joining).toEqual(added);
    expect(added.status).toBe('failed');
    if (added.status !== 'failed' || added.result.type !== 'error') throw new Error('Expected host startup failure');
    const response = SpawnSessionControlErrorResponseSchema.parse(projectSpawnSessionControlErrorResponse(added.result));
    const result = SessionSpawnNewResultV1Schema.parse(projectSessionSpawnFailure({
      errorCode: response.errorCode!, errorMessage: response.error, errorDetail: response.errorDetail,
    }));
    expect(result).toMatchObject({ type: 'error', code: 'spawn_failed', launchError: {
      code: 'CHILD_EXITED_BEFORE_WEBHOOK', childExit: { code: 1, signal: null }, failureCause,
    } });
  });
});

const shutdownLaunches = process.platform === 'linux' ? ['direct', 'scoped'] as const : ['direct'] as const;

it.each(shutdownLaunches)('retires the %s pre-READY host and releases warmth and both waiting Adds', async launch => {
  await withTempDir('happier-host-shutdown-', async directory => {
    const entrypoint = join(directory, 'unready-host.mjs');
    const hostPidFile = join(directory, 'host-pid');
    // Keep the genuine host alive without ever printing READY. Publish its PID from
    // inside the host so the scoped case cannot pass by killing the wrapper early.
    await writeFile(entrypoint, [
      "import { writeFileSync } from 'node:fs';",
      `writeFileSync(${JSON.stringify(hostPidFile)}, String(process.pid) + '\\n');`,
      'setInterval(() => {}, 60_000);',
    ].join('\n'));
    if (launch === 'scoped') {
      // Substitute the systemd user manager, then exec the real native scope-exec
      // wrapper the launch composer selects. The wrapper and target are real processes.
      await mkdir(configuration.activeServerDir, { recursive: true });
      await writeFile(join(directory, 'systemctl'),
        '#!/bin/sh\nprintf "ControlGroup=/fixture\\nVersion=257\\n"\n', { mode: 0o700 });
      await writeFile(join(directory, 'systemd-run'), [
        '#!/bin/sh',
        'if [ "$1" = "--help" ]; then printf "%s\\n" --expand-environment=; exit 0; fi',
        'while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do shift; done',
        'shift',
        'exec "$@"',
      ].join('\n'), { mode: 0o700 });
    }
    const launched = Promise.withResolvers<number>();
    const launchDiagnostics: string[] = [];
    let launchedPid: number | undefined;
    const host = createDaemonSessionHost({
      directory,
      processEnv: { ...process.env, PATH: directory, HAPPIER_MANAGED_NODE_BIN: process.execPath },
      runnerLaunchOptions: {
        runtimeDecision: { runtime: 'node', argvPrefix: [entrypoint] },
        environment: { ...process.env, HAPPIER_MANAGED_NODE_BIN: process.execPath },
      },
      logDebug: (message, payload) => {
        launchDiagnostics.push(message);
        if (message === '[DAEMON RUN] Spawn process phase' && payload && typeof payload === 'object'
          && 'pid' in payload && typeof payload.pid === 'number') {
          launchedPid = payload.pid;
          launched.resolve(payload.pid);
        }
      },
    });
    const add = (trackingKey: string) => host.addSession({ trackingKey, argv: ['codex'], env: {}, cwd: directory });
    const warming = host.setIdleWarmth(true);
    let hostPid: number | undefined;
    let adds: ReturnType<typeof add>[] = [];
    let stopping: Promise<void> | undefined;
    try {
      const pid = await Promise.race([
        launched.promise,
        warming.then(() => {
          throw new Error(`The ${launch} fixture stopped warming before reporting a PID (${launchDiagnostics.join(', ') || 'no launch diagnostics'})`);
        }),
      ]);
      const startedHostPid = await vi.waitFor(async () => {
        const reported = await readFile(hostPidFile, 'utf8');
        expect(reported).toMatch(/^\d+\n$/);
        return Number(reported);
      }, { timeout: 5_000 });
      hostPid = startedHostPid;
      expect(isPidPresent(pid)).toBe(true);
      expect(isPidPresent(startedHostPid)).toBe(true);
      if (launch === 'scoped') expect(startedHostPid).not.toBe(pid);
      else expect(startedHostPid).toBe(pid);

      adds = [add('shutdown-first'), add('shutdown-joining')];
      let shutdownSettled = false;
      const markSettled = () => { shutdownSettled = true; };
      stopping = host.stopIdleHost();
      void stopping.then(markSettled, markSettled);
      await vi.waitFor(() => expect(shutdownSettled).toBe(true));
      await stopping;
      await vi.waitFor(() => {
        expect(isPidPresent(pid)).toBe(false);
        expect(isPidPresent(startedHostPid)).toBe(false);
      });
      const [first, second] = await Promise.all(adds);
      expect(first).toMatchObject({ status: 'failed', result: { errorCode: 'CHILD_EXITED_BEFORE_WEBHOOK' } });
      expect(second).toEqual(first);
      await warming;
      expect(host.isRunning?.()).toBe(false);
    } finally {
      // RED cleanup addresses only the detached fixture launch. If the wrapper
      // already died, its inherited group still contains the fixture target.
      try {
        if (launchedPid !== undefined) {
          if (launch === 'scoped' && (isPidPresent(launchedPid) || (hostPid !== undefined && isPidPresent(hostPid)))) {
            process.kill(-launchedPid, 'SIGKILL');
          } else if (isPidPresent(launchedPid)) {
            process.kill(launchedPid, 'SIGKILL');
          }
        }
      } catch (error) {
        if (!(error instanceof Error) || !('code' in error) || error.code !== 'ESRCH') throw error;
      }
      await Promise.allSettled([warming, stopping, ...adds]);
    }
  });
});
