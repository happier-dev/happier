import { randomBytes } from 'node:crypto';
import { DATABASE_FINDING_EVENT_REF, DATABASE_FINDING_SOURCE_CONTRACT_VERSION,
    databaseFindingEventOccurrenceId, databaseFindingEventSourceInstanceId, type CapturedDatabaseFindingV1, type DatabaseFindingEventSourceV1 } from '@happier-dev/database-protocol';
import { evaluateAutomationEventFilterResultV1, isAutomationEventObservationFreshV1 } from '@happier-dev/protocol/automations/automationEventV1';
import { AutomationRunPluginEventTriggerEvidenceV1Schema } from '@happier-dev/protocol/automations/automationRunRecipeSchemaV1';
import { computeServiceDatabaseFindingReportMacV1, serviceDatabaseFindingEvidenceContextV1, SERVICE_DATABASE_FINDING_EVIDENCE_BOX_PURPOSE,
    type ServiceDatabaseFindingStartV1, type ServiceDatabaseFindingSealedReportV1 } from '@happier-dev/protocol/automations/serviceDatabaseFindingEvidenceV1';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { loadXWingDraft11, readXWingDraft11PublicKeyBase64 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { sealXWingBoxV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';

export function bindServiceDatabaseFindingEvidence(input: Readonly<{
    accountId: string; sourceInstanceId: string; sourceScope: DatabaseFindingEventSourceV1['sourceScope'];
    start: ServiceDatabaseFindingStartV1; signal: AbortSignal;
}>) {
    const { accountId, sourceInstanceId, signal } = input;
    const recipientPublicKey = readXWingDraft11PublicKeyBase64(input.start.publicKey);
    if (!recipientPublicKey || signal.aborted) return;
    const wildcard = databaseFindingEventSourceInstanceId({ v: 1, sourceScope: input.sourceScope });
    const triggers = input.start.triggers.filter(({ binding, sourceInstanceId: source }) =>
        (source === sourceInstanceId || source === wildcard) && binding.triggerKind === 'pluginEvent'
        && binding.eventRef.pluginId === DATABASE_FINDING_EVENT_REF.pluginId
        && binding.eventRef.localId === DATABASE_FINDING_EVENT_REF.localId)
        .map(({ reportKey, ...trigger }) => ({ ...trigger, reportKey: decodeBase64(reportKey, 'base64url') }));
    if (!triggers.length) return;
    signal.addEventListener('abort', () => {
        for (const { reportKey } of triggers) reportKey.fill(0);
        triggers.length = 0;
    }, { once: true });
    return async (finding: CapturedDatabaseFindingV1, normalizedShape: string): Promise<ServiceDatabaseFindingSealedReportV1 | undefined> => {
        if (signal.aborted || databaseFindingEventSourceInstanceId({
            v: 1, subject: finding.subject, sourceScope: finding.observation.sourceScope,
        }) !== sourceInstanceId) return;
        const findingId = databaseFindingEventOccurrenceId(finding.observation);
        const occurredAt = finding.observation.observedWindow.toMs;
        const payload = { subject: finding.subject, observation: finding.observation, detail: { normalizedShape } };
        const reports: ServiceDatabaseFindingSealedReportV1['triggers'] = [];
        for (const { binding, filter, maximumObservationAgeMs, reportKey, sourceInstanceId } of triggers) {
            if (binding.triggerKind !== 'pluginEvent') continue;
            if (!isAutomationEventObservationFreshV1({ occurredAt, observationReceivedAt: finding.observationReceivedAt, maximumObservationAgeMs })
                || !evaluateAutomationEventFilterResultV1(filter, payload).matched) {
                reports.push({ binding });
                continue;
            }
            const evidence = AutomationRunPluginEventTriggerEvidenceV1Schema.parse({
                v: 1, kind: 'pluginEvent', eventRef: binding.eventRef, sourceSelectorId: binding.sourceSelectorId,
                occurrenceId: findingId, occurredAt, payload, sourceInstanceId,
                sourceContractVersion: DATABASE_FINDING_SOURCE_CONTRACT_VERSION,
                observationReceivedAt: finding.observationReceivedAt,
                filter: { version: filter?.v ?? null, result: 'matched' },
                subjectContexts: [{ role: 'operand', subject: finding.subject }],
            });
            const kem = await loadXWingDraft11();
            if (signal.aborted) return;
            const reportMac = computeServiceDatabaseFindingReportMacV1(reportKey, evidence);
            const plaintext = new TextEncoder().encode(JSON.stringify({ ...evidence, reportMac }));
            try {
                const box = sealXWingBoxV1({ plaintext, recipientPublicKey, kem, randomBytes,
                    purpose: SERVICE_DATABASE_FINDING_EVIDENCE_BOX_PURPOSE,
                    context: serviceDatabaseFindingEvidenceContextV1({ accountId, triggerId: binding.triggerId,
                        triggerRevision: binding.triggerRevision, findingId }) });
                reports.push({ binding, box: encodeBase64(box) });
            } finally {
                plaintext.fill(0);
            }
        }
        return { kind: 'sealed', findingId, occurredAt, triggers: reports };
    };
}
