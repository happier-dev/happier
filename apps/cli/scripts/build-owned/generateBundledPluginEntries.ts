/**
 * BUNDLED-PLUGIN PROJECTION PUBLISHER — SINGLE PRODUCER, SINGLE OWNER.
 *
 * Owner: `apps/cli` build-owned scripts. This module is the ONLY producer of the
 * generated bundled-plugin and bundled-Voice projection files listed below. They are emitted
 * artifacts, not source.
 *
 * Emitted artifacts (never hand-edit any of these). The COMPLETE set is the one
 * this module writes — read the `…OutPath` declarations in `main` for it, never
 * a prose list, which has already drifted once. The set spans `apps/cli`,
 * `apps/ui`, `packages/agents` and `packages/protocol`; these are the ones most
 * often reached for:
 *   - apps/cli/src/plugins/projection/registry/sources/generatedBundledPluginManifests.ts
 *   - apps/cli/src/plugins/projection/registry/sources/generatedBundledPlugins.ts
 *   - apps/ui/sources/agents/registry/generatedBundledPluginEntries.ts (plus its
 *     .agentSettings/.sessionAgentBehaviors/.uiBehaviorOverrides/.visibleMessageResolvers siblings)
 *   - apps/ui/sources/text/bundledPluginTranslationKeys.generated.ts
 *   - apps/ui/sources/text/bundledPluginTranslations/<locale>.generated.ts
 *   - apps/ui/sources/voice/registry/generatedBundledVoiceEntries.ts
 *   - apps/ui/sources/voice/registry/generatedBundledVoiceDirectSpeech.ts
 *   - apps/ui/sources/voice/registry/generatedBundledVoiceRuntimeEntries.ts
 *     (platform siblings only when manifest-declared membership differs)
 *   - packages/agents/src/generated/** and packages/protocol/src/agents/generated/**
 *
 * RULE 1 — change the generator, never the emitted file. A hand edit to any
 * emitted artifact above is erased by the next run and is a review finding. If an
 * artifact is wrong, the defect is in this module, in a bundled plugin's
 * manifest, or in the bundled-plugin membership list.
 *
 * RULE 2 — regeneration is the LAST step of a batch, run ONCE. Several programs
 * add, rename or re-manifest bundled plugins; each such change invalidates the
 * complete emitted set. Two concurrent regenerations clobber each other, so land every
 * manifest/membership source change in the batch first, then regenerate once:
 *
 *   node --import ./packages/cli-common/registerSourceRuntime.mjs --conditions=happier-source --experimental-strip-types apps/cli/scripts/build-owned/generateBundledPluginEntries.ts --mode write
 *
 * RULE 3 — the semantic drift gate already exists; do not add a second one.
 * It runs this same publisher in check mode and fails when an emitted
 * semantic projection differs from a fresh run:
 *
 *   pnpm run test:migration:bundled-plugin-projections           # --mode check --scope projections
 *
 * App-preseed byte graphs are owned separately by the `apps/ui` prebuild.
 * The retired whole-repo build-determinism re-stage gate is intentionally
 * absent: byte equality across a shared-dependency rebuild is not a
 * plugin-projection contract. The semantic gate is reached in CI through
 * `test:migration:governance` (`.github/workflows/tests.yml`).
 *
 * RULE 4 — the producer and its tracked projections are ONE publication closure;
 * land them in one commit. Splitting them breaks `test:migration:governance` in
 * CI: either the tracked compatibility entrypoint re-exports a producer CI does
 * not have, or the tracked artifacts record bytes no tracked producer can emit.
 * Establish the closure's membership from `git ls-tree -r --name-only HEAD
 * <path>` at the moment you commit — never from a filename, an artifact count,
 * or an earlier note in a comment, each of which has already drifted here.
 * Packaged executable bytes are ignored publication outputs. Some plugin.json
 * files remain tracked; the same semantic check validates every present copy.
 *
 * `apps/cli/AGENTS.md` ("Generated bundled-plugin artifacts") owns this rule;
 * this note points at it rather than restating a second copy.
 */
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { readIndexedBundledDeclarationManifest } from '../../src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import '../../../../packages/cli-common/registerSourceRuntime.mjs';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { AgentId } from '@happier-dev/agents';
import { createCliSourceLoader } from '../../../../packages/cli-common/cliSourceLoader.mjs';
import { resolveBundledDaemonEntryPath, resolveWorkspaceSource } from '../../../../packages/cli-common/sourceRuntimeEntries.mjs';
import { readAgentNativeHomeEnvironmentKeys } from '../../src/plugins/authoring/agentNativeHomeEnvironmentKeys.ts';
import { projectPackedSessionRunnerModulePath } from '../../src/plugins/authoring/projectPackedSessionRunnerModulePath.ts';
import { isPluginTestSupportPath, parseBundledPluginPublicationFailures } from '../../../../packages/cli-common/bundledPluginPublicationPolicy.mjs';
import { serializeTerminalBuildFailure } from '../../../../scripts/workspaces/buildInputConvergence.mjs';
import {
  resolveWorkspaceBundleLockPath,
  withWorkspaceBundleLock,
  type WorkspaceBundleLockContext,
} from '../../../../packages/cli-common/workspaceBundleLock.mjs';
import {
  pluginPackageNameToPackageId,
  readBundledPluginPackageNames,
  syncCliBundledPluginMembership,
} from './bundledPluginMembership.ts';
import { requiresBundledPackagedRuntime } from './bundledPackagedRuntimeEligibility.ts';
import { PLUGIN_HOST_SHARED_RUNTIME_PACKAGES } from '../pluginHostSharedRuntimePackages.mjs';
import { readAndAssertBundledProviderVerificationsV1 } from './bundledProviderVerification.ts';
import {
  assertGeneratedOutputMatches,
  publishCoherentProjectionOutputs,
  removeRetiredGeneratedOutput,
  writeFileAtomic,
  type CoherentProjectionOutput,
  type GeneratorMode,
  type ProjectionPublicationLease,
} from './bundledPlugins/outputs.ts';
import { mapWithConcurrency, readProjectionInspectionWidth } from './bundledPlugins/concurrency.ts';
import { compactActionSchemas } from './bundledPlugins/actionSchemas.ts';
import {
  prepareCanonicalRuntimeWorkspacePackages,
  selectCanonicalRuntimeWorkspacePackageRoots,
} from './bundledPlugins/runtimeWorkspaces.mjs';
export { selectCanonicalRuntimeWorkspacePackageRoots } from './bundledPlugins/runtimeWorkspaces.mjs';
import {
  BUNDLED_VOICE_RUNTIME_PLATFORMS,
  resolveBundledVoiceRuntimeProjectionOutPath,
  resolveGeneratorHostProjectionOutPaths,
  resolveBundledPluginTranslationLocaleDirectory,
} from './bundledPlugins/projectionPaths.mjs';
import { createBundledPluginTimingReporter } from './bundledPlugins/timing.ts';
import {
  inspectTypescriptModule as importTypescriptModule,
  withTypescriptModuleInspectionSession,
} from './bundledPlugins/typescriptModuleInspection.ts';
import {
  parseGeneratorCliArgs,
  normalizeCanonicalGeneratorPublication,
  resolvePluginAuthorRuntimeLoadScope,
  resolveSelectedBundledPluginPackageNames,
  shouldEvaluateBundledRuntimeSource,
  type PluginAuthorRuntimeLoadScope,
  type GeneratorOptions,
  type GeneratorScope,
} from './bundledPlugins/options.ts';
import {
  assertHostCanExcludeBundledPlugin,
  createBundledPluginPublicationFailure,
  resolveBundledPluginPublicationFailures,
  writeBundledPluginPublicationFailures,
  type BundledPluginPublicationFailure,
} from '../../../../scripts/workspaces/bundledPluginPublicationFailure.mjs';

import { bundledPluginManifestAssetRelativePath } from './bundledPlugins/manifestAssetPath.mjs';
import { renderCliBundledAgentRegistrationBindingsTs } from './bundledPlugins/agentRegistrationBindings.ts';
import {
  collectBundledAgentContributionIdentities,
  renderAgentIdsTs,
  renderAgentRuntimeDescriptorReadersTs,
  renderBundledAgentDefinitionsTs,
} from './bundledPlugins/agentFacts.ts';
export { collectBundledAgentContributionIdentities } from './bundledPlugins/agentFacts.ts';
import {
  renderGeneratedExternalSessionSourcesTs,
  renderProtocolAgentProviderIdsV1Ts,
  renderProtocolBuiltInLegacyConnectedAccountCompatibilityTs,
  renderProtocolBundledAgentIdentitiesV1Ts,
  renderProtocolSessionPresentationCompatV1Ts,
  renderProtocolCodexNativeHomePolicyTs,
} from './bundledPlugins/protocol.ts';
import {
  buildVisibleMessageDescriptor,
  hasDescriptorFields,
  renderBundledPluginTranslationsTs,
  renderBundledPluginTranslationKeysTs,
  renderBundledSessionAgentBehaviorsTs,
  renderBundledUiBehaviorOverridesTs,
  renderBundledVisibleMessageResolversTs,
  renderUiBundledPluginEntriesTs,
  renderBundledAgentPresentationTs,
  toAgentConstPrefix,
} from './bundledPlugins/agentUi.ts';
import { renderRetainedUiBundledPluginEntriesTs } from './bundledPlugins/retainedUi.ts';
import { renderBundledBrandAssetsTs } from './bundledPlugins/brandAssets.ts';
import {
  renderBundledVoiceDirectSpeechTs,
  renderBundledVoiceEntriesTs,
  readPublishedBundledVoicePresentations,
  renderBundledVoiceSelectionOptionsTs,
  renderBundledVoiceRuntimeEntriesTs,
} from './bundledPlugins/voice.ts';
import {
  isJsonObject,
  isRecord,
  manifestDeclaresDaemonEntrypoint,
  readJsonObjectProperty,
  readManifestContributionArray,
  readOptionalJsonStringProperty,
  readRequiredContributionId,
  readRequiredRecord,
  readRequiredString,
} from './bundledPlugins/literals.ts';
import {
  BUILT_IN_LEGACY_CONNECTED_ACCOUNT_OPERATION_IDS,
} from './bundledPlugins/projectionFacts.ts';
import type {
  AgentPredecessorMessageMetaWriterImportSource,
  AgentSessionBehaviorSource,
  AgentUiBehaviorDescriptorSource,
  AgentUiDescriptor,
  BuiltInLegacyConnectedAccountCompatibilityProjection,
  BuiltInLegacyConnectedAccountCompatibilitySource,
  BuiltInLegacyConnectedAccountOperation,
  BuiltInLegacyConnectedAccountPeerOperations,
  BundledFirstPartyAgentRegistrationIdentity,
  BundledFirstPartyVoicePackageId,
  BundledFirstPartyVoiceProjectionSource,
  BundledPluginManifestJson,
  BundledPluginPackage,
  BundledVoiceRuntimePlatform,
  ExternalSessionKeySegmentDescriptor,
  ExternalSessionSchemaFieldDescriptor,
  ExternalSessionSchemaRefinementDescriptor,
  ExternalSessionSourceDeclaration,
  JsonObject,
  JsonValue,
  PluginManifestJson,
  PluginManifestSerializerModule,
  ProtocolExternalSessionSourceProjectionDescriptor,
  ProviderRuntimeDescriptorReaderContributionDescriptor,
  ProviderSessionIdRuntimeDescriptorReaderContributionDescriptor,
  ReleasedFlatSessionMetadataRuntimeDescriptorReaderContributionDescriptor,
  SessionSubagentVisibleMessageResolverSource,
} from './bundledPlugins/projectionFacts.ts';

type Mode = GeneratorMode;

/**
 * `--mode check` answers two independent questions that used to share one name.
 *
 * `projections` compares the generated projections against the bundled plugin
 * sources and the bundle bytes **as installed on disk**. Every input is owned by
 * `packages/plugins/*`, so a failure names a plugin-source or projection defect.
 *
 * `all` additionally re-stages every bundled daemon runtime with esbuild and
 * requires the installed bytes to equal that fresh build. That staging runs
 * `bundle: true, packages: 'bundle'`
 * (`apps/cli/src/plugins/authoring/bundleDaemonRuntime.ts`), so the current
 * `plugin-sdk`/`protocol` output is inlined into every bundle: rebuilding one
 * shared workspace dependency changes all bundled runtimes at once, and the
 * recorded artifact digests with them. That is a whole-repo build-determinism
 * fact, not a plugin-projection fact, and it cannot be stable while a shared
 * inlined dependency is regenerating.
 *
 * Ordinary `--mode write` publishes the full scope; bounded source preparation
 * modes (`--compiler-inputs`, `--agent-definitions`) remain owned by this writer.
 */
type AgentsWorkspaceModule = typeof import('@happier-dev/agents');
type AgentIdsWorkspaceModule = typeof import('@happier-dev/agents/agent-ids');
type AgentsManifestWorkspaceModule = typeof import('@happier-dev/agents/manifest');
type AgentsDefinitionsWorkspaceModule = typeof import('@happier-dev/agents/definitions');
type AgentsCliRuntimeWorkspaceModule = typeof import('@happier-dev/agents/cli/runtime');
type CliCommonWorkspacesModule = typeof import('@happier-dev/cli-common/workspaces');
type ProtocolWorkspaceModule = typeof import('@happier-dev/protocol');
type ProtocolConnectedServiceWorkspaceModule = typeof import('@happier-dev/protocol/connect/connected-service-bindings');
type ProtocolContributionIdentityWorkspaceModule = typeof import('@happier-dev/protocol/plugins/contribution-identity');
type ProtocolManifestWorkspaceModule = typeof import('@happier-dev/protocol/plugins/manifest');
type ExternalSessionProjectionSchemas = Pick<ProtocolManifestWorkspaceModule,
  'PluginBackendExternalSessionSourceDeclarationV1Schema' | 'PluginBackendExternalSessionSourceInstanceV1Schema'>;
type ProtocolContributionsV2WorkspaceModule = typeof import('@happier-dev/protocol/plugins/contributions/v2');
type PluginDaemonRuntimeStagingModule = typeof import(
  '../../src/plugins/authoring/bundleDaemonRuntime.ts'
);
type PluginDaemonOutputManifestModule = typeof import(
  '../../src/plugins/authoring/daemonOutputManifest.ts'
);
type PluginRuntimeStagingSourceModule = typeof import(
  '../../src/plugins/authoring/runtimeStagingSource.ts'
);
type GeneratorWorkspaceDependencies = Readonly<{
  agents: Readonly<Pick<
    AgentsWorkspaceModule,
    | 'AGENT_IDS'
    | 'CANONICAL_AGENTS_CORE'
    | 'getAllAgentDefinitionContracts'
    | 'getAgentCatalogDefinition'
    | 'getAgentCliRuntimeSpec'
  >> & Pick<AgentIdsWorkspaceModule, 'BUNDLED_AGENT_CONTRIBUTION_IDENTITIES'>;
  cliCommonWorkspaces: Readonly<Pick<
    CliCommonWorkspacesModule,
    | 'bundleWorkspacePackage'
    | 'resolveWorkspaceBundlesFromPackageJson'
  >>;
  protocol: Readonly<Pick<
    ProtocolWorkspaceModule,
    | 'ConnectedServiceIdSchema'
    | 'buildQualifiedPluginContributionKey'
    | 'derivePluginDaemonContributionRegistrationRights'
    | 'ingestPluginManifestV2'
    | 'isDynamicPluginResourceContributionV2'
  > & ExternalSessionProjectionSchemas>;
}>;
type BundledAgentCatalogDependencies = Readonly<{
  agents: Readonly<Pick<AgentIdsWorkspaceModule, 'AGENT_IDS'>>;
}>;
type BundledPluginManifestDependencies = Readonly<{
  protocol: Pick<GeneratorWorkspaceDependencies['protocol'],
    'ingestPluginManifestV2' | 'derivePluginDaemonContributionRegistrationRights'>;
}>;
/**
 * The bounded dependency slice the compiler-input projection may use.
 *
 * The existing generated Agent id module is strictly upstream of `cli-common`
 * and `plugin-sdk`, whose compilation these inputs unblock. The prepass must
 * not ingest committed plugin manifests: those artifacts can legitimately be
 * stale until the full source publisher has regenerated them under the same
 * publication lease.
 */
type GeneratedCompilerInputDependencies = Readonly<{
  agents: Readonly<Pick<
    AgentIdsWorkspaceModule,
    'AGENT_IDS' | 'BUNDLED_AGENT_CONTRIBUTION_IDENTITIES'
  >>;
}>;

const CANONICAL_GENERATOR_REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const CANONICAL_WORKSPACE_PACKAGE_DIRS = Object.freeze({
  '@happier-dev/agents': 'packages/agents',
  '@happier-dev/cli-common': 'packages/cli-common',
  '@happier-dev/protocol': 'packages/protocol',
} as const);

function resolveCanonicalWorkspaceModulePath(
  packageName: keyof typeof CANONICAL_WORKSPACE_PACKAGE_DIRS,
  subpath = '.',
  repoRoot = CANONICAL_GENERATOR_REPO_ROOT,
): string {
  const packageRoot = resolve(repoRoot, CANONICAL_WORKSPACE_PACKAGE_DIRS[packageName]);
  const manifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  return resolveWorkspaceSource(new Map([[packageName, { root: packageRoot, manifest }]]),
    subpath === '.' ? packageName : `${packageName}/${subpath}`);
}

async function importCanonicalWorkspaceModule(
  packageName: keyof typeof CANONICAL_WORKSPACE_PACKAGE_DIRS,
  subpath = '.',
  repoRoot = CANONICAL_GENERATOR_REPO_ROOT,
): Promise<unknown> {
  return await importPluginAuthorRuntimeModules(async (tsImport) =>
    await tsImport(pathToFileURL(resolveCanonicalWorkspaceModulePath(packageName, subpath, repoRoot)).href, import.meta.url));
}

async function loadGeneratorWorkspaceDependencies(): Promise<GeneratorWorkspaceDependencies> {
  const [
    agentIds,
    agentsManifest,
    agentsDefinitions,
    agentsCliRuntime,
    cliCommonWorkspaces,
    protocolConnectedService,
    protocolContributionIdentity,
    protocolManifest,
    protocolContributionsV2,
  ] = await Promise.all([
    importCanonicalWorkspaceModule('@happier-dev/agents', 'agent-ids'),
    importCanonicalWorkspaceModule('@happier-dev/agents', 'manifest'),
    importCanonicalWorkspaceModule('@happier-dev/agents', 'definitions'),
    importCanonicalWorkspaceModule('@happier-dev/agents', 'cli/runtime'),
    importCanonicalWorkspaceModule('@happier-dev/cli-common', 'workspaces'),
    importCanonicalWorkspaceModule('@happier-dev/protocol', 'connect/connected-service-bindings'),
    importCanonicalWorkspaceModule('@happier-dev/protocol', 'plugins/contribution-identity'),
    importCanonicalWorkspaceModule('@happier-dev/protocol', 'plugins/manifest'),
    importCanonicalWorkspaceModule('@happier-dev/protocol', 'plugins/contributions/v2'),
  ]) as [
    AgentIdsWorkspaceModule,
    AgentsManifestWorkspaceModule,
    AgentsDefinitionsWorkspaceModule,
    AgentsCliRuntimeWorkspaceModule,
    CliCommonWorkspacesModule,
    ProtocolConnectedServiceWorkspaceModule,
    ProtocolContributionIdentityWorkspaceModule,
    ProtocolManifestWorkspaceModule,
    ProtocolContributionsV2WorkspaceModule,
  ];
  return Object.freeze({
    agents: Object.freeze({
      AGENT_IDS: agentIds.AGENT_IDS,
      BUNDLED_AGENT_CONTRIBUTION_IDENTITIES: agentIds.BUNDLED_AGENT_CONTRIBUTION_IDENTITIES,
      CANONICAL_AGENTS_CORE: agentsManifest.CANONICAL_AGENTS_CORE,
      getAllAgentDefinitionContracts: agentsDefinitions.getAllAgentDefinitionContracts,
      getAgentCatalogDefinition: agentsDefinitions.getAgentCatalogDefinition,
      getAgentCliRuntimeSpec: agentsCliRuntime.getAgentCliRuntimeSpec,
    }),
    cliCommonWorkspaces: Object.freeze({
      bundleWorkspacePackage: cliCommonWorkspaces.bundleWorkspacePackage,
      resolveWorkspaceBundlesFromPackageJson: cliCommonWorkspaces.resolveWorkspaceBundlesFromPackageJson,
    }),
    protocol: Object.freeze({
      ConnectedServiceIdSchema: protocolConnectedService.ConnectedServiceIdSchema,
      PluginBackendExternalSessionSourceDeclarationV1Schema: protocolManifest.PluginBackendExternalSessionSourceDeclarationV1Schema,
      PluginBackendExternalSessionSourceInstanceV1Schema: protocolManifest.PluginBackendExternalSessionSourceInstanceV1Schema,
      buildQualifiedPluginContributionKey:
        protocolContributionIdentity.buildQualifiedPluginContributionKey,
      derivePluginDaemonContributionRegistrationRights:
        protocolManifest.derivePluginDaemonContributionRegistrationRights,
      ingestPluginManifestV2: protocolManifest.ingestPluginManifestV2,
      isDynamicPluginResourceContributionV2:
        protocolContributionsV2.isDynamicPluginResourceContributionV2,
    }),
  });
}

async function loadBundledPluginManifestDependencies(repoRoot = CANONICAL_GENERATOR_REPO_ROOT): Promise<BundledPluginManifestDependencies> {
  const protocol = await importCanonicalWorkspaceModule(
    '@happier-dev/protocol', 'plugins/manifest', repoRoot,
  ) as ProtocolManifestWorkspaceModule;
  return Object.freeze({ protocol: Object.freeze({
    ingestPluginManifestV2: protocol.ingestPluginManifestV2,
    derivePluginDaemonContributionRegistrationRights: protocol.derivePluginDaemonContributionRegistrationRights,
  }) });
}

/**
 * Loads only the Agents runtime the compiler-input projection reads.
 *
 * `loadGeneratorWorkspaceDependencies` additionally imports
 * `@happier-dev/cli-common/workspaces`, whose `dist` cannot exist yet when this
 * projection runs: `cli-common` compiles `BUNDLED_AGENT_CONTRIBUTION_IDENTITIES`
 * out of the very file this projection publishes.
 */
async function loadGeneratedCompilerInputDependencies(): Promise<GeneratedCompilerInputDependencies> {
  const agentIds = await importCanonicalWorkspaceModule(
    '@happier-dev/agents',
    'agent-ids',
  ) as AgentIdsWorkspaceModule;
  return Object.freeze({
    agents: Object.freeze({
      AGENT_IDS: agentIds.AGENT_IDS,
      BUNDLED_AGENT_CONTRIBUTION_IDENTITIES: agentIds.BUNDLED_AGENT_CONTRIBUTION_IDENTITIES,
    }),
  });
}

type PluginAuthorRuntimeModules = Readonly<{
  staging: PluginDaemonRuntimeStagingModule;
  source: PluginRuntimeStagingSourceModule;
  manifestSerializer: PluginManifestSerializerModule;
}>;

type PluginAuthorRuntimeSupportModules = Pick<PluginAuthorRuntimeModules, 'staging' | 'source'>;

let pluginManifestSerializerPromise: Promise<PluginManifestSerializerModule> | null = null;
let pluginDaemonOutputManifestPromise: Promise<PluginDaemonOutputManifestModule> | null = null;
let pluginAuthorRuntimeSupportModulesPromise: Promise<PluginAuthorRuntimeSupportModules> | null = null;

let generatorSourceLoader: Promise<import('tsx/esm/api').NamespacedUnregister> | undefined;
const isGeneratorCli = import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
let importFromGeneratorProcess = false;

export async function importPluginAuthorRuntimeModules<T>(
  operation: (sourceImport: (specifier: string, parent: string) => Promise<unknown>) => Promise<T>,
): Promise<T> {
  if (importFromGeneratorProcess) {
    return await operation((specifier, parent) => import(new URL(specifier, parent).href));
  }
  // All dependencies and authoring modules share one invocation's source graph.
  // tsImport() creates a new namespace per call, duplicating that graph.
  generatorSourceLoader ??= createCliSourceLoader('happier-bundled-plugin-generator');
  const loader = await generatorSourceLoader;
  return await operation(loader.import);
}

async function loadPluginManifestSerializerModule(): Promise<PluginManifestSerializerModule> {
  pluginManifestSerializerPromise ??= importPluginAuthorRuntimeModules(async (tsImport) => (
    await tsImport(new URL(
      '../../src/plugins/manifest/serialize.ts',
      import.meta.url,
    ).href, import.meta.url) as PluginManifestSerializerModule
  ));
  return await pluginManifestSerializerPromise;
}

async function loadPluginDaemonOutputManifestModule(): Promise<PluginDaemonOutputManifestModule> {
  pluginDaemonOutputManifestPromise ??= importPluginAuthorRuntimeModules(async (tsImport) => (
    await tsImport(new URL(
      '../../src/plugins/authoring/daemonOutputManifest.ts',
      import.meta.url,
    ).href, import.meta.url) as PluginDaemonOutputManifestModule
  ));
  return await pluginDaemonOutputManifestPromise;
}

async function loadPluginAuthorRuntimeSupportModules(): Promise<PluginAuthorRuntimeSupportModules> {
  pluginAuthorRuntimeSupportModulesPromise ??= importPluginAuthorRuntimeModules(async (tsImport) => {
    const [staging, source] = await Promise.all([
      tsImport(new URL(
        '../../src/plugins/authoring/bundleDaemonRuntime.ts',
        import.meta.url,
      ).href, import.meta.url) as Promise<PluginDaemonRuntimeStagingModule>,
      loadPluginRuntimeStagingSourceModule(),
    ]);
    return Object.freeze({ staging, source });
  });
  return await pluginAuthorRuntimeSupportModulesPromise;
}

async function loadPluginRuntimeStagingSourceModule(): Promise<PluginRuntimeStagingSourceModule> {
  return await importPluginAuthorRuntimeModules(async (sourceImport) => (
    await sourceImport(new URL('../../src/plugins/authoring/runtimeStagingSource.ts', import.meta.url).href,
      import.meta.url) as PluginRuntimeStagingSourceModule
  ));
}

async function loadPluginAuthorRuntimeModules(): Promise<PluginAuthorRuntimeModules> {
  const manifestSerializer = await loadPluginManifestSerializerModule();
  const { staging, source } = await loadPluginAuthorRuntimeSupportModules();
  return Object.freeze({ staging, source, manifestSerializer });
}

async function loadPluginAuthorRuntimeForScope(scope: PluginAuthorRuntimeLoadScope): Promise<void> {
  if (scope === 'none') return;
  if (scope === 'manifest') {
    await loadPluginManifestSerializerModule();
    return;
  }
  await loadPluginAuthorRuntimeModules();
}
type BundledPluginManifestParser = Readonly<Pick<
  ProtocolWorkspaceModule,
  'ingestPluginManifestV2'
>>;
type BundledManifestContribution = Readonly<{
  id: string;
  definition: JsonValue;
  metadata: BundledFirstPartyPluginMetadataSource;
}>;
type BundledFirstPartyPluginMetadataSource = Readonly<{
  activationEvents?: readonly string[];
  agentId?: string;
  manifestPath: string;
  packageName: string;
  packageVersion: string;
  pluginId: string;
  pluginPackageId: string;
}>;
type BundledPluginSourceProjectionFacts = Readonly<{
  agentId?: string;
  agentDefinition?: JsonValue;
  agentNativeHomeEnvironmentKeys?: readonly string[];
  agentUiDescriptor?: AgentUiDescriptor;
  agentPredecessorMessageMetaWriter?: AgentPredecessorMessageMetaWriterImportSource;
  releasedFlatSessionMetadataRuntimeDescriptorReader?: ReleasedFlatSessionMetadataRuntimeDescriptorReaderContributionDescriptor;
  builtInLegacyConnectedAccountCompatibility?:
    readonly BuiltInLegacyConnectedAccountCompatibilitySource[];
}>;
type ReleasedFlatSessionMetadataRuntimeDescriptorReaderProjectionDescriptor =
  | ProviderSessionIdRuntimeDescriptorReaderContributionDescriptor
  | ProviderRuntimeDescriptorReaderContributionDescriptor;
type AgentCommandSurfaceSource = Readonly<{
  rootHelpLabel?: string;
  rootHelpDescription?: string;
  rootHelpDetail?: string;
  allowTmux?: boolean;
}>;
type AgentCommandPolicySource = Readonly<{
  daemonAutostartDefault?: 'preferLocalTui';
}>;
type BuiltInProviderContributionSource = Readonly<{
  id: string;
  definition: JsonValue;
  runtimeSpec: JsonValue;
  cliSubcommand: string;
  vendorResumeSupport: string;
  commandSurface?: AgentCommandSurfaceSource;
  commandPolicy?: AgentCommandPolicySource;
}>;

