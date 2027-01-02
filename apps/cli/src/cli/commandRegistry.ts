import type { TerminalRuntimeFlags } from '@/terminal/runtime/terminalRuntimeFlags';
import type {
  ActionDefinitionV1,
  ConnectedServiceBindingsV2,
  SessionProviderBindingMetadataV1,
} from '@happier-dev/protocol';

import type { StoredCredentials } from '@/persistence';
import type { ResolvedContributionRegistry } from '@/plugins/projection/registry/types';
import { resolvePluginCommandProjection, type PluginCommandProjection } from '@/cli/pluginCommandProjection';
import {
  createCommandDispatchRegistry,
  type CommandDispatchPolicy,
  type CommandDispatchDescriptor as RuntimeCommandDispatchDescriptor,
  type CommandDispatchRegistry as RuntimeCommandDispatchRegistry,
  type CommandSurfaceDescriptorInput,
} from '@/agent/runtime/registry/commandContracts';
import {
  DEFAULT_COMMAND_SURFACE,
  lazyCommandHandler,
  assertActionCommandPathsFitStaticRegistry,
  isStaticCommandSurfaceReserved,
  isStaticCommandSurfaceProviderPlaceholder,
  projectActionCommandSurface,
  projectAgentCommandSurface,
  resolveAdmittedAgentCommandMetadata,
  staticCommandDescriptors,
} from './commandDescriptors';
import { BUNDLED_ACTION_CLI_COMMAND_ROOTS } from '@/plugins/projection/registry/sources/generatedBundledPluginManifests';
import type { CompiledActionCliCommand } from '@/cli/actions/compileSingleCommand';
import { resolveCommandPathCompletionCandidates } from './commandCompletionPaths';
import { findActionCliCommandPattern, resolveActionCliCommandPathCompletionCandidates } from './actions/commandPatterns';
import { isDeploymentCiStepCommand } from './actions/discoveryRouting';
import { resolveShellBridgeActionSurfaceV1 } from './actions/shellBridgeActionSurface';
import { argvBeforeOptionTerminator } from './commands/shared/argvFlags';
import { findPluginCommandCompletionCommand } from './pluginCommandMetadata';
import type { PluginCommandActionInputRegistry } from './pluginCommandFields';
import type { EphemeralResolvedServerSelection } from '@/server/serverSelection';
export { assertComposedCommandPathsAreUnambiguous, isStaticCommandSurfaceReserved, isStaticCommandSurfaceProviderPlaceholder, listCollidingAgentCommandRoots } from './commandDescriptors';

export type CommandContext = Readonly<{
  args: string[];
  rawArgv: string[];
  terminalRuntime: TerminalRuntimeFlags | null;
  signal?: AbortSignal;
  /** First message from the implicit Session command's root --prompt flag. */
  rootPrompt?: import('./providerSessionArgPartition').RootPrompt;
  /**
   * Invocation-local authentication and settled Settings used to choose an implicit Agent. A
   * session host fills only the credentials and Machine its daemon admitted for the Session.
   */
  sessionStart?: Readonly<{
    credentials: import('@/persistence').StoredCredentials;
    machineId: string;
    daemonAdmitted?: true;
    accountSettingsContext?: import('@/settings/accountSettings/bootstrapAccountSettingsContext').AccountSettingsContext;
    selectedProfile?: import('@/settings/profiles/readProfilesFromAccountSettings').CliAiLaunchProfile;
    /** The Account Settings version the daemon admitted this launch with: Settings older than it are refreshed. */
    accountSettingsVersionFloor?: number;
    settingsCustody?: 'launch';
  }>;
  /** Trusted explicit invocation provenance; contains neither credentials nor persistence authority. */
  explicitServerSelection?: EphemeralResolvedServerSelection;
  /** In-memory only; carries launch-scoped values without argv or process.env. */
  scopedEnvironment?: Readonly<{
    env: Readonly<Record<string, string>>;
    unsetEnvKeys?: readonly string[];
  }>;
  /** Non-secret persisted lifecycle facts for a direct resume/fork boundary. */
  directSessionLaunch?: Readonly<{
    providerBinding?: SessionProviderBindingMetadataV1 | null;
    connectedServices?: ConnectedServiceBindingsV2 | null;
    sessionAttachFilePath?: string;
  }>;
}>;

