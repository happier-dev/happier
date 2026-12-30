import { lstat, realpath } from 'node:fs/promises';
import { dirname, relative, resolve, sep } from 'node:path';

import { formatPluginManifestIngestionDiagnostics, ingestPluginManifestV2, validatePublicPluginManifestPolicy } from '@happier-dev/protocol/plugins/manifest/ingest';
import type { ParsedPluginManifestV2 } from '@happier-dev/protocol';
import {
  type PluginAccountCollectionMigrationRuntimeProjection,
  type PluginDaemonDatabaseRuntimeProjection,
} from '@happier-dev/plugin-sdk';
import { normalizePluginAccountCollectionMigrationRuntimeProjection, normalizePluginDaemonDatabaseRuntimeProjection } from '@/plugins/authoring/registrationProjections';
import { serializeCanonicalPluginManifest } from '@/plugins/manifest/serialize';
import { assertPluginManifestSettingsValid } from '@/plugins/settings/manifestSettings';
import {
  createPluginTypeScriptCandidateScope,
  createPluginTypeScriptGenerationScope,
  loadPluginAuthorSourceModule,
  loadVerifiedPluginModule,
  resolvePluginModuleCandidatePaths,
  type PluginModuleNamespace,
} from '@/plugins/runtime/loadPluginModule';
import type { PluginRelativeModuleResolution } from '@/plugins/runtime/activationSources';
import type { DevelopmentPluginSourceCustody, PluginRuntimeSourceAuthority } from '@/plugins/runtime/sourceAuthority';
import { preparePluginSingleFileDevelopmentLoad, resolvePluginAuthorWorkspaceLoadOptions } from './hostSdkResolution';
import {
  assertAuthorEntryExtension,
  PluginAuthorSourceError,
  resolvePluginAuthoringSource,
  resolvePluginAuthorSourceEntrypoint,
  type PluginAuthorSourceEntry,
  type ResolvedPluginAuthoringSource,
} from './sourceEntrypoint';
export {
  PluginAuthorSourceError,
  resolvePluginAuthoringSource,
  resolvePluginAuthorSourceEntrypoint,
  type PluginAuthorSourceEntry,
  type ResolvedPluginAuthoringSource,
};
import {
  type PreparedPluginActivationGraph,
} from '@/plugins/runtime/types';
import {
  resolveActivationExport,
  type ActivationExport,
} from '@/plugins/runtime/lifecycle/activation/source';
import { resolvePluginAuthorTypeScriptConfigBoundary } from './typescriptConfigBoundary';
import type { ResolvedLocalPathPluginSourceSuccess } from '@/plugins/discovery/sources/localPath';
import { isCanonicalAbsolutePathInsideRoot } from '@/utils/path/expandHomeDirPath';

export type ProjectedPluginAuthorModule = Readonly<{
  manifest: ParsedPluginManifestV2;
  canonicalManifestJson: string;
  module: Readonly<{
    activate: ActivationExport;
    daemonDatabases: PluginDaemonDatabaseRuntimeProjection;
    collectionMigrations: PluginAccountCollectionMigrationRuntimeProjection;
  }>;
}>;

export type EvaluatedPluginAuthorSource = ProjectedPluginAuthorModule & Readonly<{
  entry: PluginAuthorSourceEntry;
  /** The author-published frozen Action identity projection, when exported. */
  actionContracts: unknown;
}>;

export type PreparedPluginDevelopmentActivationGraph = Readonly<{
  module: PreparedPluginActivationGraph['module'];
  candidateScope: object;
  sourceAuthority: Extract<PluginRuntimeSourceAuthority, DevelopmentPluginSourceCustody>;
  rootPath: string;
  entryPath: string;
}>;

export type PreparedPluginAuthorStagingGraph = Readonly<{
  module: PreparedPluginActivationGraph['module'];
  loadModule: (entryPath: string) => Promise<PluginModuleNamespace>;
  rootPath: string;
  entryPath: string;
}>;



function invalidManifestMessage(
  result: Exclude<ReturnType<typeof ingestPluginManifestV2>, { ok: true }>,
): string {
  return formatPluginManifestIngestionDiagnostics(result.diagnostics);
}