const BUNDLED_FIRST_PARTY_VOICE_PLUGIN_IDS: Readonly<Record<BundledFirstPartyVoicePackageId, string>> = Object.freeze({
  codex: 'happier.agent.codex',
  elevenlabs: 'happier.voice.elevenlabs',
  google: 'happier.voice.google',
  openai: 'happier.voice.openai',
  'openai-compat': 'happier.voice.openai-compat',
  xai: 'happier.voice.xai',
});
const BUNDLED_FIRST_PARTY_VOICE_PACKAGE_IDS = Object.freeze(
  Object.keys(BUNDLED_FIRST_PARTY_VOICE_PLUGIN_IDS) as BundledFirstPartyVoicePackageId[],
);
// Presentation/order continuity for collectGeneratedAgentIds and provider
// registration sorting only. Membership still comes from authored definitions;
// an unlisted Agent is appended rather than excluded.
const STABLE_AGENT_ID_ORDER = Object.freeze([
  'claude',
  'codex',
  'opencode',
  'antigravity',
  'gemini',
  'grok',
  'auggie',
  'qwen',
  'kimi',
  'kilo',
  'kiro',
  'devin',
  'fx',
  'droid',
  'codebuddy',
  'cursor',
  'ohMyPi',
  'pi',
  'copilot',
  'coderabbit',
  'deepsec',
] as const);
// Frozen AgentProviderIdV1 wire vocabulary consumed by the Protocol V1 codec.
// Modern qualified identities are generated from plugin declarations separately;
// adding a bundled Agent must not widen this released enum.
const PROTOCOL_AGENT_PROVIDER_IDS_V1 = Object.freeze([
  'claude',
  'codex',
  'opencode',
  'antigravity',
  'pi',
  'ohMyPi',
] as const);
function readJson(path: string): any {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function isBundledFirstPartyVoicePackageId(value: string): value is BundledFirstPartyVoicePackageId {
  return Object.prototype.hasOwnProperty.call(BUNDLED_FIRST_PARTY_VOICE_PLUGIN_IDS, value);
}

function assertJsonSerializable(value: unknown, path: string[] = []): asserts value is JsonValue {
  if (value === null) return;
  const t = typeof value;
  if (t === 'string' || t === 'number' || t === 'boolean') return;
  if (t === 'undefined' || t === 'bigint' || t === 'symbol' || t === 'function') {
    throw new Error(`Non-JSON value at ${path.join('.') || '<root>'}: ${t}`);
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertJsonSerializable(value[i], [...path, String(i)]);
    }
    return;
  }
  if (!isRecord(value)) {
    throw new Error(`Non-JSON object at ${path.join('.') || '<root>'}`);
  }
  for (const [k, v] of Object.entries(value)) {
    assertJsonSerializable(v, [...path, k]);
  }
}

function normalizeJsonSerializableValue(value: unknown, path: string[] = []): JsonValue | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const t = typeof value;
  if (t === 'string' || t === 'number' || t === 'boolean') return value;
  if (t === 'bigint' || t === 'symbol' || t === 'function') {
    throw new Error(`Non-JSON value at ${path.join('.') || '<root>'}: ${t}`);
  }
  if (Array.isArray(value)) {
    return value.map((entry, index) => (
      normalizeJsonSerializableValue(entry, [...path, String(index)]) ?? null
    ));
  }
  if (!isRecord(value)) {
    throw new Error(`Non-JSON object at ${path.join('.') || '<root>'}`);
  }
  const out: Record<string, JsonValue> = {};
  for (const [key, entry] of Object.entries(value)) {
    const normalized = normalizeJsonSerializableValue(entry, [...path, key]);
    if (normalized !== undefined) {
      out[key] = normalized;
    }
  }
  return out;
}

function readJsonSerializableValue(value: unknown, subject: string): JsonValue {
  const normalized = normalizeJsonSerializableValue(value, [subject]);
  if (normalized === undefined) {
    throw new Error(`Non-JSON value at ${subject}: undefined`);
  }
  return normalized;
}

function readManifestNestedContributionArray(
  manifest: PluginManifestJson,
  family: string,
  nestedFamily: string,
): readonly JsonValue[] {
  const contributes = manifest.contributes;
  if (!isRecord(contributes)) return [];
  const familyContributions = contributes[family];
  if (!isRecord(familyContributions)) return [];
  const value = familyContributions[nestedFamily];
  return Array.isArray(value) ? value : [];
}

function readRequiredContributionString(
  value: JsonValue,
  key: string,
  family: string,
  pluginPackageId: string,
): string {
  if (!isJsonObject(value) || typeof value[key] !== 'string' || value[key].trim().length === 0) {
    throw new Error(`Invalid ${family} contribution in ${pluginPackageId}: expected object with non-empty string ${key}`);
  }
  return value[key];
}

function readBackendContributionProviderId(
  value: JsonValue,
  family: string,
  pluginPackageId: string,
): string {
  const providerId = readOptionalJsonStringProperty(value, 'providerId');
  const legacyAgentId = readOptionalJsonStringProperty(value, 'agentId');
  if (providerId && legacyAgentId && providerId !== legacyAgentId) {
    throw new Error(`Invalid ${family} contribution in ${pluginPackageId}: providerId and legacy agentId must match`);
  }
  const resolvedProviderId = providerId ?? legacyAgentId;
  if (!resolvedProviderId) {
    throw new Error(`Invalid ${family} contribution in ${pluginPackageId}: expected object with non-empty string providerId`);
  }
  return resolvedProviderId;
}

function assertUniqueBundledContributionIds(
  family: string,
  contributions: readonly BundledManifestContribution[],
): void {
  const seen = new Map<string, BundledManifestContribution>();
  for (const contribution of contributions) {
    const existing = seen.get(contribution.id);
    if (existing) {
      throw new Error(
        `Duplicate bundled first-party ${family} contribution '${contribution.id}'`
        + ` from ${contribution.metadata.pluginPackageId}; already declared by ${existing.metadata.pluginPackageId}`,
      );
    }
    seen.set(contribution.id, contribution);
  }
}

function readOptionalString(record: Record<string, unknown>, key: string, path: string): string | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`Invalid agent UI descriptor at ${path}.${key}: expected non-empty string when present`);
  }
  return value;
}

function readRequiredBoolean(record: Record<string, unknown>, key: string, path: string): boolean {
  const value = record[key];
  if (typeof value !== 'boolean') {
    throw new Error(`Invalid agent UI descriptor at ${path}.${key}: expected boolean`);
  }
  return value;
}

function readRequiredNumber(record: Record<string, unknown>, key: string, path: string): number {
  const value = record[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Invalid agent UI descriptor at ${path}.${key}: expected finite number`);
  }
  return value;
}

function readOptionalBoolean(record: Record<string, unknown>, key: string, path: string): boolean | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') {
    throw new Error(`Invalid agent UI descriptor at ${path}.${key}: expected boolean`);
  }
  return value;
}

function readOptionalNumber(record: Record<string, unknown>, key: string, path: string): number | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Invalid agent UI descriptor at ${path}.${key}: expected finite number`);
  }
  return value;
}

function readNullableString(record: Record<string, unknown>, key: string, path: string): string | null {
  const value = record[key];
  if (value === null) return null;
  if (typeof value !== 'string') {
    throw new Error(`Invalid agent UI descriptor at ${path}.${key}: expected string or null`);
  }
  return value;
}

function readStringArray(record: Record<string, unknown>, key: string, path: string): readonly string[] {
  const value = record[key];
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    throw new Error(`Invalid agent UI descriptor at ${path}.${key}: expected string array`);
  }
  return value;
}

function readOptionalAgentUiSessionModes(
  record: Record<string, unknown>,
  path: string,
): AgentUiDescriptor['display']['sessionModes'] {
  const value = record.sessionModes;
  if (value === undefined) return undefined;
  const sessionModes = readRequiredRecord(value, `${path}.sessionModes`);
  const staticOptions = sessionModes.staticOptions;
  if (staticOptions === undefined) return {};
  if (!Array.isArray(staticOptions)) {
    throw new Error(`Invalid agent UI descriptor at ${path}.sessionModes.staticOptions: expected array`);
  }
  return {
    staticOptions: staticOptions.map((entry, index) => {
      const option = readRequiredRecord(entry, `${path}.sessionModes.staticOptions[${String(index)}]`);
      const descriptionKey = option.descriptionKey;
      if (descriptionKey !== undefined && typeof descriptionKey !== 'string') {
        throw new Error(
          `Invalid agent UI descriptor at ${path}.sessionModes.staticOptions[${String(index)}].descriptionKey: expected string`,
        );
      }
      return {
        id: readRequiredString(option, 'id', `${path}.sessionModes.staticOptions[${String(index)}]`),
        nameKey: readRequiredString(option, 'nameKey', `${path}.sessionModes.staticOptions[${String(index)}]`),
        ...(descriptionKey === undefined ? {} : { descriptionKey }),
      };
    }),
  };
}

function readOptionalJsonObjectDescriptor(
  record: Record<string, unknown>,
  key: string,
  path: string,
): JsonObject | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  const descriptor = readRequiredRecord(value, `${path}.${String(key)}`);
  const normalized = readJsonSerializableValue(descriptor, `${path}.${String(key)}`);
  if (!isJsonObject(normalized)) {
    throw new Error(`Invalid agent UI descriptor at ${path}.${String(key)}: expected object`);
  }
  return normalized;
}

function readOptionalReleasedFlatSessionMetadataRuntimeDescriptorReaderContribution(
  record: Record<string, unknown>,
  path: string,
): ReleasedFlatSessionMetadataRuntimeDescriptorReaderContributionDescriptor | undefined {
  const key = 'releasedFlatSessionMetadataRuntimeDescriptorReader';
  const value = record[key];
  if (value === undefined) return undefined;
  const contribution = readRequiredRecord(value, `${path}.${key}`);
  const kind = readRequiredString(contribution, 'kind', `${path}.${key}`);
  if (kind === 'providerRuntimeDescriptorReader') {
    const source = readOptionalString(contribution, 'source', `${path}.${key}`);
    const exportName = readOptionalString(contribution, 'exportName', `${path}.${key}`);
    if ((source === undefined) !== (exportName === undefined)) {
      throw new Error(`Invalid Agent definition at ${path}.${key}: source and exportName must be provided together`);
    }
    return {
      kind,
      agentId: readRequiredString(contribution, 'providerId', `${path}.${key}`),
      ...(source === undefined ? {} : { source, exportName }),
      generatedReader: readOptionalJsonObjectDescriptor(
        contribution,
        'generatedReader',
        `${path}.${key}`,
      ) ?? (() => {
        throw new Error(`Invalid Agent definition at ${path}.${key}.generatedReader: expected object`);
      })(),
    };
  }
  if (kind !== 'providerSessionId') {
    throw new Error(
      `Invalid Agent definition at ${path}.${key}.kind: expected providerSessionId or providerRuntimeDescriptorReader`,
    );
  }
  const runtimeHandle = readRequiredString(contribution, 'runtimeHandle', `${path}.${key}`);
  if (runtimeHandle !== 'providerSessionId') {
    throw new Error(`Invalid Agent definition at ${path}.${key}.runtimeHandle: expected providerSessionId`);
  }
  return {
    kind,
    agentId: readRequiredString(contribution, 'providerId', `${path}.${key}`),
    runtimeHandle,
  };
}

function rejectRetiredAgentRuntimeContributionsAggregate(
  value: JsonValue,
  definitionPath: string,
): void {
  if (!isRecord(value) || value.runtimeContributions === undefined) return;
  throw new Error(
    `Invalid Agent definition at ${definitionPath}.runtimeContributions: the private runtime-contribution aggregate is retired; declare each retained fact at its canonical Agent or Protocol owner`,
  );
}

function rejectRetiredProtocolExternalSessionSourceContribution(
  record: Record<string, unknown>,
  path: string,
): void {
  if (record.protocolExternalSessionSource === undefined) return;
  throw new Error(
    `Invalid agent runtime contribution at ${path}.protocolExternalSessionSource: declare external-session source schemas at manifest.contributes.agents[].surfaces.externalSession.sources[]`,
  );
}

function readOptionalAgentUiRuntimeInput(
  record: Record<string, unknown>,
  path: string,
): AgentUiDescriptor['display']['runtimeInput'] {
  const value = record.runtimeInput;
  if (value === undefined) return undefined;
  const runtimeInput = readRequiredRecord(value, `${path}.runtimeInput`);
  return {
    inFlightSteerSupported: readRequiredBoolean(
      runtimeInput,
      'inFlightSteerSupported',
      `${path}.runtimeInput`,
    ),
  };
}

function readAgentUiDescriptorExport(mod: Record<string, unknown>, descriptorPath: string): unknown {
  if ('AGENT_UI_DESCRIPTOR' in mod) return mod.AGENT_UI_DESCRIPTOR;
  if ('PLUGIN_UI_DESCRIPTOR' in mod) return mod.PLUGIN_UI_DESCRIPTOR;

  const descriptorExports = Object.entries(mod).filter(([name]) => name.endsWith('_UI_DESCRIPTOR'));
  if (descriptorExports.length === 1) {
    return descriptorExports[0]?.[1];
  }
  if (descriptorExports.length > 1) {
    throw new Error(`Expected one agent UI descriptor export in ${descriptorPath}, found ${descriptorExports.length}`);
  }
  throw new Error(`Expected AGENT_UI_DESCRIPTOR export in ${descriptorPath}`);
}

function normalizeAgentUiDescriptor(value: unknown, descriptorPath: string): AgentUiDescriptor {
  assertJsonSerializable(value);

  const root = readRequiredRecord(value, descriptorPath);
  if (root.projection !== undefined) {
    throw new Error(
      `Invalid agent UI descriptor at ${descriptorPath}.projection: projection import descriptors are not allowed; UI descriptors must be plugin.ui.v1 data-only envelopes`,
    );
  }
  const kind = readRequiredString(root, 'kind', descriptorPath);
  if (kind !== 'plugin.ui.v1') {
    throw new Error(`Invalid agent UI descriptor at ${descriptorPath}.kind: expected plugin.ui.v1`);
  }
  const display = readRequiredRecord(root.display, `${descriptorPath}.display`);
  const availability = readRequiredRecord(display.availability, `${descriptorPath}.display.availability`);
  const connectedService = readRequiredRecord(
    display.connectedService,
    `${descriptorPath}.display.connectedService`,
  );
  const permissions = readRequiredRecord(display.permissions, `${descriptorPath}.display.permissions`);
  const resume = readRequiredRecord(display.resume, `${descriptorPath}.display.resume`);
  const toolRendering = readRequiredRecord(display.toolRendering, `${descriptorPath}.display.toolRendering`);
  const picker = readRequiredRecord(display.picker, `${descriptorPath}.display.picker`);
  const avatarOverlay = readRequiredRecord(display.avatarOverlay, `${descriptorPath}.display.avatarOverlay`);
  const sessionModes = readOptionalAgentUiSessionModes(display, `${descriptorPath}.display`);
  const runtimeInput = readOptionalAgentUiRuntimeInput(display, `${descriptorPath}.display`);
  const icon = readOptionalJsonObjectDescriptor(display, 'icon', `${descriptorPath}.display`);
  const settings = readOptionalJsonObjectDescriptor(root, 'settings', descriptorPath);
  const behavior = readOptionalJsonObjectDescriptor(root, 'behavior', descriptorPath);
  const session = readOptionalJsonObjectDescriptor(root, 'session', descriptorPath);
  for (const retiredKey of [
    'providerBehaviorDescriptorId',
    'visibleMessageFilterDescriptorId',
  ] as const) {
    if (session?.[retiredKey] !== undefined) {
      throw new Error(
        `Invalid agent UI descriptor at ${descriptorPath}.session.${retiredKey}: retired compiled Session adapter ids are not public authoring declarations; use the inline session.providerBehavior or session.visibleMessages declaration`,
      );
    }
  }
  const identityColor = readOptionalJsonObjectDescriptor(root, 'identityColor', descriptorPath);
  const message = readOptionalJsonObjectDescriptor(root, 'message', descriptorPath);
  const components = readOptionalJsonObjectDescriptor(root, 'components', descriptorPath);
  const assets = readOptionalJsonObjectDescriptor(root, 'assets', descriptorPath);
  const nameKey = readRequiredString(display, 'nameKey', `${descriptorPath}.display`);
  const connectedServiceLabelKey = readRequiredString(
    connectedService,
    'labelKey',
    `${descriptorPath}.display.connectedService`,
  );
  const cliGlyph = readRequiredString(picker, 'cliGlyph', `${descriptorPath}.display.picker`);
  if (
    cliGlyph.trim() !== cliGlyph
    || Array.from(cliGlyph).length < 1
    || Array.from(cliGlyph).length > 8
    || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(cliGlyph)
  ) {
    throw new Error(
      `Invalid agent UI descriptor at ${descriptorPath}.display.picker.cliGlyph: expected 1 to 8 Unicode code points without surrounding whitespace or control characters`,
    );
  }

  return {
    kind,
    pluginId: readRequiredString(root, 'pluginId', descriptorPath),
    agentId: readRequiredString(root, 'agentId', descriptorPath),
    version: readRequiredNumber(root, 'version', descriptorPath),
    ...(identityColor ? { identityColor: {
      light: readRequiredString(identityColor, 'light', `${descriptorPath}.identityColor`),
      dark: readRequiredString(identityColor, 'dark', `${descriptorPath}.identityColor`),
    } } : {}),
    display: {
      nameKey,
      subtitleKey: readRequiredString(display, 'subtitleKey', `${descriptorPath}.display`),
      permissionModeI18nPrefix: readRequiredString(display, 'permissionModeI18nPrefix', `${descriptorPath}.display`),
      ...(display.ownDefaultMayBeAuto === true ? { ownDefaultMayBeAuto: true as const } : {}),
      availability: {
        experimental: readRequiredBoolean(availability, 'experimental', `${descriptorPath}.display.availability`),
      },
      connectedService: {
        serviceId: readNullableString(connectedService, 'serviceId', `${descriptorPath}.display.connectedService`),
        labelKey: connectedServiceLabelKey,
        connectRoute: readNullableString(
          connectedService,
          'connectRoute',
          `${descriptorPath}.display.connectedService`,
        ),
      },
      flavorAliases: readStringArray(display, 'flavorAliases', `${descriptorPath}.display`),
      permissions: {
        promptProtocol: readRequiredString(permissions, 'promptProtocol', `${descriptorPath}.display.permissions`),
      },
      ...(sessionModes === undefined ? {} : { sessionModes }),
      ...(runtimeInput === undefined ? {} : { runtimeInput }),
      resume: {
        uiVendorResumeIdLabelKey: readNullableString(resume, 'uiVendorResumeIdLabelKey', `${descriptorPath}.display.resume`),
        uiVendorResumeIdCopiedKey: readNullableString(resume, 'uiVendorResumeIdCopiedKey', `${descriptorPath}.display.resume`),
      },
      ...(readOptionalBoolean(display, 'localControl', `${descriptorPath}.display`) === undefined
        ? {}
        : { localControl: readOptionalBoolean(display, 'localControl', `${descriptorPath}.display`) }),
      toolRendering: {
        hideUnknownToolsByDefault: readRequiredBoolean(
          toolRendering,
          'hideUnknownToolsByDefault',
          `${descriptorPath}.display.toolRendering`,
        ),
      },
      picker: {
        iconName: readRequiredString(picker, 'iconName', `${descriptorPath}.display.picker`),
        ...(readOptionalNumber(picker, 'iconScale', `${descriptorPath}.display.picker`) === undefined
          ? {}
          : { iconScale: readOptionalNumber(picker, 'iconScale', `${descriptorPath}.display.picker`) }),
        cliGlyph,
        cliGlyphScale: readRequiredNumber(picker, 'cliGlyphScale', `${descriptorPath}.display.picker`),
        profileCompatibilityGlyphScale: readRequiredNumber(
          picker,
          'profileCompatibilityGlyphScale',
          `${descriptorPath}.display.picker`,
        ),
      },
      avatarOverlay: {
        circleScale: readRequiredNumber(avatarOverlay, 'circleScale', `${descriptorPath}.display.avatarOverlay`),
        iconScaleRatio: readRequiredNumber(avatarOverlay, 'iconScaleRatio', `${descriptorPath}.display.avatarOverlay`),
      },
      ...(icon === undefined ? {} : { icon: { assetId: readNullableString(icon, 'assetId', `${descriptorPath}.display.icon`) } }),
    },
    ...(settings === undefined ? {} : { settings }),
    ...(behavior === undefined ? {} : { behavior }),
    ...(session === undefined ? {} : { session }),
    ...(message === undefined ? {} : { message }),
    ...(components === undefined ? {} : { components }),
    ...(assets === undefined ? {} : { assets }),
  };
}

async function loadPluginAgentDefinitionFacts(repoRoot: string, pluginPackageId: string): Promise<Readonly<{
  agentDefinition: JsonValue;
  agentNativeHomeEnvironmentKeys: readonly string[];
}>> {
  const definitionPath = resolve(repoRoot, 'packages/plugins', pluginPackageId, 'src/agent/definition.ts');
  if (!existsSync(definitionPath)) {
    throw new Error(`Missing required agent definition at ${definitionPath}`);
  }

  const mod = await importTypescriptModule(definitionPath) as {
    AGENT_DEFINITION?: unknown;
    AGENT_STATE_SHARING_DESCRIPTOR?: unknown;
  };
  if (!('AGENT_DEFINITION' in mod)) {
    throw new Error(`Expected AGENT_DEFINITION export in ${definitionPath}`);
  }

  const definition = mod.AGENT_DEFINITION;
  assertJsonSerializable(definition);

  if (!isRecord(definition) || typeof definition.id !== 'string') {
    throw new Error(`Invalid AGENT_DEFINITION in ${definitionPath} (expected object with string id)`);
  }

  return {
    agentDefinition: normalizeAgentDefinitionForAgentsOutput(definition),
    agentNativeHomeEnvironmentKeys: readAgentNativeHomeEnvironmentKeys(mod.AGENT_STATE_SHARING_DESCRIPTOR),
  };
}

async function loadBuiltInLegacyConnectedAccountCompatibility(
  repoRoot: string,
  pluginPackageId: string,
): Promise<readonly BuiltInLegacyConnectedAccountCompatibilitySource[] | undefined> {
  const sourcePath = resolve(
    repoRoot,
    'packages/plugins',
    pluginPackageId,
    'src/connectedAccounts/builtInLegacyCompatibility.ts',
  );
  if (!existsSync(sourcePath)) return undefined;

  const mod = await importTypescriptModule(sourcePath) as Record<string, unknown>;
  if (
    Reflect.ownKeys(mod).length !== 1
    || !Object.prototype.hasOwnProperty.call(
      mod,
      'BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY',
    )
  ) {
    throw new Error(
      `Invalid built-in legacy Connected Account compatibility in ${sourcePath}: expected exactly BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY`,
    );
  }
  const raw = mod.BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(
      `Invalid built-in legacy Connected Account compatibility in ${sourcePath}: expected a non-empty array`,
    );
  }
  const seen = new Set<string>();
  const operationIds = new Set<string>(
    BUILT_IN_LEGACY_CONNECTED_ACCOUNT_OPERATION_IDS,
  );
  const readPeerOperations = (
    value: unknown,
  ): BuiltInLegacyConnectedAccountPeerOperations | null => {
    if (
      !isRecord(value)
      || Reflect.ownKeys(value).some((key) =>
        typeof key !== 'string'
        || !['exactV0_2_1', 'revisionedV2V3'].includes(key))
      || Reflect.ownKeys(value).length !== 2
      || !Array.isArray(value.exactV0_2_1)
      || !Array.isArray(value.revisionedV2V3)
    ) {
      return null;
    }
    const normalize = (
      operations: unknown[],
    ): readonly BuiltInLegacyConnectedAccountOperation[] | null => {
      if (
        operations.some((operation) =>
          typeof operation !== 'string'
          || !operationIds.has(operation))
        || new Set(operations).size !== operations.length
      ) {
        return null;
      }
      return Object.freeze(
        [...operations] as BuiltInLegacyConnectedAccountOperation[],
      );
    };
    const exactV0_2_1 = normalize(value.exactV0_2_1);
    const revisionedV2V3 = normalize(value.revisionedV2V3);
    return exactV0_2_1 && revisionedV2V3
      ? Object.freeze({ exactV0_2_1, revisionedV2V3 })
      : null;
  };
  return Object.freeze(raw.map((entry, index) => {
    const peerOperations =
      isRecord(entry)
        ? readPeerOperations(entry.peerOperations)
        : null;
    if (
      !isRecord(entry)
      || Reflect.ownKeys(entry).some((key) =>
        typeof key !== 'string'
        || ![
          'legacyServiceId',
          'serviceLocalId',
          'peerOperations',
          'exactV0_2_1ReaderQuotaProjection',
          'defaultAuthenticationModeId',
          'authenticationModeByCredentialKind',
          'unsupportedAuthenticationModeByCredentialKind',
        ].includes(key))
      || typeof entry.legacyServiceId !== 'string'
      || typeof entry.serviceLocalId !== 'string'
      || peerOperations === null
      || typeof entry.exactV0_2_1ReaderQuotaProjection !== 'boolean'
      || typeof entry.defaultAuthenticationModeId !== 'string'
      || !isRecord(entry.authenticationModeByCredentialKind)
      || Reflect.ownKeys(entry.authenticationModeByCredentialKind)
        .some((kind) => kind !== 'oauth' && kind !== 'token')
      || Reflect.ownKeys(entry.authenticationModeByCredentialKind).length === 0
      || Object.values(entry.authenticationModeByCredentialKind)
        .some((modeId) => typeof modeId !== 'string'
          || modeId.length === 0
          || modeId.trim() !== modeId)
      || (
        entry.unsupportedAuthenticationModeByCredentialKind !== undefined
        && (
          !isRecord(entry.unsupportedAuthenticationModeByCredentialKind)
          || Reflect.ownKeys(entry.unsupportedAuthenticationModeByCredentialKind)
            .some((kind) => kind !== 'oauth' && kind !== 'token')
          || Reflect.ownKeys(entry.unsupportedAuthenticationModeByCredentialKind)
            .length === 0
          || Object.values(entry.unsupportedAuthenticationModeByCredentialKind)
            .some((modeId) => typeof modeId !== 'string'
              || modeId.length === 0
              || modeId.trim() !== modeId)
          || Reflect.ownKeys(entry.unsupportedAuthenticationModeByCredentialKind)
            .some((kind) =>
              Object.prototype.hasOwnProperty.call(
                entry.authenticationModeByCredentialKind,
                kind,
              ))
        )
      )
      || entry.legacyServiceId.trim() !== entry.legacyServiceId
      || entry.serviceLocalId.trim() !== entry.serviceLocalId
      || entry.defaultAuthenticationModeId.trim()
        !== entry.defaultAuthenticationModeId
      || entry.legacyServiceId.length === 0
      || entry.serviceLocalId.length === 0
      || entry.defaultAuthenticationModeId.length === 0
      || seen.has(entry.legacyServiceId)
    ) {
      throw new Error(
        `Invalid built-in legacy Connected Account compatibility entry ${index} in ${sourcePath}`,
      );
    }
    seen.add(entry.legacyServiceId);
    return Object.freeze({
      legacyServiceId: entry.legacyServiceId,
      serviceLocalId: entry.serviceLocalId,
      peerOperations,
      exactV0_2_1ReaderQuotaProjection:
        entry.exactV0_2_1ReaderQuotaProjection,
      defaultAuthenticationModeId: entry.defaultAuthenticationModeId,
      authenticationModeByCredentialKind: Object.freeze({
        ...(typeof entry.authenticationModeByCredentialKind.oauth === 'string'
          ? { oauth: entry.authenticationModeByCredentialKind.oauth }
          : {}),
        ...(typeof entry.authenticationModeByCredentialKind.token === 'string'
          ? { token: entry.authenticationModeByCredentialKind.token }
          : {}),
      }),
      unsupportedAuthenticationModeByCredentialKind: Object.freeze({
        ...(isRecord(entry.unsupportedAuthenticationModeByCredentialKind)
          && typeof entry.unsupportedAuthenticationModeByCredentialKind.oauth
            === 'string'
          ? { oauth: entry.unsupportedAuthenticationModeByCredentialKind.oauth }
          : {}),
        ...(isRecord(entry.unsupportedAuthenticationModeByCredentialKind)
          && typeof entry.unsupportedAuthenticationModeByCredentialKind.token
            === 'string'
          ? { token: entry.unsupportedAuthenticationModeByCredentialKind.token }
          : {}),
      }),
    });
  }));
}

function normalizeAgentDefinitionForAgentsOutput(definition: JsonValue): JsonValue {
  if (!isRecord(definition)) return definition;
  const legacyCliAuthorityFields = [
    'providerCliRuntime',
    'agentCliRuntime',
    'authProbeConfig',
    'localCli',
  ].filter((field) => definition[field] !== undefined);
  if (legacyCliAuthorityFields.length > 0) {
    throw new Error(
      `AGENT_DEFINITION.${legacyCliAuthorityFields.join(', AGENT_DEFINITION.')} `
      + 'is no longer accepted; use contributes.agents[].cli',
    );
  }
  return definition;
}

function readNativeAgentCliMetadata(
  manifest: JsonValue,
  agentId: string,
): JsonObject | null {
  const contributions = readManifestContributionArray(manifest, 'agents');
  const contribution = contributions.find((entry) => (
    isJsonObject(entry) && entry.id === agentId
  )) ?? (contributions.length === 1 ? contributions[0] : null);
  return contribution ? readJsonObjectProperty(contribution, 'cli') : null;
}

function readNativeAgentContributionTitle(
  manifest: JsonValue,
  agentId: string,
  pluginPackageId: string,
): string {
  const contributions = readManifestContributionArray(manifest, 'agents');
  const contribution = contributions.find((entry) => (
    isJsonObject(entry) && entry.id === agentId
  )) ?? (contributions.length === 1 ? contributions[0] : null);
  if (!contribution) {
    throw new Error(`Missing native Agent contribution for ${pluginPackageId}.${agentId}`);
  }

  if (typeof contribution.title === 'string' && contribution.title.trim().length > 0) {
    return contribution.title;
  }
  const localizedTitle = readJsonObjectProperty(contribution, 'title');
  if (localizedTitle && typeof localizedTitle.fallback === 'string' && localizedTitle.fallback.trim().length > 0) {
    return localizedTitle.fallback;
  }
  throw new Error(
    `Invalid Agent title at ${pluginPackageId}.contributes.agents.${agentId}.title: expected a non-empty string or localized fallback`,
  );
}