export type CommandHandler = (context: CommandContext) => Promise<void>;
export type CommandDispatchDescriptor = RuntimeCommandDispatchDescriptor<CommandHandler>;
export type CommandDispatchRegistry = RuntimeCommandDispatchRegistry<CommandHandler>;

type CommandRegistryEntry = Readonly<{
  handler?: CommandHandler;
  policy?: CommandDispatchPolicy;
  surface: Readonly<Omit<CommandSurfaceDescriptorInput, 'command'>>;
}>;

function lazyPluginCommandHandler(root: string): CommandHandler {
  return lazyCommandHandler(async () => {
    const { handlePluginCommandCliCommand } = await import('./pluginCommandContributions');
    return async (context) => {
      await handlePluginCommandCliCommand(root, context);
    };
  });
}

function lazyActionCliRootHandler(root: string): CommandHandler {
  return lazyCommandHandler(async () => {
    const { handleActionCliRootCommand } = await import('@/cli/actions/rootCommand');
    return async (context) => {
      await handleActionCliRootCommand(root, context);
    };
  });
}

const staticCommandRegistryEntries: Readonly<Record<string, CommandRegistryEntry>> = staticCommandDescriptors;
const staticCommandRegistry: Readonly<Record<string, CommandHandler>> = Object.freeze(
  Object.fromEntries(
    Object.entries(staticCommandRegistryEntries)
      .filter((entry): entry is [string, CommandRegistryEntry & Readonly<{ handler: CommandHandler }>] => Boolean(entry[1].handler))
      .map(([command, entry]) => [command, entry.handler]),
  ) as Record<string, CommandHandler>,
);

const mutableCommandRegistry: Record<string, CommandHandler> = { ...staticCommandRegistry };
const mutableCommandPolicies: Record<string, CommandDispatchPolicy | undefined> = Object.fromEntries(
  Object.entries(staticCommandRegistryEntries)
    .filter(([, entry]) => entry.policy)
    .map(([command, entry]) => [command, entry.policy]),
) as Record<string, CommandDispatchPolicy | undefined>;
const mutableCommandSurfaceEntries: Record<string, CommandSurfaceDescriptorInput> = Object.fromEntries(
  Object.entries(staticCommandRegistryEntries).map(([command, entry]) => [command, {
    command,
    ...entry.surface,
  }]),
) as Record<string, CommandSurfaceDescriptorInput>;

const dynamicAgentCommandKeys = new Set<string>();

/** Agent roots admitted by the merged command registry, not arbitrary plugin commands. */
export function isAgentCliCommandRoot(root: string): boolean {
  return dynamicAgentCommandKeys.has(root);
}
const dynamicPluginCommandKeys = new Set<string>();
let dynamicPluginCompletionPaths: readonly (readonly string[])[] = Object.freeze([]);
/**
 * The last synchronized plugin command sources. Completion derives one command's
 * invocation options from its canonical contributed Action definition on demand,
 * so a cold dispatch never pays for compiling every plugin command's fields.
 */
let dynamicPluginCommandSources: Readonly<{
  registry: ResolvedContributionRegistry;
  projection: PluginCommandProjection;
}> | null = null;

const PLUGIN_COMMAND_COMPATIBILITY_OPTIONS: readonly string[] = Object.freeze(['--help', '--input', '--json']);

async function readPluginCommandCompletionCandidates(
  committed: readonly string[],
  prefix: string,
  resolveDynamicOptions?: import('@/cli/actions/commandCompletion').ActionCliDynamicOptionsResolver,
  sources: Readonly<{ registry: PluginCommandActionInputRegistry; projection: PluginCommandProjection }> | null = dynamicPluginCommandSources,
): Promise<readonly string[]> {
  if (!sources || !findPluginCommandCompletionCommand(sources.projection, committed)) return Object.freeze([]);
  const completion = await import('@/cli/pluginCommandFields');
  const params = {
    registry: sources.registry,
    projection: sources.projection,
    committed,
    prefix,
    fallback: PLUGIN_COMMAND_COMPATIBILITY_OPTIONS,
  };
  if (!resolveDynamicOptions) return completion.resolvePluginCommandCompletionCandidates(params);
  try {
    return await completion.resolvePluginCommandCompletionCandidatesWithDynamicOptions({
      ...params,
      resolveDynamicOptions,
    });
  } catch {
    return completion.resolvePluginCommandCompletionCandidates(params);
  }
}
let dynamicPluginCommandTmuxEntries: readonly Readonly<{
  path: readonly string[];
  mode: 'inherit' | 'required' | 'forbidden';
  available: boolean;
}>[] = Object.freeze([]);
type ForegroundAgentRegistry = ResolvedContributionRegistry & Readonly<{
  foregroundCredentialRefusal?: 'stored_session' | 'api_token';
}>;

