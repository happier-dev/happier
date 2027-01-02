import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import {
  PluginContributionIdentityV1Schema,
  type PluginContributionIdentityV1,
} from '../../plugins/contributionIdentity.js';
import { SessionExecutionTargetV1Schema } from '../../sessions/creation/sessionExecutionTargetV1.js';
import {
  SESSION_MEDIA_IMAGE_MIME_TYPES_V1,
  SESSION_MEDIA_MIME_TYPES_V1,
  SESSION_MEDIA_VIDEO_MIME_TYPES_V1,
} from '../../sessions/messages/sessionMediaV1.js';
import { DEFAULT_OPENABLE_CONTENT_MAX_BYTES_V1 } from '../../plugins/openableContent.js';
import { readCanonicalPaddedBase64DecodedLength } from '../../crypto/base64.js';
import { asProtocolZod } from "../../plugins/actions/internalProtocolZodAdapter.js";
import { ComposerRefV1Schema } from '../../plugins/ui/composerRef.js';
import { ComposerInstanceIdProtocolSchema } from './composerInstanceId.js';
import { PendingLocalIdSchema } from '../../sessions/pending/pendingLocalId.js';

import { AttachmentRelativePathV1Schema } from '../../transfers/attachments/attachmentPathV1.js';
import { checkAttachmentFolderPathsV1 } from '../../transfers/attachments/attachmentPayloadV1.js';

/** Type-only public projection; content schemas keep their plain JSON runtime values. */
type DeepReadonly<T> = T extends readonly (infer TItem)[]
  ? readonly DeepReadonly<TItem>[]
  : T extends object
    ? { readonly [TKey in keyof T]: DeepReadonly<T[TKey]> }
    : T;

/** The one negotiated operation required before media selection, staging, or submission. */
export const COMPOSER_MEDIA_CONTENT_CAPABILITY_V1 = 'composer.mediaContent.v1' as const;
export type ComposerMediaContentCapabilityV1 = typeof COMPOSER_MEDIA_CONTENT_CAPABILITY_V1;
export const ComposerMediaContentCapabilityV1Schema = lazyZodSchema(() => z.literal(COMPOSER_MEDIA_CONTENT_CAPABILITY_V1));

/** One bounded inspection reuses the incumbent UI content-read ceiling. */
export const MAX_COMPOSER_CONTENT_INSPECT_BYTES_V1 = DEFAULT_OPENABLE_CONTENT_MAX_BYTES_V1;

export const COMPOSER_CONTENT_MEDIA_KINDS_V1 = ['image', 'video'] as const;
export const ComposerContentMediaKindV1Schema = lazyZodSchema(() => z.enum(COMPOSER_CONTENT_MEDIA_KINDS_V1));
export type ComposerContentMediaKindV1 = z.infer<typeof ComposerContentMediaKindV1Schema>;

export const ComposerContentMimeTypeV1Schema = lazyZodSchema(() => z.enum(SESSION_MEDIA_MIME_TYPES_V1));
export type ComposerContentMimeTypeV1 = z.infer<typeof ComposerContentMimeTypeV1Schema>;

const ComposerContentOpaqueIdV1Schema = lazyZodSchema(() => z.string().check(z.minLength(1), z.maxLength(256), z.regex(/^[A-Za-z0-9_-]+$/u, 'Composer content identities must be opaque URL-safe identifiers.')));

export const ComposerContentDisplayNameV1Schema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(255), z.superRefine((value, context) => {
    if (value === '.' || value === '..' || /[\\/]/u.test(value) || /^(?:data|file|https?|blob):/iu.test(value)) {
      context.addIssue({
        code: "custom",
        message: 'Composer content display names must not contain a path or URI.',
      });
    }
  })));
export type ComposerContentDisplayNameV1 = z.infer<typeof ComposerContentDisplayNameV1Schema>;

/**
 * A target- and contribution-bound claim for completed transfer-owned staged
 * media. It intentionally contains metadata only: source paths, bytes, and
 * transfer-session state remain with their incumbent owners.
 */
