import { logger } from '@/ui/logger';
import type { TerminalRuntimeFlags } from '@/terminal/runtime/terminalRuntimeFlags';
import { commandRegistry } from '@/cli/commandRegistry';
import { buildRootHelpText } from '@/cli/buildRootHelpText';
import { AGENTS, requireCatalogEntry, type AgentCatalogEntry } from '@/backends/catalog';
import { DEFAULT_CATALOG_AGENT_ID } from '@/backends/types';
import { partitionProviderSessionArgs, type ProviderSessionArgPartitionResult } from '@/cli/providerSessionArgPartition';
import type { CommandContext, CommandHandler } from '@/cli/commandRegistry';
import { prepareProfileSessionStart } from '@/cli/profileDefaultAgentRouting';
import { resolveInheritedHerdrRuntime } from '@/terminal/runtime/inheritedHerdrRuntime';
import { resolveInheritedHerdrCoreRuntime } from '@/terminal/runtime/inheritedHerdrCoreRuntime';
import { readStartedByArg, type StartedByArg } from './readStartedByArg';
import { isInteractiveTerminal } from '@/terminal/prompts/promptInput';
import { argvForHeadlessTmuxChild, extractTmuxLaunchFlag } from '@/terminal/tmux/headlessTmuxArgs';
import { applyDaemonAutostartEnvForSession } from '@/daemon/ensureDaemon';
import { applyEphemeralServerSelectionFromPrefixArgs } from '@/server/serverSelection';
import packageJson from '../../package.json';
import { fail } from '@happier-dev/cli-common/output';
import {
  argvBeforeOptionTerminator, argvOptionIndices, readRootPromptFlag,
} from '@/cli/commands/shared/argvFlags';

function getCommandHandler(command: string | undefined): CommandHandler | undefined {
  return command && Object.hasOwn(commandRegistry, command) ? commandRegistry[command] : undefined;
}

function findAgentCommand(command: string | undefined) {
  return Object.values(AGENTS).find((entry) => entry?.cliSubcommand === command);
}

function isRegisteredSessionCommand(command: string | undefined, entry: AgentCatalogEntry | undefined): boolean {
  return command === 'resume' || command === 'acp-catalog' || entry !== undefined;
}

