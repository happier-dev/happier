import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderSystemdServiceUnit } from '@happier-dev/cli-common/service';
import { resolveDesiredShimTargets, resolveInstalledFirstPartyComponentPaths } from '@happier-dev/cli-common/firstPartyRuntime';
import { reloadConfiguration } from '@/configuration';
import { resolveDaemonServiceCliRuntimeFromEnv, resolveDaemonServiceListEntries } from '@/daemon/service/cli';
import { installDaemonService } from '@/daemon/service/installer';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { maybeRunDoctorRepair } from './maybeRunDoctorRepair';

const { spawnSyncMock } = vi.hoisted(() => ({ spawnSyncMock: vi.fn((_command: string, _args?: readonly string[], _options?: { env?: NodeJS.ProcessEnv }) => ({ status: 0, stdout: '' })) }));
// The installed CLI is a process boundary; service discovery and repair planning stay real.
vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  spawnSync: spawnSyncMock,
}));

afterEach(() => { vi.restoreAllMocks(); spawnSyncMock.mockReset(); spawnSyncMock.mockReturnValue({ status: 0, stdout: '' }); });

describe('post-update repair', () => {
  it('skips follow-up already handled by migration', async () => {
    expect(await maybeRunDoctorRepair({ migrationRan: true, channel: 'stable' })).toBe(false);
    expect(spawnSyncMock).not.toHaveBeenCalled();
  });

  it('keeps an update without service repairs out of the interactive repair flow', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'post-update-no-repair-', env: {
      HAPPIER_DAEMON_SERVICE_PLATFORM: 'linux', HAPPIER_DAEMON_SERVICE_CHANNEL: 'stable',
      HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable', HAPPIER_DAEMON_SERVICE_NODE_PATH: process.execPath,
    } }, async ({ homeDir }) => {
      vi.stubEnv('HOME', homeDir);
      vi.stubEnv('USERPROFILE', homeDir);
      spawnSyncMock.mockReturnValue({ status: 0, stdout: 'LoadState=not-found\n' });
      try {
        expect(await maybeRunDoctorRepair({ migrationRan: false, channel: 'stable' })).toBe(false);
        expect(spawnSyncMock.mock.calls.some(([, args]) => args?.[0] === 'service' && args[1] === 'repair')).toBe(false);
      } finally {
        vi.unstubAllEnvs();
      }
    });
  });

  it.each([true, false])('runs the activated repair command only for a managed Relay when the daemon needs no repair (managed: %s)', async (managed) => {
    await withConfiguredDaemonTestHome({ prefix: 'post-update-relay-repair-', env: {
      HAPPIER_DAEMON_SERVICE_PLATFORM: 'linux', HAPPIER_DAEMON_SERVICE_CHANNEL: 'stable',
      HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable', HAPPIER_DAEMON_SERVICE_NODE_PATH: process.execPath,
    } }, async ({ homeDir }) => {
      vi.stubEnv('HOME', homeDir);
      vi.stubEnv('USERPROFILE', homeDir);
      const oldRelayState = join(homeDir, '.happier', 'self-host', 'self-host-state.json');
      if (managed) {
        mkdirSync(dirname(oldRelayState), { recursive: true });
        writeFileSync(oldRelayState, JSON.stringify({ version: '0.2.17' }));
      }
      spawnSyncMock.mockImplementation((command, args = []) => {
        if (command === 'systemctl') {
          return args.includes('happier-server.service') && args.includes('--user')
            ? { status: 0, stdout: 'UnitFileState=enabled\nActiveState=active\nLoadState=loaded\n', stderr: '' }
            : { status: 0, stdout: 'LoadState=not-found\n', stderr: '' };
        }
        return { status: 0, stdout: '', stderr: '' };
      });
      vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 200 })));
      try {
        const updated = resolveInstalledFirstPartyComponentPaths({
          componentId: 'happier-cli', channel: 'stable', processEnv: process.env,
        }).binaryPath;
        expect(await maybeRunDoctorRepair({ migrationRan: false, channel: 'stable' })).toBe(managed);
        const repair = spawnSyncMock.mock.calls.find(([binary]) => binary === updated);
        expect(repair?.[1]).toEqual(managed ? ['service', 'repair'] : undefined);
      } finally {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
      }
    });
  });

  it('lets the activated CLI keep a service that already runs the installed launcher', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'post-update-current-service-', env: {
      HAPPIER_DAEMON_SERVICE_PLATFORM: 'linux', HAPPIER_DAEMON_SERVICE_CHANNEL: 'stable',
      HAPPIER_DAEMON_SERVICE_TARGET_MODE: 'default-following', HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
      HAPPIER_DAEMON_SERVICE_NODE_PATH: undefined, HAPPIER_DAEMON_SERVICE_ENTRY_PATH: undefined,
    } }, async ({ homeDir }) => {
      vi.stubEnv('HOME', homeDir);
      vi.stubEnv('USERPROFILE', homeDir);
      vi.stubEnv('HAPPIER_FIRST_PARTY_INSTALL_HOME', homeDir);
      const relayState = join(homeDir, '.happier', 'self-host', 'self-host-state.json');
      mkdirSync(dirname(relayState), { recursive: true });
      writeFileSync(relayState, JSON.stringify({ version: '0.2.17' }));
      vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 200 })));
      const { binaryPath } = resolveInstalledFirstPartyComponentPaths({
        componentId: 'happier-cli', channel: 'stable', processEnv: process.env,
      });
      const [shim] = await resolveDesiredShimTargets({ componentId: 'happier-daemon', channel: 'stable', processEnv: process.env });
      if (!shim) throw new Error('Missing fixture launcher path');
      for (const file of [binaryPath, shim.shimPath]) mkdirSync(dirname(file), { recursive: true });
      writeFileSync(binaryPath, '', { mode: 0o755 });
      symlinkSync(binaryPath, shim.shimPath);
      const runtime = resolveDaemonServiceCliRuntimeFromEnv();
      const { nodePath: _nodePath, entryPath: _entryPath, uid, ...target } = runtime;
      await installDaemonService({ ...target, uid: uid ?? undefined, mode: 'user', runCommands: false });
      const unitIsCurrent = async () => (await resolveDaemonServiceListEntries(runtime, { mode: 'user' }))
        .map((entry) => entry.installedDefinitionMatchesExpected);
      expect(await unitIsCurrent()).toEqual([true]);

      let repairEnv: NodeJS.ProcessEnv | undefined;
      spawnSyncMock.mockImplementation((command: string, args: readonly string[] = [], options?: { env?: NodeJS.ProcessEnv }) => {
        if (command === binaryPath && args[1] === 'repair') repairEnv = options?.env;
        return { status: 0, stdout: 'UnitFileState=enabled\nActiveState=active\nLoadState=loaded\n', stderr: '' };
      });
      try {
        expect(await maybeRunDoctorRepair({ migrationRan: false, channel: 'stable' })).toBe(true);
        for (const key of ['HAPPIER_DAEMON_SERVICE_NODE_PATH', 'HAPPIER_DAEMON_SERVICE_ENTRY_PATH']) vi.stubEnv(key, repairEnv?.[key]);
        // What the activated CLI decides about the service with the environment it was given.
        expect(await unitIsCurrent()).toEqual([true]);
      } finally {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
      }
    });
  });

  it.each([
    { status: 0, runningRing: 'stable' },
    { status: 7, runningRing: 'stable' },
    { status: 0, runningRing: 'alpha' },
  ])('uses the activated stable CLI and home from $runningRing (repair exit $status)', async ({ status, runningRing }) => {
    // The real Linux enablement reader consumes systemctl's key/value output.
    spawnSyncMock.mockImplementation((command) => command === 'systemctl'
      ? { status: 0, stdout: 'UnitFileState=enabled\nActiveState=inactive\nLoadState=loaded\n' }
      : { status, stdout: '' });
    await withConfiguredDaemonTestHome({ prefix: 'post-update-repair-', env: {
      HAPPIER_DAEMON_SERVICE_PLATFORM: 'linux', HAPPIER_DAEMON_SERVICE_CHANNEL: 'stable',
      HAPPIER_PUBLIC_RELEASE_CHANNEL: runningRing, HAPPIER_DAEMON_SERVICE_NODE_PATH: process.execPath,
    } }, async ({ homeDir }) => {
      const targetHome = runningRing === 'alpha' ? join(homeDir, '.happier') : homeDir;
      if (runningRing === 'alpha') {
        vi.stubEnv('HOME', homeDir);
        vi.stubEnv('USERPROFILE', homeDir);
        vi.stubEnv('HAPPIER_HOME_DIR', undefined);
        vi.stubEnv('HAPPIER_DAEMON_SERVICE_HAPPIER_HOME_DIR', undefined);
        reloadConfiguration();
      }
      const servicePath = join(homeDir, '.config/systemd/user/happier-daemon.default.service');
      mkdirSync(dirname(servicePath), { recursive: true });
      writeFileSync(servicePath, renderSystemdServiceUnit({
        description: 'Happier daemon', execStart: ['/old/happier', 'daemon', 'start-sync'],
        env: { HAPPIER_HOME_DIR: targetHome, HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
          HAPPIER_DAEMON_SERVICE_TARGET_MODE: 'default-following' },
      }));
      const expected = resolveInstalledFirstPartyComponentPaths({
        componentId: 'happier-cli', channel: 'stable', processEnv: process.env,
      }).binaryPath;
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      // The activated binary owns repair even if this process has the same version.
      const updated = { migrationRan: false, channel: 'stable' as const };
      try {
        expect(await maybeRunDoctorRepair(updated)).toBe(true);
        expect(spawnSyncMock).toHaveBeenCalledWith(expected, ['service', 'repair'], expect.objectContaining({
          stdio: 'inherit', env: expect.objectContaining({
            HAPPIER_HOME_DIR: targetHome, HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
            HAPPIER_DAEMON_SERVICE_CHANNEL: 'stable',
          }),
        }));
        expect(warn).toHaveBeenCalledTimes(status === 0 ? 0 : 1);
      } finally {
        vi.unstubAllEnvs();
        log.mockRestore();
      }
    });
  });
});
