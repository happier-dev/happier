import { logger } from '@/ui/logger';
import type { TerminalRuntimeFlags } from '@/terminal/runtime/terminalRuntimeFlags';
import { commandRegistry } from '@/cli/commandRegistry';
import { buildRootHelpText } from '@/cli/buildRootHelpText';
import { isTmuxAllowedCommand } from '@/cli/commandSurfaceManifest';
import { AGENTS, requireCatalogEntry } from '@/backends/catalog';
import { DEFAULT_CATALOG_AGENT_ID } from '@/backends/types';
import { partitionProviderSessionArgs } from '@/cli/providerSessionArgPartition';
import type { CommandContext } from '@/cli/commandRegistry';
import { prepareProfileSessionStart } from '@/cli/profileDefaultAgentRouting';
import { resolveInheritedHerdrRuntime } from '@/terminal/runtime/inheritedHerdrRuntime';
import { applyDaemonAutostartEnvForInvocation } from '@/daemon/ensureDaemon';
import { applyEphemeralServerSelectionFromPrefixArgs } from '@/server/serverSelection';
import packageJson from '../../package.json';
import { fail } from '@happier-dev/cli-common/output';
import { argvOptionIndices, readRootPromptFlag } from '@/cli/commands/shared/argvFlags';
import { extractTmuxLaunchFlag } from '@/terminal/tmux/headlessTmuxArgs';

function applySessionInvocationEnvironment(command: string | undefined, args: string[]): void {
  const entry = Object.values(AGENTS).find((candidate) => candidate?.cliSubcommand === command);
  applyDaemonAutostartEnvForInvocation({
    args,
    env: process.env,
    autostartInInteractiveTerminal: entry?.autostartDaemonInInteractiveTerminal,
  });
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

  const defaultEntry = requireCatalogEntry(DEFAULT_CATALOG_AGENT_ID);
  const firstCommand = args.find((arg) => arg !== '--tmux');
  const firstAgent = Object.values(AGENTS).find((candidate) => candidate?.cliSubcommand === firstCommand);
  const optionValueCount = (firstAgent ?? (!Object.hasOwn(commandRegistry, firstCommand ?? '') ? defaultEntry : null))
    ?.rootPrompt?.optionValueCount;
  const tmux = extractTmuxLaunchFlag(args, optionValueCount);
  const subcommand = Object.hasOwn(commandRegistry, tmux.args[0] ?? '') ? tmux.args[0] : undefined;
  const rootPrompt = subcommand ? null : readRootPromptFlag(tmux.args, optionValueCount);
  if (rootPrompt && !rootPrompt.ok) {
    console.error(fail(rootPrompt.error));
    process.exit(1);
    return;
  }
  const initialPrompt = rootPrompt?.text;
  args = rootPrompt?.args ?? tmux.args;

  if (tmux.requested) {
    const infoRequest = [...argvOptionIndices(args, optionValueCount)].some((index) =>
      ['-h', '--help', '-v', '--version'].includes(args[index]),
    );
    if (!infoRequest) {
      if (subcommand && !isTmuxAllowedCommand(subcommand)) {
        console.error(fail('--tmux can only be used when starting a session.'));
        process.exit(1);
        return;
      }

      try {
        // Resolve implicit profiles in the child, where the full session starts.
        if (subcommand) applySessionInvocationEnvironment(subcommand, args);
        const { startHappyHeadlessInTmux } = await import('@/terminal/tmux/startHappyHeadlessInTmux');
        await startHappyHeadlessInTmux(tmux.args, firstAgent ?? defaultEntry);
      } catch (error) {
        console.error(fail(error instanceof Error ? error.message : 'Unknown error'));
        if (process.env.DEBUG) {
          console.error(error);
        }
        process.exit(1);
      }
      return;
    }
    if (!initialPrompt && args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
      console.log(buildRootHelpText());
      return;
    }
    if (!initialPrompt && args.length === 1 && (args[0] === '--version' || args[0] === '-v')) {
      console.log(packageJson.version);
      return;
    }
  }
  let command = subcommand;
  let sessionStart: CommandContext['sessionStart'];
  if (!command) {
    const parsed = partitionProviderSessionArgs({ args, providerOptionValueCount: optionValueCount });
    if (parsed.profileQuery && !parsed.helpRequested && !parsed.versionRequested) {
      const prepared = await prepareProfileSessionStart({
        profileQuery: parsed.profileQuery,
        startedBy: parsed.startedBy,
        refreshRequested: parsed.refreshSettings,
      });
      sessionStart = prepared.sessionStart;
      const target = prepared.backendTarget;
      const promptUnsupportedFor = target?.kind === 'configuredAcpBackend'
        ? `backend "${target.backendId}"`
        : target?.kind === 'builtInAgent' && !requireCatalogEntry(target.agentId).rootPrompt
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
    }
  }
  applySessionInvocationEnvironment(command, [
    ...(!subcommand ? [command ?? defaultEntry.cliSubcommand] : []),
    ...args,
  ]);
  const commandHandler = command ? commandRegistry[command] : undefined;
  if (commandHandler) {
    const startsSession = command === 'resume' || command === 'acp-catalog'
      || Object.values(AGENTS).some((entry) => entry?.cliSubcommand === command);
    await commandHandler({
      args,
      rawArgv,
      initialPrompt,
      ...(sessionStart ? { sessionStart } : {}),
      terminalRuntime: startsSession
        ? await resolveInheritedHerdrRuntime({ terminalRuntime, env: process.env })
        : terminalRuntime,
    });
    return;
  }

  if (!defaultEntry.getCliCommandHandler) {
    throw new Error(`Default agent '${DEFAULT_CATALOG_AGENT_ID}' has no CLI command handler registered`);
  }
  const defaultHandler = await defaultEntry.getCliCommandHandler();
  await defaultHandler({
    args,
    rawArgv,
    initialPrompt,
    ...(sessionStart ? { sessionStart } : {}),
    terminalRuntime: await resolveInheritedHerdrRuntime({ terminalRuntime, env: process.env }),
  });
}
