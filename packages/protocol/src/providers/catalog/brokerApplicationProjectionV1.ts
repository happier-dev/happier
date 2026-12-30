import { buildQualifiedPluginContributionKey } from '../../plugins/contributionIdentity.js';
import type { ProviderBrokerApplicationBindingV1, ProviderBrokerSourceApplicationBindingV1 } from '../brokerRouteGrantV1.js';
import type { ProviderWireProtocol } from '../capabilities/v1.js';
import { resolveProviderConnectedAccountDeclarationsV1, type ProviderContributionV1, type ProviderEndpointTemplateV1 } from '../contributions/v1.js';

/** Projects only an admitted declaration's endpoint and managed-runtime membership. */
type ApplicationEndpointInput = Readonly<{
  implementationIdentity: ProviderBrokerApplicationBindingV1['implementationIdentity'];
  agentTargetKey?: string;
  protocol: ProviderWireProtocol;
  endpointTemplates: readonly ProviderEndpointTemplateV1[];
  managedEndpointTemplateIds?: readonly string[];
  endpointTemplateId?: string;
}>;
export function projectApplicationEndpoint(input: ApplicationEndpointInput & { agentTargetKey: string }): ProviderBrokerApplicationBindingV1 | null;
export function projectApplicationEndpoint(input: ApplicationEndpointInput): ProviderBrokerSourceApplicationBindingV1 | null;
export function projectApplicationEndpoint(input: ApplicationEndpointInput): ProviderBrokerSourceApplicationBindingV1 | null {
  const endpoint = input.endpointTemplates.find(candidate => (
    candidate.protocol === input.protocol
    && (input.endpointTemplateId === undefined || candidate.id === input.endpointTemplateId)
    && (input.managedEndpointTemplateIds === undefined || input.managedEndpointTemplateIds.includes(candidate.id))
  ));
  return endpoint ? {
    ...(input.agentTargetKey === undefined ? {} : { agentTargetKey: input.agentTargetKey }),
    implementationIdentity: input.implementationIdentity,
    endpointTemplateId: endpoint.id,
    protocol: endpoint.protocol,
  } : null;
}

/** Declaration-only Team application demand. Exact source admission is owned by the broker. */
export function projectAgentProviderBrokerApplications(input: Readonly<{
  providers: readonly Readonly<{
    identity: ProviderBrokerApplicationBindingV1['implementationIdentity'];
    definition: ProviderContributionV1;
  }>[];
  agentTargetKey: string;
  acceptedProtocols: readonly ProviderWireProtocol[];
}>): readonly ProviderBrokerApplicationBindingV1[] {
  return input.providers.flatMap(provider => {
    const managedRuntime = provider.definition.managedRuntime;
    const endpointIds = managedRuntime?.endpointTemplateIds
      ?? projectProviderRequestAuthBrokerPurposes(provider).flatMap(family => family.endpointTemplateIds ?? []);
    // The Agent's own order decides, as for a personal connection: launch takes the first application that fits.
    return input.acceptedProtocols.flatMap(protocol => provider.definition.endpointTemplates.flatMap(endpoint => {
      if (endpoint.protocol !== protocol) return [];
      const directCandidate = !managedRuntime && provider.definition.credential?.transports.some(transport =>
        transport.uses.includes('runtime') && transport.protocols.includes(endpoint.protocol)
        && transport.destination.kind === 'httpHeader' && !transport.additionalCredentials?.length);
      if (!endpointIds.includes(endpoint.id) && !directCandidate) return [];
      return [{
        agentTargetKey: input.agentTargetKey,
        implementationIdentity: provider.identity,
        endpointTemplateId: endpoint.id,
        protocol: endpoint.protocol,
      }];
    }));
  });
}

/** A request-auth purpose with a declared broker endpoint can offer a qualified Account source. */
export function projectProviderRequestAuthBrokerPurposes(provider: Readonly<{
  identity: ProviderBrokerApplicationBindingV1['implementationIdentity'];
  definition: ProviderContributionV1;
}>) {
  if (provider.definition.managedRuntime) return [];
  const declarations = resolveProviderConnectedAccountDeclarationsV1(provider);
  const requestAuthPurposes = new Set(declarations.requestAuthUses.map(use => use.purpose));
  return declarations.connectedAccounts.filter(family =>
    family.endpointTemplateIds?.length && requestAuthPurposes.has(family.purpose));
}

/** A Provider's own token Account can use its single declared broker purpose
 * directly from the ordinary Account share. The Provider can own the model
 * catalog while the service is supplied by another plugin. */
export function projectOwnApiKeyAccountBrokerPurpose(provider: Parameters<typeof projectProviderRequestAuthBrokerPurposes>[0]) {
  if (provider.definition.credential?.kind !== 'apiKey') return null;
  const providerKey = buildQualifiedPluginContributionKey(provider.identity);
  const families = projectProviderRequestAuthBrokerPurposes(provider).filter(family => {
    if (family.credentialKinds?.length !== 1 || family.credentialKinds[0] !== 'token') return false;
    const catalog = family.catalogObservation;
    return buildQualifiedPluginContributionKey(family.service) === providerKey
      || (catalog && 'provider' in catalog && buildQualifiedPluginContributionKey(catalog.provider) === providerKey);
  });
  return families.length === 1 ? families[0]! : null;
}