let mergedAgentCommandRegistryPromise: Promise<ForegroundAgentRegistry> | null = null;
let mergedAgentCommandRegistryRoot: string | undefined;

export function listRegisteredCommandSurfaceEntries(): readonly CommandSurfaceDescriptorInput[] {
  const staticRoots = new Set(Object.keys(staticCommandDescriptors));
  return Object.freeze([
    DEFAULT_COMMAND_SURFACE,
    ...Object.keys(staticCommandDescriptors).flatMap((root) => (
      mutableCommandSurfaceEntries[root] ? [mutableCommandSurfaceEntries[root]] : []
    )),
    ...Object.entries(mutableCommandSurfaceEntries).flatMap(([root, surface]) => (
      staticRoots.has(root) ? [] : [surface]
    )),
  ]);
}

type AgentCommandCatalog = Pick<ResolvedContributionRegistry, 'agentDefinitionsById' | 'catalogEntriesById' | 'pluginEnablementById'
  | 'unavailableAgentPluginsByBackendId'>;

function syncAgentCommandRegistryFromCatalogSnapshot(registry: AgentCommandCatalog): void {
  for (const key of dynamicAgentCommandKeys) {
    delete mutableCommandRegistry[key];
    delete mutableCommandPolicies[key];
    delete mutableCommandSurfaceEntries[key];
  }
  dynamicAgentCommandKeys.clear();

  const agentEntries = Object.values(registry.catalogEntriesById)
    .filter((entry) => Boolean(entry.getCliCommandHandler))
    .map((entry) => ({ ...entry, title: registry.agentDefinitionsById.get(entry.id)?.runtimeSpec?.title }));

  for (const entry of resolveAdmittedAgentCommandMetadata(agentEntries, dynamicActionCommandKeys)) {
    if (!entry.getCliCommandHandler) continue;
    mutableCommandRegistry[entry.cliSubcommand] = async (context) => {
      const handler = await entry.getCliCommandHandler!();
      await handler(context);
    };
    if (entry.cliCommandPolicy) {
      mutableCommandPolicies[entry.cliSubcommand] = entry.cliCommandPolicy;
    } else {
      delete mutableCommandPolicies[entry.cliSubcommand];
    }
    mutableCommandSurfaceEntries[entry.cliSubcommand] = projectAgentCommandSurface(entry);
    dynamicAgentCommandKeys.add(entry.cliSubcommand);
  }
}

export function synchronizePluginCommandContributions(registry: ResolvedContributionRegistry): void {
  for (const key of dynamicPluginCommandKeys) {
    delete mutableCommandRegistry[key];
    delete mutableCommandPolicies[key];
    delete mutableCommandSurfaceEntries[key];
  }
  dynamicPluginCommandKeys.clear();

  const reservedRoots = new Set<string>([
    ...Object.keys(staticCommandRegistry),
    ...dynamicAgentCommandKeys,
    // A root the Action catalog owns is reserved for the same reason a static
    // root is: one admitted owner per path, decided here rather than at dispatch.
    ...dynamicActionCommandKeys,
  ]);
  for (const action of registry.actions) {
    const cli = action.admittedTarget?.declaration.cli;
    for (const path of cli ? [cli.path, ...(cli.aliases ?? [])] : []) {
      const root = path[0];
      if (root && isStaticCommandSurfaceReserved(root)) reservedRoots.add(root);
    }
  }
  const projection = resolvePluginCommandProjection({ registry, reservedRoots });
  dynamicPluginCompletionPaths = Object.freeze(projection.commands
    .filter((command) => command.status === 'available')
    .map((command) => Object.freeze([...command.path])));
  dynamicPluginCommandTmuxEntries = Object.freeze(projection.commands.map((command) => Object.freeze({
    path: command.path,
    mode: command.tmux,
    available: command.status === 'available',
  })));
  dynamicPluginCommandSources = Object.freeze({ registry, projection });

  for (const root of projection.roots) {
    mutableCommandRegistry[root] = lazyPluginCommandHandler(root);
    mutableCommandPolicies[root] = undefined;
    const rootHelpEntry = projection.rootHelpEntries.find((entry) => entry.command === root);
    mutableCommandSurfaceEntries[root] = rootHelpEntry ?? { command: root, allowTmux: false };
    dynamicPluginCommandKeys.add(root);
  }
}

