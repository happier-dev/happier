import { getAgentCore } from '@happier-dev/agents/manifest';
import { readBundledAgentPresentation } from '@happier-dev/agents/presentation';
import { getAgentCliRuntimeSpec } from '@happier-dev/agents/cli/runtime';

export function readUnavailableAgentTerminalFallback(agentId: string, offerNativeCommand: boolean) {
  const name = readBundledAgentPresentation(agentId)?.name;
  if (!offerNativeCommand) return { name };
  const agent = getAgentCore(agentId);
  // A catalog launch marker alone does not identify a fixed native executable.
  if (!agent || !getAgentCliRuntimeSpec(agentId)) return { name };
  return { name, nativeCommand: agent.detectKey, resumeArguments: agent.resume.terminalRecovery?.arguments };
}
