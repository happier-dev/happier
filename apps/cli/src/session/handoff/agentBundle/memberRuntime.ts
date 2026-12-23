import { randomUUID } from 'node:crypto';
import { areSameAgentRoutingIdentity } from '@happier-dev/agents/runtime/identity/routing';
import { resolveMachineAgentExecutionPlacementV1 } from '@happier-dev/protocol/machines/agentIsolationV1';
import type { ApiMachineClient } from '@/api/apiMachine';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { buildMemberAgentInstallEnvironment } from '@/capabilities/installJobs/memberInstallEnvironment';
import {
  readHostAgentIsolationLaunchBinary,
  resolveHostRequesterAgentExecutionIdentity,
  selectHostRequesterExecutionIdentity,
  type HostAgentIsolationLaunchContext,
} from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { prepareAgentIsolationMemberForIntent } from '@/daemon/agentIsolation/prepareNativeOperation';
import { resolveAgentLaunchNativeHome } from '@/daemon/agentIsolation/agentLaunchNativeHome';
import { resolveConnectedServiceMaterializedRootDir } from '@/daemon/connectedServices/materialize/resolveConnectedServiceMaterializedRootDir';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import type { AdmittedBackgroundServicePlugin } from '@/plugins/runtime/lifecycle/contributions/backgroundServiceProcessSource';
import { logger } from '@/ui/logger';
import { authorizeWorkspaceEffectLaunch, runWorkspaceEffectChild } from '@/workspaces/activation/workspaceEffectProcess';

export type MemberSessionHandoffRuntimeDeps = Readonly<{
  agentIsolation?: HostAgentIsolationLaunchContext;
  nativeOperationRuntime?: Pick<ApiMachineClient, 'prepareNativeOperation'>;
  resolveHostHomeServerIdentityId?: () => Promise<string | null>;
  /** Import reads the bound Session's connected-service identity; export already has its metadata. */
  loadSessionMetadata?: (sessionId: string) => Promise<Record<string, unknown> | null>;
  platform?: NodeJS.Platform;
}>;

export function memberHandoffUnavailable() {
  return Object.assign(new Error('Member execution setup is unavailable'), { code: 'agent_isolation_unavailable' });
}

/** Both directions use the same admitted requester, Agent registration and native launch. */
export async function prepareSessionHandoffMemberRuntime(
  context: RpcHandlerContext,
  deps: MemberSessionHandoffRuntimeDeps,
) {
  const { agentIsolation, nativeOperationRuntime } = deps;
  const snapshot = agentIsolation?.read();
  const placement = resolveMachineAgentExecutionPlacementV1({
    policy: snapshot ?? { enabled: false },
    platform: deps.platform ?? process.platform,
  });
  if (placement !== 'member') return undefined;
  if (!agentIsolation?.readMember) throw memberHandoffUnavailable();
  const bootstrap = context.requesterSessionBootstrap;
  const homeServerIdentityId = (await deps.resolveHostHomeServerIdentityId?.())
    ?? bootstrap?.homeServerIdentityId ?? context.callerInputAuthorization?.binding.serverIdentityId;
  if (!homeServerIdentityId) throw memberHandoffUnavailable();
  const selected = resolveHostRequesterAgentExecutionIdentity(selectHostRequesterExecutionIdentity({
    rpcContext: context,
    hostHomeServerIdentityId: homeServerIdentityId,
    sessionRequester: bootstrap?.attribution,
    sessionRequesterHomeServerIdentityId: bootstrap?.homeServerIdentityId,
  }));
  if (selected.kind !== 'isolated') throw memberHandoffUnavailable();
  const requesterIdentity = { ...selected, homeServerIdentityId };
  const observed = await prepareAgentIsolationMemberForIntent(agentIsolation, {
    requesterIdentity, rpcContext: context, signal: context.signal,
  });
  const { workspaceRoot, home: memberHome, agentUid } = observed.identity;
  return {
    workspaceRoot,
    agentUid,
    async run(agentId: string, signal: AbortSignal, prepareEffect: (input: Readonly<{
      runtimeHome: string;
      memberHome: string;
      sessionRuntimeHome?: string;
      workspaceRoot: string;
      plugins: readonly AdmittedBackgroundServicePlugin[];
      generation: number;
    }>) => Pick<Parameters<typeof runWorkspaceEffectChild>[0], 'effect' | 'services'>
      | Promise<Pick<Parameters<typeof runWorkspaceEffectChild>[0], 'effect' | 'services'>>, materializationKey?: string) {
      if (!nativeOperationRuntime) throw memberHandoffUnavailable();
      const lease = await acquireAuthoritativePluginRuntimeRegistryLease();
      let native: Awaited<ReturnType<ApiMachineClient['prepareNativeOperation']>> | undefined;
      try {
        const registry = lease.registry;
        const agent = registry.contributes.agents.find(agent => areSameAgentRoutingIdentity(agent.id, agentId));
        const pluginId = agent?.identity?.pluginId;
        const plugins = pluginId ? registry.readAdmittedBackgroundServicePlugins?.([pluginId]) : undefined;
        if (!agent || !plugins?.length) throw new Error(`Unsupported handoff provider: ${agentId}`);
        const id = randomUUID();
        const sessionRuntimeHome = materializationKey
          ? resolveConnectedServiceMaterializedRootDir({ baseDir: memberHome, agentId: agent.id, materializationKey })
          : undefined;
        const catalogEntry = sessionRuntimeHome && (registry.acquireAgentCatalogEntry
          ? await registry.acquireAgentCatalogEntry(agent.id)
          : registry.contributes.agentDefinitionsById.get(agent.id)?.catalogEntry);
        const nativeHome = sessionRuntimeHome && catalogEntry
          ? resolveAgentLaunchNativeHome(sessionRuntimeHome, await catalogEntry.getConnectedServiceStateSharingDescriptor?.())
          : undefined;
        const environment = { ...buildMemberAgentInstallEnvironment(memberHome), ...nativeHome?.environment };
        const material = { materializationKey: id, environment, selectedMaterials: [] };
        native = await nativeOperationRuntime.prepareNativeOperation({
          requesterIdentity: selected,
          preparedIdentity: { ...observed, kind: 'member', requesterIdentity, snapshot },
          allowMemberPreparation: false,
          signal,
          readMaterial: () => material,
        });
        const executable = readHostAgentIsolationLaunchBinary(native.agentIsolation);
        if (!executable) throw memberHandoffUnavailable();
        const invocation = await prepareEffect({ workspaceRoot, memberHome, plugins, generation: registry.generation,
          ...(nativeHome && sessionRuntimeHome ? { sessionRuntimeHome } : {}),
          runtimeHome: native.materialTarget.runtimeHome });
        const launch = await authorizeWorkspaceEffectLaunch({
          agentIsolation: native.agentIsolation, requesterIdentity: selected, signal,
          assertCurrent: () => signal.throwIfAborted(),
          managedHappierBinaryPath: executable, workspaceRoot, env: environment,
        });
        return await runWorkspaceEffectChild({ ...invocation, id, launch, signal,
          refusal: code => Object.assign(memberHandoffUnavailable(), { code }) });
      } finally {
        const cleanup = await Promise.allSettled([native?.dispose(), lease.release()]);
        if (cleanup.some(result => result.status === 'rejected')) {
          logger.warnLocalFile('[Session handoff] Member runtime cleanup failed');
        }
      }
    },
  };
}
