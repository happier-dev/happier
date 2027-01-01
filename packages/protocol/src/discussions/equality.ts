import {
  SESSION_DISCUSSION_MUTATION_EQUALITY_HKDF_LABEL_V1 as DISCUSSION_MUTATION_EQUALITY_HKDF_LABEL_V1,
  serializeCanonicalJsonForSessionMutationEqualityV1,
  deriveSessionMutationEqualityTagV1,
  computeSessionMutationEqualityPlainDigestV1,
  SessionMutationEqualityBase64UrlSha256V1Schema,
} from '../sessions/mutations/sessionMutationEqualityV1.js';
import {
  DiscussionMessageContentV1Schema,
  DiscussionTitleV1Schema,
  type DiscussionMessageContentV1,
  type DiscussionTitleV1,
} from './content.js';
import { DiscussionAnchorV1Schema, DiscussionReplyTargetV1Schema, type DiscussionAnchorV1, type DiscussionReplyTargetV1 } from './replyTargets.js';
import { DiscussionInitialParticipantsV1Schema, type DiscussionInitialParticipantV1 } from './participants.js';
import { TaskResourceVersionV1Schema } from '../todos/taskResourceV1.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import { DiscussionAttachmentBindingsV1Schema, type DiscussionAttachmentBindingV1 } from './attachments.js';

import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { DiscussionIdSchema, DiscussionMessageIdSchema } from './references.js';
import type { DiscussionMessageV1 } from './models.js';
import { ArtifactCreateIdV1Schema } from '../artifacts/artifactIdV1.js';
import { PrincipalRefV1Schema } from '../teams/principal.js';

export { DISCUSSION_MUTATION_EQUALITY_HKDF_LABEL_V1 };

export const DiscussionGuestPassOnSourceV1Schema = lazyZodSchema(() => z.strictObject({
  discussionId: DiscussionIdSchema,
  messageId: DiscussionMessageIdSchema,
  contentVersion: SessionMutationEqualityBase64UrlSha256V1Schema,
  answered: z.optional(z.strictObject({
    messageId: DiscussionMessageIdSchema,
    contentVersion: SessionMutationEqualityBase64UrlSha256V1Schema,
  })),
}));
export type DiscussionGuestPassOnSourceV1 = z.infer<typeof DiscussionGuestPassOnSourceV1Schema>;

export function computeDiscussionGuestPassOnContentVersionV1(content: DiscussionMessageV1['content']): string {
  return computeSessionMutationEqualityPlainDigestV1(serializeCanonicalJsonForSessionMutationEqualityV1(content));
}

/**
 * Independent Discussion DEKs separate resources. A fixed resource namespace
 * also lets the first message keep its evidence when create is retried or its
 * committed localId is reconciled through post, before an id exists at create.
 */
export function deriveDiscussionMutationEqualityTagV1(params: Readonly<{
  dataKey: Uint8Array;
  canonicalIntent: string;
}>): string {
  return deriveSessionMutationEqualityTagV1({
    keyMaterial: params.dataKey,
    sessionId: 'discussion',
    purpose: DISCUSSION_MUTATION_EQUALITY_HKDF_LABEL_V1,
    canonicalIntent: params.canonicalIntent,
  });
}

/** The privately saved copy and the principals selected for access in the same Task post. */
export const DiscussionReturnedEditionV1Schema = lazyZodSchema(() => z.strictObject({
  artifactId: ArtifactCreateIdV1Schema,
  recipients: z.array(PrincipalRefV1Schema),
  expectedTaskVersion: z.optional(TaskResourceVersionV1Schema),
}));
export type DiscussionReturnedEditionV1 = z.infer<typeof DiscussionReturnedEditionV1Schema>;

export type DiscussionPostEqualityIntentV1 = Readonly<{
  content: DiscussionMessageContentV1;
  mentionedAccountIds: readonly string[];
  mentionedSessionIds?: readonly string[];
  replyTarget?: DiscussionReplyTargetV1;
  attachments?: readonly DiscussionAttachmentBindingV1[];
  guestPassOnSource?: DiscussionGuestPassOnSourceV1;
  returnedEdition?: DiscussionReturnedEditionV1;
}>;

export type DiscussionCreateEqualityIntentV1 = Readonly<{
  title: DiscussionTitleV1;
  firstMessage: DiscussionPostEqualityIntentV1 & Readonly<{ localId: string }>;
  anchor?: DiscussionAnchorV1;
  participants?: readonly DiscussionInitialParticipantV1[];
}>;

