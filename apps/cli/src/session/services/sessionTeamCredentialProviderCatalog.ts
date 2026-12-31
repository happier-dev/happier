import { resolveBundledAgentIdFromContributionIdentity } from '@happier-dev/agents/runtime/identity/routing';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { teamCredentialRefusalCodeV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';
import { selectActivePoolTeamModelV1 } from '@happier-dev/protocol/teams/credentials/teamCredentialModelCatalogV1';
import type { TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol/teams/credentials/providerModelSelectionV1';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import { resolveExecutionRunRuntimeBackendId } from '@/agent/runtime/bridges/executionRun/backendTargets';
import type { ResolvedContributionRegistry } from '@/plugins/projection/registry/types';
import type { AgentProviderRequirementsV1 } from '@happier-dev/protocol/providers/compatibility/v1';
import type { StoredCredentials } from '@/persistence';
import type { ActionExecutorDeps, TeamCredentialResourceCatalogEntryV1 } from '@happier-dev/protocol';
import { RpcError } from '@happier-dev/protocol/rpc/errors';
import type { TeamCredentialRouteV1 } from '@happier-dev/protocol/teams';

import { resolveRetainedTeamProviderBindingRevisionV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { logger } from '@/ui/logger';
import type { ReadSessionConfigOptionTeamModel } from '@/providers/sessions/sessionConfigOptionControl';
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
import { createDirectCredentialWithdrawalError, projectTeamCredentialLaunchFailure, readTeamCredentialLaunchFailureCode, SessionTeamCredentialLaunchUnavailableError } from './sessionTeamCredentialLaunchError';
import { projectTeamCredentialLaunchReadinessRefusal } from './sessionTeamCredentialReadiness';

/** Choose the model on the requester's active borrowed pool member, using the addressed Machine's offer. */
export async function selectCliPoolTeamModel(
  input: Readonly<{ credentials: StoredCredentials; serverHttpBaseUrl: string; machineId?: string;
    signal?: AbortSignal; allowDirect: boolean }>,
  { teamId, resourceId }: Readonly<{ teamId: string; resourceId: string }>,
  { key: agentTargetKey, target, resolvedAgentId }: Readonly<{ key: string; target: AgentExecutionTargetV1; resolvedAgentId?: string }>,
  modelId?: string,
): Promise<TeamCredentialProviderModelSelectionV1> {
  const { credentials, serverHttpBaseUrl, machineId, signal, allowDirect } = input;
  const refuse = (errorCode: string): never => {
    throw createActionExecuteFailureError({ ok: false, errorCode, error: errorCode, effectAttempted: false });
  };
  return runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
    try {
      // The command authors a selection from declarations. The receiving Machine admits it against its runtime.
      const agentId = resolvedAgentId ?? (allowDirect
        ? resolveBundledAgentIdFromContributionIdentity(target.identity)
        : resolveExecutionRunRuntimeBackendId(target));
      if (!agentId) return refuse('provider_incompatible_with_agent');
      const registry = readCurrentContributionRegistry();
      const applications = projectTeamCredentialApplications(registry, agentTargetKey,
        registry.agentDefinitionsById.get(agentId)?.definition.providerRequirements);
      if (!applications.length) return refuse('provider_incompatible_with_agent');
      const { createAccountServerActionDeps } = await import('@/api/accountServerActionDeps');
      const { homeDomainAction } = createAccountServerActionDeps({ credentials, token: credentials.token });
      if (!homeDomainAction) return refuse('provider_catalog_unavailable');
      const resources = await readSessionTeamCredentialResourceCatalog({
        homeDomainAction, applications, teamIds: [teamId], resourceIds: [resourceId], executionMachineId: machineId, signal,
      });
      const resource = resources.find(row => row.teamId === teamId && row.id === resourceId);
      if (!resource) return refuse(teamCredentialRefusalCodeV1('access_removed'));
      const selected = selectActivePoolTeamModelV1({ resource, agentTargetKey, modelId, allowDirect });
      if (!selected.selection) return refuse(selected.errorCode);
      return selected.selection;
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof SessionTeamCredentialBindingRejectedError) return refuse(teamCredentialRefusalCodeV1(error.reason));
      const code = readTeamCredentialLaunchFailureCode(error);
      if (code) return refuse(code);
      throw error;
    }
  });
}

/** Read the Home projection for the authored selection without opening a Provider binding. */
export function createSessionTeamConfigOptionModelReader(
  acquireLease: () => Promise<PluginRuntimeRegistryLease>,
): ReadSessionConfigOptionTeamModel {
  return async ({ ref, credentials, agentId, sessionId, machineId, signal }) => {
    const { createAccountServerActionDeps } = await import('@/api/accountServerActionDeps');
    const { homeDomainAction } = createAccountServerActionDeps({ credentials, token: credentials.token });
    if (!homeDomainAction) throw new RpcError('provider_catalog_unavailable', 'provider_catalog_unavailable');
    const lease = await acquireLease();
    try {
      const rows = await readSessionTeamCredentialProviderModels({
        ...ref, agentId, homeDomainAction, lease, sessionId, executionMachineId: machineId,
        brokerModelId: ref.modelId, signal: signal ?? new AbortController().signal,
      });
      const row = rows.find(({ selection, availability }) => availability === 'available'
        && selection.agentTargetKey === ref.agentTargetKey && selection.modelId === ref.modelId
        && resolveRetainedTeamProviderBindingRevisionV1(ref, selection, { requireExactRevision: true }) !== null);
      if (!row) throw new SessionTeamCredentialLaunchUnavailableError('team_credential_provider_selection_not_current', 'model_selection');
      return row.descriptor;
    } catch (error) {
      if (error instanceof SessionTeamCredentialBindingRejectedError) {
        throw new RpcError(error.message, error.reason);
      }
      const refusal = projectTeamCredentialLaunchFailure(error, 'model_catalog', 'provider_catalog_unavailable');
      throw new RpcError(refusal.message, refusal.code, refusal.failureCause.actionCause);
    } finally {
      await lease.release().catch(() => logger.infoFile('[API] Team model catalog lease cleanup failed'));
    }
  };
}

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
    return projectTeamCredentialApplications(input.lease.registry.contributes, input.agentTargetKey, requirements);
}

function projectTeamCredentialApplications(
    registry: Pick<ResolvedContributionRegistry, 'providersByContributionKey'>,
    agentTargetKey: string,
    requirements: AgentProviderRequirementsV1 | null | undefined,
): TeamCredentialProviderApplicationQueryV1[] {
    const target = { agentTargetKey, acceptedProtocols: requirements?.acceptsProtocols ?? [] };
    return [
        ...projectAgentProviderBrokerApplications({ ...target, registry }),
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
