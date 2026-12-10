import {
  deriveAutomationTriggerEvidenceEqualityKeyV1,
  isAccountScopedBlobCiphertextForKind,
  sealAccountScopedBlobCiphertext,
  type AccountScopedContentCryptoMaterial,
  type AccountScopedCryptoMaterial,
  type AccountScopedWriteRule,
} from '../crypto/accountScopedCipher.js';
import {
  deriveAutomationOccurrenceEvidenceEqualityTagV1,
  deriveAutomationOccurrenceKeyV1,
  AutomationOccurrenceEvidenceV1Schema,
  type AutomationConversationOccurrenceEvidenceV1,
  type AutomationOccurrenceEvidenceEqualityTagV1,
  type AutomationOccurrenceKeyV1,
  type AutomationOccurrenceEvidenceV1,
  type AutomationTriggerOccurrenceEvidenceV1,
} from './automationOccurrenceV1.js';
import type { AdmittedE2eeAutomationAccountEncryptionV1 } from './automationAccountCurrentnessV1.js';
import {
  AutomationRunTriggerEvidenceV1Schema,
  type AutomationRunTriggerEvidenceV1,
} from './automationRunExecutionRecipeV1.js';

export const AUTOMATION_TRIGGER_EVIDENCE_ACCOUNT_SCOPED_BLOB_KIND_V1 =
  'automation_trigger_evidence' as const;

export type AutomationTriggerEvidenceEnvelopeV1 = Readonly<{
  t: 'encrypted';
  c: string;
}>;

/**
 * Seals one host-derived occurrence evidence payload — Event or Conversation —
 * for durable E2EE Automation rejoin. Plugin Action input never supplies this
 * envelope.
 */
export function sealAutomationOccurrenceTriggerEvidenceEnvelopeV1(params: Readonly<{
  material: AccountScopedContentCryptoMaterial;
  writeRule: AccountScopedWriteRule;
  evidence: AutomationOccurrenceEvidenceV1;
  randomBytes: (length: number) => Uint8Array;
}>): AutomationTriggerEvidenceEnvelopeV1 {
  const evidence = AutomationOccurrenceEvidenceV1Schema.parse(params.evidence);
  return {
    t: 'encrypted',
    c: sealAccountScopedBlobCiphertext({
      writeRule: params.writeRule,
      kind: AUTOMATION_TRIGGER_EVIDENCE_ACCOUNT_SCOPED_BLOB_KIND_V1,
      material: params.material,
      payload: evidence,
      randomBytes: params.randomBytes,
    }),
  };
}

/**
 * Seals the complete immutable occurrence evidence retained by a frozen Run
 * recipe, for either cause arm. The base occurrence helper remains the
 * equality-tag input owner; this keeps source/filter and Conversation
 * correspondence in the same Account-scoped trigger-evidence ciphertext domain.
 */
export function sealAutomationRunTriggerEvidenceEnvelopeV1(params: Readonly<{
  material: AccountScopedContentCryptoMaterial;
  writeRule: AccountScopedWriteRule;
  evidence: AutomationRunTriggerEvidenceV1;
  randomBytes: (length: number) => Uint8Array;
}>): AutomationTriggerEvidenceEnvelopeV1 {
  const evidence = AutomationRunTriggerEvidenceV1Schema.parse(params.evidence);
  return {
    t: 'encrypted',
    c: sealAccountScopedBlobCiphertext({
      writeRule: params.writeRule,
      kind: AUTOMATION_TRIGGER_EVIDENCE_ACCOUNT_SCOPED_BLOB_KIND_V1,
      material: params.material,
      payload: evidence,
      randomBytes: params.randomBytes,
    }),
  };
}

/**
 * Lets the ciphertext-blind server reject an otherwise valid Account-scoped
 * envelope whose authenticated domain is not occurrence trigger evidence.
 */
export function isAutomationTriggerEvidenceCiphertextV1(
  ciphertext: string,
): boolean {
  return isAccountScopedBlobCiphertextForKind({
    kind: AUTOMATION_TRIGGER_EVIDENCE_ACCOUNT_SCOPED_BLOB_KIND_V1,
    ciphertext,
  });
}

type OccurrenceEqualityBinding = Readonly<{
  accountId: string;
  automationId: string;
  occurrenceKey?: AutomationOccurrenceKeyV1;
}> & (Readonly<{
  triggerId: string;
  evidence: AutomationTriggerOccurrenceEvidenceV1;
}> | Readonly<{
  evidence: AutomationConversationOccurrenceEvidenceV1;
}>);

function deriveOccurrenceEqualityTag(
  params: OccurrenceEqualityBinding,
  purposeSeparatedAccountKey: Uint8Array,
): AutomationOccurrenceEvidenceEqualityTagV1 {
  if ('triggerId' in params) {
    const occurrenceKey = params.occurrenceKey ?? deriveAutomationOccurrenceKeyV1({
      triggerId: params.triggerId,
      evidence: params.evidence,
    });
    return deriveAutomationOccurrenceEvidenceEqualityTagV1({
      purposeSeparatedAccountKey,
      accountId: params.accountId,
      automationId: params.automationId,
      triggerId: params.triggerId,
      occurrenceKey,
      evidence: params.evidence,
    });
  }

  const occurrenceKey = params.occurrenceKey ?? deriveAutomationOccurrenceKeyV1(params.evidence);
  return deriveAutomationOccurrenceEvidenceEqualityTagV1({
    purposeSeparatedAccountKey,
    accountId: params.accountId,
    automationId: params.automationId,
    occurrenceKey,
    evidence: params.evidence,
  });
}

/** Reproduces the historical tag when migrating an already retained occurrence. */
export function deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1(
  params: OccurrenceEqualityBinding & Readonly<{ material: AccountScopedCryptoMaterial }>,
): AutomationOccurrenceEvidenceEqualityTagV1 {
  return deriveOccurrenceEqualityTag(params, deriveAutomationTriggerEvidenceEqualityKeyV1({ material: params.material }));
}

/** New writes use the admitted root. The optional old tag is only for rejoin. */
export function deriveAdmittedAutomationOccurrenceTriggerEvidenceEqualityTagsV1(
  params: OccurrenceEqualityBinding & Readonly<{ encryption: AdmittedE2eeAutomationAccountEncryptionV1 }>,
): Readonly<{
  occurrenceEvidenceEqualityTag: AutomationOccurrenceEvidenceEqualityTagV1;
  predecessorOccurrenceEvidenceEqualityTag?: AutomationOccurrenceEvidenceEqualityTagV1;
}> {
  const { material } = params.encryption.material;
  const { writeRule } = params.encryption.writePolicy;
  const predecessorTag = material.type === 'contentRoot' ? undefined
    : deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1({ ...params, material });
  if (writeRule === 'predecessor') {
    if (predecessorTag === undefined) throw new Error('Automation predecessor custody is unavailable');
    return { occurrenceEvidenceEqualityTag: predecessorTag };
  }
  const currentKey = deriveAutomationTriggerEvidenceEqualityKeyV1({ material, writeRule });
  return {
    occurrenceEvidenceEqualityTag: deriveOccurrenceEqualityTag(params, currentKey),
    ...(predecessorTag === undefined ? {} : { predecessorOccurrenceEvidenceEqualityTag: predecessorTag }),
  };
}
