import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderSystemdServiceUnit } from '@happier-dev/cli-common/service';
import { resolveInstalledFirstPartyComponentPaths } from '@happier-dev/cli-common/firstPartyRuntime';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { planDaemonServiceInstall } from '@/daemon/service/plan';
import { resolveDaemonServiceCliRuntimeFromEnv } from '@/daemon/service/cli';
import { resolveBackgroundServiceRepairPlanForCurrentRuntime } from '@/diagnostics/backgroundServiceRepair/resolveBackgroundServiceRepairPlanForCurrentRuntime';
import { maybeRunDoctorRepair } from './maybeRunDoctorRepair';

const { spawnSyncMock } = vi.hoisted(() => ({ spawnSyncMock: vi.fn(() => ({ status: 0 })) }));
// The installed CLI is a process boundary; service discovery and repair planning stay real.
vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  spawnSync: spawnSyncMock,
}));

// Isolate the OS home as well as the daemon home; relay installs are owned by the OS home.
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, homedir: () => process.env.HAPPIER_DAEMON_SERVICE_USER_HOME_DIR ?? actual.homedir() };
});

afterEach(() => { vi.restoreAllMocks(); spawnSyncMock.mockReset(); spawnSyncMock.mockReturnValue({ status: 0 }); });

describe('post-update repair', () => {
  it.each(['stable', 'publicdev'] as const)('repairs a healthy preview service onto the explicitly selected %s channel', async (channel) => {
    await withConfiguredDaemonTestHome({ prefix: 'post-update-channel-switch-', env: {
      HAPPIER_DAEMON_SERVICE_PLATFORM: 'linux', HAPPIER_DAEMON_SERVICE_CHANNEL: 'preview',
      HAPPIER_PUBLIC_RELEASE_CHANNEL: 'preview',
    } }, async ({ homeDir }) => {
      const previewBinary = resolveInstalledFirstPartyComponentPaths({
        componentId: 'happier-cli', channel: 'preview', processEnv: process.env,
      }).binaryPath;
      process.env.HAPPIER_DAEMON_SERVICE_NODE_PATH = previewBinary;
      const runtime = resolveDaemonServiceCliRuntimeFromEnv({ mode: 'user' });
      const definition = planDaemonServiceInstall({
        ...runtime, mode: 'user', targetMode: 'default-following', uid: runtime.uid ?? undefined,
      }).files[0]!;
      mkdirSync(dirname(definition.path), { recursive: true });
      writeFileSync(definition.path, definition.content);
      // Prove the existing preview definition is healthy before testing the channel switch.
      const before = await resolveBackgroundServiceRepairPlanForCurrentRuntime({
        preferredMode: 'user', includeAllModes: false, systemUser: '',
      });
      expect(before.plan.actions).toEqual([]);
      expect(await maybeRunDoctorRepair({ migrationRan: false, channel })).toBe(true);
      const expected = resolveInstalledFirstPartyComponentPaths({
        componentId: 'happier-cli', channel, processEnv: process.env,
      }).binaryPath;
      expect(spawnSyncMock).toHaveBeenCalledWith(expected, ['doctor', 'repair'], expect.objectContaining({
        env: expect.objectContaining({ HAPPIER_HOME_DIR: homeDir, HAPPIER_DAEMON_SERVICE_CHANNEL: channel }),
      }));
    });
  });

  it('skips follow-up already handled by migration', async () => {
    expect(await maybeRunDoctorRepair({ migrationRan: true, channel: 'stable' })).toBe(false);
    expect(spawnSyncMock).not.toHaveBeenCalled();
  });

  it('keeps an update without service repairs out of the interactive repair flow', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'post-update-no-repair-', env: {
      HAPPIER_DAEMON_SERVICE_PLATFORM: 'linux', HAPPIER_DAEMON_SERVICE_CHANNEL: 'stable',
      HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable', HAPPIER_DAEMON_SERVICE_NODE_PATH: process.execPath,
    } }, async () => {
      expect(await maybeRunDoctorRepair({ migrationRan: false, channel: 'stable' })).toBe(false);
      expect(spawnSyncMock).not.toHaveBeenCalledWith(expect.any(String), ['doctor', 'repair'], expect.any(Object));
    });
  });

  it.each(['stable', 'preview', 'dev'] as const)('offers repair for an installed %s relay without service repairs', async (channel) => {
    await withConfiguredDaemonTestHome({ prefix: 'post-update-relay-', env: {
      HAPPIER_DAEMON_SERVICE_PLATFORM: 'linux', HAPPIER_DAEMON_SERVICE_CHANNEL: 'stable',
      HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable', HAPPIER_DAEMON_SERVICE_NODE_PATH: process.execPath,
    } }, async ({ homeDir }) => {
      const { resolveRelayRuntimeDefaults } = await import('@happier-dev/cli-common/firstPartyRuntime');
      const defaults = resolveRelayRuntimeDefaults({ channel: channel === 'dev' ? 'publicdev' : channel, homeDir });
      mkdirSync(defaults.installRoot, { recursive: true });
      writeFileSync(join(defaults.installRoot, 'self-host-state.json'), JSON.stringify({ version: '0.2.16' }));
      expect(await maybeRunDoctorRepair({ migrationRan: false, channel: 'stable' })).toBe(true);
      const binaryPath = resolveInstalledFirstPartyComponentPaths({
        componentId: 'happier-cli', channel: 'stable', processEnv: process.env,
      }).binaryPath;
      expect(spawnSyncMock).toHaveBeenCalledWith(binaryPath, ['doctor', 'repair'], expect.any(Object));
    });
  });

  it.each([0, 7])('uses the updated managed CLI and reports a failing repair (exit %s)', async (status) => {
    spawnSyncMock.mockReturnValue({ status });
    await withConfiguredDaemonTestHome({ prefix: 'post-update-repair-', env: {
      HAPPIER_DAEMON_SERVICE_PLATFORM: 'linux', HAPPIER_DAEMON_SERVICE_CHANNEL: 'stable',
      HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable', HAPPIER_DAEMON_SERVICE_NODE_PATH: process.execPath,
    } }, async ({ homeDir }) => {
      const servicePath = join(homeDir, '.config/systemd/user/happier-daemon.default.service');
      mkdirSync(dirname(servicePath), { recursive: true });
      writeFileSync(servicePath, renderSystemdServiceUnit({
        description: 'Happier daemon', execStart: ['/old/happier', 'daemon', 'start-sync'],
        env: { HAPPIER_HOME_DIR: homeDir, HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
          HAPPIER_DAEMON_SERVICE_TARGET_MODE: 'default-following' },
      }));
      const expected = resolveInstalledFirstPartyComponentPaths({
        componentId: 'happier-cli', channel: 'stable', processEnv: process.env,
      }).binaryPath;
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      // The activated binary owns repair even if this process has the same version.
      const updated = { migrationRan: false, channel: 'stable' as const };
      expect(await maybeRunDoctorRepair(updated)).toBe(true);
      expect(spawnSyncMock).toHaveBeenCalledWith(expected, ['doctor', 'repair'], expect.objectContaining({
        stdio: 'inherit', env: expect.objectContaining({
          HAPPIER_HOME_DIR: homeDir, HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
          HAPPIER_DAEMON_SERVICE_CHANNEL: 'stable', HAPPIER_DAEMON_SERVICE_NODE_PATH: expected,
          HAPPIER_DAEMON_SERVICE_ENTRY_PATH: '',
        }),
      }));
      expect(warn).toHaveBeenCalledTimes(status === 0 ? 0 : 1);
      log.mockRestore();
    });
  });
});
