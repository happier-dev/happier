import { lazyZodSchema } from '../lazyZodSchema.js';
import { PrincipalRefV1Schema } from '../teams/principal.js';
import { TeamGroupLabelProjectionV1Schema } from '../teams/groupLabel.js';
import { z } from '../zodRuntimePolicy.js';
import { BinaryBlobContentKindV1Schema } from '../storage/binaryBlobV1.js';
import { StoredJsonContentEnvelopeSchema } from '../storage/storedJsonContentEnvelope.js';

export { DESIGN_BUILD_SAVE_ACTION_REF_V1 } from './artifactDesignBuildActionIdsV1.js';

export const ARTIFACT_DESIGN_BUILD_UPLOAD_PATH_V1 = '/v1/artifacts/:id/design-builds';
const blobId = z.string().check(z.uuid());
export const ArtifactDesignBuildUploadV1Schema = lazyZodSchema(() => z.strictObject({
    requestId: z.string().check(z.uuid()),
    sessionId: z.optional(z.string().check(z.minLength(1))),
    manifest: StoredJsonContentEnvelopeSchema,
    blobs: z.array(z.strictObject({ blobId,
        upload: z.optional(z.strictObject({ t: BinaryBlobContentKindV1Schema,
            storedSizeBytes: z.number().check(z.int(), z.positive()) })),
    })),
}));

export const ArtifactDesignBuildAudienceWidenedV1Schema = lazyZodSchema(() => z.strictObject({
    error: z.literal('artifact_design_build_audience_widened'),
    readers: z.array(z.strictObject({
        principal: PrincipalRefV1Schema,
        name: z.nullable(z.string()),
        groupName: z.optional(TeamGroupLabelProjectionV1Schema),
    })),
}));
