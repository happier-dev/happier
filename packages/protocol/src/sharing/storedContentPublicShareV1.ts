import { exactAnswerPart, createAnswerReadSchema } from '../json/storedReadSchema.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { AccountPqModuleLoadError } from '../crypto/accountPqModuleLoadError.js';
import type { XWingBoxOpener } from '../crypto/xWingBoxV1.js';
import { throwIfAborted } from '../abortSignal.js';
import { SessionStoredMessageContentSchema } from '../sessions/messages/sessionStoredMessageContent.js';
import { ArtifactBlobReadResponseV1Schema } from '../artifacts/artifactBinaryV1.js';
import { SessionSystemRecordSchema } from '../sessions/system/records/sessionSystemRecord.js';
import { SessionSystemRecordContentSchema } from '../sessions/system/records/sessionSystemRecordContent.js';
import { SessionTranscriptSurfaceItemReferenceInputV1Schema, SessionTranscriptSurfaceItemReferenceReadV1Schema } from '../sessions/messages/transcriptObservationV1.js';
import { DiscussionLocalIdSchema, DiscussionMessageIdSchema, DiscussionTextMessageContentV1Schema, hasCanonicalDiscussionPublicReviewPinsV1 } from '../discussions/content.js';
import { StrictSessionStoredMessageContentEnvelopeSchema } from '../sessions/messages/sessionStoredMessageContent.js';
import { SessionMessageRoleSchema } from '../sessions/messages/sessionMessageRole.js';
import { DiscussionReactionFactV1Schema, OpenedDiscussionMessageReactionV1Schema, ReactionFactV1Schema } from '../expressions/reactionsV1.js';
import { ArtifactJsonUpdateHttpInputV1Schema } from '../artifacts/artifactMutationHttpV1.js';
import { ArtifactRevisionV1Schema } from '../artifacts/artifactRevisionV1.js';
import { ArtifactCreateIdV1Schema } from '../artifacts/artifactIdV1.js';
import { ContentPublicKeyFingerprintSchema } from '../machines/identity/contentPublicKeyFingerprint.js';
import { projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';

/** Closed authority-bearing HTTP objects; no fragment secret is a transport field. */
export const StoredContentPublicShareSubjectV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.enum(['session', 'artifact']), id: z.string().check(z.minLength(1)),
}));
export type StoredContentPublicShareSubjectV1 = z.infer<typeof StoredContentPublicShareSubjectV1Schema>;

export const StoredContentPublicShareKeyDerivationV1Schema = lazyZodSchema(() => z.enum(['fragment_v1', 'legacy_token_v1']));
export const PublicShareCommentModeV1Schema = lazyZodSchema(() => z.enum(['off', 'view_only', 'open']));
export const PublicShareCommentVisibilityV1Schema = lazyZodSchema(() => z.enum(['own_and_replies', 'everyone']));
export const PublicShareCommentSettingsV1Schema = lazyZodSchema(() => z.strictObject({
  commentMode: z.optional(PublicShareCommentModeV1Schema),
  commentVisibility: z.optional(PublicShareCommentVisibilityV1Schema),
}));
export type PublicShareCommentSettingsV1 = z.infer<typeof PublicShareCommentSettingsV1Schema>;
export const DEFAULT_PUBLIC_SHARE_COMMENT_VISIBILITY_V1 = 'own_and_replies';

export { DiscussionPublicReviewPinV1Schema as PublicShareReviewPinV1Schema } from '../discussions/content.js';

export const PublicShareReviewEmailV1Schema = lazyZodSchema(() => z.discriminatedUnion('t', [
  z.strictObject({ t: z.literal('plain'), v: z.email() }),
  z.strictObject({ t: z.literal('encrypted'), c: z.base64() }),
  z.strictObject({ t: z.literal('encrypted-other'), c: z.base64() }),
]));
export type PublicShareReviewEncryptedEmailV1 = Exclude<z.infer<typeof PublicShareReviewEmailV1Schema>, { t: 'plain' }>;

const reviewEmailPurpose = 'public-artifact-review-email';
const reviewEmailContext = new Uint8Array();

