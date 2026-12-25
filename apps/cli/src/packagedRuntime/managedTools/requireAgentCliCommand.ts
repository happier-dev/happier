import {
  getLegacyCustomAcpAgentCliRuntimeSpec,
  isLegacyCustomAcpAgentId,
} from '@happier-dev/agents/compat/customAcp';
import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import { isBundledAgentId } from '@happier-dev/agents/agent-ids';
import { resolveAgentCliOverrideEnvKey, type AgentCliRuntimeDescriptor } from '@happier-dev/cli-common/agents/resolution';
import { readChosenAgentProgram } from '@happier-dev/cli-common/agents/runtimeResolution';
import { sessionProcessEnvironment, sessionWorkingDirectory } from '@/agent/runtime/lifecycle/hostedSessionScope';

import { AgentCliNotFoundError } from './agentCliNotFoundError';
import { describeMissingAgentCli, describeMissingChosenAgentProgram } from './describeMissingAgentCli';
import { readAgentCliOverrideForRuntime, resolveAgentCliCommandForRuntime } from './agentCliResolution';

export type AgentCliResolutionOptions = Readonly<{
  processEnv?: NodeJS.ProcessEnv;
  cwd?: string;
  catalogSnapshot?: ReturnType<typeof readAgentCatalogSnapshot>;
}>;

export function resolveAgentCliRuntimeSpecForLookupId(lookupId: string, opts: AgentCliResolutionOptions = {}) {
  if (isLegacyCustomAcpAgentId(lookupId)) {
    return getLegacyCustomAcpAgentCliRuntimeSpec();
  }
  const exactBundledAgent = isBundledAgentId(lookupId);
  const snapshot = opts.catalogSnapshot ?? readAgentCatalogSnapshot(exactBundledAgent ? { agentId: lookupId } : undefined);
  const runtimeSpec = snapshot.agentDefinitionsById.get(lookupId)?.runtimeSpec;
  if (runtimeSpec) return runtimeSpec;
  // Daemon prerequisites name the declared tool, while managed installations
  // are keyed by the Agent runtime. Consume the same catalog binding as Exec.
  const aliasSnapshot = exactBundledAgent && !opts.catalogSnapshot ? readAgentCatalogSnapshot() : snapshot;
  for (const agent of aliasSnapshot.agentDefinitionsById.values()) {
    const toolId = agent.catalogEntry?.agentCliSystemTool?.toolId;
    if (toolId && (lookupId === toolId || lookupId === `${agent.pluginId}/${toolId}`)) {
      if (agent.runtimeSpec) return agent.runtimeSpec;
    }
  }
  throw new Error(`Missing agent CLI runtime metadata for '${lookupId}'`);
}

/** Why an Agent whose program a person chose can't start; null when nobody chose one. */
export function readMissingChosenAgentProgramMessage(
  runtimeSpec: AgentCliRuntimeDescriptor, processEnv: NodeJS.ProcessEnv,
): string | null {
  const chosen = readChosenAgentProgram(runtimeSpec.programPathSetting, processEnv);
  return chosen ? describeMissingChosenAgentProgram(runtimeSpec.id, chosen) : null;
}

export function buildMissingAgentCliCommandErrorMessage(
  agentId: string,
  opts: AgentCliResolutionOptions = {},
): string {
  const processEnv = opts.processEnv ?? sessionProcessEnvironment();
  const runtimeSpec = resolveAgentCliRuntimeSpecForLookupId(agentId, opts);
  return readMissingChosenAgentProgramMessage(runtimeSpec, processEnv) ?? describeMissingAgentCli({ agentId, overrideEnvKey: resolveAgentCliOverrideEnvKey(runtimeSpec.id),
    overrideSet: Boolean(readAgentCliOverrideForRuntime(runtimeSpec, processEnv)) });
}

export function requireAgentCliCommand(
  agentId: string,
  opts: AgentCliResolutionOptions = {},
): string {
  const resolved = resolveAgentCliCommandForRuntime(resolveAgentCliRuntimeSpecForLookupId(agentId, opts), {
    processEnv: opts.processEnv ?? sessionProcessEnvironment(),
    cwd: opts.cwd ?? sessionWorkingDirectory(),
  });
  if (resolved) return resolved.command;
  throw new AgentCliNotFoundError(agentId, buildMissingAgentCliCommandErrorMessage(agentId, opts));
}
