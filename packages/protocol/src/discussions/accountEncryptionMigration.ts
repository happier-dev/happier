import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { StrictSessionStoredMessageContentEnvelopeSchema } from '../sessions/messages/sessionStoredMessageContent.js';
import { ResourceRecipientKeyEnvelopesV1Schema } from '../teams/resourceGrantAccessV1.js';
import { ItemShareAudienceV1Schema } from '../teams/itemShareRecordV1.js';
import { DiscussionAccessRecipientCensusResponseV1Schema } from './access.js';
import { DiscussionIdSchema } from './content.js';
import { DiscussionWrappedKeyV1Schema } from './models.js';
import { BinaryBlobAccountEncryptionStageV1Schema } from '../storage/binaryBlobV1.js';
import { ReactionFactV1Schema } from '../expressions/reactionsV1.js';

const Content = StrictSessionStoredMessageContentEnvelopeSchema;
const ReactionChange = lazyZodSchema(() => z.strictObject({ expected: ReactionFactV1Schema, replacement: ReactionFactV1Schema }));
const Message = lazyZodSchema(() => z.strictObject({ id: z.string().check(z.minLength(1)), content: Content,
  reactions: z.optional(z.array(ReactionFactV1Schema)),
  guestReactions: z.optional(z.array(ReactionFactV1Schema)),
  attachments: z.optional(z.array(z.strictObject({ blobId: z.string().check(z.uuid()), encryptionMode: z.enum(['plain', 'e2ee']),
    storedSizeBytes: z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)) }))),
  removedAttachmentBlobIds: z.optional(z.array(z.string().check(z.uuid()))),
}));
export const DiscussionAccountEncryptionInventoryV1Schema = lazyZodSchema(() => {
  const fields = {
    discussionId: DiscussionIdSchema,
    titleContent: Content,
    dataEncryptionKey: z.string().check(z.minLength(1)),
    messages: z.array(Message),
  };
  return z.strictObject({ items: z.array(z.union([
    z.strictObject({ ...fields, recipients: DiscussionAccessRecipientCensusResponseV1Schema,
      /** Whom a Plain Account shares this Discussion with. `recipients` lists people only and would lose a named Team. */
      audience: z.optional(ItemShareAudienceV1Schema),
      /** The Document or Design this Discussion comments on, the Account's own or somebody else's. */
      commentedArtifactId: z.optional(z.string().check(z.minLength(1))) }),
    z.strictObject({ ...fields, taskKey: z.string().check(z.minLength(1)) }),
  ])) });
});
export type DiscussionAccountEncryptionInventoryV1 = z.infer<typeof DiscussionAccountEncryptionInventoryV1Schema>;

/** Complete source/target census shares the incumbent signed atomic request. */
export const AccountEncryptionMigrateDiscussionsDirectiveV1Schema = lazyZodSchema(() => z.strictObject({
  items: z.array(z.strictObject({
    discussionId: DiscussionIdSchema,
    expectedDataEncryptionKey: z.string().check(z.minLength(1)),
    dataEncryptionKey: z.string().check(z.minLength(1)),
    expectedTitleContent: Content,
    titleContent: Content,
    messages: z.array(z.strictObject({ id: z.string().check(z.minLength(1)), expectedContent: Content, content: Content,
      reactions: z.optional(z.array(ReactionChange)),
      guestReactions: z.optional(z.array(ReactionChange)),
      attachments: z.optional(z.array(z.strictObject({ blobId: z.string().check(z.uuid()),
        expectedContentSha256: z.string().check(z.regex(/^[a-f0-9]{64}$/)), content: BinaryBlobAccountEncryptionStageV1Schema }))),
    })),
    recipientKeyEnvelopes: ResourceRecipientKeyEnvelopesV1Schema,
    /** The new Discussion key, sealed with the new key of the Account's own Artifact that it comments on. */
    artifactWrappedKey: z.optional(DiscussionWrappedKeyV1Schema),
  })),
}));
export type AccountEncryptionMigrateDiscussionsDirectiveV1 = z.infer<typeof AccountEncryptionMigrateDiscussionsDirectiveV1Schema>;
