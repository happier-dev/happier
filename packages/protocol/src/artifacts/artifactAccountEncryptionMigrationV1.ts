import { ArtifactDesignBuildNumberV1Schema } from './artifactDesignBuildV1.js';
import { z } from '../zodRuntimePolicy.js';
import { PluginUiReleaseSlotV1Schema } from '../plugins/availability/v1.js';
import { PackageAssetArchiveDescriptorV1Schema } from '../plugins/availability/packageAssetV1.js';
import { StoredReviewCommentV1Schema, BoundReviewCommentEventSensitiveEnvelopeV1Schema } from '../reviews/comments/content.js';
import { ReviewCommentEventV1Schema } from '../reviews/comments/v1.js';
import { StoredJsonContentEnvelopeSchema } from '../storage/storedJsonContentEnvelope.js';
import { ReviewVerdictContentV1Schema } from '../reviews/reviewHumanV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { AutomationStoredContentEnvelopeV1Schema } from '../automations/automationStoredContentEnvelopeV1.js';
import { ResourceRecipientCensusRowV1Schema } from '../teams/resourceGrantAccessV1.js';
import { ItemSharesV1Schema } from '../teams/itemShareRecordV1.js';
import { DEPLOYMENT_VERSION_ARTIFACT_KIND_V1 } from './deploymentArtifactKindsV1.js';
import { AutomationTriggerIdSchema, AutomationTriggerRevisionSchema } from '../automations/automationTriggerIdentity.js';

/** Workflow-keyed Action definitions follow the Artifact, regardless of author. */
export const ArtifactActionTriggerDefinitionsAccountEncryptionMigrationV1Schema = z.array(z.strictObject({
  automationId: z.string().check(z.minLength(1)),
  triggerId: AutomationTriggerIdSchema,
  triggerRevision: AutomationTriggerRevisionSchema,
  content: AutomationStoredContentEnvelopeV1Schema,
}));
export type ArtifactActionTriggerDefinitionsAccountEncryptionMigrationV1 = z.infer<typeof ArtifactActionTriggerDefinitionsAccountEncryptionMigrationV1Schema>;
export const ArtifactActionTriggerDefinitionsAccountEncryptionMigrationReplacementV1Schema = z.strictObject({
  expected: ArtifactActionTriggerDefinitionsAccountEncryptionMigrationV1Schema,
  target: ArtifactActionTriggerDefinitionsAccountEncryptionMigrationV1Schema,
});

/** Resource-keyed content follows the Artifact owner, including other authors. */
export const ArtifactReviewGraphAccountEncryptionMigrationV1Schema = lazyZodSchema(() => z.strictObject({
  comments: z.array(z.strictObject({
    stored: StoredReviewCommentV1Schema,
    events: z.array(z.strictObject({ event: ReviewCommentEventV1Schema, sensitiveEnvelope: BoundReviewCommentEventSensitiveEnvelopeV1Schema })),
  })),
  verdicts: z.array(z.strictObject({
    ...z.omit(ReviewVerdictContentV1Schema, { body: true }).shape,
    content: z.nullable(StoredJsonContentEnvelopeSchema),
  })),
  handovers: z.optional(z.array(z.strictObject({
    reviewId: z.string().check(z.minLength(1)),
    roundOrdinal: z.number().check(z.int(), z.minimum(1)),
    fromAccountId: z.string().check(z.minLength(1)),
    toAccountId: z.string().check(z.minLength(1)),
    content: StoredJsonContentEnvelopeSchema,
  }))),
}));
export type ArtifactReviewGraphAccountEncryptionMigrationV1 = z.infer<typeof ArtifactReviewGraphAccountEncryptionMigrationV1Schema>;
export const ArtifactReviewGraphAccountEncryptionMigrationReplacementV1Schema = z.strictObject({
  expected: ArtifactReviewGraphAccountEncryptionMigrationV1Schema,
  target: ArtifactReviewGraphAccountEncryptionMigrationV1Schema,
});

function designBuildNumbersAreUnique(builds: readonly { number: number }[]): boolean {
  return new Set(builds.map(build => build.number)).size === builds.length;
}