export async function sealPublicShareReviewEmailV1(
  address: string,
  recipient: Exclude<PublicShareReviewOpenV1['email'], { mode: 'hidden' } | { mode: 'plain' }>,
  randomBytes: (length: number) => Uint8Array,
): Promise<PublicShareReviewEncryptedEmailV1> {
  const plaintext = new TextEncoder().encode(address);
  try {
    if (recipient.mode === 'encrypted') {
      const { sealBoxBundle } = await import('../crypto/boxBundle.js');
      return { t: 'encrypted', c: encodeBase64(sealBoxBundle({
        plaintext, recipientPublicKey: decodeBase64(recipient.publicKey), randomBytes,
      })) };
    }
    const [{ sealXWingBoxV1 }, { loadXWingDraft11 }] = await Promise.all([
      import('../crypto/xWingBoxV1.js'), import('../crypto/xWingDraft11.js'),
    ]);
    return { t: 'encrypted-other', c: encodeBase64(sealXWingBoxV1({
      plaintext, recipientPublicKey: decodeBase64(recipient.publicKey),
      purpose: reviewEmailPurpose, context: reviewEmailContext, kem: await loadXWingDraft11(), randomBytes,
    })) };
  } finally {
    plaintext.fill(0);
  }
}

function readOpenedReviewEmail(plaintext: Uint8Array | null): string | null {
  if (!plaintext) return null;
  try {
    const address = new TextDecoder().decode(plaintext);
    return PublicShareReviewEmailV1Schema.safeParse({ t: 'plain', v: address }).success ? address : null;
  } finally {
    plaintext.fill(0);
  }
}

export async function openPublicShareReviewEmailsV1(input: Readonly<{
  emails: readonly (PublicShareReviewEncryptedEmailV1 | undefined)[];
  legacyContentKey?: Uint8Array;
  contentRoots?: readonly Uint8Array[];
  signal?: AbortSignal;
}>, openBox?: XWingBoxOpener): Promise<Array<string | null>> {
  const { emails, legacyContentKey, contentRoots, signal } = input;
  throwIfAborted(signal);
  const addresses = emails.map<string | null>(() => null);
  if (legacyContentKey && emails.some(email => email?.t === 'encrypted')) {
    const { openBoxBundleWithSecretKey } = await import('../crypto/boxBundle.js');
    throwIfAborted(signal);
    emails.forEach((email, index) => {
      if (email?.t === 'encrypted') {
        addresses[index] = readOpenedReviewEmail(openBoxBundleWithSecretKey({
          bundle: decodeBase64(email.c), recipientSecretKey: legacyContentKey,
        }));
      }
    });
  }
  if (!contentRoots?.length || !emails.some(email => email?.t === 'encrypted-other')) return addresses;
  const [{ isXWingBoxEnvelopeV1, openXWingBoxV1WithPortableKem }, { deriveAccountXWingSeedV1 }, { createXWingDraft11Recipient }] =
    await Promise.all([import('../crypto/xWingBoxV1.js'), import('../crypto/keyDerivation.js'), import('../crypto/xWingDraft11.js')]);
  const pending = emails.flatMap((email, index) => {
    if (email?.t !== 'encrypted-other') return [];
    const envelope = decodeBase64(email.c);
    return isXWingBoxEnvelopeV1(envelope) ? [{ index, envelope }] : [];
  });
  if (!pending.length) return addresses;
  const open = openBox ?? openXWingBoxV1WithPortableKem;
  try {
    for (const root of contentRoots) {
      throwIfAborted(signal);
      if (pending.every(({ index }) => addresses[index] !== null)) break;
      const seed = deriveAccountXWingSeedV1(root);
      try {
        const recipient = await createXWingDraft11Recipient(seed);
        try {
          throwIfAborted(signal);
          for (const { index, envelope } of pending) {
            if (addresses[index] !== null) continue;
            addresses[index] = readOpenedReviewEmail(await open({
              envelope, recipient, purpose: reviewEmailPurpose, context: reviewEmailContext,
            }));
            throwIfAborted(signal);
          }
        } finally {
          recipient.secretKey.fill(0);
        }
      } finally {
        seed.fill(0);
      }
    }
  } catch (error) {
    throwIfAborted(signal);
    if (!(error instanceof AccountPqModuleLoadError)) throw error;
  }
  return addresses;
}

function createPublicReviewContentSchema(author: 'guest' | 'owner') {
  return lazyZodSchema(() => z.discriminatedUnion('t', [
    z.strictObject({ t: z.literal('plain'), v: z.lazy(() => DiscussionTextMessageContentV1Schema).check(z.refine(
      content => !!content.publicReview && hasCanonicalDiscussionPublicReviewPinsV1(content.publicReview)
        && !content.externalSource && content.parts.every(
        part => part.t === 'text' || (author === 'owner' && part.t === 'expression'),
      ),
    )) }),
    z.strictObject({ t: z.literal('encrypted'), c: z.base64() }),
  ]));
}

