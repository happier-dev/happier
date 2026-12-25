import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { putSystemctlOnPath } from '@/testkit/process/serviceManagerCommand';

type MockDaemonServiceListEntry = {
  /** A service without these is only named, never replaced. */
  happierHomeDir: string;
  verification: 'verified';
  serverId: string;
  name: string;
  installed: boolean;
  path: string;
  platform: string;
  mode: 'user' | 'system';
  releaseChannel: string;
  label: string;
  targetMode: string;
};

const {
  handleServiceRepairCliCommandMock,
  isInteractiveTerminalMock,
  resolveDaemonServiceCliRuntimeFromEnvMock,
  resolveDaemonServiceListEntriesMock,
} = vi.hoisted(() => ({
  handleServiceRepairCliCommandMock: vi.fn(async (_params: unknown) => undefined),
  isInteractiveTerminalMock: vi.fn(() => false),
  resolveDaemonServiceCliRuntimeFromEnvMock: vi.fn((_params?: unknown) => ({
    platform: 'linux',
    mode: 'user',
    systemUser: '',
    channel: 'preview',
    targetMode: 'default-following',
    instanceId: 'default',
    uid: 1000,
    userHomeDir: '/tmp/user',
    happierHomeDir: '/tmp/user/.happier',
    serverUrl: 'https://company.example.test',
    publicServerUrl: 'https://company.example.test',
    webappUrl: 'https://company.example.test',
  })),
  resolveDaemonServiceListEntriesMock: vi.fn<(_runtime: unknown, _options?: unknown) => Promise<MockDaemonServiceListEntry[]>>(async () => []),
}));

vi.mock('@/daemon/service/cli', () => ({
  resolveDaemonServiceCliRuntimeFromEnv: (params?: unknown) => resolveDaemonServiceCliRuntimeFromEnvMock(params),
  resolveDaemonServiceListEntries: (runtime: unknown, options?: unknown) => resolveDaemonServiceListEntriesMock(runtime, options),
}));

vi.mock('../service/repair/handleServiceRepairCliCommand', () => ({
    handleServiceRepairCliCommand: (params: unknown) => handleServiceRepairCliCommandMock(params),
}));

vi.mock('@/terminal/prompts/promptInput', () => ({
  isInteractiveTerminal: () => isInteractiveTerminalMock(),
}));

