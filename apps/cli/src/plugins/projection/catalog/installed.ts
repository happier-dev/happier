import {
  PluginStateSourceRecordSchema,
  type PluginStateCompatibilityRecord,
  type PluginStateInstallRecord,
  type PluginStateFileV1,
  type PluginStateRecord,
  type PluginStateSourceRecord,
} from '@/plugins/store/state';
import { createPluginRegistryStateStore } from '@/plugins/store/registry/currentState';
import type { PluginCompatibilityDiagnostic } from '@/plugins/validation/diagnostics/types';
import {
  inferPluginSourceInspectionKind,
  inspectPluginSource,
  type InspectPluginSourceResult,
} from '@/plugins/store/install/source';
import { resolvePluginAuthoringSource } from '@/plugins/authoring/sourceModule';
import { removeInstalledPlugin, type RemoveInstalledPluginResult } from '@/plugins/store/install/remove';
import { describeUserPluginChangeFailure, requestUserPluginChange, type UserPluginChangeResult } from '@/plugins/daemon/changeClient';
import { previewDaemonPluginInstall } from '@/daemon/controlClient';
import { resolveAbsolutePathFromWorkingDirectory } from '@/utils/path/expandHomeDirPath';
import type { PluginChangeRequest } from '@/plugins/daemon/changeContract';
import type { PluginInstallSummary } from '@/plugins/daemon/installationReview';
import type { PluginInstallationReview } from '@happier-dev/protocol/marketplace/internal';
import { resolveInstalledPluginSource } from '@/plugins/discovery/sources/resolve';
import type { ResolvedPluginSource } from '@/plugins/discovery/sources/resolve';
import {
  resolvePluginDaemonEntryPath,
  shouldResolvePluginDevelopmentEntrypoint,
} from '@/plugins/manifest/daemonEntry';
import type { CanonicalPluginManifest } from '@/plugins/manifest/types';
import type { LoadedPlugin } from '@/plugins/discovery/load/installed';
import type { BundledPluginAdmissionFailure } from '@/plugins/projection/registry/builtIn/locators';
import type { ResolvedPluginEnablement } from '@/plugins/projection/registry/types';
import { resolveCliRuntimeAssetPath } from '@/packagedRuntime/assets/resolveCliRuntimeAssetPath';
import { projectPluginCatalogEntryIntrospection } from '@/plugins/projection/introspection/catalogEntry';
import { projectPluginCatalogEntrySnapshot } from '@/plugins/projection/introspection/catalogSnapshot';
import type { PluginContributionIntrospectionProjectionV1 } from '@happier-dev/protocol';
import { getOrganizationPolicyPluginRule, type OrganizationPolicyPluginRule } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { configuration } from '@/configuration';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import type { BundledFirstPartyPluginMetadata } from '@/plugins/projection/registry/sources/generatedBundledPluginManifests';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

export type PluginCatalogEntry = Readonly<{
  pluginId: string;
  desiredGeneration: string | null;
  appliedGeneration: string | null;
  /** Verified NPM/archive acquisition SRI; local paths use appliedGeneration custody. */
  admittedIntegrity: string | null;
  rollbackAvailability?: 'available' | 'unavailable';
  title: string;
  description: string | null;
  version: string;
  enabled: boolean;
  /** Set when this computer's organization requires or blocks the plugin. */
  organizationPolicy?: OrganizationPolicyPluginRule;
  source: PluginStateSourceRecord;
  install: PluginStateInstallRecord;
  compatibility: PluginStateCompatibilityRecord;
  manifestPath: string;
  manifest: CanonicalPluginManifest | null;
  contributionIntrospection: PluginContributionIntrospectionProjectionV1;
  diagnostics: readonly PluginCompatibilityDiagnostic[];
} & Partial<Omit<ResolvedPluginEnablement, 'enabled'>>>;

