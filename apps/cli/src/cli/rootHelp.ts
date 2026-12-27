import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { CommandSurfaceDescriptorInput } from '@/agent/runtime/registry/commandContracts';
import { takeCliApiTokenEnvironmentFrom } from '@/auth/cliApiTokenEnvironmentCore';
import { resolveCliHappyHomeDir } from '@/configuration/resolveCliHappyHomeDir';
import { resolvePluginStorePathLayout } from '@/plugins/store/pathLayout';
import { defaultCanImportFirstPartyPluginSource } from '@/packagedRuntime/firstPartySourceRuntime';
import { readCurrentBundledPluginPublicationFailures } from '@/plugins/projection/registry/builtIn/publication';
import {
  BUNDLED_ACTION_CLI_COMMAND_ROOTS,
  BUNDLED_FIRST_PARTY_PLUGIN_COMMAND_METADATA,
} from '@/plugins/projection/registry/sources/generatedBundledPluginManifests';
import {
  DEFAULT_COMMAND_SURFACE,
  isStaticCommandSurfaceProviderPlaceholder,
  isStaticCommandSurfaceReserved,
  listStaticCommandSurfaceEntries,
  projectActionCommandSurface,
  projectAgentCommandSurface,
  resolveAdmittedAgentCommandMetadata,
  staticCommandDescriptors,
  type BundledPluginCommandMetadata,
} from './commandDescriptors';
import { findPluginCommandCompletionCommand, resolvePluginCommandMetadata } from './pluginCommandMetadata';
import type { PluginCommandActionInputRegistry } from './pluginCommandFields';
import type { loadAdmittedInstalledPluginDeclarations } from '@/plugins/discovery/load/admitted';
import { renderRootHelpText } from './rootHelpText';
import { ensureWindowsUtf8CodePage } from '@/utils/platform/windows/ensureWindowsUtf8CodePage';
import { installConsoleWriteErrorGuards, shouldInstallConsoleWriteErrorGuards } from '@/utils/writeConsoleBestEffort';
import { assertUniquePluginIdentities, excludeReplacedPluginIdentities } from '@/plugins/projection/registry/normalize/pluginIdentities';

/** Uses the same static, Agent and plugin admission owners as executable dispatch. */
function projectCommandDeclarations(
  plugins: readonly BundledPluginCommandMetadata[],
) {
  assertUniquePluginIdentities(plugins);
  const actionRoots = new Set(Object.keys(BUNDLED_ACTION_CLI_COMMAND_ROOTS));
  const agents = resolveAdmittedAgentCommandMetadata(plugins.flatMap((plugin) =>
    plugin.agents.map((agent) => ({ ...agent, pluginId: plugin.pluginId }))), actionRoots);
  const agentRoots = new Set(agents.map((agent) => agent.cliSubcommand));
  const entries: Record<string, CommandSurfaceDescriptorInput> = Object.fromEntries(
    listStaticCommandSurfaceEntries()
      .filter((entry) => !isStaticCommandSurfaceProviderPlaceholder(entry.command!) || agentRoots.has(entry.command!))
      .map((entry) => [entry.command!, entry]),
  );
  for (const root of actionRoots) {
    if (!staticCommandDescriptors[root]?.handler) entries[root] = projectActionCommandSurface(root);
  }
  for (const agent of agents) entries[agent.cliSubcommand] = projectAgentCommandSurface(agent);

  const actions = plugins.flatMap((plugin) => plugin.actions);
  const reservedRoots = new Set([
    ...Object.entries(staticCommandDescriptors).filter(([, entry]) => entry.handler).map(([root]) => root),
    ...actionRoots,
    ...agentRoots,
  ]);
  for (const action of actions) {
    const cli = action.admittedTarget?.declaration.cli;
    for (const path of cli ? [cli.path, ...(cli.aliases ?? [])] : []) {
      const root = path[0];
      if (root && isStaticCommandSurfaceReserved(root)) reservedRoots.add(root);
    }
  }
  const projection = resolvePluginCommandMetadata({
    registry: { actions },
    reservedRoots,
    resolveAvailability: (command) => command.availability,
  });
  for (const root of projection.roots) {
    entries[root] = projection.rootHelpEntries.find((entry) => entry.command === root) ?? { command: root, allowTmux: false };
  }
  return {
    projection,
    agents,
    entries: [DEFAULT_COMMAND_SURFACE, ...Object.values(entries)],
    commandNames: Object.freeze([...new Set([
      ...Object.entries(staticCommandDescriptors).filter(([, entry]) => entry.handler).map(([root]) => root),
      ...actionRoots,
      ...agentRoots,
      ...projection.roots,
    ])]),
  };
}

export function projectBundledRootHelpEntries(plugins: readonly BundledPluginCommandMetadata[]): readonly CommandSurfaceDescriptorInput[] {
  return projectCommandDeclarations(plugins).entries;
}

