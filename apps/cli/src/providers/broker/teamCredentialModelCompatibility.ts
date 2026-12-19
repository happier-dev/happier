import type { TeamCredentialProviderModelCatalogEntryV1, TeamCredentialRouteV1 } from '@happier-dev/protocol/teams';
import { resolveProviderBindingCompatibilityFromSourceFactsV1, ProviderModelBindingSourceV1Schema } from '@happier-dev/protocol/providers/binding-compatibility';
import { createProviderErrorV1, providerBindingIncompatibilityCodeV1 } from '@happier-dev/protocol/providers/errors';
import { projectProviderModelReasoningForAgent } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { activateAgentRuntimeContributionOnDemand } from '@/agent/runtime/registry/activationDemand';
import { readLeasedAgentProviderBindingAdapter } from '@/plugins/runtime/providerBindings/adapter';
import { providerBrokerLocalCredentialRequirement } from './providerBrokerPrivateProtocol';

export type TeamCredentialModelCompatibilityInput = Pick<TeamCredentialProviderModelCatalogEntryV1,
  'descriptor' | 'application' | 'sourceFacts'> & Partial<Pick<TeamCredentialProviderModelCatalogEntryV1,
  'availability' | 'direct'>> & Readonly<{ deliveryMode: TeamCredentialRouteV1 }>;

/** The source supplies declarations; experimental Team pairings are informational.
 * Only this worker's admitted adapter establishes compatibility. */
export async function resolveTeamCredentialModelCompatibility(input: Readonly<{
  model: TeamCredentialModelCompatibilityInput;
  lease: PluginRuntimeRegistryLease;
  agentId: string;
  signal?: AbortSignal;
}>) {
  await activateAgentRuntimeContributionOnDemand(input.lease.registry, input.agentId);
  const adapter = readLeasedAgentProviderBindingAdapter(input);
  const facts = ProviderModelBindingSourceV1Schema.safeParse(input.model.sourceFacts);
  if (!adapter || !facts.success || facts.data.endpoint.id !== input.model.application.endpointTemplateId
    || facts.data.endpoint.protocol !== input.model.application.protocol) {
    throw Object.assign(new Error('provider_incompatible_with_agent'), createProviderErrorV1('provider_incompatible_with_agent'));
  }
  const credential = input.model.deliveryMode === 'brokered'
    ? providerBrokerLocalCredentialRequirement(input.model.application.protocol, adapter.support) : facts.data.credential;
  if (input.model.deliveryMode === 'brokered' && !credential) {
    throw Object.assign(new Error('provider_incompatible_with_agent'), createProviderErrorV1('provider_incompatible_with_agent'));
  }
  const runtimeCredentialConfigured = input.model.deliveryMode === 'direct'
    && input.model.availability === 'available' && input.model.direct != null;
  const compatibility = resolveProviderBindingCompatibilityFromSourceFactsV1({
    agentTargetKey: input.model.application.agentTargetKey, agent: adapter.support,
    adapterVersion: adapter.adapter.adapterVersion, endpoints: [facts.data.endpoint],
    credential: credential ?? undefined,
    runtimeCredentialConfigured,
    compatibilityOverrides: facts.data.compatibilityOverrides, model: input.model.descriptor,
  });
  return { compatibility: { ...compatibility, confirmed: compatibility.result.status !== 'incompatible' },
    descriptor: projectProviderModelReasoningForAgent(input.model.descriptor, adapter.support, input.model.application.protocol) };
}

export async function assertTeamCredentialModelAdmission(input: Parameters<typeof resolveTeamCredentialModelCompatibility>[0]): Promise<TeamCredentialModelCompatibilityInput['descriptor']> {
  input.signal?.throwIfAborted();
  const { compatibility, descriptor } = await resolveTeamCredentialModelCompatibility(input);
  input.signal?.throwIfAborted();
  if (compatibility.result.status === 'incompatible') {
    const code = providerBindingIncompatibilityCodeV1(compatibility.result);
    throw Object.assign(new Error(code), createProviderErrorV1(code));
  }
  return descriptor;
}
