import { existsSync } from 'node:fs';
import { getReleaseRingCatalogEntry } from '@happier-dev/release-runtime/releaseRings';
import { expect, it, vi } from 'vitest';

import { configuration } from '@/configuration';
import { handleDoctorCliCommand } from '@/cli/commands/doctor';
import { writeDaemonState } from '@/persistence';
import { reserveEphemeralPort, waitForHttpReady } from '@/testkit/http/portUtils';
import { inspectDaemonRunningStateAndCleanupStaleState } from './controlClient';
import { spawnSleepyDaemonProcess, spawnStoppableHttpDaemon, withConfiguredDaemonTestHome } from './testkit/fakeDaemonLifecycle.testkit';

it('lets an owned daemon finish starting after Doctor clean', async () => {
  await withConfiguredDaemonTestHome({ prefix: 'happier-doctor-clean-starting-' }, async () => {
    const port = await reserveEphemeralPort();
    const controlToken = 'doctor-fixture-control';
    const daemon = spawnStoppableHttpDaemon(port, 200, { controlToken, lockFile: configuration.daemonLockFile });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      expect(await waitForHttpReady(port)).toBe(true);
      const state = {
        pid: daemon.pid,
        httpPort: 0,
        startedAt: Date.now(),
        startedWithCliVersion: configuration.currentCliVersion,
        startedWithPublicReleaseChannel: getReleaseRingCatalogEntry(configuration.publicReleaseRing).publicLabel,
        startupSource: 'background-service' as const,
        machineControlReady: false,
      };
      writeDaemonState(state);

      await handleDoctorCliCommand({ args: ['doctor', 'clean'], rawArgv: [], terminalRuntime: null });

      expect(existsSync(configuration.daemonStateFile)).toBe(true);
      expect(process.kill(daemon.pid, 0)).toBe(true);
      expect(log.mock.calls.flat().join('\n')).toMatch(/daemon is starting/i);
      writeDaemonState({ ...state, httpPort: port, controlToken, machineControlReady: true });
      await expect(inspectDaemonRunningStateAndCleanupStaleState()).resolves.toMatchObject({
        status: 'running', state: { pid: daemon.pid, machineControlReady: true },
      });
    } finally {
      log.mockRestore();
      await daemon.kill();
    }
  });
});

it('does not signal a starting daemon whose published state lacks matching lock ownership', async () => {
  await withConfiguredDaemonTestHome({ prefix: 'happier-doctor-clean-pid-reuse-' }, async () => {
    const daemon = spawnSleepyDaemonProcess();
    const realKill = process.kill.bind(process);
    try {
      writeDaemonState({
        pid: daemon.pid,
        httpPort: 0,
        startedAt: Date.now(),
        startedWithCliVersion: configuration.currentCliVersion,
        startedWithPublicReleaseChannel: getReleaseRingCatalogEntry(configuration.publicReleaseRing).publicLabel,
        startupSource: 'manual',
        machineControlReady: false,
      });
      const kill = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
        if (pid === daemon.pid && signal !== 0) throw new Error('Unverified fixture PID was signaled');
        return realKill(pid, signal);
      });

      await handleDoctorCliCommand({ args: ['doctor', 'clean'], rawArgv: [], terminalRuntime: null });
      expect(kill.mock.calls.filter(([pid, signal]) => pid === daemon.pid && signal !== 0)).toEqual([]);
      expect(existsSync(configuration.daemonStateFile)).toBe(true);
      expect(realKill(daemon.pid, 0)).toBe(true);
    } finally {
      vi.restoreAllMocks();
      await daemon.kill();
    }
  });
});
