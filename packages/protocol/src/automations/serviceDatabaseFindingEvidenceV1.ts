import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { AutomationPluginEventOccurrenceEvidenceV1Schema } from './automationOccurrenceV1.js';
import { AutomationEventTriggerDefinitionStoredPayloadV1Schema } from './automationEventV1.js';
import { AutomationTriggerDefinitionBindingV1Schema } from './automationTriggerDefinitionStoredContent.js';
import { computeCanonicalDomainSeparatedDigest, computeCanonicalDomainSeparatedKeyedDigest } from '../crypto/canonicalDigest.js';
import { deriveKey } from '../crypto/keyDerivation.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { readXWingDraft11PublicKeyBase64 } from '../crypto/xWingDraft11.js';

import { AutomationDatabaseFindingSubjectV1Schema, automationSubjectKeyV1 } from './automationSubjectV1.js';
import { MachineTargetV1Schema } from '../machines/machineAccessV1.js';
import { defineProtocolLiteral, defineProtocolObject } from '../plugins/actions/protocolComposableSchema.js';
import { projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';

export const DATABASE_FINDING_EVENT_REF = { pluginId: 'happier.database', localId: 'finding-observed' } as const;
export const DATABASE_FINDING_SOURCE_CONTRACT_VERSION = 2;
export const DatabaseFindingEventSourceV1Schema = defineProtocolObject({
    v: defineProtocolLiteral(1), subject: projectZodProtocolSchema(AutomationDatabaseFindingSubjectV1Schema).optional(),
    sourceScope: projectZodProtocolSchema(MachineTargetV1Schema),
}, { policy: 'closed' });
export type DatabaseFindingEventSourceV1 = ReturnType<typeof DatabaseFindingEventSourceV1Schema.parse>;
export type ServiceDatabaseFindingSourceChange = { source: DatabaseFindingEventSourceV1; warnOnFailure: boolean };

/** A source identifies this Machine's observations, not a global database incident. */
export function databaseFindingEventSourceInstanceId(source: DatabaseFindingEventSourceV1): string {
    return computeCanonicalDomainSeparatedDigest('happier.database.finding-source.v1', [
        source.subject === undefined ? '' : automationSubjectKeyV1(source.subject),
        createCanonicalJsonSigningInput(source.sourceScope),
    ]);
}

const marker = 'happier.service-database-finding.v1:';
export const SERVICE_DATABASE_FINDING_EVIDENCE_BOX_PURPOSE = 'database-finding-event' as const;

const RecipientEvidenceV1Schema = lazyZodSchema(() => z.strictObject({
    findingId: AutomationPluginEventOccurrenceEvidenceV1Schema.shape.occurrenceId,
    box: z.string().check(z.minLength(1)),
}));

export const ServiceDatabaseFindingStartV1Schema = lazyZodSchema(() => z.strictObject({
    publicKey: z.string().check(z.refine(value => readXWingDraft11PublicKeyBase64(value) !== null)),
    triggers: z.array(z.strictObject({
        binding: AutomationTriggerDefinitionBindingV1Schema,
        sourceInstanceId: AutomationEventTriggerDefinitionStoredPayloadV1Schema.shape.sourceInstanceId,
        reportKey: z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/)),
        filter: AutomationEventTriggerDefinitionStoredPayloadV1Schema.shape.filter,
        maximumObservationAgeMs: AutomationEventTriggerDefinitionStoredPayloadV1Schema.shape.maximumObservationAgeMs,
    })),
}));
export const ServiceDatabaseFindingSealedReportV1Schema = lazyZodSchema(() => z.strictObject({
    kind: z.literal('sealed'),
    findingId: RecipientEvidenceV1Schema.shape.findingId,
    occurredAt: AutomationPluginEventOccurrenceEvidenceV1Schema.shape.occurredAt,
    triggers: z.array(z.strictObject({
        binding: AutomationTriggerDefinitionBindingV1Schema,
        box: z.optional(RecipientEvidenceV1Schema.shape.box),
    })),
}));
export type ServiceDatabaseFindingSealedReportV1 = z.infer<typeof ServiceDatabaseFindingSealedReportV1Schema>;

export type ServiceDatabaseFindingStartV1 = z.infer<typeof ServiceDatabaseFindingStartV1Schema>;

export function serviceDatabaseFindingEvidenceContextV1(binding: Readonly<{
    accountId: string; triggerId: string; triggerRevision: number; findingId: string;
}>): Uint8Array {
    return new TextEncoder().encode(JSON.stringify([binding.accountId, binding.triggerId, binding.triggerRevision, binding.findingId]));
}

export function deriveServiceDatabaseFindingReportKeyV1(
    contentRoot: Uint8Array,
    binding: Readonly<{ triggerId: string; triggerRevision: number; sourceInstanceId: string }>,
): Uint8Array {
    return deriveKey(contentRoot, 'Happier Database Finding Report', [
        binding.triggerId, String(binding.triggerRevision), binding.sourceInstanceId,
    ]);
}

export function computeServiceDatabaseFindingReportMacV1(key: Uint8Array, evidence: unknown): string {
    return computeCanonicalDomainSeparatedKeyedDigest(key, 'happier.service-database-finding.report.v1', [
        createCanonicalJsonSigningInput(evidence),
    ]);
}

/** A distinct ciphertext kind within the existing Automation encrypted-evidence envelope. */
export function serializeServiceDatabaseFindingEvidenceV1(findingId: string, box: string) {
    return {
        t: 'encrypted' as const,
        c: marker + createCanonicalJsonSigningInput(RecipientEvidenceV1Schema.parse({ findingId, box })),
    };
}

export function readServiceDatabaseFindingEvidenceV1(ciphertext: string) {
    if (!ciphertext.startsWith(marker)) return undefined;
    try {
        const parsed = RecipientEvidenceV1Schema.safeParse(JSON.parse(ciphertext.slice(marker.length)));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}
