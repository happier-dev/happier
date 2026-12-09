import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { InstallableDependencyDescriptorSchema } from '@happier-dev/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { configurationState, concurrencyState } = vi.hoisted(() => ({
  configurationState: { happyHomeDir: '' },
  concurrencyState: {
    pauseFirstPromotion: false,
    onPromotionPaused: null as (() => void) | null,
    promotionRelease: null as Promise<void> | null,
    onPromotionCommitted: null as (() => Promise<void>) | null,
    stagedCandidateCount: 0,
    onSecondCandidateStaged: null as (() => void) | null,
  },
}));

const { downloadMock, extractRootMock, fetchReleaseMock } = vi.hoisted(() => ({
  downloadMock: vi.fn(),
  extractRootMock: vi.fn(),
  fetchReleaseMock: vi.fn(),
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    rename: vi.fn(async (from: string, to: string) => {
      const destinationParts = to.split(/[\\/]/);
      if (from.split(/[\\/]/).includes('extract') && destinationParts.at(-2) === 'bin') {
        concurrencyState.stagedCandidateCount += 1;
        if (concurrencyState.stagedCandidateCount === 2) concurrencyState.onSecondCandidateStaged?.();
      }
      if (concurrencyState.pauseFirstPromotion && destinationParts.at(-1) === 'current') {
        concurrencyState.pauseFirstPromotion = false;
        concurrencyState.onPromotionPaused?.();
        await concurrencyState.promotionRelease;
      }
      await actual.rename(from, to);
      if (destinationParts.at(-1) === 'current') {
        await concurrencyState.onPromotionCommitted?.();
      }
    }),
  };
});

vi.mock('@/configuration', () => ({
  configuration: {
    installablesRuntimeAutoUpdateCheckIntervalMs: 60_000,
    get happyHomeDir() {
      return configurationState.happyHomeDir;
    },
    get logsDir() {
      return join(configurationState.happyHomeDir, 'logs');
    },
  },
}));

vi.mock('@/agent/catalog/registry', () => ({
  readCatalogEntriesSnapshot: () => ({}),
}));

vi.mock('@happier-dev/release-runtime/github', async (importOriginal) => ({
  ...await importOriginal<typeof import('@happier-dev/release-runtime/github')>(),
  fetchGitHubLatestRelease: fetchReleaseMock,
}));

vi.mock('@happier-dev/cli-common/agents', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@happier-dev/cli-common/agents')>();
  return {
    ...actual,
    downloadGitHubReleaseAsset: downloadMock,
  };
});

vi.mock('@happier-dev/cli-common/firstPartyRuntime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@happier-dev/cli-common/firstPartyRuntime')>();
  return {
    ...actual,
    extractReleasePayloadRootFromArchive: extractRootMock,
  };
});

const tempDirs = new Set<string>();

function deferred(): Readonly<{ promise: Promise<void>; resolve: () => void }> {
  let resolve!: () => void;
  const promise = new Promise<void>((resolver) => { resolve = resolver; });
  return { promise, resolve };
}

afterEach(async () => {
  concurrencyState.pauseFirstPromotion = false;
  concurrencyState.onPromotionPaused = null;
  concurrencyState.promotionRelease = null;
  concurrencyState.onPromotionCommitted = null;
  concurrencyState.stagedCandidateCount = 0;
  concurrencyState.onSecondCandidateStaged = null;
  vi.clearAllMocks();
  await Promise.all([...tempDirs].map((dir) => rm(dir, { recursive: true, force: true })));
  tempDirs.clear();
  vi.resetModules();
});

