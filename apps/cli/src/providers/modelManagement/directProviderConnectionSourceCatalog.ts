import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { matchesTeamCredentialProviderApplicationV1 } from '@happier-dev/protocol/teams/credentials/providerModelCatalogV1';
import { ProviderModelBindingSourceV1Schema } from '@happier-dev/protocol/providers/binding-compatibility';
import { projectApplicationEndpoint } from '@happier-dev/protocol/providers/catalog/brokerApplicationProjectionV1';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import { createProviderEndpointSetFingerprintV2 } from '@happier-dev/protocol/providers/securityFingerprintsV1';
import { DaemonProviderModelProjectionResponseV1Schema, type DaemonProviderModelProjectionRequestV1, type DaemonProviderModelProjectionResponseV1 } from '@happier-dev/protocol/rpc/providers';
import { computeTeamCredentialSourceMemberKeyV1 } from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import type { TeamCredentialDirectMaterialPayloadV1 } from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import type { TeamCredentialDirectMaterialOpener } from '@happier-dev/protocol/teams/credentials/directMaterialOpenerV1';
import { TeamCredentialSessionPolicyRefusalV1Schema } from '@happier-dev/protocol/teams/credentials/resourceReadinessV1';

import { presentProviderCatalogObservation } from '@/providers/catalog/assemble';
import { awaitWithinProviderOperation, type ProviderOperationLifetime } from '@/providers/operationLifetime';
import { readSealedProviderCatalog } from '@/providers/probe/catalog';
import type { createProviderProbeHttpClient } from '@/providers/probe/client';
import type { ResolveContributedProviderCatalogParsers } from '@/providers/probe/runtimeServices';
import { getProviderContribution, type ProviderContributionRegistryView } from '@/providers/registry';
import { readProviderModelNameCatalog } from '@/providers/registry/contributions';
import { resolveProviderSourceFacts } from '@/providers/registry/sourceFacts';

import { CUSTOM_TEAM_PROVIDER_LABEL, projectCustomDirectProviderApplication, projectProviderSourceCatalogApplication } from './providerConnectionSourceCatalog';

type CatalogReader = Pick<ReturnType<typeof createProviderProbeHttpClient>, 'getCatalog'>;

export function readSealedDirectProviderSourceFacts(
  material: Extract<TeamCredentialDirectMaterialPayloadV1['material'], { kind: 'provider_api_key' }>,
  registry: ProviderContributionRegistryView,
) {
  const { provider, custom, endpoints } = material.runtimeBinding;
  if (custom) return { name: CUSTOM_TEAM_PROVIDER_LABEL,
    facts: resolveProviderSourceFacts({ source: { kind: 'custom', template: custom.template }, deployment: { kind: 'external' }, endpoints }) };
  const definition = provider?.definitionRevision === 1
    ? getProviderContribution(registry, buildQualifiedPluginContributionKey(provider.identity))?.definition : undefined;
  return definition ? { name: definition.name, facts: definition } : null;
}

