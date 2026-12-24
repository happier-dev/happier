import { areSameAgentRoutingIdentity } from '@happier-dev/agents/runtime/identity/routing';
import type { RpcHandlerContext } from '@/api/rpc/types';
import type { ConnectedServiceStateSharingDescriptor } from '@/agent/catalog/types';
import { configuration } from '@/configuration';
import { readConnectedServiceMaterializationIdentityFromMetadata, resolveSessionMaterializationKey } from '@/daemon/connectedServices/materialization/identity';
import { ensurePrivateConnectedServiceMaterializedRoot, isCanonicalConnectedServiceMaterializedRoot } from '@/daemon/connectedServices/materialize/privateMaterializedRoot';
import { resolveRequesterNativeHomeEnvironment, supportsConnectedServiceNativeHome } from '@/daemon/connectedServices/materialize/requesterNativeHome';
import { resolveConnectedServiceMaterializedRootDir } from '@/daemon/connectedServices/materialize/resolveConnectedServiceMaterializedRootDir';
import { resolveConnectedServicesMaterializationBaseDir } from '@/daemon/connectedServices/materialize/resolveConnectedServicesMaterializationBaseDir';
import { resolveRequesterSessionRuntimeDirectories } from '@/daemon/sessionEncryption/requesterSessionRuntimeDirectories';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';

/** What the Agent declares about a home of the Session's own. */
export async function readAgentStateSharingDescriptor(
  registry: Pick<ResolvedExecutablePluginRuntimeRegistry, 'acquireAgentCatalogEntry' | 'contributes'>,
  agentId: string,
): Promise<ConnectedServiceStateSharingDescriptor | null | undefined> {
  const catalogEntry = registry.acquireAgentCatalogEntry
    ? await registry.acquireAgentCatalogEntry(agentId)
    : registry.contributes.agentDefinitionsById.get(agentId)?.catalogEntry;
  return await catalogEntry?.getConnectedServiceStateSharingDescriptor?.();
}

/** The Agent's own id and its declared home, or `null` when a guest's Session can't have one. */
async function readGuestNativeHome(agentId: string, requesterOwned = true) {
  const lease = await acquireAuthoritativePluginRuntimeRegistryLease();
  try {
    const agent = lease.registry.contributes.agents.find(candidate => areSameAgentRoutingIdentity(candidate.id, agentId));
    const descriptor = agent && await readAgentStateSharingDescriptor(lease.registry, agent.id);
    return agent && descriptor?.nativeHome && supportsConnectedServiceNativeHome(descriptor, requesterOwned)
      ? { agentId: agent.id, nativeHome: descriptor.nativeHome } : null;
  } finally {
    await lease.release();
  }
}

/** `requesterOwned`: below that person's own folders; otherwise below the home of the user everybody's Agents run as. */
export async function hasSessionHandoffGuestHome(agentId: string, requesterOwned: boolean): Promise<boolean> {
  return await readGuestNativeHome(agentId, requesterOwned) !== null;
}

/**
 * The environment that names the Agent home a guest's Session starts with when it runs
 * beside the computer owner's own: below the folders of the admitted Account, at the place
 * the launch uses. `null` when the Agent declares no such home; there is no other place.
 */
export async function resolveSessionHandoffGuestHome(input: Readonly<{
  context: RpcHandlerContext;
  activeServerDir: string;
  agentId: string;
  sessionId: string;
  metadata: unknown;
  /** An import may be the first to write there; an export only reads. */
  create: boolean;
}>): Promise<Readonly<Record<string, string>> | null> {
  const accountId = input.context.requesterSessionBootstrap?.attribution.accountId
    ?? input.context.machineAdmission?.actorAccountId;
  const agent = accountId ? await readGuestNativeHome(input.agentId) : null;
  if (!accountId || !agent) return null;
  const store = resolveConnectedServicesMaterializationBaseDir(configuration.happyHomeDir);
  const rootDir = resolveConnectedServiceMaterializedRootDir({
    baseDir: resolveRequesterSessionRuntimeDirectories({
      activeServerDir: input.activeServerDir, connectedServicesMaterializationBaseDir: store, attribution: { accountId },
    }).connectedServicesMaterializationBaseDir,
    agentId: agent.agentId,
    materializationKey: resolveSessionMaterializationKey(
      readConnectedServiceMaterializationIdentityFromMetadata(input.metadata), input.sessionId),
  });
  if (!await isCanonicalConnectedServiceMaterializedRoot({ baseDir: store, rootDir, allowMissing: true })) {
    throw new Error('connected_service_materialization_root_unsafe');
  }
  if (input.create) await ensurePrivateConnectedServiceMaterializedRoot(rootDir);
  return {
    // Whatever an Agent looks up beside its declared home also stays here.
    HOME: rootDir,
    USERPROFILE: rootDir,
    ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
    ...resolveRequesterNativeHomeEnvironment(rootDir, agent.nativeHome),
  };
}
