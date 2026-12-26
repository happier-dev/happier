import { existsSync } from 'node:fs';
import { getReleaseRingCatalogEntry } from '@happier-dev/release-runtime/releaseRings';
import { expect, it, vi } from 'vitest';

import { configuration } from '@/configuration';
import { writeDaemonState } from '@/persistence';
import { stopStaleDaemonForDoctor } from './doctor';
import { spawnSleepyDaemonProcess, withConfiguredDaemonTestHome } from './testkit/fakeDaemonLifecycle.testkit';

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

      expect(await stopStaleDaemonForDoctor()).toMatchObject({
        stopped: 0,
        errors: [expect.objectContaining({ pid: daemon.pid })],
      });
      expect(kill.mock.calls.filter(([pid, signal]) => pid === daemon.pid && signal !== 0)).toEqual([]);
      expect(existsSync(configuration.daemonStateFile)).toBe(true);
      expect(realKill(daemon.pid, 0)).toBe(true);
    } finally {
      vi.restoreAllMocks();
      await daemon.kill();
    }
  });
});
