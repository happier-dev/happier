import {
  CHROMIUM_FOR_TESTING_PRODUCT_SOURCE, ChromiumForTestingVersionSchema, resolveChromiumForTestingPlatform,
  type ChromiumForTestingPlatform, type ChromiumForTestingPlatformAsset,
} from '@happier-dev/protocol/browser/sidecar/chromiumForTesting';
import { DEFAULT_ARCHIVE_EXTRACTION_LIMITS } from '@happier-dev/release-runtime/archiveExtraction';
import { z } from 'zod/mini';
import { installPinnedArchive, readPinnedArchiveManagedVersion, resolveInstalledPinnedArchiveExecutable, type PinnedArchiveInstallResult } from './pinnedArchive';

const installId = CHROMIUM_FOR_TESTING_PRODUCT_SOURCE.key;
const stableMetadataUrl = 'https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json';
const storageHost = 'storage.googleapis.com';
const stableReleaseSchema = z.object({
  channels: z.object({ Stable: z.object({
    version: ChromiumForTestingVersionSchema,
    downloads: z.object({ chrome: z.array(z.object({ platform: z.string(), url: z.string() })) }),
  }) }),
});

export type InstallChromiumForTestingResult =
  | Readonly<{ ok: true; executablePath: string; pinnedVersion: string; integrityDigest: string }>
  | Extract<PinnedArchiveInstallResult, { ok: false }>;

type Target = Readonly<{ platform?: string; arch?: string; asset?: ChromiumForTestingPlatformAsset }>;

async function resolveChromeStableRelease(platformKey: ChromiumForTestingPlatform, signal?: AbortSignal) {
  const response = await fetch(stableMetadataUrl, { signal, redirect: 'error' });
  if (!response.ok) throw new Error(`Chrome-for-Testing Stable metadata request failed (${response.status})`);
  const release = stableReleaseSchema.parse(await response.json()).channels.Stable;
  const { vendorPlatform, executableSubpath } = CHROMIUM_FOR_TESTING_PRODUCT_SOURCE.assetsByPlatform[platformKey];
  const archiveUrl = `https://${storageHost}/chrome-for-testing-public/${release.version}/${vendorPlatform}/chrome-${vendorPlatform}.zip`;
  if (!release.downloads.chrome.some(asset => asset.platform === vendorPlatform && asset.url === archiveUrl)) {
    throw new Error(`Chrome-for-Testing Stable does not publish an official archive for ${vendorPlatform}`);
  }
  return { version: release.version, archiveUrl, executableSubpath };
}

export async function resolveChromeStableVersion(params: Omit<Target, 'asset'> & { signal?: AbortSignal } = {}) {
  const platformKey = resolveChromiumForTestingPlatform(params.platform ?? process.platform, params.arch ?? process.arch);
  return platformKey ? (await resolveChromeStableRelease(platformKey, params.signal)).version : null;
}

export async function resolveInstalledChromiumForTesting(params: Target = {}) {
  const platform = params.platform ?? process.platform;
  const platformKey = resolveChromiumForTestingPlatform(platform, params.arch ?? process.arch);
  if (!platformKey) return null;
  const receipt = await readPinnedArchiveManagedVersion({ installId });
  if (receipt?.kind !== 'archiveRelease' || !ChromiumForTestingVersionSchema.safeParse(receipt.version).success) return null;
  if (params.asset && (params.asset.integrityDigest !== receipt.archiveIntegrityDigest
    || (params.asset.pinnedVersion && params.asset.pinnedVersion !== receipt.version))) return null;
  const executableSubpath = params.asset?.executableSubpath
    ?? CHROMIUM_FOR_TESTING_PRODUCT_SOURCE.assetsByPlatform[platformKey].executableSubpath;
  const executablePath = await resolveInstalledPinnedArchiveExecutable({
    installId, executableSubpath, version: receipt.version, platform,
  });
  return executablePath ? {
    executablePath, pinnedVersion: receipt.version, integrityDigest: receipt.archiveIntegrityDigest,
  } : null;
}

export async function resolveInstalledChromiumForTestingExecutable(params: Target = {}): Promise<string | null> {
  return (await resolveInstalledChromiumForTesting(params))?.executablePath ?? null;
}

export async function resolveChromeForTestingVersionForExtension(signal?: AbortSignal): Promise<string | null> {
  const platformKey = resolveChromiumForTestingPlatform(process.platform, process.arch);
  if (!platformKey) return null;
  const receipt = await readPinnedArchiveManagedVersion({ installId });
  if (receipt?.kind === 'archiveRelease' && ChromiumForTestingVersionSchema.safeParse(receipt.version).success) return receipt.version;
  return (await resolveChromeStableRelease(platformKey, signal)).version;
}

export async function installChromiumForTesting(params: Target & Readonly<{
  pinnedVersion?: string;
  updateTo?: string;
  signal?: AbortSignal;
}> = {}): Promise<InstallChromiumForTestingResult> {
  const platform = params.platform ?? process.platform;
  const arch = params.arch ?? process.arch;
  const platformKey = resolveChromiumForTestingPlatform(platform, arch);
  if (!platformKey) return { ok: false, errorMessage: `Chrome-for-Testing is not supported on ${platform}/${arch}` };

  try {
    let release;
    if (params.asset) {
      const digest = params.asset.integrityDigest;
      if (!digest || !/^sha256:[0-9a-f]{64}$/.test(digest)) {
        return { ok: false, errorMessage: 'Chrome-for-Testing fixture has no verified archive digest' };
      }
      const version = ChromiumForTestingVersionSchema.parse(params.pinnedVersion ?? params.asset.pinnedVersion);
      release = {
        version,
        asset: { ...params.asset, sha256: digest.slice(7) },
      };
    } else {
      const stable = await resolveChromeStableRelease(platformKey, params.signal);
      if (params.updateTo && stable.version !== params.updateTo) {
        return { ok: false, errorMessage: 'Chrome-for-Testing Stable changed after review', errorCode: 'verification-failed' };
      }
      release = { version: stable.version, asset: {
        ...stable, officialHosts: [storageHost], verifyGoogleStorageChecksum: true,
      } };
    }
    const result = await installPinnedArchive({
      signal: params.signal, installId, version: release.version, asset: release.asset, platform,
      retainArchiveDigest: true,
      // Real Chromium executables exceed the generic per-file budget.
      archiveExtractionLimits: { maxFileBytes: DEFAULT_ARCHIVE_EXTRACTION_LIMITS.maxExpandedBytes },
    });
    if (!result.ok) return result;
    if (!result.integrityDigest) return { ok: false, errorMessage: 'Chrome-for-Testing archive is missing its digest', errorCode: 'verification-failed' };
    return { ok: true, executablePath: result.executablePath, pinnedVersion: result.version, integrityDigest: result.integrityDigest };
  } catch (error) {
    params.signal?.throwIfAborted();
    if (error instanceof Error && error.name === 'AbortError') throw error;
    return {
      ok: false,
      errorMessage: error instanceof Error ? error.message : 'Chrome-for-Testing Stable metadata lookup failed',
      errorCode: 'download-failed',
      ...(error instanceof Error ? { cause: error } : {}),
    };
  }
}