const dynamicActionCommandKeys = new Set<string>();
const compiledActionCliCommandCache = new Map<string, CompiledActionCliCommand | null>();

/**
 * The compiled Action command paths this registry admits, plus the root entries
 * they need.
 *
 * There is no second path map: Action paths, plugin paths and static roots are
 * resolved by the same collision rules here. An Agent or plugin root owns its
 * whole subtree, so a declared Action path underneath one is not admitted; every
 * other declared path is admitted, and a leaf under an existing static root wins
 * only for its exact spelling while the root handler keeps everything else.
 *
 * Claims the roots the Action catalog owns during static registry setup,
 * before dispatch can mistake them for Agent or plugin commands. Agent and
 * plugin synchronization therefore see the Action roots as reserved. This
 * reads only the generated root reservations. The generator validates the
 * complete path set, and field compilation stays with the matched command.
 */
function registerActionCliRoots(): void {
  for (const root of Object.keys(BUNDLED_ACTION_CLI_COMMAND_ROOTS)) {
    dynamicActionCommandKeys.add(root);
    if (Object.prototype.hasOwnProperty.call(mutableCommandRegistry, root)) continue;
    mutableCommandRegistry[root] = lazyActionCliRootHandler(root);
    mutableCommandSurfaceEntries[root] = projectActionCommandSurface(root);
  }
}

async function compileSingleActionCliCommand(
  matched: Readonly<{ actionId: string; path: readonly string[] }>,
): Promise<CompiledActionCliCommand | null> {
  const cacheKey = `${matched.actionId}\0${matched.path.join('\0')}`;
  if (compiledActionCliCommandCache.has(cacheKey)) {
    return compiledActionCliCommandCache.get(cacheKey) ?? null;
  }
  const [{ compileActionCliCommands }, { loadActionSpecAsync }] = await Promise.all([
    import('@/cli/actions/compileSingleCommand'),
    import('@happier-dev/protocol/actions/actionSpecsAsync'),
  ]);
  const spec = await loadActionSpecAsync(matched.actionId);
  const binding = spec?.cli?.commands?.find((candidate) => (
    candidate.path.length === matched.path.length
    && candidate.path.every((segment, index) => segment === matched.path[index])
  ));
  if (!spec || !binding) {
    compiledActionCliCommandCache.set(cacheKey, null);
    return null;
  }
  const compiled = compileActionCliCommands([{ spec, binding }]);
  assertActionCommandPathsFitStaticRegistry(compiled);
  const result = compiled[0] ?? null;
  compiledActionCliCommandCache.set(cacheKey, result);
  return result;
}

/** Command-path words, stopping at the first option token. */
function readLeadingCommandWords(args: readonly string[]): readonly string[] {
  const words: string[] = [];
  for (const token of args) {
    if (token.startsWith('-')) break;
    words.push(token);
  }
  return words;
}

/**
 * The compiled Action command this argv names, or `null` when a dedicated
 * command owns the path. Dispatch consults this before the root handler so a
 * migrated leaf reaches its canonical Action, while every unmigrated spelling
 * still falls through to its existing owner.
 */