type PluginCatalogChangeDiagnostic = PluginCompatibilityDiagnostic | ReturnType<typeof describeUserPluginChangeFailure>;

export type InstallPluginFromLocatorResult =
  | Readonly<{
      ok: true;
      alreadyInstalled: boolean;
      entry: PluginCatalogEntry;
      change?: UserPluginChangeResult;
    }>
  /** The daemon evaluated a code-defined source and dropped it again. */
  | Readonly<{ ok: true; alreadyInstalled: boolean; preview: PluginInstallationReview; summary?: PluginInstallSummary }>
  | Readonly<{
      ok: false;
      diagnostics: readonly PluginCatalogChangeDiagnostic[];
      change?: UserPluginChangeResult;
  }>;

export type UninstallPluginFromCatalogResult =
  | Readonly<{
      ok: true;
      pluginId: string;
      entry: PluginCatalogEntry;
      removedInstalledPath: string | null;
      change?: UserPluginChangeResult;
    }>
  | Readonly<{
      ok: false;
      diagnostics: readonly PluginCompatibilityDiagnostic[];
  }>;

export type RollbackPluginFromCatalogResult =
  | Readonly<{
      ok: true;
      pluginId: string;
      entry: PluginCatalogEntry;
      change?: UserPluginChangeResult;
    }>
  | Readonly<{
      ok: false;
      diagnostics: readonly PluginCatalogChangeDiagnostic[];
  }>;

type InspectPluginSourceErrorCode = Extract<InspectPluginSourceResult, { ok: false }>['errorCode'];
type RemoveInstalledPluginErrorCode = Extract<Extract<RemoveInstalledPluginResult, { ok: false }>, { ok: false }>['errorCode'];

function mapInstallPluginErrorCodeToDiagnosticCode(errorCode: InspectPluginSourceErrorCode): PluginCompatibilityDiagnostic['code'] {
  switch (errorCode) {
    case 'plugin_install_failed':
    case 'plugin_install_conflict':
      return 'plugin_manifest_invalid';
    case 'plugin_already_installed':
      return 'plugin_manifest_invalid';
    case 'plugin_install_trust_required':
      return 'plugin_trust_approval_required';
    case 'plugin_source_invalid':
    default:
      return 'plugin_source_missing';
  }
}

function mapRemovePluginErrorCodeToDiagnosticCode(errorCode: RemoveInstalledPluginErrorCode): PluginCompatibilityDiagnostic['code'] {
  switch (errorCode) {
    case 'plugin_not_uninstallable':
      return 'plugin_source_kind_unsupported';
    case 'plugin_not_found':
    default:
      return 'plugin_source_missing';
  }
}

function readResolvedManifest(
  pluginId: string,
  resolvedSource: ResolvedPluginSource,
): Readonly<{
    manifest: CanonicalPluginManifest | null;
    diagnostics: readonly PluginCompatibilityDiagnostic[];
  }> {
  if (!resolvedSource.ok) {
    return {
      manifest: null,
      diagnostics: resolvedSource.diagnostics,
    };
  }

  if (resolvedSource.manifest.id !== pluginId) {
    return {
      manifest: null,
      diagnostics: [
        {
          code: 'plugin_manifest_semantic_invalid',
          message: `Plugin state id '${pluginId}' does not match manifest id '${resolvedSource.manifest.id}'`,
        },
      ],
    };
  }

  return {
    manifest: resolvedSource.manifest,
    diagnostics: resolvedSource.diagnostics ?? [],
  };
}

