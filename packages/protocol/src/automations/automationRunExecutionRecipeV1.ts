import type { RecoverySelectedResealHistory } from '../auth/recoveryHistoryV1.js';
import { z } from '../zodRuntimePolicy.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';
import { AutomationStoredContentEnvelopeV1Schema } from './automationStoredContentEnvelopeV1.js';
import {
  openAccountScopedBlobCiphertext,
  openAccountScopedBlobCiphertextWithHistory,
  sealAccountScopedBlobCiphertext,
} from '../crypto/accountScopedCipher.js';
import {
  isAvailableE2eeAutomationAccountEncryptionV1,
  type AvailableAutomationAccountEncryptionV1,
  type AdmittedAutomationAccountEncryptionV1,
} from './automationAccountCurrentnessV1.js';
import {
  AutomationRunTemplateV1ReadSchema,
  AutomationRunTemplateV1Schema,
  validateAutomationRunTemplateForExecutionTargetV1,
  type AutomationComposerPayloadV1,
  type AutomationRunTemplateV1,
} from './automationRunRecipeSchemaV1.js';

// Preserve the Protocol subpath for callers that open or seal stored Action content.
export * from './automationRunRecipeSchemaV1.js';

export type AutomationStoredActionDefinitionTemplateOpenResultV1 =
  | Readonly<{ kind: 'available'; template: AutomationRunTemplateV1 }>
  | Readonly<{ kind: 'contentInvalid' | 'modeMismatch' }>;

/**
 * The current Action-definition template carrier uses the same Account blob
 * codec as Workflow definitions. This is the only reader that exposes its
 * optional Automation display label to an Account host.
 */
export function openAutomationStoredActionDefinitionTemplateV1(params: Readonly<{
  template: unknown;
  encryption: AvailableAutomationAccountEncryptionV1;
  predecessorHistory?: RecoverySelectedResealHistory;
}>): AutomationStoredActionDefinitionTemplateOpenResultV1 {
  const envelope = createStoredReadSchema(AutomationStoredContentEnvelopeV1Schema).safeParse(params.template);
  if (!envelope.success) return { kind: 'contentInvalid' };
  let raw: unknown;
  if (isAvailableE2eeAutomationAccountEncryptionV1(params.encryption)) {
    if (envelope.data.t !== 'encrypted') return { kind: 'modeMismatch' };
    const opened = openAccountScopedBlobCiphertext({
      kind: 'automation_template_payload',
      material: params.encryption.material.material,
      ciphertext: envelope.data.c,
      predecessorHistory: params.predecessorHistory,
    });
    if (!opened) return { kind: 'contentInvalid' };
    raw = opened.value;
  } else {
    if (envelope.data.t !== 'plain') return { kind: 'modeMismatch' };
    raw = envelope.data.v;
  }
  const template = AutomationRunTemplateV1ReadSchema.safeParse(raw);
  return template.success
    ? { kind: 'available', template: template.data }
    : { kind: 'contentInvalid' };
}

/** The matching current Action-definition writer; it never creates a second envelope. */
export function sealAutomationStoredActionDefinitionTemplateV1(params: Readonly<{
  template: AutomationRunTemplateV1;
  encryption: AdmittedAutomationAccountEncryptionV1;
  randomBytes: (length: number) => Uint8Array;
}>): z.infer<typeof AutomationStoredContentEnvelopeV1Schema> {
  const template = AutomationRunTemplateV1Schema.parse(params.template);
  if (!isAvailableE2eeAutomationAccountEncryptionV1(params.encryption)) {
    return AutomationStoredContentEnvelopeV1Schema.parse({ t: 'plain', v: template });
  }
  return AutomationStoredContentEnvelopeV1Schema.parse({
    t: 'encrypted',
    c: sealAccountScopedBlobCiphertext({
      writePolicy: params.encryption.writePolicy,
      kind: 'automation_template_payload',
      material: params.encryption.material.material,
      payload: template,
      randomBytes: params.randomBytes,
    }),
  });
}

export function sealAutomationComposerTemplateV1(params: Readonly<{
  composer: AutomationComposerPayloadV1;
  encryption: AdmittedAutomationAccountEncryptionV1;
  randomBytes: (length: number) => Uint8Array;
}>): z.infer<typeof AutomationStoredContentEnvelopeV1Schema> {
  return sealAutomationStoredActionDefinitionTemplateV1({
    template: { v: 1, prompt: '', composer: params.composer },
    encryption: params.encryption,
    randomBytes: params.randomBytes,
  });
}

export type AutomationComposerTemplateOpenResultV1 =
  | Readonly<{ kind: 'available'; composer: AutomationComposerPayloadV1 }>
  | Readonly<{ kind: 'contentInvalid' | 'modeMismatch' }>;

export async function openAutomationComposerTemplateV1(params: Readonly<{
  template: unknown;
  target: unknown;
  scopeSessionId: string | null;
  encryption: AvailableAutomationAccountEncryptionV1;
}>): Promise<AutomationComposerTemplateOpenResultV1> {
  const envelope = createStoredReadSchema(AutomationStoredContentEnvelopeV1Schema).safeParse(params.template);
  if (!envelope.success) return { kind: 'contentInvalid' };
  let raw: unknown;
  if (isAvailableE2eeAutomationAccountEncryptionV1(params.encryption)) {
    if (envelope.data.t !== 'encrypted') return { kind: 'modeMismatch' };
    const { material, readPredecessorHistory } = params.encryption;
    let historyReadFailure: Readonly<{ error: unknown }> | undefined;
    try {
      const opened = await openAccountScopedBlobCiphertextWithHistory({
        kind: 'automation_template_payload',
        material: material.material,
        ciphertext: envelope.data.c,
        source: 'trusted_stored_field',
        readPredecessorHistory: readPredecessorHistory && (async () => {
          try {
            return await readPredecessorHistory();
          } catch (error) {
            historyReadFailure = { error };
            throw error;
          }
        }),
      });
      if (!opened) return { kind: 'contentInvalid' };
      raw = opened.value;
    } catch {
      if (historyReadFailure) throw historyReadFailure.error;
      return { kind: 'contentInvalid' };
    }
  } else {
    if (envelope.data.t !== 'plain') return { kind: 'modeMismatch' };
    raw = envelope.data.v;
  }
  const template = AutomationRunTemplateV1ReadSchema.safeParse(raw);
  if (!template.success) return { kind: 'contentInvalid' };
  const admitted = validateAutomationRunTemplateForExecutionTargetV1({ template: template.data, target: params.target });
  if (admitted.kind !== 'available' || !admitted.template.composer) return { kind: 'contentInvalid' };

  const composer = admitted.template.composer;
  const sealedScope = composer.kind === 'message' ? composer.sessionId : null;
  return sealedScope === params.scopeSessionId ? { kind: 'available', composer } : { kind: 'contentInvalid' };
}