describe('generic GitHub release binary managed source adapter', () => {
  it('updates to the current vendor release within the inventory cache interval', async () => {
    configurationState.happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-github-stable-upgrade-'));
    tempDirs.add(configurationState.happyHomeDir);
    const descriptor = InstallableDependencyDescriptorSchema.parse({
      id: 'release-upgrade', key: 'release-upgrade', kind: 'dep', version: '1', capabilityId: 'dep.release-upgrade',
      display: { name: 'Release Upgrade' }, description: 'Test release upgrade',
      source: { kind: 'github_release_binary', repo: 'acme/release-upgrade', distTag: 'latest' },
      binary: { commands: ['release-upgrade'], systemFirst: false, managedFallback: true },
      defaultPolicy: { autoInstallWhenNeeded: false, autoUpdateMode: 'notify' },
      consent: { install: 'required', update: 'required' },
    });
    const assetName = `release-upgrade-${process.platform}-${process.arch}.tar.gz`;
    const commandFilename = process.platform === 'win32' ? 'release-upgrade.exe' : 'release-upgrade';
    const stableRelease = (version: string) => ({
      tag_name: `v${version}`,
      assets: [{ name: assetName, browser_download_url: `https://example.invalid/${version}`, digest: `sha256:${'a'.repeat(64)}` }],
    });
    fetchReleaseMock.mockResolvedValue(stableRelease('1.2.3'));
    downloadMock.mockImplementation(async ({ destinationPath, url }: { destinationPath: string; url: string }) => {
      await writeFile(destinationPath, new URL(url).pathname.slice(1));
    });
    extractRootMock.mockImplementation(async ({ archivePath, extractDir }: { archivePath: string; extractDir: string }) => {
      await mkdir(join(extractDir, 'bin'), { recursive: true });
      await writeFile(join(extractDir, 'bin', commandFilename), await readFile(archivePath));
      return extractDir;
    });
    const { getGitHubReleaseBinaryRuntimeInstallableAdapter } = await import('./githubReleaseBinary');
    const adapter = await getGitHubReleaseBinaryRuntimeInstallableAdapter(descriptor);
    if (!adapter) throw new Error('Expected the managed release adapter');
    expect(await adapter.installOrUpgrade()).toMatchObject({ ok: true });
    const { getManagedBinaryDepStatus } = await import('@/capabilities/deps/managedBinary');
    let versionAtPromotion: string | null = null;
    concurrencyState.onPromotionCommitted = async () => {
      versionAtPromotion = (await getManagedBinaryDepStatus(descriptor)).installedVersion;
    };
    fetchReleaseMock.mockResolvedValue(stableRelease('1.2.4'));
    expect(await adapter.installOrUpgrade()).toMatchObject({ ok: true });
    await expect(readFile(join(configurationState.happyHomeDir, 'tools', descriptor.key, 'current', 'bin', commandFilename), 'utf8'))
      .resolves.toBe('1.2.4');
    expect(versionAtPromotion).toBe('1.2.4');

    // The executable has no usable --version output. The updater already has
    // the version of the promoted release.
    fetchReleaseMock.mockResolvedValue(stableRelease('1.2.5'));
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_001);
    try {
      await adapter.runBackgroundAutoUpdateCheck();
    } finally {
      clock.mockRestore();
    }
    const updated = await getManagedBinaryDepStatus(descriptor);
    expect(updated).toMatchObject({ installed: true, installedVersion: '1.2.5' });

    fetchReleaseMock.mockRejectedValueOnce(new Error('Vendor release lookup unavailable'));
    const failed = await adapter.installOrUpgrade();
    expect(failed).toMatchObject({ ok: false, logPath: expect.any(String) });
    expect(failed.logPath).not.toBe(updated.lastInstallLogPath);
    expect(await getManagedBinaryDepStatus(descriptor)).toMatchObject({
      installed: true, installedVersion: '1.2.5', lastInstallLogPath: failed.logPath,
    });
  });

  it('selects the Codex ACP host adapter by its installable identity without consulting Agent catalog hooks', async () => {
    const { CODEX_ACP_INSTALLABLE_DESCRIPTOR } = await import(
      '@happier-dev/plugins-codex/agent/installables/codexAcp'
    );
    const { getGitHubReleaseBinaryRuntimeInstallableAdapter } = await import('./githubReleaseBinary');

    const adapter = await getGitHubReleaseBinaryRuntimeInstallableAdapter(
      CODEX_ACP_INSTALLABLE_DESCRIPTOR,
    );

    expect(adapter?.detectCapabilityStatus).toBeTypeOf('function');
  });

  it('keeps concurrent installs isolated until their serialized promotions commit', async () => {
    configurationState.happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-github-release-adapter-'));
    tempDirs.add(configurationState.happyHomeDir);
    const descriptor = InstallableDependencyDescriptorSchema.parse({
      id: 'acme-release-tool',
      key: 'acme-release-tool',
      kind: 'dep',
      version: '1',
      capabilityId: 'dep.acme-release-tool',
      display: { name: 'Acme Release Tool' },
      description: 'Test release tool',
      source: { kind: 'github_release_binary', repo: 'acme/release-tool', distTag: 'latest' },
      binary: { commands: ['acme-release-tool'], systemFirst: true, managedFallback: true },
      defaultPolicy: { autoInstallWhenNeeded: false, autoUpdateMode: 'notify' },
      consent: { install: 'required', update: 'required' },
    });
    const promotionPaused = deferred();
    const releasePromotion = deferred();
    const secondCandidateStaged = deferred();
    const commandFilename = process.platform === 'win32' ? 'acme-release-tool.exe' : 'acme-release-tool';
    let extractedRelease = 0;

    fetchReleaseMock.mockResolvedValue({
      tag_name: 'v1.2.3',
      assets: [{
        name: `acme-release-tool-${process.platform === 'darwin' ? 'darwin' : process.platform}-${process.arch === 'arm64' ? 'arm64' : 'x86_64'}.tar.gz`,
        browser_download_url: 'https://example.invalid/acme-release-tool.tar.gz',
        digest: 'sha256:test',
      }],
    });
    downloadMock.mockImplementation(async (params: { destinationPath: string }) => {
      await writeFile(params.destinationPath, 'archive', 'utf8');
    });
    extractRootMock.mockImplementation(async (params: { extractDir: string }) => {
      extractedRelease += 1;
      const payloadRoot = join(params.extractDir, `release-${extractedRelease}`);
      await mkdir(join(payloadRoot, 'bin'), { recursive: true });
      await writeFile(join(payloadRoot, 'bin', commandFilename), `release-${extractedRelease}`, 'utf8');
      return payloadRoot;
    });
    concurrencyState.pauseFirstPromotion = true;
    concurrencyState.onPromotionPaused = promotionPaused.resolve;
    concurrencyState.promotionRelease = releasePromotion.promise;
    concurrencyState.onSecondCandidateStaged = secondCandidateStaged.resolve;

    try {
      const { getGitHubReleaseBinaryRuntimeInstallableAdapter } = await import('./githubReleaseBinary');
      const adapter = await getGitHubReleaseBinaryRuntimeInstallableAdapter(descriptor);
      expect(adapter).not.toBeNull();
      if (!adapter) return;

      const firstPromise = adapter.installOrUpgrade();
      await promotionPaused.promise;
      const secondPromise = adapter.installOrUpgrade();
      await secondCandidateStaged.promise;
      releasePromotion.resolve();

      const [first, second] = await Promise.all([firstPromise, secondPromise]);
      expect(first.ok).toBe(true);
      expect(second.ok).toBe(true);
      await expect(readFile(join(
        configurationState.happyHomeDir,
        'tools',
        'acme-release-tool',
        'current',
        'bin',
        commandFilename,
      ), 'utf8')).resolves.toBe('release-2');
    } finally {
      releasePromotion.resolve();
    }
  });
});
