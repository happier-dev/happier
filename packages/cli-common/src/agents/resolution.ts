import {
  BUNDLED_AGENT_CONTRIBUTION_IDENTITIES,
  isBundledAgentId,
  type BundledAgentId,
} from '@happier-dev/agents/agent-ids';
import {
  getAgentCliRuntimeSpec,
  type AgentCliSourcePreference,
} from '@happier-dev/agents/cli/runtime';
import * as legacyCustomAcpCompat from '@happier-dev/agents/compat/customAcp';
import { buildBackendTargetKey } from '@happier-dev/protocol/backends/targets/backendTargetRef';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';

import {
  resolveExplicitJavaScriptRuntimeCommand,
  resolveJavaScriptRuntimeCommand,
} from './managedJavaScriptRuntime.js';
export { resolveAgentCliManagedInstallRootForRuntime } from './managedToolsRoot.js';
import {
  agentCliPathRequiresJavaScriptRuntime,
  collectAgentCliSystemCandidatesForRuntime,
  readAgentCliOverrideForRuntime,
  readBackendCliSourcePreferenceMap,
  resolveAgentCliJavaScriptRuntimeCommandWithDeps,
  resolveAgentCliJavaScriptRuntimeKind,
  resolveAgentCliManagedCommandForRuntime,
  resolveAgentCliManagedCommandPathForRuntime,
  resolveAgentCliManagedCommandRelativePathForRuntime,
  resolveAgentCliOverrideEnvKey,
  resolveAgentCliOverrideForRuntime,
  type AgentCliCommandResolution,
  type AgentCliCommandResolutionOptions,
  type AgentCliJavaScriptRuntimeKind,
  type AgentCliResolutionSource,
  type AgentCliRuntimeDescriptor,
  type AgentCliSourcePolicy,
  type AgentCliTargetPlatform,
  type RuntimeResolutionOptions,
} from './runtimeResolution.js';

export {
  agentCliPathRequiresJavaScriptRuntime,
  readAgentCliOverrideForRuntime,
  resolveAgentCliJavaScriptRuntimeKind,
  resolveAgentCliManagedCommandPathForRuntime,
  resolveAgentCliManagedCommandRelativePathForRuntime,
  resolveAgentCliOverrideEnvKey,
  type AgentCliCommandResolution,
  type AgentCliCommandResolutionOptions,
  type AgentCliJavaScriptRuntimeKind,
  type AgentCliResolutionSource,
  type AgentCliRuntimeDescriptor,
  type AgentCliSourcePolicy,
  type AgentCliTargetPlatform,
};

type AgentCliLookupId = BundledAgentId | (typeof legacyCustomAcpCompat.LEGACY_COMPAT_AGENT_IDS)[number];

const SYNC_JS_RUNTIME_DEPS = {
  resolveExplicitJavaScriptRuntimeCommand,
  resolveJavaScriptRuntimeCommand,
};

function getAgentCliRuntimeSpecForLookupId(agentId: AgentCliLookupId): AgentCliRuntimeDescriptor {
  if (legacyCustomAcpCompat.isLegacyCustomAcpAgentId(agentId)) {
    return legacyCustomAcpCompat.getLegacyCustomAcpAgentCliRuntimeSpec();
  }
  return getAgentCliRuntimeSpec(agentId)!;
}

export function readBackendCliSourcePreferenceForAgent(
  agentId: string,
  sourcePreferenceDefault: AgentCliSourcePreference,
  processEnv: NodeJS.ProcessEnv = process.env,
): AgentCliSourcePreference {
  const preferences = readBackendCliSourcePreferenceMap(processEnv);
  if (!preferences) return sourcePreferenceDefault;
  const bundledAgentId = isBundledAgentId(agentId) ? agentId : null;
  const buildTargetKeyV2 = (target: Parameters<typeof buildBackendTargetKeyV2>[0]): string | null => {
    try {
      return buildBackendTargetKeyV2(target);
    } catch {
      return null;
    }
  };
  const qualifiedAgentTargetKeyV2 = bundledAgentId
    ? buildTargetKeyV2({ kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[bundledAgentId] })
    : buildTargetKeyV2({ kind: 'backend', backendId: agentId });
  const backendTargetKeyV2 = `backend:${agentId}`;
  const targetKey = bundledAgentId
    ? buildBackendTargetKey({ kind: 'builtInAgent', agentId: bundledAgentId })
    : null;
  return (qualifiedAgentTargetKeyV2 ? preferences[qualifiedAgentTargetKeyV2] : undefined)
    ?? (targetKey ? preferences[targetKey] : undefined)
    ?? preferences[backendTargetKeyV2]
    ?? preferences[agentId]
    ?? sourcePreferenceDefault;
}

export function readBackendCliSourcePreference(
  agentId: AgentCliLookupId,
  processEnv: NodeJS.ProcessEnv = process.env,
): AgentCliSourcePreference {
  return readBackendCliSourcePreferenceForAgent(
    agentId,
    getAgentCliRuntimeSpecForLookupId(agentId).sourcePreferenceDefault,
    processEnv,
  );
}

export function readAgentCliOverride(agentId: AgentCliLookupId, processEnv: NodeJS.ProcessEnv = process.env): string | null {
  return readAgentCliOverrideForRuntime(getAgentCliRuntimeSpecForLookupId(agentId), processEnv);
}

