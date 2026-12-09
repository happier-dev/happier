import {
  isAvailableE2eeAutomationAccountEncryptionV1,
  type AvailableAutomationAccountEncryptionV1,
} from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import { AutomationStoredContentEnvelopeV1ReadSchema } from '@happier-dev/protocol/automations/automationStoredContentEnvelopeV1';
import { openAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';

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

export function openAutomationStoredContent(params: Readonly<{
  serialized: string;
  kind: 'automation_template_payload' | 'automation_trigger_evidence' | 'automation_trigger_definition';
  encryption: AvailableAutomationAccountEncryptionV1;
}>): unknown | null {
  const envelope = parseAutomationStoredEnvelope(params.serialized);
  if (!envelope) return null;
  if (params.encryption.witness.mode === 'plain') return envelope.t === 'plain' ? envelope.v : null;
  if (envelope.t !== 'encrypted' || !isAvailableE2eeAutomationAccountEncryptionV1(params.encryption)) return null;
  try {
    return openAccountScopedBlobCiphertext({
      kind: params.kind,
      material: params.encryption.material.material,
      ciphertext: envelope.c,
    })?.value ?? null;
  } catch {
    return null;
  }
}
