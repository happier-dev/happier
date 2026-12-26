import { describe, expect, it, vi } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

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
    await withConfiguredDaemonTestHome({ prefix: 'happier-multi-daemon-stop-incomplete-' }, async ({ homeDir }) => {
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
