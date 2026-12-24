import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const {
  ensureJavaScriptRuntimeExecutableMock,
  discoverInstalledDaemonServiceEntriesMock,
  resolveDaemonServiceRuntimeTargetMock,
  planDaemonServiceInstallMock,
  applyDaemonServiceInstallPlanMock,
  isBunMock,
  readDefaultManagedReleaseChannelMock,
  resolveDesiredShimTargetsMock,
  resolveInstalledFirstPartyComponentPathsMock,
} = vi.hoisted(() => ({
  ensureJavaScriptRuntimeExecutableMock: vi.fn(async () => '/managed/node'),
  discoverInstalledDaemonServiceEntriesMock: vi.fn(async () => []),
  resolveDaemonServiceRuntimeTargetMock: vi.fn(() => ({
    nodePath: '/managed/node',
    entryPath: '/opt/happier/package-dist/index.mjs',
  })),
  planDaemonServiceInstallMock: vi.fn(() => ({ files: [], commands: [] })),
  applyDaemonServiceInstallPlanMock: vi.fn(async () => undefined),
  isBunMock: vi.fn(() => true),
  readDefaultManagedReleaseChannelMock: vi.fn(async () => 'stable'),
  resolveDesiredShimTargetsMock: vi.fn(async (): Promise<Array<{ shimPath: string; binaryPath: string }>> => []),
  resolveInstalledFirstPartyComponentPathsMock: vi.fn(() => ({ shimPaths: [] })),
}));

vi.mock('@/packagedRuntime/js/ensureJavaScriptRuntimeExecutable', () => ({
  ensureJavaScriptRuntimeExecutable: ensureJavaScriptRuntimeExecutableMock,
}));

vi.mock('./runtimeTarget', () => ({
  resolveDaemonServiceRuntimeTarget: resolveDaemonServiceRuntimeTargetMock,
}));

vi.mock('./discoverInstalledDaemonServiceEntries', () => ({
  discoverInstalledDaemonServiceEntries: discoverInstalledDaemonServiceEntriesMock,
}));

vi.mock('./plan', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./plan')>();
  return {
    ...actual,
    planDaemonServiceInstall: planDaemonServiceInstallMock,
  };
});

vi.mock('./apply', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./apply')>();
  return {
    ...actual,
    applyDaemonServiceInstallPlan: applyDaemonServiceInstallPlanMock,
  };
});

vi.mock('@/utils/runtime', () => ({
  isBun: isBunMock,
}));

vi.mock('@happier-dev/cli-common/firstPartyRuntime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@happier-dev/cli-common/firstPartyRuntime')>();
  return {
    ...actual,
    readDefaultManagedReleaseChannel: readDefaultManagedReleaseChannelMock,
    resolveDesiredShimTargets: resolveDesiredShimTargetsMock,
    resolveInstalledFirstPartyComponentPaths: resolveInstalledFirstPartyComponentPathsMock,
  };
});

