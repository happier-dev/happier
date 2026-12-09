import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { configurationState } = vi.hoisted(() => ({
  configurationState: {
    happyHomeDir: '',
  },
}));

const { downloadMock, extractRootMock, platformState } = vi.hoisted(() => ({
  downloadMock: vi.fn(),
  extractRootMock: vi.fn(),
  platformState: {
    platform: 'linux' as NodeJS.Platform,
    arch: 'x64',
  },
}));

const { failingRenameTargets, concurrencyState } = vi.hoisted(() => ({
  failingRenameTargets: new Map<string, number>(),
  concurrencyState: {
    pauseFirstPromotion: false,
    onPromotionPaused: null as (() => void) | null,
    promotionRelease: null as Promise<void> | null,
    stagedCandidateCount: 0,
    onSecondCandidateStaged: null as (() => void) | null,
  },
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();

  return {
    ...actual,
    rename: vi.fn(async (from: string, to: string) => {
      if (from.split(/[\\/]/).includes('extract') && /(?:^|[\\/])(?:next|candidate)$/.test(to)) {
        concurrencyState.stagedCandidateCount += 1;
        if (concurrencyState.stagedCandidateCount === 2) concurrencyState.onSecondCandidateStaged?.();
      }
      if (concurrencyState.pauseFirstPromotion && /(?:^|[\\/])current$/.test(to)) {
        concurrencyState.pauseFirstPromotion = false;
        concurrencyState.onPromotionPaused?.();
        await concurrencyState.promotionRelease;
      }
      const remainingFailures = failingRenameTargets.get(to) ?? 0;
      if (remainingFailures > 0) {
        if (remainingFailures === 1) {
          failingRenameTargets.delete(to);
        } else {
          failingRenameTargets.set(to, remainingFailures - 1);
        }
        const error = new Error(`EXDEV: mocked promotion failure, rename '${from}' -> '${to}'`) as NodeJS.ErrnoException;
        error.code = 'EXDEV';
        throw error;
      }
      return await actual.rename(from, to);
    }),
  };
});

vi.mock('@/configuration', () => ({
  configuration: {
    get happyHomeDir() {
      return configurationState.happyHomeDir;
    },
    get logsDir() {
      return `${configurationState.happyHomeDir}/logs`;
    },
  },
}));

vi.mock('@happier-dev/cli-common/agents', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@happier-dev/cli-common/agents')>();
  return {
    ...actual,
    downloadGitHubReleaseAsset: downloadMock,
  };
});

vi.mock('@happier-dev/release-runtime/archiveExtraction', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@happier-dev/release-runtime/archiveExtraction')>();
  return {
    ...actual,
    extractArchivePayloadToDirectory: extractRootMock,
  };
});

const tempDirs = new Set<string>();

async function makeTempHome(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'happier-cft-test-'));
  tempDirs.add(dir);
  return dir;
}

function pinnedAsset(platform: 'linux-x64') {
  return {
    'linux-x64': {
      archiveUrl: 'https://storage.googleapis.com/chrome-for-testing-public/127.0.6533.88/linux64/chrome-linux64.zip',
      integrityDigest: `sha256:${'b'.repeat(64)}`,
      executableSubpath: 'chrome-linux64/chrome',
    },
  }[platform];
}

beforeEach(() => {
  vi.clearAllMocks();
  platformState.platform = 'linux';
  platformState.arch = 'x64';
});

afterEach(async () => {
  failingRenameTargets.clear();
  concurrencyState.pauseFirstPromotion = false;
  concurrencyState.onPromotionPaused = null;
  concurrencyState.promotionRelease = null;
  concurrencyState.stagedCandidateCount = 0;
  concurrencyState.onSecondCandidateStaged = null;
  for (const dir of tempDirs) {
    await rm(dir, { recursive: true, force: true });
  }
  tempDirs.clear();
  vi.resetModules();
});

function deferred(): Readonly<{ promise: Promise<void>; resolve: () => void }> {
  let resolve!: () => void;
  const promise = new Promise<void>((resolver) => { resolve = resolver; });
  return { promise, resolve };
}

