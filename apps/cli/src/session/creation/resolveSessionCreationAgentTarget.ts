import { createPluginEnablementUnavailableError, describeUnavailableAgentPlugin } from '@/plugins/projection/registry/builtIn/enablement';
import type { ActionExecutorContext, AgentExecutionTargetV1, AgentToolsDelivery, BackendTargetRefV2, SessionExecutionTargetV1 } from '@happier-dev/protocol';
import { AgentExecutionTargetV1Schema, listAgentExecutionTargetsV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { DEFAULT_AGENT_ID } from '@happier-dev/protocol/agents/defaultAgent';
import type { AgentSessionModeDescriptor } from '@happier-dev/agents/sessionModes';
import type { PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { readAgentConnectedAccountServiceKeysV1 } from '@happier-dev/protocol/teams/credentials/teamCredentialModelCatalogV1';

import { resolveAgentToolsDelivery } from '@/agent/tools/happierTools/runtime/resolveAgentToolsDelivery';
import { readAdmittedAgentCatalogSnapshotForRequest, readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import { readDeclaredCatalogConnectedAccountServiceIds } from '@/agent/catalog/registry';
import { getResolvedContributionRegistryForPlugin } from '@/plugins/projection/registry/builtIn/snapshot';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { resolveSelectedBuiltInContributions } from '@/plugins/projection/registry/selected';
import { readAgentNativeSandboxCapabilities } from '@/plugins/projection/registry/agentContributionDefinition';
import {
  indexAgentRoutingIdsByContributionIdentity,
  readAgentRoutingIdForContributionIdentity,
} from '@/plugins/projection/registry/agentRoutingIdentity';

export function readDefaultSessionAgentTarget(
  catalog: Pick<ReturnType<typeof readAgentCatalogSnapshot>, 'agentDefinitionsById'> = readAgentCatalogSnapshot({ agentId: DEFAULT_AGENT_ID }),
) {
  const identity = catalog.agentDefinitionsById.get(DEFAULT_AGENT_ID)?.identity;
  return identity ? listAgentExecutionTargetsV1(identity)[0] : undefined;
}

/** Preserve an admitted selection in the existing host routing reference. */
export function projectResolvedAgentBackendTarget(agentTarget: AgentExecutionTargetV1, agentId: string): BackendTargetRefV2 {
  return {
    kind: 'backend',
    backendId: agentId,
    ...(agentTarget.definitionId !== undefined ? { configuredBackendId: agentTarget.definitionId } : {}),
    sourceKind: 'built_in',
  };
}

/** Canonical installed-Agent projection shared by every authored Session creator. */
export function resolveSessionCreationAgentTarget(
  agentTarget: AgentExecutionTargetV1,
  catalog?: Pick<ReturnType<typeof readAgentCatalogSnapshot>, 'agentDefinitionsById' | 'pluginEnablementById'>,
): Readonly<{
  agentId: string;
  nativeSandboxAvailable: boolean;
  sessionModeDescriptor?: AgentSessionModeDescriptor;
  backendTarget: BackendTargetRefV2;
}> | null {
  const selectedTarget = AgentExecutionTargetV1Schema.safeParse(agentTarget);
  if (!selectedTarget.success) return null;
  const current = catalog ?? readAgentCatalogSnapshot({ pluginId: selectedTarget.data.identity.pluginId });
  const agentId = readAgentRoutingIdForContributionIdentity(
    indexAgentRoutingIdsByContributionIdentity([...current.agentDefinitionsById.values()]),
    selectedTarget.data.identity,
  );
  const agentContribution = agentId ? current.agentDefinitionsById.get(agentId) : null;
  if (!agentContribution) {
    const enablement = current.pluginEnablementById?.[selectedTarget.data.identity.pluginId];
    if (enablement?.enabled === false) {
      const refusal = { ...enablement, code: enablement.unavailableCode ?? 'plugin_disabled' as const };
      throw createPluginEnablementUnavailableError(refusal,
        describeUnavailableAgentPlugin(refusal, 'This Agent plugin is disabled. Re-enable it in Plugins before starting a Session.'));
    }
    return null;
  }

  const sessionModeDescriptor = agentContribution.richDefinition?.definition.sessionModeDescriptor;
  return {
    agentId: agentContribution.id,
    ...(sessionModeDescriptor ? { sessionModeDescriptor } : {}),
    nativeSandboxAvailable: readAgentNativeSandboxCapabilities(agentContribution.richDefinition?.definition)?.off === true,
    backendTarget: projectResolvedAgentBackendTarget(selectedTarget.data, agentContribution.id),
  };
}

export type ReadMachineAgentProjection = (target: SessionExecutionTargetV1, context: ActionExecutorContext) =>
  Promise<PluginProjectionV2 | null>;

export type SessionCreationAgentTools = Readonly<{ agentId: string; toolDelivery: AgentToolsDelivery }>;

export type SessionCreationAgentConnectedAccounts = Readonly<{
  connectedAccountServiceIds: readonly string[];
  projectedConnectedAccounts?: NonNullable<PluginProjectionV2['agentsById'][string]['connectedAccounts']>;
}>;

/** The receiving daemon owns admission. Standalone preparation can read its published Agent declarations. */
export async function readSessionCreationAgentTarget(input: Readonly<{
  agentTarget: AgentExecutionTargetV1;
  executionTarget: SessionExecutionTargetV1;
  context: ActionExecutorContext;
  localMachineId?: string;
  readMachineAgentProjection?: ReadMachineAgentProjection;
}>): Promise<(NonNullable<ReturnType<typeof resolveSessionCreationAgentTarget>> & SessionCreationAgentConnectedAccounts & SessionCreationAgentTools) | null> {
  const { agentTarget, executionTarget, context, localMachineId, readMachineAgentProjection } = input;
  const isLocalMachine = localMachineId === executionTarget.machineId;
  const admitted = isLocalMachine
    ? await readAdmittedAgentCatalogSnapshotForRequest({ pluginId: agentTarget.identity.pluginId, signal: context.signal })
    : undefined;
  if (admitted) {
    const target = resolveSessionCreationAgentTarget(agentTarget, admitted);
    return target && { ...target, toolDelivery: resolveAgentToolsDelivery(target.agentId, admitted),
      connectedAccountServiceIds: readDeclaredCatalogConnectedAccountServiceIds(admitted.catalogEntriesById[target.agentId]) };
  }

  // Bundled declarations are enough to author the legacy CLI recipe. The
  // receiver still resolves the selected contribution and checks readiness.
  const selectedTarget = AgentExecutionTargetV1Schema.safeParse(agentTarget);
  if (!selectedTarget.success) return null;
  const bundled = isLocalMachine
    ? getResolvedContributionRegistryForPlugin(selectedTarget.data.identity.pluginId)
    : createResolvedContributionRegistry(resolveSelectedBuiltInContributions({ agentIdentity: selectedTarget.data.identity }));
  const bundledTarget = resolveSessionCreationAgentTarget(agentTarget, bundled);
  if (bundledTarget) return { ...bundledTarget,
    toolDelivery: resolveAgentToolsDelivery(bundledTarget.agentId, bundled),
    connectedAccountServiceIds: readDeclaredCatalogConnectedAccountServiceIds(bundled.catalogEntriesById[bundledTarget.agentId]) };
  if (!readMachineAgentProjection || isLocalMachine) return null;
  const projection = await readMachineAgentProjection(executionTarget, context);
  if (!projection) return null;
  const agentId = readAgentRoutingIdForContributionIdentity(
    indexAgentRoutingIdsByContributionIdentity(Object.values(projection.agentsById)), agentTarget.identity,
  );
  const declaration = agentId ? projection.agentsById[agentId] : undefined;
  if (!declaration) return null;
  const projectedConnectedAccounts = declaration.connectedAccounts ?? [];
  return { agentId: declaration.id,
    ...(declaration.sessionModeDescriptor ? { sessionModeDescriptor: declaration.sessionModeDescriptor } : {}),
    backendTarget: projectResolvedAgentBackendTarget(agentTarget, declaration.id),
    nativeSandboxAvailable: declaration.capabilities?.nativeSandbox?.off === true,
    toolDelivery: declaration.capabilities?.tools?.delivery ?? 'unsupported',
    connectedAccountServiceIds: readAgentConnectedAccountServiceKeysV1(projectedConnectedAccounts), projectedConnectedAccounts };
}