describe('maybeRunVersionGatedRuntimeMigration', () => {
  let systemctl: ReturnType<typeof putSystemctlOnPath>;
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    // A repair keeps whether the service starts with the computer, so it asks the service manager.
    systemctl = putSystemctlOnPath('echo LoadState=loaded; echo ActiveState=active; echo UnitFileState=enabled');
  });
  afterEach(() => systemctl.restore());

  function mockUserPinnedServiceMigrationWork(): void {
    resolveDaemonServiceCliRuntimeFromEnvMock.mockImplementation((_params?: unknown) => ({
      platform: 'linux',
      mode: 'user',
      systemUser: '',
      channel: 'preview',
      targetMode: 'default-following',
      instanceId: 'company',
      uid: 1000,
      userHomeDir: '/tmp/user',
      happierHomeDir: '/tmp/user/.happier',
      serverUrl: 'https://company.example.test',
      publicServerUrl: 'https://company.example.test',
      webappUrl: 'https://company.example.test',
    }));
    resolveDaemonServiceListEntriesMock.mockImplementation(async (_runtime: unknown, options?: unknown) => {
      const normalizedOptions = options as { mode?: 'user' | 'system' } | undefined;
      if (normalizedOptions?.mode === 'user') {
        return [{
          serverId: 'company',
          name: 'Company',
          installed: true,
          path: '/tmp/user/.config/systemd/user/happier-daemon.preview.company.service',
          platform: 'linux',
          mode: 'user',
          releaseChannel: 'preview',
          label: 'happier-daemon.preview.company',
          targetMode: 'pinned',
          happierHomeDir: '/tmp/user/.happier',
          verification: 'verified',
        }];
      }
      return [];
    });
  }

  it('treats legacy installs without version markers as crossing the 0.2.3 migration boundary', async () => {
    const { hasCrossedBackgroundServiceMigrationBoundary } = await import('./maybeRunVersionGatedRuntimeMigration');

    expect(hasCrossedBackgroundServiceMigrationBoundary({
      fromVersion: null,
      toVersion: '0.2.3',
      hadLegacyCurrentInstallWithoutVersionMarkers: true,
    })).toBe(true);

    expect(hasCrossedBackgroundServiceMigrationBoundary({
      fromVersion: null,
      toVersion: '0.2.3',
      hadLegacyCurrentInstallWithoutVersionMarkers: false,
    })).toBe(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    handleServiceRepairCliCommandMock.mockClear();
    isInteractiveTerminalMock.mockReset();
    isInteractiveTerminalMock.mockReturnValue(false);
    resolveDaemonServiceCliRuntimeFromEnvMock.mockClear();
    resolveDaemonServiceListEntriesMock.mockClear();
    delete process.env.HAPPIER_INSTALLER_MIGRATION;
  });

  it('delegates to one aggregated repair pass when an update crosses the 0.2.3 migration boundary and repair work exists', async () => {
    resolveDaemonServiceCliRuntimeFromEnvMock.mockImplementation((_params?: unknown) => ({
      platform: 'linux',
      mode: 'user',
      systemUser: '',
      channel: 'preview',
      targetMode: 'default-following',
      instanceId: 'company',
      uid: 1000,
      userHomeDir: '/tmp/user',
      happierHomeDir: '/tmp/user/.happier',
      serverUrl: 'https://company.example.test',
      publicServerUrl: 'https://company.example.test',
      webappUrl: 'https://company.example.test',
    }));
    resolveDaemonServiceListEntriesMock.mockImplementation(async (_runtime: unknown, options?: unknown) => {
      const normalizedOptions = options as { mode?: 'user' | 'system' } | undefined;
      if (normalizedOptions?.mode === 'user') {
        return [{
          serverId: 'company',
          name: 'Company',
          installed: true,
          path: '/tmp/user/.config/systemd/user/happier-daemon.preview.company.service',
          platform: 'linux',
          mode: 'user',
          releaseChannel: 'preview',
          label: 'happier-daemon.preview.company',
          targetMode: 'pinned',
          happierHomeDir: '/tmp/user/.happier',
          verification: 'verified',
        }];
      }
      return [];
    });

    const { maybeRunVersionGatedRuntimeMigration } = await import('./maybeRunVersionGatedRuntimeMigration');

    await expect(maybeRunVersionGatedRuntimeMigration({
      fromVersion: '0.2.2',
      toVersion: '0.2.3',
      hadLegacyCurrentInstallWithoutVersionMarkers: false,
      argv: ['repair'],
      commandPath: 'happier self migrate',
    })).resolves.toBe(true);

    expect(resolveDaemonServiceCliRuntimeFromEnvMock).toHaveBeenCalled();
    expect(resolveDaemonServiceListEntriesMock).toHaveBeenCalled();
    expect(handleServiceRepairCliCommandMock).toHaveBeenCalledWith({
      argv: ['repair', '--migrate', '--yes'],
      commandPath: 'happier self migrate',
    });
  });

  it('preserves interactive consent by passing --migrate without --yes when a terminal is available', async () => {
    isInteractiveTerminalMock.mockReturnValue(true);
    mockUserPinnedServiceMigrationWork();

    const { maybeRunVersionGatedRuntimeMigration } = await import('./maybeRunVersionGatedRuntimeMigration');

    await expect(maybeRunVersionGatedRuntimeMigration({
      fromVersion: '0.2.2',
      toVersion: '0.2.3',
      hadLegacyCurrentInstallWithoutVersionMarkers: false,
      argv: ['repair'],
      commandPath: 'happier self migrate',
    })).resolves.toBe(true);

    expect(handleServiceRepairCliCommandMock).toHaveBeenCalledWith({
      argv: ['repair', '--migrate'],
      commandPath: 'happier self migrate',
    });
  });

  it('forces noninteractive repair consent when requested even with a terminal', async () => {
    isInteractiveTerminalMock.mockReturnValue(true);
    mockUserPinnedServiceMigrationWork();

    const { maybeRunVersionGatedRuntimeMigration } = await import('./maybeRunVersionGatedRuntimeMigration');

    await expect(maybeRunVersionGatedRuntimeMigration({
      fromVersion: '0.2.2',
      toVersion: '0.2.3',
      hadLegacyCurrentInstallWithoutVersionMarkers: false,
      argv: ['repair'],
      commandPath: 'happier self migrate',
      forceNonInteractive: true,
    })).resolves.toBe(true);

    expect(handleServiceRepairCliCommandMock).toHaveBeenCalledWith({
      argv: ['repair', '--migrate', '--yes'],
      commandPath: 'happier self migrate',
    });
  });

  it('sets and restores installer migration context around the repair invocation', async () => {
    process.env.HAPPIER_INSTALLER_MIGRATION = 'previous';
    const observedMigrationValues: string[] = [];
    handleServiceRepairCliCommandMock.mockImplementationOnce(async () => {
      observedMigrationValues.push(String(process.env.HAPPIER_INSTALLER_MIGRATION ?? ''));
    });
    mockUserPinnedServiceMigrationWork();

    const { maybeRunVersionGatedRuntimeMigration } = await import('./maybeRunVersionGatedRuntimeMigration');

    await expect(maybeRunVersionGatedRuntimeMigration({
      fromVersion: '0.2.2',
      toVersion: '0.2.3',
      hadLegacyCurrentInstallWithoutVersionMarkers: false,
      argv: ['repair'],
      commandPath: 'happier self migrate',
    })).resolves.toBe(true);

    expect(observedMigrationValues).toEqual(['1']);
    expect(process.env.HAPPIER_INSTALLER_MIGRATION).toBe('previous');
  });

  it('skips repair when the version change did not cross the migration boundary', async () => {
    const { maybeRunVersionGatedRuntimeMigration } = await import('./maybeRunVersionGatedRuntimeMigration');

    await expect(maybeRunVersionGatedRuntimeMigration({
      fromVersion: '0.2.3',
      toVersion: '0.2.4',
      hadLegacyCurrentInstallWithoutVersionMarkers: false,
      argv: ['repair'],
      commandPath: 'happier self migrate',
    })).resolves.toBe(false);

    expect(resolveDaemonServiceCliRuntimeFromEnvMock).not.toHaveBeenCalled();
    expect(handleServiceRepairCliCommandMock).not.toHaveBeenCalled();
  });

  it('skips automatic migration when aggregated repair would require system-mode actions without root', async () => {
    mockUserPinnedServiceMigrationWork();
    resolveDaemonServiceListEntriesMock.mockImplementation(async (_runtime: unknown, options?: unknown) => {
      const normalizedOptions = options as { mode?: 'user' | 'system' } | undefined;
      if (normalizedOptions?.mode === 'system') {
        return [{
          serverId: 'company',
          name: 'Company',
          installed: true,
          path: '/etc/systemd/system/happier-daemon.preview.company.service',
          platform: 'linux',
          mode: 'system',
          releaseChannel: 'preview',
          label: 'happier-daemon.preview.company',
          targetMode: 'pinned',
          happierHomeDir: '/tmp/user/.happier',
          verification: 'verified',
        }];
      }
      return [];
    });

    const { maybeRunVersionGatedRuntimeMigration } = await import('./maybeRunVersionGatedRuntimeMigration');

    await expect(maybeRunVersionGatedRuntimeMigration({
      fromVersion: '0.2.2',
      toVersion: '0.2.3',
      hadLegacyCurrentInstallWithoutVersionMarkers: false,
      argv: ['repair'],
      commandPath: 'happier self migrate',
    })).resolves.toBe(false);

    expect(handleServiceRepairCliCommandMock).not.toHaveBeenCalled();
  });

  it('uses the installed CLI node path while probing the runtime migration plan after promotion', async () => {
    const observedNodePaths: string[] = [];
    resolveDaemonServiceListEntriesMock.mockImplementation(async (_runtime: unknown, options?: unknown) => {
      const normalizedOptions = options as { mode?: 'user' | 'system' } | undefined;
      if (normalizedOptions?.mode === 'user') {
        return [{
          serverId: 'company',
          name: 'Company',
          installed: true,
          path: '/tmp/user/.config/systemd/user/happier-daemon.preview.company.service',
          platform: 'linux',
          mode: 'user',
          releaseChannel: 'preview',
          label: 'happier-daemon.preview.company',
          targetMode: 'pinned',
          happierHomeDir: '/tmp/user/.happier',
          verification: 'verified',
        }];
      }
      return [];
    });
    resolveDaemonServiceCliRuntimeFromEnvMock.mockImplementation(() => {
      observedNodePaths.push(String(process.env.HAPPIER_DAEMON_SERVICE_NODE_PATH ?? ''));
      return {
        platform: 'linux',
        mode: 'user',
        systemUser: '',
        channel: 'preview',
        targetMode: 'default-following',
        instanceId: 'company',
        uid: 1000,
        userHomeDir: '/tmp/user',
        happierHomeDir: '/tmp/user/.happier',
        serverUrl: 'https://company.example.test',
        publicServerUrl: 'https://company.example.test',
        webappUrl: 'https://company.example.test',
        nodePath: process.env.HAPPIER_DAEMON_SERVICE_NODE_PATH ?? '/tmp/temp-payload',
        entryPath: '',
      };
    });

    const { maybeRunVersionGatedRuntimeMigration } = await import('./maybeRunVersionGatedRuntimeMigration');

    await expect(maybeRunVersionGatedRuntimeMigration({
      fromVersion: '0.2.2',
      toVersion: '0.2.3',
      hadLegacyCurrentInstallWithoutVersionMarkers: false,
      argv: ['repair'],
      commandPath: 'happier self migrate',
      installedRuntimeNodePath: '/opt/happier/cli/current/happier',
    })).resolves.toBe(true);

    expect(observedNodePaths).toContain('/opt/happier/cli/current/happier');
  });
});
