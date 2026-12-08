import { staticCommandDescriptors } from './commandDescriptors';
import { ensureWindowsUtf8CodePage } from '@/utils/platform/windows/ensureWindowsUtf8CodePage';
import { installConsoleWriteErrorGuards, shouldInstallConsoleWriteErrorGuards } from '@/utils/writeConsoleBestEffort';
import { takeCliApiTokenEnvironmentFrom } from '@/auth/cliApiTokenEnvironmentCore';
import { argvBeforeOptionTerminator, isFamilyHelpRequest } from './processArgs';
import { BUNDLED_ACTION_CLI_COMMAND_ROOTS } from '@/plugins/projection/registry/sources/generatedBundledPluginManifests';
import { resolveCliHappyHomeDir } from '@/configuration/resolveCliHappyHomeDir';
import { printJsonEnvelope, wantsJson } from './output/jsonEnvelope';

async function prepareBundledAgentHelp(
  args: readonly string[],
  happyHomeDir: string,
  declarations: Awaited<ReturnType<typeof import('./rootHelp').resolveReadOnlyHelpDeclarations>>,
): Promise<(() => void) | null> {
  const flag = args[1];
  if (declarations.hasInstalledAuthority || args.length !== 2 || (flag !== '--help' && flag !== '-h')) return null;
  const agent = declarations.agents.find((entry) => entry.cliSubcommand === args[0]);
  if (!agent) return null;
  const [{ resolveCliAgentHelpRows }, { resolveAgentCliLaunchSpecForRuntime }] = await Promise.all([
    import('./helpDeclarationFacts'), import('@/packagedRuntime/managedTools/agentCliLaunchSpec'),
  ]);
  const row = (await resolveCliAgentHelpRows(happyHomeDir, declarations)).find((candidate) =>
    candidate.identity?.pluginId === agent.pluginId && candidate.identity.localId === agent.id);
  if (!row?.runtimeSpec) return null;
  const launch = resolveAgentCliLaunchSpecForRuntime(row.runtimeSpec);
  if (!launch) return null;
  const [{ renderRootHelpText }, { renderProviderSessionHelpText }, { spawnProviderCliPassthrough }] = await Promise.all([
    import('./rootHelpText'), import('./providerSessionHelpText'), import('./spawnProviderCliPassthrough'),
  ]);
  return () => {
    console.log(renderProviderSessionHelpText(renderRootHelpText(declarations.entries), row.id));
    spawnProviderCliPassthrough({ launch, providerArgs: [flag], processEnv: process.env, cwd: process.cwd() });
  };
}

/** Help references live beside the command registration, never in an alternate registry. */
export async function tryPrintFamilyHelp(args: readonly string[]): Promise<boolean> {
  if (!isFamilyHelpRequest(args)) return false;
  const descriptor = staticCommandDescriptors[args[0] ?? ''];
  const help = descriptor?.help;
  const root = args[0] ?? '';
  const actionRoute = Object.hasOwn(BUNDLED_ACTION_CLI_COMMAND_ROOTS, root) ? BUNDLED_ACTION_CLI_COMMAND_ROOTS[root] : undefined;
  const controls = argvBeforeOptionTerminator(args);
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
    const happyHomeDir = resolveCliHappyHomeDir(process.env);
    const { resolveReadOnlyHelpDeclarations } = await import('./rootHelp');
    const declarations = await resolveReadOnlyHelpDeclarations(happyHomeDir);
    agentHelp = await prepareBundledAgentHelp(args, happyHomeDir, declarations);
    if (!agentHelp) {
      pluginHelp = await (await import('./pluginCommandHelp')).resolveReadOnlyPluginCommandHelp(args, happyHomeDir, declarations);
    }
    if (!agentHelp && pluginHelp === null) return false;
  }
  ensureWindowsUtf8CodePage();
  if (shouldInstallConsoleWriteErrorGuards({ processVersions: process.versions })) installConsoleWriteErrorGuards();
  takeCliApiTokenEnvironmentFrom(process.env);
  if (agentHelp) {
    agentHelp();
    return true;
  }
  if (pluginHelp !== null) {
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
