import { afterEach, describe, expect, it, vi } from 'vitest';

import { resolveInstalledFirstPartyComponentPaths } from '@happier-dev/cli-common/firstPartyRuntime';
import { handleSelfCliCommand } from './self';

const {
  installVersionedPayloadMock,
  quiesceInstalledCliWindowsPayloadOwnersMock,
} = vi.hoisted(() => ({
  installVersionedPayloadMock: vi.fn(async (_options: { beforeActivate?: () => Promise<void> }) => ({
    currentVersionId: '1.2.3' as string,
    previousVersionId: null as string | null,
    hadLegacyCurrentInstallWithoutVersionMarkers: false,
  })),
  quiesceInstalledCliWindowsPayloadOwnersMock: vi.fn<(params: unknown) => Promise<void>>(async () => undefined),
}));
vi.mock('@/cli/runtime/update/restartServiceDaemonAfterUpdate', () => ({
  planServiceDaemonsRestartAfterUpdate: async () => ({ restart: null }),
}));

vi.mock('@/daemon/ownership/evaluateCurrentDaemonOwner', () => ({
  evaluateCurrentDaemonOwner: async () => null,
}));

const { maybeRunVersionGatedRuntimeMigrationMock } = vi.hoisted(() => ({
  maybeRunVersionGatedRuntimeMigrationMock: vi.fn<(params: unknown) => Promise<boolean>>(async () => false),
}));

vi.mock('@happier-dev/cli-common/firstPartyRuntime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@happier-dev/cli-common/firstPartyRuntime')>();
  return {
    ...actual,
    installVersionedPayload: installVersionedPayloadMock,
  };
});

vi.mock('./self/maybeRunVersionGatedRuntimeMigration', () => ({
  maybeRunVersionGatedRuntimeMigration: (params: unknown) => maybeRunVersionGatedRuntimeMigrationMock(params),
}));

vi.mock('@/cli/runtime/update/quiesceInstalledCliWindowsPayloadOwners', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/cli/runtime/update/quiesceInstalledCliWindowsPayloadOwners')>(),
  assertWindowsCliUpdateIsOutsideManagedProcessTree: async () => {},
  quiesceInstalledCliWindowsPayloadOwners: (params: unknown) => quiesceInstalledCliWindowsPayloadOwnersMock(params),
}));

