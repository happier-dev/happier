import { ContentPublicKeyFingerprintSchema } from '../machines/identity/contentPublicKeyFingerprint.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { ArtifactRevisionV1Schema } from './artifactRevisionV1.js';
import { ArtifactCreateIdV1Schema } from './artifactIdV1.js';
import { ApprovalArtifactQueryHintsV1Schema } from '../approvals/approvalArtifactKindV1.js';
import { ArtifactBlobWriteV1Schema } from './artifactBinaryV1.js';
import { ArtifactStoredKindV1Schema } from './artifactKindV1.js';
import { CoordinationMessageRefV1Schema } from '../discussions/messageRefs.js';
import { ArtifactIdScopeV1Schema } from './idScope.js';
import { ApprovalTranscriptVisualPublicationV1Schema } from '../sessions/messages/transcriptObservationV1.js';
import { ReviewCreateMetadataV1Schema, ReviewRoundStartMetadataV1Schema, ReviewMetadataWriteV1Schema, type ReviewWorkflowLinkV1, type ReviewWorkflowLinkResultV1 } from '../reviews/reviewArtifactV1.js';
import { ArtifactOwnerV1Schema } from './artifactOwnerV1.js';
import { ArtifactRecipientKeyEnvelopesV1Schema } from './artifactAccessV1.js';
export { ArtifactIdScopeV1Schema, deriveAccountScopedArtifactIdV1, resolveAccountScopedArtifactIdV1, artifactIdScopeMatchesAccountV1, type ArtifactIdScopeV1 } from './idScope.js';

type MemoryDecisionSourceSchema<Required extends boolean> = Required extends true
    ? typeof CoordinationMessageRefV1Schema : z.ZodMiniOptional<z.ZodMiniNever>;

/** Canonical JSON wire grammar shared by Artifact routes and atomic domain transactions. */
export function createArtifactCreateHttpInputV1Schema<const RequiresMemoryDecisionSource extends boolean>(input: Readonly<{
    requiresBlob: boolean;
    requiresMemoryDecisionSource: RequiresMemoryDecisionSource;
}>) {
    return lazyZodSchema(() => z.strictObject({
        id: ArtifactCreateIdV1Schema,
        /** Omitted means the authenticated Account owns the new Artifact. */
        owner: z.optional(ArtifactOwnerV1Schema),
        recipientKeyEnvelopes: z.optional(ArtifactRecipientKeyEnvelopesV1Schema),
        idScope: z.optional(ArtifactIdScopeV1Schema),
        kind: z.optional(ArtifactStoredKindV1Schema),
        reviewMetadata: z.optional(ReviewCreateMetadataV1Schema),
        approvalState: z.optional(ApprovalArtifactQueryHintsV1Schema.shape.approvalState),
        approvalSessionId: z.optional(ApprovalArtifactQueryHintsV1Schema.shape.approvalSessionId),
        header: z.string(),
        body: z.string(),
        dataEncryptionKey: z.string(),
        blob: z.optional(ArtifactBlobWriteV1Schema),
        // TypeScript cannot correlate the runtime branch with a generic boolean.
        memoryDecisionSource: (input.requiresMemoryDecisionSource ? CoordinationMessageRefV1Schema : z.optional(z.never())) as MemoryDecisionSourceSchema<RequiresMemoryDecisionSource>,
        provenance: z.optional(z.nullable(z.string())),
        provenanceDataEncryptionKey: z.optional(z.nullable(z.string())),
        expectedOwnerContentPublicKeyFingerprint: z.optional(ContentPublicKeyFingerprintSchema),
    }).check(z.refine(value => input.requiresBlob ? value.blob !== undefined : value.blob === undefined)));
}

export const ArtifactJsonCreateHttpInputV1Schema = createArtifactCreateHttpInputV1Schema({
    requiresBlob: false,
    requiresMemoryDecisionSource: false,
});

