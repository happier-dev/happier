import { logger } from '@/ui/logger';
import type { TerminalRuntimeFlags } from '@/terminal/runtime/terminalRuntimeFlags';
import { commandRegistry } from '@/cli/commandRegistry';
import { buildRootHelpText } from '@/cli/buildRootHelpText';
import { isTmuxAllowedCommand } from '@/cli/commandSurfaceManifest';
import { AGENTS, requireCatalogEntry } from '@/backends/catalog';
import { DEFAULT_CATALOG_AGENT_ID } from '@/backends/types';
import { partitionProviderSessionArgs } from '@/cli/providerSessionArgPartition';
import type { CommandContext, CommandHandler } from '@/cli/commandRegistry';
import { prepareProfileSessionStart } from '@/cli/profileDefaultAgentRouting';
import { resolveInheritedHerdrRuntime } from '@/terminal/runtime/inheritedHerdrRuntime';
import { applyDaemonAutostartEnvForInvocation } from '@/daemon/ensureDaemon';
import { applyEphemeralServerSelectionFromPrefixArgs } from '@/server/serverSelection';
import packageJson from '../../package.json';
import { fail } from '@happier-dev/cli-common/output';
import { argvBeforeOptionTerminator, readRootPromptFlag, type RootPromptFlagResult } from '@/cli/commands/shared/argvFlags';

function applySessionInvocationEnvironment(command: string | undefined, args: string[]): void {
  const entry = Object.values(AGENTS).find((candidate) => candidate?.cliSubcommand === command);
  applyDaemonAutostartEnvForInvocation({
    args,
    env: process.env,
    autostartInInteractiveTerminal: entry?.autostartDaemonInInteractiveTerminal,
  });
}

/**
 * The one command an unknown word is a single typo of, or null. Aliases that share a
 * handler count once and answer with their shortest name. Only a one-edit match is
 * offered: a looser match on a short word ("help" → "self") sends a retrying caller
 * somewhere it never meant to go.
 */
function findClosestCommand(word: string): string | null {
  const lowered = word.toLowerCase();
  if (lowered === 'help') return '--help';
  if (lowered === 'version') return '--version';

  const groups = new Map<CommandHandler, string[]>();
  for (const [name, handler] of Object.entries(commandRegistry)) {
    groups.set(handler, [...(groups.get(handler) ?? []), name]);
  }
  const closest = [...groups.values()]
    .map((names) => ({
      name: [...names].sort((a, b) => a.length - b.length || a.localeCompare(b))[0],
      distance: Math.min(...names.map((name) => editDistance(lowered, name.toLowerCase()))),
    }))
    .filter((group) => group.distance === 1);
  return closest.length === 1 ? closest[0].name : null;
}

function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 1) return 2;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[b.length];
}

