import { copyFile, mkdir, mkdtemp, realpath, stat, rm } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';

import type { PluginSourceSpecV1 } from '@happier-dev/protocol';
import type { CanonicalPluginManifest } from '@/plugins/manifest/types';
import type { PluginCompatibilityDiagnostic } from '@/plugins/validation/diagnostics/types';
import type { StagedNpmCompatiblePluginArchive } from '@/plugins/distribution/archive';
import { PLUGIN_MANIFEST_RELATIVE_PATH } from '@/plugins/store/pathLayout';
import { canonicalizeRemotePluginArchiveUrl, isRemotePluginArchiveLocator } from './archiveUrl';

export type PluginSourceInspectionKind = 'path' | 'archive';

export type InspectPluginSourceResult =
  | Readonly<{
      ok: true;
      alreadyInstalled: boolean;
      pluginId: string;
      sourceKind: PluginSourceInspectionKind;
      source: PluginSourceSpecV1;
      manifestVersion: string;
      manifestPath: string;
      installedPath: string | null;
      /** The manifest just read, for a plugin that is not installed yet. */
      manifest?: CanonicalPluginManifest;
    }>
  | Readonly<{
      ok: false;
      errorCode: 'plugin_source_invalid' | 'plugin_install_failed' | 'plugin_install_conflict' | 'plugin_already_installed' | 'plugin_install_trust_required';
      errorMessage: string;
      diagnostics?: readonly PluginCompatibilityDiagnostic[];
    }>;

export function inferPluginSourceInspectionKind(locator: string): PluginSourceInspectionKind {
  const normalizedLocator = locator.trim();
  if (!normalizedLocator) {
    return 'path';
  }

  if (isRemotePluginArchiveLocator(normalizedLocator)) {
    return 'archive';
  }

  const normalized = normalizedLocator.toLowerCase();
  if (normalized.endsWith('.tar.gz') || normalized.endsWith('.tgz') || normalized.endsWith('.tar.xz') || normalized.endsWith('.zip')) {
    return 'archive';
  }
  return 'path';
}

function normalizeInspectedTrustPolicy(
  trustPolicy: PluginSourceSpecV1['trustPolicy'],
): PluginSourceSpecV1['trustPolicy'] {
  return trustPolicy === 'untrusted' ? 'untrusted' : 'prompt';
}

async function stageArchivePluginSource(params: Readonly<{
  stagingParentPath: string;
  archivePath: string;
}>): Promise<StagedNpmCompatiblePluginArchive> {
  const [{ readPluginArchiveIntegrity }, { stageNpmCompatiblePluginArchive }] = await Promise.all([
    import('@/plugins/distribution/integrity'),
    import('@/plugins/distribution/archive'),
  ]);
  const facts = await readPluginArchiveIntegrity(params.archivePath);
  const staged = await stageNpmCompatiblePluginArchive({
    archivePath: params.archivePath,
    byteLength: facts.byteLength,
    integrity: facts.integrity,
    archiveDigestSha256: facts.archiveDigestSha256,
    stagingParentPath: params.stagingParentPath,
  });
  if (!staged.ok) {
    throw new Error(`Archive plugin candidate rejected (${staged.rejection.code}): ${staged.rejection.message}`);
  }
  return staged.candidate;
}

