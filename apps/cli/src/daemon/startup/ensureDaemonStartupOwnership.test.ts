import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';

describe('ensureDaemonStartupOwnership', () => {
  const envScope = createEnvKeyScope([
    'HAPPIER_HOME_DIR',
    'HAPPIER_ACTIVE_SERVER_ID',
    'HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID',
    'HAPPIER_PUBLIC_RELEASE_CHANNEL',
    'HAPPIER_DAEMON_PROCESS_INVENTORY_FALLBACK',
    'HAPPIER_DAEMON_SERVICE_HAPPIER_HOME_DIR',
    'HAPPIER_DAEMON_SERVICE_USER_HOME_DIR',
  ]);

  afterEach(() => {
    envScope.restore();
    vi.doUnmock('@/daemon/doctor');
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('fails closed when daemon state is missing but a relay process has proven current scope', async () => {
    await withTempDir('happier-daemon-startup-process-only-owner-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_ACTIVE_SERVER_ID: 'cloud',
        HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID: 'cloud',
        HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
        HAPPIER_DAEMON_PROCESS_INVENTORY_FALLBACK: '1',
        HAPPIER_DAEMON_SERVICE_HAPPIER_HOME_DIR: homeDir,
        HAPPIER_DAEMON_SERVICE_USER_HOME_DIR: homeDir,
      });
      vi.resetModules();
      const daemonCommand = `${process.execPath} ${join(process.cwd(), 'package-dist/index.mjs')} daemon start-sync`;
      vi.doMock('@/daemon/doctor', () => ({
        findAllHappyProcesses: vi.fn(async () => [
          {
            pid: 4242,
            command: daemonCommand,
            type: 'daemon',
            daemonOwnershipEnvironmentVariables: {
              HAPPIER_HOME_DIR: homeDir,
              HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID: 'cloud',
            },
          },
        ]),
      }));

      const [{ ensureDaemonStartupOwnership }, { logger }] = await Promise.all([
        import('./ensureDaemonStartupOwnership'),
        import('@/ui/logger'),
      ]);
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        return undefined as never;
      }) as typeof process.exit);

      const result = await ensureDaemonStartupOwnership({
        takeoverRequested: false,
        startupSource: 'manual',
        runtimeId: 'runtime-test',
      });

      expect(result).toEqual({ action: 'exit' });
      expect(exitSpy).toHaveBeenCalledWith(1);
      const logContent = await readFile(logger.logFilePath, 'utf8');
      expect(logContent).toContain('Relay ownership conflict prevented daemon startup');
      expect(logContent).toContain('Another relay owner already owns this relay');
    });
  });

  it('fails closed instead of force-stopping a state-less relay process with proven current scope when takeover is requested', async () => {
    await withTempDir('happier-daemon-startup-process-only-takeover-', async (homeDir) => {
      const daemonCommand = `${process.execPath} ${join(process.cwd(), 'package-dist/index.mjs')} daemon start-sync`;
      const processOnlyOwner = {
        pid: 4242,
        command: daemonCommand,
        type: 'daemon',
        daemonOwnershipEnvironmentVariables: {
          HAPPIER_HOME_DIR: homeDir,
          HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID: 'cloud',
        },
      };
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_ACTIVE_SERVER_ID: 'cloud',
        HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID: 'cloud',
        HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
        HAPPIER_DAEMON_PROCESS_INVENTORY_FALLBACK: '1',
        HAPPIER_DAEMON_SERVICE_HAPPIER_HOME_DIR: homeDir,
        HAPPIER_DAEMON_SERVICE_USER_HOME_DIR: homeDir,
      });
      vi.resetModules();
      vi.doMock('@/daemon/doctor', () => ({
        findAllHappyProcesses: vi.fn(async () => [processOnlyOwner]),
        findHappyProcessByPid: vi.fn(async (pid: number) => (pid === processOnlyOwner.pid ? processOnlyOwner : null)),
      }));

      const { ensureDaemonStartupOwnership } = await import('./ensureDaemonStartupOwnership');
      const killSpy = vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: NodeJS.Signals | number) => {
        if (pid === processOnlyOwner.pid && signal === 0) {
          throw new Error('process exited');
        }
        return true;
      }) as typeof process.kill);

      await expect(ensureDaemonStartupOwnership({
        takeoverRequested: true,
        startupSource: 'manual',
        runtimeId: 'runtime-test',
      })).rejects.toMatchObject({
        code: 'daemon_stop_incomplete',
        reason: 'process_identity_unverified',
        pid: processOnlyOwner.pid,
      });

      expect(killSpy).not.toHaveBeenCalledWith(processOnlyOwner.pid, 'SIGTERM');
    });
  });

  it.each(['stable', 'alpha'] as const)('stops the %s default-following daemon when a pin for the same Home starts second', async (ring) => {
    await withTempDir('happier-daemon-startup-pinned-after-default-', async (homeDir) => {
      const serviceScope = createEnvKeyScope(['HAPPIER_DAEMON_SERVICE_TARGET_MODE']);
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_ACTIVE_SERVER_ID: 'home',
        HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID: 'home',
        HAPPIER_PUBLIC_RELEASE_CHANNEL: ring,
        HAPPIER_DAEMON_SERVICE_HAPPIER_HOME_DIR: homeDir,
        HAPPIER_DAEMON_SERVICE_USER_HOME_DIR: homeDir,
      });
      serviceScope.patch({ HAPPIER_DAEMON_SERVICE_TARGET_MODE: 'pinned' });
      let running = true;
      const server = createServer((request, response) => {
        request.resume();
        if (request.method === 'POST' && request.url === '/ping' && running) {
          response.end(JSON.stringify({ status: 'ok' }));
        } else if (request.method === 'POST' && request.url === '/stop' && running) {
          running = false;
          response.end(JSON.stringify({ status: 'stopping' }));
        } else {
          response.writeHead(404).end();
        }
      });
      try {
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Expected a TCP daemon control address');

        vi.resetModules();
        const [
          { configuration },
          { readDaemonState, writeDaemonState },
          { resolveComparableCliVersion },
          { resolveDaemonServiceLaunchdLabel },
        ] = await Promise.all([
          import('@/configuration'),
          import('@/persistence'),
          import('@/daemon/resolveComparableCliVersion'),
          import('@/daemon/service/plan'),
        ]);
        writeDaemonState({
          pid: process.pid,
          httpPort: address.port,
          startedAt: Date.now(),
          startedWithCliVersion: resolveComparableCliVersion({ fallbackVersion: configuration.currentCliVersion }),
          startedWithPublicReleaseChannel: ring,
          startupSource: 'background-service',
          serviceLabel: resolveDaemonServiceLaunchdLabel('default', ring, 'default-following'),
          controlToken: 'test-default-service-control',
        });
        // The loopback server publishes control; simulate the incumbent's process exit after it accepts stop.
        const kill = process.kill;
        vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
          if (pid !== process.pid) return kill(pid, signal);
          if (signal === 0 && running) return true;
          throw Object.assign(new Error('No such process'), { code: 'ESRCH' });
        });

        const { ensureDaemonStartupOwnership } = await import('./ensureDaemonStartupOwnership');
        const result = await ensureDaemonStartupOwnership({
          takeoverRequested: true,
          startupSource: 'background-service',
          runtimeId: 'runtime-pinned',
        });

        expect(result).toEqual({ action: 'continue' });
        expect(running).toBe(false);
        expect(await readDaemonState()).toBeNull();
      } finally {
        serviceScope.restore();
        if (server.listening) {
          const closed = once(server, 'close');
          server.close();
          server.closeAllConnections();
          await closed;
        }
      }
    });
  });
});
