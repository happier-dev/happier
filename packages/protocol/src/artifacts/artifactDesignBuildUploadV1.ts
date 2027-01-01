import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { ACTION_INVOKE_ACTION_ID_V1, APPROVAL_REQUEST_DECIDE_ACTION_ID_V1 } from '../actions/actionIds.js';
import { computeActionInputApprovalDigestV1 } from '../actions/actionInputApprovalDigestV1.js';
import type { ReviewedActionChildHttpProofV1 } from '../actions/externalActionApi.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { PrincipalRefV1Schema } from '../teams/principal.js';
import { TeamGroupLabelProjectionV1Schema } from '../teams/groupLabel.js';
import { z } from '../zodRuntimePolicy.js';
import { BinaryBlobContentKindV1Schema } from '../storage/binaryBlobV1.js';
import { StoredJsonContentEnvelopeSchema } from '../storage/storedJsonContentEnvelope.js';

export { DESIGN_BUILD_SAVE_ACTION_REF_V1 } from './artifactDesignBuildActionIdsV1.js';

export const ARTIFACT_DESIGN_BUILD_UPLOAD_PATH_V1 = '/v1/artifacts/:id/design-builds';
export const ARTIFACT_DESIGN_BUILD_ADMISSION_PATH_V1 = '/v1/artifacts/:id/design-builds/admission';
const request = { requestId: z.string().check(z.uuid()), sessionId: z.string().check(z.minLength(1)) };
export const ArtifactDesignBuildAdmissionV1Schema = lazyZodSchema(() => z.strictObject(request));
export const ArtifactDesignBuildAdmissionResultV1Schema = lazyZodSchema(() => z.strictObject({
    readers: z.tuple([]),
    savedBuildNumber: z.optional(z.number().check(z.int(), z.positive())),
}));
export const ArtifactDesignBuildAdmissionResultV1AnswerSchema: typeof ArtifactDesignBuildAdmissionResultV1Schema =
  createAnswerReadSchema(ArtifactDesignBuildAdmissionResultV1Schema);
const DesignBuildAudiencePrincipalSchema = lazyZodSchema(() => z.union([
    PrincipalRefV1Schema,
    z.strictObject({ kind: z.literal('opaque'), key: z.string().check(z.regex(/^[0-9a-f]{64}$/)) }),
]));
export type ArtifactDesignBuildAudiencePrincipalV1 = z.infer<typeof DesignBuildAudiencePrincipalSchema>;

export const ArtifactDesignBuildAudienceScopeV1Schema = lazyZodSchema(() => z.strictObject({
    requesterAccountId: z.string().check(z.minLength(1)),
    sessionId: request.sessionId,
    principals: z.array(PrincipalRefV1Schema),
}));
export const ArtifactDesignBuildAudienceApprovalV1Schema = lazyZodSchema(() => z.strictObject({
    ...ArtifactDesignBuildAudienceScopeV1Schema.shape,
    principals: z.array(DesignBuildAudiencePrincipalSchema),
    artifactId: z.string().check(z.minLength(1)),
    designArtifactId: z.string().check(z.minLength(1)),
}));
export type ArtifactDesignBuildAudienceApprovalV1 = z.infer<typeof ArtifactDesignBuildAudienceApprovalV1Schema>;

export function createArtifactDesignBuildAudienceApprovalHttpProofV1(
    input: ArtifactDesignBuildAudienceApprovalV1,
): ReviewedActionChildHttpProofV1 {
    return {
        actionId: APPROVAL_REQUEST_DECIDE_ACTION_ID_V1,
        role: 'design-build-audience-approval',
        inputDigest: computeActionInputApprovalDigestV1(ACTION_INVOKE_ACTION_ID_V1, input),
    };
}

const blobId = z.string().check(z.uuid());
export const ArtifactDesignBuildUploadV1Schema = lazyZodSchema(() => z.strictObject({
    ...request,
    sessionId: z.optional(request.sessionId),
    audienceApproval: z.optional(z.union([ArtifactDesignBuildAudienceApprovalV1Schema, ReviewedArtifactDesignBuildAudienceV1Schema])),
    manifest: StoredJsonContentEnvelopeSchema,
    blobs: z.array(z.strictObject({ blobId,
        upload: z.optional(z.strictObject({ t: BinaryBlobContentKindV1Schema,
            storedSizeBytes: z.number().check(z.int(), z.positive()) })),
    })),
}));

const readerName = z.nullable(z.string());
export const ArtifactDesignBuildReaderDisplayV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.enum(['team', 'group']), name: readerName, memberCount: z.number().check(z.int(), z.nonnegative()) }),
    z.strictObject({ kind: z.enum(['person', 'guest']), name: readerName, memberCount: z.optional(z.literal(1)) }),
]));
const pictureFacts = {
    designTitle: readerName,
    buildNumber: z.number().check(z.int(), z.positive()),
    pictureCount: z.number().check(z.int(), z.positive()),
    sizeNames: z.array(z.string()),
};
export const ArtifactDesignBuildReviewV1Schema = lazyZodSchema(() => z.strictObject({
    ...pictureFacts,
    readers: z.array(ArtifactDesignBuildReaderDisplayV1Schema),
    readerCount: z.number().check(z.int(), z.nonnegative()),
}));
const ReaderSchema = lazyZodSchema(() => z.strictObject({
    principal: DesignBuildAudiencePrincipalSchema,
    display: ArtifactDesignBuildReaderDisplayV1Schema,
    groupName: z.optional(TeamGroupLabelProjectionV1Schema),
}));
export type ArtifactDesignBuildWidenedReaderV1 = z.infer<typeof ReaderSchema>;
export const ArtifactDesignBuildAudienceWidenedV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
    error: z.literal('artifact_design_build_audience_widened'),
    buildNumber: pictureFacts.buildNumber,
    readers: z.array(ReaderSchema),
})));
export const REVIEWED_ARTIFACT_DESIGN_BUILD_AUDIENCE_FIELD_V1 = '_reviewedDesignBuildAudienceV1';
export const ReviewedArtifactDesignBuildAudienceV1Schema = lazyZodSchema(() =>
    z.omit(ArtifactDesignBuildAudienceApprovalV1Schema, { artifactId: true }));