function applySessionInvocationEnvironment(
  entry: AgentCatalogEntry | undefined,
  startedBy: StartedByArg,
): void {
  applyDaemonAutostartEnvForSession({
    startedBy,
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


/** The innermost terminal a session command runs in: a Herdr pane, else a herdr-core terminal. */
async function resolveInheritedTerminalRuntime(
  terminalRuntime: TerminalRuntimeFlags | null,
  startedBy: StartedByArg,
): Promise<TerminalRuntimeFlags | null> {
  const herdr = await resolveInheritedHerdrRuntime({ terminalRuntime, env: process.env });
  return (startedBy.present && startedBy.value === null) || !process.stdin.isTTY || !process.stdout.isTTY
    ? herdr
    : await resolveInheritedHerdrCoreRuntime({ terminalRuntime: herdr, env: process.env, startedBy: startedBy.value });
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

  const defaultEntry = requireCatalogEntry(DEFAULT_CATALOG_AGENT_ID);
  const firstWord = args.find((value) => value !== '--tmux');
  const firstHandler = getCommandHandler(firstWord);
  const firstAgent = firstHandler ? findAgentCommand(firstWord) : undefined;
  const defaultPolicy = defaultEntry.defaultSessionCli;
  const invocationPolicy = firstHandler ? firstAgent?.defaultSessionCli : defaultPolicy;
  const tmux = extractTmuxLaunchFlag(args, invocationPolicy?.optionValueCount);
  const inputArgs = args;
  const commandWord = tmux.args[0];
  let command = commandWord;
  let commandHandler = getCommandHandler(command);
  let agent = commandHandler ? findAgentCommand(command) : undefined;
  const rootPrompt = commandHandler ? null : readRootPromptFlag(inputArgs, invocationPolicy?.optionValueCount);
  if (rootPrompt && !rootPrompt.ok) {
    console.error(fail(rootPrompt.error));
    process.exit(1);
    return;
  }
  const initialPrompt = rootPrompt?.text;
  const optionValueCount = initialPrompt === undefined
    ? invocationPolicy?.terminalOptionValueCount ?? invocationPolicy?.optionValueCount
    : invocationPolicy?.optionValueCount;
  const omittedArgIndices = new Set([...tmux.removedIndices, ...(rootPrompt?.removedIndices ?? [])]);
  args = inputArgs.filter((_, index) => !omittedArgIndices.has(index));
  const optionArgs = argvBeforeOptionTerminator(args);
  const optionNames = [...argvOptionIndices(inputArgs, optionValueCount)]
    .filter((index) => !omittedArgIndices.has(index))
    .map((index) => inputArgs[index]);
  const helpRequested = optionNames.includes('-h') || optionNames.includes('--help');
  const versionRequested = optionNames.includes('-v') || optionNames.includes('--version');
  if (initialPrompt === undefined && args.length === 1 && versionRequested) {
    console.log(packageJson.version);
    return;
  }
  if (initialPrompt === undefined && args.length === 1 && helpRequested) {
    console.log(buildRootHelpText());
    return;
  }

  if (initialPrompt !== undefined) {
    logger.debug('Starting happy CLI with an explicit first prompt');
  } else if (!args.includes('--version')) {
    logger.debug('Starting happy CLI with args: ', rawArgv);
  }

  let parsed: ProviderSessionArgPartitionResult | null = null;
  if (!commandHandler) {
    parsed = partitionProviderSessionArgs({
      args: inputArgs,
      providerOptionValueCount: optionValueCount,
      omittedArgIndices,
      sessionTargetWrapperIndices: tmux.removedIndices,
    });
    const explicitLaunch = initialPrompt !== undefined || args.length !== optionArgs.length
      || parsed.profileQuery || parsed.startedBy || parsed.existingSessionId
      || optionNames.some((option) => defaultPolicy?.isExplicitLaunchOption(option));
    let unknownWord: string | null = null;
    if (helpRequested || versionRequested) {
      // A word before an information flag addresses a command, not a session prompt.
      if (commandWord && !commandWord.startsWith('-')) unknownWord = commandWord;
    } else if (!explicitLaunch && (tmux.requested || !isInteractiveTerminal())) {
      const index = parsed.providerPositionalIndices[0];
      unknownWord = inputArgs[index] ?? null;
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
      if (commandHandler) applySessionInvocationEnvironment(agent, readStartedByArg(args, optionValueCount));
      const { startHappyHeadlessInTmux } = await import('@/terminal/tmux/startHappyHeadlessInTmux');
      const childArgs = initialPrompt !== undefined && parsed
        ? argvForHeadlessTmuxChild(inputArgs, tmux, parsed.providerPositionalIndices)
        : tmux.args;
      await startHappyHeadlessInTmux(childArgs, agent ?? defaultEntry);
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
    const promptUnsupportedFor = target?.kind === 'configuredAcpBackend'
      ? `backend "${target.backendId}"`
      : target?.kind === 'builtInAgent' && !requireCatalogEntry(target.agentId).defaultSessionCli
        ? `agent "${target.agentId}"`
        : null;
    if (initialPrompt !== undefined && promptUnsupportedFor) {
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
  // Help and version requests start nothing, so they never resolve or contact a terminal host.
  const launchesSession = startsSession && !helpRequested && !versionRequested;
  let sessionTerminalRuntime = terminalRuntime;
  if (launchesSession) {
    const startedBy = parsed
      ? { present: parsed.startedBy !== undefined, value: parsed.startedBy ?? null }
      : readStartedByArg(args, optionValueCount);
    applySessionInvocationEnvironment(agent ?? (!commandHandler ? defaultEntry : undefined), startedBy);
    sessionTerminalRuntime = await resolveInheritedTerminalRuntime(terminalRuntime, startedBy);
  }
  const commandArgs = initialPrompt !== undefined || (firstAgent && invocationPolicy)
    ? { args: inputArgs, omittedArgIndices }
    : { args };
  if (commandHandler) {
    await commandHandler({
      ...commandArgs,
      rawArgv,
      initialPrompt,
      ...(sessionStart ? { sessionStart } : {}),
      terminalRuntime: sessionTerminalRuntime,
    });
    return;
  }

  if (!defaultEntry.getCliCommandHandler) {
    throw new Error(`Default agent '${DEFAULT_CATALOG_AGENT_ID}' has no CLI command handler registered`);
  }
  const defaultHandler = await defaultEntry.getCliCommandHandler();
  await defaultHandler({
    ...commandArgs,
    rawArgv,
    initialPrompt,
    ...(sessionStart ? { sessionStart } : {}),
    terminalRuntime: sessionTerminalRuntime,
  });
}
