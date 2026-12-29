import type { ManagedServiceRequest } from '@happier-dev/plugin-sdk/managed-services';
import type { ProviderBrokerRelayApplicationBindingV1 } from '@happier-dev/protocol';
import type { TeamCredentialResourceSummaryV1 } from '@happier-dev/protocol/teams';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import type { RuntimeProviderModelManagementServices } from '@/providers/modelManagement/runtimeServices';
import type { ProviderBrokerExternalRequestPolicySnapshot } from './providerBrokerRequestHandler';
import { teamCredentialBrokerResourceAcceptsMachine } from './teamCredentialBrokerSourceOwner';
import { resolveTeamCredentialBrokerSourceCatalog, resolveTeamCredentialResourceSourceCatalogs } from './resourceTestCandidate';
import { preserveBrokerSourceHealthFailure } from './sourceFailure';
import { pickSharedPoolAccount, type TeamCredentialShareAdmission } from './teamCredentialShareAdmission';
import { createTeamCredentialExternalModelCatalog, type TeamCredentialModelCatalogResolver } from './teamCredentialModelCatalog';
import { classifyTeamCredentialRequestRouteV1, evaluateTeamCredentialRequestPolicyV1 } from './requestPolicyV1';

type SourceResource = Pick<TeamCredentialResourceSummaryV1,
  'id' | 'teamId' | 'revision' | 'enabled' | 'brokerPlacement' | 'source' | 'requestPolicy'>;

type SourcePolicyInput = Readonly<{
  machineId: string;
  request: ManagedServiceRequest;
  shareAdmission: Pick<TeamCredentialShareAdmission, 'admit'>;
  readResource(resourceId: string, signal: AbortSignal): Promise<SourceResource | null>;
  readSourceModelCatalogs: RuntimeProviderModelManagementServices['readSourceModelCatalogs'];
}>;

/** A Home-named resource this Machine serves. The owner's record admits its source before a model list reads it. */
async function readAdmittedResource(
  input: SourcePolicyInput & Readonly<{ binding: import('@happier-dev/protocol/teams/credentials/resourceRefV1').TeamCredentialResourceRefV1 }>,
  signal: AbortSignal,
) {
  const resource = await input.readResource(input.binding.resourceId, signal);
  if (!teamCredentialBrokerResourceAcceptsMachine(resource, input.machineId)
    || resource.teamId !== input.binding.teamId) return null;
  const share = await input.shareAdmission.admit({ teamId: resource.teamId, resourceId: resource.id, source: resource.source, route: 'brokered' });
  return { resource, pickPoolAccount: pickSharedPoolAccount(share) };
}

/** The request policy of a resource Test: one named application of the source the Test was started for. */
export async function resolveTeamCredentialResourceTestRequestPolicy(input: SourcePolicyInput & Readonly<{
  binding: Pick<Extract<ProviderBrokerRelayApplicationBindingV1, { kind: 'resource_test' }>,
    'teamId' | 'resourceId' | 'expectedResourceRevision' | 'source' | 'application'>;
}>) {
  const signal = input.request.signal ?? new AbortController().signal;
  const admitted = await readAdmittedResource(input, signal);
  if (!admitted) return null;
  const { resource, pickPoolAccount } = admitted;
  if (resource.revision !== input.binding.expectedResourceRevision
    || !pluginJsonValuesEqual(resource.source, input.binding.source)) return null;
  // The broker serves its own source, so its catalog is that source's current projection, not the recipient
  // catalog: the custodian need not be an audience member of the resource it offers to others.
  const catalog = await resolveTeamCredentialBrokerSourceCatalog({
    machineId: input.machineId, teamId: resource.teamId, resourceId: resource.id,
    expectedResourceRevision: resource.revision, source: resource.source, application: input.binding.application,
    readSourceModelCatalogs: input.readSourceModelCatalogs, signal, pickPoolAccount,
  }).catch(preserveBrokerSourceHealthFailure);
  return catalog ? { resourceRevision: resource.revision, policy: resource.requestPolicy, application: input.binding.application,
    modelCatalog: projectRequestModelCatalog(catalog) } : null;
}

const projectRequestModelCatalog = (catalog: TeamCredentialModelCatalogResolver) => ({
  models: catalog.rows.map(row => ({ id: row.descriptor.id,
    ...(row.descriptor.name === undefined ? {} : { name: row.descriptor.name }) })),
  resolveModel: catalog.resolveModel,
});

/** External listing and inference consume one source observation. A coding
 * Agent is a downstream worker, never an input to this route's model set. */
export async function resolveTeamCredentialExternalRequestPolicy(input: SourcePolicyInput & Readonly<{
  binding: Extract<ProviderBrokerRelayApplicationBindingV1, { kind: 'external_api_key' }>;
}>): Promise<ProviderBrokerExternalRequestPolicySnapshot | null> {
  const signal = input.request.signal ?? new AbortController().signal;
  const admitted = await readAdmittedResource(input, signal);
  if (!admitted) return null;
  const { resource, pickPoolAccount } = admitted;
  const catalogs = await resolveTeamCredentialResourceSourceCatalogs({
    machineId: input.machineId, teamId: resource.teamId, resourceId: resource.id,
    expectedResourceRevision: resource.revision, source: resource.source,
    readSourceModelCatalogs: input.readSourceModelCatalogs, signal, pickPoolAccount,
  }).catch(preserveBrokerSourceHealthFailure) ?? [];
  if (input.request.method === 'GET' && input.request.pathAndQuery === '/v1/models') {
    const catalog = createTeamCredentialExternalModelCatalog(catalogs);
    return catalog ? { kind: 'model_catalog', resourceRevision: resource.revision, policy: resource.requestPolicy,
      applications: catalog.applications, modelCatalog: { models: catalog.models, resolveModel: catalog.resolveModel } } : null;
  }
  const route = classifyTeamCredentialRequestRouteV1(input.request.pathAndQuery);
  const protocol = route?.kind === 'openai_responses' ? 'openai-responses'
    : route?.kind === 'openai_chat_completions' ? 'openai-chat'
      : route?.kind === 'anthropic_messages' ? 'anthropic' : null;
  const protocolCatalogs = catalogs.filter(catalog => catalog.application.protocol === protocol);
  if (protocolCatalogs.length === 0) return { kind: 'denied', reasonCode: 'route_not_allowed' };
  const policy = resource.requestPolicy ?? { allowedProtocolKinds: null, allowedModelIds: null, reasoningEffort: null };
  const evaluatedCatalogs: TeamCredentialModelCatalogResolver[] = [];
  let firstFailure: Extract<ReturnType<typeof evaluateTeamCredentialRequestPolicyV1>, { ok: false }> | null = null;
  for (const catalog of protocolCatalogs) {
    const evaluated = evaluateTeamCredentialRequestPolicyV1({ policy, request: input.request,
      resolveModel: catalog.resolveModel });
    if (evaluated.ok) evaluatedCatalogs.push(catalog);
    else firstFailure ??= evaluated;
  }
  if (evaluatedCatalogs.length === 0) return { kind: 'denied', reasonCode: firstFailure?.reasonCode ?? 'resource_unavailable' };
  if (evaluatedCatalogs.length !== 1) return { kind: 'denied', reasonCode: 'route_not_allowed' };
  const catalog = evaluatedCatalogs[0]!;
  return { kind: 'application', resourceRevision: resource.revision, policy: resource.requestPolicy, application: catalog.application,
    modelCatalog: projectRequestModelCatalog(catalog) };
}
