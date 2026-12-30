import { lazyZodSchema } from '../lazyZodSchema.js';
import { StoredJsonContentEnvelopeSchema } from '../storage/storedJsonContentEnvelope.js';
import { BinaryBlobReferenceV1Schema } from '../storage/binaryBlobV1.js';
import { z } from '../zodRuntimePolicy.js';

const positiveInteger = () => z.number().check(z.int(), z.positive());

export const ArtifactDesignBuildPictureV1Schema = lazyZodSchema(() => z.extend(BinaryBlobReferenceV1Schema, {
  width: positiveInteger(),
  height: positiveInteger(),
}));

/** The resource owner can enumerate picture references during an Account mode switch. */
export const ArtifactDesignBuildPictureReferencesV1Schema = lazyZodSchema(() => z.object({
  views: z.array(z.object({
    reference: z.optional(z.object(BinaryBlobReferenceV1Schema.shape)),
    built: z.optional(z.object(BinaryBlobReferenceV1Schema.shape)),
  })),
}));

export const ArtifactDesignBuildNumberV1Schema = lazyZodSchema(positiveInteger);
const storedBuild = {
  number: ArtifactDesignBuildNumberV1Schema,
  createdAt: z.number().check(z.int(), z.nonnegative()),
  bytes: z.number().check(z.int(), z.nonnegative()),
};

export const ArtifactDesignBuildStoredV1Schema = lazyZodSchema(() => z.strictObject({
  ...storedBuild, manifest: StoredJsonContentEnvelopeSchema,
}));
export type ArtifactDesignBuildStoredV1 = z.infer<typeof ArtifactDesignBuildStoredV1Schema>;
export const ArtifactDesignBuildListV1Schema = lazyZodSchema(() => z.strictObject({
  builds: z.array(ArtifactDesignBuildStoredV1Schema),
}));
export const ArtifactDesignBuildNumberResultV1Schema = lazyZodSchema(() => z.strictObject({
  number: ArtifactDesignBuildNumberV1Schema,
}));
