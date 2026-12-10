import { describe, expect, it, vi } from 'vitest';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  spawnSleepyDetachedProcess,
  withConfiguredDaemonTestHome,
  writeDaemonSettingsFixture,
  writeDaemonStateFixture,
} from './testkit/fakeDaemonLifecycle.testkit';
import './controlClient';
import { stopAllDaemonsBestEffort } from './multiDaemon';

describe.sequential('Daemon sessionAttachFile pruning & multiDaemon stop concurrency cost contract (W73)', () => {
  it('stops multiple published daemons concurrently in stopAllDaemonsBestEffort', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'happier-w73-multi-daemon-' }, async ({ homeDir }) => {
      await writeDaemonSettingsFixture(homeDir);
      const procs = Array.from({ length: 4 }, (_, i) => ({
        serverId: `srv-${i}`,
        port: 44100 + i,
        proc: spawnSleepyDetachedProcess(['/opt/happier/package-dist/index.mjs', 'daemon', 'start-sync']),
      }));

      for (const item of procs) {
        await writeDaemonStateFixture(homeDir, item.serverId, {
          pid: item.proc.pid,
          httpPort: item.port,
          controlToken: `tok-${item.serverId}`,
        });
      }

      let inFlightStop = 0;
      let maxInFlightStop = 0;
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: string | URL | Request) => {
        const url = new URL(typeof input === 'string' ? input : input.toString());
        if (url.pathname === '/ping') {
          throw new TypeError('Daemon control endpoint closed', {
            cause: Object.assign(new Error('Connection refused'), { code: 'ECONNREFUSED' }),
          });
        }
        if (url.pathname === '/stop') {
          inFlightStop += 1;
          maxInFlightStop = Math.max(maxInFlightStop, inFlightStop);
          await new Promise((r) => setTimeout(r, 30));
          inFlightStop -= 1;
          const match = procs.find((p) => String(p.port) === url.port);
          if (match) await match.proc.kill();
          return { ok: true, status: 200, json: async () => ({ ok: true }) } as Response;
        }
        throw new Error(`unexpected request: ${url}`);
      });

      try {
        const result = await stopAllDaemonsBestEffort();
        expect(result).toEqual({ status: 'stopped', stoppedCount: 4 });
        expect(maxInFlightStop).toBeGreaterThanOrEqual(3);
      } finally {
        fetchSpy.mockRestore();
        await Promise.all(procs.map((p) => p.proc.kill()));
      }
    });
  }, 45_000);

  it('prunes stale session attach files concurrently via Promise.all', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'happier-w73-attach-prune-' }, async ({ homeDir }) => {
      let inFlightLstat = 0;
      let maxInFlightLstat = 0;

      vi.resetModules();
      vi.doMock('node:fs/promises', async () => {
        const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
        return {
          ...actual,
          lstat: async (...args: Parameters<typeof actual.lstat>) => {
            inFlightLstat += 1;
            maxInFlightLstat = Math.max(maxInFlightLstat, inFlightLstat);
            await new Promise((r) => setTimeout(r, 15));
            inFlightLstat -= 1;
            return await actual.lstat(...args);
          },
        };
      });

      try {
        const { configuration } = await import('@/configuration');
        const { resolveSessionAttachBaseDir } = await import('@/agent/runtime/sessionAttachPaths');
        const baseDir = resolveSessionAttachBaseDir(configuration.happyHomeDir, configuration.publicReleaseRing);
        mkdirSync(baseDir, { recursive: true, mode: 0o700 });
        const staleDate = new Date(Date.now() - Math.max(configuration.sessionAttachFileMaxAgeMs, 60_000) - 60_000);
        for (let i = 0; i < 6; i += 1) {
          const p = join(baseDir, `stale-${i}.json`);
          writeFileSync(p, '{}', 'utf8');
          utimesSync(p, staleDate, staleDate);
        }

        const { createSessionAttachFile } = await import('./sessionAttachFile');
        const created = await createSessionAttachFile({
          happySessionId: 'sess-fresh',
          payload: { v: 1 } as never,
        });
        await created.cleanup();
        expect(maxInFlightLstat).toBeGreaterThanOrEqual(4);
      } finally {
        vi.doUnmock('node:fs/promises');
        vi.resetModules();
      }
    });
  }, 45_000);
});