/** Reads the sealed recipient material for this projection only. */
export async function projectDirectProviderConnectionSourceCatalog(input: Readonly<{
  request: DaemonProviderModelProjectionRequestV1;
  open: TeamCredentialDirectMaterialOpener['open'];
  client: CatalogReader;
  resolveParsers: ResolveContributedProviderCatalogParsers;
  registry: ProviderContributionRegistryView;
  lifetime: ProviderOperationLifetime;
}>): Promise<DaemonProviderModelProjectionResponseV1> {
  const { request } = input;
  const { directCatalog: selector, providerConnection: source, machineId, agentTargetKey } = request;
  if (!selector || !source) return { status: 'error', error: createProviderErrorV1('provider_catalog_unavailable') };
  try {
    const opened = await awaitWithinProviderOperation(input.open({
      teamId: selector.teamId, resourceId: selector.resourceId, sourceMemberKey: selector.sourceMemberKey,
      slot: { kind: 'provider_model' },
      consumer: { kind: 'provider_model_catalog', machineId, expectedResourceRevision: selector.expectedResourceRevision,
        ...(selector.plannedSession ? { plannedSession: selector.plannedSession } : {}),
        ...(selector.sessionId ? { sessionId: selector.sessionId } : {}) },
      signal: input.lifetime.signal,
    }), input.lifetime);
    if (!opened.ok) {
      const operationError = 'operationError' in opened ? opened.operationError.error : undefined;
      if (operationError === CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired) {
        return { status: 'error', error: createProviderErrorV1(operationError) };
      }
      const refusal = TeamCredentialSessionPolicyRefusalV1Schema.safeParse(operationError);
      return { status: 'error', error: createProviderErrorV1('provider_authorization_changed'),
        ...(refusal.success ? { teamCredentialReadiness: { kind: 'policy_denied', reason: refusal.data } } : {}) };
    }
    const { material, sourceMember } = opened.payload;
    if (opened.payload.resourceRevision !== selector.expectedResourceRevision || opened.payload.sourceVersion !== selector.sourceVersion
      || computeTeamCredentialSourceMemberKeyV1(sourceMember) !== selector.sourceMemberKey
      || sourceMember.kind !== 'provider_credential_slot' || sourceMember.connectionId !== source.connectionId
      || material.kind !== 'provider_api_key') {
      return { status: 'error', error: createProviderErrorV1('provider_authorization_changed') };
    }
    const { provider, custom, endpoints } = material.runtimeBinding;
    const sourceFacts = readSealedDirectProviderSourceFacts(material, input.registry);
    if (!sourceFacts) return { status: 'error', error: createProviderErrorV1('provider_contribution_unavailable') };
    const { name, facts } = sourceFacts;
    const applications = endpoints.flatMap(({ credentialTransport, ...endpoint }) => {
      const template = facts.endpointTemplates.find(template => template.id === endpoint.endpointTemplateId);
      if (!template) return [];
      const application = provider
        ? projectApplicationEndpoint({ implementationIdentity: provider.identity, agentTargetKey,
          protocol: endpoint.protocol, endpointTemplates: facts.endpointTemplates, endpointTemplateId: endpoint.endpointTemplateId })
        : projectCustomDirectProviderApplication(agentTargetKey, template);
      if (!application || request.application && !matchesTeamCredentialProviderApplicationV1(request.application, application)) return [];
      return [{ application, template, directMaterialization: provider ? { endpoint, credentialTransport } : undefined }];
    });
    if (!applications.length) return { status: 'error', error: createProviderErrorV1('provider_incompatible_with_agent') };

    const catalog = facts.catalog;
    const presentation = presentProviderCatalogObservation({
      catalog, manualModels: custom?.manualModels, connectionId: source.connectionId, machineId,
      modelNameCatalog: readProviderModelNameCatalog(input.registry),
      probeState: 'probes' in catalog
        ? await readSealedProviderCatalog({
          material, probes: catalog.probes, client: input.client,
          context: { connectionId: source.connectionId, machineId }, lifetime: input.lifetime,
          resolveParsers: () => provider ? input.resolveParsers(provider.identity) : Promise.resolve(null),
        })
        : { snapshot: null, staleProbeModels: [] },
    });
    const endpointSetFingerprint = createProviderEndpointSetFingerprintV2({
      endpoints: endpoints.map(endpoint => ({ endpointTemplateId: endpoint.endpointTemplateId, endpoint })),
    });
    const groups = applications.map(({ application, template, directMaterialization }) => {
      const sourceFacts = ProviderModelBindingSourceV1Schema.parse({
        endpoint: { id: template.id, protocol: template.protocol, capabilities: template.capabilities,
          modelIdPattern: template.modelIdPattern },
        credential: facts.credential, compatibilityOverrides: facts.compatibilityOverrides,
      });
      const { rows, sourceRevision } = projectProviderSourceCatalogApplication({
        application, presentation, sourceFacts, directMaterialization, endpointSetFingerprint,
        connectionSecurityFingerprint: source.expectedConnectionSecurityFingerprint,
        activationOccurrenceId: provider
          ? input.registry.providerActivationOccurrenceIdsByPluginId?.get(provider.identity.pluginId) ?? 'no-provider-activation-occurrence'
          : 'custom-provider',
      });
      return {
        connectionId: source.connectionId, providerName: name, connectionName: name,
        connectionRole: 'named', connectionDisplayNameMode: 'automatic', connectionRevision: selector.expectedResourceRevision,
        sourceAuthority: { connectionSecurityFingerprint: source.expectedConnectionSecurityFingerprint, ...(provider ? { provider } : {}) },
        sourceRevision,
        authorization: { authorized: true }, modelLoadAction: 'descriptor_absent', modelLoadPreflightPolicy: null,
        manualModelPolicy: catalog.manualModelPolicy, supportsFreeformModelIds: false, suppressedConnectedServiceIds: [],
        rows: rows.map(row => ({ ...row, ref: { agentTargetKey, providerConnectionId: source.connectionId, modelId: row.descriptor.id } })),
      };
    });
    return DaemonProviderModelProjectionResponseV1Schema.parse({ status: 'success', agentTargetKey, groups, currentSelectionRecovery: null });
  } catch {
    // The local HTTP and parser failures can carry provider-authored text.
    input.lifetime.signal?.throwIfAborted();
    return { status: 'error', error: createProviderErrorV1('provider_catalog_unavailable') };
  }
}
