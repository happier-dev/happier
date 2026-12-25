import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { writeDaemonSettingsFixture } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';

const runtimeFixture = {
  platform: 'linux' as const,
  channel: 'preview' as const,
  targetMode: 'default-following' as const,
  instanceId: 'cloud',
  uid: 1000,
  userHomeDir: '/tmp/user',
  happierHomeDir: '/tmp/user/.happier',
  serverUrl: 'https://api.happier.dev',
  publicServerUrl: 'https://api.happier.dev',
  webappUrl: 'https://app.happier.dev',
  nodePath: '/usr/bin/node',
  entryPath: '',
};

const {
  readDoctorRuntimeInventoryMock,
  resolveBackgroundServiceRepairPlanForCurrentRuntimeMock,
  resolveDaemonServiceCliRuntimeFromEnvMock,
  resolveDaemonServiceInventoryEntriesMock,
  resolveInvokerNameMock,
  validateStoredAuthTokenAgainstActiveServerMock,
} = vi.hoisted(() => ({
  readDoctorRuntimeInventoryMock: vi.fn(),
  resolveBackgroundServiceRepairPlanForCurrentRuntimeMock: vi.fn(),
  resolveDaemonServiceCliRuntimeFromEnvMock: vi.fn(),
  resolveDaemonServiceInventoryEntriesMock: vi.fn(),
  resolveInvokerNameMock: vi.fn(() => 'hprev'),
  validateStoredAuthTokenAgainstActiveServerMock: vi.fn(),
}));

vi.mock('@/auth/validateStoredAuthTokenAgainstActiveServer', () => ({
  validateStoredAuthTokenAgainstServer: (params?: unknown) =>
    validateStoredAuthTokenAgainstActiveServerMock(params),
}));

vi.mock('@/daemon/service/cli', () => ({
  resolveDaemonServiceCliRuntimeFromEnv: (params?: unknown) => resolveDaemonServiceCliRuntimeFromEnvMock(params),
  resolveDaemonServiceInventoryEntries: (params?: unknown) => resolveDaemonServiceInventoryEntriesMock(params),
}));

vi.mock('@/diagnostics/backgroundServiceRepair/resolveBackgroundServiceRepairPlanForCurrentRuntime', () => ({
  resolveBackgroundServiceRepairPlanForCurrentRuntime: (params?: unknown) =>
    resolveBackgroundServiceRepairPlanForCurrentRuntimeMock(params),
}));

vi.mock('@/doctor/inv/runtime', () => ({
  readDoctorRuntimeInventory: () => readDoctorRuntimeInventoryMock(),
}));

vi.mock('@/cli/runtime/resolveInvokerName', () => ({
  resolveInvokerName: () => resolveInvokerNameMock(),
}));

