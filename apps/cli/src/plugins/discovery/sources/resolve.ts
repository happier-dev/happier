import { resolve } from 'node:path';

import { isCanonicalAbsolutePathInsideRoot } from '@/utils/path/expandHomeDirPath';
import type { StoredApprovedPluginManifest } from '@/plugins/store/registry/generationStore';
import { PLUGIN_MANIFEST_RELATIVE_PATH } from '@/plugins/store/paths';
import type { PluginStateRecord } from '@/plugins/store/state';
import type { PluginCompatibilityDiagnostic } from '@/plugins/validation/diagnostics/types';
import { resolveLocalPathPluginSource, type ResolvedLocalPathPluginSource } from './localPath';
import { ingestCanonicalPluginManifest } from '@/plugins/manifest/ingest';
import { projectPluginManifestCompatibilityDiagnostic } from '@/plugins/manifest/diagnostics';
import { readInstalledPluginSourceDiagnostic } from '../load/installedSource';

export type ResolvedPluginSource =
  | ResolvedLocalPathPluginSource
  | Readonly<{
      ok: false;
      diagnostics: readonly PluginCompatibilityDiagnostic[];
    }>;

export async function resolveInstalledPluginSource(params: Readonly<{
  record: PluginStateRecord;
  approvedAuthorityManifest?: StoredApprovedPluginManifest;
}>): Promise<ResolvedPluginSource> {
  const { record, approvedAuthorityManifest } = params;
  const sourceDiagnostic = readInstalledPluginSourceDiagnostic(record);
  if (sourceDiagnostic) return { ok: false, diagnostics: [sourceDiagnostic] };
  if (record.source.kind === 'path' && record.source.devWatch === true) {
    // The daemon commits this projection with the accepted development source.
    // Current author bytes may not have been accepted yet and are not JSON.
    if (!approvedAuthorityManifest) {
      return {
        ok: false,
        diagnostics: [{
          code: 'plugin_manifest_missing',
          message: `Development plugin '${record.source.locator}' has no accepted manifest projection`,
        }],
      };
    }
    const admission = ingestCanonicalPluginManifest(approvedAuthorityManifest, {
      sourceProvenance: 'localSource', purpose: 'installedRead',
    });
    if (!admission.ok) return { ok: false, diagnostics: admission.diagnostics.map(projectPluginManifestCompatibilityDiagnostic) };
    return {
      ok: true,
      pluginRootPath: record.source.resolvedPath,
      manifestPath: record.source.manifestPath,
      manifestAuthority: 'external',
      manifest: admission.manifest,
      ...(admission.diagnostics?.length ? { diagnostics: admission.diagnostics.map(projectPluginManifestCompatibilityDiagnostic) } : {}),
      sourceSpec: { ...record.source, resolvedVersion: admission.manifest.version },
    };
  }

  // Preserve standalone JSON-manifest overrides and resolve managed artifacts
  // from their materialized installation, not their acquisition locator.
  const defaultManifestPath = resolve(record.source.locator, PLUGIN_MANIFEST_RELATIVE_PATH);
  const installedPath = record.install.installedPath;
  const manifestPath = record.source.manifestPath;
  const locator = record.install.mode === 'managed_install'
    ? record.source.kind === 'path' && installedPath && manifestPath
      && isCanonicalAbsolutePathInsideRoot(installedPath, manifestPath)
      ? manifestPath
      : installedPath
    : manifestPath && manifestPath !== defaultManifestPath
      ? manifestPath
      : record.source.locator;
  if (typeof locator !== 'string' || locator.trim().length === 0) {
    return {
      ok: false,
      diagnostics: [{
        code: 'plugin_manifest_semantic_invalid',
        message: `Plugin state for '${record.source.locator}' is missing a resolvable install path`,
      }],
    };
  }
  const distribution = record.install.trust?.distribution;
  return await resolveLocalPathPluginSource({ locator, installedSourceKind: record.source.kind,
    registryPackageName: distribution?.kind === 'npm' ? distribution.packageName : undefined,
    purpose: 'installedRead' });
}
