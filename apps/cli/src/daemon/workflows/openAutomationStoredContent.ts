import {
  isAvailableE2eeAutomationAccountEncryptionV1,
  type AvailableAutomationAccountEncryptionV1,
} from '@/plugins/runtime/automations/automationAccountCurrentness';
import { AutomationStoredContentEnvelopeV1ReadSchema } from '@happier-dev/protocol/automations/automationStoredContentEnvelopeV1';
import { readPublicHomeMonitorOccurrenceEvidenceV1 } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { AUTOMATION_TEMPLATE_PLAIN_V1_KIND } from '@happier-dev/protocol/automations/automationTemplateEnvelope';
import { readAutomationTemplateStoredEnvelopeV1, readAutomationTemplateStoredPayloadV1 } from '@happier-dev/protocol/automations/automationTemplateStoredV1';
import { createAccountScopedBlobHistoryReader } from '@happier-dev/protocol/crypto/accountScopedCipher';

function parseAutomationStoredEnvelope(serialized: string) {
  let value: unknown;
  try {
    value = JSON.parse(serialized);
  } catch {
    return null;
  }
  const parsed = AutomationStoredContentEnvelopeV1ReadSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

type AutomationStoredContentKind = 'automation_template_payload' | 'automation_trigger_evidence' | 'automation_trigger_definition';
type AutomationStoredEnvelope = Readonly<{ t: 'plain'; v: unknown } | { t: 'encrypted'; c: string }>;

/** A finite Account ingress, disposed before materialized Run state or effects are created. */
export function createAutomationStoredContentReader(encryption: AvailableAutomationAccountEncryptionV1, signal?: AbortSignal) {
  const history = createAccountScopedBlobHistoryReader(encryption.readPredecessorHistory);
  const openEnvelope = async (envelope: AutomationStoredEnvelope | null, kind: AutomationStoredContentKind,
    source?: 'trusted_stored_field'): Promise<unknown> => {
    signal?.throwIfAborted();
    if (!envelope) return null;
    if (!isAvailableE2eeAutomationAccountEncryptionV1(encryption)) return envelope.t === 'plain' ? envelope.v : null;
    if (envelope.t !== 'encrypted') return null;
    try {
      const result = await history.open({ kind, material: encryption.material.material, ciphertext: envelope.c, source });
      signal?.throwIfAborted();
      return result?.value ?? null;
    } catch {
      signal?.throwIfAborted();
      return null;
    }
  };
  return {
    openEnvelope,
    open: async (serialized: string, kind: AutomationStoredContentKind) => {
      const envelope = parseAutomationStoredEnvelope(serialized);
      // What a check on the Home found is the Home's own public status, on an encrypted Account too.
      return (envelope && kind === 'automation_trigger_evidence' ? readPublicHomeMonitorOccurrenceEvidenceV1(envelope) : null)
        ?? await openEnvelope(envelope, kind);
    },
    async openLegacyTemplate(serialized: string) {
      const stored = readAutomationTemplateStoredEnvelopeV1(serialized);
      if (!stored) return null;
      const envelope = stored.envelope.kind === AUTOMATION_TEMPLATE_PLAIN_V1_KIND
        ? { t: 'plain' as const, v: stored.envelope.payload }
        : { t: 'encrypted' as const, c: stored.envelope.payloadCiphertext };
      return readAutomationTemplateStoredPayloadV1(stored, await openEnvelope(envelope, 'automation_template_payload', 'trusted_stored_field'));
    },
    dispose: history.dispose,
  };
}
