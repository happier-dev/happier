import { ApprovalProfileIdV1Schema } from '@happier-dev/protocol/actions/approvalProfiles';
import {
  AutomationKeptConversationRecipientContextV1Schema,
  AutomationTriggerRecipientContextV1Schema,
  openAutomationKeptConversationRecipientV1,
  sealAutomationKeptConversationEvidenceV1,
  sealAutomationRunTriggerEvidenceEnvelopeV1,
  type AutomationTriggerEvidenceEnvelopeV1,
  type AutomationTriggerInstallationOccurrenceV1,
} from '@happier-dev/protocol/automations/automationEventTriggerEvidence';
import type { AutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceKeyV1';
import type { AutomationRunTriggerEvidenceV1 } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { openAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import type { AccountScopedContentCryptoMaterial, AdmittedAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';

import axios from '@/api/client/credentialAxios';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { configuration } from '@/configuration';
import { readAccountE2eeCustody, type StoredCredentials } from '@/persistence';
import { resolveServerHttpBaseUrl } from '@/session/transport/http/serverHttpBaseUrl';
import { logger } from '@/ui/logger';

type EvidenceRequest = Readonly<{
  accountId: string;
  automationId: string;
  evidence: AutomationRunTriggerEvidenceV1;
  material: AccountScopedContentCryptoMaterial;
  randomBytes: (length: number) => Uint8Array;
  signal?: AbortSignal;
}>;

type EvidenceInput = EvidenceRequest & Readonly<{
  occurrence: AutomationTriggerInstallationOccurrenceV1;
  writePolicy: AdmittedAccountWritePolicy;
  accountEnvelope?: AutomationTriggerEvidenceEnvelopeV1;
}>;

async function readRecipientContext(
  credentials: StoredCredentials, automationId: string, signal?: AbortSignal,
  occurrence?: AutomationTriggerInstallationOccurrenceV1,
): Promise<unknown> {
  const { status, data } = await axios.get<unknown>(
    `${resolveServerHttpBaseUrl()}/v3/automations/${encodeURIComponent(automationId)}/trigger-recipient-context`,
    {
      ...(occurrence ? { params: { triggerId: occurrence.triggerId, triggerRevision: occurrence.triggerRevision } } : {}),
      headers: {
        ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
        Authorization: `Bearer ${credentials.token}`,
      },
      signal,
      timeout: configuration.sessionControlHttpTimeoutMs,
      // Predecessor Homes require a revision on this route. Ordinary chat can proceed to normal admission.
      validateStatus: status => status === 200 || status === 404 || (!occurrence && status === 400),
    },
  );
  return status === 200 ? data : null;
}

export async function writeAutomationKeptConversationEvidence(
  credentials: StoredCredentials,
  input: EvidenceRequest & Readonly<{ homeId: string; occurrenceKey: AutomationOccurrenceKeyV1; accountEnvelope: AutomationTriggerEvidenceEnvelopeV1 }>,
) {
  const raw = await readRecipientContext(credentials, input.automationId, input.signal);
  if (raw === null) return { kind: 'absent' } as const;
  const parsed = AutomationKeptConversationRecipientContextV1Schema.safeParse(raw);
  const contentRoot = input.material.contentRoot;
  if (!parsed.success || parsed.data.accountId !== input.accountId || parsed.data.automationId !== input.automationId
    || parsed.data.homeId !== input.homeId) return { kind: 'unavailable' } as const;
  if (!contentRoot) return { kind: 'keys_unavailable' } as const;
  const recipient = openAutomationKeptConversationRecipientV1(parsed.data, contentRoot);
  if (!recipient) return { kind: 'unavailable' } as const;
  const envelope = await sealAutomationKeptConversationEvidenceV1({ ...input, recipient, contentRoot });
  return { kind: 'available', envelope, placement: { machineId: recipient.machineId } } as const;
}

/** Event and scoped Conversation hosts share one Account-signing boundary. */
export function createAutomationTriggerInstallationEvidenceWriter(credentials: StoredCredentials) {
  const encryption = credentials.encryption;
  if (encryption?.type !== 'legacy' || readAccountE2eeCustody(credentials) !== 'active') {
    return undefined;
  }
  return async (input: EvidenceInput): Promise<AutomationTriggerEvidenceEnvelopeV1 | null> => {
    const { accountId, automationId, occurrence, signal } = input;
    const unavailable = () => {
      logger.infoFile('[AUTOMATION] Trigger installation recipient could not be verified', {
        automationId, triggerId: occurrence.triggerId, triggerRevision: occurrence.triggerRevision,
      });
      return null;
    };
    try {
      signal?.throwIfAborted();
      const data = await readRecipientContext(credentials, automationId, signal, occurrence);
      if (data === null) return null;
      const parsed = AutomationTriggerRecipientContextV1Schema.safeParse(data);
      if (!parsed.success) return unavailable();
      const { grant, installationBinding, triggerDefinition, ...authority } = parsed.data;
      const { binding, envelope } = triggerDefinition;
      if (grant.accountId !== accountId || grant.automationId !== automationId || binding.automationId !== automationId
        || binding.triggerId !== occurrence.triggerId || binding.triggerRevision !== occurrence.triggerRevision) return unavailable();
      const definition = openAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'e2ee', material: input.material, binding, envelope });
      if (definition.kind !== 'available' || definition.definition === null
        || typeof definition.definition !== 'object' || Array.isArray(definition.definition)) return unavailable();
      const selected = definition.definition.defaultApprovalProfileId;
      const profile = selected == null ? null : ApprovalProfileIdV1Schema.safeParse(selected);
      if (profile && !profile.success) return unavailable();
      const triggerApproval = selected === undefined ? {} : { defaultApprovalProfileId: profile?.data ?? null };
      const { accountSignature: _accountSignature, ...installation } = installationBinding;
      const accountSigningSeed = deriveAccountSigningSeedV2(encryption.secret);
      try {
        return await sealAutomationRunTriggerEvidenceEnvelopeV1({
          ...input,
          installationRecipient: {
            ...authority, occurrence, grant, installation, installationBinding,
            accountSigningSeed, triggerApproval, accountEnvelope: input.accountEnvelope,
          },
        });
      } finally {
        accountSigningSeed.fill(0);
      }
    } catch {
      signal?.throwIfAborted();
      return unavailable();
    }
  };
}