function buildCatalogEntry(params: Readonly<{
  pluginId: string;
  desiredGeneration: string | null;
  admittedIntegrity: string | null;
  rollbackAvailability: 'available' | 'unavailable';
  record: PluginStateRecord;
  manifest: CanonicalPluginManifest | null;
  manifestPath: string;
  diagnostics: readonly PluginCompatibilityDiagnostic[];
  enablement?: ResolvedPluginEnablement;
}>): PluginCatalogEntry {
  const readText = (value: string | Readonly<{ fallback: string }> | undefined): string | undefined => (
    value === undefined ? undefined : resolvePluginLocalizedStringV2Text(value)
  );
  const title = readText(params.manifest?.displayName) ?? params.pluginId;
  const version = params.manifest?.version ?? params.record.install.manifestVersion;
  const organizationPolicy = getOrganizationPolicyPluginRule(configuration.organizationPolicy, params.pluginId);
  const entry: PluginCatalogEntry = {
    pluginId: params.pluginId,
    desiredGeneration: params.desiredGeneration,
    appliedGeneration: null,
    admittedIntegrity: params.admittedIntegrity,
    rollbackAvailability: params.rollbackAvailability,
    title,
    description: readText(params.manifest?.description) ?? null,
    version,
    enabled: params.record.state.enabled && organizationPolicy?.rule !== 'blocked',
    ...params.enablement,
    ...(organizationPolicy ? { organizationPolicy } : {}),
    source: params.record.source,
    install: params.record.install,
    compatibility: params.record.compatibility,
    manifestPath: params.manifestPath,
    manifest: params.manifest,
    contributionIntrospection: projectPluginCatalogEntryIntrospection({
      pluginId: params.pluginId,
      pluginVersion: version,
      source: params.record.source,
      manifest: params.manifest,
      generation: 0,
      host: 'cli',
      platform: process.platform,
      occurredAtMs: params.record.compatibility.checkedAtMs
        ?? params.record.source.installedAt
        ?? params.record.state.lastLoadedAtMs
        ?? 0,
      diagnostics: params.diagnostics,
    }),
    diagnostics: params.diagnostics,
  };
  return entry.enabled ? entry : {
    ...entry,
    contributionIntrospection: projectPluginCatalogEntrySnapshot(entry).contributions,
  };
}

