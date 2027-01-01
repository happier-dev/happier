import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { readProcessInstanceFingerprintSync } from '@happier-dev/cli-common/processInstance';
import { expect, it } from 'vitest';

import { configuration, reloadConfiguration } from '@/configuration';
import { spawnTestProcess } from '@/testkit/process/spawn';
import { stopDaemon } from './controlClientCore';
import { readProcessIdentityByPid } from './processIdentity';
import { withConfiguredDaemonTestHome, writeDaemonSettingsFixture } from './testkit/fakeDaemonLifecycle.testkit';

const acknowledgementMs = 1_000;

it.each([
  'blocked', 'graceful', 'identity-changed', 'caller-cancelled', 'session-cleanup', 'session-cleanup-incomplete', 'logout',
  ...(process.platform === 'win32' ? ['windows-profile'] as const : []),
] as const)(
  'handles the %s stop scenario for a published daemon',
  async (scenario) => {
    await withConfiguredDaemonTestHome({ prefix: 'stop-daemon-ack-', env: {
      HAPPIER_ACTIVE_SERVER_ID: 'cloud',
      HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID: 'cloud',
      HAPPIER_SERVER_URL: 'https://api.happier.dev',
      HAPPIER_DAEMON_HTTP_TIMEOUT: String(acknowledgementMs),
      HAPPIER_DAEMON_PING_TIMEOUT_MS: '300',
      HAPPIER_DAEMON_STOP_WAIT_FOR_DEATH_TIMEOUT_MS: undefined,
      ...(scenario === 'windows-profile' ? { HOME: undefined, USERPROFILE: undefined } : {}),
    } }, async ({ homeDir: fixtureDir }) => {
      if (scenario === 'windows-profile') {
        process.env.HOME = join(fixtureDir, 'other-home');
        process.env.USERPROFILE = fixtureDir;
        delete process.env.HAPPIER_HOME_DIR;
        reloadConfiguration();
      }
      const homeDir = configuration.happyHomeDir;
      if (scenario === 'windows-profile') await mkdir(homeDir, { recursive: true });
      await writeDaemonSettingsFixture(homeDir);
      const entrypoint = join(homeDir, 'package-dist', 'index.mjs');
      const stateFile = configuration.daemonStateFile;
      const lockFile = configuration.daemonLockFile;
      await mkdir(dirname(entrypoint), { recursive: true });
      await writeFile(entrypoint, `
        import { createServer } from 'node:http';
        import { unlinkSync } from 'node:fs';
        const server = createServer((request, response) => {
          if (request.headers['x-happier-daemon-token'] !== 'fixture-token') {
            response.writeHead(401).end();
            return;
          }
          if (request.url === '/ping') {
            response.end(JSON.stringify({ status: 'ok' }));
            return;
          }
          if (request.url !== '/stop') {
            response.writeHead(404).end();
            return;
          }
          request.resume();
          process.send('stop-requested');
          if (${scenario === 'identity-changed' || scenario === 'caller-cancelled'}) return;
          if (${scenario === 'session-cleanup-incomplete'}) {
            response.end(JSON.stringify({ status: 'session_cleanup_incomplete', sessionResults: [
              { sessionId: 'ended-session', result: { status: 'stopped' } },
              { sessionId: 'remaining-session', result: { status: 'incomplete', reason: 'runner_exit_timeout' } },
              { sessionId: 'ending-session', result: { status: 'requested' } },
            ] }));
            return;
          }
          setTimeout(() => {
            response.end(JSON.stringify({ status: 'stopping' }));
            setTimeout(() => {
              unlinkSync(${JSON.stringify(lockFile)});
              process.exit(0);
            }, ${acknowledgementMs + 200});
          }, ${scenario === 'session-cleanup' || scenario === 'logout' ? acknowledgementMs + 200 : 650});
        });
        server.listen(0, '127.0.0.1', () => process.send(server.address().port));
        if (${scenario === 'blocked'}) {
          process.on('SIGTERM', () => process.exit(0));
          process.once('message', () => {
            process.send('blocking');
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
          });
        }
      `);
      const child = spawnTestProcess(process.execPath, [entrypoint, 'daemon', 'start-sync'], {
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      });
      const exit = once(child, 'exit');
      const pid = child.pid!;
      try {
        const [port] = await once(child, 'message');
        expect(typeof port).toBe('number');
        const identity = await readProcessIdentityByPid(pid);
        expect(identity?.processStartTimeMs).toEqual(expect.any(Number));
        await mkdir(dirname(stateFile), { recursive: true });
        await writeFile(stateFile, JSON.stringify({
          pid, httpPort: port, startedAt: Date.now(), startedWithCliVersion: '0.0.0-test',
          controlToken: 'fixture-token', startedWithRuntimeEntrypoint: entrypoint,
        }));
        await writeFile(lockFile, JSON.stringify({
          t: 'happier_daemon_lock_v2', pid, ownerToken: '00000000-0000-4000-8000-000000000123',
          processStartedAtMs: identity!.processStartTimeMs! - (scenario === 'identity-changed' ? 60_000 : 0),
          processInstanceFingerprint: readProcessInstanceFingerprintSync(pid), createdAtMs: Date.now(),
        }));
        if (scenario === 'blocked') {
          const blocking = once(child, 'message');
          child.send('block');
          const [message] = await blocking;
          expect(message).toBe('blocking');
        }
        const requested = scenario === 'blocked' ? null : once(child, 'message').then(([message]) => message);
        const caller = new AbortController();
        // Make the baseline settle as a rejection and clean up its owned child.
        const stop = stopDaemon({
          stopSessions: scenario === 'session-cleanup' || scenario === 'session-cleanup-incomplete',
          logout: scenario === 'logout',
          signal: AbortSignal.any([caller.signal, AbortSignal.timeout(8_000)]),
        });
        if (scenario === 'caller-cancelled') {
          const reason = new Error('test caller cancelled');
          const cancelled = expect(stop).rejects.toBe(reason);
          expect(await requested).toBe('stop-requested');
          caller.abort(reason);
          await cancelled;
          expect(process.kill(pid, 0)).toBe(true);
        } else if (scenario === 'identity-changed') {
          await expect(stop).rejects.toMatchObject({ reason: 'process_identity_unverified', pid });
          expect(child.exitCode).toBeNull();
          expect(child.signalCode).toBeNull();
        } else if (scenario === 'session-cleanup-incomplete') {
          await expect(stop).rejects.toMatchObject({
            code: 'daemon_stop_incomplete',
            reason: 'session_cleanup_incomplete',
            pid,
            incompleteSessions: [{ sessionId: 'remaining-session', result: { status: 'incomplete', reason: 'runner_exit_timeout' } },
              { sessionId: 'ending-session', result: { status: 'requested' } }],
            message: expect.stringMatching(/remaining-session.*ending-session \(still stopping\)/),
          });
          expect(process.kill(pid, 0)).toBe(true);
        } else {
          const method = scenario === 'blocked' ? 'force' : 'graceful';
          await expect(stop).resolves.toEqual({ status: 'stopped', method });
          if (method === 'graceful') expect(await exit).toEqual([0, null]);
          else expect(await exit).toEqual([null, process.platform === 'win32' ? 'SIGTERM' : 'SIGKILL']);
        }
        if (requested) expect(await requested).toBe('stop-requested');
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        await exit;
      }
    });
  },
  20_000,
);