const guestReviewContent = createPublicReviewContentSchema('guest');
const ownerReviewContent = createPublicReviewContentSchema('owner');

export const PublicShareReviewCommentInputV1Schema = lazyZodSchema(() => z.strictObject({
  localId: DiscussionLocalIdSchema,
  content: guestReviewContent,
  replyTo: z.optional(DiscussionMessageIdSchema),
  email: z.optional(PublicShareReviewEmailV1Schema),
}).check(z.refine(value => !value.replyTo || value.content.t === 'encrypted' || (!value.content.v.publicReview?.pin && !value.content.v.publicReview?.pins))));

export const PublicShareReviewOwnerCommentTargetV1Schema = lazyZodSchema(() => z.strictObject({
  artifactId: z.string().check(z.minLength(1)),
}));
export const PublicShareReviewOwnerModerationV1Schema = lazyZodSchema(() => z.extend(PublicShareReviewOwnerCommentTargetV1Schema, {
  hidden: z.boolean(),
}));
export const PublicShareReviewOwnerReplyV1Schema = lazyZodSchema(() => z.extend(PublicShareReviewOwnerCommentTargetV1Schema, {
  comment: z.strictObject({
    localId: DiscussionLocalIdSchema, content: ownerReviewContent, replyTo: DiscussionMessageIdSchema,
  }).check(z.refine(value => value.content.t === 'encrypted' || (!value.content.v.publicReview?.pin && !value.content.v.publicReview?.pins))),
}));
export const PublicShareReviewMutationResultV1Schema = lazyZodSchema(() => z.strictObject({ success: z.literal(true) }));

export const PublicShareReviewCommentEditV1Schema = lazyZodSchema(() => z.strictObject({
  content: guestReviewContent,
}));

export const PublicShareReviewKeyMaterialV1Schema = lazyZodSchema(() => z.strictObject({
  sealedDiscussionKey: z.base64(),
  dataEncryptionKey: z.base64(),
  expectedOwnerContentPublicKeyFingerprint: z.string().check(z.minLength(1)),
  titleContent: z.strictObject({ t: z.literal('encrypted'), c: z.base64() }),
}));

export const PublicShareReviewOpenV1Schema = lazyZodSchema(() => z.strictObject({
  commentMode: PublicShareCommentModeV1Schema,
  commentVisibility: PublicShareCommentVisibilityV1Schema,
  sealedDiscussionKey: z.nullable(z.base64()),
  email: z.discriminatedUnion('mode', [
    z.strictObject({ mode: z.literal('plain') }),
    z.strictObject({ mode: z.literal('hidden') }),
    z.strictObject({ mode: z.literal('encrypted'), publicKey: z.base64() }),
    z.strictObject({ mode: z.literal('encrypted-other'), publicKey: z.base64() }),
  ]),
}));
export type PublicShareReviewOpenV1 = z.infer<typeof PublicShareReviewOpenV1Schema>;

const OwnerReviewReactionAttributionV1 = { mine: z.boolean() };
export const PublicShareReviewCommentReactionV1Schema = lazyZodSchema(() => z.extend(DiscussionReactionFactV1Schema, OwnerReviewReactionAttributionV1));
export type PublicShareReviewCommentReactionV1 = z.infer<typeof PublicShareReviewCommentReactionV1Schema>;
/** Guest responses retain anonymous guest identities, but never Account ids or their equality evidence. */
const PublicShareGuestReactionV1Schema = lazyZodSchema(() => z.discriminatedUnion('author', [
  z.extend(ReactionFactV1Schema, { author: z.literal('guest'), mine: z.boolean() }),
  z.extend(z.pick(ReactionFactV1Schema, { targetKind: true, targetId: true, encryptedPayload: true }), {
    author: z.literal('owner'), actorId: z.literal('owner'), mine: z.literal(false),
  }),
  z.extend(z.pick(ReactionFactV1Schema, { targetKind: true, targetId: true, encryptedPayload: true }), {
    author: z.literal('account'), actorId: z.literal('account'), mine: z.literal(false),
  }),
]));
export type PublicShareGuestReactionV1 = z.infer<typeof PublicShareGuestReactionV1Schema>;
export const PublicShareReviewReactionMutationResponseV1Schema = lazyZodSchema(() => z.strictObject({
  facts: z.array(PublicShareGuestReactionV1Schema),
}));
export type PublicShareReviewReactionMutationResponseV1 = z.infer<typeof PublicShareReviewReactionMutationResponseV1Schema>;

