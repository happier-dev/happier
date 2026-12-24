import { resolveProviderBindingCompatibilityFromSourceFactsV1 } from '@happier-dev/protocol/providers/binding-compatibility';
import { resolveProviderSecretBindingIdV1 } from '@happier-dev/protocol/providers/settings/operationsV1';
import type { AgentProviderRequirementsV1, ProviderModelDescriptorV1, ProviderSettingsV1 } from '@happier-dev/protocol';

import type { ResolvedProviderConnectionRecord } from '../registry';
import { resolveProviderSourceFacts } from '../registry/sourceFacts';

type ProviderConnectionTarget = Readonly<{
  record: ResolvedProviderConnectionRecord;
  providerSettings: ProviderSettingsV1;
}>;

type ProviderAgentCompatibilityInput = Readonly<{
  agentTargetKey: string;
  support: AgentProviderRequirementsV1;
  adapterVersion: number;
  model?: ProviderModelDescriptorV1;
}>;

export function prepareProviderConnectionBindingCompatibility(input: ProviderConnectionTarget) {
  const facts = resolveProviderSourceFacts(input.record);
  const runtimeCredentialConfigured = input.record.deployment.kind === 'external'
    && facts.credential?.required === false
    && resolveProviderSecretBindingIdV1(input.providerSettings, input.record.connectionId,
      input.record.machineId, facts.credential.slotId) !== null;
  return {
    facts,
    resolve: ({ agentTargetKey, support, model, adapterVersion }: ProviderAgentCompatibilityInput) =>
      resolveProviderBindingCompatibilityFromSourceFactsV1({
        agentTargetKey,
        endpoints: facts.endpointTemplates,
        credential: facts.credential,
        runtimeCredentialConfigured,
        agent: support,
        model,
        compatibilityOverrides: facts.compatibilityOverrides,
        adapterVersion,
      }),
  };
}

/** The compatibility result and fingerprint for one exact model; launch and projection read the same facts. */
export function resolveProviderModelCompatibility(input: ProviderConnectionTarget & ProviderAgentCompatibilityInput & Readonly<{
  model: ProviderModelDescriptorV1;
}>) {
  return prepareProviderConnectionBindingCompatibility(input).resolve(input);
}