export async function resolveAdmittedActionCliCommand(
  args: readonly string[],
): Promise<CompiledActionCliCommand | null> {
  if (isDeploymentCiStepCommand(args)) return null;
  // The generated native bridge calls the Session tool by name through the dedicated command.
  if (args[0] === 'tools' && args[1] === 'call'
    && resolveShellBridgeActionSurfaceV1(argvBeforeOptionTerminator(args)) === 'agent') return null;
  const invokedWords = readLeadingCommandWords(args);
  if (invokedWords.length === 0) return null;
  const legacyMachineList = invokedWords[0] === 'machine' && invokedWords[1] === 'list';
  const words = legacyMachineList ? ['machines', ...invokedWords.slice(1)] : invokedWords;
  const root = words[0]!;
  if (dynamicAgentCommandKeys.has(root) || dynamicPluginCommandKeys.has(root)) return null;
  if (!Object.hasOwn(BUNDLED_ACTION_CLI_COMMAND_ROOTS, root)) return null;
  const route = BUNDLED_ACTION_CLI_COMMAND_ROOTS[root]!;
  if (route.secondWords && !route.secondWords.includes(words[1] ?? '')) return null;
  const { BUNDLED_ACTION_CLI_COMMAND_PATHS } = await import('@/plugins/projection/registry/sources/generatedBundledActionCliCommandPaths');
  const matched = findActionCliCommandPattern(words, BUNDLED_ACTION_CLI_COMMAND_PATHS);
  if (!matched) return null;
  const matchedRoot = matched.path[0];
  if (matchedRoot === undefined || dynamicAgentCommandKeys.has(matchedRoot) || dynamicPluginCommandKeys.has(matchedRoot)) return null;
  const command = await compileSingleActionCliCommand(matched);
  // Preserve the invoked spelling for the released envelope and usage text.
  return command && legacyMachineList ? { ...command, path: ['machine', 'list'] } : command;
}

