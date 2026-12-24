import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import {
  ArtifactRecipientKeyEnvelopeInputV1Schema,
  ArtifactRecipientKeyEnvelopeCommitResponseV1Schema,
} from '../artifacts/artifactAccessV1.js';
import { ResourceAccessRecipientCensusWithProvenanceV1Schema } from '../teams/resourceGrantAccessV1.js';
import { SessionDataKeyEnvelopeBytesV1Schema } from '../sessions/encryption/sessionDataKeyEnvelopes.js';
import { AutomationAccountCurrentnessWitnessV1Schema } from '../automations/automationAccountCurrentnessV1.js';
import { ContentPublicKeyFingerprintSchema } from '../machines/identity/contentPublicKeyFingerprint.js';
import { readXWingDraft11PublicKeyBase64 } from '../crypto/xWingDraft11.js';
import { WorkflowArtifactRevisionV1Schema, WorkflowRunIdV1Schema, WorkflowDefinitionIdV1Schema, WorkflowRunSeedAddressV1Schema } from './workflowIdsV1.js';

/** Storage admits source and destination scope without opening the accepted Run envelope. */
export const WorkflowRunExecutionAdmissionV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('replay'), ...WorkflowRunSeedAddressV1Schema.shape,
    targetRevision: z.optional(WorkflowArtifactRevisionV1Schema) }),
  z.strictObject({ kind: z.literal('test_step'), seed: z.optional(WorkflowRunSeedAddressV1Schema) }),
]));
export type WorkflowRunExecutionAdmissionV1 = z.infer<typeof WorkflowRunExecutionAdmissionV1Schema>;

/** Run-key wire epoch V1: authority, mutation and all nested objects are closed. */
export const WorkflowRunRecipientKeyEnvelopeV1Schema = lazyZodSchema(() => ArtifactRecipientKeyEnvelopeInputV1Schema);
export type WorkflowRunRecipientKeyEnvelopeV1 = z.infer<typeof WorkflowRunRecipientKeyEnvelopeV1Schema>;
export const WorkflowRunRecipientKeyEnvelopesV1Schema = lazyZodSchema(() => z.array(WorkflowRunRecipientKeyEnvelopeV1Schema).check(z.refine(items => new Set(items.map(item => item.recipientAccountId)).size === items.length, { message: 'Duplicate recipientAccountId' })));
export const WorkflowRunRecipientCensusInputV1Schema = lazyZodSchema(() => z.strictObject({
  runId: WorkflowRunIdV1Schema,
  sourceArtifactId: z.optional(z.nullable(WorkflowDefinitionIdV1Schema)),
  visibleTeamId: z.optional(z.nullable(z.string().check(z.minLength(1)))),
  executionAdmission: z.optional(WorkflowRunExecutionAdmissionV1Schema),
}));
export type WorkflowRunRecipientCensusInputV1 = z.infer<typeof WorkflowRunRecipientCensusInputV1Schema>;
/** The public key of the Run's owner, named by the owner's own device. */
export const WorkflowRunOwnerWriteRecipientV1Schema = lazyZodSchema(() => z.strictObject({ kind: z.literal('other'),
  bindingFingerprint: ContentPublicKeyFingerprintSchema,
  publicKey: z.string().check(z.refine(value => readXWingDraft11PublicKeyBase64(value) !== null)) }));
export const WorkflowRunRecipientCensusResponseV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(ResourceAccessRecipientCensusWithProvenanceV1Schema, {
  runId: WorkflowRunIdV1Schema,
  visibleTeamId: z.nullable(z.string().check(z.minLength(1))),
  ownerAccountCurrentness: AutomationAccountCurrentnessWitnessV1Schema,
  ownerWriteRecipient: z.optional(z.discriminatedUnion('kind', [
    WorkflowRunOwnerWriteRecipientV1Schema,
    z.strictObject({ kind: z.literal('unavailable') }),
  ])),
})));
export type WorkflowRunRecipientCensusResponseV1 = z.infer<typeof WorkflowRunRecipientCensusResponseV1Schema>;
/** A missing exact Run may prepare its audience in the same admission read. */
export const WorkflowRunAdmissionPreparationInputV1Schema = lazyZodSchema(() => z.omit(WorkflowRunRecipientCensusInputV1Schema, { runId: true }));
export const WorkflowRunAdmissionPreparationResultV1Schema = lazyZodSchema(() => z.strictObject({
  run: z.null(),
  keyCensus: WorkflowRunRecipientCensusResponseV1Schema,
}));
export const WorkflowRunRecipientKeyEnvelopeCommitInputV1Schema = lazyZodSchema(() => z.strictObject({
  runId: WorkflowRunIdV1Schema,
  expectedDataEncryptionKey: SessionDataKeyEnvelopeBytesV1Schema,
  recipientKeyEnvelopes: WorkflowRunRecipientKeyEnvelopesV1Schema,
}));
export type WorkflowRunRecipientKeyEnvelopeCommitInputV1 = z.infer<typeof WorkflowRunRecipientKeyEnvelopeCommitInputV1Schema>;
export const WorkflowRunRecipientKeyEnvelopeCommitResponseV1Schema = lazyZodSchema(() => ArtifactRecipientKeyEnvelopeCommitResponseV1Schema);
export type WorkflowRunRecipientKeyEnvelopeCommitResponseV1 = z.infer<typeof WorkflowRunRecipientKeyEnvelopeCommitResponseV1Schema>;