export async function inspectPluginSource(params: Readonly<{
  happyHomeDir: string;
  locator: string;
  sourceKind?: PluginSourceInspectionKind;
  sourceSpecOverride?: PluginSourceSpecV1;
  skipIfInstalled?: boolean;
  dev?: boolean;
  workspaceRoot?: string;
}>): Promise<InspectPluginSourceResult> {
  const sourceKind = params.sourceKind ?? inferPluginSourceInspectionKind(params.locator);
  const { createPluginRegistryStateStore } = await import('@/plugins/store/registry/currentState');
  const stateStore = createPluginRegistryStateStore({ happyHomeDir: params.happyHomeDir });
  const initialState = await stateStore.read();

  try {
    if (sourceKind === 'path') {
      if (isRemotePluginArchiveLocator(params.locator)) throw new Error('Remote plugin sources require archive inspection');
      const [{ resolveLocalPathPluginSource }, { resolveLocalPluginInstallTrust }] = await Promise.all([
        import('@/plugins/discovery/sources/localPath'),
        import('./trustPolicy'),
      ]);
      const resolvedSource = await resolveLocalPathPluginSource({ locator: params.locator });
      if (!resolvedSource.ok) {
        return {
          ok: false,
          errorCode: 'plugin_source_invalid',
          errorMessage: resolvedSource.diagnostics.map((diagnostic) => diagnostic.message).join('\n') || 'Invalid plugin source',
          diagnostics: resolvedSource.diagnostics,
        };
      }

      const pluginId = resolvedSource.manifest.id;
      if (params.skipIfInstalled && initialState.plugins[pluginId]) {
        const existingRecord = initialState.plugins[pluginId]!;
        const installedPath = existingRecord.install.installedPath ?? null;
        return {
          ok: true,
          alreadyInstalled: true,
          pluginId,
          sourceKind,
          source: existingRecord.source,
          manifestVersion: existingRecord.install.manifestVersion,
          manifestPath: existingRecord.source.manifestPath,
          installedPath,
        };
      }

      const trust = await resolveLocalPluginInstallTrust({
        dev: params.dev,
        pluginRootPath: resolvedSource.pluginRootPath,
        workspaceRoot: params.workspaceRoot,
        sourceSpecOverride: params.sourceSpecOverride,
        defaultTrustPolicy: resolvedSource.sourceSpec.trustPolicy,
        defaultInstallPolicy: resolvedSource.sourceSpec.installPolicy,
      });
      const source: PluginSourceSpecV1 = {
        ...resolvedSource.sourceSpec,
        kind: 'path',
        locator: params.sourceSpecOverride?.kind === 'path' && params.sourceSpecOverride.locator.trim().length > 0
          ? params.sourceSpecOverride.locator.trim()
          : resolvedSource.sourceSpec.locator,
        trustPolicy: normalizeInspectedTrustPolicy(trust.trustPolicy),
        installPolicy: trust.installPolicy,
        resolvedPath: resolvedSource.pluginRootPath,
        manifestPath: resolvedSource.manifestPath,
        resolvedVersion: resolvedSource.manifest.version,
        installedAt: Date.now(),
        ...(trust.devWatch ? { devWatch: true } : {}),
      };

      return {
        ok: true,
        alreadyInstalled: false,
        pluginId,
        sourceKind,
        source,
        manifestVersion: resolvedSource.manifest.version,
        manifestPath: resolvedSource.manifestPath,
        installedPath: null,
        manifest: resolvedSource.manifest,
      };
    }

    let downloadedArchiveTempDir: string | null = null;
    const archivePath = await (async () => {
      if (isRemotePluginArchiveLocator(params.locator)) {
        const archiveUrl = canonicalizeRemotePluginArchiveUrl(params.locator);
        const archiveName = basename(new URL(archiveUrl).pathname) || 'plugin-archive.tar.gz';
        const { downloadRemoteArchiveToTempFile } = await import('./archive/download');
        const downloaded = await downloadRemoteArchiveToTempFile({
          happyHomeDir: params.happyHomeDir,
          archiveUrl,
          archiveName,
        });
        downloadedArchiveTempDir = downloaded.tempDir;
        return downloaded.archivePath;
      }

      const resolvedLocator = resolve(params.locator.trim());
      try {
        await stat(resolvedLocator);
        return resolvedLocator;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | null)?.code;
        if (code === 'ENOENT') {
          return null;
        }
        throw error;
      }
    })();
    if (!archivePath) {
      return {
        ok: false,
        errorCode: 'plugin_source_invalid',
        errorMessage: `Plugin archive does not exist: ${params.locator}`,
      };
    }

    let localArchiveTempDir: string | null = null;
    let stagedCandidate: StagedNpmCompatiblePluginArchive | undefined;
    try {
      let candidateArchivePath = archivePath;
      if (!isRemotePluginArchiveLocator(params.locator)) {
        await mkdir(stateStore.paths.cacheDir, { recursive: true });
        localArchiveTempDir = await mkdtemp(join(stateStore.paths.cacheDir, 'plugin-archive-preview-'));
        candidateArchivePath = join(localArchiveTempDir, 'candidate.tgz');
        await copyFile(archivePath, candidateArchivePath);
      }
      const staged = await stageArchivePluginSource({
        stagingParentPath: stateStore.paths.cacheDir,
        archivePath: candidateArchivePath,
      });
      stagedCandidate = staged;

      // stageNpmCompatiblePluginArchive already validated the extracted manifest under
      // external + registryCustodied admission; consume that admitted manifest directly
      // rather than re-reading and re-ingesting .happier-plugin/plugin.json a second time.
      const canonicalPluginRootPath = await realpath(staged.rootPath);
      const manifestPath = join(canonicalPluginRootPath, PLUGIN_MANIFEST_RELATIVE_PATH);
      const pluginId = staged.manifest.id;
      if (params.skipIfInstalled && initialState.plugins[pluginId]) {
        const existingRecord = initialState.plugins[pluginId]!;
        const installedPath = existingRecord.install.installedPath ?? null;
        return {
          ok: true,
          alreadyInstalled: true,
          pluginId,
          sourceKind,
          source: existingRecord.source,
          manifestVersion: existingRecord.install.manifestVersion,
          manifestPath: existingRecord.source.manifestPath,
          installedPath,
        };
      }

      const sourceLocator = isRemotePluginArchiveLocator(params.locator)
        ? params.locator.trim()
        : archivePath;
      const archiveSourceOverride = params.sourceSpecOverride?.kind === 'archive'
        ? params.sourceSpecOverride
        : null;
      const remoteArchive = isRemotePluginArchiveLocator(params.locator);
      const trustPolicy = normalizeInspectedTrustPolicy(
        remoteArchive ? 'prompt' : archiveSourceOverride?.trustPolicy ?? 'prompt',
      );

      const source: PluginSourceSpecV1 = {
        kind: 'archive',
        locator: remoteArchive
          ? sourceLocator
          : archiveSourceOverride?.locator?.trim() || sourceLocator,
        trustPolicy,
        installPolicy: archiveSourceOverride?.installPolicy ?? 'managed_install',
        resolvedPath: canonicalPluginRootPath,
        manifestPath,
        resolvedVersion: staged.manifest.version,
        installedAt: Date.now(),
      };

      return {
        ok: true,
        alreadyInstalled: false,
        pluginId,
        sourceKind,
        source,
        manifestVersion: staged.manifest.version,
        manifestPath,
        installedPath: null,
        manifest: staged.manifest.value,
      };
    } finally {
      const reportCleanupFailure = async (error: unknown) => {
        const { logger } = await import('@/ui/logger');
        logger.warnLocalFile('[PLUGIN ARCHIVE] Could not clean up an inspection directory', { error: error instanceof Error ? error.message : String(error) });
      };
      if (stagedCandidate) {
        const { cleanupStagedNpmCompatiblePluginArchive } = await import('@/plugins/distribution/archive');
        await cleanupStagedNpmCompatiblePluginArchive(stagedCandidate).catch(reportCleanupFailure);
      }
      if (localArchiveTempDir) {
        await rm(localArchiveTempDir, { recursive: true, force: true }).catch(reportCleanupFailure);
      }
      if (downloadedArchiveTempDir) {
        await rm(downloadedArchiveTempDir, { recursive: true, force: true }).catch(reportCleanupFailure);
      }
    }
  } catch (error) {
    return {
      ok: false,
      errorCode: 'plugin_install_failed',
      errorMessage: error instanceof Error ? error.message : 'Plugin installation failed',
    };
  }
}