const PORTABLE_STORAGE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const COMMIT_RECORD_KEYS = new Set([
  't', 'schemaVersion', 'revision', 'transactionId', 'baseRevision',
  'installationState', 'pluginOccurrenceIds', 'createdAtMs', 'creator',
]);
const INSTALLATION_REVISION_ALLOWED_KEYS = new Set([
  't', 'schemaVersion', 'revisionId', 'createdAtMs', 'plugins', 'rollbackRetention',
  'runtimeCatalog', 'bundledPluginEnabledById', 'hardRevocationRevisions', 'retainedRuntimeCatalog',
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isPortableStorageId(value: unknown): value is string {
  return typeof value === 'string'
    && value.length >= 1
    && value.length <= 160
    && value !== '.'
    && value !== '..'
    && PORTABLE_STORAGE_ID_PATTERN.test(value);
}

function hasExactKeys(record: Record<string, unknown>, expected: ReadonlySet<string>): boolean {
  const keys = Object.keys(record);
  return keys.length === expected.size && keys.every((key) => expected.has(key));
}

function parseEmptyCommitRevisionId(value: unknown): string | null {
  if (!isPlainRecord(value) || !hasExactKeys(value, COMMIT_RECORD_KEYS)) return null;
  if (value.t !== 'happier_plugin_registry_commit_v1' || value.schemaVersion !== 1) return null;
  if (!isNonNegativeSafeInteger(value.revision)) return null;
  const expectedBase = value.revision === 0 ? null : value.revision - 1;
  if (value.baseRevision !== expectedBase) return null;
  if (!isPortableStorageId(value.transactionId) || !isNonNegativeSafeInteger(value.createdAtMs)) return null;
  if (!isPlainRecord(value.pluginOccurrenceIds) || Object.keys(value.pluginOccurrenceIds).length !== 0) return null;
  if (!isPlainRecord(value.installationState)) return null;
  const installStateKeys = Object.keys(value.installationState);
  if (installStateKeys.length !== 1 || !isPortableStorageId(value.installationState.revisionId)) return null;
  if (!isPlainRecord(value.creator)) return null;
  const creatorKeys = Object.keys(value.creator);
  if (
    creatorKeys.length !== 2
    || typeof value.creator.pid !== 'number'
    || !Number.isInteger(value.creator.pid)
    || value.creator.pid < 1
    || value.creator.pid > 0x7fffffff
    || !isPortableStorageId(value.creator.instanceId)
  ) return null;
  return value.installationState.revisionId;
}

function isEmptyInstallationStateRevision(value: unknown, expectedRevisionId: string): boolean {
  if (!isPlainRecord(value)) return false;
  for (const key of Object.keys(value)) {
    if (!INSTALLATION_REVISION_ALLOWED_KEYS.has(key)) return false;
  }
  if (value.t !== 'happier_plugin_installations_v1' || value.schemaVersion !== 1) return false;
  if (value.revisionId !== expectedRevisionId || !isNonNegativeSafeInteger(value.createdAtMs)) return false;
  if (!isPlainRecord(value.plugins) || Object.keys(value.plugins).length !== 0) return false;
  if (!Array.isArray(value.rollbackRetention)) return false;
  if (value.bundledPluginEnabledById !== undefined
    && (!isPlainRecord(value.bundledPluginEnabledById) || Object.keys(value.bundledPluginEnabledById).length !== 0)) {
    return false;
  }
  if (value.hardRevocationRevisions !== undefined && !isPlainRecord(value.hardRevocationRevisions)) return false;
  if (value.retainedRuntimeCatalog !== undefined && !isPlainRecord(value.retainedRuntimeCatalog)) return false;
  if (!isPlainRecord(value.runtimeCatalog)) return false;
  const catalogKeys = Object.keys(value.runtimeCatalog);
  if (
    catalogKeys.length !== 3
    || value.runtimeCatalog.t !== 'happier_plugin_state_v1'
    || value.runtimeCatalog.schemaVersion !== 1
    || !isPlainRecord(value.runtimeCatalog.plugins)
    || Object.keys(value.runtimeCatalog.plugins).length !== 0
  ) return false;
  return true;
}

/**
 * Fast-path check for initialized machines with zero installed external plugins.
 * Fails closed to the canonical admitted loader on any non-empty or malformed state.
 */
async function hasNonEmptyOrUnverifiedInstalledAuthority(
  paths: ReturnType<typeof resolvePluginStorePathLayout>,
): Promise<boolean> {
  let rawCommit: string;
  try {
    rawCommit = await readFile(paths.registryCurrentFilePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
  let parsedCommit: unknown;
  try {
    parsedCommit = JSON.parse(rawCommit) as unknown;
  } catch {
    return true;
  }
  const revisionId = parseEmptyCommitRevisionId(parsedCommit);
  if (!revisionId) return true;
  try {
    const revisionPath = join(paths.stateRevisionsDir, revisionId, 'plugin-installations.v1.json');
    const parsedRevision = JSON.parse(await readFile(revisionPath, 'utf8')) as unknown;
    return !isEmptyInstallationStateRevision(parsedRevision, revisionId);
  } catch {
    return true;
  }
}

export async function resolveReadOnlyHelpDeclarations(happyHomeDir: string) {
  const paths = resolvePluginStorePathLayout(happyHomeDir);
  const hasInstalledAuthority = await hasNonEmptyOrUnverifiedInstalledAuthority(paths);
  const failures = defaultCanImportFirstPartyPluginSource() ? [] : readCurrentBundledPluginPublicationFailures();
  const excluded = new Set(failures.map((failure) => failure.pluginId));
  let bundledPluginEnabledById: Readonly<Record<string, boolean>> = {};
  let installedMetadata: readonly BundledPluginCommandMetadata[] = [];
  let installedPlugins: Awaited<ReturnType<typeof loadAdmittedInstalledPluginDeclarations>>['loadedPlugins'] = [];
  if (hasInstalledAuthority) {
    const [{ loadAdmittedInstalledPluginDeclarations }, { projectPluginCommandDeclarations }] = await Promise.all([
      import('@/plugins/discovery/load/admitted'),
      import('./pluginCommandDeclarations'),
    ]);
    const installed = await loadAdmittedInstalledPluginDeclarations(happyHomeDir);
    bundledPluginEnabledById = installed.bundledPluginEnabledById;
    installedPlugins = installed.loadedPlugins;
    installedMetadata = installed.loadedPlugins.map((plugin) => projectPluginCommandDeclarations({
      manifest: plugin.manifest, provenance: 'external', source: { kind: plugin.sourceSpec.kind },
    }));
  }
  const bundled = excludeReplacedPluginIdentities(
    BUNDLED_FIRST_PARTY_PLUGIN_COMMAND_METADATA.filter((plugin) =>
      !excluded.has(plugin.pluginId) && bundledPluginEnabledById[plugin.pluginId] !== false),
    installedMetadata,
  );
  return {
    ...projectCommandDeclarations([...bundled, ...installedMetadata]),
    hasInstalledAuthority,
    installedPlugins,
    bundledPluginIds: bundled.map((plugin) => plugin.pluginId),
  };
}

export async function resolveRootHelpEntries(happyHomeDir: string): Promise<readonly CommandSurfaceDescriptorInput[]> {
  return (await resolveReadOnlyHelpDeclarations(happyHomeDir)).entries;
}

export async function resolveRootCommandNames(happyHomeDir: string): Promise<readonly string[]> {
  return (await resolveReadOnlyHelpDeclarations(happyHomeDir)).commandNames;
}

/** Same admitted path/availability projection; only the selected Action's input facet is needed. */
export async function resolveReadOnlyCommandCompletionDeclarations(happyHomeDir: string, words: readonly string[]) {
  const declarations = await resolveReadOnlyHelpDeclarations(happyHomeDir);
  const committed = words.slice(0, -1);
  const command = findPluginCommandCompletionCommand(declarations.projection, committed);
  const registry = await resolveReadOnlyCommandActionInputRegistry(declarations, command?.qualifiedActionId);
  return {
    paths: [
      ...declarations.commandNames.map((root) => [root]),
      ...declarations.projection.commands.filter((candidate) => candidate.status === 'available').map((candidate) => candidate.path),
    ],
    pluginSources: { registry, projection: declarations.projection },
  };
}

/** One selected input facet of the same admitted declarations, for help or completion. */
export async function resolveReadOnlyCommandActionInputRegistry(
  declarations: Awaited<ReturnType<typeof resolveReadOnlyHelpDeclarations>>,
  qualifiedActionId: string | undefined,
): Promise<PluginCommandActionInputRegistry> {
  const actions: NonNullable<PluginCommandActionInputRegistry['actions']>[number][] = [];
  if (qualifiedActionId) {
    let manifest = declarations.installedPlugins.find((plugin) => (
      (plugin.manifest.contributes.actions ?? []).some((action) => `${plugin.pluginId}/${action.id}` === qualifiedActionId)
    ))?.manifest;
    if (!manifest) {
      const { BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS } = await import('@/plugins/projection/registry/sources/generatedBundledPluginManifests');
      const locator = BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS.find((candidate) => qualifiedActionId.startsWith(`${candidate.pluginId}/`));
      if (locator) {
        const { readBundledPluginManifest } = await import('@/plugins/projection/registry/builtIn/manifestFile');
        // The canonical publisher already admitted these normalized assets.
        manifest = readBundledPluginManifest(locator) as NonNullable<typeof manifest>;
      }
    }
    const definition = manifest?.contributes.actions?.find((action) => `${manifest.id}/${action.id}` === qualifiedActionId);
    if (manifest && definition) {
      const { projectPluginActionInputDefinition } = await import('@/plugins/projection/registry/normalize/actionInput');
      actions.push({ pluginId: manifest.id, definition: projectPluginActionInputDefinition(definition) });
    }
  }
  return { actions };
}

export async function printRootHelp(): Promise<void> {
  ensureWindowsUtf8CodePage();
  if (shouldInstallConsoleWriteErrorGuards({ processVersions: process.versions })) {
    installConsoleWriteErrorGuards();
  }
  // Local help consumes ambient credentials without validating or exposing them.
  takeCliApiTokenEnvironmentFrom(process.env);
  console.log(renderRootHelpText(await resolveRootHelpEntries(resolveCliHappyHomeDir(process.env))));
}