describe('happier self __install-payload', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    installVersionedPayloadMock.mockClear();
    maybeRunVersionGatedRuntimeMigrationMock.mockReset();
    quiesceInstalledCliWindowsPayloadOwnersMock.mockReset();
  });

  it('promotes an extracted first-party payload through the shared runtime installer', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    installVersionedPayloadMock.mockImplementationOnce(async ({ beforeActivate }) => {
      expect(quiesceInstalledCliWindowsPayloadOwnersMock.mock.calls.length).toBe(0);
      await beforeActivate?.();
      return { currentVersionId: '1.2.3', previousVersionId: null, hadLegacyCurrentInstallWithoutVersionMarkers: false };
    });

    try {
      await handleSelfCliCommand({
        args: ['self', '__install-payload', '--component', 'happier-cli', '--payload-root', '/tmp/payload', '--version', '1.2.3'],
        rawArgv: ['happier', 'self', '__install-payload', '--component', 'happier-cli', '--payload-root', '/tmp/payload', '--version', '1.2.3'],
        terminalRuntime: null,
      });

      expect(installVersionedPayloadMock).toHaveBeenCalledWith({
        channel: 'stable',
        componentId: 'happier-cli',
        payloadRoot: '/tmp/payload',
        payloadRootAlreadyFiltered: true,
        processEnv: process.env,
        versionId: '1.2.3',
        selectAsDefaultReleaseChannel: true,
        beforeActivate: expect.any(Function),
      });
      expect(quiesceInstalledCliWindowsPayloadOwnersMock).toHaveBeenCalledWith({
        channel: 'stable',
        processEnv: process.env,
      });
    } finally {
      Object.defineProperty(process, 'platform', platform);
      logSpy.mockRestore();
    }
  });

  it('forwards the publicdev release ring when payload promotion is scoped to the dev lane', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    try {
      await handleSelfCliCommand({
        args: ['self', '__install-payload', '--component', 'happier-cli', '--payload-root', '/tmp/payload', '--version', '1.2.3-dev.4', '--channel', 'publicdev'],
        rawArgv: ['hdev', 'self', '__install-payload', '--component', 'happier-cli', '--payload-root', '/tmp/payload', '--version', '1.2.3-dev.4', '--channel', 'publicdev'],
        terminalRuntime: null,
      });

      expect(installVersionedPayloadMock).toHaveBeenCalledWith({
        channel: 'publicdev',
        componentId: 'happier-cli',
        payloadRoot: '/tmp/payload',
        payloadRootAlreadyFiltered: true,
        processEnv: process.env,
        versionId: '1.2.3-dev.4',
        selectAsDefaultReleaseChannel: true,
        ...(process.platform === 'win32' ? { beforeActivate: expect.any(Function) } : {}),
      });
    } finally {
      logSpy.mockRestore();
    }
  });

  it('triggers the version-gated runtime migration hook after promoting the managed CLI payload across the 0.2.3 boundary', async () => {
    installVersionedPayloadMock.mockResolvedValueOnce({
      currentVersionId: '0.2.3',
      previousVersionId: '0.2.2',
      hadLegacyCurrentInstallWithoutVersionMarkers: false,
    });
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    try {
      await handleSelfCliCommand({
        args: ['self', '__install-payload', '--component', 'happier-cli', '--payload-root', '/tmp/payload', '--version', '0.2.3'],
        rawArgv: ['happier', 'self', '__install-payload', '--component', 'happier-cli', '--payload-root', '/tmp/payload', '--version', '0.2.3'],
        terminalRuntime: null,
      });

      const installedPaths = resolveInstalledFirstPartyComponentPaths({
        componentId: 'happier-cli',
        channel: 'stable',
        processEnv: process.env,
      });

      expect(maybeRunVersionGatedRuntimeMigrationMock).toHaveBeenCalledWith({
        fromVersion: '0.2.2',
        hadLegacyCurrentInstallWithoutVersionMarkers: false,
        installedRuntimeNodePath: installedPaths.binaryPath,
        toVersion: '0.2.3',
        argv: ['repair'],
        commandPath: 'happier self migrate',
      });
    } finally {
      logSpy.mockRestore();
    }
  });

  it.each([
    ['0.2.29', '0.3.0', true], ['0.3.0', '0.3.1', false], [null, '0.3.0', false], ['0.2.28', '0.2.29', false],
  ] as const)('says after %s -> %s whether the App has to be opened once: %s', async (previousVersionId, currentVersionId, expected) => {
    installVersionedPayloadMock.mockResolvedValueOnce({ previousVersionId, currentVersionId, hadLegacyCurrentInstallWithoutVersionMarkers: false });
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await handleSelfCliCommand({ args: ['self', '__install-payload', '--component', 'happier-cli', '--payload-root', '/tmp/payload',
        '--version', currentVersionId, '--channel', 'stable'], rawArgv: [], terminalRuntime: null } as never);
      expect(logSpy.mock.calls.flat().join('\n').includes('Open the Happier App once')).toBe(expected);
    } finally {
      logSpy.mockRestore();
    }
  });

  it('skips post-promotion runtime migration when the installer owns repair', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const previousSkipMigration = process.env.HAPPIER_CLI_SKIP_INSTALL_PAYLOAD_MIGRATION;
    process.env.HAPPIER_CLI_SKIP_INSTALL_PAYLOAD_MIGRATION = '1';

    try {
      await handleSelfCliCommand({
        args: ['self', '__install-payload', '--component', 'happier-cli', '--payload-root', '/tmp/payload', '--version', '1.2.3-preview.4', '--channel', 'preview'],
        rawArgv: ['hprev', 'self', '__install-payload', '--component', 'happier-cli', '--payload-root', '/tmp/payload', '--version', '1.2.3-preview.4', '--channel', 'preview'],
        terminalRuntime: null,
      });

      expect(installVersionedPayloadMock).toHaveBeenCalledWith({
        channel: 'preview',
        componentId: 'happier-cli',
        payloadRoot: '/tmp/payload',
        payloadRootAlreadyFiltered: true,
        processEnv: process.env,
        versionId: '1.2.3-preview.4',
        selectAsDefaultReleaseChannel: true,
        ...(process.platform === 'win32' ? { beforeActivate: expect.any(Function) } : {}),
      });
      expect(maybeRunVersionGatedRuntimeMigrationMock).not.toHaveBeenCalled();
    } finally {
      if (previousSkipMigration === undefined) {
        delete process.env.HAPPIER_CLI_SKIP_INSTALL_PAYLOAD_MIGRATION;
      } else {
        process.env.HAPPIER_CLI_SKIP_INSTALL_PAYLOAD_MIGRATION = previousSkipMigration;
      }
      logSpy.mockRestore();
    }
  });
});