export function projectBundledPluginCatalogEntries(params: Readonly<{
  loadedPlugins: readonly LoadedPlugin[];
  /** Data-only rows retain management of declarations withdrawn before acquisition. */
  bundledPluginMetadata?: readonly BundledFirstPartyPluginMetadata[];
  pluginFailures?: readonly BundledPluginAdmissionFailure[];
  desiredGenerationByPluginId?: Readonly<Record<string, string>>;
  excludedPluginIds?: ReadonlySet<string>;
  pluginEnablementById?: Readonly<Record<string, ResolvedPluginEnablement>>;
}>): readonly PluginCatalogEntry[] {
  const entries = params.loadedPlugins.flatMap((plugin) => {
    if (params.excludedPluginIds?.has(plugin.pluginId)) return [];
    if (plugin.sourceSpec.kind !== 'bundled') {
      throw new Error(`Expected bundled source for current catalog plugin '${plugin.pluginId}'`);
    }
    const record = {
      source: {
        ...plugin.sourceSpec,
        resolvedPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
      },
      compatibility: { status: 'compatible', diagnostics: [...(plugin.admissionDiagnostics ?? [])] },
      install: { mode: 'link', manifestVersion: plugin.manifest.version },
      state: { enabled: true },
    } satisfies PluginStateRecord;
    return [buildCatalogEntry({
      pluginId: plugin.pluginId,
      desiredGeneration: params.desiredGenerationByPluginId?.[plugin.pluginId] ?? null,
      admittedIntegrity: null,
      rollbackAvailability: 'unavailable',
      record,
      manifest: plugin.manifest,
      manifestPath: plugin.manifestPath,
      diagnostics: plugin.admissionDiagnostics ?? [],
      enablement: params.pluginEnablementById?.[plugin.pluginId],
    })];
  });
  for (const failure of params.pluginFailures ?? []) {
    if (params.excludedPluginIds?.has(failure.pluginId)) continue;
    const manifestPath = `bundled:${failure.pluginId}`;
    const record = {
      source: {
        kind: 'bundled',
        locator: failure.packageName,
        trustPolicy: 'local_trusted',
        installPolicy: 'link',
        resolvedVersion: 'unknown',
        resolvedPath: resolveCliRuntimeAssetPath('node_modules', ...failure.packageName.split('/')),
        manifestPath,
      },
      compatibility: { status: 'load_error', diagnostics: [failure.diagnostic] },
      install: { mode: 'link', manifestVersion: 'unknown' },
      state: { enabled: false },
    } satisfies PluginStateRecord;
    entries.push(buildCatalogEntry({
      pluginId: failure.pluginId,
      desiredGeneration: null,
      admittedIntegrity: null,
      rollbackAvailability: 'unavailable',
      record,
      manifest: null,
      manifestPath,
      diagnostics: [failure.diagnostic],
      enablement: params.pluginEnablementById?.[failure.pluginId]
        ? { ...params.pluginEnablementById[failure.pluginId], enabled: false }
        : undefined,
    }));
  }
  const projectedPluginIds = new Set(entries.map(entry => entry.pluginId));
  for (const metadata of params.bundledPluginMetadata ?? []) {
    const enablement = params.pluginEnablementById?.[metadata.pluginId];
    if (projectedPluginIds.has(metadata.pluginId) || params.excludedPluginIds?.has(metadata.pluginId)
      || !enablement || enablement.enabled) continue;
    entries.push(buildCatalogEntry({
      pluginId: metadata.pluginId, desiredGeneration: null, admittedIntegrity: null,
      rollbackAvailability: 'unavailable', manifest: null, manifestPath: metadata.manifestPath,
      diagnostics: [], enablement,
      record: {
        source: { kind: 'bundled', locator: metadata.packageName, trustPolicy: 'local_trusted',
          installPolicy: 'link', resolvedVersion: metadata.packageVersion,
          resolvedPath: resolveCliRuntimeAssetPath('node_modules', ...metadata.packageName.split('/')),
          manifestPath: metadata.manifestPath },
        compatibility: { status: 'compatible', diagnostics: [] },
        install: { mode: 'link', manifestVersion: metadata.packageVersion },
        state: { enabled: false },
      },
    }));
  }
  return Object.freeze(entries.sort((a, b) => a.pluginId.localeCompare(b.pluginId)));
}

async function resolvePluginCatalogEntryFromRecord(
  pluginId: string,
  record: PluginStateRecord,
  desiredGeneration: string | null = null,
  rollbackAvailability: 'available' | 'unavailable' = 'unavailable',
  admittedIntegrity: string | null = null,
  approvedAuthorityManifest?: CanonicalPluginManifest,
  /** What a preview just read; an unpacked archive is already gone again. */
  previewManifest?: CanonicalPluginManifest,
): Promise<PluginCatalogEntry> {
  const sourceResolution: ResolvedPluginSource = previewManifest
    ? { ok: true, manifestAuthority: 'external', manifest: previewManifest, manifestPath: record.source.manifestPath,
      pluginRootPath: record.source.resolvedPath, sourceSpec: record.source }
    : await resolveInstalledPluginSource({ record, approvedAuthorityManifest });

  const resolvedManifest = readResolvedManifest(pluginId, sourceResolution);
  const daemonEntryDiagnostics = await (async (): Promise<readonly PluginCompatibilityDiagnostic[]> => {
    if (!sourceResolution.ok) {
      return [];
    }
    if (!resolvedManifest.manifest || previewManifest && record.source.kind === 'archive') {
      return [];
    }

    const daemonEntryResolution = await resolvePluginDaemonEntryPath({
      pluginRootPath: sourceResolution.pluginRootPath,
      manifest: sourceResolution.manifest,
      resolveDevEntrypoint: shouldResolvePluginDevelopmentEntrypoint(record),
    });
    if (daemonEntryResolution.ok) {
      return [];
    }
    return [daemonEntryResolution.diagnostic];
  })();
  return buildCatalogEntry({
    pluginId,
    desiredGeneration,
    admittedIntegrity,
    rollbackAvailability,
    record,
    manifest: resolvedManifest.manifest,
    manifestPath: sourceResolution.ok ? sourceResolution.manifestPath : record.source.manifestPath,
    diagnostics: [...new Set([
      ...record.compatibility.diagnostics,
      ...resolvedManifest.diagnostics,
      ...daemonEntryDiagnostics,
    ])],
  });
}

