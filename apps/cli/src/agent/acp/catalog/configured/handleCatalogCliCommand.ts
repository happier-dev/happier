import type { CommandContext } from '@/cli/commandRegistry';
import { CONFIGURED_ACP_CATALOG_USAGE } from './catalogHelp';
import { runBackendSessionCliCommand } from '@/cli/runBackendSessionCliCommand';
import { readOptionalFlagValue } from '@/cli/sessionStartArgs';
import { argvBeforeOptionTerminator } from '@/cli/commands/shared/argvFlags';
import { resolveConfiguredAcpAgentSelection } from './resolveBackend';

export async function handleConfiguredAcpCatalogCliCommand(context: CommandContext): Promise<void> {
  const options = argvBeforeOptionTerminator(context.args);
  if (options.includes('--help') || options.includes('-h')) { console.log(CONFIGURED_ACP_CATALOG_USAGE); return; }
  const configuredAcpBackendId = readOptionalFlagValue([...options], '--backend');
  const backendId = typeof configuredAcpBackendId === 'string' ? configuredAcpBackendId.trim() : '';
  if (!backendId) {
    throw new Error(CONFIGURED_ACP_CATALOG_USAGE);
  }

  // This command's own words; what is left belongs to the Session.
  const args = context.args.slice(context.args[0] === 'acp-catalog' ? 1 : 0);
  args.splice(args.indexOf('--backend'), 2);
  const selection = resolveConfiguredAcpAgentSelection(backendId);
  await runBackendSessionCliCommand({
    context: { ...context, args },
    isExplicitCliSubcommand: false,
    resolveSessionRuntimePreferences: null,
    backendIdForSessionRuntime: selection.runtimeRoutingAgentId,
    runtimeAuthorityAgentId: selection.runtimeAuthorityAgentId,
    loadAccountSettings: true,
    resolveExtraOptions: () => ({
      agentTarget: selection.agentTarget,
      runtimeDescriptorV1: selection.runtimeDescriptorV1,
    }),
  });
}