export const PublicShareReviewCommentV1Schema = lazyZodSchema(() => z.strictObject({
  id: DiscussionMessageIdSchema,
  content: StrictSessionStoredMessageContentEnvelopeSchema,
  replyTo: z.optional(DiscussionMessageIdSchema),
  mine: z.boolean(),
  createdAt: z.number().check(z.nonnegative(), z.int()),
  reactions: z.optional(z.array(PublicShareReviewCommentReactionV1Schema)),
}));
/** Who wrote a review comment, decided by the server from the guest and reply-target hashes. */
export const PublicShareReviewAuthorV1Schema = lazyZodSchema(() => z.enum(['guest', 'owner']));
const PublicShareGuestActorIdV1Schema = lazyZodSchema(() => z.string().check(z.minLength(1)));
export const PublicShareReviewGuestCommentsV1Schema = lazyZodSchema(() => z.extend(PublicShareReviewOpenV1Schema, {
  guestActorId: z.optional(PublicShareGuestActorIdV1Schema),
  comments: z.array(z.extend(PublicShareReviewCommentV1Schema, {
    reactions: z.optional(z.array(PublicShareGuestReactionV1Schema)),
    author: z.optional(PublicShareReviewAuthorV1Schema),
    /** The guest's reaction identity on this link, so a reaction reads as the name its author signed with. */
    guestActorId: z.optional(PublicShareGuestActorIdV1Schema),
  })),
  nextBeforeSeq: z.nullable(z.number().check(z.int(), z.positive())),
}));
export const PublicShareReviewCommentResultV1Schema = lazyZodSchema(() => z.strictObject({
  comment: z.omit(PublicShareReviewCommentV1Schema, { reactions: true }),
}));
export const PublicShareReviewOwnerCommentsV1Schema = lazyZodSchema(() => z.strictObject({
  discussionId: z.nullable(z.string().check(z.minLength(1))),
  /** Present only when an exact own-reply lookup found this ID. */
  matchedLocalId: z.optional(DiscussionLocalIdSchema),
  nextBeforeSeq: z.nullable(z.number().check(z.int(), z.positive())),
  comments: z.array(z.extend(PublicShareReviewCommentV1Schema, {
    seq: z.optional(z.number().check(z.int(), z.positive())),
    email: z.optional(PublicShareReviewEmailV1Schema), hidden: z.boolean(), author: PublicShareReviewAuthorV1Schema,
    guestActorId: z.optional(PublicShareGuestActorIdV1Schema),
  })),
}));
export const PublicShareReviewDiscussionHistoryV1Schema = lazyZodSchema(() => z.strictObject({
  discussions: z.array(z.strictObject({ id: z.string().check(z.minLength(1)) })),
  next: z.nullable(z.string().check(z.minLength(1))),
}));
/** The owner's list as the keyholding host opens it: `content` is null when this host cannot open or read it. */
export const PublicShareReviewOwnerOpenedCommentsV1Schema = lazyZodSchema(() => z.strictObject({
  discussionId: z.nullable(z.string().check(z.minLength(1))),
  nextBeforeSeq: z.nullable(z.number().check(z.int(), z.positive())),
  comments: z.array(z.strictObject({
    id: DiscussionMessageIdSchema,
    seq: z.optional(z.number().check(z.int(), z.positive())),
    replyTo: z.optional(DiscussionMessageIdSchema),
    createdAt: z.number().check(z.nonnegative(), z.int()),
    hidden: z.boolean(),
    author: PublicShareReviewAuthorV1Schema,
    guestActorId: z.optional(PublicShareGuestActorIdV1Schema),
    content: z.nullable(z.lazy(() => DiscussionTextMessageContentV1Schema)),
    email: z.optional(z.string().check(z.minLength(1))),
    reactions: z.optional(z.array(z.extend(OpenedDiscussionMessageReactionV1Schema, OwnerReviewReactionAttributionV1))),
  })),
}));
export type PublicShareReviewOwnerOpenedCommentsV1 = z.infer<typeof PublicShareReviewOwnerOpenedCommentsV1Schema>;
export type PublicShareReviewCommentV1 = z.infer<typeof PublicShareReviewCommentV1Schema>;
export type PublicShareReviewCommentInputV1 = z.infer<typeof PublicShareReviewCommentInputV1Schema>;
export type PublicShareReviewKeyMaterialV1 = z.infer<typeof PublicShareReviewKeyMaterialV1Schema>;