async function projectInstalledPluginCatalog(
  state: PluginStateFileV1,
  pluginOccurrenceIds: Readonly<Record<string, Readonly<{ immutableGenerationId: string }>>>,
  rollbackAvailabilityByPluginId: Readonly<Record<string, 'available' | 'unavailable'>>,
  admittedIntegrityByPluginId: Readonly<Record<string, string>>,
  approvedAuthorityManifestsByPluginId: Readonly<Record<string, CanonicalPluginManifest>>,
  pluginIds?: readonly string[],
): Promise<readonly PluginCatalogEntry[]> {
  const selectedPluginIds = (pluginIds ? [...new Set(pluginIds)] : Object.keys(state.plugins))
    .filter((pluginId) => Object.hasOwn(state.plugins, pluginId));
  const entries = await Promise.all(selectedPluginIds.map((pluginId) => resolvePluginCatalogEntryFromRecord(
    pluginId,
    state.plugins[pluginId]!,
    pluginOccurrenceIds[pluginId]?.immutableGenerationId ?? null,
    rollbackAvailabilityByPluginId[pluginId] ?? 'unavailable',
    admittedIntegrityByPluginId[pluginId] ?? null,
    approvedAuthorityManifestsByPluginId[pluginId],
  )));

  return Object.freeze(entries.sort((a, b) => a.pluginId.localeCompare(b.pluginId)));
}

export async function readInstalledPluginCatalogSnapshot(params?: Readonly<{
  happyHomeDir?: string;
  pluginIds?: readonly string[];
}>): Promise<Readonly<{
  revision: number;
  bundledPluginEnabledById: Readonly<Record<string, boolean>>;
  entries: readonly PluginCatalogEntry[];
}>> {
  const stateStore = createPluginRegistryStateStore({ happyHomeDir: params?.happyHomeDir });
  const snapshot = await stateStore.readSnapshot({ rollbackPluginIds: params?.pluginIds });
  return Object.freeze({
    revision: snapshot.revision,
    bundledPluginEnabledById: snapshot.bundledPluginEnabledById,
    entries: await projectInstalledPluginCatalog(
      snapshot.state,
      snapshot.pluginOccurrenceIds,
      snapshot.rollbackAvailabilityByPluginId,
      snapshot.admittedIntegrityByPluginId,
      snapshot.approvedAuthorityManifestsByPluginId,
      params?.pluginIds,
    ),
  });
}

export async function readInstalledPluginCatalog(params?: Readonly<{ happyHomeDir?: string }>): Promise<readonly PluginCatalogEntry[]> {
  return (await readInstalledPluginCatalogSnapshot(params)).entries;
}

export async function readInstalledPluginCatalogEntry(params: Readonly<{
  pluginId: string;
  happyHomeDir?: string;
}>): Promise<PluginCatalogEntry | null> {
  const { entries } = await readInstalledPluginCatalogSnapshot({ happyHomeDir: params.happyHomeDir,
    pluginIds: [params.pluginId] });
  return entries[0] ?? null;
}

export type DevelopmentPluginReloadTarget =
  | Readonly<{ ok: true; pluginId: string; sourceRootPath: string }>
  | Readonly<{ ok: false; code: 'development_source_required' | 'plugin_not_found'; message: string }>;

