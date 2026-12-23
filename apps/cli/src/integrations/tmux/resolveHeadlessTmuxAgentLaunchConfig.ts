import type { CatalogAgentId } from '@/agent/catalog/ids';
import { CatalogAgentNotInstalledError } from '@/agent/catalog/registry';
import {
  resolveAgentCliSubcommand,
  resolveCatalogAgentId,
  resolveCatalogAgentIdForCliSubcommand,
} from '@/agent/catalog/resolution';
import { DEFAULT_CATALOG_AGENT_ID } from '@/agent/catalog/ids';
import { readCliInvocationOptionArgs } from '@/cli/invocationOptionArgs';
import { withTerminalRuntimeFlags } from '@/terminal/runtime/terminalRuntimeFlags';

type HeadlessTmuxAgentLaunchConfig = Readonly<{
  agent: CatalogAgentId;
  childArgs: string[];
}>;

function inferAgent(argv: string[]): CatalogAgentId {
  const first = typeof argv[0] === 'string' ? argv[0].trim() : '';
  if (!first || first.startsWith('-')) {
    return DEFAULT_CATALOG_AGENT_ID;
  }

  // A subcommand names the installed catalog entry; it is not limited to the
  // generated bundled census. An unknown non-option command is a CLI invocation
  // error: refuse it here rather than launching the default Agent.
  const requestedAgentId = resolveCatalogAgentIdForCliSubcommand(first) ?? first;
  const catalogAgentId = resolveCatalogAgentId(requestedAgentId);
  if (!catalogAgentId) throw new CatalogAgentNotInstalledError(requestedAgentId);
  return catalogAgentId;
}

function ensureHeadlessTmuxRemoteStartingModeArgs(argv: string[], agent: CatalogAgentId): string[] {
  const options = readCliInvocationOptionArgs(argv, agent);
  const modeFlagIndexes: number[] = [];
  for (let index = 0; index < options.length; index++) {
    if (options[index] === '--happy-starting-mode') {
      modeFlagIndexes.push(index);
    }
  }

  for (const index of modeFlagIndexes) {
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) {
      throw new Error('Missing value for --happy-starting-mode (expected "remote" or "local" for terminal mode)');
    }
    if (value === 'remote') continue;

    throw new Error('Headless tmux sessions require remote mode; terminal mode is not supported.');
  }

  const childArgs = argv.filter((_, index) => options[index] !== '--tmux');
  return modeFlagIndexes.length === 0
    ? withTerminalRuntimeFlags(childArgs, ['--happy-starting-mode', 'remote'])
    : childArgs;
}

export async function resolveHeadlessTmuxAgentLaunchConfig(argv: string[]): Promise<HeadlessTmuxAgentLaunchConfig> {
  const agent = inferAgent(argv);
  const first = typeof argv[0] === 'string' ? argv[0].trim() : '';
  // The tmux child names the Agent it starts, as the daemon and resume
  // launchers do, so it is never an implicit default launch the root refuses.
  let namedArgv = argv;
  if (!first || first.startsWith('-')) {
    const command = resolveAgentCliSubcommand(agent);
    if (!command) throw new CatalogAgentNotInstalledError(agent);
    namedArgv = [command, ...argv];
  }

  return {
    agent,
    childArgs: ensureHeadlessTmuxRemoteStartingModeArgs(namedArgv, agent),
  };
}