function projectNativeAgentCliDefinitionFacts(
  definition: JsonValue,
  manifest: JsonValue,
  pluginPackageId: string,
): JsonValue {
  if (!isJsonObject(definition) || typeof definition.id !== 'string') return definition;
  const cli = readNativeAgentCliMetadata(manifest, definition.id);
  // The manifest owns native executable/auth metadata. Catalog-driven Agents
  // legitimately omit it; shared facts must not retain an authored CLI fallback.
  const { cli: _authoredCli, ...definitionWithoutCli } = definition;
  const agent = readManifestContributionArray(manifest, 'agents').find(entry => isJsonObject(entry) && entry.id === definition.id);
  const skills = isJsonObject(agent) ? readJsonObjectProperty(readJsonObjectProperty(agent, 'capabilities') ?? {}, 'skills') : null;
  const core = readJsonObjectProperty(definitionWithoutCli, 'core');
  const sharedDefinition = core ? { ...definitionWithoutCli, core: { ...core, ...(skills ? { skills } : {}) } } : definitionWithoutCli;
  if (!cli) {
    return sharedDefinition;
  }
  return {
    ...sharedDefinition,
    cli: {
      ...cli,
      displayName: typeof cli.displayName === 'string'
        ? cli.displayName
        : readNativeAgentContributionTitle(manifest, definition.id, pluginPackageId),
    },
  };
}

function readOptionalAgentCommandSurfaceSource(
  definition: JsonValue,
  pluginPackageId: string,
): AgentCommandSurfaceSource | undefined {
  const commandSurface = readJsonObjectProperty(definition, 'commandSurface');
  if (!commandSurface) return undefined;

  const rootHelpLabel = readOptionalJsonStringProperty(commandSurface, 'rootHelpLabel') ?? undefined;
  const rootHelpDescription = readOptionalJsonStringProperty(commandSurface, 'rootHelpDescription') ?? undefined;
  const rootHelpDetail = readOptionalJsonStringProperty(commandSurface, 'rootHelpDetail') ?? undefined;
  const allowTmux = commandSurface.allowTmux;
  if (allowTmux !== undefined && typeof allowTmux !== 'boolean') {
    throw new Error(
      `Invalid AGENT_DEFINITION.commandSurface for ${pluginPackageId}: allowTmux must be boolean when present`,
    );
  }

  if (
    rootHelpLabel === undefined
    && rootHelpDescription === undefined
    && rootHelpDetail === undefined
    && allowTmux === undefined
  ) {
    return undefined;
  }

  return {
    ...(rootHelpLabel === undefined ? {} : { rootHelpLabel }),
    ...(rootHelpDescription === undefined ? {} : { rootHelpDescription }),
    ...(rootHelpDetail === undefined ? {} : { rootHelpDetail }),
    ...(allowTmux === undefined ? {} : { allowTmux }),
  };
}

function readOptionalAgentCommandPolicySource(
  definition: JsonValue,
  pluginPackageId: string,
): AgentCommandPolicySource | undefined {
  const commandPolicy = readJsonObjectProperty(definition, 'commandPolicy');
  if (!commandPolicy) return undefined;

  const daemonAutostartDefault = readOptionalJsonStringProperty(commandPolicy, 'daemonAutostartDefault') ?? undefined;
  if (
    daemonAutostartDefault !== undefined
    && daemonAutostartDefault !== 'preferLocalTui'
  ) {
    throw new Error(
      `Invalid AGENT_DEFINITION.commandPolicy for ${pluginPackageId}: daemonAutostartDefault must be 'preferLocalTui' when present`,
    );
  }

  if (daemonAutostartDefault === undefined) {
    return undefined;
  }

  return { daemonAutostartDefault };
}

function collectAgentCommandSurfaceSources(
  pluginPackages: readonly BundledPluginPackage[],
): ReadonlyMap<string, AgentCommandSurfaceSource> {
  return new Map(
    pluginPackages.flatMap((entry) => {
      const definition = entry.agentDefinition;
      if (!isJsonObject(definition)) return [];

      const agentId = typeof definition.id === 'string' ? definition.id : entry.agentId;
      if (!agentId) return [];

      const commandSurface = readOptionalAgentCommandSurfaceSource(definition, entry.pluginPackageId);
      return commandSurface ? [[agentId, commandSurface] as const] : [];
    }),
  );
}

function collectAgentCommandPolicySources(
  pluginPackages: readonly BundledPluginPackage[],
): ReadonlyMap<string, AgentCommandPolicySource> {
  return new Map(
    pluginPackages.flatMap((entry) => {
      const definition = entry.agentDefinition;
      if (!isJsonObject(definition)) return [];

      const agentId = typeof definition.id === 'string' ? definition.id : entry.agentId;
      if (!agentId) return [];

      const commandPolicy = readOptionalAgentCommandPolicySource(definition, entry.pluginPackageId);
      return commandPolicy ? [[agentId, commandPolicy] as const] : [];
    }),
  );
}

function collectBuiltInProviderContributionSources(
  pluginPackages: readonly BundledPluginPackage[],
  dependencies: GeneratorWorkspaceDependencies,
): readonly BuiltInProviderContributionSource[] {
  const commandSurfaceByAgentId = collectAgentCommandSurfaceSources(pluginPackages);
  const commandPolicyByAgentId = collectAgentCommandPolicySources(pluginPackages);
  const manifestAgentContributionsById = new Map<string, Readonly<{
    definition: JsonValue;
    pluginPackageId: string;
  }>>();
  for (const entry of pluginPackages) {
    for (const agentContribution of readManifestContributionArray(entry.manifest, 'agents')) {
      const agentId = readRequiredContributionId(agentContribution, 'agents', entry.pluginPackageId);
      const existing = manifestAgentContributionsById.get(agentId);
      if (existing) {
        throw new Error(
          `Duplicate bundled plugin agent contribution '${agentId}' from ${entry.pluginPackageId}; already declared by ${existing.pluginPackageId}`,
        );
      }
      manifestAgentContributionsById.set(agentId, {
        definition: agentContribution,
        pluginPackageId: entry.pluginPackageId,
      });
    }
  }
  const existingSources = dependencies.agents.getAllAgentDefinitionContracts()
    .map((definition) => {
    const providerId = definition.id as AgentId;
    const richDefinition = dependencies.agents.getAgentCatalogDefinition(providerId);
    if (!richDefinition) {
      throw new Error(`Missing built-in provider catalog definition '${definition.id}'`);
    }
    const canonicalDefinition = readJsonSerializableValue(
      definition,
      `provider.${definition.id}.definition`,
    );
    if (!isJsonObject(canonicalDefinition)) {
      throw new Error(`Invalid built-in agent definition '${definition.id}'`);
    }
    if (Object.prototype.hasOwnProperty.call(canonicalDefinition, 'providerRequirements')) {
      throw new Error(
        `Built-in agent definition '${definition.id}' must not duplicate manifest-owned providerRequirements`,
      );
    }
    const manifestSource = manifestAgentContributionsById.get(definition.id);
    let generatedDefinition: JsonObject = canonicalDefinition;
    if (manifestSource) {
      const providerRequirements = readJsonObjectProperty(manifestSource.definition, 'providerRequirements');
      if (providerRequirements) {
        generatedDefinition = {
          ...canonicalDefinition,
          providerRequirements: readJsonSerializableValue(
            providerRequirements,
            `${manifestSource.pluginPackageId}.contributes.agents.${definition.id}.providerRequirements`,
          ),
        };
      }
    }
    return {
      id: definition.id,
      definition: generatedDefinition,
      runtimeSpec: readJsonSerializableValue(
        dependencies.agents.getAgentCliRuntimeSpec(providerId),
        `provider.${definition.id}.runtimeSpec`,
      ),
      cliSubcommand: richDefinition.core.cliSubcommand,
      vendorResumeSupport: richDefinition.core.resume.vendorResume,
      ...(commandSurfaceByAgentId.has(definition.id)
        ? { commandSurface: commandSurfaceByAgentId.get(definition.id) }
        : {}),
      ...(commandPolicyByAgentId.has(definition.id)
        ? { commandPolicy: commandPolicyByAgentId.get(definition.id) }
        : {}),
    };
  });
  const existingIds = new Set(existingSources.map((source) => source.id));
  const pluginSources = collectPluginAgentContributionSources(
    pluginPackages,
    existingIds,
    commandSurfaceByAgentId,
    commandPolicyByAgentId,
  );
  return [...existingSources, ...pluginSources];
}

function collectPluginAgentContributionSources(
  pluginPackages: readonly BundledPluginPackage[],
  existingIds: ReadonlySet<string>,
  commandSurfaceByAgentId: ReadonlyMap<string, AgentCommandSurfaceSource>,
  commandPolicyByAgentId: ReadonlyMap<string, AgentCommandPolicySource>,
): readonly BuiltInProviderContributionSource[] {
  const out: BuiltInProviderContributionSource[] = [];
  const seen = new Set<string>();

  for (const entry of pluginPackages) {
    for (const agentContribution of readManifestContributionArray(entry.manifest, 'agents')) {
      const agentId = readRequiredContributionId(agentContribution, 'agents', entry.pluginPackageId);
      if (existingIds.has(agentId)) continue;
      if (seen.has(agentId)) {
        throw new Error(`Duplicate bundled plugin agent contribution '${agentId}'`);
      }

      const richDefinition = entry.agentId === agentId && isJsonObject(entry.agentDefinition)
        ? entry.agentDefinition
        : null;
      const runtimeSpec = readPluginAgentRuntimeSpec(agentContribution, richDefinition, entry.pluginPackageId, agentId);
      const core = richDefinition ? readJsonObjectProperty(richDefinition, 'core') : null;
      const resume = core ? readJsonObjectProperty(core, 'resume') : null;

      out.push({
        id: agentId,
        definition: readJsonSerializableValue(
          agentContribution,
          `${entry.pluginPackageId}.contributes.agents.${agentId}`,
        ),
        runtimeSpec,
        cliSubcommand: readOptionalJsonStringProperty(core ?? {}, 'cliSubcommand') ?? agentId,
        vendorResumeSupport: readOptionalJsonStringProperty(resume ?? {}, 'vendorResume') ?? 'unsupported',
        ...(commandSurfaceByAgentId.has(agentId)
          ? { commandSurface: commandSurfaceByAgentId.get(agentId) }
          : {}),
        ...(commandPolicyByAgentId.has(agentId)
          ? { commandPolicy: commandPolicyByAgentId.get(agentId) }
          : {}),
      });
      seen.add(agentId);
    }
  }

  out.sort((a, b) => compareStableProviderIdOrder(a.id, b.id));
  return out;
}

function readPluginAgentRuntimeSpec(
  agentContribution: JsonValue,
  agentDefinition: JsonObject | null,
  pluginPackageId: string,
  agentId: string,
): JsonValue {
  const cli = readJsonObjectProperty(agentDefinition ?? {}, 'cli')
    ?? readJsonObjectProperty(agentContribution, 'cli');
  if (!cli) {
    throw new Error(
      `Invalid agent contribution in ${pluginPackageId}: agent '${agentId}' must project strict native CLI/auth metadata`,
    );
  }
  const normalized = normalizeJsonSerializableValue(cli, [
    pluginPackageId,
    'contributes',
    'agents',
    agentId,
    'cli',
  ]);
  if (!isJsonObject(normalized)) throw new Error(`Invalid native CLI metadata for ${pluginPackageId}.${agentId}`);
  return projectNativeCliMetadataToRuntimeSpec(normalized, agentId);
}

function projectNativeCliMetadataToRuntimeSpec(
  cli: JsonObject,
  agentId: string,
): JsonObject {
  const executable = readJsonObjectProperty(cli, 'executable');
  const install = readJsonObjectProperty(cli, 'install');
  const manualInstall = readJsonObjectProperty(install ?? {}, 'manual');
  if (!executable || !install || !manualInstall) {
    throw new Error(`Invalid native CLI metadata for ${agentId}: executable and install metadata are required`);
  }

  const binaryName = readOptionalJsonStringProperty(executable, 'binaryName');
  const sourcePreferenceDefault = readOptionalJsonStringProperty(executable, 'sourcePreference');
  const manualInstallKind = readOptionalJsonStringProperty(manualInstall, 'kind');
  if (!binaryName || !sourcePreferenceDefault || !manualInstallKind) {
    throw new Error(`Invalid native CLI metadata for ${agentId}: executable and manual-install facts are required`);
  }

  return {
    id: agentId,
    title: readOptionalJsonStringProperty(cli, 'displayName') ?? agentId,
    binaryName,
    ...(executable.alternativeBinaryNames !== undefined
      ? { alternativeBinaryNames: executable.alternativeBinaryNames }
      : {}),
    ...(executable.alternativeBinaryFallbackEnabledEnvVar !== undefined
      ? { alternativeBinaryFallbackEnabledEnvVar: executable.alternativeBinaryFallbackEnabledEnvVar }
      : {}),
    ...(executable.knownUserBinDirSuffixes !== undefined
      ? { knownUserBinDirSuffixes: executable.knownUserBinDirSuffixes }
      : {}),
    ...(executable.knownEnvironmentBinDirs !== undefined
      ? { knownEnvironmentBinDirs: executable.knownEnvironmentBinDirs }
      : {}),
    ...(executable.systemCommandResolutionStrategy !== undefined
      ? { systemCommandResolutionStrategy: executable.systemCommandResolutionStrategy }
      : {}),
    sourcePreferenceDefault,
    managedInstall: install.managed ?? null,
    manualInstallKind,
    manualInstallRecipes: manualInstallKind === 'none'
      ? null
      : (manualInstall.recipes ?? null),
    acceptsJavaScriptFileOverride: executable.acceptsJavaScriptFileOverride ?? false,
    ...(install.recommendationOrder !== undefined
      ? { setupRecommendation: { order: install.recommendationOrder } }
      : {}),
    ...(install.guideUrl !== undefined ? { installGuideUrl: install.guideUrl } : {}),
    ...(install.docsUrl !== undefined ? { docsUrl: install.docsUrl } : {}),
    ...(install.npmPackageName !== undefined ? { npmPackageName: install.npmPackageName } : {}),
    ...(install.nativeUpdate !== undefined ? { nativeUpdate: install.nativeUpdate } : {}),
  };
}

async function loadPluginAgentUiDescriptor(
  repoRoot: string,
  pluginPackageId: string,
): Promise<AgentUiDescriptor | undefined> {
  const descriptorPath = resolve(repoRoot, 'packages/plugins', pluginPackageId, 'src/ui/descriptor.ts');
  if (!existsSync(descriptorPath)) return undefined;

  const mod = await importTypescriptModule(descriptorPath) as Record<string, unknown>;
  return normalizeAgentUiDescriptor(readAgentUiDescriptorExport(mod, descriptorPath), descriptorPath);
}

async function loadPluginAgentPredecessorMessageMetaWriter(
  repoRoot: string,
  pluginPackageId: string,
  agentId: string,
): Promise<AgentPredecessorMessageMetaWriterImportSource | undefined> {
  // This is not an extension convention. Claude is the sole observed
  // predecessor metadata consumer: generated UI entries supply its legacy
  // transcript-message defaults. New native Agents use descriptor/native resume
  // identity and must not acquire a flat writer through this bridge.
  // Adding another writer needs released provenance and an explicit contract
  // change instead of silently widening this bridge.
  if (pluginPackageId !== 'claude' || agentId !== 'claude') return undefined;
  const predecessorMessageMetaPath = resolve(
    repoRoot,
    'packages/plugins',
    pluginPackageId,
    'src/ui/predecessorMessageMeta.ts',
  );
  if (!existsSync(predecessorMessageMetaPath)) return undefined;

  const mod = await importTypescriptModule(predecessorMessageMetaPath) as Record<string, unknown>;
  const defaults = mod.CLAUDE_PREDECESSOR_MESSAGE_META_DEFAULTS;
  if (!isRecord(defaults) || Array.isArray(defaults)) {
    throw new Error(`Missing Claude predecessor message metadata defaults in ${predecessorMessageMetaPath}`);
  }
  assertJsonSerializable(defaults, ['claude', 'predecessorMessageMetaDefaults']);
  return {
    importName: 'buildClaudePredecessorMessageMeta',
    importPath: '@happier-dev/protocol/agents/claude/predecessor-message-meta',
    defaults: defaults as JsonObject,
  };
}


function normalizePluginManifest(
  rawManifest: unknown,
  manifestPath: string,
  parser: BundledPluginManifestParser,
): PluginManifestJson {
  const ingestion = parser.ingestPluginManifestV2(rawManifest);
  if (!ingestion.ok) {
    throw new Error(`Invalid PLUGIN_MANIFEST in ${manifestPath}: ${ingestion.diagnostics.map((diagnostic) => diagnostic.message).join('; ')}`);
  }
  const manifest = ingestion.manifest;
  if (!isRecord(manifest) || typeof manifest.id !== 'string' || !manifest.id.startsWith('happier.')) {
    throw new Error(
      `Invalid PLUGIN_MANIFEST in ${manifestPath}: bundled plugins must use a canonical first-party plugin owner id under happier.*`,
    );
  }

  return manifest;
}

/**
 * Reads one bundled plugin's authored manifest. Every first-party package —
 * voice included — is authored through the plugin authoring API, so the manifest
 * is computed rather than a static literal. Publication evaluates it in an
 * isolated child; private dev derivation shares the activation source graph.
 * The no-execute contract belongs to installed discovery, which
 * reads the packed `.happier-plugin/plugin.json` this pack step produces.
 */
async function loadPluginManifest(
  repoRoot: string,
  pluginPackageId: string,
  dependencies: Readonly<{ protocol: BundledPluginManifestParser }>
    | Promise<Readonly<{ protocol: BundledPluginManifestParser }>>,
  reuseAuthorRuntimeGraph = false,
): Promise<PluginManifestJson> {
  const manifestPath = resolve(repoRoot, 'packages/plugins', pluginPackageId, 'src/manifest.ts');
  if (!existsSync(manifestPath)) {
    throw new Error(`Missing required plugin manifest for shippable plugin package ${pluginPackageId}: ${manifestPath}`);
  }

  // Resolve the authored declaration and its host parser together, then validate.
  const [mod, resolvedDependencies] = await Promise.all([
    (reuseAuthorRuntimeGraph
      ? importPluginAuthorRuntimeModules(async (sourceImport) => await sourceImport(pathToFileURL(manifestPath).href, import.meta.url))
      : importTypescriptModule(manifestPath, { exports: ['PLUGIN_MANIFEST'] })) as Promise<{ PLUGIN_MANIFEST?: unknown }>,
    dependencies,
  ]);
  if (!('PLUGIN_MANIFEST' in mod)) {
    throw new Error(`Expected PLUGIN_MANIFEST export in ${manifestPath}`);
  }
  return normalizePluginManifest(mod.PLUGIN_MANIFEST, manifestPath, resolvedDependencies.protocol);
}

/**
 * Reads the shipped manifest bytes through the same Protocol ingress used for
 * installed plugins. Generated declaration projections consume this normalized
 * JSON rather than importing a plugin's authored manifest module.
 */
