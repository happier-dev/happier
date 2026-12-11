import { staticCommandDescriptors } from './commandDescriptors';
import { ensureWindowsUtf8CodePage } from '@/utils/platform/windows/ensureWindowsUtf8CodePage';
import { installConsoleWriteErrorGuards, shouldInstallConsoleWriteErrorGuards } from '@/utils/writeConsoleBestEffort';
import { takeCliApiTokenEnvironmentFrom } from '@/auth/cliApiTokenEnvironmentCore';
import { argvBeforeOptionTerminator, isFamilyHelpRequest } from './processArgs';

async function prepareBundledAgentHelp(
  args: readonly string[],
  happyHomeDir: string,
  declarations: Awaited<ReturnType<typeof import('./rootHelp').resolveReadOnlyHelpDeclarations>>,
  options: Readonly<{ allowDefaultAgentFallback?: boolean }> = {},
): Promise<(() => void) | null> {
  if (declarations.hasInstalledAuthority) return null;
  if (!args.some((arg) => arg === '--help' || arg === '-h')) return null;
  if (!args.every((arg) => arg === '--help' || arg === '-h' || (arg.length > 0 && !arg.startsWith('-')))) return null;
  const explicitAgent = declarations.agents.find((entry) => entry.cliSubcommand === args[0]);
  let agent = explicitAgent;
  let providerArgs: readonly string[];
  if (explicitAgent) {
    providerArgs = args.slice(1);
  } else {
    if (!options.allowDefaultAgentFallback) return null;
    if (declarations.entries.some((entry) => entry.command === args[0])) return null;
    const { DEFAULT_AGENT_ID } = await import('@happier-dev/protocol/agents/defaultAgent');
    agent = declarations.agents.find((entry) => entry.cliSubcommand === DEFAULT_AGENT_ID || entry.id === DEFAULT_AGENT_ID);
    providerArgs = args;
  }
  if (!agent) return null;
  const [{ resolveCliAgentHelpRows }, { resolveAgentCliLaunchSpecForRuntimeAsync }] = await Promise.all([
    import('./helpDeclarationFacts'), import('@/packagedRuntime/managedTools/agentCliLaunchSpecAsync'),
  ]);
  const row = (await resolveCliAgentHelpRows(happyHomeDir, declarations)).find((candidate) =>
    candidate.identity?.pluginId === agent.pluginId && candidate.identity.localId === agent.id);
  if (!row?.runtimeSpec) return null;
  const launch = await resolveAgentCliLaunchSpecForRuntimeAsync(row.runtimeSpec, { processEnv: process.env, cwd: process.cwd() });
  if (!launch) {
    const [{ renderRootHelpText }, { renderProviderSessionHelpText }] = await Promise.all([
      import('./rootHelpText'),
      import('./providerSessionHelpText'),
    ]);
    const agentId = row.id;
    const capitalized = agentId ? `${agentId[0]!.toUpperCase()}${agentId.slice(1)}` : agentId;
    const envKey = `HAPPIER_${row.runtimeSpec.id.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_PATH`;
    const overrideSet = Boolean((process.env[envKey] ?? '').trim());
    const missingMessage = overrideSet
      ? `${capitalized} CLI (${agentId}) is unavailable because ${envKey} is set but does not point to a supported CLI entrypoint. Fix ${envKey} or unset it, then restart the daemon.`
      : `${capitalized} CLI (${agentId}) is not available from any configured source. Install a system install of ${agentId}, use a managed install, or set ${envKey}, then restart the daemon.`;
    return () => {
      console.log(renderProviderSessionHelpText(renderRootHelpText(declarations.entries), agentId));
      console.error(`Error: ${missingMessage}`);
      process.exitCode = 1;
    };
  }
  const [{ renderRootHelpText }, { renderProviderSessionHelpText }, { spawnProviderCliPassthrough }] = await Promise.all([
    import('./rootHelpText'), import('./providerSessionHelpText'), import('./spawnProviderCliPassthrough'),
  ]);
  return () => {
    console.log(renderProviderSessionHelpText(renderRootHelpText(declarations.entries), row.id));
    spawnProviderCliPassthrough({ launch, providerArgs, processEnv: process.env, cwd: process.cwd() });
  };
}

