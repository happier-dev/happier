import { logger } from '@/ui/logger';
import type { TerminalRuntimeFlags } from '@/terminal/runtime/terminalRuntimeFlags';
import { commandRegistry } from '@/cli/commandRegistry';
import { buildRootHelpText } from '@/cli/buildRootHelpText';
import { AGENTS, requireCatalogEntry, type AgentCatalogEntry } from '@/backends/catalog';
import { findImplicitClaudeCliPositional } from '@/backends/claude/cli/flagArity';
import { DEFAULT_CATALOG_AGENT_ID } from '@/backends/types';
import { partitionProviderSessionArgs, type ProviderSessionArgPartitionResult } from '@/cli/providerSessionArgPartition';
import type { CommandContext, CommandHandler } from '@/cli/commandRegistry';
import { prepareProfileSessionStart } from '@/cli/profileDefaultAgentRouting';
import { resolveInheritedHerdrRuntime } from '@/terminal/runtime/inheritedHerdrRuntime';
import { isInteractiveTerminal } from '@/terminal/prompts/promptInput';
import { extractTmuxLaunchFlag } from '@/terminal/tmux/headlessTmuxArgs';
import { applyDaemonAutostartEnvForSession } from '@/daemon/ensureDaemon';
import { applyEphemeralServerSelectionFromPrefixArgs } from '@/server/serverSelection';
import packageJson from '../../package.json';
import { fail } from '@happier-dev/cli-common/output';
import { argvBeforeOptionTerminator, readRootPromptFlag, type RootPromptFlagResult } from '@/cli/commands/shared/argvFlags';

function getCommandHandler(command: string | undefined): CommandHandler | undefined {
  return command && Object.hasOwn(commandRegistry, command) ? commandRegistry[command] : undefined;
}

function findAgentCommand(command: string | undefined) {
  return Object.values(AGENTS).find((entry) => entry?.cliSubcommand === command);
}

function isRegisteredSessionCommand(command: string | undefined, entry: AgentCatalogEntry | undefined): boolean {
  return command === 'resume' || command === 'acp-catalog' || entry !== undefined;
}

function applySessionInvocationEnvironment(entry: AgentCatalogEntry | undefined, args: readonly string[]): void {
  applyDaemonAutostartEnvForSession({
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

  try {
    args = await applyEphemeralServerSelectionFromPrefixArgs(args);
  } catch (error) {
    console.error(fail(error instanceof Error ? error.message : String(error)));
    process.exit(1);
    return;
  }

  const tmux = extractTmuxLaunchFlag(args);
  args = tmux.args;
  const optionArgs = argvBeforeOptionTerminator(args);
  const helpRequested = optionArgs.includes('-h') || optionArgs.includes('--help');
  const versionRequested = optionArgs.includes('-v') || optionArgs.includes('--version');
  if (args.length === 1 && versionRequested) {
    console.log(packageJson.version);
    return;
  }
  if (args.length === 1 && helpRequested) {
    console.log(buildRootHelpText());
    return;
  }

  // If --version is passed - do not log, its likely daemon inquiring about our version
  if (!args.includes('--version')) {
    logger.debug('Starting happy CLI with args: ', rawArgv);
  }

  let command = args[0];
  let commandHandler = getCommandHandler(command);
  let agent = commandHandler ? findAgentCommand(command) : undefined;

  // On the root default-agent path, --prompt is a Happier flag. It is validated here so a bad
  // value fails before the tmux launcher opens a window; the flag itself stays in `args` for the
  // agent handler (and, across a tmux launch, for this same read in the child process).
  let rootPrompt: RootPromptFlagResult | null = null;
  let parsed: ProviderSessionArgPartitionResult | null = null;
  if (!commandHandler) {
    rootPrompt = readRootPromptFlag(args);
    if (!rootPrompt.ok) {
      console.error(fail(rootPrompt.error));
      process.exit(1);
      return;
    }

    parsed = partitionProviderSessionArgs({ args: argvBeforeOptionTerminator(rootPrompt.args) });
    const explicitLaunch = rootPrompt.applied || args.includes('--')
      || parsed.profileQuery || parsed.startedBy || parsed.existingSessionId || parsed.resume;
    let unknownWord: string | null = null;
    if (helpRequested || versionRequested) {
      // A word before an information flag addresses a command, not a session prompt.
      if (command && !command.startsWith('-')) unknownWord = command;
    } else if (!explicitLaunch && (tmux.requested || !isInteractiveTerminal())) {
      unknownWord = findImplicitClaudeCliPositional(parsed.providerArgs);
    }
    if (unknownWord !== null) {
      const suggestion = findClosestCommand(unknownWord);
      console.error(fail(`Unknown command "${unknownWord}". Run 'happier --help' to list commands.`));
      if (suggestion) console.error(`Did you mean "${suggestion}"?`);
      console.error('To start a session with a prompt: happier --prompt "<text>"');
      process.exit(1);
      return;
    }
  }

  if (tmux.requested && !helpRequested && !versionRequested) {
    if (commandHandler && !isRegisteredSessionCommand(command, agent)) {
      console.error(fail('--tmux can only be used when starting a session.'));
      process.exit(1);
      return;
    }

    try {
      // Let the child resolve implicit profiles before it sets daemon policy.
      if (commandHandler) applySessionInvocationEnvironment(agent, optionArgs);
      const { startHappyHeadlessInTmux } = await import('@/terminal/tmux/startHappyHeadlessInTmux');
      await startHappyHeadlessInTmux(args, agent ?? requireCatalogEntry(DEFAULT_CATALOG_AGENT_ID));
    } catch (error) {
      console.error(fail(error instanceof Error ? error.message : 'Unknown error'));
      if (process.env.DEBUG) {
        console.error(error);
      }
      process.exit(1);
    }
    return;
  }
  let sessionStart: CommandContext['sessionStart'];
  if (parsed?.profileQuery && !parsed.helpRequested && !parsed.versionRequested) {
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
    commandHandler = getCommandHandler(command);
    agent = commandHandler ? findAgentCommand(command) : undefined;
  }
  const startsSession = !commandHandler || isRegisteredSessionCommand(command, agent);
  if (startsSession && !helpRequested && !versionRequested) {
    applySessionInvocationEnvironment(agent, optionArgs);
  }
  if (commandHandler) {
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