/** The content and both compare-and-set versions of an existing frozen Workflow copy. */
export const WorkflowPublicShareCopyMutationV1Schema = lazyZodSchema(() => {
  const stored = ArtifactJsonUpdateHttpInputV1Schema.shape;
  return z.strictObject({
    header: z.nonoptional(stored.header), body: z.nonoptional(stored.body),
    expectedHeaderVersion: z.nonoptional(stored.expectedHeaderVersion), expectedBodyVersion: z.nonoptional(stored.expectedBodyVersion),
    provenance: stored.provenance, provenanceDataEncryptionKey: stored.provenanceDataEncryptionKey,
    expectedOwnerContentPublicKeyFingerprint: stored.expectedOwnerContentPublicKeyFingerprint,
  });
});
export type WorkflowPublicShareCopyMutationV1 = z.infer<typeof WorkflowPublicShareCopyMutationV1Schema>;

const WorkflowPublicShareCopyMutationFromArtifactUpdateV1Schema = lazyZodSchema(() => z.object(WorkflowPublicShareCopyMutationV1Schema.shape));
export function readWorkflowPublicShareCopyMutationFromArtifactUpdateV1(input: unknown): WorkflowPublicShareCopyMutationV1 {
  return WorkflowPublicShareCopyMutationFromArtifactUpdateV1Schema.parse(input);
}

export const DEFAULT_PUBLIC_SHARE_EXPIRY_DAYS_V1 = 7;

export const PUBLIC_SHARE_CREATE_EXPIRY_DESCRIPTION_V1 =
  `A new public link ends after ${DEFAULT_PUBLIC_SHARE_EXPIRY_DAYS_V1} days unless you name another end. Pass null for no end.`;

const StoredContentPublicShareCreateBaseV1Schema = lazyZodSchema(() => z.strictObject({
  ...PublicShareCommentSettingsV1Schema.shape,
  reviewKeys: z.optional(PublicShareReviewKeyMaterialV1Schema),
  useReviewDefaults: z.optional(z.literal(true)),
  subject: StoredContentPublicShareSubjectV1Schema,
  lookupId: z.string().check(z.minLength(1)),
  encryptedDataKey: z.optional(z.nullable(z.string().check(z.minLength(1)))),
  keyDerivation: z.literal('fragment_v1'),
  expiresAt: z.optional(z.nullable(z.number().check(z.int(), z.nonnegative())))
    .check(z.describe(PUBLIC_SHARE_CREATE_EXPIRY_DESCRIPTION_V1)),
  maxUses: z.optional(z.number().check(z.int(), z.positive())),
  isConsentRequired: z.optional(z.boolean()),
  networkOff: z.optional(z.boolean()),
}));
export const StoredContentPublicShareCreateRequestV1Schema = lazyZodSchema(() => z.strictObject({
  ...StoredContentPublicShareCreateBaseV1Schema.shape,
  workflowCopyMutation: z.optional(WorkflowPublicShareCopyMutationV1Schema),
  workflowSourceArtifactId: z.optional(z.string().check(z.minLength(1))),
}));
export type StoredContentPublicShareCreateRequestV1 = z.infer<typeof StoredContentPublicShareCreateRequestV1Schema>;

export const ArtifactPublicShareUpdateRequestV1Schema = lazyZodSchema(() => z.strictObject({
  artifactId: z.string().check(z.minLength(1)),
  ...PublicShareCommentSettingsV1Schema.shape,
  ...PublicShareLimitsUpdateV1Schema.shape,
  activation: z.optional(z.strictObject({
    lookupId: z.string().check(z.minLength(1)),
    keys: PublicShareReviewKeyMaterialV1Schema,
  })),
}));

export const StoredContentPublicShareV1Schema = lazyZodSchema(() => z.strictObject({
  ...PublicShareCommentSettingsV1Schema.shape,
  id: z.string().check(z.minLength(1)), subject: StoredContentPublicShareSubjectV1Schema,
  audience: z.optional(z.literal('signed_in')),
  expiresAt: z.nullable(z.number().check(z.int(), z.nonnegative())), maxUses: z.nullable(z.number().check(z.int(), z.positive())),
  useCount: z.number().check(z.int(), z.nonnegative()), isConsentRequired: z.boolean(), networkOff: z._default(z.boolean(), false),
  createdAt: z.number().check(z.int(), z.nonnegative()), updatedAt: z.number().check(z.int(), z.nonnegative()),
  addressRevision: z.optional(z.string().check(z.minLength(1))),
  keyDerivation: StoredContentPublicShareKeyDerivationV1Schema,
}));
export type StoredContentPublicShareV1 = z.infer<typeof StoredContentPublicShareV1Schema>;