describe('resolveDoctorRepairReport', () => {
  const envScope = createEnvKeyScope(['HAPPIER_HOME_DIR']);

  afterEach(() => {
    envScope.restore();
    reloadConfiguration();
    resolveDaemonServiceCliRuntimeFromEnvMock.mockReset();
    resolveDaemonServiceInventoryEntriesMock.mockReset();
    resolveBackgroundServiceRepairPlanForCurrentRuntimeMock.mockReset();
    readDoctorRuntimeInventoryMock.mockReset();
    resolveInvokerNameMock.mockClear();
    validateStoredAuthTokenAgainstActiveServerMock.mockReset();
    vi.resetModules();
  });

  it('reads the installed CLI version and does not infer machine registration from a local id', async () => {
    await withTempDir('doctor-repair-cli-version-binary-path-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir });
      reloadConfiguration();

      const binaryPath = join(homeDir, 'cli-preview', 'current', 'happier');
      mkdirSync(join(homeDir, 'cli-preview', 'current'), { recursive: true });
      writeFileSync(binaryPath, '#!/bin/sh\necho 9.9.9-preview\n', 'utf8');
      chmodSync(binaryPath, 0o755);

      await writeDaemonSettingsFixture(homeDir, {
        activeServerId: 'other',
        machineIdByServerId: { cloud: 'machine-local-only' },
        machineIdConfirmedByServerByServerId: {},
        lastTokenSubByServerId: { cloud: 'account-local' },
        servers: {
          other: {
            id: 'other',
            name: 'Other Home',
            serverUrl: 'https://other.example.test',
            webappUrl: 'https://other.example.test',
            createdAt: 0,
            updatedAt: 0,
            lastUsedAt: 0,
          },
          cloud: {
            id: 'cloud',
            name: 'Happier Cloud',
            serverUrl: 'https://api.happier.dev',
            webappUrl: 'https://app.happier.dev',
            createdAt: 0,
            updatedAt: 0,
            lastUsedAt: 0,
          },
        },
      });
      reloadConfiguration();
      const { writeCredentialsTokenOnly } = await import('@/persistence');
      await writeCredentialsTokenOnly({ token: 'other-token' });
      mkdirSync(join(homeDir, 'servers', 'cloud'), { recursive: true });
      writeFileSync(
        join(homeDir, 'servers', 'cloud', 'access.key'),
        JSON.stringify({ token: 'stored-token' }),
        'utf8',
      );

      validateStoredAuthTokenAgainstActiveServerMock.mockResolvedValue({ state: 'valid', httpStatus: 200 });

      resolveDaemonServiceCliRuntimeFromEnvMock.mockReturnValue(runtimeFixture);
      resolveBackgroundServiceRepairPlanForCurrentRuntimeMock.mockResolvedValue({
        runtime: runtimeFixture,
        plan: {
          currentReleaseChannel: 'preview',
          existingServices: [],
          actions: [],
          manualWarnings: [],
        },
      });
      resolveDaemonServiceInventoryEntriesMock.mockResolvedValue([]);
      readDoctorRuntimeInventoryMock.mockResolvedValue({
        settings: {
          schemaVersion: 5,
          onboardingCompleted: false,
          activeServerId: 'cloud',
          servers: {
            cloud: {
              id: 'cloud',
              name: 'Happier Cloud',
              serverUrl: 'https://api.happier.dev',
              publicServerUrl: 'https://api.happier.dev',
              webappUrl: 'https://app.happier.dev',
              createdAt: 0,
              updatedAt: 0,
              lastUsedAt: 0,
            },
          },
        },
        credentials: null,
        daemonStatus: {
          server: {
            activeServerId: 'cloud',
            serverUrl: 'https://api.happier.dev',
            localServerUrl: 'http://127.0.0.1:3005',
            publicServerUrl: 'https://api.happier.dev',
            webappUrl: 'https://app.happier.dev',
            comparableKey: 'https://api.happier.dev',
          },
          daemon: {
            running: false,
            pid: 1234,
            httpPort: 3005,
            startedWithCliVersion: '9.9.9-preview',
            startedWithPublicReleaseChannel: 'preview',
            startupSource: 'background-service',
            serviceManaged: true,
            serviceLabel: 'com.happier.cli.daemon.preview.default',
            binaryPath,
          },
          service: {
            installed: true,
            running: false,
          },
          auth: {
            authenticated: true,
            machineRegistered: true,
            machineId: 'machine_1',
            needsAuth: false,
            accountId: 'acct_1',
          },
        },
        installations: {
          activeInvocation: null,
          installations: [],
        },
        services: {
          services: [],
        },
        warnings: [],
        localRelays: {
          relays: [],
        },
      });

      const { resolveDoctorRepairReport } = await import('./resolveDoctorRepairReport');
      const result = await resolveDoctorRepairReport({
        preferredMode: 'user',
        systemUser: 'tester',
        targetServerId: 'cloud',
      });

      expect(result.report.currentCli.binaryPath).toBe(binaryPath);
      expect(result.report.currentCli.version).toBe('9.9.9-preview');
      expect(result.report.authProfiles).toEqual(expect.arrayContaining([
        expect.objectContaining({
          serverId: 'cloud',
          credentialState: 'valid',
          machineRegistered: false,
        }),
      ]));
      expect(result.report.findings).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: 'machine_not_registered_for_profile' }),
      ]));
      expect(readDoctorRuntimeInventoryMock).toHaveBeenCalledTimes(1);
      expect(validateStoredAuthTokenAgainstActiveServerMock).toHaveBeenCalledWith({
        baseUrl: 'https://api.happier.dev',
        token: 'stored-token',
      });
    });
  });

  it('recognizes a running alpha daemon as the alpha CLI that started it', async () => {
    await withTempDir('doctor-repair-alpha-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir });
      reloadConfiguration();
      const { configuration } = await import('@/configuration');
      const alphaRuntime = { ...runtimeFixture, channel: 'alpha' as const, happierHomeDir: homeDir };
      resolveDaemonServiceCliRuntimeFromEnvMock.mockReturnValue(alphaRuntime);
      resolveBackgroundServiceRepairPlanForCurrentRuntimeMock.mockResolvedValue({
        runtime: alphaRuntime,
        plan: { currentReleaseChannel: 'alpha', existingServices: [], actions: [], manualWarnings: [] },
      });
      resolveDaemonServiceInventoryEntriesMock.mockResolvedValue([]);
      // `readDaemonStatusSnapshot` copies this channel from the alpha daemon's own state file.
      readDoctorRuntimeInventoryMock.mockResolvedValue({
        settings: { servers: {} },
        credentials: null,
        daemonStatus: {
          server: {
            activeServerId: 'cloud', serverUrl: 'https://api.happier.dev', localServerUrl: null,
            publicServerUrl: 'https://api.happier.dev', webappUrl: 'https://app.happier.dev', comparableKey: null,
          },
          daemon: {
            running: true, healthy: true, pid: 1234, httpPort: 3005,
            startedWithCliVersion: configuration.currentCliVersion, startedWithPublicReleaseChannel: 'alpha',
            startupSource: 'background-service', serviceManaged: true, serviceLabel: 'happier-alpha-daemon.default',
          },
          service: { installed: true, running: true },
          auth: { authenticated: false, credentialState: 'missing', machineRegistered: false, machineId: null, needsAuth: true, accountId: null },
        },
        installations: { activeInvocation: null, installations: [] },
        services: { services: [] },
        warnings: [],
        localRelays: { relays: [] },
      });

      const { resolveDoctorRepairReport } = await import('./resolveDoctorRepairReport');
      const { report } = await resolveDoctorRepairReport({ preferredMode: 'user', systemUser: 'tester' });

      expect(report.currentCli).toMatchObject({ releaseChannel: 'alpha', shim: 'halpha' });
      expect(report.currentlyRunning).toMatchObject([{ startedWithReleaseChannel: 'alpha', matchesCurrentCli: true }]);
      expect(report.findings.map((finding) => finding.kind)).not.toContain('running_daemon_cli_mismatch');
    });
  });
});