export function resolveInstalledPluginDevelopmentReloadTarget(
  pluginId: string,
  entry: PluginCatalogEntry | null,
): DevelopmentPluginReloadTarget {
  if (!entry || entry.source.kind !== 'path' || entry.source.devWatch !== true) {
    return {
      ok: false,
      code: entry ? 'development_source_required' : 'plugin_not_found',
      message: entry
        ? 'Explicit reload is supported only for development path plugins; use install/update with --dev or use rollback for this plugin.'
        : `Unknown installed plugin id: ${pluginId}`,
    };
  }
  return { ok: true, pluginId: entry.pluginId, sourceRootPath: entry.source.locator };
}

/**
 * The one client-side commit path for an install the daemon owns. Both the
 * manifest-rooted and code-defined sources reach the registry through it, so
 * the committed plugin identity always comes from the daemon's own result
 * rather than from a second client-side resolution of the same source.
 */
async function submitPluginInstallChange(params: Readonly<{
  request: Extract<
    PluginChangeRequest,
    Readonly<{ kind: 'installPath' | 'installArchive' }>
  >;
  happyHomeDir?: string;
}>): Promise<InstallPluginFromLocatorResult> {
  const change = await requestUserPluginChange({
    request: params.request,
    approval: 'none',
  });
  if (change.kind !== 'committed') {
    return {
      ok: false,
      diagnostics: [describeUserPluginChangeFailure(change)],
      change,
    };
  }

  const entry = await readInstalledPluginCatalogEntry({
    pluginId: change.pluginId,
    ...(params.happyHomeDir ? { happyHomeDir: params.happyHomeDir } : {}),
  });
  if (!entry) {
    return {
      ok: false,
      diagnostics: [{
        code: 'plugin_source_missing',
        message: `Daemon committed plugin '${change.pluginId}', but its installed catalog entry is not yet readable.`,
      }],
      change,
    };
  }
  return { ok: true, alreadyInstalled: false, entry, change };
}

/** A source written in code has no manifest until it is built; installing it from source is what `--dev` does. */
function nameDevelopmentInstall(result: InstallPluginFromLocatorResult): InstallPluginFromLocatorResult {
  if (result.ok || !result.diagnostics.some(({ code }) => code === 'plugin_manifest_missing')) return result;
  return { ...result, diagnostics: [{ code: 'plugin_manifest_missing',
    message: 'This plugin is written in code and has no built manifest yet. Run the command again with --dev to use it from its source folder.' }] };
}

async function previewCodeDefinedPluginInstall(
  locator: string,
  requestedByPerson: boolean,
  dev: boolean,
  sdkRegistryOrigin?: string,
): Promise<InstallPluginFromLocatorResult> {
  const unavailable = (message: string): InstallPluginFromLocatorResult => ({
    ok: false, diagnostics: [{ code: 'plugin_source_kind_unsupported', message }],
  });
  // Unlike a manifest, this source runs to describe itself; an install by anyone else is reviewed instead.
  if (!requestedByPerson) {
    return unavailable('This plugin is written in code, so a preview runs it. Ask the person to run the preview, or request the install for them to review.');
  }
  const path = resolveAbsolutePathFromWorkingDirectory(locator) ?? locator;
  const result = await previewDaemonPluginInstall(dev
    ? { kind: 'development', sourceRootPath: path, ...(sdkRegistryOrigin ? { sdkRegistryOrigin } : {}) } : { kind: 'installPath', locator: path });
  if (result.kind === 'preview') return { ok: true, alreadyInstalled: result.alreadyInstalled, preview: result.review, summary: result.summary };
  return result.kind === 'daemonNotRunning'
    ? unavailable(`This plugin is written in code, so only Happier's background service can preview it, and it isn't running. Start it with \`${readCliToolName()} daemon start\`, then run this command again.`)
    : { ok: false, diagnostics: [describeUserPluginChangeFailure(result)] };
}