/** Omit a limit to keep it. Pass null to clear it. */
export const PublicShareLimitsUpdateV1Schema = lazyZodSchema(() => z.strictObject({
  expiresAt: z.optional(StoredContentPublicShareV1Schema.shape.expiresAt),
  maxUses: z.optional(StoredContentPublicShareV1Schema.shape.maxUses),
}));
export type PublicShareLimitsUpdateV1 = z.infer<typeof PublicShareLimitsUpdateV1Schema>;

export const ArtifactPublicShareUpdateResponseV1Schema = lazyZodSchema(() => z.strictObject({
  publicShare: StoredContentPublicShareV1Schema,
}));
/** Use limits govern new viewers; expiry or deletion ends the publication itself. */
export function isStoredContentPublicShareActiveV1(publication: Readonly<{ expiresAt: number | null }> | null, nowMs: number): boolean {
  return publication !== null && !(publication.expiresAt !== null && publication.expiresAt <= nowMs);
}
export const StoredContentPublicSharesListResponseV1Schema = lazyZodSchema(() => z.strictObject({
  publicShares: z.array(StoredContentPublicShareV1Schema),
}));
export type StoredContentPublicSharesListResponseV1 = z.infer<typeof StoredContentPublicSharesListResponseV1Schema>;
export const StoredContentPublicShareCreateResponseV1Schema = lazyZodSchema(() => z.strictObject({
  publicShare: StoredContentPublicShareV1Schema,
  viewerOrigin: z.string().check(z.url()),
  workflowCopyRevision: z.optional(ArtifactRevisionV1Schema),
}));

export const CLOUD_DESIGN_PREVIEW_PUBLICATIONS_PATH_V1 = '/v1/account-directory/design-preview-publications';

export const CloudDesignPreviewDestinationV1Schema = lazyZodSchema(() => z.strictObject({
  endpoint: z.string().check(z.url()),
  serverIdentityId: z.string().check(z.minLength(1)),
  accountId: z.string().check(z.minLength(1)),
}));
export type CloudDesignPreviewDestinationV1 = z.infer<typeof CloudDesignPreviewDestinationV1Schema>;
export const CloudDesignPreviewDestinationV1ProtocolSchema = projectZodProtocolSchema(CloudDesignPreviewDestinationV1Schema);

const cloudDesignCiphertext = z.base64().check(z.minLength(1));
const cloudDesignBlob = z.strictObject({
  blobId: z.string().check(z.uuid()),
  content: exactAnswerPart(z.strictObject({ t: z.literal('encrypted'), c: cloudDesignCiphertext })),
});
const cloudDesignVersion = z.number().check(z.int(), z.positive());
const cloudDesignRevisionWrite = z.strictObject({
  content: cloudDesignCiphertext,
  expectedVersion: cloudDesignVersion,
});

/** The connected Account sends its own recipient envelope and the independent fragment envelope. */
export const CloudDesignPreviewPublicationCreateV1Schema = lazyZodSchema(() => z.strictObject({
  ...z.omit(StoredContentPublicShareCreateBaseV1Schema, { subject: true, keyDerivation: true, useReviewDefaults: true }).shape,
  artifactId: ArtifactCreateIdV1Schema,
  header: cloudDesignCiphertext,
  body: cloudDesignCiphertext,
  dataEncryptionKey: cloudDesignCiphertext,
  expectedOwnerContentPublicKeyFingerprint: ContentPublicKeyFingerprintSchema,
  encryptedDataKey: cloudDesignCiphertext,
  hideGuestEmail: z.boolean(),
  blob: z.optional(cloudDesignBlob),
}));
export type CloudDesignPreviewPublicationCreateV1 = z.infer<typeof CloudDesignPreviewPublicationCreateV1Schema>;

/** A new revision keeps the Artifact recipient key, fragment, and review Discussion. */
export const CloudDesignPreviewPublicationUpdateV1Schema = lazyZodSchema(() => z.strictObject({
  ...z.omit(ArtifactPublicShareUpdateRequestV1Schema, { artifactId: true }).shape,
  header: z.optional(cloudDesignRevisionWrite),
  body: z.optional(cloudDesignRevisionWrite),
  blob: z.optional(z.nullable(cloudDesignBlob)),
  updateOperationId: z.optional(z.string().check(z.uuid())),
  isConsentRequired: StoredContentPublicShareCreateRequestV1Schema.shape.isConsentRequired,
  networkOff: StoredContentPublicShareCreateRequestV1Schema.shape.networkOff,
}).check(z.refine(value => value.blob === undefined || value.body !== undefined)));
export type CloudDesignPreviewPublicationUpdateV1 = z.infer<typeof CloudDesignPreviewPublicationUpdateV1Schema>;