export const ComposerContentHandleV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  id: ComposerContentOpaqueIdV1Schema,
  executionTarget: SessionExecutionTargetV1Schema,
  owner: asProtocolZod(PluginContributionIdentityV1Schema),
  mediaKind: ComposerContentMediaKindV1Schema,
  mimeType: ComposerContentMimeTypeV1Schema,
  name: ComposerContentDisplayNameV1Schema,
  sizeBytes: z.number().check(z.int(), z.positive()),
  sha256: z.string().check(z.regex(/^[a-f0-9]{64}$/iu, 'Composer content digests must be SHA-256 hex.')),
}).check(z.superRefine((value, context) => {
  if (value.mediaKind === 'image' && !(SESSION_MEDIA_IMAGE_MIME_TYPES_V1 as readonly string[]).includes(value.mimeType)) {
    context.addIssue({
      code: "custom",
      path: ['mimeType'],
      message: 'Composer image content MIME type is unsupported.',
    });
  }
  if (value.mediaKind === 'video' && !(SESSION_MEDIA_VIDEO_MIME_TYPES_V1 as readonly string[]).includes(value.mimeType)) {
    context.addIssue({
      code: "custom",
      path: ['mimeType'],
      message: 'Composer video content MIME type is unsupported.',
    });
  }
})));
export type ComposerContentHandleV1 = DeepReadonly<z.infer<typeof ComposerContentHandleV1Schema>>;

const ComposerAttachmentStageDigestV1Schema = lazyZodSchema(() => z.string().check(z.regex(/^[a-f0-9]{64}$/u)));
const ComposerAttachmentStageSizeV1Schema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative()));

const composerAttachmentFileFields = () => ({
  v: z.literal(1),
  id: z.string().check(z.uuid()),
  executionTarget: SessionExecutionTargetV1Schema,
  name: ComposerContentDisplayNameV1Schema,
  sizeBytes: ComposerAttachmentStageSizeV1Schema,
  sha256: ComposerAttachmentStageDigestV1Schema,
});
const ComposerAttachmentStageFileV1Schema = lazyZodSchema(() =>
  z.strictObject({ ...composerAttachmentFileFields(), kind: z.literal('file') }));
export const ComposerAttachmentStageHandleV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  ComposerAttachmentStageFileV1Schema,
  z.strictObject({ ...composerAttachmentFileFields(), kind: z.literal('folder') }),
]));
export type ComposerAttachmentStageHandleV1 = DeepReadonly<z.infer<typeof ComposerAttachmentStageHandleV1Schema>>;

/** Ordered selection of the exact handles returned when a composer claims its ordinary attachments. */
export const ComposerStagedAttachmentsV1Schema = lazyZodSchema(() => z.array(ComposerAttachmentStageHandleV1Schema));
export type ComposerStagedAttachmentsV1 = DeepReadonly<z.infer<typeof ComposerStagedAttachmentsV1Schema>>;

export const ComposerAttachmentStageFolderV1Schema = lazyZodSchema(() => z.strictObject({
  directories: z.array(AttachmentRelativePathV1Schema),
  entries: z.array(z.strictObject({ relativePath: AttachmentRelativePathV1Schema, file: ComposerAttachmentStageFileV1Schema })),
}).check(z.superRefine((folder, context) => {
  checkAttachmentFolderPathsV1(folder, message => context.addIssue({ code: 'custom', message }));
})));
export type ComposerAttachmentStageFolderV1 = DeepReadonly<z.infer<typeof ComposerAttachmentStageFolderV1Schema>>;

/** Folder uploads carry a UTF-8 JSON layout referencing completed file uploads on the same target. */
export const ComposerAttachmentStageUploadRequestV1Schema = lazyZodSchema(() => z.strictObject({
  t: z.literal('composer_attachment_stage_upload_v1'),
  kind: z.enum(['file', 'folder']),
  executionTarget: SessionExecutionTargetV1Schema,
  name: ComposerContentDisplayNameV1Schema,
  sizeBytes: ComposerAttachmentStageSizeV1Schema,
  sha256: ComposerAttachmentStageDigestV1Schema,
}));
export type ComposerAttachmentStageUploadRequestV1 = z.infer<typeof ComposerAttachmentStageUploadRequestV1Schema>;