export async function dispatchCli(params: Readonly<{
  args: string[];
  terminalRuntime: TerminalRuntimeFlags | null;
  rawArgv: string[];
}>): Promise<void> {
  let args = [...params.args];
  const { terminalRuntime, rawArgv } = params;

  // Handle top-level version requests before backend resolution/auth flows.
  if (args.length === 1 && (args[0] === '--version' || args[0] === '-v')) {
    console.log(packageJson.version);
    return;
  }
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    console.log(buildRootHelpText());
    return;
  }

  // If --version is passed - do not log, its likely daemon inquiring about our version
  if (!args.includes('--version')) {
    logger.debug('Starting happy CLI with args: ', rawArgv);
  }

  try {
    args = await applyEphemeralServerSelectionFromPrefixArgs(args);
  } catch (error) {
    console.error(fail(error instanceof Error ? error.message : String(error)));
    process.exit(1);
    return;
  }

  // A first word that is neither a flag nor a registered command has nowhere to go. Treating
  // it as a prompt turned every mistyped or retired command into a new managed session.
  const firstToken = args[0];
  if (firstToken && !firstToken.startsWith('-') && !Object.hasOwn(commandRegistry, firstToken)) {
    const suggestion = findClosestCommand(firstToken);
    console.error(fail(`Unknown command "${firstToken}". Run 'happier --help' to list commands.`));
    if (suggestion) console.error(`Did you mean "${suggestion}"?`);
    console.error('To start a session with a prompt: happier --prompt "<text>"');
    process.exit(1);
    return;
  }

  // Check if first argument is a subcommand
  const subcommand = args[0];

  // On the root default-agent path, --prompt is a Happier flag. It is validated here so a bad
  // value fails before the tmux launcher opens a window; the flag itself stays in `args` for the
  // agent handler (and, across a tmux launch, for this same read in the child process).
  let rootPrompt: RootPromptFlagResult | null = null;
  if (!commandRegistry[subcommand ?? '']) {
    rootPrompt = readRootPromptFlag(args);
    if (!rootPrompt.ok) {
      console.error(fail(rootPrompt.error));
      process.exit(1);
      return;
    }
  }

  // Headless tmux launcher (CLI flow)
  const optionArgs = argvBeforeOptionTerminator(args);
  if (optionArgs.includes('--tmux')) {
    // If user is asking for help/version, don't start a session.
    if (optionArgs.includes('-h') || optionArgs.includes('--help') || optionArgs.includes('-v') || optionArgs.includes('--version')) {
      const idx = args.indexOf('--tmux');
      if (idx !== -1) args.splice(idx, 1);
    } else {
      if (subcommand && !isTmuxAllowedCommand(subcommand)) {
        console.error(fail('--tmux can only be used when starting a session.'));
        process.exit(1);
        return;
      }

      try {
        // Implicit profile selection belongs to the child session invocation; do
        // not turn its fallback into an explicit inherited daemon preference.
        if (subcommand && commandRegistry[subcommand]) applySessionInvocationEnvironment(subcommand, args);
        const { startHappyHeadlessInTmux } = await import('@/terminal/tmux/startHappyHeadlessInTmux');
        await startHappyHeadlessInTmux(args);
      } catch (error) {
        console.error(fail(error instanceof Error ? error.message : 'Unknown error'));
        if (process.env.DEBUG) {
          console.error(error);
        }
        process.exit(1);
      }
      return;
    }
  }
  let command = subcommand;
  let sessionStart: CommandContext['sessionStart'];
  if (!commandRegistry[command ?? '']) {
    const parsed = partitionProviderSessionArgs({ args });
    if (parsed.profileQuery && !parsed.helpRequested && !parsed.versionRequested) {
      const prepared = await prepareProfileSessionStart({
        profileQuery: parsed.profileQuery,
        startedBy: parsed.startedBy,
        refreshRequested: parsed.refreshSettings,
      });
      sessionStart = prepared.sessionStart;
      const target = prepared.backendTarget;
      // Only the default agent's handler delivers a root --prompt; any other routed target
      // must refuse it here rather than pass an unknown option to the vendor CLI.
      const promptUnsupportedFor = target?.kind === 'configuredAcpBackend'
        ? `backend "${target.backendId}"`
        : target?.kind === 'builtInAgent'
          && requireCatalogEntry(target.agentId).cliSubcommand !== requireCatalogEntry(DEFAULT_CATALOG_AGENT_ID).cliSubcommand
          ? `agent "${target.agentId}"`
          : null;
      if (rootPrompt?.applied && promptUnsupportedFor) {
        console.error(fail(
          `--prompt is not supported for ${promptUnsupportedFor} selected by the launch profile. `
          + 'Only the default agent takes a first prompt. Start it without --prompt.',
        ));
        process.exit(1);
        return;
      }
      if (target?.kind === 'configuredAcpBackend') {
        command = 'acp-catalog';
        args = ['acp-catalog', '--backend', target.backendId, ...args];
      } else if (target?.kind === 'builtInAgent') {
        command = requireCatalogEntry(target.agentId).cliSubcommand;
      }
    }
  }
  applySessionInvocationEnvironment(command, args);
  const commandHandler = command ? commandRegistry[command] : undefined;
  if (commandHandler) {
    const startsSession = command === 'resume' || command === 'acp-catalog'
      || Object.values(AGENTS).some((entry) => entry?.cliSubcommand === command);
    await commandHandler({
      args,
      rawArgv,
      ...(sessionStart ? { sessionStart } : {}),
      terminalRuntime: startsSession
        ? await resolveInheritedHerdrRuntime({ terminalRuntime, env: process.env })
        : terminalRuntime,
    });
    return;
  }

  const defaultEntry = requireCatalogEntry(DEFAULT_CATALOG_AGENT_ID);
  if (!defaultEntry.getCliCommandHandler) {
    throw new Error(`Default agent '${DEFAULT_CATALOG_AGENT_ID}' has no CLI command handler registered`);
  }
  const defaultHandler = await defaultEntry.getCliCommandHandler();
  await defaultHandler({
    args,
    rawArgv,
    ...(sessionStart ? { sessionStart } : {}),
    terminalRuntime: await resolveInheritedHerdrRuntime({ terminalRuntime, env: process.env }),
  });
}