const ArtifactDesignBuildAccountEncryptionMigrationInventoryV1Schema = z.array(z.strictObject({
  number: ArtifactDesignBuildNumberV1Schema,
  manifest: StoredJsonContentEnvelopeSchema,
  decisions: z.optional(StoredJsonContentEnvelopeSchema),
  blobIds: z.array(z.string().check(z.uuid())).check(z.refine(
    ids => new Set(ids).size === ids.length, { message: 'Artifact Design Build blob ids must be unique' },
  )),
})).check(z.refine(designBuildNumbersAreUnique, { message: 'Artifact Design Build numbers must be unique' }));

export const ArtifactDesignBuildAccountEncryptionMigrationReplacementV1Schema = z.array(z.strictObject({
  number: ArtifactDesignBuildNumberV1Schema,
  expectedManifest: StoredJsonContentEnvelopeSchema,
  manifest: StoredJsonContentEnvelopeSchema,
  decisions: z.optional(z.strictObject({
    expected: StoredJsonContentEnvelopeSchema,
    replacement: StoredJsonContentEnvelopeSchema,
  })),
})).check(z.refine(designBuildNumbersAreUnique, { message: 'Artifact Design Build numbers must be unique' }));

/** Account-transition inventory V1: authority and content envelopes are closed. */
export const ArtifactAccountEncryptionMigrationOwnershipV1Schema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('ordinary') }),
  z.strictObject({ kind: z.literal('pluginUi'), pluginId: z.string().check(z.minLength(1)), slot: PluginUiReleaseSlotV1Schema }),
  z.strictObject({ kind: z.literal('packageAsset'), pluginId: z.string().check(z.minLength(1)), descriptor: PackageAssetArchiveDescriptorV1Schema }),
]);
export type ArtifactAccountEncryptionMigrationOwnershipV1 = z.infer<typeof ArtifactAccountEncryptionMigrationOwnershipV1Schema>;

export const ArtifactAccountEncryptionMigrationRowV1Schema = z.strictObject({
  id: z.string().check(z.minLength(1)), ownership: ArtifactAccountEncryptionMigrationOwnershipV1Schema,
  publicAudience: z.enum(['retained', 'none']),
  /** The stored kind of a Plain Deployment Version, including after an encryption switch. */
  kindHint: z.optional(z.literal(DEPLOYMENT_VERSION_ARTIFACT_KIND_V1)),
  migrationRecipients: z.optional(z.array(ResourceRecipientCensusRowV1Schema)),
  dataKeyPurpose: z.optional(z.enum(['artifact', 'account-notice', 'review', 'plugin-archive'])),
  header: z.string().check(z.minLength(1)), headerVersion: z.number().check(z.int(), z.nonnegative()),
  body: z.string().check(z.minLength(1)), bodyVersion: z.number().check(z.int(), z.nonnegative()), dataEncryptionKey: z.string().check(z.minLength(1)),
  provenance: z.optional(z.nullable(z.string().check(z.minLength(1)))),
  provenanceDataEncryptionKey: z.optional(z.nullable(z.string().check(z.minLength(1)))),
  reviewGraph: z.optional(ArtifactReviewGraphAccountEncryptionMigrationV1Schema),
  actionTriggerDefinitions: z.optional(ArtifactActionTriggerDefinitionsAccountEncryptionMigrationV1Schema),
  // Omitted on older Homes and Artifacts with no live Builds.
  designBuilds: z.optional(ArtifactDesignBuildAccountEncryptionMigrationInventoryV1Schema),
  revisions: z.array(z.strictObject({ bodyVersion: z.number().check(z.int(), z.nonnegative()), body: z.string().check(z.minLength(1)),
    provenance: z.optional(z.nullable(z.string().check(z.minLength(1)))) })),
});
export const ArtifactAccountEncryptionMigrationInventoryV1Schema = z.strictObject({
  ownerAccountId: z.string().check(z.minLength(1)), encryptionMode: z.enum(['plain', 'e2ee']),
  /** On the first page of a Plain Account: the placements and grants of everything the owner shares, for their first own record. */
  shares: z.optional(ItemSharesV1Schema),
  items: z.array(ArtifactAccountEncryptionMigrationRowV1Schema), nextCursor: z.nullable(z.string().check(z.minLength(1))),
});
export type ArtifactAccountEncryptionMigrationInventoryV1 = z.infer<typeof ArtifactAccountEncryptionMigrationInventoryV1Schema>;