export function resolveAgentCliManagedCommandPath(
  agentId: AgentCliLookupId,
  opts: Readonly<{ happyHomeDir?: string | null; processEnv?: NodeJS.ProcessEnv }> = {},
): string {
  return resolveAgentCliManagedCommandPathForRuntime(getAgentCliRuntimeSpecForLookupId(agentId), opts);
}

export function resolveAgentCliJavaScriptRuntimeCommand(
  commandPath: string,
  processEnv: Readonly<Record<string, string | undefined>>,
  runtimeOptions: RuntimeResolutionOptions,
): string | null {
  return resolveAgentCliJavaScriptRuntimeCommandWithDeps(commandPath, processEnv, runtimeOptions, SYNC_JS_RUNTIME_DEPS);
}

export function isAgentCliPathRunnable(
  commandPath: string,
  processEnv: NodeJS.ProcessEnv,
  runtimeOptions: RuntimeResolutionOptions,
): boolean {
  if (!agentCliPathRequiresJavaScriptRuntime(commandPath)) {
    return true;
  }
  return Boolean(resolveAgentCliJavaScriptRuntimeCommand(commandPath, processEnv, runtimeOptions));
}

function resolveAgentCliSystemCommand(
  runtimeSpec: AgentCliRuntimeDescriptor,
  processEnv: NodeJS.ProcessEnv,
  runtimeOptions: RuntimeResolutionOptions,
): string | null {
  const knownUserFirst = runtimeSpec.systemCommandResolutionStrategy === 'known-user-first-runnable';
  for (const command of collectAgentCliSystemCandidatesForRuntime(runtimeSpec, processEnv, runtimeOptions)) {
    if (!knownUserFirst || isAgentCliPathRunnable(command, processEnv, runtimeOptions)) return command;
  }
  return null;
}

export function resolveAgentCliCommand(
  agentId: AgentCliLookupId,
  opts: AgentCliCommandResolutionOptions = {},
): AgentCliCommandResolution | null {
  return resolveAgentCliCommandForRuntime(getAgentCliRuntimeSpecForLookupId(agentId), opts);
}

export function resolveAgentCliCommandForRuntime(
  runtimeSpec: AgentCliRuntimeDescriptor,
  opts: AgentCliCommandResolutionOptions = {},
): AgentCliCommandResolution | null {
  const processEnv = opts.processEnv ?? process.env;

  if (opts.sourcePolicy === 'managed_only') {
    const managedCommand = resolveAgentCliManagedCommandForRuntime(runtimeSpec, processEnv);
    if (managedCommand && isAgentCliPathRunnable(managedCommand, processEnv, opts)) {
      return { source: 'managed', command: managedCommand };
    }
    return null;
  }

  if (opts.sourcePolicy === 'member') {
    const memberProcessEnv = { ...processEnv, PATH: '' };
    const sharedProcessEnv = opts.memberSharedManagedToolsRoot
      ? { ...memberProcessEnv, HAPPIER_MANAGED_TOOLS_ROOT: opts.memberSharedManagedToolsRoot }
      : undefined;
    const systemCommand = resolveAgentCliSystemCommand(runtimeSpec, memberProcessEnv, opts);
    if (systemCommand && (isAgentCliPathRunnable(systemCommand, memberProcessEnv, opts)
      || sharedProcessEnv && isAgentCliPathRunnable(systemCommand, sharedProcessEnv, opts))) {
      return { source: 'system', command: systemCommand };
    }
    const managedCommand = resolveAgentCliManagedCommandForRuntime(runtimeSpec, processEnv);
    if (managedCommand && isAgentCliPathRunnable(managedCommand, processEnv, opts)) {
      return { source: 'managed', command: managedCommand };
    }
    if (sharedProcessEnv) {
      const sharedCommand = resolveAgentCliManagedCommandForRuntime(runtimeSpec, sharedProcessEnv);
      if (sharedCommand && isAgentCliPathRunnable(sharedCommand, sharedProcessEnv, opts)) {
        return { source: 'managed', command: sharedCommand, readOnly: true };
      }
    }
    return null;
  }

  const rawOverride = readAgentCliOverrideForRuntime(runtimeSpec, processEnv);
  if (rawOverride) {
    const override = resolveAgentCliOverrideForRuntime(runtimeSpec, processEnv, opts);
    if (!override) return null;
    if (!isAgentCliPathRunnable(override, processEnv, opts)) return null;
    return { source: 'override', command: override };
  }

  const systemCommand = resolveAgentCliSystemCommand(runtimeSpec, processEnv, opts);
  const managedCommand = resolveAgentCliManagedCommandForRuntime(runtimeSpec, processEnv);
  const sourcePreference = readBackendCliSourcePreferenceForAgent(
    runtimeSpec.id,
    runtimeSpec.sourcePreferenceDefault,
    processEnv,
  );

  if (sourcePreference === 'managed-first') {
    if (managedCommand && isAgentCliPathRunnable(managedCommand, processEnv, opts)) {
      return { source: 'managed', command: managedCommand };
    }
    if (systemCommand && isAgentCliPathRunnable(systemCommand, processEnv, opts)) {
      return { source: 'system', command: systemCommand };
    }
    return null;
  }

  if (systemCommand && isAgentCliPathRunnable(systemCommand, processEnv, opts)) {
    return { source: 'system', command: systemCommand };
  }
  if (managedCommand && isAgentCliPathRunnable(managedCommand, processEnv, opts)) {
    return { source: 'managed', command: managedCommand };
  }
  return null;
}
