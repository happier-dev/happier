import { describe, expect, it, vi } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { handleAuthLogout } from '@/cli/commands/auth/logout';
import { handleDaemonCliCommand } from '@/cli/commands/daemon';
import { readStoredCredentialsForServerId, writeStoredCredentialsForServerId } from '@/persistence';
import { createEnvKeyScope } from '@/testkit/env/envScope';

import {
    spawnSleepyDetachedProcess,
    withConfiguredDaemonTestHome,
    writeDaemonSettingsFixture,
    writeDaemonStateFixture,
} from './testkit/fakeDaemonLifecycle.testkit';
import {
  CANONICAL_DAEMON_STATE_BASENAME,
  resolveLegacyDaemonStateBasenames,
} from './ownership/daemonOwnershipPaths';
import { stopAllDaemonsBestEffort } from './multiDaemon';

describe('stopAllDaemonsBestEffort completion', { concurrent: false }, () => {
  it.each(['stop', 'stop-sessions', 'logout', 'logout-refused'] as const)(
    '%s waits for the published daemon or preserves sign-in on refusal',
    async (operation) => {
      await withConfiguredDaemonTestHome({
        prefix: 'happier-stop-completion-',
        env: {
          HAPPIER_DAEMON_HTTP_TIMEOUT: '100',
          HAPPIER_DAEMON_STOP_WAIT_FOR_DEATH_TIMEOUT_MS: undefined,
          HAPPIER_TOKEN: undefined,
          HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE: undefined,
        },
      }, async ({ homeDir }) => {
        const osHome = createEnvKeyScope(['HOME', 'USERPROFILE', 'HAPPIER_STACK_STORAGE_DIR']);
        osHome.patch({ HOME: homeDir, USERPROFILE: homeDir, HAPPIER_STACK_STORAGE_DIR: join(homeDir, 'stacks') });
        const daemon = spawnSleepyDetachedProcess();
        let drain: Promise<void> | undefined;
        let drained = false;
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
          const target = new URL(String(input));
          if (target.origin !== 'http://127.0.0.1:43210') throw new Error('Unexpected control target');
          if (target.pathname === '/ping') return Response.json({ status: 'ok' });
          if (target.pathname !== '/stop') throw new Error('Unexpected control operation');
          if (operation === 'logout-refused') return new Response(null, { status: 503 });
          if (operation === 'stop-sessions') {
            expect(JSON.parse(String(init?.body))).toEqual({ stopSessions: true });
            await delay(350, undefined, { signal: init?.signal ?? undefined });
            await daemon.kill();
            drained = true;
          } else {
            drain = delay(2_800).then(async () => {
              await daemon.kill();
              drained = true;
            });
          }
          return Response.json({ status: 'stopping' });
        });
        const exit = vi.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`exit:${code}`); });
        const log = vi.spyOn(console, 'log').mockImplementation(() => {});
        try {
          await writeDaemonSettingsFixture(homeDir);
          await writeDaemonStateFixture(homeDir, 'company', { pid: daemon.pid, httpPort: 43210, controlToken: 'test-token' });
          await writeStoredCredentialsForServerId('company', { token: 'local-sign-in', encryption: null });
          if (operation === 'logout-refused') {
            await expect(handleAuthLogout(['--all', '--yes'])).rejects.toMatchObject({
              code: 'daemon_stop_incomplete', reason: 'control_client_failure', pid: daemon.pid,
            });
            await expect(readStoredCredentialsForServerId('company')).resolves.toMatchObject({ token: 'local-sign-in' });
            expect(() => process.kill(daemon.pid, 0)).not.toThrow();
          } else if (operation === 'logout') {
            await expect(handleAuthLogout(['--all', '--yes'])).resolves.toBeUndefined();
            expect(drained).toBe(true);
            await expect(readStoredCredentialsForServerId('company')).resolves.toBeNull();
          } else {
            const args = ['daemon', 'stop', '--all', ...(operation === 'stop-sessions' ? ['--kill-sessions'] : [])];
            await expect(handleDaemonCliCommand({ args, rawArgv: [], terminalRuntime: null })).rejects.toThrow('exit:0');
            expect(drained).toBe(true);
          }
        } finally {
          log.mockRestore();
          exit.mockRestore();
          fetchSpy.mockRestore();
          await drain;
          await daemon.kill();
          osHome.restore();
        }
      });
    },
    15_000,
  );

  it('stops only the selected ring and unlabelled daemons in a shared Home', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'happier-multi-daemon-stop-ring-' }, async ({ homeDir }) => {
      await writeDaemonSettingsFixture(homeDir);
      const daemons = (['stable', 'dev', undefined] as const).map((channel, index) => ({
        channel,
        port: 43210 + index,
        child: spawnSleepyDetachedProcess(),
      }));
      const stoppedPorts: number[] = [];
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const { pathname, port } = new URL(String(input));
        if (pathname === '/ping') return Response.json({ status: 'ok' });
        const target = daemons.find((daemon) => daemon.port === Number(port));
        if (pathname !== '/stop' || !target) throw new Error(`unexpected daemon control request: ${input}`);
        stoppedPorts.push(target.port);
        await target.child.kill();
        return Response.json({ status: 'ok' });
      });
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code) => {
        throw new Error(`exit:${code}`);
      });

      try {
        for (const { channel, port, child } of daemons) {
          const publication = {
            pid: child.pid,
            httpPort: port,
            controlToken: 'test-token',
            startedWithPublicReleaseChannel: channel,
          };
          await writeDaemonStateFixture(homeDir, channel ?? 'legacy-profile', publication);
        }
        const stopInRing = (ring: string) => handleDaemonCliCommand({
          args: ['daemon', 'stop', '--all', '--ring', ring],
          rawArgv: [],
          terminalRuntime: null,
        });

        await expect(stopInRing('stable')).rejects.toThrow('exit:0');
        expect(stoppedPorts.sort()).toEqual([43210, 43212]);
        expect(() => process.kill(daemons[1]!.child.pid, 0)).not.toThrow();

        await expect(stopInRing('unknown-ring')).rejects.toThrow('Invalid --ring');
        expect(stoppedPorts).toHaveLength(2);
        expect(() => process.kill(daemons[1]!.child.pid, 0)).not.toThrow();
      } finally {
        exitSpy.mockRestore();
        fetchSpy.mockRestore();
        await Promise.all(daemons.map(({ child }) => child.kill()));
      }
    });
  }, 10_000);

  it('surfaces the blocking Session when a live daemon refuses shutdown', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'happier-multi-daemon-sessions-incomplete-' }, async ({ homeDir }) => {
      await writeDaemonSettingsFixture(homeDir);
      const sleepy = spawnSleepyDetachedProcess();
      await writeDaemonStateFixture(homeDir, 'company', { pid: sleepy.pid, httpPort: 43210, controlToken: 'test-token' });
      const result = { status: 'incomplete', reason: 'runner_exit_timeout' };
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === '/ping') return Response.json({ status: 'ok' });
        if (path !== '/stop') throw new Error(`unexpected daemon control request: ${path}`);
        return Response.json({ status: 'session_cleanup_incomplete', sessionResults: [{ sessionId: 'blocking-session', result }] });
      });

      try {
        await expect(stopAllDaemonsBestEffort({ stopSessions: true })).rejects.toMatchObject({
          reason: 'session_cleanup_incomplete',
          pid: sleepy.pid,
          incompleteSessions: [{ sessionId: 'blocking-session', result }],
        });
        expect(() => process.kill(sleepy.pid, 0)).not.toThrow();
      } finally {
        fetchSpy.mockRestore();
        await sleepy.kill();
      }
    });
  });

  it('reports a typed incomplete stop when an acknowledged daemon remains alive', async () => {
    await withConfiguredDaemonTestHome({
      prefix: 'happier-multi-daemon-stop-incomplete-',
      env: { HAPPIER_DAEMON_STOP_WAIT_FOR_DEATH_TIMEOUT_MS: '0' },
    }, async ({ homeDir }) => {
      await writeDaemonSettingsFixture(homeDir);

      const sleepy = spawnSleepyDetachedProcess();
      await writeDaemonStateFixture(homeDir, 'company', {
        pid: sleepy.pid,
        httpPort: 43210,
        controlToken: 'test-token',
      });
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ status: 'ok' }),
      } as Response);

      try {
        await expect(stopAllDaemonsBestEffort()).rejects.toMatchObject({
          code: 'daemon_stop_incomplete',
          reason: 'graceful_stop_unconfirmed',
          pid: sleepy.pid,
        });
        expect(fetchSpy.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/stop')).toHaveLength(1);
      } finally {
        fetchSpy.mockRestore();
        await sleepy.kill();
      }
    });
  }, 10_000);

  it('stops every canonical and legacy state under a removed server profile before logout can remove its home', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'happier-multi-daemon-removed-profile-' }, async ({ homeDir }) => {
      await writeDaemonSettingsFixture(homeDir);
      const canonical = spawnSleepyDetachedProcess(['/opt/happier/package-dist/index.mjs', 'daemon', 'start-sync']);
      const legacy = spawnSleepyDetachedProcess(['/opt/happier/package-dist/index.mjs', 'daemon', 'start-sync']);
      const serverDir = join(homeDir, 'servers', 'removed-profile');
      const legacyBasename = resolveLegacyDaemonStateBasenames()[0];
      if (!legacyBasename) throw new Error('expected a supported legacy daemon state basename');
      mkdirSync(serverDir, { recursive: true });
      writeFileSync(join(serverDir, CANONICAL_DAEMON_STATE_BASENAME), JSON.stringify({
        pid: canonical.pid,
        httpPort: 43211,
        startedAt: 1,
        startedWithCliVersion: '0.0.0-test',
        controlToken: 'canonical-token',
      }), 'utf-8');
      writeFileSync(join(serverDir, legacyBasename), JSON.stringify({
        pid: legacy.pid,
        httpPort: 43212,
        startedAt: 2,
        startedWithCliVersion: '0.0.0-test',
        controlToken: 'legacy-token',
      }), 'utf-8');
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: string | URL | Request) => {
        const url = new URL(typeof input === 'string' ? input : input.toString());
        if (url.pathname === '/ping') {
          throw new TypeError('Daemon control endpoint closed', {
            cause: Object.assign(new Error('Connection refused'), { code: 'ECONNREFUSED' }),
          });
        }
        if (url.pathname !== '/stop') throw new Error(`unexpected daemon control request: ${url}`);
        if (url.port === '43211') {
          process.kill(canonical.pid, 'SIGTERM');
        } else if (url.port === '43212') {
          process.kill(legacy.pid, 'SIGTERM');
        } else {
          throw new Error(`unexpected daemon stop target: ${url}`);
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) } as Response;
      });

      try {
        await stopAllDaemonsBestEffort();

        const stopUrls = fetchSpy.mock.calls.map(([input]) => new URL(String(input)))
          .filter((url) => url.pathname === '/stop');
        expect(stopUrls.map((url) => url.port).sort()).toEqual(['43211', '43212']);
      } finally {
        fetchSpy.mockRestore();
        await canonical.kill();
        await legacy.kill();
      }
    });
  }, 10_000);
});
