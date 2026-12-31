import { AgentCliNotFoundError } from './agentCliNotFoundError';
import { buildQualifiedPluginContributionKey, createPluginContributionIdentity } from '@happier-dev/protocol/plugins/contributionIdentity';
import { resolveDeclaredAgentCliLaunch } from '@/plugins/runtime/exec/system/tools/agentCliBinding';
import { projectPluginSystemToolContributions } from '@/plugins/runtime/exec/system/tools/definitions';
import {
  resolveMemberConfiguredAcpLaunch,
  type MemberAgentCliLaunchContext,
} from '@/plugins/runtime/exec/system/tools/memberAgentCliLaunch';
import { commandExistsOnPath } from '@happier-dev/cli-common/process';
import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';
import type { AdmittedConfiguredAcpLaunch } from '@/agent/acp/catalog/configured/admittedConfiguredAcpLaunch';
import type { SessionSuppliedAcpDefinition } from '@/agent/runtime/registry/engineRegistry/accountConfiguredAcp';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import {
  buildMissingAgentCliCommandErrorMessage,
  resolveAgentCliRuntimeSpecForLookupId,
  type AgentCliResolutionOptions,
} from './requireAgentCliCommand';
import {
  resolveAgentCliLaunchSpecForRuntime,
  buildAgentCliLaunchSpecFromResolution,
  type AgentCliLaunchSpec,
} from './agentCliLaunchSpec';
export type { AgentCliLaunchSpec } from './agentCliLaunchSpec';

/** Session validation consumes the selected Account definition through its launch owner. */
export async function resolveAgentCliLaunchSpecForSession(agentId: string, opts: AgentCliResolutionOptions & Readonly<{
  options: Pick<SpawnSessionOptions, 'directory' | 'agentTarget' | 'runtimeDescriptorV1'>;
  savedSecretOperationContext?: SavedSecretOperationContextV1;
  suppliedDefinition?: SessionSuppliedAcpDefinition;
  memberLaunch?: MemberAgentCliLaunchContext;
  signal?: AbortSignal;
  hostProcessEnv?: NodeJS.ProcessEnv;
}>): Promise<AgentCliLaunchSpec | null> {
  const { resolveAccountConfiguredAcpLaunchForAgent } = await import('@/agent/runtime/registry/engineRegistry/accountConfiguredAcp');
  const catalogSnapshot = opts.catalogSnapshot ?? readAgentCatalogSnapshot({ agentId });
  const declaration = catalogSnapshot.agentDefinitionsById.get(agentId);
  const identity = declaration?.identity;
  const configured = identity ? await resolveAccountConfiguredAcpLaunchForAgent({ identity,
    agentTarget: opts.options.agentTarget, startupRuntimeDescriptorV1: opts.options.runtimeDescriptorV1,
    savedSecretOperationContext: opts.savedSecretOperationContext, suppliedDefinition: opts.suppliedDefinition }) : null;
  const launchOptions = { ...opts, catalogSnapshot, cwd: opts.options.directory };
  if (!configured) {
    if (!declaration?.runtimeSpec) return null;
    const toolId = declaration.catalogEntry?.agentCliSystemTool?.toolId;
    const tool = identity && toolId ? catalogSnapshot.systemToolsById?.get(buildQualifiedPluginContributionKey(
      createPluginContributionIdentity({ pluginId: identity.pluginId, localId: toolId }),
    ))?.definition : undefined;
    if (!tool) return resolveAgentCliLaunchSpec(agentId, launchOptions);
    const [definition] = projectPluginSystemToolContributions([tool]);
    return await resolveDeclaredAgentCliLaunch({ ...launchOptions, runtimeSpec: declaration.runtimeSpec, definition });
  }
  // One resolution: the daemon keeps the admitted result for the runner it launches.
  const memberLaunch = opts.memberLaunch;
  const { nativeSpec, ...admitted } = await configured.admitLaunch({
    cwd: launchOptions.cwd, processEnv: launchOptions.processEnv,
    ...(memberLaunch ? { resolveExecutable: selection => resolveMemberConfiguredAcpLaunch({
      ...selection, agentId, processEnv: opts.processEnv ?? sessionProcessEnvironment(), memberLaunch,
    }) } : {}),
  });
  return nativeSpec ? { ...nativeSpec, configuredAcp: admitted }
    : await resolveAdmittedConfiguredAcpLaunchSpec(agentId, configured, admitted, launchOptions);
}

type ConfiguredAcpLaunchOwner = NonNullable<Awaited<ReturnType<
  typeof import('@/agent/runtime/registry/engineRegistry/accountConfiguredAcp').resolveAccountConfiguredAcpLaunchForAgent>>>;

/** The Agent CLI launch for one admitted Account ACP resolution; a caller that already admitted it reuses that result. */
export async function resolveAdmittedConfiguredAcpLaunchSpec(
  agentId: string,
  configured: ConfiguredAcpLaunchOwner,
  admitted: AdmittedConfiguredAcpLaunch,
  opts: AgentCliResolutionOptions & Readonly<{ cwd: string }>,
): Promise<AgentCliLaunchSpec> {
  const launch = await configured.hostLaunchFromMaterial(admitted.material, { cwd: opts.cwd });
  if (!commandExistsOnPath(launch.command, { cwd: opts.cwd,
    env: { ...(opts.processEnv ?? sessionProcessEnvironment()), ...launch.env } })) {
    throw new AgentCliNotFoundError(agentId, `Agent '${configured.configuredBackend.title}' is not installed or its configured command is unavailable.`);
  }
  const spec = buildAgentCliLaunchSpecFromResolution({ command: launch.command,
    source: configured.configuredBackend.launch.kind === 'command' ? 'system' : 'managed' }, opts);
  if (!spec) {
    throw new AgentCliNotFoundError(agentId, `Agent '${configured.configuredBackend.title}' requires an available JavaScript runtime.`);
  }
  return { ...spec, args: [...spec.args, ...launch.args], configuredAcp: admitted };
}

export function resolveAgentCliLaunchSpec(
  agentId: string,
  opts: AgentCliResolutionOptions = {},
): AgentCliLaunchSpec | null {
  return resolveAgentCliLaunchSpecForRuntime(
    resolveAgentCliRuntimeSpecForLookupId(agentId, opts),
    opts,
  );
}

export function requireAgentCliLaunchSpec(
  agentId: string,
  opts: AgentCliResolutionOptions = {},
): AgentCliLaunchSpec {
  const resolved = resolveAgentCliLaunchSpec(agentId, opts);
  if (resolved) return resolved;
  throw new AgentCliNotFoundError(agentId, buildMissingAgentCliCommandErrorMessage(agentId, opts));
}