export function projectPluginAuthorModule(
  namespace: Readonly<Record<string, unknown>>,
  options: Readonly<{ mode?: 'author' }> = {},
): ProjectedPluginAuthorModule {
  const activation = resolveActivationExport(namespace);
  if (!Object.prototype.hasOwnProperty.call(namespace, 'manifest')
    || !Object.prototype.hasOwnProperty.call(namespace, 'activate')
    || activation.status !== 'found') {
    throw new PluginAuthorSourceError(
      'plugin_author_module_invalid',
      'Plugin author module must expose named manifest and activate exports',
    );
  }
  const manifestResult = ingestPluginManifestV2(namespace.manifest, options);
  if (!manifestResult.ok) {
    throw new PluginAuthorSourceError(
      'plugin_author_manifest_invalid',
      `Plugin author manifest is invalid: ${invalidManifestMessage(manifestResult)}`,
    );
  }
  const publicPolicyDiagnostics = validatePublicPluginManifestPolicy(manifestResult.manifest);
  if (publicPolicyDiagnostics.length > 0) {
    throw new PluginAuthorSourceError(
      'plugin_author_manifest_invalid',
      `Plugin author manifest is invalid: ${formatPluginManifestIngestionDiagnostics(publicPolicyDiagnostics)}`,
    );
  }
  let daemonDatabases: PluginDaemonDatabaseRuntimeProjection;
  assertPluginManifestSettingsValid(manifestResult.manifest);
  try {
    daemonDatabases = normalizePluginDaemonDatabaseRuntimeProjection(
      namespace.daemonDatabases,
      manifestResult.manifest.contributes.daemonDatabases,
    );
  } catch (error) {
    throw new PluginAuthorSourceError(
      'plugin_author_module_invalid',
      `Plugin author daemon database callbacks are invalid: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  let collectionMigrations: PluginAccountCollectionMigrationRuntimeProjection;
  try {
    collectionMigrations = normalizePluginAccountCollectionMigrationRuntimeProjection(
      namespace.collectionMigrations,
      manifestResult.manifest.contributes.accountCollections,
    );
  } catch (error) {
    throw new PluginAuthorSourceError(
      'plugin_author_module_invalid',
      `Plugin author Collection migration callbacks are invalid: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const module = Object.freeze({
    activate: activation.activate,
    daemonDatabases,
    collectionMigrations,
  });
  return Object.freeze({
    manifest: manifestResult.manifest,
    canonicalManifestJson: serializeCanonicalPluginManifest(manifestResult.manifest),
    module,
  });
}

export async function evaluatePluginAuthorSource(input: Readonly<{
  locator: string;
  loadModule?: (entryPath: string) => Promise<PluginModuleNamespace>;
}>): Promise<EvaluatedPluginAuthorSource> {
  const entry = await resolvePluginAuthorSourceEntrypoint(input.locator);
  const typeScriptConfig = await resolvePluginAuthorTypeScriptConfigBoundary({
    packageRootPath: entry.packageRoot,
    entryPath: entry.entryPath,
  });
  const namespace = input.loadModule
    ? await input.loadModule(entry.entryPath)
    : await loadPluginAuthorSourceModule(entry.entryPath,
      await resolvePluginAuthorWorkspaceLoadOptions(entry.packageRoot, {
        ...typeScriptConfig.aliases,
        ...(entry.kind === 'singleFile'
          ? await preparePluginSingleFileDevelopmentLoad(entry.entryPath)
          : {}),
      }));
  return Object.freeze({
    entry,
    actionContracts: namespace.actionContracts,
    ...projectPluginAuthorModule(namespace, { mode: 'author' }),
  });
}

/** Evaluates current trusted author bytes in one fresh, process-local candidate scope. */
export async function evaluatePluginDevelopmentCandidate(input: Readonly<{
  locator: string;
  sourceAuthority: Extract<PluginRuntimeSourceAuthority, DevelopmentPluginSourceCustody>;
}>): Promise<Readonly<{
  evaluated: EvaluatedPluginAuthorSource;
  graph: PreparedPluginDevelopmentActivationGraph;
}>> {
  const entry = await resolvePluginAuthorSourceEntrypoint(input.locator);
  const typeScriptConfig = await resolvePluginAuthorTypeScriptConfigBoundary({
    packageRootPath: entry.packageRoot,
    entryPath: entry.entryPath,
  });
  const singleFileAliases = entry.kind === 'singleFile'
    ? await preparePluginSingleFileDevelopmentLoad(entry.entryPath)
    : {};
  const candidateScope = await createPluginTypeScriptCandidateScope({
    rootPath: entry.packageRoot,
    // Trusted-root tsconfig aliases never override the host SDK alias contract.
    ...await resolvePluginAuthorWorkspaceLoadOptions(entry.packageRoot, { ...typeScriptConfig.aliases, ...singleFileAliases }),
  });
  const namespace = await loadVerifiedPluginModule({
    entryPath: entry.entryPath,
    loadMode: 'source-ts',
    generationScope: candidateScope,
    cacheKey: `development-candidate:${input.sourceAuthority.observedRevision}`,
  });
  const evaluated = Object.freeze({
    entry,
    actionContracts: namespace.actionContracts,
    ...projectPluginAuthorModule(namespace),
  });
  return Object.freeze({
    evaluated,
    graph: Object.freeze({
      module: evaluated.module,
      candidateScope,
      sourceAuthority: input.sourceAuthority,
      rootPath: entry.packageRoot,
      entryPath: entry.entryPath,
    }),
  });
}

export async function evaluateManifestPluginDevelopmentCandidate(input: Readonly<{
  source: ResolvedLocalPathPluginSourceSuccess;
  sourceAuthority: Extract<PluginRuntimeSourceAuthority, DevelopmentPluginSourceCustody>;
}>): Promise<Readonly<{
  evaluated: EvaluatedPluginAuthorSource;
  graph: PreparedPluginDevelopmentActivationGraph;
}>> {
  const developmentEntry = input.source.manifest.entrypoints?.development?.trim();
  if (!developmentEntry) {
    throw new PluginAuthorSourceError(
      'plugin_author_entry_missing',
      `Plugin '${input.source.manifest.id}' has no development entrypoint`,
    );
  }
  const packageRoot = await realpath(input.source.pluginRootPath);
  const entryPath = await realpath(resolve(packageRoot, developmentEntry));
  if (entryPath === packageRoot || !isCanonicalAbsolutePathInsideRoot(packageRoot, entryPath)) {
    throw new PluginAuthorSourceError(
      'plugin_author_entry_missing',
      `Plugin development entry escapes its trusted package root: ${developmentEntry}`,
    );
  }
  assertAuthorEntryExtension(entryPath);
  const entry: PluginAuthorSourceEntry = Object.freeze({
    kind: 'packageRoot',
    locator: packageRoot,
    packageRoot,
    entryPath,
  });
  const typeScriptConfig = await resolvePluginAuthorTypeScriptConfigBoundary({
    packageRootPath: packageRoot,
    entryPath,
  });
  const candidateScope = await createPluginTypeScriptCandidateScope({
    rootPath: packageRoot,
    ...await resolvePluginAuthorWorkspaceLoadOptions(packageRoot, typeScriptConfig.aliases),
  });
  const namespace = await loadVerifiedPluginModule({
    entryPath,
    loadMode: 'source-ts',
    generationScope: candidateScope,
    cacheKey: `development-candidate:${input.sourceAuthority.observedRevision}`,
  });
  const evaluated = Object.freeze({
    entry,
    actionContracts: namespace.actionContracts,
    ...projectPluginAuthorModule({ ...namespace, manifest: input.source.manifest }),
  });
  return Object.freeze({
    evaluated,
    graph: Object.freeze({
      module: evaluated.module,
      candidateScope,
      sourceAuthority: input.sourceAuthority,
      rootPath: packageRoot,
      entryPath,
    }),
  });
}

export async function evaluatePluginAuthorStagingSource(input: Readonly<{
  locator: string;
  rootPath: string;
  loadModule?: (entryPath: string) => Promise<PluginModuleNamespace>;
}>): Promise<Readonly<{
  evaluated: EvaluatedPluginAuthorSource;
  graph: PreparedPluginAuthorStagingGraph;
}>> {
  const entry = await resolvePluginAuthorSourceEntrypoint(input.locator);
  const typeScriptConfig = await resolvePluginAuthorTypeScriptConfigBoundary({
    packageRootPath: entry.packageRoot,
    entryPath: entry.entryPath,
  });
  let loadModule = input.loadModule;
  if (!loadModule) {
    const generationScope = createPluginTypeScriptGenerationScope(
      await resolvePluginAuthorWorkspaceLoadOptions(entry.packageRoot, typeScriptConfig.aliases),
    );
    loadModule = entryPath => loadVerifiedPluginModule({
      entryPath,
      loadMode: 'source-ts',
      generationScope,
    });
  }
  const namespace = await loadModule(entry.entryPath);
  const evaluated = Object.freeze({
    entry,
    actionContracts: namespace.actionContracts,
    ...projectPluginAuthorModule(namespace),
  });
  return Object.freeze({
    evaluated,
    graph: Object.freeze({
      module: evaluated.module,
      loadModule,
      rootPath: input.rootPath,
      entryPath: entry.entryPath,
    }),
  });
}

export async function resolvePluginAuthorStagingModule(input: Readonly<{
  graph: Pick<PreparedPluginAuthorStagingGraph, 'rootPath' | 'entryPath' | 'loadModule'>;
  module: string;
}>): Promise<PluginRelativeModuleResolution<Record<string, unknown>>> {
  const rootPath = await realpath(resolve(input.graph.rootPath));
  const entryPath = await realpath(resolve(input.graph.entryPath));
  const candidateBase = resolve(dirname(entryPath), input.module);
  const candidates = resolvePluginModuleCandidatePaths({
    candidateBase,
    loadMode: 'source-ts',
  });
  let modulePath: string | null = null;
  for (const candidate of candidates) {
    try {
      const metadata = await lstat(candidate);
      if (metadata.isSymbolicLink()) {
        throw new Error(`Runner module '${input.module}' must be a real author source file`);
      }
      if (!metadata.isFile()) continue;
      modulePath = await realpath(candidate);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') throw error;
    }
  }
  if (!modulePath) {
    throw new Error(`Runner module '${input.module}' was not found in the owned author generation`);
  }
  const relativeModulePath = relative(rootPath, modulePath);
  if (
    modulePath === rootPath
    || !isCanonicalAbsolutePathInsideRoot(rootPath, modulePath)
  ) {
    throw new Error(`Runner module '${input.module}' escapes the owned author generation`);
  }
  if (modulePath === entryPath) {
    throw new Error(`Runner module '${input.module}' must be a leaf distinct from the plugin activation entry`);
  }
  return Object.freeze({
    module: await input.graph.loadModule(modulePath),
    normalizedModulePath: relativeModulePath.split(sep).join('/'),
    loadMode: 'source-ts',
  });
}

export function projectEvaluatedPluginDevelopmentSource(
  evaluated: EvaluatedPluginAuthorSource,
): ProjectedPluginAuthorModule {
  const relativeEntryPath = relative(
    evaluated.entry.packageRoot,
    evaluated.entry.entryPath,
  ).replaceAll('\\', '/');
  const manifestResult = ingestPluginManifestV2({
    ...evaluated.manifest,
    entrypoints: {
      ...evaluated.manifest.entrypoints,
      development: `./${relativeEntryPath}`,
    },
  });
  if (!manifestResult.ok) {
    throw new PluginAuthorSourceError(
      'plugin_author_manifest_invalid',
      `Plugin development manifest projection is invalid: ${invalidManifestMessage(manifestResult)}`,
    );
  }
  return Object.freeze({
    manifest: manifestResult.manifest,
    canonicalManifestJson: serializeCanonicalPluginManifest(manifestResult.manifest),
    module: evaluated.module,
  });
}
