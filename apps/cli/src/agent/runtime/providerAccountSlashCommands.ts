import { getAgentCore } from '@happier-dev/agents/manifest';
import { resolveAgentIdFromFlavor } from '@happier-dev/agents/resolveAgentIdFromFlavor';
import { resolveAgentPromptSlashCommandsRunAnywhere } from '@happier-dev/agents/runtimeInput';
import { findPromptSlashCommandRunAnywhere } from '@happier-dev/agents/sessions/replay/happierReplayPrompt';
import type { AgentId } from '@happier-dev/agents/types';

/**
 * The notice Happier shows instead of forwarding one of the agent's own sign-in slash commands
 * (`AgentCore.accountSlashCommands`), or null when the text is not one of them. An agent that runs a
 * known command found anywhere in a prompt would run one quoted mid-sentence too, so for it the
 * command counts wherever it would run.
 */
export function describeProviderAccountSlashCommand(
  flavor: unknown,
  text: string,
  providerName: string,
): string | null {
  const agentId = resolveAgentIdFromFlavor(flavor);
  const commands = agentId ? getAgentCore(agentId).accountSlashCommands : undefined;
  if (!agentId || !commands || commands.length === 0) return null;
  const command = readLeadingAccountCommand(text, commands) ?? readAccountCommandRunAnywhere(agentId, text, commands);
  if (!command) return null;
  return `${command} was not sent to ${providerName}: it would change ${providerName}'s sign-in underneath this session. `
    + `Manage the account in Happier under Settings → Connected services, or run ${providerName} in a terminal to change its own sign-in.`;
}

function readLeadingAccountCommand(text: string, commands: ReadonlyArray<string>): string | null {
  const command = text.trimStart().split(/\s/u, 1)[0]?.toLowerCase() ?? '';
  return commands.includes(command) ? command : null;
}

function readAccountCommandRunAnywhere(agentId: AgentId, text: string, commands: ReadonlyArray<string>): string | null {
  const runAnywhere = resolveAgentPromptSlashCommandsRunAnywhere(agentId).filter((name) => commands.includes(`/${name}`));
  const name = findPromptSlashCommandRunAnywhere(text, runAnywhere);
  return name ? `/${name}` : null;
}