export async function installPluginFromLocator(params: Readonly<{
  locator: string;
  happyHomeDir?: string;
  skipIfInstalled: boolean;
  dryRun?: boolean;
  /** A person asked for this, so a dry run may evaluate code. */
  requestedByPerson?: boolean;
  sdkRegistryOrigin?: string;
  dev?: boolean;
  workspaceRoot?: string;
}>): Promise<InstallPluginFromLocatorResult> {
  if (params.dev === true && params.dryRun !== true) {
    return {
      ok: false,
      diagnostics: [{
        code: 'plugin_source_kind_unsupported',
        message: 'Development sources must be registered with the daemon development-root owner',
      }],
    };
  }
  const stateStore = createPluginRegistryStateStore({ happyHomeDir: params.happyHomeDir });
  const happyHomeDir = stateStore.paths.happyHomeDir;
  if (!happyHomeDir) {
    throw new Error('Plugin state store resolved without a happyHomeDir');
  }
  if (inferPluginSourceInspectionKind(params.locator) === 'path') {
    const authoringSource = await resolvePluginAuthoringSource(params.locator);
    if (authoringSource.ok && authoringSource.kind === 'code') {
      // A code-defined author source carries no on-disk manifest, and only the
      // daemon may evaluate one — inside an owned immutable generation behind
      // its integrity fence. Submitting the canonical installPath request keeps
      // that evaluation with its single owner instead of pre-judging the source
      // against a manifest that legitimately does not exist.
      if (params.dryRun) {
        return nameDevelopmentInstall(
          await previewCodeDefinedPluginInstall(params.locator, params.requestedByPerson === true,
            params.dev === true, params.sdkRegistryOrigin));
      }
      return nameDevelopmentInstall(await submitPluginInstallChange({
        request: {
          kind: 'installPath',
          locator: params.locator,
        },
        ...(params.happyHomeDir ? { happyHomeDir: params.happyHomeDir } : {}),
      }));
    }
  }
  const installResult = await inspectPluginSource({
    happyHomeDir,
    locator: params.locator,
    skipIfInstalled: !params.dryRun && params.skipIfInstalled,
    dev: params.dev,
    workspaceRoot: params.workspaceRoot,
  });

  if (!installResult.ok) {
    return {
      ok: false,
      diagnostics: installResult.diagnostics ?? [
        {
          code: mapInstallPluginErrorCodeToDiagnosticCode(installResult.errorCode),
          message: installResult.errorMessage,
        },
      ],
    };
  }

  if (params.dryRun && !installResult.alreadyInstalled) {
    const parsedSource = PluginStateSourceRecordSchema.safeParse(installResult.source);
    if (!parsedSource.success) {
      return {
        ok: false,
        diagnostics: [
          {
            code: 'plugin_source_missing',
            message: 'Dry-run plugin install did not return a resolvable source record',
          },
        ],
      };
    }

    const previewEntry = await resolvePluginCatalogEntryFromRecord(installResult.pluginId, {
      source: parsedSource.data,
      compatibility: {
        status: 'compatible',
        diagnostics: [],
      },
      install: {
        mode: 'link',
        manifestVersion: installResult.manifestVersion,
        installedPath: installResult.installedPath,
      },
      state: {
        enabled: true,
      },
    }, null, 'unavailable', null, undefined, installResult.manifest);

    return {
      ok: true,
      alreadyInstalled: false,
      entry: previewEntry,
    };
  }

  if (!params.dryRun && !(params.skipIfInstalled && installResult.alreadyInstalled)) {
    return await submitPluginInstallChange({
      request: installResult.sourceKind === 'archive'
        ? { kind: 'installArchive', locator: params.locator }
        : { kind: 'installPath', locator: params.locator },
      ...(params.happyHomeDir ? { happyHomeDir: params.happyHomeDir } : {}),
    });
  }

  return {
    ok: true,
    alreadyInstalled: installResult.alreadyInstalled,
    entry: await readInstalledPluginCatalogEntry({
      pluginId: installResult.pluginId,
      happyHomeDir: params.happyHomeDir,
    }).then((entry) => {
      if (!entry) {
        throw new Error(`Installed plugin '${installResult.pluginId}' could not be re-read from state`);
      }
      return entry;
    }),
  };
}