export const ScheduledAttachmentClaimantV1Schema = lazyZodSchema(() => z.strictObject({
  automationId: ComposerContentOpaqueIdV1Schema,
  accountId: ComposerContentOpaqueIdV1Schema,
}));
export type ScheduledAttachmentClaimantV1 = DeepReadonly<z.infer<typeof ScheduledAttachmentClaimantV1Schema>>;

export const DraftAttachmentClaimantV1Schema = lazyZodSchema(() => z.strictObject({
  accountId: ComposerContentOpaqueIdV1Schema,
  draftId: ComposerContentOpaqueIdV1Schema,
}));
export type DraftAttachmentClaimantV1 = DeepReadonly<z.infer<typeof DraftAttachmentClaimantV1Schema>>;

export const OrdinaryAttachmentClaimantV1Schema = lazyZodSchema(() =>
  z.union([ScheduledAttachmentClaimantV1Schema, DraftAttachmentClaimantV1Schema]));
export type OrdinaryAttachmentClaimantV1 = DeepReadonly<z.infer<typeof OrdinaryAttachmentClaimantV1Schema>>;

const OrdinaryAttachmentClaimLocationV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ automationId: ComposerContentOpaqueIdV1Schema }),
  z.strictObject({ draftId: ComposerContentOpaqueIdV1Schema }),
]));

/** The machine ingress supplies the authenticated Account for both locations. */
export const OrdinaryAttachmentClaimRequestV1Schema = lazyZodSchema(() => z.strictObject({
  t: z.literal('composer_attachment_claim_v1'),
  handle: ComposerAttachmentStageHandleV1Schema,
  source: z.optional(OrdinaryAttachmentClaimLocationV1Schema),
  destination: OrdinaryAttachmentClaimLocationV1Schema,
}));
export type OrdinaryAttachmentClaimRequestV1 = DeepReadonly<z.infer<typeof OrdinaryAttachmentClaimRequestV1Schema>>;

export const OrdinaryAttachmentClaimResponseV1Schema = lazyZodSchema(() => z.discriminatedUnion('success', [
  z.strictObject({ success: z.literal(true), handle: ComposerAttachmentStageHandleV1Schema }),
  z.strictObject({ success: z.literal(false), error: z.string() }),
]));
export type OrdinaryAttachmentClaimResponseV1 = DeepReadonly<z.infer<typeof OrdinaryAttachmentClaimResponseV1Schema>>;

export const DraftAttachmentReleaseRequestV1Schema = lazyZodSchema(() => z.strictObject({
  t: z.literal('composer_attachment_draft_release_v1'),
  handle: ComposerAttachmentStageHandleV1Schema,
  draftId: ComposerContentOpaqueIdV1Schema,
}));

/** Discard the claims of an Automation create that the Account has settled as unpublished. */
export const UnpublishedScheduledAttachmentReleaseRequestV1Schema = lazyZodSchema(() => z.strictObject({
  t: z.literal('composer_attachment_unpublished_release_v1'),
  automationId: ComposerContentOpaqueIdV1Schema,
}));

/** Host-owned exact attachment custody at the current Composer location. */
export const ComposerContentClaimantV1Schema = lazyZodSchema(() => z.strictObject({
  composer: asProtocolZod(ComposerRefV1Schema),
  attachmentInstanceId: asProtocolZod(ComposerInstanceIdProtocolSchema),
}));
export type ComposerContentClaimantV1 = DeepReadonly<z.infer<typeof ComposerContentClaimantV1Schema>>;

/** Submission captures reuse the existing claim operation; older strict handlers refuse this arm. */
export const ComposerContentClaimRequestV1Schema = lazyZodSchema(() => z.strictObject({
  handle: ComposerContentHandleV1Schema,
  claimant: ComposerContentClaimantV1Schema,
  submission: z.optional(z.strictObject({
    destinationComposerRef: asProtocolZod(ComposerRefV1Schema),
    messageLocalId: PendingLocalIdSchema,
  })),
}));
export type ComposerContentClaimRequestV1 = DeepReadonly<z.infer<typeof ComposerContentClaimRequestV1Schema>>;