export function createArtifactUpdateHttpInputV1Schema<const RequiresMemoryDecisionSource extends boolean>(input: Readonly<{
    requiresBlob: boolean;
    requiresMemoryDecisionSource: RequiresMemoryDecisionSource;
}>) {
    return lazyZodSchema(() => z.strictObject({
        updateOperationId: z.optional(z.string().check(z.uuid())),
        transcriptVisualPublication: z.optional(lazyZodSchema(() => ApprovalTranscriptVisualPublicationV1Schema)),
        reviewMetadata: z.optional(ReviewMetadataWriteV1Schema),
        header: z.optional(z.string()),
        kind: z.optional(ArtifactStoredKindV1Schema),
        approvalState: z.optional(ApprovalArtifactQueryHintsV1Schema.shape.approvalState),
        approvalSessionId: z.optional(ApprovalArtifactQueryHintsV1Schema.shape.approvalSessionId),
        expectedHeaderVersion: z.optional(z.number().check(z.int(), z.minimum(0))),
        body: z.optional(z.string()),
        expectedBodyVersion: z.optional(z.number().check(z.int(), z.minimum(0))),
        expectedMetadataRevision: z.optional(ArtifactRevisionV1Schema),
        provenance: z.optional(z.nullable(z.string())),
        provenanceDataEncryptionKey: z.optional(z.nullable(z.string())),
        expectedOwnerContentPublicKeyFingerprint: z.optional(ContentPublicKeyFingerprintSchema),
        blob: z.optional(z.nullable(ArtifactBlobWriteV1Schema)),
        // TypeScript cannot correlate the runtime branch with a generic boolean.
        memoryDecisionSource: (input.requiresMemoryDecisionSource
            ? CoordinationMessageRefV1Schema : z.optional(z.never())) as MemoryDecisionSourceSchema<RequiresMemoryDecisionSource>,
    }).check(z.refine(value => input.requiresBlob ? value.blob !== undefined : value.blob === undefined),
        z.refine(value => value.expectedMetadataRevision === undefined || (
            value.header !== undefined && value.expectedHeaderVersion === undefined
            && value.body === undefined && value.expectedBodyVersion === undefined
            && value.blob === undefined && !input.requiresMemoryDecisionSource
        ))));
}

export const ArtifactJsonUpdateHttpInputV1Schema = createArtifactUpdateHttpInputV1Schema({
    requiresBlob: false,
    requiresMemoryDecisionSource: false,
});
/** The saving client says when a profile's new rules take nothing away: the Home can't read them on an encrypted Account. */
export const ApprovalProfileRulesChangeV1Schema = z.enum(['none', 'added']);
export type ApprovalProfileRulesChangeV1 = z.infer<typeof ApprovalProfileRulesChangeV1Schema>;
export const ARTIFACT_APPROVAL_PROFILE_RULES_CHANGE_QUERY_V1 = 'approvalProfileRulesChange';
export const ArtifactUpdateQueryV1Schema = z.object({
    [ARTIFACT_APPROVAL_PROFILE_RULES_CHANGE_QUERY_V1]: z.optional(ApprovalProfileRulesChangeV1Schema),
});

export type ArtifactJsonUpdateHttpInputV1 = z.infer<typeof ArtifactJsonUpdateHttpInputV1Schema>;

/** The existing Artifact mutation can link the acknowledged Workflow without content or hints. */
export const ReviewWorkflowLinkArtifactMutationV1Schema = lazyZodSchema(() => z.strictObject({
    expectedHeaderVersion: z.nonoptional(ArtifactJsonUpdateHttpInputV1Schema.shape.expectedHeaderVersion),
    expectedBodyVersion: z.nonoptional(ArtifactJsonUpdateHttpInputV1Schema.shape.expectedBodyVersion),
    reviewMetadata: ReviewRoundStartMetadataV1Schema,
}).check(z.refine(value => value.reviewMetadata.workflowRunId !== undefined
    && value.reviewMetadata.originRunId === undefined)));

export function bindReviewWorkflowLinkArtifactMutationV1(input: ReviewWorkflowLinkV1) {
    return { path: `/v1/artifacts/${encodeURIComponent(input.artifactId)}`, body: {
        expectedHeaderVersion: input.expectedRevision.headerVersion,
        expectedBodyVersion: input.expectedRevision.bodyVersion,
        reviewMetadata: input.reviewMetadata,
    } };
}

export function readReviewWorkflowLinkArtifactResultV1(status: number, payload: unknown): ReviewWorkflowLinkResultV1 {
    const body = payload && typeof payload === 'object' ? payload as Readonly<{ success?: unknown; error?: unknown }> : null;
    if (status === 200 && body?.success === true) return { ok: true };
    if (status === 200 && body?.success === false && body.error === 'version-mismatch') return { ok: false, errorCode: 'version_mismatch' };
    // This older response comes from the absent-content guard, before dispatch to storage.
    if (status === 400 && body?.error === 'Invalid parameters') return 'unsupported';
    if (status === 404 && body?.error === 'Artifact not found') return { ok: false, errorCode: 'not_found' };
    return { ok: false, errorCode: typeof body?.error === 'string' ? body.error : 'update_failed' };
}