describe('installDaemonService runtime resolution', () => {
  afterEach(() => {
    ensureJavaScriptRuntimeExecutableMock.mockReset();
    ensureJavaScriptRuntimeExecutableMock.mockResolvedValue('/managed/node');
    discoverInstalledDaemonServiceEntriesMock.mockReset();
    discoverInstalledDaemonServiceEntriesMock.mockResolvedValue([]);
    resolveDaemonServiceRuntimeTargetMock.mockReset();
    resolveDaemonServiceRuntimeTargetMock.mockReturnValue({
      nodePath: '/managed/node',
      entryPath: '/opt/happier/package-dist/index.mjs',
    });
    planDaemonServiceInstallMock.mockReset();
    planDaemonServiceInstallMock.mockReturnValue({ files: [], commands: [] });
    applyDaemonServiceInstallPlanMock.mockReset();
    applyDaemonServiceInstallPlanMock.mockResolvedValue(undefined);
    isBunMock.mockReset();
    isBunMock.mockReturnValue(true);
    readDefaultManagedReleaseChannelMock.mockReset();
    readDefaultManagedReleaseChannelMock.mockResolvedValue('stable');
    resolveDesiredShimTargetsMock.mockReset();
    resolveDesiredShimTargetsMock.mockResolvedValue([]);
    resolveInstalledFirstPartyComponentPathsMock.mockReset();
    resolveInstalledFirstPartyComponentPathsMock.mockReturnValue({ shimPaths: [] });
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('resolves a node runtime even when the parent process is bun-hosted', async () => {
    const { installDaemonService } = await import('./installer');

    await installDaemonService({
      platform: 'linux',
      uid: 123,
      userHomeDir: '/home/test',
      happierHomeDir: '/home/test/.happier',
      instanceId: 'cloud',
      runCommands: false,
    });

    expect(ensureJavaScriptRuntimeExecutableMock).toHaveBeenCalledWith({
      isBunRuntime: false,
      currentExecPath: process.execPath,
      processEnv: process.env,
    });
    expect(resolveDaemonServiceRuntimeTargetMock).toHaveBeenCalledWith(
      expect.objectContaining({
        runtimeExecutable: '/managed/node',
      }),
    );
  });

  it('uses the managed default release-channel shim for default-following installs', async () => {
    readDefaultManagedReleaseChannelMock.mockResolvedValueOnce('publicdev');
    resolveDesiredShimTargetsMock.mockResolvedValueOnce([{ shimPath: process.execPath, binaryPath: '/managed/happier' }]);

    const { installDaemonService } = await import('./installer');

    await installDaemonService({
      platform: 'linux',
      uid: 123,
      userHomeDir: '/home/test',
      happierHomeDir: '/home/test/.happier',
      instanceId: 'cloud',
      targetMode: 'default-following',
      runCommands: false,
    });

    expect(readDefaultManagedReleaseChannelMock).toHaveBeenCalledWith({
      processEnv: process.env,
    });
    expect(resolveDesiredShimTargetsMock).toHaveBeenCalledWith({
      componentId: 'happier-daemon',
      channel: 'publicdev',
      processEnv: process.env,
    });
    expect(resolveDaemonServiceRuntimeTargetMock).toHaveBeenCalledWith({
      currentExecPath: process.execPath,
      explicitNodePath: process.execPath,
    });
    expect(ensureJavaScriptRuntimeExecutableMock).not.toHaveBeenCalled();
  });

  it('uses the selected managed release-channel shim for pinned installs', async () => {
    resolveDesiredShimTargetsMock.mockResolvedValueOnce([{ shimPath: process.execPath, binaryPath: '/managed/hprev' }]);

    const { previewDaemonServiceInstall } = await import('./installer');

    await previewDaemonServiceInstall({
      platform: 'linux',
      uid: 123,
      userHomeDir: '/home/test',
      happierHomeDir: '/home/test/.happier',
      channel: 'preview',
      targetMode: 'pinned',
      instanceId: 'qa_win_retry_profile',
      activeServerId: 'qa_win_retry_profile',
    });

    expect(resolveDesiredShimTargetsMock).toHaveBeenCalledWith({
      componentId: 'happier-daemon',
      channel: 'preview',
      processEnv: process.env,
    });
    expect(resolveDaemonServiceRuntimeTargetMock).toHaveBeenCalledWith({
      currentExecPath: process.execPath,
      explicitNodePath: process.execPath,
    });
    expect(ensureJavaScriptRuntimeExecutableMock).not.toHaveBeenCalled();
  });

  it('projects the canonical normalized Iroh relay configuration into the install plan', async () => {
    const previousPolicy = process.env.HAPPIER_IROH_RELAY_POLICY;
    const previousUrls = process.env.HAPPIER_IROH_RELAY_URLS;
    process.env.HAPPIER_IROH_RELAY_POLICY = ' AUTOMATIC ';
    process.env.HAPPIER_IROH_RELAY_URLS = 'https://relay-b.example, https://relay-a.example';

    try {
      const { previewDaemonServiceInstall } = await import('./installer');
      await previewDaemonServiceInstall({
        platform: 'linux',
        uid: 123,
        userHomeDir: '/home/test',
        happierHomeDir: '/home/test/.happier',
        channel: 'stable',
        targetMode: 'default-following',
        instanceId: 'default',
      });

      expect(planDaemonServiceInstallMock).toHaveBeenCalledWith(expect.objectContaining({
        irohRelayConfig: {
          relayPolicy: 'automatic',
          relayUrls: ['https://relay-a.example', 'https://relay-b.example'],
          explicitlyConfigured: true,
        },
      }));
    } finally {
      if (previousPolicy === undefined) delete process.env.HAPPIER_IROH_RELAY_POLICY;
      else process.env.HAPPIER_IROH_RELAY_POLICY = previousPolicy;
      if (previousUrls === undefined) delete process.env.HAPPIER_IROH_RELAY_URLS;
      else process.env.HAPPIER_IROH_RELAY_URLS = previousUrls;
    }
  });

  it('projects an explicit Standard-only application carrier choice into the install plan', async () => {
    const previous = process.env.HAPPIER_HOME_CARRIER_POLICY;
    process.env.HAPPIER_HOME_CARRIER_POLICY = ' STANDARD_ONLY ';
    try {
      const { previewDaemonServiceInstall } = await import('./installer');
      await previewDaemonServiceInstall({
        platform: 'linux',
        uid: 123,
        userHomeDir: '/home/test',
        happierHomeDir: '/home/test/.happier',
        channel: 'stable',
        targetMode: 'default-following',
        instanceId: 'default',
      });

      expect(planDaemonServiceInstallMock).toHaveBeenCalledWith(expect.objectContaining({
        homeCarrierEligibility: 'standard_only',
      }));
    } finally {
      if (previous === undefined) delete process.env.HAPPIER_HOME_CARRIER_POLICY;
      else process.env.HAPPIER_HOME_CARRIER_POLICY = previous;
    }
  });

  it('projects the private CA file of this shell into the install plan', async () => {
    vi.stubEnv('NODE_EXTRA_CA_CERTS', '/etc/company/root.pem');
    try {
      const { previewDaemonServiceInstall } = await import('./installer');
      await previewDaemonServiceInstall({ platform: 'linux', uid: 123, userHomeDir: '/home/test', happierHomeDir: '/home/test/.happier',
        channel: 'stable', targetMode: 'default-following', instanceId: 'default' });
      expect(planDaemonServiceInstallMock).toHaveBeenCalledWith(expect.objectContaining({ extraCaCertificatesPath: '/etc/company/root.pem' }));
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('rejects an invalid Iroh relay combination before planning an install', async () => {
    const previousPolicy = process.env.HAPPIER_IROH_RELAY_POLICY;
    const previousUrls = process.env.HAPPIER_IROH_RELAY_URLS;
    process.env.HAPPIER_IROH_RELAY_POLICY = 'disabled';
    process.env.HAPPIER_IROH_RELAY_URLS = 'https://relay.example';

    try {
      const { previewDaemonServiceInstall } = await import('./installer');
      await expect(previewDaemonServiceInstall({
        platform: 'linux',
        uid: 123,
        userHomeDir: '/home/test',
        happierHomeDir: '/home/test/.happier',
        channel: 'stable',
        targetMode: 'default-following',
        instanceId: 'default',
      })).rejects.toThrow(/cannot be combined/u);
      expect(planDaemonServiceInstallMock).not.toHaveBeenCalled();
    } finally {
      if (previousPolicy === undefined) delete process.env.HAPPIER_IROH_RELAY_POLICY;
      else process.env.HAPPIER_IROH_RELAY_POLICY = previousPolicy;
      if (previousUrls === undefined) delete process.env.HAPPIER_IROH_RELAY_URLS;
      else process.env.HAPPIER_IROH_RELAY_URLS = previousUrls;
    }
  });

  it('uses the persisted default release channel when daemon service install has no explicit channel', async () => {
    const previousHomeDir = process.env.HAPPIER_HOME_DIR;
    const previousReleaseEnv = {
      HAPPIER_DAEMON_SERVICE_CHANNEL: process.env.HAPPIER_DAEMON_SERVICE_CHANNEL,
      HAPPIER_PUBLIC_RELEASE_CHANNEL: process.env.HAPPIER_PUBLIC_RELEASE_CHANNEL,
      HAPPIER_RELEASE_CHANNEL: process.env.HAPPIER_RELEASE_CHANNEL,
      HAPPIER_RELEASE_RING: process.env.HAPPIER_RELEASE_RING,
    };
    const homeDir = mkdtempSync(join(tmpdir(), 'happier-service-default-channel-'));
    process.env.HAPPIER_HOME_DIR = homeDir;
    delete process.env.HAPPIER_DAEMON_SERVICE_CHANNEL;
    delete process.env.HAPPIER_PUBLIC_RELEASE_CHANNEL;
    delete process.env.HAPPIER_RELEASE_CHANNEL;
    delete process.env.HAPPIER_RELEASE_RING;
    writeFileSync(
      join(homeDir, 'default-cli-release-channel.json'),
      `${JSON.stringify({ releaseChannel: 'publicdev' })}\n`,
      'utf8',
    );

    try {
      const { previewDaemonServiceInstall } = await import('./installer');

      await previewDaemonServiceInstall({
        platform: 'linux',
        uid: 123,
        userHomeDir: '/home/test',
        happierHomeDir: '/home/test/.happier',
        instanceId: 'cloud',
        targetMode: 'pinned',
      });

      expect(planDaemonServiceInstallMock).toHaveBeenCalledWith(expect.objectContaining({
        channel: 'publicdev',
      }));
    } finally {
      if (previousHomeDir === undefined) {
        delete process.env.HAPPIER_HOME_DIR;
      } else {
        process.env.HAPPIER_HOME_DIR = previousHomeDir;
      }
      for (const [key, value] of Object.entries(previousReleaseEnv)) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
      rmSync(homeDir, { recursive: true, force: true });
    }
  });
});
