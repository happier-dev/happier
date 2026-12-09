import { isProviderBindingCompatibilityDeclarationSatisfiableV1, resolveProviderBindingCompatibilityWithFingerprintV1 } from '@happier-dev/protocol/providers/binding-compatibility';
import { hasProviderExperimentalConfirmation } from '@happier-dev/protocol/providers/settings/v1';
import { resolveProviderSecretBindingIdV1 } from '@happier-dev/protocol/providers/settings/operationsV1';
import type { AgentProviderRequirementsV1, ProviderModelDescriptorV1, ProviderSettingsV1 } from '@happier-dev/protocol';

import type { ResolvedProviderConnectionRecord } from '../registry';
import { resolveProviderSourceFacts } from '../registry/sourceFacts';

export { hasProviderExperimentalConfirmation };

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
      resolveProviderBindingCompatibilityWithFingerprintV1({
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

/** Atomic compatibility result/fingerprint/confirmation owner for spawn and projection. */
export function resolveProviderModelCompatibility(input: ProviderConnectionTarget & ProviderAgentCompatibilityInput & Readonly<{
  model: ProviderModelDescriptorV1;
  /** A current Team resource is admitted by its owning source, independently of personal consent. */
  teamCredentialResource?: Readonly<{ resourceId: string; resourceRevision: number }>;
}>) {
  const { resolve, facts } = prepareProviderConnectionBindingCompatibility(input);
  const compatibility = resolve(input);
  const declaredManagedModel = input.record.deployment.kind === 'managedLocal'
    && 'staticModels' in facts.catalog
    && facts.catalog.staticModels.some(model => model.id === input.model.id);
  return resolveProviderCompatibilityConfirmation({ compatibility, declaredManagedModel,
    providerSettings: input.providerSettings, confirmationSource: { connectionId: input.record.connectionId },
    agentTargetKey: input.agentTargetKey, modelId: input.model.id,
    teamCredentialResource: input.teamCredentialResource });
}

/** Shared consent decision for saved connections and exact Connected Account sources. */
export function resolveProviderCompatibilityConfirmation(input: Readonly<{
  compatibility: ReturnType<typeof resolveProviderBindingCompatibilityWithFingerprintV1>;
  declaredManagedModel: boolean;
  providerSettings?: Pick<ProviderSettingsV1, 'experimentalBindingConfirmations'> | null;
  confirmationSource: Pick<Parameters<typeof hasProviderExperimentalConfirmation>[0], 'connectionId' | 'catalogSourceKey' | 'connectedAccountTarget'>;
  agentTargetKey: string;
  modelId: string;
  teamCredentialResource?: Readonly<{ resourceId: string; resourceRevision: number }>;
}>) {
  const { compatibility } = input;
  const declarationSatisfiesEvidence = input.declaredManagedModel
    && isProviderBindingCompatibilityDeclarationSatisfiableV1(compatibility.result);
  return Object.freeze({
    ...compatibility,
    confirmed: compatibility.result.status === 'experimental'
      ? declarationSatisfiesEvidence || input.teamCredentialResource !== undefined || Boolean(input.providerSettings && hasProviderExperimentalConfirmation({
          providerSettings: input.providerSettings,
          ...input.confirmationSource,
          agentTargetKey: input.agentTargetKey,
          modelId: input.modelId,
          compatibilityFingerprint: compatibility.compatibilityFingerprint,
          confirmationScope: compatibility.result.confirmationScope,
        }))
      : compatibility.result.status === 'verified',
  });
}
