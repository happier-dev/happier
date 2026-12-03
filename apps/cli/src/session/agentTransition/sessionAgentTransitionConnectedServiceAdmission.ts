import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { mergeSessionTeamCredentialBindingIntents, type SessionTeamCredentialBindingIntentListV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';

import type { observeConnectedServiceAuthForSpawn } from '@/daemon/connectedServices/resolveConnectedServiceAuthForSpawn';
import { readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import type { StoredCredentials } from '@/persistence';
import { resolveTeamConnectedAccountGroupMemberForSession, type createCredentialsSpawnConnectedServicesTeamResourceCatalogResolver } from '@/session/services/spawnConnectedServicesDefaults';
import type { validateSessionAgentTransitionTeamBindings } from '@/session/transport/http/sessionsHttp';

type Observation = Parameters<typeof observeConnectedServiceAuthForSpawn>[0];

export async function prepareTransitionConnectedServiceAdmission(params: Readonly<{
  agentId: Observation['agentId'];
  connectedServices: ConnectedServiceBindingsV2;
  teamCredentialBindings?: SessionTeamCredentialBindingIntentListV1;
  credentials: StoredCredentials;
  sessionId: string;
  signal?: AbortSignal;
  externalAction?: Parameters<typeof validateSessionAgentTransitionTeamBindings>[0]['externalAction'];
  createTeamCredentialResourceCatalogResolver: typeof createCredentialsSpawnConnectedServicesTeamResourceCatalogResolver;
  validateTeamBindings: typeof validateSessionAgentTransitionTeamBindings;
}>) {
  const { readCurrentCatalogHook } = await import('@/agent/catalog/runtimeEntry');
  const { resolveQualifiedPurposeBindingSnapshotForAgentSpawn } =
    await import('@/daemon/connectedServices/requestAuth/prepareConnectedAccountRequestAuthForSpawn');
  const readPurposeSnapshot = (bindings: ConnectedServiceBindingsV2, teamCredentialBindings = params.teamCredentialBindings) =>
    readCurrentCatalogHook(params.agentId, catalogEntry => resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
      agentId: params.agentId, bindings, teamCredentialBindings, contributions: readCurrentContributionRegistry(), catalogEntry,
    }));
  const purposeSnapshot = await readPurposeSnapshot(params.connectedServices);
  const admitTeamGroupMember = async ({ resource, service }: Parameters<NonNullable<Observation['admitTeamGroupMember']>>[0]) => {
    const serviceId = buildQualifiedPluginContributionKey(service);
    const { selection, intents } = await resolveTeamConnectedAccountGroupMemberForSession({
      ...resource, service,
      purposes: purposeSnapshot?.authorizedPurposes?.filter(scope => scope.serviceRefs.some(ref =>
        buildQualifiedPluginContributionKey(ref) === serviceId)).map(scope => scope.purpose) ?? [],
      resolveTeamCredentialResourceCatalog: params.createTeamCredentialResourceCatalogResolver(params.credentials),
      signal: params.signal,
    });
    const teamCredentialBindings = mergeSessionTeamCredentialBindingIntents({
      explicit: intents, admitted: params.teamCredentialBindings ?? null,
    });
    const connectedServices = { v: 2 as const, bindingsByServiceId: {
      ...params.connectedServices.bindingsByServiceId, [serviceId]: selection,
    } };
    const purposes = await readPurposeSnapshot(connectedServices, teamCredentialBindings);
    const admitted = await params.validateTeamBindings({
      token: params.credentials.token, sessionId: params.sessionId, bindings: intents, signal: params.signal,
      externalAction: params.externalAction,
    });
    if (!admitted.ok) {
      throw createActionExecuteFailureError({
        ok: false, errorCode: admitted.reason, error: 'The Home refused Team delivery for this Session.',
      });
    }
    return { selection: { ...selection, kind: 'team_resource' as const, serviceId }, purposes, connectedServices, teamCredentialBindings };
  };
  return { resolveQualifiedPurposeBindingSnapshot: () => purposeSnapshot, admitTeamGroupMember };
}
