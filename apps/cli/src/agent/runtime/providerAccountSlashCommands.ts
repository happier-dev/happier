import { AGENTS_CORE, resolveAgentIdFromFlavor, type AgentCore } from '@happier-dev/agents';

/**
 * The notice Happier shows instead of forwarding one of the agent's own sign-in slash commands
 * (`connectedServices.accountSlashCommands`), or null when the text is not one of them.
 */
export function describeProviderAccountSlashCommand(
  flavor: unknown,
  text: string,
  providerName: string,
): string | null {
  const agentId = resolveAgentIdFromFlavor(flavor);
  const core: AgentCore | null = agentId ? AGENTS_CORE[agentId] : null;
  const commands = core?.connectedServices?.accountSlashCommands;
  if (!commands || commands.length === 0) return null;
  const command = text.trimStart().split(/\s/u, 1)[0]?.toLowerCase() ?? '';
  if (!commands.includes(command)) return null;
  return `${command} was not sent to ${providerName}: it would change ${providerName}'s sign-in underneath this session. `
    + `Manage the account in Happier under Settings → Connected services, or run ${providerName} in a terminal to change its own sign-in.`;
}