export const ComposerContentClaimResponseV1Schema = lazyZodSchema(() => z.discriminatedUnion('success', [
  z.strictObject({ success: z.literal(true), newlyAcquired: z.boolean(), handle: z.optional(ComposerContentHandleV1Schema) }),
  z.strictObject({ success: z.literal(false), error: z.string(), claimedElsewhere: z.optional(z.boolean()) }),
]));
export type ComposerContentClaimResponseV1 = DeepReadonly<z.infer<typeof ComposerContentClaimResponseV1Schema>>;

/** Draft-only content: the target daemon still owns the staged media. */
export const ComposerStagedMediaContentV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('stagedMedia'),
  handle: ComposerContentHandleV1Schema,
}));
export type ComposerStagedMediaContentV1 = DeepReadonly<z.infer<typeof ComposerStagedMediaContentV1Schema>>;

/** Admitted-only content: SessionMedia owns the durable media bytes and metadata. */
export const ComposerSessionMediaContentV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('sessionMedia'),
  mediaId: ComposerContentOpaqueIdV1Schema,
}));
export type ComposerSessionMediaContentV1 = DeepReadonly<z.infer<typeof ComposerSessionMediaContentV1Schema>>;

/** A mounted Composer contributor may choose only its own declared attachment id and supported media kinds. */
export const ComposerContentPickMediaRequestV1Schema = lazyZodSchema(() => z.strictObject({
  attachmentLocalId: z.string().check(z.trim(), z.minLength(1), z.maxLength(256)),
  kinds: z.array(ComposerContentMediaKindV1Schema).check(z.minLength(1), z.maxLength(COMPOSER_CONTENT_MEDIA_KINDS_V1.length), z.superRefine((kinds, context) => {
      if (new Set(kinds).size !== kinds.length) {
        context.addIssue({
          code: "custom",
          message: 'Composer media kinds must not repeat.',
        });
      }
    })),
}));
export type ComposerContentPickMediaRequestV1 = DeepReadonly<z.infer<typeof ComposerContentPickMediaRequestV1Schema>>;

/** A one-shot bounded inspection; it is not a public transfer-session or chunk protocol. */
export const ComposerContentInspectRequestV1Schema = lazyZodSchema(() => z.strictObject({
  offset: z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)),
  maxBytes: z.number().check(z.int(), z.positive(), z.maximum(MAX_COMPOSER_CONTENT_INSPECT_BYTES_V1)),
}));
export type ComposerContentInspectRequestV1 = DeepReadonly<z.infer<typeof ComposerContentInspectRequestV1Schema>>;

const MAX_COMPOSER_CONTENT_INSPECT_BASE64_CHARS_V1 = Math.ceil(MAX_COMPOSER_CONTENT_INSPECT_BYTES_V1 / 3) * 4;

/** JSON-safe wire result. The SDK decodes it to bytes without exposing a transfer identity. */
export const ComposerContentInspectWireResultV1Schema = lazyZodSchema(() => z.strictObject({
  offset: ComposerContentInspectRequestV1Schema.shape.offset,
  bytesBase64: z.string().check(z.maxLength(MAX_COMPOSER_CONTENT_INSPECT_BASE64_CHARS_V1), z.superRefine((value, context) => {
    const decodedLength = readCanonicalPaddedBase64DecodedLength(value);
    if (decodedLength === null || decodedLength > MAX_COMPOSER_CONTENT_INSPECT_BYTES_V1) {
      context.addIssue({
        code: "custom",
        message: 'Composer content inspection bytes must be canonical base64 within the inspection limit.',
      });
    }
  })),
  eof: z.boolean(),
}));
export type ComposerContentInspectWireResultV1 = DeepReadonly<
  z.infer<typeof ComposerContentInspectWireResultV1Schema>
>;

/** Re-exported structural owner type for SDK declarations without a second identity shape. */
export type ComposerContentOwnerV1 = DeepReadonly<PluginContributionIdentityV1>;