function readSerializedBundledPluginManifest(
  manifestPath: string,
  packageName: string,
  parser: BundledPluginManifestParser,
  readManifest: (path: string) => unknown = readFileSync,
): BundledPluginManifestJson {
  if (!existsSync(manifestPath)) {
    throw new Error(
      `Missing bundled plugin manifest artifact for '${packageName}': ${manifestPath}. `
      + 'Run the explicit bundled-plugin publisher before aggregate validation.',
    );
  }
  let manifest: BundledPluginManifestJson;
  try {
    manifest = normalizePluginManifest(readManifest(manifestPath), manifestPath, parser);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid bundled plugin manifest artifact for '${packageName}': ${detail}`);
  }
  assertNoBundledAgentManifestUiBehavior(manifest, packageName);
  return manifest;
}

/**
 * `contributes.agents[].ui` is the runtime channel an *installed* Agent uses to
 * reach the client's behavior interpreter. The client resolves every bundled
 * Agent id from its build-time `src/ui/descriptor.ts` projection instead, so a
 * block declared here would be carried through the projection and then silently
 * dropped. Reject it where every bundled manifest enters the generator.
 */
function assertNoBundledAgentManifestUiBehavior(
  manifest: BundledPluginManifestJson,
  packageName: string,
): void {
  for (const agentContribution of readManifestContributionArray(manifest, 'agents')) {
    if (!isJsonObject(agentContribution) || agentContribution.ui === undefined) continue;
    const agentId = typeof agentContribution.id === 'string' ? agentContribution.id : '<unknown>';
    throw new Error(
      `Invalid bundled Agent contribution at ${packageName}.contributes.agents.${agentId}.ui: `
      + 'a bundled Agent declares its client UI behavior in src/ui/descriptor.ts, '
      + 'and the client never reads manifest ui for a bundled Agent id',
    );
  }
}

async function normalizeBundledSourceManifest(params: Readonly<{
  packageRoot: string;
  manifest: PluginManifestJson;
  dependencies: BundledPluginManifestDependencies;
}>): Promise<PluginManifestJson> {
  const manifestSerializer = await loadPluginManifestSerializerModule();
  const authoredManifest = params.manifest;
  const manifest = manifestRequiresSessionRunnerFactory(authoredManifest, params.dependencies)
    ? await (async () => {
      const daemonEntrypoint = readJsonObjectProperty(authoredManifest, 'entrypoints')?.daemon;
      if (typeof daemonEntrypoint !== 'string') {
        throw new Error(`Bundled Agent runtime '${authoredManifest.id}' has no daemon entrypoint`);
      }
      const factories = (await readBundledAgentRuntimeFacts({
        packageRoot: params.packageRoot,
        manifest: authoredManifest,
      })).sessionRunnerFactories;
      return {
        ...authoredManifest,
        runtime: {
          ...authoredManifest.runtime,
          agentFactories: factories.map((factory) => ({
            localAgentId: factory.localAgentId,
            locator: factory.locator,
            normalizedModulePath: projectPackedSessionRunnerModulePath({
              daemonEntrypoint,
              locatorModule: factory.locator.module,
            }),
            loadMode: 'immutable-js' as const,
          })),
        },
      } satisfies PluginManifestJson;
    })()
    : authoredManifest;
  return normalizePluginManifest(manifestSerializer.serializeCanonicalPluginManifest(manifest),
    resolve(params.packageRoot, 'src/manifest.ts'), params.dependencies.protocol);
}

async function synchronizeSerializedPluginManifest(params: Readonly<{
  packageRoot: string;
  packageName: string;
  manifest: PluginManifestJson;
  mode: Mode;
}>): Promise<void> {
  const manifestSerializer = await loadPluginManifestSerializerModule();
  const serializedManifest = manifestSerializer.serializeCanonicalPluginManifest(params.manifest);
  const manifestPath = resolve(params.packageRoot, BUNDLED_PLUGIN_MANIFEST_ARTIFACT_PATH);
  if (params.mode === 'check') {
    try {
      assertGeneratedOutputMatches(manifestPath, serializedManifest);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`${detail}. Run node --import ./packages/cli-common/registerSourceRuntime.mjs --conditions=happier-source --experimental-strip-types `
        + 'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts --mode write --package-artifacts '
        + `--workspace ${params.packageName}`);
    }
    return;
  }
  writeFileAtomic(manifestPath, serializedManifest);
}

/**
 * The staged UI compiler reads the installed manifest before package-artifact
 * publication can consume its output. Prepare that input through this same
 * writer, without publishing catalogs, executable runtimes or generated source.
 */
export async function prepareBundledPluginUiManifestForWorkspaceBuild(params: Readonly<{
  repoRoot: string;
  packageName: string;
  heldLockValue?: string;
  env?: NodeJS.ProcessEnv;
}>): Promise<void> {
  const pluginPackageId = pluginPackageNameToPackageId(params.packageName);
  const packageRoot = resolve(params.repoRoot, 'packages/plugins', pluginPackageId);
  await withWorkspaceBundleLock(async () => {
    await withTypescriptModuleInspectionSession(async () => {
      // The manifest and its Protocol validator are inputs from the same captured workspace.
      const dependencies = await loadBundledPluginManifestDependencies(params.repoRoot);
      const manifest = await normalizeBundledSourceManifest({ packageRoot,
        manifest: await loadPluginManifest(params.repoRoot, pluginPackageId, dependencies), dependencies });
      await synchronizeSerializedPluginManifest({ packageRoot, packageName: params.packageName, manifest, mode: 'write' });
    }, { workspaceRoot: params.repoRoot });
  }, {
    lockPath: resolveWorkspaceBundleLockPath(params.repoRoot),
    heldLockValue: params.heldLockValue,
    env: params.env,
    errorLabel: 'bundled plugin manifest preparation',
  });
}

function manifestRequiresSessionRunnerFactory(
  manifest: PluginManifestJson,
  dependencies: BundledPluginManifestDependencies,
): boolean {
  const contributes = manifest.contributes;
  if (!isRecord(contributes)) return false;
  return dependencies.protocol
    .derivePluginDaemonContributionRegistrationRights(contributes)
    .some((right) => (
      right.family === 'agents'
      && right.requiredFields?.includes('sessionRunnerFactory') === true
    ));
}

function manifestDeclaresManagedProviderRuntime(manifest: PluginManifestJson): boolean {
  return readManifestContributionArray(manifest, 'providers').some((definition) => (
    isJsonObject(definition)
    && isJsonObject(definition.managedRuntime)
    && definition.managedRuntime.kind === 'managed'
  ));
}

function sha256Digest(bytes: Uint8Array | string): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

function normalizeBundledArtifactRelativePath(packageRoot: string, path: string): string {
  const relativePath = relative(packageRoot, path).split(sep).join('/');
  if (
    !relativePath
    || relativePath === '..'
    || relativePath.startsWith('../')
    || relativePath.includes('\\')
    || relativePath.split('/').some((segment) => !segment || segment === '.' || segment === '..')
  ) {
    throw new Error(`Bundled artifact path escapes package root: ${path}`);
  }
  return relativePath;
}

function comparePortablePathCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function collectBundledArtifactPaths(
  packageRoot: string,
  packageFileEntries: readonly string[],
  stagedFiles: ReadonlyMap<string, Uint8Array> = new Map(),
): Set<string> {
  const files = new Set<string>();
  const visit = (path: string): void => {
    const relativePath = normalizeBundledArtifactRelativePath(packageRoot, path);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) throw new Error(`Bundled artifact cannot contain symbolic link '${relativePath}'`);
    if (stat.isDirectory()) {
      for (const entry of readdirSync(path, { withFileTypes: true }).sort((left, right) => (
        comparePortablePathCodeUnits(left.name, right.name)
      ))) {
        visit(resolve(path, entry.name));
      }
      return;
    }
    if (!stat.isFile()) throw new Error(`Bundled artifact contains unsupported file type '${relativePath}'`);
    // TypeScript's incremental compiler state is not shipped runtime membership.
    if (relativePath.endsWith('.tsbuildinfo')) return;
    files.add(relativePath);
  };
  for (const entry of packageFileEntries) {
    if (
      !entry
      || entry.includes('\\')
      || entry.startsWith('/')
      || entry.split('/').some((segment) => !segment || segment === '.' || segment === '..')
      || /[*?{}[\]]/u.test(entry)
    ) {
      throw new Error(`Bundled artifact package files entry must be an exact portable path: '${entry}'`);
    }
    const path = resolve(packageRoot, entry);
    const stagedPaths = [...stagedFiles.keys()].filter(name => name === entry || name.startsWith(`${entry}/`));
    if (!existsSync(path) && stagedPaths.length === 0) {
      throw new Error(`Bundled artifact package file is missing: '${entry}'`);
    }
    if (existsSync(path)) visit(path);
    for (const name of stagedPaths) files.add(name);
  }
  return files;
}

function normalizeDeclaredBundledPackagePath(value: string, label: string): string {
  const normalized = value.replace(/^\.\//u, '');
  if (
    !normalized
    || value.includes('\\')
    || value.startsWith('/')
    || normalized.split('/').some((segment) => !segment || segment === '.' || segment === '..')
  ) {
    throw new Error(`Bundled artifact ${label} must be an exact portable package path: '${value}'`);
  }
  return normalized;
}

function readBundledPackageRootExport(packageJson: Readonly<Record<string, unknown>>): string | undefined {
  if (packageJson.exports === undefined) return undefined;
  let rootExport: unknown = packageJson.exports;
  if (isRecord(rootExport) && Object.hasOwn(rootExport, '.')) rootExport = rootExport['.'];
  if (isRecord(rootExport)) rootExport = rootExport.default;
  if (typeof rootExport !== 'string') {
    throw new Error('Bundled packaged runtime must declare one exact default package root export');
  }
  return normalizeDeclaredBundledPackagePath(rootExport, 'package root export');
}

function resolveBundledPackageEntryRelativePath(
  packageJson: Readonly<Record<string, unknown>>,
  pluginId: string,
): string {
  const mainRelativePath = typeof packageJson.main === 'string'
    ? normalizeDeclaredBundledPackagePath(packageJson.main, 'main entry')
    : undefined;
  const packageRootExport = readBundledPackageRootExport(packageJson);
  if (mainRelativePath && packageRootExport && mainRelativePath !== packageRootExport) {
    throw new Error(
      `Bundled package '${pluginId}' package root export must match its main and daemon entry`,
    );
  }
  return packageRootExport ?? mainRelativePath ?? 'dist/index.js';
}

const BUNDLED_PLUGIN_MANIFEST_ARTIFACT_PATH = '.happier-plugin/plugin.json';
const RETIRED_UNMARKED_AGENT_RUNTIME_FACTORY_PATH =
  '.happier-plugin/agent/runtime/factory.js';
const RETIRED_UNMARKED_BUNDLED_RUNTIME_OUTPUTS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  antigravity: Object.freeze([RETIRED_UNMARKED_AGENT_RUNTIME_FACTORY_PATH]),
  auggie: Object.freeze(['.happier-plugin/.happier-chunks/chunk-VOUQT3FH.js']),
  claude: Object.freeze(['.happier-plugin/.happier-chunks/chunk-N7PGJW44.js']),
  codex: Object.freeze(['.happier-plugin/.happier-chunks/chunk-SHXPQNCY.js']),
  copilot: Object.freeze(['.happier-plugin/.happier-chunks/chunk-K3Q3IMHF.js']),
  cursor: Object.freeze(['.happier-plugin/.happier-chunks/chunk-GFYILV73.js']),
  devin: Object.freeze([RETIRED_UNMARKED_AGENT_RUNTIME_FACTORY_PATH]),
  gemini: Object.freeze(['.happier-plugin/.happier-chunks/chunk-ZOTE3VST.js']),
  grok: Object.freeze(['.happier-plugin/.happier-chunks/chunk-GMQD56SV.js']),
  kilo: Object.freeze(['.happier-plugin/.happier-chunks/chunk-2FXVNKQ4.js']),
  kimi: Object.freeze([RETIRED_UNMARKED_AGENT_RUNTIME_FACTORY_PATH]),
  ohmypi: Object.freeze(['.happier-plugin/.happier-chunks/chunk-GRJXWIAP.js']),
  opencode: Object.freeze(['.happier-plugin/.happier-chunks/chunk-HC5PJSTB.js']),
  pi: Object.freeze(['.happier-plugin/.happier-chunks/chunk-GG7JGBJB.js']),
  qwen: Object.freeze(['.happier-plugin/.happier-chunks/chunk-QU3FEF3D.js']),
});

function resolveRetiredUnmarkedBundledRuntimeOutputs(
  pluginPackageId: string,
): readonly string[] {
  // These exact paths were emitted by historical publisher revisions without
  // entering the daemon-output marker. Never broaden this into a directory
  // scan: unmarked neighbors remain author-owned.
  return RETIRED_UNMARKED_BUNDLED_RUNTIME_OUTPUTS[pluginPackageId] ?? [];
}

/**
 * The directory every bundled plugin's TypeScript project emits into
 * (`packages/plugins/*\/tsconfig.json#compilerOptions.outDir`, and the directory
 * `scripts/workspaces/buildTypeScriptPackageDist.mjs` renames away wholesale when it
 * promotes a staged build). The publisher below installs the plugin's daemon runtime
 * into the package tree too, so any daemon entry declared inside this directory would
 * give one path two producers: a compiler emit replaces the multi-megabyte bundle with a
 * re-export module, and a staged-build promotion deletes the sibling chunk directory.
 */
const BUNDLED_PLUGIN_COMPILER_OUTPUT_DIR = 'dist';

function assertBundledDaemonEntryOutsideCompilerOutput(params: Readonly<{
  pluginId: string;
  daemonRelativePath: string;
}>): void {
  if (
    params.daemonRelativePath === BUNDLED_PLUGIN_COMPILER_OUTPUT_DIR
    || params.daemonRelativePath.startsWith(`${BUNDLED_PLUGIN_COMPILER_OUTPUT_DIR}/`)
  ) {
    throw new Error(
      `Bundled package '${params.pluginId}' daemon entry '${params.daemonRelativePath}' must live outside `
      + `the TypeScript output directory '${BUNDLED_PLUGIN_COMPILER_OUTPUT_DIR}/': the compiler and this `
      + 'publisher would both own it',
    );
  }
}

function bundledPackageFileEntryCoversPath(entry: string, relativePath: string): boolean {
  const normalized = normalizeDeclaredBundledPackagePath(entry, 'package files entry');
  return normalized === relativePath || relativePath.startsWith(`${normalized}/`);
}

/**
 * Every path this publisher installs into the plugin package tree. The daemon runtime
 * is not one file: staging emits the activation bundle, a `.happier-chunks/` directory
 * that exists only when the bundle is code-split, and one leaf per session-runner
 * factory at an author-declared relative path — all under the daemon entry's directory.
 * Selecting that directory covers the whole published set without naming a chunk
 * directory that a single-file bundle never produces. A daemon at the package root has
 * no such directory, so only the entry itself is required there.
 */
function bundledPluginPublishedPackagePaths(
  daemonRelativePath: string | null,
): readonly string[] {
  if (daemonRelativePath === null) return [BUNDLED_PLUGIN_MANIFEST_ARTIFACT_PATH];
  const daemonDirectory = dirname(daemonRelativePath).replaceAll('\\', '/');
  const daemonSelection = daemonDirectory === '.' ? daemonRelativePath : daemonDirectory;
  // A bundled plugin publishes its daemon into the same reserved directory as its
  // canonical manifest, so that one entry already selects both.
  return bundledPackageFileEntryCoversPath(daemonSelection, BUNDLED_PLUGIN_MANIFEST_ARTIFACT_PATH)
    ? [daemonSelection]
    : [BUNDLED_PLUGIN_MANIFEST_ARTIFACT_PATH, daemonSelection];
}

function addBundledPluginPublishedPathsToPackageFiles(
  packageFiles: readonly string[],
  publishedPaths: readonly string[],
): readonly string[] {
  const missing = publishedPaths.filter((publishedPath) => !packageFiles.some(
    (entry) => bundledPackageFileEntryCoversPath(entry, publishedPath),
  ));
  if (missing.length === 0) return packageFiles;
  const packageJsonIndex = packageFiles.indexOf('package.json');
  if (packageJsonIndex < 0) {
    return Object.freeze([...packageFiles, ...missing]);
  }
  return Object.freeze([
    ...packageFiles.slice(0, packageJsonIndex),
    ...missing,
    ...packageFiles.slice(packageJsonIndex),
  ]);
}

async function readBundledAgentRuntimeFacts(params: Readonly<{
  packageRoot: string;
  manifest: PluginManifestJson;
  targetOwnedOnly?: boolean;
}>): Promise<Awaited<ReturnType<
  PluginRuntimeStagingSourceModule['evaluatePluginAuthorRuntimeStagingSource']
>>> {
  const sourceEntryPath = resolve(params.packageRoot, 'src', 'index.ts');
  const manifestSerializer = await loadPluginManifestSerializerModule();
  const source = await loadPluginRuntimeStagingSourceModule();
  const runtimeSource = await source.evaluatePluginAuthorRuntimeStagingSource({
    locator: sourceEntryPath,
    rootPath: params.packageRoot,
    // Publication shares the existing invocation-scoped source graph for the
    // activation entry and runner leaves, including workspace source exports.
    loadModule: async (entryPath) => {
      if (isPluginTestSupportPath(relative(params.packageRoot, entryPath))) {
        throw new Error('Bundled plugin runtime entries must not load test support modules.');
      }
      return importPluginAuthorRuntimeModules(async (sourceImport) => (
        (await sourceImport(pathToFileURL(entryPath).href, import.meta.url)) as import('../../src/plugins/runtime/loadPluginModule').PluginModuleNamespace
      ));
    },
    authority: {
      kind: 'bundled_first_party',
      pluginId: params.manifest.id,
      packageRootPath: params.packageRoot,
    },
  });
  const { agentFactories: _publishedFactories, ...authoredRuntime } = params.manifest.runtime;
  const staticCanonicalManifest = manifestSerializer.serializeCanonicalPluginManifest({
    ...params.manifest,
    runtime: authoredRuntime,
  });
  // Replicas consume the controller's compact declaration representation.
  // Authored source publication retains its exact runtime agreement check.
  const runtimeCanonicalManifest = params.targetOwnedOnly
    ? manifestSerializer.serializeCanonicalPluginManifest(compactActionSchemas(runtimeSource.evaluated.manifest))
    : runtimeSource.evaluated.canonicalManifestJson;
  if (runtimeCanonicalManifest !== staticCanonicalManifest) {
    let differsAt = 0;
    while (runtimeCanonicalManifest[differsAt] === staticCanonicalManifest[differsAt]) differsAt += 1;
    const excerpt = (manifest: string) => JSON.stringify(manifest.slice(Math.max(0, differsAt - 120), differsAt + 80));
    throw new Error(
      `Bundled plugin source manifest differs from the statically projected canonical manifest: '${params.manifest.id}'`
      + (params.targetOwnedOnly ? '. The generated copy may lag its source: refresh the generated files' : '')
      + ` (source ${excerpt(runtimeCanonicalManifest)}, projected ${excerpt(staticCanonicalManifest)})`,
    );
  }
  return runtimeSource;
}

async function stageBundledPluginDaemonRuntime(params: Readonly<{
  packageRoot: string;
  manifest: PluginManifestJson;
  targetOwnedOnly?: boolean;
  scope: GeneratorScope;
  dependencies: GeneratorWorkspaceDependencies;
  getCanonicalWorkspacePackageRoots: () => Readonly<Record<string, string>> | undefined;
}>): Promise<ReadonlyMap<string, Buffer>> {
  const declaredDaemon = readJsonObjectProperty(params.manifest, 'entrypoints')?.daemon;
  if (typeof declaredDaemon !== 'string') return new Map();
  const daemonRelativePath = normalizeDeclaredBundledPackagePath(
    declaredDaemon,
    'daemon entry',
  );
  assertBundledDaemonEntryOutsideCompilerOutput({
    pluginId: params.manifest.id,
    daemonRelativePath,
  });
  const sourceEntryPath = resolveBundledDaemonEntryPath(params.packageRoot, 'source');
  if (!existsSync(sourceEntryPath) || !lstatSync(sourceEntryPath).isFile()) {
    throw new Error(
      `Bundled executable package '${params.manifest.id}' must provide a source daemon entry for canonical runtime staging`,
    );
  }

  if (!shouldEvaluateBundledRuntimeSource(params.scope)) {
    // Returning no override makes the caller measure this package's artifact
    // integrity from the installed bytes. Re-staging here would inline the
    // current shared workspace output into every bundle and turn a plugin
    // question into a whole-repo build-determinism question; current-source
    // writes own runtime staging instead.
    return new Map();
  }
  const { sessionRunnerFactories } = await readBundledAgentRuntimeFacts(params);
  const stagingRoot = mkdtempSync(resolve(tmpdir(), 'happier-first-party-runtime-stage-'));
  try {
    const { staging } = await loadPluginAuthorRuntimeSupportModules();
    const { stagePluginDaemonRuntime } = staging;
    const canonicalWorkspacePackageRoots = params.getCanonicalWorkspacePackageRoots();
    const staged = await stagePluginDaemonRuntime({
      sourceRootPath: params.packageRoot,
      sourceEntryPath,
      stagedRootPath: stagingRoot,
      daemonEntrypoint: declaredDaemon,
      sessionRunnerFactories,
      ...(canonicalWorkspacePackageRoots ? { canonicalWorkspacePackageRoots } : {}),
      firstPartyPackagedWorkspaceExternals: PLUGIN_HOST_SHARED_RUNTIME_PACKAGES,
    });
    const stagedBytes = new Map<string, Buffer>(staged.outputRelativePaths.map((relativePath) => [
      relativePath,
      readFileSync(resolve(stagingRoot, ...relativePath.split('/'))),
    ]));
    return stagedBytes;
  } finally {
    rmSync(stagingRoot, { recursive: true, force: true });
  }
}

/**
 * Reconcile the exact generated runtime files installed into one bundled Plugin package.
 * `stagePluginDaemonRuntime.outputRelativePaths` decides the current set and the shared
 * daemon-output transition marker decides the prior set. All other selected package
 * paths remain author-owned, including files beside generated outputs.
 */
export async function reconcileBundledPluginInstalledRuntime(params: Readonly<{
  packageRoot: string;
  pluginPackageId: string;
  daemonRelativePath: string;
  expectedFiles: ReadonlyMap<string, Uint8Array>;
  mode: Mode;
}>): Promise<void> {
  const daemonRelativePath = normalizeDeclaredBundledPackagePath(
    params.daemonRelativePath,
    'daemon entry',
  );
  const expectedPaths = [...params.expectedFiles.keys()].map((relativePath) => (
    normalizeDeclaredBundledPackagePath(relativePath, 'generated runtime output')
  ));
  if (!params.expectedFiles.has(BUNDLED_PLUGIN_MANIFEST_ARTIFACT_PATH)) {
    throw new Error(`Bundled generated runtime output omits '${BUNDLED_PLUGIN_MANIFEST_ARTIFACT_PATH}'`);
  }
  if (!params.expectedFiles.has(daemonRelativePath)) {
    throw new Error(`Bundled generated runtime output omits daemon entry '${daemonRelativePath}'`);
  }

  const currentDaemonOutputPaths = expectedPaths
    .filter((relativePath) => relativePath !== BUNDLED_PLUGIN_MANIFEST_ARTIFACT_PATH)
    .sort(comparePortablePathCodeUnits);
  const {
    cleanupPluginDaemonOutputManifest,
    readPluginDaemonOutputManifest,
    writePluginDaemonOutputManifest,
  } = await loadPluginDaemonOutputManifestModule();
  const priorOutputManifest = await readPluginDaemonOutputManifest(params.packageRoot);
  const retiredUnmarkedOutputPaths = resolveRetiredUnmarkedBundledRuntimeOutputs(
    params.pluginPackageId,
  )
    .filter((relativePath) => !currentDaemonOutputPaths.includes(relativePath))
    .map((relativePath) => resolve(params.packageRoot, ...relativePath.split('/')));

  if (params.mode === 'write') {
    // Retire only what the prior bundle claimed and this one no longer emits;
    // unchanged leaves keep their bytes and mtime so downstream package
    // admission and caches see no change.
    await cleanupPluginDaemonOutputManifest(params.packageRoot, { retainOutputs: currentDaemonOutputPaths });
    for (const retiredUnmarkedOutputPath of retiredUnmarkedOutputPaths) {
      rmSync(retiredUnmarkedOutputPath, { force: true });
    }
    // Materialize executable leaves before publishing the manifest that names them.
    const publicationFiles = [...params.expectedFiles].sort(([left], [right]) => (
      Number(left === BUNDLED_PLUGIN_MANIFEST_ARTIFACT_PATH) - Number(right === BUNDLED_PLUGIN_MANIFEST_ARTIFACT_PATH)
    ));
    for (const [relativePath, bytes] of publicationFiles) {
      const installedPath = resolve(params.packageRoot, ...relativePath.split('/'));
      if (existsSync(installedPath) && lstatSync(installedPath).isFile() && readFileSync(installedPath).equals(bytes)) continue;
      mkdirSync(dirname(installedPath), { recursive: true });
      writeFileSync(installedPath, bytes);
    }
    await writePluginDaemonOutputManifest({
      projectRoot: params.packageRoot,
      outputRelativePaths: currentDaemonOutputPaths,
    });
    return;
  }

  const remainingRetiredUnmarkedOutputPath = retiredUnmarkedOutputPaths.find(existsSync);
  if (remainingRetiredUnmarkedOutputPath) {
    throw new Error(
      `Bundled plugin retired generated runtime output remains: ${remainingRetiredUnmarkedOutputPath}`,
    );
  }

  if (
    priorOutputManifest === null
    || JSON.stringify(priorOutputManifest.outputs) !== JSON.stringify(currentDaemonOutputPaths)
  ) {
    throw new Error(
      `Bundled plugin generated runtime ownership differs: ${params.packageRoot}`,
    );
  }
  for (const [relativePath, expectedBytes] of params.expectedFiles) {
    const installedPath = resolve(params.packageRoot, ...relativePath.split('/'));
    const installedBytes = readFileSync(installedPath);
    if (!installedBytes.equals(expectedBytes)) {
      throw new Error(
        `Bundled plugin runtime artifact differs: ${installedPath} `
        + `(expected ${sha256Digest(expectedBytes)} ${expectedBytes.byteLength} bytes, `
        + `received ${sha256Digest(installedBytes)} ${installedBytes.byteLength} bytes)`,
      );
    }
  }
}

async function prepareBundledPluginPackageArtifacts(params: Readonly<{
  packageRoot: string;
  pluginPackageId: string;
  packageJson: Readonly<Record<string, unknown>>;
  manifest: PluginManifestJson;
  mode: Mode;
  targetOwnedOnly?: boolean;
  scope: GeneratorScope;
  dependencies: GeneratorWorkspaceDependencies;
  getCanonicalWorkspacePackageRoots: () => Readonly<Record<string, string>> | undefined;
}>): Promise<void> {
  const resources = readManifestContributionArray(params.manifest, 'resources');
  const registryCatalogPaths = readManifestContributionArray(params.manifest, 'registrySources').flatMap((source) => {
    if (!isJsonObject(source) || source.packageContent === undefined) return [];
    if (!isJsonObject(source.packageContent) || typeof source.packageContent.path !== 'string') {
      throw new Error(`Bundled package '${params.manifest.id}' has an invalid registry package-content path`);
    }
    return [normalizeDeclaredBundledPackagePath(source.packageContent.path, 'registry package content')];
  });
  const requiresPackagedRuntime = requiresBundledPackagedRuntime({
    hasDaemonEntrypoint: manifestDeclaresDaemonEntrypoint(params.manifest),
    hasResources: resources.length > 0 || registryCatalogPaths.length > 0,
    requiresSessionRunnerFactory: manifestRequiresSessionRunnerFactory(
      params.manifest,
      params.dependencies,
    ),
    hasManagedProviderRuntime: manifestDeclaresManagedProviderRuntime(params.manifest),
    hasConnectedAccountDescriptors: readManifestContributionArray(
      params.manifest,
      'connectedAccountDescriptors',
    ).length > 0,
  });
  if (!requiresPackagedRuntime) {
    if (!params.targetOwnedOnly) await synchronizeSerializedPluginManifest({
      packageRoot: params.packageRoot, packageName: String(params.packageJson.name),
      manifest: params.manifest, mode: params.mode,
    });
    return;
  }
  const packageFiles = params.packageJson.files;
  if (!Array.isArray(packageFiles) || packageFiles.some((entry) => typeof entry !== 'string')) {
    throw new Error(`Bundled packaged runtime '${params.manifest.id}' must declare an exact package.json files inventory`);
  }
  const declaredDaemonEntry = readJsonObjectProperty(params.manifest, 'entrypoints')?.daemon;
  const daemonRelativePath = typeof declaredDaemonEntry === 'string'
    ? normalizeDeclaredBundledPackagePath(declaredDaemonEntry, 'daemon entry')
    : null;
  if (daemonRelativePath) {
    assertBundledDaemonEntryOutsideCompilerOutput({
      pluginId: params.manifest.id,
      daemonRelativePath,
    });
  }
  const publishedPackagePaths = bundledPluginPublishedPackagePaths(daemonRelativePath);
  const packageFilesWithManifest = addBundledPluginPublishedPathsToPackageFiles(
    packageFiles as readonly string[],
    publishedPackagePaths,
  );
  const packageJsonForArtifact = packageFilesWithManifest === packageFiles
    ? params.packageJson
    : { ...params.packageJson, files: packageFilesWithManifest };
  if (packageFilesWithManifest !== packageFiles) {
    if (params.mode === 'check' || params.targetOwnedOnly === true) {
      throw new Error(
        `Bundled packaged runtime '${params.manifest.id}' must ship `
        + publishedPackagePaths.map((publishedPath) => `'${publishedPath}'`).join(', '),
      );
    }
    writeFileAtomic(
      resolve(params.packageRoot, 'package.json'),
      `${JSON.stringify(packageJsonForArtifact, null, 2)}\n`,
    );
  }
  const manifestSerializer = await loadPluginManifestSerializerModule();
  const installedManifestBytes = Buffer.from(
    manifestSerializer.serializeCanonicalPluginManifest(params.manifest),
    'utf8',
  );
  const installedManifestPath = resolve(
    params.packageRoot,
    BUNDLED_PLUGIN_MANIFEST_ARTIFACT_PATH,
  );
  const selectedEntries = [...new Set([
    ...packageFilesWithManifest,
    // The bundled-workspace installer copies this package-root file when it
    // exists even when package.json#files omits it. Bind the inventory to the
    // installed tree rather than only to the explicit manifest selection.
    ...(existsSync(resolve(params.packageRoot, 'README.md')) ? ['README.md'] : []),
    'package.json',
  ])];
  const packageEntryRelativePath = resolveBundledPackageEntryRelativePath(
    params.packageJson,
    params.manifest.id,
  );
  const stagedRuntimeFiles = await stageBundledPluginDaemonRuntime({
    packageRoot: params.packageRoot,
    manifest: params.manifest,
    targetOwnedOnly: params.targetOwnedOnly,
    scope: params.scope,
    dependencies: params.dependencies,
    getCanonicalWorkspacePackageRoots: params.getCanonicalWorkspacePackageRoots,
  });
  const files = collectBundledArtifactPaths(params.packageRoot, selectedEntries,
    new Map<string, Uint8Array>([[BUNDLED_PLUGIN_MANIFEST_ARTIFACT_PATH, installedManifestBytes], ...stagedRuntimeFiles]));
  if (daemonRelativePath && shouldEvaluateBundledRuntimeSource(params.scope)) {
    const { readPluginDaemonOutputManifest } = await loadPluginDaemonOutputManifestModule();
    const priorOutputs = await readPluginDaemonOutputManifest(params.packageRoot);
    for (const path of [
      ...(priorOutputs?.outputs ?? []),
      ...resolveRetiredUnmarkedBundledRuntimeOutputs(params.pluginPackageId),
    ]) {
      if (!stagedRuntimeFiles.has(path)) files.delete(path);
    }
  }
  if (!files.has('package.json')) throw new Error(`Bundled package '${params.manifest.id}' artifact omits package.json`);
  if (!files.has(BUNDLED_PLUGIN_MANIFEST_ARTIFACT_PATH)) {
    throw new Error(
      `Bundled package '${params.manifest.id}' artifact omits '${BUNDLED_PLUGIN_MANIFEST_ARTIFACT_PATH}'`,
    );
  }
  if (!files.has(packageEntryRelativePath)) {
    throw new Error(`Bundled package '${params.manifest.id}' artifact omits package root export '${packageEntryRelativePath}'`);
  }
  if (daemonRelativePath && !files.has(daemonRelativePath)) {
    throw new Error(`Bundled package '${params.manifest.id}' artifact omits daemon entry '${daemonRelativePath}'`);
  }
  for (const [index, resource] of resources.entries()) {
    if (!isJsonObject(resource)) {
      throw new Error(`Bundled package '${params.manifest.id}' has invalid resource path at index ${String(index)}`);
    }
    if (params.dependencies.protocol.isDynamicPluginResourceContributionV2(resource)) continue;
    if (typeof resource.path !== 'string') {
      throw new Error(`Bundled package '${params.manifest.id}' has invalid resource path at index ${String(index)}`);
    }
    const resourcePath = resource.path.replace(/^\.\//u, '');
    if (!files.has(resourcePath)) {
      throw new Error(`Bundled package '${params.manifest.id}' artifact omits resource '${resourcePath}'`);
    }
  }
  for (const path of registryCatalogPaths) {
    if (!files.has(path)) {
      throw new Error(`Bundled package '${params.manifest.id}' artifact omits registry catalog '${path}'`);
    }
  }
  if (daemonRelativePath && shouldEvaluateBundledRuntimeSource(params.scope)) {
    await reconcileBundledPluginInstalledRuntime({
      packageRoot: params.packageRoot,
      pluginPackageId: params.pluginPackageId,
      daemonRelativePath,
      expectedFiles: new Map<string, Uint8Array>([
        [BUNDLED_PLUGIN_MANIFEST_ARTIFACT_PATH, installedManifestBytes],
        ...stagedRuntimeFiles,
      ]),
      mode: params.mode,
    });
  } else if (params.mode === 'check') {
    if (
      !existsSync(installedManifestPath)
      || !readFileSync(installedManifestPath).equals(installedManifestBytes)
    ) {
      throw new Error(
        `Bundled plugin manifest artifact differs: ${installedManifestPath}`,
      );
    }
  } else {
    writeFileAtomic(installedManifestPath, installedManifestBytes.toString('utf8'));
  }
  // The prepared package tree itself is the publication authority. Pack-time
  // staging compares these current bytes directly; no generated record mirrors
  // them or assigns a second currentness identity.
}

export function resolveGeneratorPackagedRuntimePreparation(
  workspaceNames: readonly string[],
  options: Readonly<{
    workspaceNames?: readonly string[];
    preparePackagedRuntimes?: boolean;
  }> = {},
): Readonly<{ workspaceNames: readonly string[]; publicationMode: 'artifact' }> {
  const selectedWorkspaceNames = options.workspaceNames?.length
    ? new Set(options.workspaceNames)
    : null;
  return Object.freeze({
    workspaceNames: Object.freeze(options.preparePackagedRuntimes === false
      ? []
      : workspaceNames.filter((workspaceName) => (
        workspaceName.startsWith('plugins-')
        && (!selectedWorkspaceNames || selectedWorkspaceNames.has(workspaceName))
      ))),
    // Artifact mode prunes obsolete outputs; the package-build owner's content
    // identity admits unchanged outputs and detects deleted source leaves.
    publicationMode: 'artifact',
  });
}

/**
 * Runtime staging consumes current host workspace outputs, but always builds a
 * Plugin from its authored source entry. Public producer Plugin exports use
 * the same canonical workspace outputs as host dependencies, so declaration
 * imports enter the consumer bundle without activating the producer Plugin.
 */
function createCanonicalWorkspacePackageRootsReader(
  repoRoot: string,
  dependencies: GeneratorWorkspaceDependencies,
): () => Readonly<Record<string, string>> | undefined {
  const cliPackageJsonPath = resolve(repoRoot, 'apps', 'cli', 'package.json');
  let canonicalWorkspacePackageRoots: Readonly<Record<string, string>> | undefined;
  return (): Readonly<Record<string, string>> | undefined => {
    if (!existsSync(cliPackageJsonPath)) return undefined;
    if (canonicalWorkspacePackageRoots) return canonicalWorkspacePackageRoots;
    canonicalWorkspacePackageRoots = selectCanonicalRuntimeWorkspacePackageRoots(
      dependencies.cliCommonWorkspaces.resolveWorkspaceBundlesFromPackageJson({
        repoRoot,
        hostPackageDir: resolve(repoRoot, 'apps', 'cli'),
      }),
    );
    return canonicalWorkspacePackageRoots;
  };
}

async function readSourceProjectionFacts(params: Readonly<{
  repoRoot: string;
  pluginPackageId: string;
  packageName: string;
  manifest: PluginManifestJson;
}>): Promise<BundledPluginSourceProjectionFacts> {
  const definitionPath = resolve(
    params.repoRoot,
    'packages/plugins',
    params.pluginPackageId,
    'src/agent/definition.ts',
  );
  const declaresAgentRuntime = readManifestContributionArray(params.manifest, 'agents').length > 0;
  const loadedAgentFacts = declaresAgentRuntime && existsSync(definitionPath)
    ? await loadPluginAgentDefinitionFacts(params.repoRoot, params.pluginPackageId)
    : undefined;
  const agentDefinition = loadedAgentFacts
    ? projectNativeAgentCliDefinitionFacts(
      loadedAgentFacts.agentDefinition,
      params.manifest,
      params.pluginPackageId,
    )
    : undefined;
  if (agentDefinition) {
    rejectRetiredAgentRuntimeContributionsAggregate(agentDefinition, definitionPath);
  }
  const releasedFlatSessionMetadataRuntimeDescriptorReader = agentDefinition
    ? readOptionalReleasedFlatSessionMetadataRuntimeDescriptorReaderContribution(
      agentDefinition,
      definitionPath,
    )
    : undefined;
  const agentUiDescriptor = agentDefinition
    ? await loadPluginAgentUiDescriptor(params.repoRoot, params.pluginPackageId)
    : undefined;
  const agentPredecessorMessageMetaWriter = agentUiDescriptor
    ? await loadPluginAgentPredecessorMessageMetaWriter(
      params.repoRoot,
      params.pluginPackageId,
      agentUiDescriptor.agentId,
    )
    : undefined;
  const builtInLegacyConnectedAccountCompatibility =
    await loadBuiltInLegacyConnectedAccountCompatibility(
      params.repoRoot,
      params.pluginPackageId,
    );
  if (!agentDefinition && declaresAgentRuntime) {
    throw new Error(
      `Missing required agent definition for agent-capable plugin package ${params.pluginPackageId}: ${definitionPath}`,
    );
  }
  if (agentUiDescriptor && agentUiDescriptor.agentId !== agentDefinition?.id) {
    throw new Error(
      `Invalid agent UI descriptor for ${params.pluginPackageId}: descriptor agentId '${agentUiDescriptor.agentId}' does not match AGENT_DEFINITION.id '${String(agentDefinition?.id)}'`,
    );
  }

  return Object.freeze({
    ...(agentDefinition ? { agentDefinition, agentId: agentDefinition.id } : {}),
    ...(loadedAgentFacts ? { agentNativeHomeEnvironmentKeys: loadedAgentFacts.agentNativeHomeEnvironmentKeys } : {}),
    ...(agentUiDescriptor ? { agentUiDescriptor } : {}),
    ...(agentPredecessorMessageMetaWriter ? { agentPredecessorMessageMetaWriter } : {}),
    ...(releasedFlatSessionMetadataRuntimeDescriptorReader
      ? { releasedFlatSessionMetadataRuntimeDescriptorReader }
      : {}),
    ...(builtInLegacyConnectedAccountCompatibility
      ? { builtInLegacyConnectedAccountCompatibility }
      : {}),
  });
}

async function readBundledPluginPackages(
  repoRoot: string,
  bundledPluginPackageNames: readonly string[],
  mode: Mode,
  scope: GeneratorScope,
  dependencies: GeneratorWorkspaceDependencies | Promise<GeneratorWorkspaceDependencies>,
  excludedArtifactPackageNames: ReadonlySet<string> = new Set(),
  packageArtifacts = false,
): Promise<Readonly<{
  pluginPackages: readonly BundledPluginPackage[];
  failures: readonly BundledPluginPackageFailure[];
}>> {
  return await collectBundledPluginPackages({
    repoRoot,
    bundledPluginPackageNames,
    mode,
    scope,
    dependencies,
    excludedArtifactPackageNames,
    packageArtifacts,
    validateProviderVerifications: true,
  });
}

type BundledPluginPackageFailure = BundledPluginPublicationFailure;

function retainsPublishedBundledPluginArtifact(repoRoot: string, packageName: string): boolean {
  const packageId = pluginPackageNameToPackageId(packageName);
  return existsSync(resolve(repoRoot, 'apps/cli', bundledPluginManifestAssetRelativePath(packageId)))
    && existsSync(resolve(repoRoot, 'packages/plugins', packageId, BUNDLED_PLUGIN_MANIFEST_ARTIFACT_PATH));
}

function mergeBundledPluginFailures(
  ...groups: readonly (readonly BundledPluginPackageFailure[])[]
): readonly BundledPluginPackageFailure[] {
  const byPackageName = new Map<string, BundledPluginPackageFailure>();
  for (const failure of groups.flat()) {
    if (!byPackageName.has(failure.packageName)) byPackageName.set(failure.packageName, failure);
  }
  return Object.freeze([...byPackageName.values()].sort((a, b) => a.packageName.localeCompare(b.packageName)));
}

function assertNoBundledPluginPublicationFailures(
  failures: readonly BundledPluginPackageFailure[],
  mode: Mode,
): void {
  if (failures.length > 0 && mode === 'check') {
    throwBundledPluginPackageFailures(failures);
  }
}

export function readInheritedBundledPluginFailures(
  fromStdin: boolean,
  repoRoot: string,
): readonly BundledPluginPackageFailure[] {
  // A previous UI diagnostic describes an earlier evaluation, not this build.
  // Preparation must retry repaired source; only current-run failures on stdin
  // can exclude a package before compilation/materialization.
  const raw = fromStdin ? readFileSync(0, 'utf8') : '[]';
  if (!raw) throw new Error('Missing inherited bundled plugin publication failures on stdin');
  const failures = mergeBundledPluginFailures(parseBundledPluginPublicationFailures(raw));
  for (const failure of failures) {
    if (retainsPublishedBundledPluginArtifact(repoRoot, failure.packageName)) continue;
    assertHostCanExcludeBundledPlugin(
      repoRoot,
      failure.packageName,
      new Error(failure.diagnostic.message),
    );
  }
  return failures;
}

/** Every provider the Home has an account runtime for: it runs commands on the machine itself or over SSH. */
function readHomeRunnableProvisionerIds(
  packageJson: Readonly<Record<string, unknown>>,
): Pick<BundledPluginPackage, 'homeRunnableProvisionerIds'> {
  const hosted = (packageJson.happier as { hostedMachineProvisioners?: Readonly<Record<string,
    Readonly<{ aliases?: readonly string[] }>>> } | undefined)?.hostedMachineProvisioners ?? {};
  const ids = Object.entries(hosted).flatMap(([id, target]) => [id, ...(target.aliases ?? [])]);
  return ids.length > 0 ? { homeRunnableProvisionerIds: Object.freeze(ids) } : {};
}

type BundledPluginSourcePackage = BundledPluginPackage & Readonly<{
  packageRoot: string;
  packageJson: Readonly<Record<string, unknown>>;
}>;

function throwBundledPluginPackageFailures(
  failures: readonly BundledPluginPackageFailure[],
): never {
  throw new Error(
    `Bundled plugin package validation failed:\n${failures
      .map((failure) => `- ${failure.packageName}: ${failure.diagnostic.message}`)
      .join('\n')}`,
  );
}

function collectBundledAgentDefinitionProjection(
  pluginPackages: readonly Pick<
    BundledPluginPackage,
    'agentId' | 'agentDefinition' | 'agentNativeHomeEnvironmentKeys'
  >[],
): Readonly<{
  agentIds: readonly string[];
  agentDefinitionsById: Readonly<Record<string, JsonValue>>;
  nativeHomeEnvironmentKeys: readonly string[];
}> {
  const agentIds = pluginPackages
    .map((entry) => entry.agentId)
    .filter((agentId): agentId is string => typeof agentId === 'string');
  const seenAgentIds = new Set<string>();
  for (const agentId of agentIds) {
    if (seenAgentIds.has(agentId)) {
      throw new Error(`Duplicate bundled agent provider id '${agentId}'`);
    }
    seenAgentIds.add(agentId);
  }
  return Object.freeze({
    agentIds: Object.freeze(agentIds),
    nativeHomeEnvironmentKeys: Object.freeze([...new Set(
      pluginPackages.flatMap((entry) => entry.agentNativeHomeEnvironmentKeys ?? []),
    )].sort()),
    agentDefinitionsById: Object.freeze(Object.fromEntries(
      pluginPackages.flatMap((entry): readonly (readonly [string, JsonValue])[] => (
        typeof entry.agentId === 'string' && entry.agentDefinition !== undefined
          ? [[entry.agentId, entry.agentDefinition] as const]
          : []
      )),
    )),
  });
}

export async function runRuntimeConsumedAgentFactsPrivatePhase(
  repoRoot: string,
  publicationContext: WorkspaceBundleLockContext,
): Promise<void> {
  // Early facts consume Agent definitions and their manifest CLI metadata only.
  // UI, prompt, account and runtime validation belongs to the full publication.
  await publishSourceAgentDefinitions({ rootDir: repoRoot, mode: 'write' }, publicationContext);
}

/** Refresh data-only Agent facts with the canonical loader, projection and writer. */
async function publishSourceAgentDefinitions(
  options: Pick<GeneratorOptions, 'rootDir' | 'mode'>,
  publicationContext: ProjectionPublicationLease | undefined,
): Promise<void> {
  const definitions = await readBundledSourceAgentDefinitionProjection(options.rootDir);
  const outPath = resolve(options.rootDir, 'packages/agents/src/generated/bundledAgentDefinitions.ts');
  const out = renderBundledAgentDefinitionsTs({
    agentIds: definitions.agentIds,
    agentDefinitionsById: definitions.agentDefinitionsById,
    nativeHomeEnvironmentKeys: definitions.nativeHomeEnvironmentKeys,
  });
  const outputs = [{ outPath, out },
    ...await collectProtocolCodexNativeHomeCompatibilityOutputs(options.rootDir, definitions.agentIds)];
  if (options.mode === 'check') {
    for (const output of outputs) assertGeneratedOutputMatches(output.outPath, output.out);
  } else publishCoherentProjectionOutputs(options.rootDir, outputs, requireGeneratorPublicationLease(publicationContext));
}

/** Preserve the existing static Protocol exports from their Codex declaration owner. */
async function collectProtocolCodexNativeHomeCompatibilityOutputs(
  repoRoot: string,
  agentIds: readonly string[],
): Promise<readonly Readonly<{ outPath: string; out: string }>[]> {
  if (!agentIds.includes('codex')) return [];
  return await withTypescriptModuleInspectionSession(async () => {
    const definitionPath = resolve(repoRoot, 'packages/plugins/codex/src/agent/definition.ts');
    const definition = readRequiredRecord(await importTypescriptModule(definitionPath), definitionPath);
    const sharing = readRequiredRecord(definition.AGENT_STATE_SHARING_DESCRIPTOR, definitionPath);
    const nativeHome = readRequiredRecord(sharing.nativeHome, `${definitionPath}.nativeHome`);
    return [{
      outPath: resolve(repoRoot, 'packages/protocol/src/agents/codex/nativeHomePolicy.ts'),
      out: renderProtocolCodexNativeHomePolicyTs({
        environmentKey: readRequiredString(nativeHome, 'environmentKey', `${definitionPath}.nativeHome`),
        defaultRelativePath: readRequiredString(nativeHome, 'defaultRelativePath', `${definitionPath}.nativeHome`),
        materializedDirectoryName: readRequiredString(nativeHome, 'materializedDirectoryName', `${definitionPath}.nativeHome`),
      }),
    }];
  });
}

async function readBundledSourceAgentDefinitionProjection(
  repoRoot: string,
  preparedPluginPackages: readonly BundledPluginPackage[] = [],
) {
  const parser = await importCanonicalWorkspaceModule('@happier-dev/protocol', 'plugins/manifest') as ProtocolManifestWorkspaceModule;
  // The tracked projection is the clean-checkout declaration authority. Packed
  // plugin.json files and executable manifests need not be usable before builds.
  // Static catalog facts survive optional executable-plugin failures.
  return await withTypescriptModuleInspectionSession(async () => {
    const entries: Pick<BundledPluginPackage, 'agentId' | 'agentDefinition' | 'agentNativeHomeEnvironmentKeys'>[] = [];
    for (const packageName of readBundledPluginPackageNames(repoRoot)) {
      const pluginPackageId = pluginPackageNameToPackageId(packageName);
      const prepared = preparedPluginPackages.find((entry) => entry.packageName === packageName);
      if (prepared?.agentDefinition !== undefined) {
        entries.push(prepared);
        continue;
      }
      const packageRoot = resolve(repoRoot, 'packages/plugins', pluginPackageId);
      const definitionPath = resolve(packageRoot, 'src/agent/definition.ts');
      const manifestPath = resolve(repoRoot, 'apps/cli', bundledPluginManifestAssetRelativePath(pluginPackageId));
      const manifestSource = prepared?.manifest ?? (existsSync(manifestPath)
        ? readJsonSerializableValue(readIndexedBundledDeclarationManifest(manifestPath), manifestPath)
        : undefined);
      const declaredAgents = manifestSource === undefined ? undefined
        : readJsonObjectProperty(manifestSource, 'contributes')?.agents;
      if (Array.isArray(declaredAgents) && declaredAgents.length === 0) continue;
      const manifest = prepared?.manifest ?? (manifestSource === undefined ? undefined
        : normalizePluginManifest(manifestSource, manifestPath, parser));
      if (manifest && readManifestContributionArray(manifest, 'agents').length === 0) continue;
      if (!existsSync(definitionPath)) {
        if (manifest && readManifestContributionArray(manifest, 'agents').length > 0) {
          throw new Error(`Missing required agent definition at ${definitionPath}`);
        }
        continue;
      }
      if (!manifest) throw new Error(`Missing tracked bundled plugin declaration: ${packageName}`);
      const sourceFacts = await loadPluginAgentDefinitionFacts(repoRoot, pluginPackageId);
      const definition = projectNativeAgentCliDefinitionFacts(
        sourceFacts.agentDefinition,
        manifest,
        pluginPackageId,
      );
      rejectRetiredAgentRuntimeContributionsAggregate(definition, definitionPath);
      if (!isRecord(definition) || typeof definition.id !== 'string') {
        throw new Error(`Invalid Agent definition at ${definitionPath}`);
      }
      entries.push({ agentId: definition.id, agentDefinition: definition,
        agentNativeHomeEnvironmentKeys: sourceFacts.agentNativeHomeEnvironmentKeys });
    }
    return collectBundledAgentDefinitionProjection(entries);
  });
}

async function collectBundledPluginSourcePackages(
  params: Readonly<{
    repoRoot: string;
    bundledPluginPackageNames: readonly string[];
    mode: Mode;
    synchronizeSerializedManifest: boolean;
    validateProviderVerifications?: boolean;
    targetOwnedOnly?: boolean;
    reuseAuthorRuntimeGraph?: boolean;
  }> & (
    | Readonly<{ daemonProjectionsOnly: true;
      dependencies: BundledPluginManifestDependencies | Promise<BundledPluginManifestDependencies> }>
    | Readonly<{ daemonProjectionsOnly?: false;
      dependencies: GeneratorWorkspaceDependencies | Promise<GeneratorWorkspaceDependencies> }>
  ),
): Promise<Readonly<{
  sourcePluginPackages: readonly BundledPluginSourcePackage[];
  failures: readonly BundledPluginPackageFailure[];
}>> {
  const pluginsRoot = resolve(params.repoRoot, 'packages', 'plugins');
  if (!existsSync(pluginsRoot)) {
    return Object.freeze({ sourcePluginPackages: Object.freeze([]), failures: Object.freeze([]) });
  }
  // A bounded daemon check and the private dev derivation consume the author
  // source graph in their disposable process. Full publication keeps its
  // isolated inspection for unrelated plugins.
  const reuseAuthorRuntimeGraph = params.daemonProjectionsOnly
    && (params.mode === 'write' || params.reuseAuthorRuntimeGraph);

  const collectSource = async (packageName: string): Promise<Readonly<{
    sourcePluginPackage?: BundledPluginSourcePackage;
    failure?: BundledPluginPackageFailure;
  }>> => {
    try {
      const pluginPackageId = pluginPackageNameToPackageId(packageName);
      const packageRoot = resolve(pluginsRoot, pluginPackageId);
      const pkgJsonPath = resolve(packageRoot, 'package.json');
      if (!existsSync(pkgJsonPath)) return Object.freeze({});
      const pkgJson = readJson(pkgJsonPath) as Record<string, unknown>;
      if (pkgJson.name !== packageName) {
        throw new Error(`Invalid plugin package name for ${pluginPackageId}: expected ${packageName}, got ${String(pkgJson.name)}`);
      }
      if (typeof pkgJson.version !== 'string' || pkgJson.version.trim().length === 0) {
        throw new Error(`Invalid plugin package version for ${pluginPackageId}: expected non-empty string`);
      }

      const dependencies = await params.dependencies;
      const manifest = params.targetOwnedOnly
        ? readSerializedBundledPluginManifest(
          resolve(params.repoRoot, 'apps/cli', bundledPluginManifestAssetRelativePath(pluginPackageId)),
          packageName,
          dependencies.protocol,
          readIndexedBundledDeclarationManifest,
        )
        : await normalizeBundledSourceManifest({ packageRoot,
          manifest: await loadPluginManifest(params.repoRoot, pluginPackageId, dependencies,
            reuseAuthorRuntimeGraph), dependencies });
      // Package publication materializes its declarations, and its package
      // check compares them. The serialized .happier-plugin/plugin.json is an
      // ignored, derived package output (revision trees and replicas derive it,
      // de2e8086641), so a stale local copy is not declaration drift: other
      // checks leave present copies to their producers (P03-TOOLING-4).
      if (params.mode === 'check' && params.synchronizeSerializedManifest) {
        await synchronizeSerializedPluginManifest({
          packageRoot,
          packageName,
          manifest,
          mode: params.mode,
        });
      }
      if (params.validateProviderVerifications) {
        const providerContributions = readManifestContributionArray(manifest, 'providers');
        if (providerContributions.length > 0) readAndAssertBundledProviderVerificationsV1({
          buildQualifiedContributionKey: dependencies.protocol.buildQualifiedPluginContributionKey,
          rootDir: params.repoRoot, pluginPackageId, pluginId: manifest.id,
          contributions: providerContributions, todayUtc: new Date().toISOString().slice(0, 10),
        });
      }
      assertNoBundledAgentManifestUiBehavior(manifest, packageName);
      const sourceProjectionFacts: BundledPluginSourceProjectionFacts = params.daemonProjectionsOnly ? {} : await readSourceProjectionFacts({
        repoRoot: params.repoRoot,
        pluginPackageId,
        packageName,
        manifest,
      });

      return Object.freeze({ sourcePluginPackage: Object.freeze({
        packageRoot,
        packageJson: pkgJson,
        pluginPackageId,
        pluginId: manifest.id,
        packageName,
        packageVersion: pkgJson.version,
        manifest,
        ...readHomeRunnableProvisionerIds(pkgJson),
        ...(sourceProjectionFacts.agentNativeHomeEnvironmentKeys
          ? { agentNativeHomeEnvironmentKeys: sourceProjectionFacts.agentNativeHomeEnvironmentKeys }
          : {}),
        ...(sourceProjectionFacts.agentId && sourceProjectionFacts.agentDefinition
          ? {
            agentId: sourceProjectionFacts.agentId,
            agentDefinition: sourceProjectionFacts.agentDefinition,
          }
          : {}),
        ...(sourceProjectionFacts.agentUiDescriptor
          ? { agentUiDescriptor: sourceProjectionFacts.agentUiDescriptor }
          : {}),
        ...(sourceProjectionFacts.agentPredecessorMessageMetaWriter
          ? { agentPredecessorMessageMetaWriter: sourceProjectionFacts.agentPredecessorMessageMetaWriter }
          : {}),
        ...(sourceProjectionFacts.releasedFlatSessionMetadataRuntimeDescriptorReader
          ? {
            releasedFlatSessionMetadataRuntimeDescriptorReader:
              sourceProjectionFacts.releasedFlatSessionMetadataRuntimeDescriptorReader,
          }
          : {}),
        ...(sourceProjectionFacts.builtInLegacyConnectedAccountCompatibility
          ? { builtInLegacyConnectedAccountCompatibility: sourceProjectionFacts.builtInLegacyConnectedAccountCompatibility }
          : {}),
      }) });
    } catch (error) {
      return Object.freeze({ failure: createBundledPluginPublicationFailure({
        repoRoot: params.repoRoot,
        packageName,
        code: 'plugin_manifest_invalid',
        retainsPublishedArtifact: params.mode === 'write'
          && retainsPublishedBundledPluginArtifact(params.repoRoot, packageName),
        error,
      }) });
    }
  };
  const collectDaemonSources = () => mapWithConcurrency(params.bundledPluginPackageNames, 2, collectSource);
  const collectedSources = reuseAuthorRuntimeGraph
    ? await collectDaemonSources()
    : params.daemonProjectionsOnly
      ? await withTypescriptModuleInspectionSession(collectDaemonSources)
      : await mapWithConcurrency(params.bundledPluginPackageNames,
        readProjectionInspectionWidth(process.env.HAPPIER_BUNDLED_PLUGIN_INSPECTORS),
        packageName => withTypescriptModuleInspectionSession(() => collectSource(packageName)));

  const sourcePluginPackages = collectedSources.flatMap(
    (entry) => entry.sourcePluginPackage ? [entry.sourcePluginPackage] : [],
  );
  const failures = collectedSources.flatMap((entry) => entry.failure ? [entry.failure] : []);

  sourcePluginPackages.sort((a, b) => a.packageName.localeCompare(b.packageName));
  return Object.freeze({
    sourcePluginPackages: Object.freeze(sourcePluginPackages),
    failures: Object.freeze(failures),
  });
}

async function materializeBundledPluginPackages(
  params: Readonly<{
    repoRoot: string;
    sourcePluginPackages: readonly BundledPluginSourcePackage[];
    mode: Mode;
    targetOwnedOnly?: boolean;
    scope: GeneratorScope;
    dependencies: GeneratorWorkspaceDependencies;
  }>,
): Promise<Readonly<{
  pluginPackages: readonly BundledPluginPackage[];
  failures: readonly BundledPluginPackageFailure[];
}>> {
  const getCanonicalWorkspacePackageRoots = createCanonicalWorkspacePackageRootsReader(
    params.repoRoot,
    params.dependencies,
  );
  const failures: BundledPluginPackageFailure[] = [];

  const collectedArtifacts = await mapWithConcurrency(
    params.sourcePluginPackages,
    2,
    async (sourcePluginPackage): Promise<Readonly<{
      pluginPackage?: BundledPluginPackage;
      failure?: BundledPluginPackageFailure;
    }>> => {
      try {
        const {
          packageRoot,
          packageJson,
          ...pluginPackage
        } = sourcePluginPackage;
        await prepareBundledPluginPackageArtifacts({
          packageRoot,
          pluginPackageId: pluginPackage.pluginPackageId,
          packageJson,
          manifest: pluginPackage.manifest,
          mode: params.mode,
          targetOwnedOnly: params.targetOwnedOnly,
          scope: params.scope,
          dependencies: params.dependencies,
          getCanonicalWorkspacePackageRoots,
        });
        return Object.freeze({ pluginPackage: Object.freeze({
          ...pluginPackage,
        }) });
      } catch (error) {
        return Object.freeze({ failure: createBundledPluginPublicationFailure({
          repoRoot: params.repoRoot,
          packageName: sourcePluginPackage.packageName,
          pluginId: sourcePluginPackage.pluginId,
          retainsPublishedArtifact: params.mode === 'write'
            && retainsPublishedBundledPluginArtifact(params.repoRoot, sourcePluginPackage.packageName),
          error,
        }) });
      }
    },
  );

  const out = collectedArtifacts.flatMap((entry) => entry.pluginPackage ? [entry.pluginPackage] : []);
  failures.push(...collectedArtifacts.flatMap((entry) => entry.failure ? [entry.failure] : []));

  out.sort((a, b) => a.packageName.localeCompare(b.packageName));
  return Object.freeze({
    pluginPackages: Object.freeze(out),
    failures: Object.freeze(failures),
  });
}

async function collectBundledPluginPackages(
  params: Readonly<{
    repoRoot: string;
    bundledPluginPackageNames: readonly string[];
    mode: Mode;
    targetOwnedOnly?: boolean;
    scope: GeneratorScope;
    dependencies: GeneratorWorkspaceDependencies | Promise<GeneratorWorkspaceDependencies>;
    excludedArtifactPackageNames?: ReadonlySet<string>;
    packageArtifacts?: boolean;
    validateProviderVerifications?: boolean;
  }>,
): Promise<Readonly<{
  pluginPackages: readonly BundledPluginPackage[];
  failures: readonly BundledPluginPackageFailure[];
}>> {
  const sourceResult = await collectBundledPluginSourcePackages({
    repoRoot: params.repoRoot,
    bundledPluginPackageNames: params.bundledPluginPackageNames,
    mode: params.mode,
    dependencies: params.dependencies,
    validateProviderVerifications: params.validateProviderVerifications,
    synchronizeSerializedManifest: params.packageArtifacts === true && !params.targetOwnedOnly,
    targetOwnedOnly: params.targetOwnedOnly,
  });
  if (params.packageArtifacts !== true) {
    return Object.freeze({ pluginPackages: sourceResult.sourcePluginPackages, failures: sourceResult.failures });
  }
  const materialized = await materializeBundledPluginPackages({
    repoRoot: params.repoRoot,
    sourcePluginPackages: sourceResult.sourcePluginPackages.filter((entry) => (
      !params.excludedArtifactPackageNames?.has(entry.packageName)
    )),
    mode: params.mode,
    targetOwnedOnly: params.targetOwnedOnly,
    scope: params.scope,
    dependencies: await params.dependencies,
  });
  return Object.freeze({
    pluginPackages: materialized.pluginPackages,
    failures: Object.freeze([...sourceResult.failures, ...materialized.failures]),
  });
}

// Only retained publications use the last published routing catalog. Full and
// compiler-input generation must derive their own facts without this dependency.
async function loadPublishedAgentRoutingId() {
  const { resolveBundledAgentIdFromContributionIdentity } = await importCanonicalWorkspaceModule(
    '@happier-dev/agents', 'runtime/identity/routing',
  ) as typeof import('@happier-dev/agents/runtime/identity/routing');
  return (pluginId: string, localId: string) =>
    resolveBundledAgentIdFromContributionIdentity({ pluginId, localId }) ?? localId;
}

/**
 * The aggregate publisher intentionally treats a plugin's serialized manifest
 * and package metadata as its input boundary. It never imports a plugin's
 * authored TypeScript merely to re-check a final artifact graph.
 */
export async function readSerializedBundledPluginPackages(
  repoRoot: string,
  bundledPluginPackageNames: readonly string[],
  dependencies: Readonly<{ protocol: BundledPluginManifestParser }>,
): Promise<Readonly<{
  pluginPackages: readonly BundledPluginPackage[];
  failures: readonly BundledPluginPackageFailure[];
}>> {
  const pluginsRoot = resolve(repoRoot, 'packages', 'plugins');
  if (!existsSync(pluginsRoot)) return Object.freeze({ pluginPackages: [], failures: [] });
  const publishedAgentId = await loadPublishedAgentRoutingId();

  const out: BundledPluginPackage[] = [];
  const failures: BundledPluginPackageFailure[] = [];
  for (const packageName of bundledPluginPackageNames) {
    let entry: BundledPluginPackage;
    try {
    const pluginPackageId = pluginPackageNameToPackageId(packageName);
    const packageRoot = resolve(pluginsRoot, pluginPackageId);
    const packageJsonPath = resolve(packageRoot, 'package.json');
    if (!existsSync(packageJsonPath)) {
      throw new Error(`Missing bundled plugin package metadata: ${packageJsonPath}`);
    }
    const packageJson = readJson(packageJsonPath) as Record<string, unknown>;
    if (packageJson.name !== packageName) {
      throw new Error(
        `Invalid plugin package name for ${pluginPackageId}: expected ${packageName}, got ${String(packageJson.name)}`,
      );
    }
    if (typeof packageJson.version !== 'string' || packageJson.version.trim().length === 0) {
      throw new Error(`Invalid plugin package version for ${pluginPackageId}: expected non-empty string`);
    }

    const manifest = readSerializedBundledPluginManifest(
      resolve(packageRoot, BUNDLED_PLUGIN_MANIFEST_ARTIFACT_PATH),
      packageName,
      dependencies.protocol,
    );

    const agentContributions = readManifestContributionArray(manifest, 'agents');
    let agentId: string | undefined;
    for (const agentContribution of agentContributions) {
      const contributionAgentId = readRequiredContributionId(
        agentContribution,
        'agents',
        pluginPackageId,
      );
      agentId ??= publishedAgentId(manifest.id, contributionAgentId);
    }

    entry = Object.freeze({
      pluginPackageId,
      pluginId: manifest.id,
      packageName,
      packageVersion: packageJson.version,
      manifest,
      ...readHomeRunnableProvisionerIds(packageJson),
      ...(agentId ? { agentId } : {}),
    });
    } catch (error) {
      failures.push(createBundledPluginPublicationFailure({
        repoRoot, packageName, code: 'plugin_manifest_invalid', error,
      }));
      continue;
    }
    out.push(entry);
  }
  return Object.freeze({
    pluginPackages: Object.freeze(out.sort((left, right) => left.packageName.localeCompare(right.packageName))),
    failures: Object.freeze(failures),
  });
}

function assertUniqueBundledPluginIdentities(pluginPackages: readonly BundledPluginPackage[]): void {
  const pluginOwnerById = new Map<string, string>();
  const agentOwnerById = new Map<string, string>();
  for (const entry of pluginPackages) {
    const packageName = entry.packageName;
    const previousPluginOwner = pluginOwnerById.get(entry.pluginId);
    if (previousPluginOwner) {
      throw new Error(`Duplicate bundled plugin id '${entry.pluginId}' from '${previousPluginOwner}' and '${packageName}'`);
    }
    pluginOwnerById.set(entry.pluginId, packageName);
    for (const agentContribution of readManifestContributionArray(entry.manifest, 'agents')) {
      const agentId = readRequiredContributionId(agentContribution, 'agents', entry.pluginPackageId);
      const previousAgentOwner = agentOwnerById.get(agentId);
      if (previousAgentOwner) {
        throw new Error(`Duplicate bundled agent provider id '${agentId}' from '${previousAgentOwner}' and '${packageName}'`);
      }
      agentOwnerById.set(agentId, packageName);
    }
  }
}

/** Read the last admitted catalog, without reopening foreign source or package artifacts. The catalog omits which
 * providers the Home can run, so that comes from each package.json, as in every other publication mode. */
export async function readPublishedBundledPluginPackages(
  repoRoot: string,
  selectedPackageNames: ReadonlySet<string>,
  bundledPluginPackageNames: readonly string[],
): Promise<readonly BundledPluginPackage[]> {
  const metadataPath = resolve(repoRoot,
    'apps/cli/src/plugins/projection/registry/sources/generatedBundledPluginManifests.ts');
  if (!existsSync(metadataPath)) return [];
  // The generated module is data-only. Node's existing source-tool syntax
  // stripper avoids creating an authored-plugin inspection process for it.
  const metadataSource = stripTypeScriptTypes(readFileSync(metadataPath, 'utf8'));
  const metadataModule = readRequiredRecord(await import(
    `data:text/javascript;base64,${Buffer.from(metadataSource).toString('base64')}`
  ), metadataPath);
  const metadata = metadataModule.BUNDLED_FIRST_PARTY_PLUGIN_METADATA;
  if (!Array.isArray(metadata)) throw new Error(`Missing published bundled plugin metadata: ${metadataPath}`);
  const currentPackageNames = new Set(bundledPluginPackageNames);
  const publishedAgentId = await loadPublishedAgentRoutingId();
  return metadata.flatMap((value): BundledPluginPackage[] => {
    const row = readRequiredRecord(value, metadataPath);
    const packageName = readRequiredString(row, 'packageName', metadataPath);
    if (!currentPackageNames.has(packageName) || selectedPackageNames.has(packageName)) return [];
    const pluginPackageId = pluginPackageNameToPackageId(packageName);
    const manifestPath = resolve(repoRoot, 'apps/cli', bundledPluginManifestAssetRelativePath(pluginPackageId));
    // These bytes were admitted by this publisher. Re-parsing them with today's
    // schema would make foreign in-flight schema changes a second admission gate.
    const manifest = readIndexedBundledDeclarationManifest(manifestPath) as BundledPluginManifestJson;
    const pluginId = readRequiredString(row, 'pluginId', metadataPath);
    if (manifest.id !== pluginId) throw new Error(`Published bundled plugin identity mismatch: ${manifestPath}`);
    return [{ pluginPackageId, pluginId, packageName,
      packageVersion: readRequiredString(row, 'packageVersion', metadataPath), manifest,
      ...(typeof row.agentId === 'string' ? { agentId: publishedAgentId(pluginId, row.agentId) } : {}),
      ...readHomeRunnableProvisionerIds(readJson(resolve(repoRoot, 'packages/plugins', pluginPackageId, 'package.json'))),
    }];
  });
}

/** Admission remains owned by Protocol and the private host; this publisher supplies the effective catalog. */
async function assertBundledPluginCatalog(
  pluginPackages: readonly BundledPluginPackage[],
  affectedPluginIds?: ReadonlySet<string>,
): Promise<void> {
  assertUniqueBundledPluginIdentities(pluginPackages);
  const protocol = await importCanonicalWorkspaceModule('@happier-dev/protocol', 'plugins/manifest') as ProtocolManifestWorkspaceModule;
  const manifests = pluginPackages.map(entry => entry.manifest);
  const references = protocol.resolvePluginManifestSetReferencesV2(manifests, affectedPluginIds);
  if (!references.ok) throw new Error(protocol.formatPluginManifestIngestionDiagnostics(references.diagnostics));
  const targetedPluginContributions = manifests.flatMap(manifest => manifest.contributes.targetedPluginContributions
    .filter(definition => !affectedPluginIds || affectedPluginIds.has(manifest.id) || affectedPluginIds.has(definition.target.pluginId))
    .map(definition => ({ pluginId: manifest.id, definition })));
  if (targetedPluginContributions.length === 0) return;
  const admission = await importCanonicalWorkspaceModule(
    '@happier-dev/cli-common', 'plugins/registration',
  ) as typeof import('@happier-dev/cli-common/plugins/registration');
  const result = admission.resolveAdmittedTargetedContributions({
    pluginContributionPoints: manifests.flatMap(manifest => manifest.contributes.pluginContributionPoints.map(definition => ({ pluginId: manifest.id, definition }))),
    targetedPluginContributions,
    actions: manifests.flatMap(manifest => manifest.contributes.actions.map(definition => ({
      pluginId: manifest.id, definition: admission.projectTargetedContributionActionDefinition(definition),
    }))),
    uiRenderersV2: manifests.flatMap(manifest => manifest.contributes.ui.renderers.map(definition => ({
      pluginId: manifest.id, identity: { pluginId: manifest.id, localId: definition.id }, definition,
    }))),
    // Declaration-only admission never executes or publishes these occurrences.
    occurrenceIdsByPluginId: Object.fromEntries(manifests.map(manifest => [manifest.id, manifest.id])),
  });
  const diagnostics = Object.values(result.diagnosticsByPluginId).flat();
  if (diagnostics.length > 0) throw new Error(diagnostics.map(diagnostic => `${diagnostic.contribution.pluginId}/${diagnostic.contribution.localId}: ${diagnostic.message}`).join('\n'));
}

export function collectBuiltInLegacyConnectedAccountCompatibility(
  repoRoot: string,
  pluginPackages: readonly BundledPluginPackage[],
  dependencies: Readonly<{
    protocol: Pick<ProtocolConnectedServiceWorkspaceModule, 'ConnectedServiceIdSchema'>;
  }>,
): readonly BuiltInLegacyConnectedAccountCompatibilityProjection[] {
  const reservedLegacyServiceIds = [
    ...dependencies.protocol.ConnectedServiceIdSchema.options,
  ];
  const reservedLegacyServiceIdSet = new Set<string>(reservedLegacyServiceIds);
  if (reservedLegacyServiceIdSet.size !== reservedLegacyServiceIds.length) {
    throw new Error(
      'ConnectedServiceIdSchema contains duplicate reserved legacy Connected Account ids',
    );
  }
  const descriptors = pluginPackages.flatMap((pluginPackage) =>
    readManifestContributionArray(
      pluginPackage.manifest,
      'connectedAccountDescriptors',
    ).map((definition) => ({
      definition,
      pluginPackage,
      serviceLocalId: readRequiredContributionId(
        definition,
        'connectedAccountDescriptors',
        pluginPackage.pluginPackageId,
      ),
    })));
  const ownershipByLegacyServiceId =
    new Map<string, BuiltInLegacyConnectedAccountCompatibilityProjection>();

  for (const pluginPackage of pluginPackages) {
    for (
      const source
      of pluginPackage.builtInLegacyConnectedAccountCompatibility ?? []
    ) {
      if (
        (!reservedLegacyServiceIdSet.has(source.legacyServiceId)
          && (source.peerOperations.exactV0_2_1.length > 0
            || source.peerOperations.revisionedV2V3.length > 0
            || source.exactV0_2_1ReaderQuotaProjection))
        || ownershipByLegacyServiceId.has(source.legacyServiceId)
      ) {
        throw new Error(
          `Invalid or ambiguous built-in legacy Connected Account ownership for '${source.legacyServiceId}'`,
        );
      }
      const candidates = descriptors.filter((candidate) =>
        candidate.pluginPackage === pluginPackage
        && candidate.serviceLocalId === source.serviceLocalId);
      if (candidates.length !== 1) {
        throw new Error(
          `Built-in legacy Connected Account mapping '${source.legacyServiceId}' must name one descriptor '${pluginPackage.pluginId}/${source.serviceLocalId}'`,
        );
      }
      const authentication = isRecord(candidates[0]?.definition)
        && isRecord(candidates[0].definition.authentication)
        ? candidates[0].definition.authentication
        : undefined;
      const declaredModeIds = new Set(
        Array.isArray(authentication?.modes)
          ? authentication.modes.flatMap((mode) =>
            isRecord(mode) && typeof mode.id === 'string' ? [mode.id] : [])
          : [],
      );
      const referencedModeIds = new Set([
        source.defaultAuthenticationModeId,
        ...Object.values(source.authenticationModeByCredentialKind),
      ]);
      if (
        referencedModeIds.size === 0
        || [...referencedModeIds].some((modeId) => !declaredModeIds.has(modeId))
      ) {
        throw new Error(
          `Built-in legacy Connected Account mapping '${source.legacyServiceId}' in '${pluginPackage.pluginId}' must reference only declared authentication modes`,
        );
      }
      if (
        Object.values(source.unsupportedAuthenticationModeByCredentialKind)
          .some((modeId) => declaredModeIds.has(modeId))
      ) {
        throw new Error(
          `Built-in legacy Connected Account mapping '${source.legacyServiceId}' in '${pluginPackage.pluginId}' must not expose an unsupported legacy sentinel as a declared authentication mode`,
        );
      }
      ownershipByLegacyServiceId.set(source.legacyServiceId, Object.freeze({
        legacyServiceId: source.legacyServiceId,
        service: Object.freeze({
          pluginId: pluginPackage.pluginId,
          localId: source.serviceLocalId,
        }),
        peerOperations: source.peerOperations,
        exactV0_2_1ReaderQuotaProjection:
          source.exactV0_2_1ReaderQuotaProjection,
        defaultAuthenticationModeId: source.defaultAuthenticationModeId,
        authenticationModeByCredentialKind:
          source.authenticationModeByCredentialKind,
        unsupportedAuthenticationModeByCredentialKind:
          source.unsupportedAuthenticationModeByCredentialKind,
      }));
    }
  }

  // Small generator fixtures without the Connected Services domain may omit this
  // projection. A repository with the legacy bindings or their consumed identity
  // translator must own the complete supported closed legacy set.
  const ownsLegacyConnectedServicesDomain = existsSync(resolve(
    repoRoot,
    'packages/protocol/src/connect/connectedServiceBindings.ts',
  )) || existsSync(resolve(
    repoRoot,
    'apps/server/sources/app/api/routes/connect/qualifiedConnectedAccounts/identity.ts',
  ));
  if (ownsLegacyConnectedServicesDomain) {
    for (const legacyServiceId of reservedLegacyServiceIds) {
      if (!ownershipByLegacyServiceId.has(legacyServiceId)) {
        throw new Error(
          `Missing built-in legacy Connected Account compatibility for '${legacyServiceId}'`,
        );
      }
    }
  }

  // The closed peer vocabulary is not the complete persisted-input vocabulary:
  // bundled declarations may additionally own storage-only predecessor ids, but
  // cannot grant those ids a peer operation or reverse quota projection.
  const storageOnlyServiceIds = [...ownershipByLegacyServiceId.keys()]
    .filter((legacyServiceId) => !reservedLegacyServiceIdSet.has(legacyServiceId))
    .sort();
  return Object.freeze([...reservedLegacyServiceIds, ...storageOnlyServiceIds].flatMap((legacyServiceId) => {
    const ownership = ownershipByLegacyServiceId.get(legacyServiceId);
    return ownership ? [ownership] : [];
  }));
}

function readBundledVoiceClientBinding(
  contribution: Readonly<Record<string, unknown>>,
  pluginPackageId: string,
): Readonly<{ artifactId: string; exportName: string }> {
  const client = contribution.client;
  if (!isRecord(client)) {
    throw new Error(
      `Invalid voiceProviders contribution in ${pluginPackageId}: conversation client execution is required`,
    );
  }
  if (typeof client.artifactId !== 'string' || client.artifactId.length === 0) {
    throw new Error(
      `Invalid voiceProviders contribution in ${pluginPackageId}: conversation client.artifactId is required`,
    );
  }
  if (typeof client.exportName !== 'string' || client.exportName.length === 0) {
    throw new Error(
      `Invalid voiceProviders contribution in ${pluginPackageId}: conversation client.exportName is required`,
    );
  }
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(client.exportName)) {
    throw new Error(
      `Invalid voiceProviders contribution in ${pluginPackageId}: conversation client.exportName must be a JavaScript export identifier`,
    );
  }
  return Object.freeze({ artifactId: client.artifactId, exportName: client.exportName });
}

function assertBundledVoicePackageExport(
  packageJson: Record<string, unknown>,
  packageName: string,
  artifactId: string,
): void {
  const exportSubpath = `./happier-plugin-ui/${artifactId}`;
  const exportsMap = packageJson.exports;
  const exportTarget = isRecord(exportsMap) ? exportsMap[exportSubpath] : undefined;
  if (exportTarget === undefined) {
    throw new Error(`Missing required bundled voice export '${packageName}/${exportSubpath.slice(2)}'`);
  }
  if (!isRecord(exportTarget)) {
    throw new Error(
      `Invalid bundled voice export '${packageName}/${exportSubpath.slice(2)}': expected typed built artifact export`,
    );
  }

  const defaultPath = exportTarget.default;
  const nativeTarget = exportTarget['react-native'];
  const expectedConditionOrder = [
    // Source-driven development uses this condition before the published runtime targets.
    ...(Object.hasOwn(exportTarget, 'happier-source') ? ['happier-source'] : []),
    ...(nativeTarget !== undefined ? ['react-native'] : []),
    'default',
  ];
  if (JSON.stringify(Object.keys(exportTarget)) !== JSON.stringify(expectedConditionOrder)) {
    throw new Error(
      `Invalid bundled voice export '${packageName}/${exportSubpath.slice(2)}': expected ordered conditions ${expectedConditionOrder.join(', ')}`,
    );
  }
  if (isRecord(nativeTarget)) {
    const nativeConditionOrder = [
      ...(Object.hasOwn(nativeTarget, 'happier-source') ? ['happier-source'] : []),
      'default',
    ];
    if (JSON.stringify(Object.keys(nativeTarget)) !== JSON.stringify(nativeConditionOrder)) {
      throw new Error(
        `Invalid bundled voice export '${packageName}/${exportSubpath.slice(2)}': expected ordered React Native conditions ${nativeConditionOrder.join(', ')}`,
      );
    }
  }
  const nativePath = isRecord(nativeTarget) ? nativeTarget.default : nativeTarget;
  const builtArtifactRoot = './dist/ui/voice/';
  const isSafeBuiltArtifactPath = (value: unknown): value is string => {
    if (typeof value !== 'string' || !value.startsWith(builtArtifactRoot) || !value.endsWith('.js')) {
      return false;
    }
    const relativePath = value.slice(builtArtifactRoot.length);
    return relativePath.length > '.js'.length
      && /^[A-Za-z0-9._/-]+$/.test(relativePath)
      && relativePath.split('/').every((segment) => segment.length > 0 && segment !== '.' && segment !== '..');
  };
  if (!isSafeBuiltArtifactPath(defaultPath) || (nativeTarget !== undefined && !isSafeBuiltArtifactPath(nativePath))) {
    throw new Error(
      `Invalid bundled voice export '${packageName}/${exportSubpath.slice(2)}': expected typed built artifact export`,
    );
  }
}

export async function collectBundledFirstPartyVoiceProjectionSources(
  repoRoot: string,
  pluginPackages: readonly BundledPluginPackage[],
  readPresentationFacts = true,
  excludedPackageNames: ReadonlySet<string> = new Set(),
  sourcePackageNames?: ReadonlySet<string>,
): Promise<Readonly<{
  sources: readonly BundledFirstPartyVoiceProjectionSource[];
  failures: readonly BundledPluginPackageFailure[];
}>> {
  const sources: BundledFirstPartyVoiceProjectionSource[] = [];
  const failures: BundledPluginPackageFailure[] = [];
  const seenPluginIds = new Map<string, string>();

  for (const pluginPackage of pluginPackages) {
    const pluginPackageId = pluginPackage.pluginPackageId;
    const isReservedVoicePackage = isBundledFirstPartyVoicePackageId(pluginPackageId);
    const expectedPluginId = isReservedVoicePackage
      ? BUNDLED_FIRST_PARTY_VOICE_PLUGIN_IDS[pluginPackageId]
      : null;
    const declaresVoiceIdentity = pluginPackage.pluginId.startsWith('happier.voice.');

    if (expectedPluginId === null) {
      if (!declaresVoiceIdentity) continue;
      const reservedOwner = BUNDLED_FIRST_PARTY_VOICE_PACKAGE_IDS.find(
        (packageId) => BUNDLED_FIRST_PARTY_VOICE_PLUGIN_IDS[packageId] === pluginPackage.pluginId,
      );
      if (reservedOwner) {
        throw new Error(
          `Reserved first-party voice plugin identity '${pluginPackage.pluginId}' belongs to package '${reservedOwner}'`,
        );
      }
      throw new Error(`Unreserved first-party voice plugin identity '${pluginPackage.pluginId}'`);
    }
    if (!isBundledFirstPartyVoicePackageId(pluginPackageId)) {
      throw new Error(`Invariant violation: reserved voice package '${pluginPackageId}' was not narrowed`);
    }

    if (pluginPackage.pluginId !== expectedPluginId) {
      throw new Error(
        `Bundled first-party voice package '${pluginPackage.pluginPackageId}' must use plugin identity '${expectedPluginId}', got '${pluginPackage.pluginId}'`,
      );
    }
    const existingOwner = seenPluginIds.get(pluginPackage.pluginId);
    if (existingOwner) {
      throw new Error(
        `Duplicate bundled first-party voice plugin identity '${pluginPackage.pluginId}' from '${pluginPackage.pluginPackageId}'; already declared by '${existingOwner}'`,
      );
    }
    seenPluginIds.set(pluginPackage.pluginId, pluginPackage.pluginPackageId);

    const packageJsonPath = resolve(
      repoRoot,
      'packages',
      'plugins',
      pluginPackage.pluginPackageId,
      'package.json',
    );
    const conversationContributions = readManifestContributionArray(
      pluginPackage.manifest,
      'voiceProviders',
    ).filter((contribution) => isRecord(contribution) && contribution.kind === 'conversation');
    const conversationPlatforms = new Set<BundledVoiceRuntimePlatform>();
    let conversationClient: Readonly<{ artifactId: string; exportName: string }> | null = null;
    for (const contribution of conversationContributions) {
      if (!isRecord(contribution) || !Array.isArray(contribution.platforms)) {
        throw new Error(
          `Invalid voiceProviders contribution in ${pluginPackageId}: conversation platforms are required`,
        );
      }
      const contributionClient = readBundledVoiceClientBinding(contribution, pluginPackageId);
      if (
        conversationClient
        && (conversationClient.artifactId !== contributionClient.artifactId
          || conversationClient.exportName !== contributionClient.exportName)
      ) {
        throw new Error(
          `Invalid voiceProviders contribution in ${pluginPackageId}: bundled conversation providers must share one client artifact binding`,
        );
      }
      conversationClient = contributionClient;
      for (const platform of contribution.platforms) {
        if (
          typeof platform !== 'string'
          || !BUNDLED_VOICE_RUNTIME_PLATFORMS.includes(platform as BundledVoiceRuntimePlatform)
        ) {
          throw new Error(
            `Invalid voiceProviders contribution in ${pluginPackageId}: unsupported conversation platform '${String(platform)}'`,
          );
        }
        conversationPlatforms.add(platform as BundledVoiceRuntimePlatform);
      }
    }
    if (conversationClient && (!sourcePackageNames || sourcePackageNames.has(pluginPackage.packageName))) {
      assertBundledVoicePackageExport(
        readJson(packageJsonPath) as Record<string, unknown>,
        pluginPackage.packageName,
        conversationClient.artifactId,
      );
    }
    const presentationPath = resolve(repoRoot, 'packages/plugins', pluginPackageId, 'src/ui/voice/entries.ts');
    let presentations: readonly JsonObject[] = [];
    if (readPresentationFacts && !excludedPackageNames.has(pluginPackage.packageName)) {
      try {
        const presentationModule = await importTypescriptModule(presentationPath) as Record<string, unknown>;
        const facts = presentationModule.VOICE_PROVIDER_PRESENTATIONS;
        if (!Array.isArray(facts) || facts.some((presentation) => (
          !isJsonObject(presentation)
          || typeof presentation.providerId !== 'string'
          || typeof presentation.settingsSectionId !== 'string'
        ))) {
          throw new Error(`Invalid bundled Voice presentation facts: ${presentationPath}`);
        }
        presentations = facts as JsonObject[];
      } catch (error) {
        failures.push(createBundledPluginPublicationFailure({
          repoRoot,
          packageName: pluginPackage.packageName,
          pluginId: pluginPackage.pluginId,
          code: 'plugin_ui_artifact_invalid',
          error,
        }));
      }
    }
    sources.push({
      manifest: pluginPackage.manifest,
      packageName: pluginPackage.packageName,
      packageVersion: pluginPackage.packageVersion,
      pluginId: pluginPackage.pluginId,
      pluginPackageId,
      hasConversationProvider: conversationContributions.length > 0,
      conversationPlatforms: BUNDLED_VOICE_RUNTIME_PLATFORMS.filter(
        (platform) => conversationPlatforms.has(platform),
      ),
      conversationClient,
      presentations,
    });
  }

  return Object.freeze({
    sources: Object.freeze(sources.sort((a, b) => a.packageName.localeCompare(b.packageName))),
    failures: Object.freeze(failures),
  });
}

function renderBundledVoiceRuntimeProjectionOutputs(
  rootDir: string,
  sources: readonly BundledFirstPartyVoiceProjectionSource[],
  failures: readonly BundledPluginPackageFailure[],
  mode: Mode,
): readonly Readonly<{ outPath: string; out: string }>[] {
  const excludedPackageNames = new Set(failures.map((failure) => failure.packageName));
  const outputs = BUNDLED_VOICE_RUNTIME_PLATFORMS.map((platform) => ({
    platform,
    outPath: resolveBundledVoiceRuntimeProjectionOutPath(rootDir, platform),
    out: renderBundledVoiceRuntimeEntriesTs(sources, platform, excludedPackageNames),
  }));
  const common = outputs[0]!.out;
  return [{
    outPath: resolveGeneratorHostProjectionOutPaths(rootDir).uiVoiceDirectSpeechOutPath,
    out: renderBundledVoiceDirectSpeechTs(sources, excludedPackageNames),
  }, ...outputs.flatMap(({ platform, ...output }) => {
    if (platform !== 'web' && output.out === common) {
      removeRetiredGeneratedOutput(output.outPath, mode);
      return [];
    }
    return [output];
  })];
}

function syncBundledVoiceUiPackageDependencies(params: Readonly<{
  rootDir: string;
  mode: Mode;
  sources: readonly BundledFirstPartyVoiceProjectionSource[];
}>): void {
  const expectedVersions = new Map(params.sources.map((source) => [source.packageName, source.packageVersion] as const));
  const reservedPackageNames = new Set(
    BUNDLED_FIRST_PARTY_VOICE_PACKAGE_IDS.map((packageId) => `@happier-dev/plugins-${packageId}`),
  );

  const packageJsonPath = resolve(params.rootDir, 'apps', 'ui', 'package.json');
  if (!existsSync(packageJsonPath)) return;
  const packageJson = readJson(packageJsonPath) as Record<string, unknown>;
  const currentDependencies = isRecord(packageJson.dependencies)
    ? packageJson.dependencies as Record<string, unknown>
    : {};
  const nextDependencies: Record<string, unknown> = {};
  for (const [name, version] of Object.entries(currentDependencies)) {
    if (!reservedPackageNames.has(name)) nextDependencies[name] = version;
  }
  for (const source of params.sources) {
    nextDependencies[source.packageName] = source.packageVersion;
  }

  const currentVoiceDependencies = Object.fromEntries(
    Object.entries(currentDependencies)
      .filter(([name]) => reservedPackageNames.has(name))
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  const expectedVoiceDependencies = Object.fromEntries(
    [...expectedVersions.entries()].sort(([a], [b]) => a.localeCompare(b)),
  );
  if (params.mode === 'check') {
    if (JSON.stringify(currentVoiceDependencies) !== JSON.stringify(expectedVoiceDependencies)) {
      throw new Error('apps/ui voice plugin dependencies are out of sync');
    }
    return;
  }
  if (JSON.stringify(currentDependencies) === JSON.stringify(nextDependencies)) return;
  packageJson.dependencies = nextDependencies;
  writeFileAtomic(packageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`);
}

export async function publishBundledPluginSemanticProjection(
  options: GeneratorOptions,
  dependencies: Readonly<{ protocol: BundledPluginManifestParser }>,
  publicationLease: ProjectionPublicationLease | undefined,
  additionalOutputs: readonly Readonly<{ outPath: string; out: string }>[] = [],
  publicationFailures: readonly BundledPluginPackageFailure[] = [],
  sourceResult?: Readonly<{
    pluginPackages: readonly BundledPluginPackage[];
    failures: readonly BundledPluginPackageFailure[];
  }>,
): Promise<readonly BundledPluginPackageFailure[]> {
  const bundledPluginPackageNames = readBundledPluginPackageNames(options.rootDir, {
    requireManifestSource: options.mode !== 'write',
  });
  const serialized = sourceResult
    ?? await readSerializedBundledPluginPackages(options.rootDir, bundledPluginPackageNames, dependencies);
  // Invalid declarations cannot supply complete membership. Optional runtime
  // preparation failures remain separate from this semantic input validation.
  if (serialized.failures.length > 0) throwBundledPluginPackageFailures(serialized.failures);
  const failures = mergeBundledPluginFailures(publicationFailures, serialized.failures);
  assertNoBundledPluginPublicationFailures(failures, options.mode);
  const pluginPackages = serialized.pluginPackages;
  const selectedPackageNames = options.mode === 'write' && options.workspaceNames.length > 0
    ? new Set(resolveSelectedBundledPluginPackageNames(bundledPluginPackageNames, options.workspaceNames))
    : undefined;
  const affectedPluginIds = selectedPackageNames ? new Set([
    ...pluginPackages.filter(entry => selectedPackageNames.has(entry.packageName)).map(entry => entry.pluginId),
    ...[...selectedPackageNames].flatMap(packageName => {
      const manifestPath = resolve(options.rootDir, 'apps/cli', bundledPluginManifestAssetRelativePath(pluginPackageNameToPackageId(packageName)));
      return existsSync(manifestPath) ? [(readIndexedBundledDeclarationManifest(manifestPath) as BundledPluginManifestJson).id] : [];
    }),
  ]) : undefined;
  await assertBundledPluginCatalog(pluginPackages, affectedPluginIds);
  const cliOutPath = resolve(
    options.rootDir,
    'apps/cli/src/plugins/projection/registry/sources/generatedBundledPlugins.ts',
  );
  // Scoped and aggregate publication retain executable identity bindings.
  // Validate them against the newly admitted declarations before replacing outputs.
  if (!options.targetOwnedOnly && existsSync(cliOutPath)) {
    renderRetainedCliBundledPluginImplementationEntriesTs(cliOutPath, new Set(), pluginPackages);
  }
  const cliManifestOutPath = resolve(
    options.rootDir,
    'apps/cli/src/plugins/projection/registry/sources/generatedBundledPluginManifests.ts',
  );
  const { renderCliBundledPluginManifestEntriesTs, renderCliBundledActionCliHelpAssets } =
    await import('./bundledPlugins/registry.ts');
  const { renderCliBundledPluginManifestAssets, renderHomeBundledPluginCollectionDeclarations } = await import('./bundledPlugins/manifestAssets.ts');
  const cliManifestOut = renderCliBundledPluginManifestEntriesTs({ pluginPackages });
  // Retained peers keep their published bytes. Re-admitting them here would
  // make a scoped publication depend on unrelated peers' current schema validity.
  const manifestAssetPackages = selectedPackageNames
    ? pluginPackages.filter(entry => selectedPackageNames.has(entry.packageName)) : pluginPackages;
  const cliManifestAssetOutputs = [...renderCliBundledPluginManifestAssets({ pluginPackages: manifestAssetPackages, publishedManifestBaseline: options.publishedManifestBaseline }), ...renderCliBundledActionCliHelpAssets({ pluginPackages })].map((asset) => ({
    outPath: resolve(options.rootDir, 'apps/cli', asset.relativePath), out: asset.out,
  }));
  // Serialized declaration facts suffice for executable roots; never inspect
  // failed authored leaves or retain an old activation import in scoped publication.
  const runtimeFailures = resolveBundledPluginPublicationFailures(options.rootDir, failures,
    options.aggregateOnly
      ? failures.map((failure) => failure.packageName)
      : options.workspaceNames.length > 0
        ? resolveSelectedBundledPluginPackageNames(bundledPluginPackageNames, options.workspaceNames)
        : undefined,
  );
  const { homeCollectionDeclarationsOutPath, uiOutPath, uiVoiceEntriesOutPath } = resolveGeneratorHostProjectionOutPaths(options.rootDir);
  const homeCollectionDeclarationsOutput = {
    outPath: homeCollectionDeclarationsOutPath,
    out: renderHomeBundledPluginCollectionDeclarations(pluginPackages.map(entry => entry.manifest)),
  };
  const retainedVoice = !options.targetOwnedOnly && existsSync(uiVoiceEntriesOutPath)
    ? readPublishedBundledVoicePresentations(readFileSync(uiVoiceEntriesOutPath, 'utf8'), uiVoiceEntriesOutPath)
    : undefined;
  // Full publication admits new UI providers together with their presentation.
  // Scoped and aggregate writes can refresh the already-published providers.
  const voicePackages = options.targetOwnedOnly ? [] : pluginPackages.map(entry => {
    if (!isBundledFirstPartyVoicePackageId(entry.pluginPackageId)) return entry;
    const { contributes } = entry.manifest;
    const voiceProviders = contributes.voiceProviders.filter(provider => retainedVoice?.providerIds.has(
      buildQualifiedPluginContributionKey({ pluginId: entry.pluginId, localId: provider.id }),
    ));
    return { ...entry, manifest: { ...entry.manifest, contributes: { ...contributes, voiceProviders } } };
  });
  const voiceProjection = options.targetOwnedOnly ? { sources: [] } : await collectBundledFirstPartyVoiceProjectionSources(
    options.rootDir,
    voicePackages.filter((entry) => !runtimeFailures.some((failure) => failure.packageName === entry.packageName)),
    false,
    new Set(),
    selectedPackageNames,
  );
  const voiceRuntimeOutputs = options.targetOwnedOnly ? [] : renderBundledVoiceRuntimeProjectionOutputs(
    options.rootDir, voiceProjection.sources, runtimeFailures, options.mode,
  );
  const uiTranslationOutputs = options.targetOwnedOnly ? [] : renderBundledPluginTranslationOutputs(pluginPackages, options.rootDir);
  const uiDeclarationOutputs = [];
  if (!options.targetOwnedOnly && existsSync(uiOutPath)) {
    uiDeclarationOutputs.push({ outPath: uiOutPath, out: renderRetainedUiBundledPluginEntriesTs(
      readFileSync(uiOutPath, 'utf8'), pluginPackages, uiOutPath,
    ) });
  }
  if (retainedVoice) {
    // Runtime failures do not withdraw admitted semantic membership. Presentation
    // leaves and Protocol selection options remain the last published facts.
    const voiceDeclarations = voicePackages.flatMap(entry => isBundledFirstPartyVoicePackageId(entry.pluginPackageId)
      ? [{ manifest: entry.manifest, pluginPackageId: entry.pluginPackageId, presentations: [] }]
      : []);
    uiDeclarationOutputs.push({ outPath: uiVoiceEntriesOutPath, out: renderBundledVoiceEntriesTs(
      voiceDeclarations, retainedVoice.statement,
    ) });
  }

  if (options.mode === 'check') {
    assertGeneratedOutputMatches(cliManifestOutPath, cliManifestOut);
    assertGeneratedOutputMatches(homeCollectionDeclarationsOutput.outPath, homeCollectionDeclarationsOutput.out);
    for (const output of cliManifestAssetOutputs) assertGeneratedOutputMatches(output.outPath, output.out);
    for (const output of [...additionalOutputs, ...voiceRuntimeOutputs, ...uiDeclarationOutputs, ...uiTranslationOutputs]) {
      assertGeneratedOutputMatches(output.outPath, output.out);
    }
    return failures;
  }

  publishCoherentProjectionOutputs(options.rootDir, [
    ...(!options.targetOwnedOnly
      ? [{ outPath: cliManifestOutPath, out: cliManifestOut }, homeCollectionDeclarationsOutput, ...cliManifestAssetOutputs]
      : []),
    ...additionalOutputs,
    ...voiceRuntimeOutputs,
    ...uiDeclarationOutputs,
    ...uiTranslationOutputs,
  ], requireGeneratorPublicationLease(publicationLease));
  if (options.aggregateOnly) {
    // Serialized manifests cannot settle an unrelated authored-source failure.
    // Aggregate publication replaces only diagnostics actually evaluated here;
    // scoped/full source publication below owns recovery of successful packages.
    writeBundledPluginPublicationFailures(options.rootDir, failures, failures.map((failure) => failure.packageName));
  }
  return failures;
}

function collectGeneratedAgentIds(
  pluginAgentIds: readonly string[],
): readonly string[] {
  const sourceIdSet = new Set(pluginAgentIds);
  const out = STABLE_AGENT_ID_ORDER.filter((agentId) => sourceIdSet.has(agentId));
  const seen = new Set<string>(out);
  for (const agentId of pluginAgentIds) {
    if (!seen.has(agentId)) {
      seen.add(agentId);
      out.push(agentId);
    }
  }
  return out;
}

function collectProtocolAgentProviderIdsV1(generatedAgentIds: readonly string[]): readonly string[] {
  const generatedIds = new Set(generatedAgentIds);
  for (const agentId of PROTOCOL_AGENT_PROVIDER_IDS_V1) {
    if (!generatedIds.has(agentId)) {
      throw new Error(`Protocol AgentProviderIdV1 '${agentId}' is not present in generated agent provider ids`);
    }
  }
  return PROTOCOL_AGENT_PROVIDER_IDS_V1;
}

/**
 * The generated TypeScript files that are *compiler inputs* of workspaces this
 * publisher itself depends on.
 *
 * `packages/agents/src/generated/agentIds.ts` compiles into
 * `@happier-dev/agents/agent-ids`, which `packages/cli-common` imports for
 * `BUNDLED_AGENT_CONTRIBUTION_IDENTITIES`, and `plugin-sdk` depends on
 * `cli-common`. Both therefore compile in this publisher's FIRST preparation
 * phase, so these two files must be publishable before any workspace `dist`
 * exists — see `runCanonicalGeneratedCompilerInputs` in
 * `apps/cli/scripts/buildSharedDeps.mjs`, the single pre-build choke point that
 * invokes `--compiler-inputs`.
 */
function resolveGeneratedCompilerInputOutPaths(rootDir: string): Readonly<{
  agentIds: string;
  protocolAgentProviderIdsV1: string;
  protocolBundledAgentIdentitiesV1: string;
}> {
  return Object.freeze({
    agentIds: resolve(rootDir, 'packages/agents/src/generated/agentIds.ts'),
    protocolAgentProviderIdsV1: resolve(
      rootDir,
      'packages/protocol/src/generated/providers/agentProviderIdsV1.ts',
    ),
    protocolBundledAgentIdentitiesV1: resolve(
      rootDir,
      'packages/protocol/src/generated/agents/bundledAgentIdentitiesV1.ts',
    ),
  });
}

function renderGeneratedCompilerInputs(params: Readonly<{
  generatedAgentIds: readonly string[];
  contributionIdentities: Readonly<Record<string, Readonly<{ pluginId: string; localId: string }>>>;
}>): Readonly<{ agentIds: string; protocolAgentProviderIdsV1: string; protocolBundledAgentIdentitiesV1: string }> {
  return Object.freeze({
    agentIds: renderAgentIdsTs({
      agentIds: params.generatedAgentIds,
      contributionIdentities: params.contributionIdentities,
    }),
    protocolAgentProviderIdsV1: renderProtocolAgentProviderIdsV1Ts(
      collectProtocolAgentProviderIdsV1(params.generatedAgentIds),
    ),
    protocolBundledAgentIdentitiesV1: renderProtocolBundledAgentIdentitiesV1Ts({
      agentIds: params.generatedAgentIds,
      contributionIdentities: params.contributionIdentities,
    }),
  });
}

/**
 * Publishes only the generated compiler inputs.
 *
 * This carries the current source-derived Agent ids and contribution identity
 * map forward without consulting serialized manifests. The full run later
 * derives both from authored plugin sources and replaces these outputs. It
 * deliberately loads neither the plugin authoring runtime nor the esbuild
 * daemon-runtime stage, and imports no workspace whose `dist` these inputs
 * unblock.
 */
async function publishGeneratedCompilerInputs(
  options: GeneratorOptions,
  publicationLease: ProjectionPublicationLease | undefined,
): Promise<void> {
  const dependencies = await loadGeneratedCompilerInputDependencies();
  const out = renderGeneratedCompilerInputs({
    generatedAgentIds: collectGeneratedAgentIds(dependencies.agents.AGENT_IDS),
    contributionIdentities: dependencies.agents.BUNDLED_AGENT_CONTRIBUTION_IDENTITIES,
  });
  const outPaths = resolveGeneratedCompilerInputOutPaths(options.rootDir);
  const outputs = [
    { outPath: outPaths.agentIds, out: out.agentIds },
    { outPath: outPaths.protocolAgentProviderIdsV1, out: out.protocolAgentProviderIdsV1 },
    { outPath: outPaths.protocolBundledAgentIdentitiesV1, out: out.protocolBundledAgentIdentitiesV1 },
  ];
  if (options.mode === 'check') {
    for (const output of outputs) {
      assertGeneratedOutputMatches(output.outPath, output.out);
    }
    return;
  }
  publishCoherentProjectionOutputs(options.rootDir, outputs, requireGeneratorPublicationLease(publicationLease));
}

function collectReleasedFlatSessionMetadataRuntimeDescriptorReaderContributions(
  pluginPackages: readonly BundledPluginPackage[],
): readonly ReleasedFlatSessionMetadataRuntimeDescriptorReaderProjectionDescriptor[] {
  return pluginPackages
    .flatMap((entry): ReleasedFlatSessionMetadataRuntimeDescriptorReaderProjectionDescriptor[] => {
      const contribution = entry.releasedFlatSessionMetadataRuntimeDescriptorReader;
      if (!contribution) return [];
      if (contribution.kind === 'providerRuntimeDescriptorReader') {
        return [{
          ...contribution,
          ...(contribution.source === undefined
            ? {}
            : { source: `${entry.packageName}/${normalizePluginRuntimeProjectionSource(contribution.source)}` }),
        }];
      }
      return [contribution];
    })
    .sort((a, b) => a.agentId.localeCompare(b.agentId));
}

function compareStableProviderIdOrder(a: string, b: string): number {
  const ai = STABLE_AGENT_ID_ORDER.indexOf(a as (typeof STABLE_AGENT_ID_ORDER)[number]);
  const bi = STABLE_AGENT_ID_ORDER.indexOf(b as (typeof STABLE_AGENT_ID_ORDER)[number]);
  if (ai !== -1 || bi !== -1) {
    return (ai === -1 ? Number.MAX_SAFE_INTEGER : ai) - (bi === -1 ? Number.MAX_SAFE_INTEGER : bi);
  }
  return a.localeCompare(b);
}

function readExternalSessionWhenDescriptor(value: unknown, path: string): Readonly<{ field: string; equals: string }> {
  const record = readRequiredRecord(value, path);
  return {
    field: readRequiredString(record, 'field', path),
    equals: readRequiredString(record, 'equals', path),
  };
}

function readExternalSessionSchemaFieldDescriptor(value: unknown, path: string): ExternalSessionSchemaFieldDescriptor {
  const record = readRequiredRecord(value, path);
  const kind = readRequiredString(record, 'kind', path);
  const base = {
    name: readRequiredString(record, 'name', path),
    optional: readOptionalBoolean(record, 'optional', path),
    nullish: readOptionalBoolean(record, 'nullish', path),
    min: readOptionalNumber(record, 'min', path),
    max: readOptionalNumber(record, 'max', path),
  };
  if (kind === 'literal') {
    return {
      ...base,
      kind,
      value: readRequiredString(record, 'value', path),
    };
  }
  if (kind === 'enum') {
    return {
      ...base,
      kind,
      values: readStringArray(record, 'values', path),
    };
  }
  if (kind === 'string' || kind === 'unknown') {
    return { ...base, kind };
  }
  throw new Error(`Invalid external-session source declaration at ${path}.kind: expected literal, string, enum, or unknown`);
}

function readExternalSessionSchemaRefinementDescriptor(value: unknown, path: string): ExternalSessionSchemaRefinementDescriptor {
  const record = readRequiredRecord(value, path);
  const kind = readRequiredString(record, 'kind', path);
  if (kind === 'requiresWhenEquals') {
    return {
      kind,
      field: readRequiredString(record, 'field', path),
      when: readExternalSessionWhenDescriptor(record.when, `${path}.when`),
    };
  }
  if (kind === 'forbidsWhenEquals') {
    return {
      kind,
      fields: readStringArray(record, 'fields', path),
      when: readExternalSessionWhenDescriptor(record.when, `${path}.when`),
    };
  }
  throw new Error(`Invalid external-session source declaration at ${path}.kind: expected requiresWhenEquals or forbidsWhenEquals`);
}

function readExternalSessionKeySegmentDescriptor(value: unknown, path: string): ExternalSessionKeySegmentDescriptor {
  const record = readRequiredRecord(value, path);
  const kind = readRequiredString(record, 'kind', path);
  if (kind === 'literal') {
    return { kind, value: readRequiredString(record, 'value', path) };
  }
  if (kind === 'field') {
    return { kind, field: readRequiredString(record, 'field', path) };
  }
  if (kind === 'homeMode') {
    return { kind, field: readRequiredString(record, 'field', path) };
  }
  if (kind === 'conditionalField') {
    return {
      kind,
      field: readRequiredString(record, 'field', path),
      when: readExternalSessionWhenDescriptor(record.when, `${path}.when`),
    };
  }
  if (kind === 'connectedServiceScope') {
    return {
      kind,
      groupField: readRequiredString(record, 'groupField', path),
      profileField: readRequiredString(record, 'profileField', path),
      when: readExternalSessionWhenDescriptor(record.when, `${path}.when`),
    };
  }
  throw new Error(
    `Invalid external-session source declaration at ${path}.kind: expected literal, field, homeMode, conditionalField, or connectedServiceScope`,
  );
}

export function readExternalSessionSourceDeclaration(
  value: JsonValue,
  path: string,
  agentId: string,
  protocol: ExternalSessionProjectionSchemas,
): ExternalSessionSourceDeclaration {
  const record = readRequiredRecord(value, path);
  if (Object.prototype.hasOwnProperty.call(record, 'agentId') || Object.prototype.hasOwnProperty.call(record, 'providerId')) {
    throw new Error(
      `Invalid external-session source declaration at ${path}.agentId: agentId is derived from manifest.contributes.agents[].id`,
    );
  }
  const schema = readRequiredRecord(record.schema, `${path}.schema`);
  if (Object.prototype.hasOwnProperty.call(schema, 'passthrough')) {
    throw new Error(
      `Invalid external-session source declaration at ${path}.schema.passthrough: no longer supported`,
    );
  }
  const fields = schema.fields;
  if (!Array.isArray(fields) || fields.length === 0) {
    throw new Error(`Invalid external-session source declaration at ${path}.schema.fields: expected non-empty array`);
  }
  const refinements = schema.refinements;
  const key = readRequiredRecord(record.key, `${path}.key`);
  const segments = key.segments;
  if (!Array.isArray(segments) || segments.length === 0) {
    throw new Error(`Invalid external-session source declaration at ${path}.key.segments: expected non-empty array`);
  }
  const instances = record.instances;
  if (instances !== undefined && (!Array.isArray(instances) || instances.length === 0)) {
    throw new Error(`Invalid external-session source declaration at ${path}.instances: expected non-empty array`);
  }
  const transcriptPaging = protocol.PluginBackendExternalSessionSourceDeclarationV1Schema.shape.transcriptPaging.safeParse(record.transcriptPaging);
  if (!transcriptPaging.success) {
    throw new Error(`Invalid external-session source declaration at ${path}.transcriptPaging`, { cause: transcriptPaging.error });
  }
  return {
    agentId,
    sourceKind: readRequiredString(record, 'sourceKind', path),
    ...(transcriptPaging.data === undefined ? {} : { transcriptPaging: transcriptPaging.data }),
    schema: {
      fields: fields.map((field, index) => readExternalSessionSchemaFieldDescriptor(field, `${path}.schema.fields[${String(index)}]`)),
      ...(refinements === undefined
        ? {}
        : {
          refinements: Array.isArray(refinements)
            ? refinements.map((refinement, index) => readExternalSessionSchemaRefinementDescriptor(
              refinement,
              `${path}.schema.refinements[${String(index)}]`,
            ))
            : (() => {
              throw new Error(`Invalid external-session source declaration at ${path}.schema.refinements: expected array`);
            })(),
        }),
    },
    key: {
      segments: segments.map((segment, index) => readExternalSessionKeySegmentDescriptor(segment, `${path}.key.segments[${String(index)}]`)),
    },
    ...(instances === undefined
      ? {}
      : {
        instances: instances.map((instance, index) => {
          const parsed = protocol.PluginBackendExternalSessionSourceInstanceV1Schema.safeParse(instance);
          if (!parsed.success) {
            throw new Error(`Invalid external-session source instance at ${path}.instances[${String(index)}]`, { cause: parsed.error });
          }
          return parsed.data;
        }),
      }),
  };
}

async function collectProtocolExternalSessionSourceContributions(
  pluginPackages: readonly BundledPluginPackage[],
  protocol: ExternalSessionProjectionSchemas,
): Promise<readonly ProtocolExternalSessionSourceProjectionDescriptor[]> {
  const out: ProtocolExternalSessionSourceProjectionDescriptor[] = [];
  for (const entry of pluginPackages) {
    const backendContributions = readManifestContributionArray(entry.manifest, 'agents');
    for (const backendContribution of backendContributions) {
      const providerId = readRequiredContributionId(
        backendContribution,
        'agents',
        entry.pluginPackageId,
      );
      // A bundled package may use a manifest-safe local id that differs only
      // in casing from the canonical host Agent id (currently Oh My Pi). The
      // protocol source union is consumed by host runtime contracts, so its
      // discriminator owner must be the canonical Agent definition id.
      const canonicalAgentId = entry.agentId ?? providerId;
      const surfaces = readJsonObjectProperty(backendContribution, 'surfaces');
      const externalSession = readJsonObjectProperty(surfaces, 'externalSession');
      const sources = externalSession === null ? [] : externalSession.sources;
      if (sources === undefined) continue;
      if (!Array.isArray(sources)) {
        throw new Error(
          `Invalid external-session source declaration in ${entry.pluginPackageId}.${providerId}.surfaces.externalSession.sources: expected array`,
        );
      }
      for (const [index, rawDeclaration] of sources.entries()) {
        const declaration = readExternalSessionSourceDeclaration(
          rawDeclaration,
          `${entry.pluginPackageId}.${providerId}.surfaces.externalSession.sources[${String(index)}]`,
          canonicalAgentId,
          protocol,
        );
        out.push({
          agentId: canonicalAgentId,
          declaration,
        });
      }
    }
  }
  out.sort((a, b) => {
    const agentOrder = compareStableProviderIdOrder(a.agentId, b.agentId);
    if (agentOrder !== 0) return agentOrder;
    return a.declaration.sourceKind.localeCompare(b.declaration.sourceKind);
  });
  return out;
}

export function renderRetainedCliBundledPluginImplementationEntriesTs(
  entriesOutPath: string,
  excludedPluginIds: ReadonlySet<string> = new Set(),
  pluginPackages?: readonly BundledPluginPackage[],
): string {
  const source = readFileSync(entriesOutPath, 'utf8');
  const registrations = [...source.matchAll(
    /identity:\s*(?:createPluginContributionIdentity\(\s*|Object\.freeze\(\s*)?\{\s*pluginId:\s*("(?:\\.|[^"\\])*")\s*,\s*localId:\s*("(?:\\.|[^"\\])*")\s*,?\s*\}\s*\)?\s*,\s*implementationOwnerId:\s*("(?:\\.|[^"\\])*")\s*,\s*registrationFamily:\s*(['"])([^'"]+)\4\s*,/gms,
  )].map((match): BundledFirstPartyAgentRegistrationIdentity => ({
    pluginId: JSON.parse(match[1]!),
    localId: JSON.parse(match[2]!),
    implementationOwnerId: JSON.parse(match[3]!),
    registrationFamily: match[5]!,
  })).filter((registration) => !excludedPluginIds.has(registration.pluginId));
  if (registrations.length === 0) {
    throw new Error(
      `Invalid generated bundled plugin registry at ${entriesOutPath}: missing Agent registration bindings`,
    );
  }
  if (pluginPackages) {
    const manifestAgentIdentities = new Set(pluginPackages.flatMap((pluginPackage) =>
      readManifestContributionArray(pluginPackage.manifest, 'agents').map((agent) =>
        JSON.stringify([pluginPackage.pluginId, readRequiredContributionId(agent, 'agents', pluginPackage.pluginPackageId)]),
      ),
    ));
    for (const registration of registrations) {
      if (registration.registrationFamily === 'agents'
        && !manifestAgentIdentities.has(JSON.stringify([registration.pluginId, registration.localId]))) {
        throw new Error(
          `Missing bundled manifest for agent '${registration.implementationOwnerId}' `
          + `(registration '${registration.pluginId}/${registration.localId}')`,
        );
      }
    }
  }
  return renderCliBundledAgentRegistrationBindingsTs(registrations);
}

function normalizePluginRuntimeProjectionSource(source: string): string {
  const normalized = source.replaceAll('\\', '/').trim();
  if (normalized === '.') {
    throw new Error(
      `Invalid plugin runtime projection source '${source}': first-party runtime contributions must use a narrow ./agent/contributions/runtime entrypoint`,
    );
  }
  if (!normalized.startsWith('./')) {
    throw new Error(`Invalid plugin runtime projection source '${source}': expected ./-relative path`);
  }
  const withoutPrefix = normalized.slice(2);
  if (
    withoutPrefix.length === 0
    || withoutPrefix.startsWith('/')
    || withoutPrefix.startsWith('../')
    || withoutPrefix.includes('/../')
    || withoutPrefix.endsWith('/..')
  ) {
    throw new Error(`Invalid plugin runtime projection source '${source}': path escapes src`);
  }
  return withoutPrefix.replace(/\.(?:tsx?|jsx?)$/, '');
}

function resolvePluginRuntimeProjectionSourceFile(repoRoot: string, pluginPackageId: string, source: string): string {
  const normalized = normalizePluginRuntimeProjectionSource(source);
  const basePath = normalized === '.'
    ? resolve(repoRoot, 'packages/plugins', pluginPackageId, 'src/index')
    : resolve(repoRoot, 'packages/plugins', pluginPackageId, 'src', normalized);
  const candidates = [
    basePath,
    `${basePath}.ts`,
    `${basePath}.tsx`,
  ];
  const match = candidates.find((candidate) => existsSync(candidate));
  if (!match) {
    throw new Error(`Missing plugin runtime projection source for ${pluginPackageId}: ${source}`);
  }
  return match;
}

/**
 * Reads the one declaration that decides whether an Agent offers the MCP
 * settings screen's detected-config scan: a manifest
 * `contributes.mcp.discoverySources` entry this Agent owns.
 *
 * Ownership is the declaration's `metadata.agentId`, exactly as the daemon's
 * detection resolves it (see
 * `apps/cli/src/mcp/providerDetection/detectProviderMcpServers.ts`), never the
 * contribution's plugin-chosen local id. Deriving from the same fact the scan
 * runs on is what keeps the screen from offering a scan the daemon has no
 * source for, or hiding one it does.
 */
function collectAgentUiBehaviorDescriptorSources(pluginPackages: readonly BundledPluginPackage[]): readonly AgentUiBehaviorDescriptorSource[] {
  return pluginPackages.flatMap((pluginPackage): AgentUiBehaviorDescriptorSource[] => {
    const behavior = pluginPackage.agentUiDescriptor?.behavior;
    const components = pluginPackage.agentUiDescriptor?.components;
    const message = pluginPackage.agentUiDescriptor?.message;
    const agentId = pluginPackage.agentUiDescriptor?.agentId;
    const projection: JsonObject = {
      ...(hasDescriptorFields(behavior) ? behavior : {}),
      ...(hasDescriptorFields(message) ? { message } : {}),
      ...(hasDescriptorFields(components) ? { components } : {}),
    };
    if (
      !hasDescriptorFields(projection)
      && !pluginPackage.agentPredecessorMessageMetaWriter
    ) {
      return [];
    }
    if (!agentId) return [];
    return [{
      agentId,
      descriptor: projection,
      ...(pluginPackage.agentPredecessorMessageMetaWriter
        ? { predecessorMessageMetaWriter: pluginPackage.agentPredecessorMessageMetaWriter }
        : {}),
    }];
  });
}

function collectAgentSessionBehaviorSources(
  pluginPackages: readonly BundledPluginPackage[],
): readonly AgentSessionBehaviorSource[] {
  return pluginPackages.flatMap((pluginPackage): AgentSessionBehaviorSource[] => {
    const projection = pluginPackage.agentUiDescriptor?.session;
    if (!hasDescriptorFields(projection) || !pluginPackage.agentUiDescriptor?.agentId) return [];
    return [{
      agentId: pluginPackage.agentUiDescriptor.agentId,
      descriptor: projection,
    }];
  });
}

function collectVisibleMessageResolverSources(
  pluginPackages: readonly BundledPluginPackage[],
): readonly SessionSubagentVisibleMessageResolverSource[] {
  return pluginPackages.flatMap((pluginPackage): SessionSubagentVisibleMessageResolverSource[] => {
    const projection = pluginPackage.agentUiDescriptor
      ? buildVisibleMessageDescriptor(pluginPackage.agentUiDescriptor)
      : undefined;
    if (!projection || !pluginPackage.agentUiDescriptor?.agentId) return [];
    return [{
      agentId: pluginPackage.agentUiDescriptor.agentId,
      descriptor: projection,
    }];
  });
}

type BundledTranslationPackage = Readonly<{
  pluginPackageId: string;
  manifest: Readonly<{ id?: unknown; contributes?: unknown }>;
}>;

function readBundledPluginUiTranslationMessages(
  pluginPackage: BundledTranslationPackage,
  translation: Record<string, unknown>,
  rootDir: string,
): Record<string, unknown> {
  // I18NRES step 4 removes inline reads together with the final inline producer.
  if (isRecord(translation.messages)) return translation.messages;
  const contributes = isRecord(pluginPackage.manifest.contributes) ? pluginPackage.manifest.contributes : {};
  const resources = Array.isArray(contributes.resources) ? contributes.resources : [];
  const resource = resources.find(entry => isRecord(entry) && entry.id === translation.resourceId);
  if (typeof translation.resourceId !== 'string' || !isRecord(resource)
    || resource.kind !== 'asset' || resource.contentType !== 'application/json' || typeof resource.path !== 'string') {
    throw new Error(`Invalid bundled UI translation Resource in ${pluginPackage.pluginPackageId}`);
  }
  // References and package confinement were admitted by the canonical manifest
  // owner. This build-time bridge keeps the old generated consumers working
  // until step 4 migrates them; runtime locale selection stays in UI i18n.
  const messages: unknown = JSON.parse(readFileSync(resolve(
    rootDir, 'packages/plugins', pluginPackage.pluginPackageId, resource.path,
  ), 'utf8'));
  if (!isRecord(messages)) throw new Error(`Invalid bundled UI translation JSON in ${pluginPackage.pluginPackageId}`);
  return messages;
}

export function collectBundledPluginUiTranslationsWithPluginKeyRanges(
  pluginPackages: readonly BundledTranslationPackage[],
  rootDir = CANONICAL_GENERATOR_REPO_ROOT,
): Readonly<{
  translations: JsonObject;
  keyRangesByLocale: Readonly<Record<string, Readonly<Record<string, readonly (readonly [number, number])[]>>>>;
}> {
  const messagesByLocale = new Map<string, Map<string, { owner: string; value: string }>>();
  const keysByLocaleAndPluginId = new Map<string, Map<string, Set<string>>>();
  // Bundled packages may each embed the same shared UI source. The aggregate
  // owns one locale/key table, so identical source text is one contribution;
  // only divergent values are an ambiguous contract failure. Sort only to make
  // that diagnostic independent of package discovery order, never to select a
  // winner.
  for (const pluginPackage of [...pluginPackages].sort((left, right) => (
    left.pluginPackageId.localeCompare(right.pluginPackageId)
  ))) {
    const pluginId = typeof pluginPackage.manifest.id === 'string' && pluginPackage.manifest.id.trim().length > 0
      ? pluginPackage.manifest.id.trim()
      : pluginPackage.pluginPackageId;
    const contributes = isRecord(pluginPackage.manifest.contributes)
      ? pluginPackage.manifest.contributes
      : {};
    const ui = isRecord(contributes.ui) ? contributes.ui : {};
    const translations = Array.isArray(ui.translations) ? ui.translations : [];
    for (const translation of translations) {
      if (!isRecord(translation) || typeof translation.locale !== 'string') {
        throw new Error(`Invalid bundled UI translation contribution in ${pluginPackage.pluginPackageId}`);
      }
      const messages = readBundledPluginUiTranslationMessages(pluginPackage, translation, rootDir);
      const localeMessages = messagesByLocale.get(translation.locale) ?? new Map();
      messagesByLocale.set(translation.locale, localeMessages);
      const localePluginKeys = keysByLocaleAndPluginId.get(translation.locale) ?? new Map();
      keysByLocaleAndPluginId.set(translation.locale, localePluginKeys);
      const pluginKeys = localePluginKeys.get(pluginId) ?? new Set<string>();
      localePluginKeys.set(pluginId, pluginKeys);
      for (const [key, value] of Object.entries(messages)) {
        if (typeof value !== 'string') {
          throw new Error(`Invalid bundled UI translation '${key}' in ${pluginPackage.pluginPackageId}`);
        }
        pluginKeys.add(key);
        const existing = localeMessages.get(key);
        if (existing) {
          if (existing.value !== value) {
            throw new Error(
              `Conflicting bundled UI translation '${translation.locale}:${key}' from ${existing.owner} and ${pluginPackage.pluginPackageId}`,
            );
          }
          continue;
        }
        localeMessages.set(key, { owner: pluginPackage.pluginPackageId, value });
      }
    }
  }

  const translationsEntries: [string, Record<string, string>][] = [];
  const keyRangesByLocaleEntries: [string, Record<string, readonly (readonly [number, number])[]>][] = [];
  for (const [locale, messages] of [...messagesByLocale.entries()].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))) {
    // Match canonicalizeJsonValue's exact UTF-16 code-unit sort order so Object.keys(flatBundle)
    // matches Object.keys(BUNDLED_PLUGIN_TRANSLATIONS) emitted by renderJsonLiteral by construction.
    const flatBundle = Object.fromEntries(
      [...messages.entries()]
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, entry]) => [key, entry.value]),
    );
    translationsEntries.push([locale, flatBundle]);
    const keyIndex = new Map(Object.keys(flatBundle).map((key, index) => [key, index]));
    const localePluginKeys = keysByLocaleAndPluginId.get(locale) ?? new Map();
    const rangesByPluginId = Object.fromEntries(
      [...localePluginKeys.entries()]
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([pluginId, keys]) => {
          const indices = [...keys]
            .map(key => keyIndex.get(key))
            .filter((index): index is number => index !== undefined)
            .sort((left, right) => left - right);
          const ranges: [number, number][] = [];
          for (const index of indices) {
            const last = ranges[ranges.length - 1];
            if (last && last[1] + 1 === index) last[1] = index;
            else ranges.push([index, index]);
          }
          return [pluginId, ranges];
        }),
    );
    keyRangesByLocaleEntries.push([locale, rangesByPluginId]);
  }

  return {
    translations: Object.fromEntries(translationsEntries) as JsonObject,
    keyRangesByLocale: Object.fromEntries(keyRangesByLocaleEntries),
  };
}

export function collectBundledPluginUiTranslations(
  pluginPackages: readonly BundledTranslationPackage[],
  rootDir = CANONICAL_GENERATOR_REPO_ROOT,
): JsonObject {
  return collectBundledPluginUiTranslationsWithPluginKeyRanges(pluginPackages, rootDir).translations;
}

function renderBundledPluginTranslationOutputs(
  pluginPackages: readonly BundledTranslationPackage[],
  rootDir: string,
): readonly CoherentProjectionOutput[] {
  const { translations, keyRangesByLocale } = collectBundledPluginUiTranslationsWithPluginKeyRanges(pluginPackages, rootDir);
  const { uiTranslationKeysOutPath } = resolveGeneratorHostProjectionOutPaths(rootDir);
  const localeDir = resolveBundledPluginTranslationLocaleDirectory(rootDir);
  const locales = new Set(Object.keys(translations));
  // Existing locale modules are imported by UI even when their last contribution is removed.
  for (const name of existsSync(localeDir) ? readdirSync(localeDir) : []) {
    const locale = /^([a-zA-Z0-9-]+)\.generated\.ts$/u.exec(name)?.[1];
    if (locale) locales.add(locale);
  }
  return [
    ...[...locales].sort().map(locale => ({
      outPath: join(localeDir, locale + '.generated.ts'),
      out: renderBundledPluginTranslationsTs(translations, locale, keyRangesByLocale[locale]),
    })),
    { outPath: uiTranslationKeysOutPath, out: renderBundledPluginTranslationKeysTs(translations) },
  ];
}

function assertDescriptorConnectedServiceLabelTranslations(
  pluginPackages: readonly BundledPluginPackage[],
  rootDir: string,
): void {
  for (const pluginPackage of pluginPackages) {
    const descriptor = pluginPackage.agentUiDescriptor;
    if (!descriptor) continue;

    const labelKey = descriptor.display.connectedService.labelKey;
    if (labelKey === descriptor.display.nameKey) continue;

    const contributes = isRecord(pluginPackage.manifest.contributes)
      ? pluginPackage.manifest.contributes
      : {};
    const ui = isRecord(contributes.ui) ? contributes.ui : {};
    const translations = Array.isArray(ui.translations) ? ui.translations : [];
    const ownsEnglishLabel = translations.some((translation) => (
      isRecord(translation)
      && translation.locale === 'en'
      && typeof readBundledPluginUiTranslationMessages(pluginPackage, translation, rootDir)[labelKey] === 'string'
    ));
    if (!ownsEnglishLabel) {
      throw new Error(
        `Invalid agent UI descriptor for ${descriptor.agentId}: display.connectedService.labelKey '${labelKey}' must equal display.nameKey or be declared by the same plugin in contributes.ui.translations locale 'en'`,
      );
    }
  }
}


class BundledManifestDriftError extends Error {
  override readonly name = 'BundledManifestDriftError';
}

async function generateDaemonProjections(
  options: GeneratorOptions,
  dependencies: BundledPluginManifestDependencies,
): Promise<readonly BundledPluginPackageFailure[]> {
  const scopedCheck = options.workspaceNames.length > 0;
  const bundled = readBundledPluginPackageNames(options.rootDir,
    { requireManifestSource: !options.daemonOutputRoot && !scopedCheck });
  const selected = scopedCheck
    ? bundled.filter(name => options.workspaceNames.includes(name.replace(/^@happier-dev\//u, '')))
    : bundled;
  const { sourcePluginPackages: pluginPackages, failures } = await collectBundledPluginSourcePackages({
    repoRoot: options.rootDir,
    bundledPluginPackageNames: selected,
    mode: options.mode,
    dependencies,
    synchronizeSerializedManifest: false,
    daemonProjectionsOnly: true,
    reuseAuthorRuntimeGraph: scopedCheck,
  });
  const { renderCliBundledPluginManifestAssets } = await import('./bundledPlugins/manifestAssets.ts');
  if (!options.daemonOutputRoot) assertNoBundledPluginPublicationFailures(failures, options.mode);
  if (scopedCheck) {
    const drift: string[] = [];
    for (const asset of renderCliBundledPluginManifestAssets({ pluginPackages, publishedManifestBaseline: options.publishedManifestBaseline })) {
      const file = resolve(options.rootDir, 'apps/cli', asset.relativePath);
      try {
        assertGeneratedOutputMatches(file, asset.out);
      } catch (error) {
        if (!(error instanceof Error) || (!error.message.startsWith(`generated output differs: ${file} at byte `)
          && error.message !== `missing generated output: ${file}`)) throw error;
        const digest = createHash('sha256').update(asset.out).digest('hex');
        drift.push(`generated manifest is stale: apps/cli/${asset.relativePath} ${digest}`);
      }
    }
    if (drift.length) throw new BundledManifestDriftError(drift.join('\n- '));
    return failures;
  }
  // These are precisely readCliSourceEntries' generated inputs. Normalization
  // above still evaluates real Agent registration to derive runner locators;
  // UI/Voice/locale and Agent catalog projections belong to the full gate.
  const { renderCliBundledPluginManifestEntriesTs, renderCliBundledActionCliHelpAssets } =
    await import('./bundledPlugins/registry.ts');
  const outputRoot = options.daemonOutputRoot ? resolve(options.daemonOutputRoot) : options.rootDir;
  const { cliManifestOutPath } = resolveGeneratorHostProjectionOutPaths(outputRoot);
  const emit = options.daemonOutputRoot ? writeFileAtomic : assertGeneratedOutputMatches;
  emit(cliManifestOutPath, renderCliBundledPluginManifestEntriesTs({ pluginPackages }));
  for (const asset of [...renderCliBundledPluginManifestAssets({ pluginPackages, publishedManifestBaseline: options.publishedManifestBaseline }), ...renderCliBundledActionCliHelpAssets({ pluginPackages })]) {
    emit(resolve(outputRoot, 'apps/cli', asset.relativePath), asset.out);
  }
  if (options.daemonOutputRoot) {
    // A private source tree has no package-artifact publication, yet its Plugin
    // UI compiler reads each package's serialized manifest. Emit them from these
    // same evaluated manifests; the tree's owner places them.
    const { serializeCanonicalPluginManifest } = await loadPluginManifestSerializerModule();
    for (const entry of pluginPackages) {
      writeFileAtomic(resolve(outputRoot, 'packages/plugins', entry.pluginPackageId, BUNDLED_PLUGIN_MANIFEST_ARTIFACT_PATH),
        serializeCanonicalPluginManifest(entry.manifest));
    }
    writeBundledPluginPublicationFailures(outputRoot, failures);
  }
  return failures;
}

async function generateBundledPluginEntries(
  options: GeneratorOptions,
  dependencies: GeneratorWorkspaceDependencies | Promise<GeneratorWorkspaceDependencies>,
  publicationLease: ProjectionPublicationLease | undefined,
  inheritedFailures: readonly BundledPluginPackageFailure[] = [],
): Promise<readonly BundledPluginPackageFailure[]> {
  if (options.daemonProjectionsOnly) return await generateDaemonProjections(options, await dependencies);
  if (options.aggregateOnly) {
    return await publishBundledPluginSemanticProjection(options, await dependencies, publicationLease, [], inheritedFailures);
  }

  if (options.workspaceNames.length > 0) {
    const timing = createBundledPluginTimingReporter();
    const bundledPluginPackageNames = readBundledPluginPackageNames(options.rootDir, { requireManifestSource: options.mode !== 'write' });
    const selectedPackageNames = resolveSelectedBundledPluginPackageNames(
      bundledPluginPackageNames,
      options.workspaceNames,
    ).filter((packageName) => !inheritedFailures.some((failure) => failure.packageName === packageName));
    const cliOutPath = resolve(
      options.rootDir,
      'apps/cli/src/plugins/projection/registry/sources/generatedBundledPlugins.ts',
    );
    const selectedResult = await collectBundledPluginPackages({
      repoRoot: options.rootDir,
      bundledPluginPackageNames: selectedPackageNames,
      mode: options.mode,
      targetOwnedOnly: options.targetOwnedOnly,
      scope: options.scope,
      dependencies,
      packageArtifacts: options.packageArtifacts,
    });
    timing.phase('selected-source-and-package-artifacts');
    const selectedPluginPackages = selectedResult.pluginPackages;
    dependencies = await dependencies;
    const failures = mergeBundledPluginFailures(inheritedFailures, selectedResult.failures);
    assertNoBundledPluginPublicationFailures(failures, options.mode);
    if (selectedPluginPackages.length > 0 || failures.length > 0) {
      const cliOut = renderRetainedCliBundledPluginImplementationEntriesTs(
        cliOutPath,
        new Set(),
      );
      const sourceResult = options.mode === 'write'
        ? { sourcePluginPackages: await readPublishedBundledPluginPackages(options.rootDir,
          new Set(selectedPluginPackages.map(entry => entry.packageName)), bundledPluginPackageNames), failures: [] }
        : await collectBundledPluginSourcePackages({
        repoRoot: options.rootDir,
        // Selected declarations already passed the same source admission above.
        // Reuse those facts instead of starting a second inspection graph.
        bundledPluginPackageNames: bundledPluginPackageNames.filter((name) => !selectedPackageNames.includes(name)),
        mode: options.mode,
        dependencies,
        synchronizeSerializedManifest: false,
      });
      timing.phase(options.mode === 'write' ? 'published-peer-declarations' : 'current-peer-source');
      try {
        return await publishBundledPluginSemanticProjection(
          options,
          dependencies,
          publicationLease,
          !options.targetOwnedOnly ? [{ outPath: cliOutPath, out: cliOut }] : [],
          failures,
          {
            pluginPackages: [...selectedPluginPackages, ...sourceResult.sourcePluginPackages]
              .sort((a, b) => a.packageName.localeCompare(b.packageName)),
            failures: sourceResult.failures,
          },
        );
      } finally {
        timing.phase('semantic-catalog-publication');
      }
    }
    return failures;
  }

  // Discover and validate every package before mutating host membership. A rejected
  // first-party identity/export must not leave package.json or generated outputs in a
  // partially admitted state.
  const bundledPluginPackageNames = readBundledPluginPackageNames(options.rootDir, {
    requireManifestSource: options.mode !== 'write',
  });
  const discoveredPluginPackages = await readBundledPluginPackages(
    options.rootDir,
    bundledPluginPackageNames,
    options.mode,
    options.scope,
    dependencies,
    new Set(inheritedFailures.map((failure) => failure.packageName)),
    options.packageArtifacts,
  );
  dependencies = await dependencies;
  let failures = mergeBundledPluginFailures(inheritedFailures, discoveredPluginPackages.failures);
  assertNoBundledPluginPublicationFailures(failures, options.mode);
  if (failures.length > 0) {
    // Reuse scoped publication's retained executable bindings and declarations.
    // Failed packages supply only their last admitted manifests, never new source.
    const peers = await readPublishedBundledPluginPackages(options.rootDir,
      new Set(discoveredPluginPackages.pluginPackages.map(entry => entry.packageName)), bundledPluginPackageNames);
    return await publishBundledPluginSemanticProjection({ ...options,
      workspaceNames: bundledPluginPackageNames.map(name => name.replace('@happier-dev/', '')),
    }, dependencies, publicationLease, [], failures, {
      pluginPackages: [...discoveredPluginPackages.pluginPackages, ...peers]
        .sort((a, b) => a.packageName.localeCompare(b.packageName)),
      failures: [],
    });
  }
  const pluginPackages = discoveredPluginPackages.pluginPackages;
  await assertBundledPluginCatalog(pluginPackages);
  const builtInLegacyConnectedAccountCompatibility =
    collectBuiltInLegacyConnectedAccountCompatibility(
      options.rootDir,
      pluginPackages,
      dependencies,
    );
  assertDescriptorConnectedServiceLabelTranslations(pluginPackages, options.rootDir);
  const bundledVoiceProjection = await collectBundledFirstPartyVoiceProjectionSources(
    options.rootDir,
    pluginPackages,
    true,
    new Set(failures.map((failure) => failure.packageName)),
  );
  failures = mergeBundledPluginFailures(failures, bundledVoiceProjection.failures);
  if (failures.length > 0) throwBundledPluginPackageFailures(failures);
  const bundledVoiceProjectionSources = bundledVoiceProjection.sources;
  const packageNames = pluginPackages.map((entry) => entry.packageName);
  const bundledAgentDefinitionProjection = await readBundledSourceAgentDefinitionProjection(options.rootDir, pluginPackages);
  const bundledAgentDefinitionIds = bundledAgentDefinitionProjection.agentIds;
  const protocolCodexNativeHomeCompatibilityOutputs = await collectProtocolCodexNativeHomeCompatibilityOutputs(
    options.rootDir, bundledAgentDefinitionIds,
  );
  const generatedAgentIds = collectGeneratedAgentIds(bundledAgentDefinitionIds);
  const agentDefinitionsById = bundledAgentDefinitionProjection.agentDefinitionsById;

  const { cliOutPath, cliManifestOutPath, homeCollectionDeclarationsOutPath, uiOutPath, agentLogoSvgOutPath, agentPresentationOutPath, uiVoiceEntriesOutPath, protocolVoiceSelectionOptionsOutPath,
    uiBehaviorOverridesOutPath, sessionAgentBehaviorsOutPath, visibleMessageResolversOutPath,
    retiredAgentSettingsOutPath } = resolveGeneratorHostProjectionOutPaths(options.rootDir);
  const retiredPromptAssetPluginDescriptorsOutPath = resolve(
    options.rootDir,
    'apps/cli/src/prompts/assets/generated/pluginDescriptors.ts',
  );
  const agentsOutPath = resolve(options.rootDir, 'packages/agents/src/generated/bundledAgentDefinitions.ts');
  const retiredHostAgentSettingsOutPath = resolve(
    options.rootDir,
    'packages/agents/src/agentSettings/generated/bundledAgentSettings.ts',
  );
  const generatedCompilerInputOutPaths = resolveGeneratedCompilerInputOutPaths(options.rootDir);
  const agentIdsOutPath = generatedCompilerInputOutPaths.agentIds;
  const retiredSessionControlAdaptersOutPath = resolve(
    options.rootDir,
    'packages/agents/src/generated/sessionControlAdapters.ts',
  );
  const runtimeDescriptorReadersOutPath = resolve(options.rootDir, 'packages/agents/src/generated/runtimeDescriptorReaders.ts');
  const protocolAgentProviderIdsV1OutPath =
    generatedCompilerInputOutPaths.protocolAgentProviderIdsV1;
  const protocolBuiltInLegacyConnectedAccountCompatibilityOutPath = resolve(
    options.rootDir,
    'packages/protocol/src/connect/generatedBuiltInLegacyConnectedAccountCompatibility.ts',
  );
  const retiredProtocolRuntimeDescriptorContributionsOutPath = resolve(
    options.rootDir,
    'packages/protocol/src/agents/generated/runtime/descriptorContributionsV1.ts',
  );
  const retiredProtocolRuntimeDescriptorModulesDir = resolve(
    options.rootDir,
    'packages/protocol/src/agents/generated/runtime/descriptors',
  );
  const retiredProtocolRuntimeDescriptorModuleOutPaths = existsSync(retiredProtocolRuntimeDescriptorModulesDir)
    ? readdirSync(retiredProtocolRuntimeDescriptorModulesDir)
      .filter((name) => name.endsWith('.ts'))
      .map((name) => resolve(retiredProtocolRuntimeDescriptorModulesDir, name))
    : [];
  const protocolSessionPresentationCompatV1OutPath = resolve(
    options.rootDir,
    'packages/protocol/src/agents/generated/sessionPresentationCompatV1.ts',
  );
  const protocolExternalSessionSourcesOutPath = resolve(
    options.rootDir,
    'packages/protocol/src/agents/generated/externalSession/sources.ts',
  );
  const protocolExternalSessionSourceContributions = await collectProtocolExternalSessionSourceContributions(
    pluginPackages,
    dependencies.protocol,
  );

  const agentUiBehaviorDescriptorSources = collectAgentUiBehaviorDescriptorSources(pluginPackages);
  const sessionAgentBehaviorSources = collectAgentSessionBehaviorSources(pluginPackages);
  const visibleMessageResolverSources = collectVisibleMessageResolverSources(pluginPackages);
  const uiTranslationOutputs = renderBundledPluginTranslationOutputs(pluginPackages, options.rootDir);

  const { renderCliBundledPluginEntriesTs, renderCliBundledPluginManifestEntriesTs, renderCliBundledActionCliHelpAssets } =
    await import('./bundledPlugins/registry.ts');
  const { renderCliBundledPluginManifestAssets, renderHomeBundledPluginCollectionDeclarations } = await import('./bundledPlugins/manifestAssets.ts');
  const cliOut = renderCliBundledPluginEntriesTs({ pluginPackages });
  const cliManifestOut = renderCliBundledPluginManifestEntriesTs({ pluginPackages });
  const cliManifestAssetOutputs = [...renderCliBundledPluginManifestAssets({ pluginPackages, publishedManifestBaseline: options.publishedManifestBaseline }), ...renderCliBundledActionCliHelpAssets({ pluginPackages })].map((asset) => ({
    outPath: resolve(options.rootDir, 'apps/cli', asset.relativePath), out: asset.out,
  }));

  const homeCollectionDeclarationsOutput = {
    outPath: homeCollectionDeclarationsOutPath,
    out: renderHomeBundledPluginCollectionDeclarations(pluginPackages.map(entry => entry.manifest)),
  };
  const agentsOut = renderBundledAgentDefinitionsTs({
    agentIds: bundledAgentDefinitionIds,
    agentDefinitionsById,
    nativeHomeEnvironmentKeys: bundledAgentDefinitionProjection.nativeHomeEnvironmentKeys,
  });
  const protocolSessionPresentationCompatV1Out =
    renderProtocolSessionPresentationCompatV1Ts({
      agentIds: bundledAgentDefinitionIds,
      agentDefinitionsById,
    });
  const agentIdsOut = renderAgentIdsTs({
    agentIds: generatedAgentIds,
    contributionIdentities: collectBundledAgentContributionIdentities(pluginPackages),
  });
  const runtimeDescriptorReadersOut = renderAgentRuntimeDescriptorReadersTs(
    collectReleasedFlatSessionMetadataRuntimeDescriptorReaderContributions(pluginPackages),
  );
  const protocolAgentProviderIdsV1Out = renderProtocolAgentProviderIdsV1Ts(
    collectProtocolAgentProviderIdsV1(generatedAgentIds),
  );
  const protocolBundledAgentIdentitiesV1Out = renderProtocolBundledAgentIdentitiesV1Ts({
    agentIds: generatedAgentIds,
    contributionIdentities: collectBundledAgentContributionIdentities(pluginPackages),
  });
  const protocolBuiltInLegacyConnectedAccountCompatibilityOut =
    renderProtocolBuiltInLegacyConnectedAccountCompatibilityTs(
      builtInLegacyConnectedAccountCompatibility,
    );
  const protocolExternalSessionSourcesOut = renderGeneratedExternalSessionSourcesTs(
    protocolExternalSessionSourceContributions,
  );
  const uiOut = renderUiBundledPluginEntriesTs({ packageNames, pluginPackages });
  const agentLogoSvgOut = renderBundledBrandAssetsTs({ rootDir: options.rootDir, pluginPackages });
  const agentPresentationOut = renderBundledAgentPresentationTs(pluginPackages);
  const uiBehaviorOverridesOut = renderBundledUiBehaviorOverridesTs(agentUiBehaviorDescriptorSources);
  const sessionAgentBehaviorsOut = renderBundledSessionAgentBehaviorsTs(sessionAgentBehaviorSources);
  const visibleMessageResolversOut = renderBundledVisibleMessageResolversTs(visibleMessageResolverSources);
  const uiVoiceEntriesOut = renderBundledVoiceEntriesTs(bundledVoiceProjectionSources);
  const protocolVoiceSelectionOptionsOut = renderBundledVoiceSelectionOptionsTs(bundledVoiceProjectionSources);
  const voiceRuntimeOutputs = renderBundledVoiceRuntimeProjectionOutputs(
    options.rootDir, bundledVoiceProjectionSources, failures, options.mode,
  );
  syncCliBundledPluginMembership({
    rootDir: options.rootDir,
    mode: options.mode,
  });
  syncBundledVoiceUiPackageDependencies({
    rootDir: options.rootDir,
    mode: options.mode,
    sources: bundledVoiceProjectionSources,
  });
  removeRetiredGeneratedOutput(retiredAgentSettingsOutPath, options.mode);
  removeRetiredGeneratedOutput(retiredHostAgentSettingsOutPath, options.mode);
  removeRetiredGeneratedOutput(retiredSessionControlAdaptersOutPath, options.mode);
  removeRetiredGeneratedOutput(retiredPromptAssetPluginDescriptorsOutPath, options.mode);
  removeRetiredGeneratedOutput(retiredProtocolRuntimeDescriptorContributionsOutPath, options.mode);
  for (const retiredOutPath of retiredProtocolRuntimeDescriptorModuleOutPaths) {
    removeRetiredGeneratedOutput(retiredOutPath, options.mode);
  }
  if (options.mode === 'check') {
    assertGeneratedOutputMatches(cliOutPath, cliOut);
    assertGeneratedOutputMatches(cliManifestOutPath, cliManifestOut);
    assertGeneratedOutputMatches(homeCollectionDeclarationsOutput.outPath, homeCollectionDeclarationsOutput.out);
    for (const output of cliManifestAssetOutputs) assertGeneratedOutputMatches(output.outPath, output.out);
    assertGeneratedOutputMatches(agentsOutPath, agentsOut);
    for (const output of protocolCodexNativeHomeCompatibilityOutputs) {
      assertGeneratedOutputMatches(output.outPath, output.out);
    }
    assertGeneratedOutputMatches(agentIdsOutPath, agentIdsOut);
    assertGeneratedOutputMatches(runtimeDescriptorReadersOutPath, runtimeDescriptorReadersOut);
    assertGeneratedOutputMatches(protocolAgentProviderIdsV1OutPath, protocolAgentProviderIdsV1Out);
    assertGeneratedOutputMatches(
      generatedCompilerInputOutPaths.protocolBundledAgentIdentitiesV1,
      protocolBundledAgentIdentitiesV1Out,
    );
    assertGeneratedOutputMatches(
      protocolBuiltInLegacyConnectedAccountCompatibilityOutPath,
      protocolBuiltInLegacyConnectedAccountCompatibilityOut,
    );
    assertGeneratedOutputMatches(
      protocolSessionPresentationCompatV1OutPath,
      protocolSessionPresentationCompatV1Out,
    );
    assertGeneratedOutputMatches(protocolExternalSessionSourcesOutPath, protocolExternalSessionSourcesOut);
    assertGeneratedOutputMatches(uiOutPath, uiOut);
    assertGeneratedOutputMatches(agentLogoSvgOutPath, agentLogoSvgOut);
    assertGeneratedOutputMatches(agentPresentationOutPath, agentPresentationOut);
    for (const output of uiTranslationOutputs) {
      assertGeneratedOutputMatches(output.outPath, output.out);
    }
    assertGeneratedOutputMatches(uiBehaviorOverridesOutPath, uiBehaviorOverridesOut);
    assertGeneratedOutputMatches(sessionAgentBehaviorsOutPath, sessionAgentBehaviorsOut);
    assertGeneratedOutputMatches(visibleMessageResolversOutPath, visibleMessageResolversOut);
    assertGeneratedOutputMatches(uiVoiceEntriesOutPath, uiVoiceEntriesOut);
    assertGeneratedOutputMatches(protocolVoiceSelectionOptionsOutPath, protocolVoiceSelectionOptionsOut);
    for (const output of voiceRuntimeOutputs) {
      assertGeneratedOutputMatches(output.outPath, output.out);
    }
    return failures;
  }

  publishCoherentProjectionOutputs(options.rootDir, [
    { outPath: cliOutPath, out: cliOut },
    { outPath: cliManifestOutPath, out: cliManifestOut },
    homeCollectionDeclarationsOutput,
    ...cliManifestAssetOutputs,
    { outPath: agentsOutPath, out: agentsOut },
    ...protocolCodexNativeHomeCompatibilityOutputs,
    { outPath: agentIdsOutPath, out: agentIdsOut },
    { outPath: runtimeDescriptorReadersOutPath, out: runtimeDescriptorReadersOut },
    { outPath: protocolAgentProviderIdsV1OutPath, out: protocolAgentProviderIdsV1Out },
    {
      outPath: generatedCompilerInputOutPaths.protocolBundledAgentIdentitiesV1,
      out: protocolBundledAgentIdentitiesV1Out,
    },
    {
      outPath: protocolBuiltInLegacyConnectedAccountCompatibilityOutPath,
      out: protocolBuiltInLegacyConnectedAccountCompatibilityOut,
    },
    {
      outPath: protocolSessionPresentationCompatV1OutPath,
      out: protocolSessionPresentationCompatV1Out,
    },
    { outPath: protocolExternalSessionSourcesOutPath, out: protocolExternalSessionSourcesOut },
    { outPath: uiOutPath, out: uiOut },
    { outPath: agentLogoSvgOutPath, out: agentLogoSvgOut },
    { outPath: agentPresentationOutPath, out: agentPresentationOut },
    ...uiTranslationOutputs,
    { outPath: uiBehaviorOverridesOutPath, out: uiBehaviorOverridesOut },
    { outPath: sessionAgentBehaviorsOutPath, out: sessionAgentBehaviorsOut },
    { outPath: visibleMessageResolversOutPath, out: visibleMessageResolversOut },
    { outPath: uiVoiceEntriesOutPath, out: uiVoiceEntriesOut },
    { outPath: protocolVoiceSelectionOptionsOutPath, out: protocolVoiceSelectionOptionsOut },
    ...voiceRuntimeOutputs,
  ], requireGeneratorPublicationLease(publicationLease));
  return failures;
}

function requireGeneratorPublicationLease(lease: ProjectionPublicationLease | undefined): ProjectionPublicationLease {
  if (!lease) throw new Error('Bundled plugin publication requires a workspace publication lease');
  return lease;
}

export type BundledPluginPublicationResult = Readonly<{
  publishedPackageNames: readonly string[];
  failures: readonly BundledPluginPublicationFailure[];
}>;

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<BundledPluginPublicationResult | void> {
  if (argv[0] === '--packaged-registry-root') {
    const [, root, locatorsPath] = argv;
    if (!root || argv.length > 3) throw new Error('Expected the staged CLI root and optional generated locator module');
    const { writePackagedRegistry } = await import('../../src/plugins/projection/registry/builtIn/writePackagedRegistry.ts');
    const locators = locatorsPath ? (await import(pathToFileURL(locatorsPath).href) as
      typeof import('../../src/plugins/projection/registry/sources/generatedBundledPluginManifests.ts')).BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS : undefined;
    writePackagedRegistry(resolve(root), locators);
    return;
  }
  const parsed = parseGeneratorCliArgs(argv);
  const bundledPluginPackageNames = readBundledPluginPackageNames(parsed.rootDir,
    { requireManifestSource: !parsed.daemonOutputRoot && parsed.mode !== 'write'
      && !(parsed.daemonProjectionsOnly && parsed.workspaceNames.length > 0) });
  const { options } = normalizeCanonicalGeneratorPublication(argv, parsed,
    bundledPluginPackageNames.map((name) => name.replace('@happier-dev/', '')));
  const timing = createBundledPluginTimingReporter();
  if (options.daemonOutputRoot) {
    if (resolve(options.daemonOutputRoot) === resolve(options.rootDir)) {
      throw new Error('Daemon projection output must be separate from its source checkout');
    }
    // The caller owns this private captured build output. No checkout
    // publication or workspace writer lock participates in source derivation.
    if (isGeneratorCli) {
      // The generator child can use the process's source graph for derivation.
      await import('../../../../packages/cli-common/registerSourceRuntime.mjs');
      importFromGeneratorProcess = true;
    }
    const dependencies = await loadBundledPluginManifestDependencies();
    await generateDaemonProjections(options, dependencies);
    timing.phase('daemon-source-derivation');
    return;
  }
  if (options.daemonProjectionsOnly && options.workspaceNames.length > 0) {
    await generateDaemonProjections(options, await loadBundledPluginManifestDependencies());
    timing.phase('scoped-manifest-check');
    return;
  }
  try {
    const failures = readInheritedBundledPluginFailures(options.inheritedFailuresStdin, options.rootDir);
    if (options.packageArtifacts && !options.inheritedFailuresStdin && resolvePluginAuthorRuntimeLoadScope(options) === 'full') {
      // Artifact publication via buildSharedDeps inherits its preparation on
      // stdin. Direct calls prepare before nested compilers take their leases.
      const workspaces = await importCanonicalWorkspaceModule('@happier-dev/cli-common', 'workspaces') as CliCommonWorkspacesModule;
      const selectedPackageNames = options.workspaceNames.length > 0
        ? new Set(resolveSelectedBundledPluginPackageNames(bundledPluginPackageNames, options.workspaceNames))
        : undefined;
      const bundledPackageNames = new Set(bundledPluginPackageNames);
      await prepareCanonicalRuntimeWorkspacePackages(options.rootDir,
        workspaces.resolveWorkspaceBundlesFromPackageJson({
          repoRoot: options.rootDir,
          hostPackageDir: resolve(options.rootDir, 'apps', 'cli'),
        }).filter(bundle => !selectedPackageNames || !bundledPackageNames.has(bundle.packageName)
          || selectedPackageNames.has(bundle.packageName)));
      timing.phase('runtime-workspaces-ready');
    }
    const generate = async (lease?: WorkspaceBundleLockContext) => {
      if (lease) timing.phase('publication-lock-acquired');
      if (options.agentDefinitionsOnly) {
        await publishSourceAgentDefinitions(options, lease);
        return;
      }
      if (options.compilerInputsOnly) {
        await publishGeneratedCompilerInputs(options, lease);
        return;
      }
      return await publishBundledPluginEntries(options, lease, failures);
    };
    // Checks validate current source and projections without publishing. Only
    // writers participate in publication custody and its admission ordering.
    if (options.mode === 'check') return await generate();
    return await withWorkspaceBundleLock(generate, {
      lockPath: resolveWorkspaceBundleLockPath(options.rootDir),
      heldLockValue: process.env.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD,
      errorLabel: 'bundled plugin semantic publication',
    });
  } finally {
    timing.phase('generation-and-publication');
  }
}

/** The canonical publication operation; the caller supplies its existing writer lease. */
export async function publishBundledPluginEntries(
  options: GeneratorOptions,
  lease: ProjectionPublicationLease | undefined,
  failures: readonly BundledPluginPackageFailure[] = [],
): Promise<BundledPluginPublicationResult> {
  const dependencies = Promise.all([
    loadGeneratorWorkspaceDependencies(),
    loadPluginAuthorRuntimeForScope(resolvePluginAuthorRuntimeLoadScope(options)),
  ]).then(([dependencies]) => dependencies);
  const [, result] = await Promise.all([
    dependencies,
    publishGeneratorEntries(options, dependencies, lease, failures),
  ]);
  return result;
}

async function publishGeneratorEntries(
  options: GeneratorOptions,
  dependencies: GeneratorWorkspaceDependencies | Promise<GeneratorWorkspaceDependencies>,
  lease: ProjectionPublicationLease | undefined,
  pluginFailures: readonly BundledPluginPackageFailure[],
): Promise<BundledPluginPublicationResult> {
  const bundledPackageNames = readBundledPluginPackageNames(options.rootDir, { requireManifestSource: false });
  const evaluatedPackageNames = options.workspaceNames.length > 0
    ? resolveSelectedBundledPluginPackageNames(bundledPackageNames, options.workspaceNames)
    : bundledPackageNames;
  const publishedFailures = await generateBundledPluginEntries(options, dependencies, lease, pluginFailures);
  if (options.mode === 'write' && !options.aggregateOnly) {
    writeBundledPluginPublicationFailures(options.rootDir, publishedFailures,
      options.workspaceNames.length > 0
        ? resolveSelectedBundledPluginPackageNames(readBundledPluginPackageNames(options.rootDir, { requireManifestSource: false }), options.workspaceNames)
        : undefined);
  }
  const failedNames = new Set(publishedFailures.map(failure => failure.packageName));
  return Object.freeze({
    publishedPackageNames: Object.freeze(evaluatedPackageNames.filter(name => !failedNames.has(name))),
    failures: publishedFailures,
  });
}

export async function runBundledPluginGeneratorCli(
  argv: readonly string[],
  writeResult: (line: string) => void,
): Promise<0 | 1> {
  let result: BundledPluginPublicationResult | void;
  try {
    result = await main(argv);
  } catch (error) {
    const failure = serializeTerminalBuildFailure(error);
    if (failure) writeResult(JSON.stringify(failure));
    throw error;
  }
  if (!result) return 0;
  writeResult(JSON.stringify(result));
  // Release callers refuse an incomplete closure after healthy packages
  // have published and the typed mixed result has been reported.
  return process.env.HAPPIER_WORKSPACE_BUNDLE_PUBLICATION_MODE === 'artifact' && result.failures.length > 0 ? 1 : 0;
}

if (isGeneratorCli) {
  try {
    const status = await runBundledPluginGeneratorCli(process.argv.slice(2), console.log);
    if (status !== 0) process.exitCode = status;
  } finally {
    await (await generatorSourceLoader)?.unregister();
  }
}
