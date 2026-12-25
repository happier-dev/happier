import type { RequesterLaunchCatalogDemand } from '../agentRuntime/requesterLaunchCatalogs';
import { describeUnavailableAgentPlugin, createPluginEnablementUnavailableError } from '@/plugins/projection/registry/builtIn/enablement';
import { randomBytes } from 'node:crypto';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';

import { PluginAgentContributionV2Schema } from '@happier-dev/protocol/plugins/contributions/agentContributionV2';
import type { BackendTargetRefV2 } from '@happier-dev/protocol';
import { writePersistedBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';

import type {
    AgentRuntimeDaemonSessionDescriptorV1,
    AgentRuntimeRunnerBootstrapLaunchV1,
} from '@/agent/runtime/session/process/agentRuntimeRunnerProtocol';
import { activateAgentRuntimeContributionOnDemand } from '@/agent/runtime/registry/activationDemand';
import { configuration } from '@/configuration';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { indexAgentRoutingIdsByContributionIdentity, readAgentRoutingIdForContributionIdentity } from '@/plugins/projection/registry/agentRoutingIdentity';
import { PluginDiagnosticError } from '@/plugins/runtime/moduleFailure';

import {
  createForegroundAgentRuntimeBootstrapAuthorization,
  createRunnerAgentSessionBootstrapAuthorization,
} from '../agentRuntime/sessionBridgeAuthorization';
import type { SpawnPluginRuntimeLease } from './spawnPluginRuntimeLease';
import { resolveEngineBackendIdForCatalogAgent, resolveEngineRuntimeContribution } from '@/agent/runtime/registry/engineRegistry/contributions';
import {
  snapshotActivatedPluginRuntimeAuthority,
} from '@/plugins/runtime/lifecycle/activation/runtimeAuthority';

export async function prepareForegroundAgentRuntimeBootstrapForLease(input: Readonly<{
  target: BackendTargetRefV2;
  lease: PluginRuntimeRegistryLease;
  launch?: AgentRuntimeRunnerBootstrapLaunchV1;
  requesterCatalogs?: RequesterLaunchCatalogDemand;
}>) {
  const descriptor =
    await resolveRunnerAgentSessionDescriptorForLease(input);
  if (!descriptor) return null;
  return await createForegroundAgentRuntimeBootstrapAuthorization({
    happyHomeDir: configuration.happyHomeDir,
    publicReleaseRing: configuration.publicReleaseRing,
    capability: randomBytes(32).toString('base64url'),
    descriptor,
    requesterCatalogs: input.requesterCatalogs,
    ...(input.launch ? { launch: input.launch } : {}),
  });
}

export async function prepareRunnerAgentSessionBootstrap(
  input: Readonly<{
    target: BackendTargetRefV2;
    pluginRuntimeLease: SpawnPluginRuntimeLease;
    launch?: AgentRuntimeRunnerBootstrapLaunchV1;
  }>,
) {
  const lease = await input.pluginRuntimeLease.acquire();
  return await prepareRunnerAgentSessionBootstrapForLease({
    target: input.target,
    lease,
    ...(input.launch ? { launch: input.launch } : {}),
  });
}

export async function prepareRunnerAgentSessionBootstrapForLease(
  input: Readonly<{
    target: BackendTargetRefV2;
    lease: PluginRuntimeRegistryLease;
    launch?: AgentRuntimeRunnerBootstrapLaunchV1;
  }>,
) {
  const descriptor =
    await resolveRunnerAgentSessionDescriptorForLease(input);
  if (!descriptor) return null;
  return await createRunnerAgentSessionBootstrapAuthorization({
    happyHomeDir: configuration.happyHomeDir,
    publicReleaseRing: configuration.publicReleaseRing,
    descriptor,
    ...(input.launch ? { launch: input.launch } : {}),
  });
}

export async function resolveRunnerAgentSessionDescriptorForLease(
  input: Readonly<{
    target: BackendTargetRefV2;
    lease: PluginRuntimeRegistryLease;
  }>,
): Promise<AgentRuntimeDaemonSessionDescriptorV1 | null> {
  const lease = input.lease;
  // A configured definition is an instance of its declared Agent. Resolve that
  // identity in this lease rather than looking up the definition as an Agent id.
  const isConfigured = input.target.configuredBackendId !== undefined || input.target.sourceKind === 'configured';
  const selected = isConfigured ? writePersistedBackendTargetRefV2(input.target) : null;
  const configuredAgentId = selected?.kind === 'agent' ? readAgentRoutingIdForContributionIdentity(
      indexAgentRoutingIdsByContributionIdentity([...lease.registry.contributes.agentDefinitionsById.values()]),
      selected.identity,
    )
    : null;
  const backendId = isConfigured
    ? configuredAgentId ? resolveEngineBackendIdForCatalogAgent(lease.registry.contributes, configuredAgentId) : null
    : input.target.backendId;
  const backend = backendId ? resolveEngineRuntimeContribution(
    lease.registry.contributes,
    backendId,
  ) : null;
  if (!backend) {
    const unavailable = lease.registry.contributes.unavailableAgentPluginsByBackendId?.[input.target.backendId];
    const pluginId = unavailable?.pluginId ?? (selected?.kind === 'agent' ? selected.identity.pluginId : null);
    const enablement = pluginId ? lease.registry.contributes.pluginEnablementById?.[pluginId] : undefined;
    if (pluginId && (unavailable || enablement?.enabled === false)) {
      const code = unavailable?.code ?? enablement?.unavailableCode ?? 'plugin_disabled';
      const message = describeUnavailableAgentPlugin({ code, unavailableCause: (unavailable ?? enablement)?.unavailableCause }, 'This Agent plugin is disabled. Re-enable it in Plugins to resume this Session.');
      throw createPluginEnablementUnavailableError(unavailable ?? enablement!, message);
    }
    if (isConfigured) return null;
    throw new PluginError({
      code: 'target_unavailable',
      message: `Agent '${input.target.backendId}' is unavailable in the admitted plugin registry`,
    });
  }
  const activation = await activateAgentRuntimeContributionOnDemand(lease.registry, backend.agentId);
  const registration = lease.registry.agentRuntimesByAgentId.get(backend.agentId);
  if (!registration?.hasPrimaryRuntime) {
    const diagnostic = activation.find(result => result.pluginId === backend.pluginId)?.diagnostics[0];
    if (diagnostic) throw new PluginDiagnosticError(diagnostic);
    throw new Error(
      `Runner Agent runtime '${backend.pluginId ?? 'unknown'}/${backend.agentId}' was not published by activation`,
    );
  }
  const runtimeAuthority = snapshotActivatedPluginRuntimeAuthority(
    lease.registry,
    registration.pluginId,
  );
  if (!runtimeAuthority) {
    throw new Error(
      `Activated Agent runtime authority is unavailable for plugin '${registration.pluginId}'`,
    );
  }
  const agent = lease.registry.contributes.agentDefinitionsById.get(backend.agentId);
  if (
    !agent?.richDefinition
    || !agent.identity
    || agent.pluginId !== registration.pluginId
    || agent.identity.pluginId !== registration.pluginId
    || agent.richDefinition.provenance !== agent.provenance
  ) {
    throw new Error(
      `Activated Agent declaration is unavailable for plugin '${registration.pluginId}'`,
    );
  }
  const agentDefinition = PluginAgentContributionV2Schema.parse(
    {
      ...agent.richDefinition.definition,
      id: agent.identity.localId,
    },
  );
  return {
    v: 1,
    pluginId: registration.pluginId,
    pluginVersion: registration.pluginVersion,
    // The registry remains keyed by the canonical host routing id, and the
    // corridor's descriptor carries exactly that routing id. The manifest-local
    // id is reserved for contributor factory construction; the always-qualified
    // activation/service key travels only on the runner binding.
    agentId: agent.id,
    backendId: backend.id,
    occurrenceId: registration.occurrenceId,
    sourceCustody: registration.sourceCustody,
    agentDeclaration: {
      provenance: agent.provenance,
      source: agent.source,
      definition: agentDefinition,
    },
    runtimeAuthority: {
      runtimeCapabilities: [...runtimeAuthority.runtimeCapabilities],
    },
  };
}
