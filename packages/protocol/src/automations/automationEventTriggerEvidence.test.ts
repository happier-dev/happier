import { describe, expect, it } from 'vitest';

import {
  admitAccountWritePolicy,
  openAccountScopedBlobCiphertext,
  readAccountScopedCiphertextKindByte,
  sealAccountScopedBlobCiphertext,
  type AccountScopedCryptoMaterial,
} from '../crypto/accountScopedCipher.js';
import {
  deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1,
  isAutomationTriggerEvidenceCiphertextV1,
  sealAutomationOccurrenceTriggerEvidenceEnvelopeV1,
} from './automationEventTriggerEvidence.js';
import { AutomationPluginEventOccurrenceEvidenceV1Schema } from './automationOccurrenceV1.js';

const material: AccountScopedCryptoMaterial = {
  type: 'dataKey',
  machineKey: new Uint8Array(32).fill(7),
};
const evidence = {
  v: 1,
  kind: 'pluginEvent',
  eventRef: { pluginId: 'com.acme.github', localId: 'repository-event' },
  sourceSelectorId: '9d5af559-2c82-4c22-b6a0-ecabce38a631',
  occurrenceId: 'delivery-1',
  occurredAt: 1,
  payload: { action: 'opened' },
} as const;

describe('Automation Event trigger evidence', () => {
  it('matches a retry of the same evidence after sealing it under a new V2 root', () => {
    const binding = { accountId: 'account-1', automationId: 'automation-1', triggerId: 'trigger-1' };
    const before = deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1({ ...binding, material, evidence });
    const currentMaterial = { ...material, contentRoot: new Uint8Array(32).fill(17) };
    const { c: ciphertext } = sealAutomationOccurrenceTriggerEvidenceEnvelopeV1({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
      material: currentMaterial,
      evidence,
      randomBytes: length => new Uint8Array(length).fill(23),
    });
    const reopened = openAccountScopedBlobCiphertext({
      kind: 'automation_trigger_evidence', material: { type: 'contentRoot', contentRoot: currentMaterial.contentRoot }, ciphertext,
    });
    const retainedEvidence = AutomationPluginEventOccurrenceEvidenceV1Schema.parse(reopened?.value);
    expect(deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1({
      ...binding, material: currentMaterial, evidence: retainedEvidence,
    })).toBe(before);
    expect(deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1({
      ...binding, material: currentMaterial, evidence: { ...retainedEvidence, payload: { action: 'closed' } },
    })).not.toBe(before);
  });

  it('uses the dedicated byte-19 Account cipher domain and a purpose-separated equality tag', () => {
    const triggerEvidence = sealAutomationOccurrenceTriggerEvidenceEnvelopeV1({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material,
      evidence,
      randomBytes: (length) => Uint8Array.from({ length }, (_, index) => index + 1),
    });
    expect(triggerEvidence.t).toBe('encrypted');
    expect(readAccountScopedCiphertextKindByte(triggerEvidence.c)).toBe(19);
    expect(isAutomationTriggerEvidenceCiphertextV1(triggerEvidence.c)).toBe(true);

    const wrongDomain = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'automation_run_result',
      material,
      payload: evidence,
      randomBytes: (length) => Uint8Array.from({ length }, (_, index) => index + 1),
    });
    expect(isAutomationTriggerEvidenceCiphertextV1(wrongDomain)).toBe(false);

    const first = deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1({
      material,
      accountId: 'account-1',
      automationId: 'automation-1',
      triggerId: 'trigger-1',
      evidence,
    });
    expect(deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1({
      material,
      accountId: 'account-1',
      automationId: 'automation-1',
      triggerId: 'trigger-1',
      evidence,
    })).toBe(first);
    expect(deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1({
      material,
      accountId: 'account-1',
      automationId: 'automation-2',
      triggerId: 'trigger-1',
      evidence,
    })).not.toBe(first);
  });
});
