import type { ActionExecutorDeps, TeamCredentialResourceCatalogEntryV1 } from '@happier-dev/protocol';
import type { TeamCredentialRouteV1 } from '@happier-dev/protocol/teams';

import { SessionTeamCredentialBindingRejectedError } from '@/api/session/sessionCreationInitialAccess';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { readLeasedAgentProviderRequirements } from '@/plugins/runtime/providerBindings/adapter';
import { projectAgentProviderBrokerApplications } from '@/providers/broker/applicationProjection';
import {
  matchesTeamCredentialProviderApplicationV1,
  projectCustomDirectTeamCredentialApplicationsV1,
  type TeamCredentialProviderApplicationQueryV1,
  type TeamCredentialProviderApplicationV1,
} from '@happier-dev/protocol/teams/credentials/providerModelCatalogV1';
import { isDirectCredentialResourceWithdrawn, readSessionTeamCredentialResourceCatalog } from './sessionTeamCredentialCatalog';
import { createDirectCredentialWithdrawalError, SessionTeamCredentialLaunchUnavailableError } from './sessionTeamCredentialLaunchError';
import { projectTeamCredentialLaunchReadinessRefusal } from './sessionTeamCredentialReadiness';

/** Discover the worker's applications once; exact revalidation reads only its selected application. */
export async function readSessionTeamCredentialProviderModels(input: Readonly<{
  homeDomainAction: NonNullable<ActionExecutorDeps['homeDomainAction']>;
  lease: PluginRuntimeRegistryLease;
  agentId: string;
  agentTargetKey: string;
  resourceId: string;
  executionMachineId?: string;
  sessionId?: string;
  teamId: string | null;
  deliveryMode: TeamCredentialRouteV1;
  application?: TeamCredentialProviderApplicationV1;
  brokerModelId?: string;
  signal: AbortSignal;
}>): Promise<TeamCredentialResourceCatalogEntryV1['providerModels']> {
  const requirements = readLeasedAgentProviderRequirements(input);
  if (!requirements) {
    const code = input.lease.registry.contributes.agentDefinitionsById.has(input.agentId)
      ? 'provider_incompatible_with_agent'
      : 'agent_unavailable';
    throw new SessionTeamCredentialLaunchUnavailableError(code, 'agent_requirements');
  }
  const { application, deliveryMode } = input;
  const supported = readSessionTeamCredentialApplications(input, requirements).filter(candidate =>
    deliveryMode === 'direct' || 'implementationIdentity' in candidate);
  const applications = application
    ? supported.some(candidate => matchesTeamCredentialProviderApplicationV1(candidate, application))
      ? [application] : []
    : supported;
  if (application && applications.length === 0) {
    throw new SessionTeamCredentialLaunchUnavailableError('provider_incompatible_with_agent', 'agent_requirements');
  }
  const resources = await readSessionTeamCredentialResourceCatalog({
    homeDomainAction: input.homeDomainAction, applications, signal: input.signal,
    ...(input.teamId === null ? { resourceIds: [input.resourceId] } : { teamIds: [input.teamId], resourceId: input.resourceId }),
    ...(input.executionMachineId ? { executionMachineId: input.executionMachineId } : {}),
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    ...(input.brokerModelId ? { brokerModel: { resourceId: input.resourceId, modelId: input.brokerModelId } } : {}),
    requireAccountShares: input.deliveryMode === 'direct' && input.teamId === null,
  }).catch(error => {
    if (input.deliveryMode === 'direct' && error instanceof SessionTeamCredentialBindingRejectedError
      && error.reason === 'access_removed') {
      throw createDirectCredentialWithdrawalError(input.teamId ? 'team' : 'personal');
    }
    throw error;
  });
  const resource = resources.find(candidate => candidate.id === input.resourceId);
  if (input.deliveryMode === 'direct' && isDirectCredentialResourceWithdrawn(resource)) {
    throw createDirectCredentialWithdrawalError(input.teamId ? 'team' : 'personal');
  }
  if (resource) {
    if (resource.readiness.kind === 'policy_denied' && resource.readiness.reason) {
      throw new SessionTeamCredentialBindingRejectedError(resource.readiness.reason);
    }
    const refusal = projectTeamCredentialLaunchReadinessRefusal(resource, input.deliveryMode, 'readiness');
    if (refusal) {
      throw new SessionTeamCredentialLaunchUnavailableError(refusal.code, 'readiness', refusal.failureCause ? refusal : undefined);
    }
  }
  return resource?.providerModels ?? [];
}

export function readSessionTeamCredentialApplications(input: Readonly<{
    lease: PluginRuntimeRegistryLease;
    agentId: string;
    agentTargetKey: string;
}>, requirements = readLeasedAgentProviderRequirements(input)) {
    const target = { agentTargetKey: input.agentTargetKey, acceptedProtocols: requirements?.acceptsProtocols ?? [] };
    return [
        ...projectAgentProviderBrokerApplications({ ...target, registry: input.lease.registry.contributes }),
        ...projectCustomDirectTeamCredentialApplicationsV1(target),
    ];
}

export async function readQualifiedSessionTeamCredentialResources(input: Parameters<typeof readSessionTeamCredentialResourceCatalog>[0]
    & Readonly<{ lease: PluginRuntimeRegistryLease; agentId: string }>) {
    const resources = await readSessionTeamCredentialResourceCatalog(input);
    if (!resources.length) return resources;
    const { qualifySessionTeamCredentialProviderModels } = await import('@/providers/broker/sessionTeamCredentialProviderBinding');
    return Promise.all(resources.map(resource => qualifySessionTeamCredentialProviderModels({ ...input, resource })));
}