describe('chromium-for-testing managed source adapter', () => {
  it('acquires the platform archive from the vendor Stable channel metadata', async () => {
    configurationState.happyHomeDir = await makeTempHome();
    const version = '2089.2.0.1';
    const archiveUrl = `https://storage.googleapis.com/chrome-for-testing-public/${version}/linux64/chrome-linux64.zip`;
    const fetchVendor = vi.fn(async (url: string | URL | Request) => {
      expect(String(url)).toBe('https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json');
      return Response.json({ channels: {
        Stable: { version, downloads: { chrome: [{ platform: 'linux64', url: archiveUrl }] } },
        Beta: { version: '2090.0.0.1', downloads: { chrome: [] } },
      } });
    });
    vi.stubGlobal('fetch', fetchVendor);
    downloadMock.mockImplementation(async ({ destinationPath, onArchiveSha256 }: {
      destinationPath: string; onArchiveSha256: (digest: string) => void;
    }) => {
      await writeFile(destinationPath, 'stable-release-fixture');
      onArchiveSha256(`sha256:${'a'.repeat(64)}`);
    });
    extractRootMock.mockImplementation(async ({ extractDir }: { extractDir: string }) => {
      const root = join(extractDir, 'chrome-linux64');
      await mkdir(root, { recursive: true });
      await writeFile(join(root, 'chrome'), '#!/bin/sh\necho chrome');
    });
    try {
      const { installChromiumForTesting } = await import('./chromiumForTesting');
      await expect(installChromiumForTesting({ platform: 'linux', arch: 'x64' }))
        .resolves.toMatchObject({ ok: true, pinnedVersion: version });
      expect(downloadMock).toHaveBeenCalledWith(expect.objectContaining({
        url: archiveUrl, verifyGoogleStorageChecksum: true, officialHosts: ['storage.googleapis.com'],
      }));
    } finally { vi.unstubAllGlobals(); }
  });

  it.skipIf(process.platform !== 'linux' || process.arch !== 'x64')(
    'reviews the Chrome Stable patch update, verifies it on apply, and then omits it',
    async () => {
      configurationState.happyHomeDir = await makeTempHome();
      const { installChromiumForTesting, resolveInstalledChromiumForTesting } = await import('./chromiumForTesting');
      const { prepareMachineSetupUpdatesPlanV1 } = await import('@/machines/setup/machineSetupUpdatesAction');
      const { applyMachineSetupUpdates } = await import('@/machines/setup/applyMachineSetup');
      const installed = '2089.2.0.9';
      const stable = '2089.2.0.10';
      let upstream = installed;
      const archive = (version: string) => `https://storage.googleapis.com/chrome-for-testing-public/${version}/linux64/chrome-linux64.zip`;
      const fetchVendor = vi.fn(async () => Response.json({
        channels: { Stable: { version: upstream, downloads: { chrome: [{ platform: 'linux64', url: archive(upstream) }] } } },
      }));
      vi.stubGlobal('fetch', fetchVendor);
      downloadMock.mockImplementation(async ({ destinationPath, onArchiveSha256 }) => {
        await writeFile(destinationPath, upstream);
        onArchiveSha256(`sha256:${'a'.repeat(64)}`);
      });
      extractRootMock.mockImplementation(async ({ extractDir }) => {
        await mkdir(join(extractDir, 'chrome-linux64'), { recursive: true });
        await writeFile(join(extractDir, 'chrome-linux64', 'chrome'), upstream);
      });
      try {
        expect(await installChromiumForTesting()).toMatchObject({ ok: true, pinnedVersion: installed });
        upstream = stable;
        fetchVendor.mockClear();
        downloadMock.mockClear();
        const signal = new AbortController().signal;
        const check = () => prepareMachineSetupUpdatesPlanV1({
          machineId: 'machine', scope: 'all', signal,
          runNative: async () => ({ code: 127, stdout: '', stderr: '' }),
        });
        const reviewed = await check();
        expect(fetchVendor).toHaveBeenCalled();
        expect(downloadMock).not.toHaveBeenCalled();
        expect(reviewed.observation).toMatchObject({ pendingAll: 1 });
        expect(reviewed.plan?.steps).toMatchObject([{ kind: 'chromeForTestingArchive', updateTo: stable }]);
        if (!reviewed.plan) throw new Error('Missing reviewed update');
        const apply = () => applyMachineSetupUpdates({
          homeId: 'home', machineId: 'machine', requesterAccountId: 'requester',
          userHomeDirectory: configurationState.happyHomeDir, isCurrent: async () => true,
          plan: reviewed.plan!, signal,
          operation: { actionRequestId: 'chrome-update', signal,
            operationOwnerUpdate: { update() {} }, operationProgress: { update() {} } },
          environmentIo: {
            async resolveTool() { throw new Error('Chrome uses its managed archive'); },
            async run() { throw new Error('Chrome uses its managed archive'); },
          },
        });
        upstream = '2089.2.0.11';
        expect(await apply()).toMatchObject({ ok: false });
        expect(downloadMock).not.toHaveBeenCalled();
        upstream = stable;
        expect(await apply()).toMatchObject({ ok: true });
        expect(downloadMock).toHaveBeenCalledWith(expect.objectContaining({
          url: archive(stable), verifyGoogleStorageChecksum: true,
        }));
        expect(await resolveInstalledChromiumForTesting()).toMatchObject({ pinnedVersion: stable });
        expect((await check()).plan?.steps ?? []).toEqual([]);
      } finally { vi.unstubAllGlobals(); }
    },
  );

  it('downloads the pinned archive digest-verified, unpacks, and promotes an executable into current', async () => {
    configurationState.happyHomeDir = await makeTempHome();
    const mod = await import('./chromiumForTesting').catch(() => null);

    expect(mod?.installChromiumForTesting).toBeTypeOf('function');
    if (!mod?.installChromiumForTesting) return;

    const asset = pinnedAsset('linux-x64');

    // Simulate the downloader writing the archive bytes, and the extractor preserving the
    // archive-root-relative Chrome wrapper directory declared by the pinned descriptor.
    downloadMock.mockImplementation(async (params: { destinationPath: string; digest?: string | null }) => {
      expect(params.digest).toBe(asset.integrityDigest);
      await writeFile(params.destinationPath, 'fake-archive-bytes');
    });
    extractRootMock.mockImplementation(async (params: { extractDir: string }) => {
      const payloadRoot = join(params.extractDir, 'chrome-linux64');
      const { mkdir, writeFile: write } = await import('node:fs/promises');
      await mkdir(payloadRoot, { recursive: true });
      await write(join(payloadRoot, 'chrome'), '#!/bin/sh\necho chrome');
    });

    const result = await mod.installChromiumForTesting({
      platform: 'linux',
      arch: 'x64',
      asset,
      pinnedVersion: '127.0.6533.88',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    await expect(access(result.executablePath, fsConstants.F_OK)).resolves.toBeUndefined();
    expect(result.executablePath.includes('current')).toBe(true);
  });

  it('keeps concurrent installs isolated until their serialized promotions commit', async () => {
    configurationState.happyHomeDir = await makeTempHome();
    const mod = await import('./chromiumForTesting');
    const asset = pinnedAsset('linux-x64');
    const promotionPaused = deferred();
    const releasePromotion = deferred();
    const secondCandidateStaged = deferred();
    let extractedRelease = 0;

    downloadMock.mockImplementation(async (params: { destinationPath: string }) => {
      await writeFile(params.destinationPath, 'fake-archive-bytes');
    });
    extractRootMock.mockImplementation(async (params: { extractDir: string }) => {
      extractedRelease += 1;
      const payloadRoot = join(params.extractDir, 'chrome-linux64');
      await mkdir(payloadRoot, { recursive: true });
      await writeFile(join(payloadRoot, 'chrome'), `release-${extractedRelease}`, 'utf8');
    });
    concurrencyState.pauseFirstPromotion = true;
    concurrencyState.onPromotionPaused = promotionPaused.resolve;
    concurrencyState.promotionRelease = releasePromotion.promise;
    concurrencyState.onSecondCandidateStaged = secondCandidateStaged.resolve;

    try {
      const firstPromise = mod.installChromiumForTesting({
        platform: 'linux',
        arch: 'x64',
        asset,
        pinnedVersion: '127.0.6533.88',
      });
      await promotionPaused.promise;
      const secondPromise = mod.installChromiumForTesting({
        platform: 'linux',
        arch: 'x64',
        asset,
        pinnedVersion: '127.0.6533.88',
      });
      await secondCandidateStaged.promise;
      releasePromotion.resolve();

      const [first, second] = await Promise.all([firstPromise, secondPromise]);
      expect(first.ok).toBe(true);
      expect(second.ok).toBe(true);
      await expect(readFile(join(configurationState.happyHomeDir, 'tools', 'browser-chromium', 'current', 'chrome-linux64', 'chrome'), 'utf8'))
        .resolves.toBe('release-2');
    } finally {
      releasePromotion.resolve();
    }
  });

  it('fails closed when the pinned digest is missing (external-artifact remainder), writing no current', async () => {
    configurationState.happyHomeDir = await makeTempHome();
    const mod = await import('./chromiumForTesting').catch(() => null);

    expect(mod?.installChromiumForTesting).toBeTypeOf('function');
    if (!mod?.installChromiumForTesting) return;

    const result = await mod.installChromiumForTesting({
      platform: 'linux',
      arch: 'x64',
      asset: {
        archiveUrl: 'https://storage.googleapis.com/chrome-for-testing-public/127.0.6533.88/linux64/chrome-linux64.zip',
        integrityDigest: null,
        executableSubpath: 'chrome-linux64/chrome',
      },
      pinnedVersion: '127.0.6533.88',
    });

    expect(result.ok).toBe(false);
    expect(downloadMock).not.toHaveBeenCalled();
    const currentDir = join(configurationState.happyHomeDir, 'tools', 'browser-chromium', 'current');
    await expect(access(currentDir, fsConstants.F_OK)).rejects.toThrow();
  });

  it('fails closed when the downloaded archive digest does not match (no current promoted)', async () => {
    configurationState.happyHomeDir = await makeTempHome();
    const mod = await import('./chromiumForTesting').catch(() => null);

    expect(mod?.installChromiumForTesting).toBeTypeOf('function');
    if (!mod?.installChromiumForTesting) return;

    // The download helper throws on checksum mismatch (mirrors downloadGitHubReleaseAsset).
    downloadMock.mockRejectedValue(new Error('[github-release] checksum verification failed'));

    const result = await mod.installChromiumForTesting({
      platform: 'linux',
      arch: 'x64',
      asset: pinnedAsset('linux-x64'),
      pinnedVersion: '127.0.6533.88',
    });

    expect(result.ok).toBe(false);
    const currentDir = join(configurationState.happyHomeDir, 'tools', 'browser-chromium', 'current');
    await expect(access(currentDir, fsConstants.F_OK)).rejects.toThrow();
  });

  it('keeps the existing current artifact when final promotion fails', async () => {
    configurationState.happyHomeDir = await makeTempHome();
    const mod = await import('./chromiumForTesting').catch(() => null);

    expect(mod?.installChromiumForTesting).toBeTypeOf('function');
    if (!mod?.installChromiumForTesting) return;

    const asset = pinnedAsset('linux-x64');
    const currentDir = join(configurationState.happyHomeDir, 'tools', 'browser-chromium', 'current');
    await mkdir(join(currentDir, 'chrome-linux64'), { recursive: true });
    await writeFile(join(currentDir, 'chrome-linux64', 'chrome'), 'old-current', 'utf8');
    failingRenameTargets.set(currentDir, 1);
    downloadMock.mockImplementation(async (params: { destinationPath: string }) => {
      await writeFile(params.destinationPath, 'fake-archive-bytes');
    });
    extractRootMock.mockImplementation(async (params: { extractDir: string }) => {
      const payloadRoot = join(params.extractDir, 'chrome-linux64');
      await mkdir(payloadRoot, { recursive: true });
      await writeFile(join(payloadRoot, 'chrome'), '#!/bin/sh\necho chrome');
    });

    const result = await mod.installChromiumForTesting({
      platform: 'linux',
      arch: 'x64',
      asset,
      pinnedVersion: '127.0.6533.88',
    });

    expect(result.ok).toBe(false);
    await expect(readFile(join(currentDir, 'chrome-linux64', 'chrome'), 'utf8')).resolves.toBe('old-current');
  });

  it('fails closed on an unsupported platform/arch pair', async () => {
    configurationState.happyHomeDir = await makeTempHome();
    const mod = await import('./chromiumForTesting').catch(() => null);

    expect(mod?.installChromiumForTesting).toBeTypeOf('function');
    if (!mod?.installChromiumForTesting) return;

    const result = await mod.installChromiumForTesting({
      platform: 'freebsd',
      arch: 'x64',
      asset: pinnedAsset('linux-x64'),
      pinnedVersion: '127.0.6533.88',
    });

    expect(result.ok).toBe(false);
    expect(downloadMock).not.toHaveBeenCalled();
  });

  it('resolves the managed executable path only after a current artifact exists', async () => {
    configurationState.happyHomeDir = await makeTempHome();
    const mod = await import('./chromiumForTesting').catch(() => null);

    expect(mod?.resolveInstalledChromiumForTestingExecutable).toBeTypeOf('function');
    if (!mod?.resolveInstalledChromiumForTestingExecutable) return;

    // No current dir yet -> null.
    await expect(mod.resolveInstalledChromiumForTestingExecutable({
      platform: 'linux',
      arch: 'x64',
    })).resolves.toBeNull();
  });
});