export async function resolveCommandCompletionCandidates(
  words: readonly string[],
  options: Readonly<{
    resolveDynamicOptions?: import('@/cli/actions/commandCompletion').ActionCliDynamicOptionsResolver;
    resolveDynamicActionDefinition?: (
      actionId: string,
      argv: readonly string[],
    ) => Promise<ActionDefinitionV1 | null>;
    /** Admitted listing declarations never install executable handlers. */
    declarations?: Readonly<{
      paths: readonly (readonly string[])[];
      pluginSources: Readonly<{ registry: PluginCommandActionInputRegistry; projection: PluginCommandProjection }>;
    }>;
  }> = {},
): Promise<readonly string[]> {
  const prefix = words.at(-1) ?? '';
  const committed = words.length > 0 ? words.slice(0, -1) : [];
  const candidates = new Set<string>();
  const { BUNDLED_ACTION_CLI_COMMAND_PATHS } = await import('@/plugins/projection/registry/sources/generatedBundledActionCliCommandPaths');
  const actionPaths = options.declarations
    ? BUNDLED_ACTION_CLI_COMMAND_PATHS
    : committed.length > 0
      ? (dynamicAgentCommandKeys.has(committed[0]!) || dynamicPluginCommandKeys.has(committed[0]!)
        ? Object.freeze([])
        : BUNDLED_ACTION_CLI_COMMAND_PATHS)
      : (dynamicAgentCommandKeys.size === 0 && dynamicPluginCommandKeys.size === 0
        ? BUNDLED_ACTION_CLI_COMMAND_PATHS
        : BUNDLED_ACTION_CLI_COMMAND_PATHS.filter((command) => (
          !dynamicAgentCommandKeys.has(command.path[0]!) && !dynamicPluginCommandKeys.has(command.path[0]!)
        )));
  for (const candidate of resolveActionCliCommandPathCompletionCandidates({ commands: actionPaths, committed, prefix })) candidates.add(candidate);
  const matchedAction = findActionCliCommandPattern(committed, actionPaths);
  let actionCommands: readonly CompiledActionCliCommand[] = [];
  if (matchedAction) {
    const compiled = await compileSingleActionCliCommand(matchedAction);
    actionCommands = compiled ? [compiled] : [];
  }
  const allPaths: readonly (readonly string[])[] = options.declarations?.paths ?? [
    ...Object.keys(mutableCommandRegistry).map((command) => [command] as const),
    ...dynamicPluginCompletionPaths,
  ];
  for (const candidate of resolveCommandPathCompletionCandidates(allPaths, words)) candidates.add(candidate);
  const genericAction = Boolean(options.resolveDynamicActionDefinition && committed[0] === 'actions' && committed[1] === 'invoke' && committed[2]);
  const completion = actionCommands.length > 0 || genericAction ? await import('@/cli/actions/commandCompletion') : null;

  // `actions invoke` is intentionally a dynamic generic workflow, not a
  // friendly command path. Once its exact Action id is known, completion uses
  // the same caller fields and transport syntax as execution.
  if (
    completion && options.resolveDynamicActionDefinition
    && committed[0] === 'actions'
    && committed[1] === 'invoke'
    && typeof committed[2] === 'string'
  ) {
    try {
      const { resolveInvokeCompletionTarget } = await import('@/cli/commands/actions');
      const resolved = await resolveInvokeCompletionTarget(committed[2], committed, options.resolveDynamicActionDefinition);
      if (resolved) {
        const input = {
          target: resolved.target,
          committed: committed.slice(3),
          prefix,
          cliOwnedFlags: resolved.cliOwnedFlags,
        };
        const invokeCandidates = options.resolveDynamicOptions
          ? await completion.resolveActionCliInputCompletionCandidatesWithDynamicOptions({
              ...input,
              actionId: resolved.actionId,
              resolveDynamicOptions: options.resolveDynamicOptions,
            })
          : completion.resolveActionCliInputCompletionCandidates(input);
        for (const candidate of invokeCandidates) candidates.add(candidate);
        if (!input.committed.includes('--')) {
          for (const flag of resolved.transportFlags) {
            if (prefix === '' || flag.startsWith(prefix)) candidates.add(flag);
          }
        }
      }
    } catch {
      // Completion is advisory. Discovery/authentication/connectivity failures
      // retain static candidates and never reinterpret availability.
    }
  }
  const staticActionCandidates = completion?.resolveCompiledActionCliCompletionCandidates({
    committed,
    prefix,
    commands: actionCommands,
  }) ?? [];
  for (const candidate of staticActionCandidates) {
    candidates.add(candidate);
  }
  if (completion && options.resolveDynamicOptions) {
    try {
      for (const candidate of await completion.resolveCompiledActionCliCompletionCandidatesWithDynamicOptions({
        committed,
        prefix,
        commands: actionCommands,
        resolveDynamicOptions: options.resolveDynamicOptions,
      })) {
        candidates.add(candidate);
      }
    } catch {
      // Completion is advisory. Authentication, connectivity, and option-source
      // failures retain the compiler's static candidates rather than breaking
      // the user's shell or inventing a local options registry.
    }
  }
  for (const candidate of await readPluginCommandCompletionCandidates(
    committed,
    prefix,
    options.resolveDynamicOptions,
    options.declarations?.pluginSources,
  )) {
    candidates.add(candidate);
  }
  return Object.freeze([...candidates].sort());
}

export function resolvePluginCommandTmux(args: readonly string[]): Readonly<
  { mode: 'inherit' | 'required'; path: readonly string[] } | { mode: 'forbidden' }
> | null {
  const path: string[] = [];
  for (const token of args) {
    // Plugin command declarations own a fixed path and expose Action input as
    // options. Once options begin, their values cannot become command words.
    if (token.startsWith('-')) break;
    path.push(token);
  }
  const exact = dynamicPluginCommandTmuxEntries.filter((entry) => (
    entry.path.length === path.length
    && entry.path.every((segment, index) => path[index] === segment)
  ));
  if (exact.length === 0) return null;
  const entry = exact[0]!;
  if (exact.length !== 1 || !entry.available || entry.mode === 'forbidden') return { mode: 'forbidden' };
  return { mode: entry.mode, path: entry.path };
}

registerActionCliRoots();

export const commandRegistry: Readonly<Record<string, CommandHandler>> = mutableCommandRegistry;

export function findCommandDispatchDescriptor(command: string): CommandDispatchDescriptor | null {
  const handler = mutableCommandRegistry[command];
  if (!handler) return null;
  const policy = mutableCommandPolicies[command];
  return Object.freeze({
    id: command,
    command,
    handler,
    ...(policy ? { policy } : {}),
  });
}

export function resolveCommandDispatchRegistry(): CommandDispatchRegistry {
  return createCommandDispatchRegistry(
    Object.keys(mutableCommandRegistry).map((command) => findCommandDispatchDescriptor(command)!),
  );
}