export async function uninstallPluginFromCatalog(params: Readonly<{
  pluginId: string;
  happyHomeDir?: string;
}>): Promise<UninstallPluginFromCatalogResult> {
  const pluginId = params.pluginId.trim();
  if (!pluginId) {
    return {
      ok: false,
      diagnostics: [
        {
          code: 'plugin_manifest_semantic_invalid',
          message: 'plugins.uninstall requires a non-empty pluginId',
        },
      ],
    };
  }

  const stateStore = createPluginRegistryStateStore({ happyHomeDir: params.happyHomeDir });
  const happyHomeDir = stateStore.paths.happyHomeDir;
  if (!happyHomeDir) {
    throw new Error('Plugin state store resolved without a happyHomeDir');
  }

  const entry = await readInstalledPluginCatalogEntry({
    pluginId,
    happyHomeDir,
  });
  if (!entry) {
    return {
      ok: false,
      diagnostics: [
        {
          code: 'plugin_source_missing',
          message: `Installed plugin '${pluginId}' was not found`,
        },
      ],
    };
  }

  if (entry.source.kind === 'bundled') {
    return {
      ok: false,
      diagnostics: [
        {
          code: 'plugin_source_kind_unsupported',
          message: `Bundled first-party plugin '${pluginId}' cannot be removed from the local installed plugin catalog`,
        },
      ],
    };
  }

  const removed = await removeInstalledPlugin({
    happyHomeDir,
    pluginId,
  });
  if (!removed.ok) {
    return {
      ok: false,
      diagnostics: [
        {
          code: mapRemovePluginErrorCodeToDiagnosticCode(removed.errorCode),
          message: removed.errorMessage,
        },
      ],
    };
  }

  return {
    ok: true,
    pluginId: removed.pluginId,
    entry,
    removedInstalledPath: removed.removedInstalledPath,
    change: removed.change,
  };
}

export async function rollbackPluginFromCatalog(params: Readonly<{
  pluginId: string;
  happyHomeDir?: string;
}>): Promise<RollbackPluginFromCatalogResult> {
  const pluginId = params.pluginId.trim();
  if (!pluginId) {
    return {
      ok: false,
      diagnostics: [{
        code: 'plugin_manifest_semantic_invalid',
        message: 'plugins.rollback requires a non-empty pluginId',
      }],
    };
  }

  const stateStore = createPluginRegistryStateStore({ happyHomeDir: params.happyHomeDir });
  const current = await readInstalledPluginCatalogEntry({
    pluginId,
    happyHomeDir: stateStore.paths.happyHomeDir,
  });
  if (!current) {
    return {
      ok: false,
      diagnostics: [{ code: 'plugin_source_missing', message: `Installed plugin '${pluginId}' was not found` }],
    };
  }
  if (current.source.kind === 'bundled') {
    return {
      ok: false,
      diagnostics: [{
        code: 'plugin_source_kind_unsupported',
        message: `Bundled first-party plugin '${pluginId}' has no user-managed rollback generation`,
      }],
    };
  }

  const change = await requestUserPluginChange({
    request: { kind: 'rollback', pluginId },
    approval: 'none',
  });
  if (change.kind !== 'committed') {
    return {
      ok: false,
      diagnostics: [describeUserPluginChangeFailure(change)],
    };
  }

  const entry = await readInstalledPluginCatalogEntry({
    pluginId,
    happyHomeDir: stateStore.paths.happyHomeDir,
  });
  if (!entry) {
    throw new Error(`Rolled-back plugin '${pluginId}' could not be re-read from the committed registry`);
  }
  return { ok: true, pluginId, entry, change };
}
