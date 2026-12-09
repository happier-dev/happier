import type { InstallableDependencyDescriptor } from '@happier-dev/protocol/installables';
import { AgentCliDownloadError } from '@happier-dev/cli-common/agents';
import { createPinnedArchiveRuntimeInstallableAdapter, installPinnedArchive, readPinnedArchiveManagedVersion, resolveInstalledPinnedArchiveExecutable, resolveReleaseArchiveInstallTarget } from './pinnedArchive';
import type { RuntimeInstallableAdapter } from '../registry';
import { ARCHIVE_DOWNLOAD_INSTALLABLE_SOURCE_KIND, type ArchiveDownloadInstallableAdapter } from './browserChromium';

function resolveSource(platform: string, arch: string, descriptor: InstallableDependencyDescriptor) {
  const source = descriptor.source;
  if (source.kind !== 'github_release_archive') return null;
  if ((platform !== 'darwin' && platform !== 'linux' && platform !== 'win32') || (arch !== 'arm64' && arch !== 'x64')) return null;
  const asset = source.assetsByPlatform[`${platform}-${arch}`];
  return asset ? { source, asset } : null;
}

/** Capability repair and native launch share the mandatory release checksum and install destination. */
export function getComputerReleaseArchiveRuntimeAdapter(descriptor: InstallableDependencyDescriptor): RuntimeInstallableAdapter {
  const target = resolveSource(process.platform, process.arch, descriptor);
  if (!target) throw new Error('A native Computer archive source with vendor checksum verification is required on this platform');
  return { ...createPinnedArchiveRuntimeInstallableAdapter({
    installId: descriptor.capabilityId, managedInstallId: descriptor.key,
    releaseSource: target.source, asset: target.asset, requireChecksum: true,
  }), key: descriptor.key };
}

export function getComputerReleaseArchiveDownloadAdapter(descriptor: InstallableDependencyDescriptor): ArchiveDownloadInstallableAdapter {
  return {
    key: descriptor.key,
    sourceKind: ARCHIVE_DOWNLOAD_INSTALLABLE_SOURCE_KIND,
    async resolveInstalledExecutable(params = {}) {
      const platform = params.platform ?? process.platform;
      const target = resolveSource(platform, params.arch ?? process.arch, descriptor);
      if (!target) return null;
      const installed = await readPinnedArchiveManagedVersion({ installId: descriptor.key });
      return installed ? await resolveInstalledPinnedArchiveExecutable({
        installId: descriptor.key,
        executableSubpath: target.asset.executableSubpath,
        version: installed.version,
        platform,
      }) : null;
    },
    async installOrUpgrade(params = {}) {
      const platform = params.platform ?? process.platform;
      const arch = params.arch ?? process.arch;
      const target = resolveSource(platform, arch, descriptor);
      if (!target) return { ok: false, errorMessage: `Unsupported ${descriptor.display.name} archive platform: ${platform}/${arch}` };
      try {
        const archive = await resolveReleaseArchiveInstallTarget(target.source, target.asset, params, true);
        const result = await installPinnedArchive({ installId: descriptor.key, ...archive, platform, signal: params.signal });
        if (!result.ok) return result;
        if (result.checksum !== 'verified' || !result.integrityDigest) {
          return { ok: false, errorMessage: 'Native Computer archive checksum was not verified', errorCode: 'verification-failed' };
        }
        return { ok: true, executablePath: result.executablePath, pinnedVersion: result.version, integrityDigest: result.integrityDigest };
      } catch (error) {
        if (params.signal?.aborted) throw error;
        return { ok: false, errorMessage: error instanceof Error ? error.message : String(error),
          ...(error instanceof AgentCliDownloadError ? { errorCode: error.errorCode } : {}) };
      }
    },
  };
}