export async function loadAdmittedRunnerAgentCommandCatalog(bootstrapFilePath: string): Promise<AgentCommandCatalog> {
  const [{ readRunnerAgentSessionBootstrap }, { projectManifestAgentContribution }] = await Promise.all([
    import('@/agent/runtime/session/process/runnerAgentSessionBootstrap'),
    import('@/plugins/projection/registry/projectManifestAgentContribution'),
  ]);
  const { descriptor } = await readRunnerAgentSessionBootstrap(bootstrapFilePath);
  if (!descriptor.agentDeclaration) throw new Error('Runner Agent declaration is unavailable');
  // The receiving daemon already admitted this declaration. The runner needs only
  // its Agent view for command selection and keeps the launch's runtime authority.
  const agent = projectManifestAgentContribution({
    ...descriptor.agentDeclaration,
    pluginId: descriptor.pluginId,
    sessionRuntimeId: descriptor.backendId,
  });
  const catalog = {
    agentDefinitionsById: new Map([[agent.id, agent]]),
    catalogEntriesById: agent.catalogEntry ? { [agent.id]: agent.catalogEntry } : {},
  } satisfies AgentCommandCatalog;
  syncAgentCommandRegistryFromCatalogSnapshot(catalog);
  return catalog;
}

export async function resolveBundledAgentCommandBinding(commandRoot: string | undefined) {
  if (!commandRoot) return undefined;
  const [
    { BUNDLED_FIRST_PARTY_PLUGIN_COMMAND_METADATA },
    { BUNDLED_FIRST_PARTY_AGENT_REGISTRATION_BINDINGS },
  ] = await Promise.all([
    import('@/plugins/projection/registry/sources/generatedBundledPluginManifests'),
    import('@/plugins/projection/registry/sources/generatedBundledPlugins'),
  ]);
  const bundledCommands = BUNDLED_FIRST_PARTY_PLUGIN_COMMAND_METADATA.flatMap(plugin =>
    plugin.agents.filter(agent => agent.cliSubcommand === commandRoot)
      .map(agent => ({ pluginId: plugin.pluginId, localId: agent.id })));
  return BUNDLED_FIRST_PARTY_AGENT_REGISTRATION_BINDINGS.find(binding => binding.registrationFamily === 'agents'
    && bundledCommands.some(command => command.pluginId === binding.identity.pluginId && command.localId === binding.identity.localId));
}

/** The local declaration supplies command syntax. The daemon owns foreground admission. */
export async function findBundledAgentCommandForRunningDaemon(commandRoot: string): Promise<CommandDispatchDescriptor | null> {
  const bundled = await resolveBundledAgentCommandBinding(commandRoot);
  if (!bundled) return null;
  const { hasCompatibleDaemonControlPublication } = await import('@/daemon/ownership/evaluateCurrentDaemonOwner');
  if (!await hasCompatibleDaemonControlPublication()) return null;
  const { readAgentCatalogSnapshot } = await import('@/agent/catalog/snapshot');
  const catalog = readAgentCatalogSnapshot({ pluginId: bundled.identity.pluginId });
  const agent = catalog.agentDefinitionsById.get(bundled.implementationOwnerId);
  if (!agent?.catalogEntry) return null;
  const entry = resolveAdmittedAgentCommandMetadata(
    [{ ...agent.catalogEntry, title: agent.runtimeSpec?.title }],
    dynamicActionCommandKeys,
  ).find(candidate => candidate.cliSubcommand === commandRoot);
  if (!entry?.getCliCommandHandler) return null;
  const getHandler = entry.getCliCommandHandler;
  return {
    id: commandRoot,
    command: commandRoot,
    handler: async context => (await getHandler())(context),
    ...(entry.cliCommandPolicy ? { policy: entry.cliCommandPolicy } : {}),
  };
}