export const CloudDesignPreviewPublicationReadQueryV1Schema = lazyZodSchema(() => {
  const artifactId = z.string().check(z.minLength(1));
  return z.strictObject({
    includeBody: z.optional(z.literal('true')),
    previewBodyVersion: z.optional(z.coerce.number().check(z.int(), z.positive())),
    additionalArtifactId: z.optional(z.union([artifactId, z.array(artifactId).check(z.minLength(1))])),
  }).check(z.refine(value => value.additionalArtifactId === undefined
    || value.includeBody === undefined && value.previewBodyVersion === undefined));
});

export const CloudDesignPreviewPublicationV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  ...StoredContentPublicShareCreateResponseV1Schema.shape,
  header: z.optional(cloudDesignCiphertext),
  body: z.optional(cloudDesignCiphertext),
  blob: z.optional(cloudDesignBlob),
  headerVersion: cloudDesignVersion,
  bodyVersion: cloudDesignVersion,
  dataEncryptionKey: cloudDesignCiphertext,
  sealedDiscussionKey: z.nullable(cloudDesignCiphertext),
  discussionDataEncryptionKey: z.nullable(cloudDesignCiphertext),
})));
export type CloudDesignPreviewPublicationV1 = z.infer<typeof CloudDesignPreviewPublicationV1Schema>;

export const CloudDesignPreviewPublicationsV1Schema = lazyZodSchema(() => z.strictObject({
  publications: z.array(z.omit(CloudDesignPreviewPublicationV1Schema, { body: true, blob: true })),
}));

export const StoredContentPublicShareAccessLogV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.minLength(1)), accessedAt: z.number().check(z.int(), z.nonnegative()),
  ipAddress: z.nullable(z.string()), userAgent: z.nullable(z.string()),
}));
export const StoredContentPublicShareAccessLogResponseV1Schema = lazyZodSchema(() => z.strictObject({
  accessLog: z.array(StoredContentPublicShareAccessLogV1Schema),
}));

export const StoredContentPublicShareReadResponseV1Schema = lazyZodSchema(() => z.strictObject({
  subject: StoredContentPublicShareSubjectV1Schema,
  encryptionMode: z.enum(['e2ee', 'plain']),
  encryptedDataKey: z.nullable(z.string().check(z.minLength(1))),
  keyDerivation: StoredContentPublicShareKeyDerivationV1Schema,
  isConsentRequired: z.boolean(),
  networkOff: z._default(z.boolean(), false),
  review: z.optional(PublicShareReviewOpenV1Schema),
  messagesAccessToken: z.optional(z.nullable(z.string().check(z.minLength(1)))),
  content: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('artifact'), header: z.string(), body: z.string(),
      headerVersion: z.number().check(z.int(), z.positive()), bodyVersion: z.number().check(z.int(), z.positive()),
      blob: z.optional(ArtifactBlobReadResponseV1Schema),
    }),
    z.strictObject({
      kind: z.literal('session'), metadata: z.nullable(z.string()), metadataVersion: z.number().check(z.int(), z.nonnegative()),
      metadataLayoutVersion: z.optional(z.number().check(z.int())), agentState: z.nullable(z.string()),
      agentStateVersion: z.number().check(z.int(), z.nonnegative()), messages: z.array(z.object({
        id: z.string().check(z.minLength(1)), seq: z.number().check(z.int(), z.nonnegative()), localId: z.optional(z.nullable(z.string())),
        createdAt: z.number(), content: SessionStoredMessageContentSchema,
        surfaceItemReference: z.optional(z.nullable(z.lazy(() => SessionTranscriptSurfaceItemReferenceInputV1Schema))),
        messageRole: z.optional(SessionMessageRoleSchema),
      })),
      hasMore: z.boolean(), nextBeforeSeq: z.nullable(z.number().check(z.int(), z.nonnegative())),
    }),
  ]),
}).check(z.superRefine((value, context) => {
  if (value.subject.kind !== value.content.kind) context.addIssue({ code: 'custom', message: 'Public-share subject/content mismatch' });
  if ((value.encryptionMode === 'e2ee') !== (value.encryptedDataKey !== null)) {
    context.addIssue({ code: 'custom', message: 'Public-share mode/key mismatch' });
  }
})));
export type StoredContentPublicShareReadResponseV1 = z.infer<typeof StoredContentPublicShareReadResponseV1Schema>;