function prepareHelpTerminalEnvironment(): void {
  ensureWindowsUtf8CodePage();
  if (shouldInstallConsoleWriteErrorGuards({ processVersions: process.versions })) installConsoleWriteErrorGuards();
  takeCliApiTokenEnvironmentFrom(process.env);
}

/** Help references live beside the command registration, never in an alternate registry. */
export async function tryPrintFamilyHelp(args: readonly string[]): Promise<boolean> {
  if (!isFamilyHelpRequest(args)) return false;
  const root = args[0] ?? '';
  const descriptor = staticCommandDescriptors[root];
  const help = descriptor?.help;
  const controls = argvBeforeOptionTerminator(args);

  // Direct root help for a static family (e.g. `plugins --help`, `daemon --help`) never collides
  // with a root-level Action command; skip loading the bundled plugin manifest table altogether.
  if (
    help
    && controls.length === 2
    && (controls[1] === '--help' || controls[1] === '-h' || (controls[1] === 'help' && descriptor?.helpSubcommand === true))
  ) {
    prepareHelpTerminalEnvironment();
    await help({ args: [...args], rawArgv: ['happier', ...args], terminalRuntime: null });
    return true;
  }

  const { BUNDLED_ACTION_CLI_COMMAND_ROOTS } = await import('@/plugins/projection/registry/sources/generatedBundledPluginManifests');
  const actionRoute = Object.hasOwn(BUNDLED_ACTION_CLI_COMMAND_ROOTS, root) ? BUNDLED_ACTION_CLI_COMMAND_ROOTS[root] : undefined;
  if (controls[1] === 'help' && !controls.some((arg) => arg === '--help' || arg === '-h')) {
    // Positional roots (send, resume, attach, …) never acquired a `help`
    // subcommand. Only a registered family or an Action namespace owns it.
    const acceptsHelpSubcommand = descriptor
      ? descriptor.helpSubcommand === true
      : actionRoute?.hasRootCommand === false;
    if (!acceptsHelpSubcommand) return false;
  }
  let agentHelp: (() => void) | null = null;
  let pluginHelp: string | null = null;
  if (!help && !actionRoute) {
    const [{ resolveCliHappyHomeDir }, { resolveReadOnlyHelpDeclarations }] = await Promise.all([
      import('@/configuration/resolveCliHappyHomeDir'),
      import('./rootHelp'),
    ]);
    const happyHomeDir = resolveCliHappyHomeDir(process.env);
    const declarations = await resolveReadOnlyHelpDeclarations(happyHomeDir);
    if (declarations.agents.some((entry) => entry.cliSubcommand === root)) {
      agentHelp = await prepareBundledAgentHelp(args, happyHomeDir, declarations);
    } else {
      pluginHelp = await (await import('./pluginCommandHelp')).resolveReadOnlyPluginCommandHelp(args, happyHomeDir, declarations);
      if (pluginHelp === null && !descriptor) {
        agentHelp = await prepareBundledAgentHelp(args, happyHomeDir, declarations, { allowDefaultAgentFallback: true });
      }
    }
    if (!agentHelp && pluginHelp === null) return false;
  }
  prepareHelpTerminalEnvironment();
  if (agentHelp) {
    agentHelp();
    return true;
  }
  if (pluginHelp !== null) {
    const { printJsonEnvelope, wantsJson } = await import('./output/jsonEnvelope');
    if (wantsJson(args)) await printJsonEnvelope({ ok: true, kind: 'plugin_command_help', data: { root: args[0], text: pluginHelp } });
    else console.log(pluginHelp);
    return true;
  }
  const secondWord = controls[1];
  const mayMatchExactAction = Boolean(
    actionRoute
    && (actionRoute.hasRootCommand
      || !actionRoute.secondWords
      || (secondWord !== undefined && !secondWord.startsWith('-') && actionRoute.secondWords.includes(secondWord))),
  );
  if (mayMatchExactAction) {
    const { printPublishedActionCliHelp } = await import('./actions/publishedHelp');
    if (await printPublishedActionCliHelp(args, { exactOnly: true })) return true;
  }
  if (help) {
    await help({ args: [...args], rawArgv: ['happier', ...args], terminalRuntime: null });
    return true;
  }
  if (actionRoute) return await (await import('./actions/publishedHelp')).printPublishedActionCliHelp(args);
  return false;
}