export async function ensureMergedAgentCommandRegistryLoaded(params: Readonly<{
  happyHomeDir?: string;
  commandRoot?: string;
  signal?: AbortSignal;
}> = {}): Promise<ForegroundAgentRegistry> {
  if (mergedAgentCommandRegistryPromise) {
    const pendingRoot = mergedAgentCommandRegistryRoot;
    const registry = await mergedAgentCommandRegistryPromise;
    if (pendingRoot === undefined || pendingRoot === params.commandRoot) return registry;
  }
  const pending = (async () => {
    const [
      { configuration },
      { resolveMergedContributionRegistry },
      bundledAgent,
      { parseQualifiedPluginContributionKey },
    ] = await Promise.all([
      import('@/configuration'),
      import('@/plugins/projection/registry/createResolvedContributionRegistry'),
      resolveBundledAgentCommandBinding(params.commandRoot),
      import('@happier-dev/protocol/plugins/contribution-identity'),
    ]);
    // Explicit ephemeral merged snapshot for the standalone CLI command
    // surface: it feeds only this command registry and is never written back
    // into any shared registry authority.
    // Bundled command hints carry the manifest's local identity. The registration
    // binding selects the canonical Agent during admission.
    const agentIdentity = bundledAgent?.identity
      ?? (params.commandRoot ? parseQualifiedPluginContributionKey(params.commandRoot) ?? undefined : undefined);
    // Keep exact and fallback discovery on the same invocation sign-in. Only the
    // standalone CLI owns this read; daemon and Action census callers keep theirs.
    let credentials: Promise<StoredCredentials | null> | undefined;
    const readCredentials = () => credentials ??= (async () => {
      const { readStoredCredentials } = await import('@/persistence');
      const current = await readStoredCredentials();
      if (!current?.refreshCredential) return current;
      const { renewCredentialForActionInvocation } = await import('@/auth/refreshStoredCredentials');
      return await renewCredentialForActionInvocation(configuration.activeServerId, current, { signal: params.signal });
    })();
    const registryInput = { happyHomeDir: params.happyHomeDir ?? configuration.happyHomeDir,
      accountStorageDependencies: { readCredentials }, signal: params.signal };
    let registry = await resolveMergedContributionRegistry({ ...registryInput, agentIdentity });
    if (agentIdentity && registry) {
      // Generated paths select demand, never executable rights. The selected
      // manifest still goes through the ordinary admission and Agent projector.
      syncAgentCommandRegistryFromCatalogSnapshot(registry);
      if (params.commandRoot && isAgentCliCommandRoot(params.commandRoot)) return registry;
      const selected = bundledAgent && registry.pluginEnablementById?.[bundledAgent.identity.pluginId];
      const cause = selected?.unavailableCause;
      // Other Action refusals can also return 403. Only Home's explicit
      // invalid-bearer response settles the foreground sign-in here.
      if (selected?.unavailableCode === 'plugin_account_census_failed' && cause?.httpStatus === 401 && cause.errorCode === 'invalid_token') {
        const used = await credentials;
        if (used?.credentialProvenance === 'api_token') return { ...registry, foregroundCredentialRefusal: 'api_token' as const };
        if (used?.credentialProvenance === 'stored_session' && !used.requesterSessionCredentialScope) {
          const { readRestrictedMachineCredentialScope } = await import('@/auth/readRestrictedMachineCredentialScope');
          if (readRestrictedMachineCredentialScope(used.token) === undefined) {
            return { ...registry, foregroundCredentialRefusal: 'stored_session' as const };
          }
        }
      }
      // A qualified command spelling is only a selection hint. If no admitted
      // Agent owns it, preserve ordinary Action/plugin-command discovery.
      registry = await resolveMergedContributionRegistry(registryInput);
    }
    // Some command-registry harnesses intentionally replace only the Agent catalog boundary.
    // Production always resolves the merged snapshot; absent snapshots cannot admit plugin roots.
    // Static setup already claimed Action-owned roots, so Agent and plugin
    // synchronization see the complete reservation set. Compilation stays deferred until
    // an Action invocation or completion needs the admitted command fields.
    if (registry) {
      syncAgentCommandRegistryFromCatalogSnapshot(registry);
      synchronizePluginCommandContributions(registry);
    }
    return registry;
  })();
  mergedAgentCommandRegistryPromise = pending;
  mergedAgentCommandRegistryRoot = params.commandRoot;
  try {
    return await pending;
  } finally {
    if (mergedAgentCommandRegistryPromise === pending) {
      mergedAgentCommandRegistryPromise = null;
      mergedAgentCommandRegistryRoot = undefined;
    }
  }
}