/** A message capability is the only public visual selector; item ids are not request authority. */
export const StoredContentPublicShareVisualReadResponseV1Schema = lazyZodSchema(() => z.strictObject({
  messageId: z.string().check(z.minLength(1)),
  encryptionMode: z.enum(['plain', 'e2ee']),
  networkOff: z.boolean(),
  reference: z.lazy(() => SessionTranscriptSurfaceItemReferenceReadV1Schema),
  record: z.extend(SessionSystemRecordSchema, { content: SessionSystemRecordContentSchema }),
}).check(z.superRefine((value, context) => {
  if ((value.encryptionMode === 'plain') !== (value.record.content.t === 'plain')
    || value.record.address.owner !== 'host' || value.record.address.namespace !== 'surface'
    || value.record.address.kind !== 'item.v1' || value.record.address.localId !== value.reference.itemId) {
    context.addIssue({ code: 'custom', message: 'Public visual mode or addressed identity mismatch' });
  }
})));
export type StoredContentPublicShareVisualReadResponseV1 = z.infer<typeof StoredContentPublicShareVisualReadResponseV1Schema>;

/** Independent cryptographic capabilities: the lookup is HTTP-visible, the secret is local. */
export function generateStoredContentPublicShareMaterialV1(randomBytes: (length: number) => Uint8Array): Readonly<{ lookupId: string; secret: string }> {
  const lookup = randomBytes(32);
  const secret = randomBytes(32);
  if (lookup.byteLength !== 32 || secret.byteLength !== 32) throw new Error('Public-share material requires 32 random bytes');
  return { lookupId: encodeBase64(lookup, 'base64url'), secret: encodeBase64(secret, 'base64url') };
}

/** Hosts supply their existing shareable Home URL projection; construction preserves UI prefixes. */
export function buildPublicShareApplicationUrlV1(params: Readonly<{
  applicationBaseUrl: string; token: string; serverUrl?: string | null; kind?: 'artifact';
}>): string {
  const base = params.applicationBaseUrl.replace(/\/+$/, '');
  const path = `${base}/share/${params.kind === 'artifact' ? 'artifact/' : ''}${encodeURIComponent(params.token)}`;
  return params.serverUrl ? `${path}?${new URLSearchParams({ server: params.serverUrl }).toString()}` : path;
}

export function buildStoredContentPublicShareUrlV1(params: Readonly<{
  origin: string; lookupId: string; secret: string; audience?: 'signed_in'; shareableServerUrl?: string | null;
}>): string {
  const origin = new URL(params.origin);
  if (origin.protocol !== 'https:' && origin.protocol !== 'http:') throw new Error('Invalid public-share origin');
  if (origin.username || origin.password || (params.audience !== 'signed_in' && origin.pathname !== '/') || origin.search || origin.hash) throw new Error('Invalid public-share origin');
  if (!params.lookupId || !params.secret) throw new Error('Public-share material is required');
  const url = params.audience === 'signed_in' ? buildPublicShareApplicationUrlV1({ applicationBaseUrl: origin.toString(),
    token: params.lookupId, kind: 'artifact', serverUrl: params.shareableServerUrl }) : `${origin.origin}/s/${encodeURIComponent(params.lookupId)}`;
  return `${url}#${new URLSearchParams({ k: params.secret }).toString()}`;
}

/** Malformed or absent fragment material is unusable, never a legacy lookup fallback. */
export function readStoredContentPublicShareSecretV1(fragment: string): string | null {
  const values = new URLSearchParams(fragment.replace(/^#/, ''));
  const keys = [...values.keys()];
  if (keys.length !== 1 || keys[0] !== 'k') return null;
  const secret = values.get('k');
  return secret && /^[A-Za-z0-9_-]{43}$/.test(secret) ? secret : null;
}

/** A public link's review Discussion carries the shared Artifact's title, so the owner can tell two of them apart. */
export function readPublicReviewDiscussionTitleV1(header: unknown): string {
  const title = header && typeof header === 'object' && 'title' in header ? header.title : null;
  return typeof title === 'string' && title.trim() ? title.normalize('NFC') : 'Link review';
}