function normalizeMentionedIds(ids: readonly string[]): string[] {
  return Array.from(new Set(ids)).sort();
}

function normalizeReturnedEdition(edition: DiscussionReturnedEditionV1 | undefined) {
  if (edition === undefined) return {};
  const { artifactId, recipients } = edition;
  // The Task version admits a new effect; it is not part of the authored post.
  return { returnedEdition: { artifactId, recipients } };
}

function normalizeAttachments(bindings: readonly DiscussionAttachmentBindingV1[] | undefined) {
  return bindings?.length ? { attachments: DiscussionAttachmentBindingsV1Schema.parse([...bindings]).sort((left, right) =>
    left.blobId < right.blobId ? -1 : left.blobId > right.blobId ? 1 : 0) } : {};
}

/**
 * The one canonical equality input for discussion create/post. Callers never
 * construct their own JSON or HMAC input order, and the discriminator is part
 * of the bytes so a create intent can never equal a post intent.
 *
 * The intent covers the normalized semantic request only. Randomized E2EE
 * ciphertext is deliberately excluded: it differs on every attempt and would
 * make a retried request look like a new one.
 */
export function serializeDiscussionMutationEqualityIntentV1(
  params:
    | Readonly<{ kind: 'create' }> & DiscussionCreateEqualityIntentV1
    | Readonly<{ kind: 'post' }> & DiscussionPostEqualityIntentV1,
): string {
  if (params.kind === 'create') {
    // The sealed id follows from the creator and `creationLocalId`; it is no part of what the person asked for.
    const { discussionId: _discussionId, ...title } = DiscussionTitleV1Schema.parse(params.title);
    const content = DiscussionMessageContentV1Schema.parse(params.firstMessage.content);
    const key = (participant: DiscussionInitialParticipantV1) => participant.kind === 'account'
      ? participant.accountId : `session:${participant.sessionId}`;
    const participants = DiscussionInitialParticipantsV1Schema.parse([...(params.participants ?? [])])
      .sort((left, right) => key(left) < key(right) ? -1 : key(left) > key(right) ? 1 : 0);
    const anchor = params.anchor === undefined ? undefined : DiscussionAnchorV1Schema.parse(params.anchor);
    const replyTarget = params.firstMessage.replyTarget === undefined ? undefined : DiscussionReplyTargetV1Schema.parse(params.firstMessage.replyTarget);
    // A Doc root already binds this exact identity/revision in its first message.
    // Publishing the same optional link must not change a retained retry's identity.
    const derivedDocAnchor = anchor?.kind === 'doc' && replyTarget?.kind === 'doc_passage'
      && sameStrictJsonValue(anchor.doc, replyTarget.doc);
    return serializeCanonicalJsonForSessionMutationEqualityV1({
      v: 1,
      kind: 'create',
      title,
      ...(anchor === undefined || derivedDocAnchor ? {} : { anchor }),
      ...(participants.length === 0 ? {} : { participants }),
      firstMessage: {
        localId: params.firstMessage.localId,
        content,
        ...normalizeAttachments(params.firstMessage.attachments),
        ...normalizeReturnedEdition(params.firstMessage.returnedEdition),
        mentionedAccountIds: normalizeMentionedIds(params.firstMessage.mentionedAccountIds),
        ...(params.firstMessage.mentionedSessionIds?.length ? { mentionedSessionIds: normalizeMentionedIds(params.firstMessage.mentionedSessionIds) } : {}),
        ...(replyTarget === undefined ? {} : { replyTarget }),
      },
    });
  }
  const content = DiscussionMessageContentV1Schema.parse(params.content);
  return serializeCanonicalJsonForSessionMutationEqualityV1({
    v: 1,
    kind: 'post',
    content,
    ...(params.guestPassOnSource === undefined ? {} : { guestPassOnSource: DiscussionGuestPassOnSourceV1Schema.parse(params.guestPassOnSource) }),
    ...normalizeAttachments(params.attachments),
    ...normalizeReturnedEdition(params.returnedEdition),
    mentionedAccountIds: normalizeMentionedIds(params.mentionedAccountIds),
    ...(params.mentionedSessionIds?.length ? { mentionedSessionIds: normalizeMentionedIds(params.mentionedSessionIds) } : {}),
    ...(params.replyTarget === undefined ? {} : { replyTarget: DiscussionReplyTargetV1Schema.parse(params.replyTarget) }),
  });
}

