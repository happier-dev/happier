import { timingSafeEqual } from 'node:crypto';
import {
  isAvailableE2eeAutomationAccountEncryptionV1,
  type AvailableAutomationAccountEncryptionV1,
} from '@/plugins/runtime/automations/automationAccountCurrentness';
import { projectAutomationTriggerDefinitionStoredPayloadForReadV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { AutomationStoredContentEnvelopeV1ReadSchema } from '@happier-dev/protocol/automations/automationStoredContentEnvelopeV1';
import { readHomeViewCheckRunEvidenceV1, readPublicHomeMonitorOccurrenceEvidenceV1 } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { AUTOMATION_TEMPLATE_PLAIN_V1_KIND } from '@happier-dev/protocol/automations/automationTemplateEnvelope';
import { readAutomationTemplateStoredEnvelopeV1, readAutomationTemplateStoredPayloadV1 } from '@happier-dev/protocol/automations/automationTemplateStoredV1';
import { createAccountScopedBlobHistoryReader } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { computeServiceDatabaseFindingReportMacV1, deriveServiceDatabaseFindingReportKeyV1, readServiceDatabaseFindingEvidenceV1, serviceDatabaseFindingEvidenceContextV1, SERVICE_DATABASE_FINDING_EVIDENCE_BOX_PURPOSE } from '@happier-dev/protocol/automations/serviceDatabaseFindingEvidenceV1';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { openXWingBoxV1WithPortableKem } from '@happier-dev/protocol/crypto/xWingBoxV1';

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

type AutomationStoredContentKind = 'automation_template_payload' | 'automation_trigger_evidence' | 'automation_trigger_definition' | 'plugin_collection_private_payload';
type AutomationStoredEnvelope = Readonly<{ t: 'plain'; v: unknown } | { t: 'encrypted'; c: string }>;

/** A finite Account ingress, disposed before materialized Run state or effects are created. */
export function createAutomationStoredContentReader(encryption: AvailableAutomationAccountEncryptionV1, signal?: AbortSignal) {
  const history = createAccountScopedBlobHistoryReader(encryption.readPredecessorHistory);
  const openEnvelope = async (envelope: AutomationStoredEnvelope | null, kind: AutomationStoredContentKind,
    source?: 'trusted_stored_field'): Promise<unknown> => {
    signal?.throwIfAborted();
    if (!envelope) return null;
    const project = (payload: unknown) => kind === 'automation_trigger_definition'
      ? projectAutomationTriggerDefinitionStoredPayloadForReadV1(payload) : payload;
    if (!isAvailableE2eeAutomationAccountEncryptionV1(encryption)) return envelope.t === 'plain' ? project(envelope.v) : null;
    if (envelope.t !== 'encrypted') return null;
    try {
      const result = await history.open({ kind, material: encryption.material.material, ciphertext: envelope.c, source });
      signal?.throwIfAborted();
      return project(result?.value ?? null);
    } catch {
      signal?.throwIfAborted();
      return null;
    }
  };
  return {
    openEnvelope,
    open: async (serialized: string, kind: AutomationStoredContentKind) => {
      const envelope = parseAutomationStoredEnvelope(serialized);
      if (envelope && kind === 'automation_trigger_evidence') {
        const check = readHomeViewCheckRunEvidenceV1(envelope);
        if (check?.homeViewCheck) {
          const tag = encryption.witness.mode === 'plain' ? 'plain' : 'encrypted';
          return check.homeViewCheck.evidence.t === tag ? check : null;
        }
      }
      // Public status can be read in either Account mode.
      return (envelope && kind === 'automation_trigger_evidence' ? readPublicHomeMonitorOccurrenceEvidenceV1(envelope) : null)
        ?? await openEnvelope(envelope, kind);
    },
    async openServiceDatabaseFinding(serialized: string, binding: Readonly<{
      accountId: string; triggerId: string; triggerRevision: number;
    }>) {
      const envelope = parseAutomationStoredEnvelope(serialized);
      if (envelope?.t !== 'encrypted') return undefined;
      const evidence = readServiceDatabaseFindingEvidenceV1(envelope.c);
      if (evidence === undefined) return undefined;
      const contentRoot = isAvailableE2eeAutomationAccountEncryptionV1(encryption)
        ? encryption.material.material.contentRoot : undefined;
      if (!contentRoot || !evidence) return null;
      const seed = deriveAccountXWingSeedV1(contentRoot);
      try {
        const recipient = await createXWingDraft11Recipient(seed);
        try {
          const content = await openXWingBoxV1WithPortableKem({
            envelope: decodeBase64(evidence.box), recipient, purpose: SERVICE_DATABASE_FINDING_EVIDENCE_BOX_PURPOSE,
            context: serviceDatabaseFindingEvidenceContextV1({ ...binding, findingId: evidence.findingId }),
          });
          signal?.throwIfAborted();
          if (!content) return null;
          try {
            const opened: unknown = JSON.parse(new TextDecoder().decode(content));
            if (opened === null || typeof opened !== 'object' || !('reportMac' in opened)) return null;
            const { reportMac, ...payload } = opened;
            if (typeof reportMac !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(reportMac)
              || !('sourceInstanceId' in payload) || typeof payload.sourceInstanceId !== 'string') return null;
            const key = deriveServiceDatabaseFindingReportKeyV1(contentRoot, { ...binding, sourceInstanceId: payload.sourceInstanceId });
            try {
              const expected = computeServiceDatabaseFindingReportMacV1(key, payload);
              if (!timingSafeEqual(Buffer.from(reportMac), Buffer.from(expected))) return null;
              return { findingId: evidence.findingId, payload };
            } finally {
              key.fill(0);
            }
          } finally {
            content.fill(0);
          }
        } finally {
          recipient.secretKey.fill(0);
        }
      } catch {
        signal?.throwIfAborted();
        return null;
      } finally {
        seed.fill(0);
      }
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
