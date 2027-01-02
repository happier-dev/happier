import { createActionExecuteFailureError } from '../actionExecutionResult.js';
import { throwIfAborted } from '../../abortSignal.js';
import { sameStrictJsonValue } from '../../json/sameStrictJsonValue.js';
import { DiscussionErrorCodeV1Schema, type DiscussionErrorCodeV1 } from '../../discussions/errors.js';
import { ArtifactActionInputSchemasV1, ArtifactActionOutputSchemasV1, ArtifactDocumentV1Schema,
  ArtifactSignedInLinkCreateRequestV1Schema, ArtifactSignedInLinkEnsureResponseV1Schema, ArtifactSignedInLinkJoinReadV1Schema, ArtifactSignedInLinkJoinCommitInputV1Schema,
  ArtifactSignedInLinkJoinCommitResultV1Schema, type ArtifactSignedInLinkJoinReadV1 } from '../../artifacts/artifactActionsV1.js';
import { defaultArtifactPublicShareCommentModeV1, getArtifactUseTargetV1, type ArtifactSharingResourceV1 } from '../../artifacts/artifactSharingV1.js';
import type { ArtifactRevisionV1 } from '../../artifacts/artifactRevisionV1.js';
import type { ArtifactHtmlBundleV1 } from '../../artifacts/artifactHtmlV1.js';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, PUBLIC_PAGE_ARTIFACT_KIND_V1, readDesignPreviewFrozenV1, readDesignPreviewPhotoDeliveryV1, resolveArtifactDataKeyPurposeV1 } from '../../artifacts/artifactKindV1.js';
import { sealPublicShareDataKeyV1, openPublicShareDataKeyV1 } from '../../crypto/publicShareEncryptedDataKeyEnvelopeV0.js';
import { decodeBase64, encodeBase64 } from '../../crypto/base64.js';
import { sealEncryptedDataKeyEnvelopeV1 } from '../../crypto/encryptedDataKeyEnvelopeV1.js';
import { sealSessionDataKeyBundleV0 } from '../../crypto/sessionDataKeyBundleWebCrypto.js';
import { isArtifactPublicLinkReviewActionIdV1, type ArtifactPublicLinkReviewActionIdV1,
  type ArtifactPublicLinkOwnerReviewActionIdV1 } from '../../artifacts/artifactActionIdsV1.js';
import { computeContentPublicKeyFingerprint } from '../../machines/identity/contentPublicKeyFingerprint.js';
import { AccountRecipientKeyUnavailableError,
  requireOwnAccountSealRecipientV1, sealAccountRecipientDataKey, type AdmittedAccountSealRecipient } from '../../teams/resourceRecipientKeyPreparationV1.js';
import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { buildStoredContentPublicShareUrlV1, generateStoredContentPublicShareMaterialV1, isStoredContentPublicShareActiveV1,
  ArtifactPublicShareUpdateRequestV1Schema, ArtifactPublicShareUpdateResponseV1Schema,
  StoredContentPublicShareCreateRequestV1Schema, StoredContentPublicShareCreateResponseV1Schema,
  StoredContentPublicSharesListResponseV1Schema, PublicShareReviewOwnerCommentsV1Schema,
  type PublicShareReviewEncryptedEmailV1, type WorkflowPublicShareCopyMutationV1, readPublicReviewDiscussionTitleV1 } from '../../sharing/storedContentPublicShareV1.js';
import { DiscussionTextMessageContentV1Schema } from '../../discussions/content.js';
import type { StrictSessionStoredMessageContentEnvelope } from '../../sessions/messages/sessionStoredMessageContent.js';
import { ArtifactAccessErrorCodeV1Schema, type ArtifactAccessErrorCodeV1 } from '../../artifacts/artifactAccessV1.js';
import { AccountRecipientEnvelopeUnavailableReasonSchema, type AccountRecipientEnvelopeUnavailableReason } from '../../account/encryptionMode.js';
import { deriveMessageReactionEqualityTokenV1 } from '../../expressions/reactionEqualityV1.js';
import type { MessageReactionV1, ReactionFactV1 } from '../../expressions/reactionsV1.js';
import {
  readArtifactPublicCopyKindV1, isArtifactPublicCopyHeaderV1, artifactPublicCopyIdentityV1, artifactPublicCopyUnavailable,
  artifactPublicCopyRefreshInputV1, artifactPublicCopyWriterInputV1, type ArtifactPublicCopyWriteV1,
} from './workflowPublicLinkCopy.js';

export type ArtifactPublicLinkActionIdV1 = 'artifact.public_link.create' | ArtifactPublicLinkReviewActionIdV1 | 'artifact.public_link.list' | 'artifact.public_link.revoke' | 'artifact.public_link.audit';
/** Complete link issued by the keyholding host after approved creation; never an HTTP payload. */
export type ArtifactPublicLinkIssuedV1 = Readonly<{ lookupId: string; secret: string; shareId: string; url: string; audience: 'anonymous' | 'signed_in';
  /** What the link opens; a document when absent. */
  subject?: 'session' }>;
export type ArtifactPublicLinkReadProjectionV1 = 'headers' | 'body';
export type ArtifactPublicLinkKeyholdingResourceV1 = ArtifactSharingResourceV1 & Readonly<{
  encryptionMode: 'plain' | 'e2ee'; dataKey: Uint8Array | null;
  /** Already opened by the keyholding host; never transported or treated as authority. */
  htmlBundle?: ArtifactHtmlBundleV1;
}>;
export type ArtifactPublicLinkRequestV1 = Readonly<{ method: 'GET' | 'POST' | 'PATCH' | 'DELETE'; path: string; body?: unknown; signal?: AbortSignal }>;
/**
 * A link review Discussion's content codec, opened by the keyholding host with the owner's key. `open` returns null
 * for content this host cannot open; `seal` returns the envelope for the Discussion's own mode.
 */
export type ArtifactPublicLinkReviewDiscussionV1 = Readonly<{
  open(content: StrictSessionStoredMessageContentEnvelope): Promise<unknown | null>;
  openReaction?(fact: ReactionFactV1): Promise<MessageReactionV1 | null>;
  seal(value: unknown): Promise<StrictSessionStoredMessageContentEnvelope | null>;
}>;

export type ArtifactPublicLinkHttpFailureV1 = Readonly<{
  code: ArtifactAccessErrorCodeV1 | 'public_share_isolation_unavailable' | 'public_share_request_failed'
    | 'public_share_review_key_required' | 'public_share_invalid_review_key' | 'public_share_review_email_invalid'
    | 'version_mismatch' | DiscussionErrorCodeV1;
  reason?: AccountRecipientEnvelopeUnavailableReason;
}>;

/**
 * The one refusal projection for every host's public-link transport. Only the Artifact access
 * and public-share producers' closed codes cross; any other answer becomes the
 * route family's generic code, so server prose never reaches the person or their Agent.
 */
export function readArtifactPublicLinkHttpFailureV1(input: Readonly<{ path: string; status: number; payload: unknown }>): ArtifactPublicLinkHttpFailureV1 {
  const body = input.payload && typeof input.payload === 'object' && !Array.isArray(input.payload)
    ? input.payload as Readonly<Record<string, unknown>> : {};
  const known = ArtifactAccessErrorCodeV1Schema.safeParse(body.error);
  if (known.success) {
    const reason = AccountRecipientEnvelopeUnavailableReasonSchema.safeParse(body.reason);
    return { code: known.data, ...(known.data === 'recipient_key_unavailable' && reason.success ? { reason: reason.data } : {}) };
  }
  if (body.error === 'public_share_isolation_unavailable' || body.error === 'public_share_review_key_required'
    || body.error === 'public_share_invalid_review_key' || body.error === 'version_mismatch') return { code: body.error };
  if (input.path.includes('/review-comments')) {
    if (body.error === 'public_share_review_email_invalid') return { code: body.error };
    const discussion = DiscussionErrorCodeV1Schema.safeParse(body.error);
    if (discussion.success) return { code: discussion.data };
  }
  if (!input.path.startsWith('/v1/artifact-signed-in-links')) return { code: 'public_share_request_failed' };
  return { code: input.status === 404 || input.status === 405 ? 'artifact_access_unavailable' : 'artifact_access_failed' };
}

const signedInLinkOpenedArtifactSchema = lazyZodSchema(() => z.pick(ArtifactDocumentV1Schema, {
  artifactId: true, ownerAccountId: true, header: true, body: true, revision: true, storageMode: true,
}));
export type ArtifactSignedInLinkOpenedArtifactV1 = z.infer<typeof signedInLinkOpenedArtifactSchema>;
export type ArtifactSignedInLinkOpenedV1 = Readonly<{
  artifact: ArtifactSignedInLinkOpenedArtifactV1;
  source: Readonly<{ authorAccountId: string; artifactId: string }>;
  follow: boolean;
}>;

/** Opening material belongs to the answering host, never to an Action operand or stored source. */
export function createArtifactSignedInLinkJoinActionV1(params: Readonly<{
  request: (request: ArtifactPublicLinkRequestV1) => Promise<unknown>;
  consumeSecret: (lookupId: string) => Promise<string | null>;
  /** The joining Account is the caller: `xWingPublicKey` is its locally held key, which the join envelope seals to. */
  resolveRecipient: (signal?: AbortSignal) => Promise<Readonly<{ accountId: string; mode: 'plain' | 'e2ee'; contentPublicKey: Uint8Array | null;
    homeId?: string | null; xWingPublicKey?: Uint8Array | null }>>;
  randomBytes: (length: number) => Uint8Array;
  openContent: (input: Readonly<{ read: ArtifactSignedInLinkJoinReadV1; dataKey: Uint8Array | null }>) => Promise<ArtifactSignedInLinkOpenedArtifactV1>;
  onOpened?: (opened: ArtifactSignedInLinkOpenedV1) => void | Promise<void>;
}>) {
  return async (args: Readonly<{ input: unknown; signal?: AbortSignal }>) => {
    args.signal?.throwIfAborted();
    const input = ArtifactActionInputSchemasV1['artifact.public_link.join'].parse(args.input);
    const secret = await params.consumeSecret(input.lookupId);
    if (!secret) throw Object.assign(new Error('artifact_encryption_material_unavailable'), { code: 'artifact_encryption_material_unavailable' });
    const path = `/v1/artifact-signed-in-links/${encodeURIComponent(input.lookupId)}/join`;
    const read = ArtifactSignedInLinkJoinReadV1Schema.parse(await params.request({ method: 'GET', path, signal: args.signal }));
    const recipient = await params.resolveRecipient(args.signal);
    if (read.recipientAccountId !== recipient.accountId) throw Object.assign(new Error('recipient_key_unavailable'), { code: 'recipient_key_unavailable' });
    args.signal?.throwIfAborted();
    const dataKey = read.encryptionMode === 'e2ee' ? openPublicShareDataKeyV1({ encryptedDataKey: read.encryptedDataKey!, secret }) : null;
    if (read.encryptionMode === 'e2ee' && !dataKey) throw Object.assign(new Error('artifact_encryption_material_unavailable'), { code: 'artifact_encryption_material_unavailable' });
    const artifact = signedInLinkOpenedArtifactSchema.parse({
      ...await params.openContent({ read, dataKey }), storageMode: read.encryptionMode,
    });
    const source = { authorAccountId: read.authorAccountId, artifactId: read.artifactId };
    if (artifact.artifactId !== source.artifactId || artifact.ownerAccountId !== source.authorAccountId) {
      throw Object.assign(new Error('artifact_content_unavailable'), { code: 'artifact_content_unavailable' });
    }
    if (!getArtifactUseTargetV1(artifact, 'signed_in').publicLinkAllowed) {
      throw Object.assign(new Error('artifact_content_unavailable'), { code: 'artifact_content_unavailable' });
    }
    args.signal?.throwIfAborted();
    let keyEnvelope;
    if (dataKey) {
      if (recipient.mode === 'plain') {
        throw Object.assign(new Error('recipient_key_unavailable'), { code: 'recipient_key_unavailable', reason: 'plain_account' });
      }
      {
        if (!recipient.homeId) throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
        const current = await requireOwnAccountSealRecipientV1({ signedXWingRecipient: read.signedXWingRecipient, homeId: recipient.homeId,
          own: recipient.xWingPublicKey ? { accountId: recipient.accountId, xWingPublicKey: recipient.xWingPublicKey } : null });
        args.signal?.throwIfAborted();
        keyEnvelope = await sealAccountRecipientDataKey({ recipient: current,
          purpose: resolveArtifactDataKeyPurposeV1(artifact.header.kind), dataKey, randomBytes: params.randomBytes });
      }
      if (!keyEnvelope) throw Object.assign(new Error('recipient_key_unavailable'), { code: 'recipient_key_unavailable' });
    }
    args.signal?.throwIfAborted();
    const body = ArtifactSignedInLinkJoinCommitInputV1Schema.parse({ ...(keyEnvelope ? { keyEnvelope } : {}) });
    const committed = ArtifactSignedInLinkJoinCommitResultV1Schema.parse(await params.request({ method: 'POST', path, body, signal: args.signal }));
    if (committed.artifactId !== read.artifactId || committed.ownerAccountId !== read.authorAccountId) {
      throw Object.assign(new Error('artifact_content_unavailable'), { code: 'artifact_content_unavailable' });
    }
    await params.onOpened?.({ artifact, source, follow: true });
    return ArtifactActionOutputSchemasV1['artifact.public_link.join'].parse({ ...source, follow: true });
  };
}

/** The authenticated publication-list transport shared by management and audience admission. */
export async function readArtifactPublicLinksV1(params: Readonly<{
  request: (request: ArtifactPublicLinkRequestV1) => Promise<unknown>;
  signal?: AbortSignal;
}> & (Readonly<{ artifactId: string; audience?: 'anonymous' | 'signed_in'; shareId?: string }>
  | Readonly<{ artifactIds: readonly string[]; audience?: 'anonymous' }>)) {
  params.signal?.throwIfAborted();
  const ids = 'artifactIds' in params ? params.artifactIds : [params.artifactId];
  if (ids.length === 0) return { publicShares: [] };
  const query = new URLSearchParams({ subjectKind: 'artifact' });
  for (const id of ids) query.append('subjectId', id);
  const shareId = 'shareId' in params ? params.shareId : undefined;
  if (shareId !== undefined) query.append('shareId', shareId);
  const path = params.audience === 'signed_in' ? `/v1/artifact-signed-in-links?${new URLSearchParams({ artifactId: params.artifactId })}`
    : `/v1/public-shares?${query}`;
  const result = StoredContentPublicSharesListResponseV1Schema.parse(await params.request({ method: 'GET', path, signal: params.signal }));
  params.signal?.throwIfAborted();
  const requested = new Set(ids);
  if (result.publicShares.some(row => row.subject.kind !== 'artifact' || !requested.has(row.subject.id))) {
    throw Object.assign(new Error('public_share_subject_mismatch'), { code: 'public_share_subject_mismatch' });
  }
  // Older Homes can return the full roster for this Artifact.
  return shareId === undefined ? result : { publicShares: result.publicShares.filter(row => row.id === shareId) };
}

function projectArtifactPublicLinkListFactsV1(resource: Pick<ArtifactPublicLinkKeyholdingResourceV1, 'header'>) {
  const unsplashPhotoDelivery = readDesignPreviewPhotoDeliveryV1(resource.header);
  const frozen = readDesignPreviewFrozenV1(resource.header);
  return {
    ...(unsplashPhotoDelivery === undefined ? {} : { unsplashPhotoDelivery }),
    ...(frozen ? { frozen } : {}),
  };
}

function readHomeDesignPreviewPublishedVersionV1(resource: Pick<ArtifactPublicLinkKeyholdingResourceV1, 'header' | 'revision'>) {
  return resource.header.kind === DESIGN_PREVIEW_ARTIFACT_KIND_V1 && resource.revision
    ? { kind: 'home' as const, revision: resource.revision } : undefined;
}

function requiresReviewKey(error: unknown): boolean {
  return typeof error === 'object' && error !== null && Reflect.get(error, 'code') === 'public_share_review_key_required';
}

type OwnerReviewTarget = Readonly<{ artifactId: string; shareId: string }>;
type OwnerReviewListTarget = OwnerReviewTarget & Readonly<{ beforeSeq?: number; limit?: number; messageSeq?: number; localId?: string }>;
type OwnerReviewReply = OwnerReviewTarget & Readonly<{ comment: ReturnType<(typeof ArtifactActionInputSchemasV1)['artifact.public_link.comments.reply']['parse']>['comment'] }>;
type OwnerReviewModeration = OwnerReviewTarget & Readonly<{ commentId: string; hidden?: boolean }>;

type OwnerReviewContent = Readonly<{
  /** Opens a link's review Discussion for its owner. */
  openReviewDiscussion?: (discussionId: string, signal?: AbortSignal) => Promise<ArtifactPublicLinkReviewDiscussionV1 | null>;
  /** Opens the page's owner-only guest email boxes in their original positions. */
  openOwnerEmails?: (emails: readonly (PublicShareReviewEncryptedEmailV1 | undefined)[],
    signal?: AbortSignal) => Promise<readonly (string | null)[]>;
}>;

/** Shared owner-review content handling over a transport that has admitted the exact publication. */
export function createArtifactPublicLinkOwnerReviewActionsV1(params: OwnerReviewContent & Readonly<{
  read: (input: OwnerReviewListTarget, signal?: AbortSignal) => Promise<ReturnType<typeof PublicShareReviewOwnerCommentsV1Schema.parse>>;
  reply: (input: OwnerReviewReply, signal?: AbortSignal) => Promise<unknown>;
  moderate: (input: OwnerReviewModeration, signal?: AbortSignal) => Promise<unknown>;
}>) {
  const readOwnerReview = async (input: OwnerReviewListTarget, signal?: AbortSignal) => {
    const page = await params.read(input, signal);
    throwIfAborted(signal);
    return page;
  };
  const replyToOwnerReview = async (target: OwnerReviewReply, signal?: AbortSignal) => {
    const { artifactId, shareId, comment } = target;
    if (comment.content.t !== 'plain') return params.reply(target, signal);
    const plaintext = comment.content.v;
    // A reply answers an existing comment. Its envelope shows whether a host without a key may send plaintext.
    const { discussionId, comments } = await readOwnerReview({ artifactId, shareId, limit: 1 }, signal);
    const encrypted = comments.some(row => row.content.t === 'encrypted');
    if (!params.openReviewDiscussion && !encrypted) return params.reply(target, signal);
    const discussion = discussionId ? await params.openReviewDiscussion?.(discussionId, signal) : null;
    const content = await discussion?.seal(plaintext);
    throwIfAborted(signal);
    if (!discussionId || !discussion || !content || encrypted && content.t !== 'encrypted') {
      throw Object.assign(new Error('artifact_encryption_material_unavailable'), { code: 'artifact_encryption_material_unavailable' });
    }
    if (content.t === 'plain') return params.reply(target, signal);
    try {
      return await params.reply({ artifactId, shareId, comment: { ...comment, content } }, signal);
    } catch (error) {
      if (typeof error !== 'object' || error === null || Reflect.get(error, 'code') !== 'discussion_idempotency_conflict') throw error;
      throwIfAborted(signal);
      // A new seal changes the bytes. Recover only the same reply from the owner's exact read.
      const stored = await readOwnerReview({ artifactId, shareId, localId: comment.localId, limit: 1 }, signal)
        .then(async page => {
          const row = page.comments[0];
          if (page.discussionId !== discussionId || page.matchedLocalId !== comment.localId || row?.author !== 'owner'
            || row.replyTo !== comment.replyTo || row.content.t !== 'encrypted') return null;
          const opened = await discussion.open(row.content);
          if (!sameStrictJsonValue(opened, plaintext, { omitUndefinedObjectMembers: true })) return null;
          return { id: row.id, content: row.content, replyTo: row.replyTo, createdAt: row.createdAt, mine: row.mine };
        }).catch(() => null);
      throwIfAborted(signal);
      if (!stored) throw error;
      return { comment: stored };
    }
  };
  return async (args: Readonly<{ actionId: ArtifactPublicLinkOwnerReviewActionIdV1; input: unknown; signal?: AbortSignal }>): Promise<unknown> => {
    const { actionId, signal } = args;
    throwIfAborted(signal);
    if (actionId === 'artifact.public_link.comments.list') {
      const { cloudDestination: _destination, ...target } = ArtifactActionInputSchemasV1[actionId].parse(args.input);
      const page = await readOwnerReview(target, signal);
      const discussion = page.discussionId && page.comments.some(row => row.content.t === 'encrypted')
        ? await params.openReviewDiscussion?.(page.discussionId, signal) ?? null : null;
      const emails = page.comments.map(({ email }) => email?.t === 'plain' ? undefined : email);
      const addresses = emails.some(Boolean) ? await params.openOwnerEmails?.(emails, signal) : undefined;
      const comments = await Promise.all(page.comments.map(async ({ id, seq, replyTo, createdAt, hidden, author, guestActorId, content, email, reactions }, index) => {
        const opened = content.t === 'plain' ? content.v : await discussion?.open(content) ?? null;
        const text = DiscussionTextMessageContentV1Schema.safeParse(opened);
        const address = email?.t === 'plain' ? email.v : addresses?.[index];
        const openedReactions = reactions && (await Promise.all(reactions.map(async fact => {
          if (fact.targetKind !== 'discussion_message' || fact.targetId !== id || fact.encryptedPayload.t !== content.t) return null;
          const reaction = fact.encryptedPayload.t === 'plain' ? fact.encryptedPayload.v : await discussion?.openReaction?.(fact);
          if (!reaction || fact.encryptedPayload.t === 'plain' && deriveMessageReactionEqualityTokenV1(fact, reaction, null) !== fact.equalityToken) return null;
          return { actorId: fact.actorId, equalityToken: fact.equalityToken, reaction, mine: fact.mine, ...(fact.guest ? { guest: fact.guest } : {}) };
        }))).filter(reaction => reaction !== null);
        return { id, ...(seq === undefined ? {} : { seq }), ...(replyTo === undefined ? {} : { replyTo }), createdAt, hidden, author,
          ...(guestActorId ? { guestActorId } : {}),
          content: text.success && text.data.publicReview ? text.data : null, ...(address ? { email: address } : {}),
          ...(openedReactions?.length ? { reactions: openedReactions } : {}) };
      }));
      throwIfAborted(signal);
      return ArtifactActionOutputSchemasV1[actionId].parse({ discussionId: page.discussionId, nextBeforeSeq: page.nextBeforeSeq, comments });
    }
    const { cloudDestination: _destination, ...target } = ArtifactActionInputSchemasV1[actionId].parse(args.input);
    const payload = 'comment' in target ? await replyToOwnerReview(target, signal) : await params.moderate(target, signal);
    throwIfAborted(signal);
    return ArtifactActionOutputSchemasV1[actionId].parse(payload);
  };
}

type ReviewKeyCustody = Readonly<{
  randomBytes: (length: number) => Uint8Array;
  resolveOwnerSealRecipient?: (signal?: AbortSignal) => Promise<AdmittedAccountSealRecipient>;
  /** The opened header of the shared Artifact, when this host holds it; its title names the review Discussion. */
  header?: unknown;
}>;

async function prepareArtifactPublicReviewKeys(secret: string, params: ReviewKeyCustody, signal?: AbortSignal) {
  const dataKey = params.randomBytes(32);
  try {
    let owner: { encryptedDataKey: string; recipientContentPublicKeyFingerprint: string };
    let sealedDiscussionKey: string;
    {
      const recipient = await params.resolveOwnerSealRecipient?.(signal);
      if (!recipient) throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
      signal?.throwIfAborted();
      sealedDiscussionKey = sealPublicShareDataKeyV1({ dataKey, secret, randomBytes: params.randomBytes });
      owner = await sealAccountRecipientDataKey({ recipient, purpose: 'discussion', dataKey, randomBytes: params.randomBytes });
    }
    signal?.throwIfAborted();
    return { sealedDiscussionKey, dataEncryptionKey: owner.encryptedDataKey,
      expectedOwnerContentPublicKeyFingerprint: owner.recipientContentPublicKeyFingerprint,
      titleContent: { t: 'encrypted' as const, c: encodeBase64(await sealSessionDataKeyBundleV0({ v: 1, title: readPublicReviewDiscussionTitleV1(params.header) }, dataKey)) } };
  } finally {
    dataKey.fill(0);
  }
}

/** Retry only the owner's typed refusal, when this host holds the original bearer. */
export async function updateArtifactPublicReviewSettingsV1<T>(
  target: OwnerReviewTarget,
  params: ReviewKeyCustody & Readonly<{
    resolveReviewLinkMaterial?: (link: OwnerReviewTarget, signal?: AbortSignal) =>
      Promise<Pick<ArtifactPublicLinkIssuedV1, 'lookupId' | 'secret'> | null>;
  }>,
  update: (activation?: Readonly<{ lookupId: string; keys: Awaited<ReturnType<typeof prepareArtifactPublicReviewKeys>> }>) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  try {
    return await update();
  } catch (error) {
    if (!requiresReviewKey(error) || !params.resolveOwnerSealRecipient || !params.resolveReviewLinkMaterial) throw error;
    signal?.throwIfAborted();
    const material = await params.resolveReviewLinkMaterial(target, signal);
    if (!material) throw error;
    const keys = await prepareArtifactPublicReviewKeys(material.secret, params, signal);
    signal?.throwIfAborted();
    return await update({ lookupId: material.lookupId, keys });
  }
}

/** One logical owner; host adapters supply authenticated HTTP and already-opened Artifact keys. */
export function createArtifactPublicLinkActionsV1(params: OwnerReviewContent & Readonly<{
  read: (artifactId: string, signal: AbortSignal | undefined,
    projection: ArtifactPublicLinkReadProjectionV1) => Promise<ArtifactPublicLinkKeyholdingResourceV1 | null>;
  readHomeDesignPreviewWorkArtifactId?: (previewArtifactId: string, signal?: AbortSignal) => Promise<string | undefined>;
  writePublicCopy?: (input: ArtifactPublicCopyWriteV1) => Promise<void>;
  commitPublicCopy?: <T>(input: ArtifactPublicCopyWriteV1, publish: (mutation: WorkflowPublicShareCopyMutationV1) => Promise<Readonly<{
    result: T; revision: ArtifactRevisionV1;
  }>>) => Promise<T>;
  request: (request: ArtifactPublicLinkRequestV1) => Promise<unknown>;
  randomBytes: (length: number) => Uint8Array;
  resolveOwnerSealRecipient?: (signal?: AbortSignal) => Promise<AdmittedAccountSealRecipient>;
  /** An answering host may already hold this exact fragment in its current share view. */
  resolveReviewLinkMaterial?: (link: Readonly<{ artifactId: string; shareId: string }>, signal?: AbortSignal) =>
    Promise<Pick<ArtifactPublicLinkIssuedV1, 'lookupId' | 'secret'> | null>;
  /** Remember review material in the keyholding host without claiming delivery. */
  rememberIssuedPublicLink?: (artifactId: string, link: ArtifactPublicLinkIssuedV1) => void;
  onPublicLinkIssued?: (link: ArtifactPublicLinkIssuedV1) => void | Promise<void>;
  requirePrivateDelivery?: boolean;
  shareableServerUrl?: string | null;
}>) {
  const hasReviewRecipient = params.resolveOwnerSealRecipient !== undefined;
  const reviewPath = (shareId: string) => `/v1/public-shares/${encodeURIComponent(shareId)}/review-comments`;
  const review = createArtifactPublicLinkOwnerReviewActionsV1({
    openReviewDiscussion: params.openReviewDiscussion,
    openOwnerEmails: params.openOwnerEmails,
    read: async ({ artifactId, shareId, beforeSeq, limit, messageSeq, localId }, signal) => {
      const query = new URLSearchParams({ artifactId,
        ...(beforeSeq === undefined ? {} : { beforeSeq: String(beforeSeq) }),
        ...(messageSeq === undefined ? {} : { messageSeq: String(messageSeq) }),
        ...(limit === undefined ? {} : { limit: String(limit) }),
        ...(localId === undefined ? {} : { localId }) });
      return PublicShareReviewOwnerCommentsV1Schema.parse(await params.request({ method: 'GET', path: `${reviewPath(shareId)}?${query}`, signal }));
    },
    reply: ({ artifactId, shareId, comment }, signal) => params.request({ method: 'POST', path: reviewPath(shareId), body: { artifactId, comment }, signal }),
    moderate: ({ artifactId, shareId, commentId, hidden }, signal) => params.request({ method: hidden === undefined ? 'DELETE' : 'PATCH',
      path: `${reviewPath(shareId)}/${encodeURIComponent(commentId)}`, body: { artifactId, ...(hidden === undefined ? {} : { hidden }) }, signal }),
  });
  return async (args: Readonly<{ actionId: ArtifactPublicLinkActionIdV1; input: unknown; signal?: AbortSignal }>): Promise<unknown> => {
    args.signal?.throwIfAborted();
    const input = ArtifactActionInputSchemasV1[args.actionId].parse(args.input);
    if ('cloudDestination' in input && input.cloudDestination) {
      throw Object.assign(new Error('cloud_link_destination_unavailable'), { code: 'cloud_link_destination_unavailable' });
    }
    const audience = 'audience' in input ? input.audience ?? 'anonymous' : 'anonymous';
    if ('additionalPreviewArtifactIds' in input && input.additionalPreviewArtifactIds) {
      const artifactIds = [input.artifactId, ...input.additionalPreviewArtifactIds];
      const { publicShares } = await readArtifactPublicLinksV1({ ...params, artifactIds, signal: args.signal });
      const byArtifact = new Map(publicShares.map(share => [share.subject.id, share]));
      const now = Date.now();
      const active: typeof publicShares = [];
      const expired: typeof publicShares = [];
      for (const artifactId of artifactIds) {
        const share = byArtifact.get(artifactId);
        if (share) (isStoredContentPublicShareActiveV1(share, now) ? active : expired).push(share);
      }
      for (const share of [...active, ...expired]) {
        const artifactId = share.subject.id;
        const preview = await params.read(artifactId, args.signal, 'headers');
        args.signal?.throwIfAborted();
        if (!preview || preview.artifactId !== artifactId || preview.access !== 'owner'
          || preview.header.kind !== DESIGN_PREVIEW_ARTIFACT_KIND_V1) continue;
        const publishedVersion = readHomeDesignPreviewPublishedVersionV1(preview);
        const listed = isStoredContentPublicShareActiveV1(share, now)
          ? [share, ...active.filter(row => row.id !== share.id)]
          : [share];
        return { publicShares: listed, ...projectArtifactPublicLinkListFactsV1(preview), ...(publishedVersion ? { publishedVersion } : {}) };
      }
      return { publicShares: [] };
    }
    const projection = args.actionId === 'artifact.public_link.create'
      || (args.actionId === 'artifact.public_link.update' && 'refreshContent' in input)
      ? 'body' : 'headers';
    const resource = await params.read(input.artifactId, args.signal, projection);
    args.signal?.throwIfAborted();
    if (!resource || resource.artifactId !== input.artifactId) throw Object.assign(new Error('artifact_not_found'), { code: 'artifact_not_found' });
    if (resource.access !== 'owner') throw Object.assign(new Error('artifact_access_forbidden'), { code: 'artifact_access_forbidden' });
    const publishedVersion = audience === 'anonymous' ? readHomeDesignPreviewPublishedVersionV1(resource) : undefined;
    // Existing publications must remain revocable even if the current kind no longer admits new links.
    if (args.actionId === 'artifact.public_link.create' && !getArtifactUseTargetV1(resource, audience).publicLinkAllowed) {
      throw Object.assign(new Error('artifact_kind_not_shareable'), { code: 'artifact_kind_not_shareable' });
    }
    if (args.actionId === 'artifact.public_link.create' && params.requirePrivateDelivery && !params.onPublicLinkIssued) {
      throw createActionExecuteFailureError({
        ok: false, errorCode: 'public_link_delivery_unavailable', effectAttempted: false,
        error: 'Create the link in the Happier app or an interactive terminal so it can be shown.',
      });
    }
    const copyKind = audience === 'anonymous' ? readArtifactPublicCopyKindV1(resource) : undefined;
    const requireCopyWriter = () => {
      if (!copyKind) throw Object.assign(new Error('invalid_parameters'), { code: 'invalid_parameters' });
      if (!params.writePublicCopy) throw Object.assign(new Error('action_unavailable'), { code: 'action_unavailable' });
      return params.writePublicCopy;
    };
    const update = args.actionId === 'artifact.public_link.update' ? ArtifactActionInputSchemasV1[args.actionId].parse(input) : undefined;
    const readPublicationCopy = async () => {
      if (!copyKind) throw Object.assign(new Error('invalid_parameters'), { code: 'invalid_parameters' });
      const identity = artifactPublicCopyIdentityV1(resource, copyKind);
      const copy = await params.read(identity.artifactId, args.signal, projection);
      args.signal?.throwIfAborted();
      if (copy && (copy.artifactId !== identity.artifactId || copy.access !== 'owner'
        || !isArtifactPublicCopyHeaderV1(copyKind, copy.header) || copy.encryptionMode !== resource.encryptionMode
        || !copy.revision)) artifactPublicCopyUnavailable();
      return { identity, copy };
    };
    const resolveSharePublication = async (shareId: string, exactShare = false) => {
      const hasShare = async (artifactId: string) => {
        const { publicShares } = await readArtifactPublicLinksV1({ ...params, artifactId, audience, signal: args.signal,
          ...(exactShare ? { shareId } : {}) });
        return publicShares.some(row => row.id === shareId);
      };
      // Retained links can still belong to the source. New anonymous links belong to its frozen copy.
      if (await hasShare(resource.artifactId)) return resource;
      if (copyKind) {
        const { copy } = await readPublicationCopy();
        if (copy && await hasShare(copy.artifactId)) return copy;
      }
      throw Object.assign(new Error('public_share_not_found'), { code: 'public_share_not_found' });
    };
    if (args.actionId === 'artifact.public_link.list') {
      const links = await readArtifactPublicLinksV1({ ...params, artifactId: resource.artifactId, audience, signal: args.signal });
      if (copyKind) {
        const { copy } = await readPublicationCopy();
        if (!copy) return links;
        const { publicShares } = await readArtifactPublicLinksV1({ ...params, artifactId: copy.artifactId, audience, signal: args.signal });
        return { publicShares: [...publicShares, ...links.publicShares] };
      }
      return {
        ...links,
        ...projectArtifactPublicLinkListFactsV1(resource),
        ...(links.publicShares.length > 0 && publishedVersion ? { publishedVersion } : {}),
      };
    }
    if (update) {
      if ('refreshContent' in update) {
        if (!copyKind) throw Object.assign(new Error('invalid_parameters'), { code: 'invalid_parameters' });
        const write = requireCopyWriter();
        const { identity, copy } = await readPublicationCopy();
        if (!copy?.revision) artifactPublicCopyUnavailable();
        const links = await readArtifactPublicLinksV1({ ...params, artifactId: copy.artifactId, audience, signal: args.signal });
        const publicShare = links.publicShares.find(link => link.id === update.shareId);
        if (!publicShare) throw Object.assign(new Error('public_share_not_found'), { code: 'public_share_not_found' });
        const next = artifactPublicCopyRefreshInputV1(resource, copyKind, identity, copy, args.signal);
        if (next) await write(next);
        return { publicShare };
      }
      const { shareId, cloudDestination: _cloudDestination, ...settings } = update;
      const publication = copyKind ? await resolveSharePublication(shareId) : resource;
      const artifactId = publication.artifactId;
      const body = ArtifactPublicShareUpdateRequestV1Schema.parse({ ...settings, artifactId });
      const request = { method: 'PATCH' as const, path: `/v1/public-shares/${encodeURIComponent(shareId)}`, body, signal: args.signal };
      const response = await updateArtifactPublicReviewSettingsV1({ artifactId, shareId }, { ...params, header: publication.header },
        activation => params.request(activation ? { ...request, body: { ...body, activation } } : request), args.signal);
      const result = ArtifactPublicShareUpdateResponseV1Schema.parse(response);
      args.signal?.throwIfAborted();
      if (result.publicShare.id !== shareId || result.publicShare.subject.kind !== 'artifact'
        || result.publicShare.subject.id !== artifactId || result.publicShare.audience !== undefined) {
        throw Object.assign(new Error('public_share_subject_mismatch'), { code: 'public_share_subject_mismatch' });
      }
      return result;
    }
    if (args.actionId !== 'artifact.public_link.update' && isArtifactPublicLinkReviewActionIdV1(args.actionId)) {
      const target = ArtifactActionInputSchemasV1[args.actionId].parse(input);
      const publication = copyKind ? await resolveSharePublication(target.shareId, true) : resource;
      return review({ actionId: args.actionId, input: { ...target, artifactId: publication.artifactId }, signal: args.signal });
    }
    if (args.actionId === 'artifact.public_link.revoke' || args.actionId === 'artifact.public_link.audit') {
      const { shareId } = ArtifactActionInputSchemasV1[args.actionId].parse(input);
      await resolveSharePublication(shareId);
      if (args.actionId === 'artifact.public_link.audit') {
        const result = await params.request({ method: 'GET', path: `/v1/public-shares/${encodeURIComponent(shareId)}/access-log`, signal: args.signal });
        args.signal?.throwIfAborted();
        return ArtifactActionOutputSchemasV1[args.actionId].parse(result);
      }
      await params.request({ method: 'DELETE', path: audience === 'signed_in' ? `/v1/artifact-signed-in-links/${encodeURIComponent(input.artifactId)}`
        : `/v1/public-shares/${encodeURIComponent(shareId)}`, signal: args.signal });
      return { artifactId: input.artifactId, shareId, revoked: true };
    }
    const create = ArtifactActionInputSchemasV1['artifact.public_link.create'].parse(input);
    if (create.designSourceArtifactId !== undefined && resource.header.kind !== DESIGN_PREVIEW_ARTIFACT_KIND_V1) {
      throw Object.assign(new Error('artifact_kind_not_shareable'), { code: 'artifact_kind_not_shareable' });
    }
    let sourceArtifactId = copyKind ? resource.artifactId : create.designSourceArtifactId;
    if (sourceArtifactId === undefined && audience === 'anonymous' && params.readHomeDesignPreviewWorkArtifactId
      && readDesignPreviewFrozenV1(resource.header)?.version !== undefined) {
      sourceArtifactId = await params.readHomeDesignPreviewWorkArtifactId(resource.artifactId, args.signal);
    }
    let publication = resource;
    let pendingCopy: ArtifactPublicCopyWriteV1 | undefined;
    if (copyKind) {
      const write = requireCopyWriter();
      const { identity, copy } = await readPublicationCopy();
      const writeInput = artifactPublicCopyWriterInputV1(resource, copyKind, identity, copy?.revision, args.signal);
      if (copy) pendingCopy = writeInput;
      else await write(writeInput);
      const opened = copy ?? (await readPublicationCopy()).copy;
      if (!opened || (opened.dataKey && resource.dataKey && encodeBase64(opened.dataKey) === encodeBase64(resource.dataKey))) {
        artifactPublicCopyUnavailable();
      }
      publication = opened;
    }
    const targetArtifactId = publication.artifactId;
    if ((publication.encryptionMode === 'e2ee') !== (publication.dataKey !== null)) throw Object.assign(new Error('artifact_encryption_material_unavailable'), { code: 'artifact_encryption_material_unavailable' });
    const material = generateStoredContentPublicShareMaterialV1(params.randomBytes);
    const encryptedDataKey = publication.dataKey === null ? undefined : sealPublicShareDataKeyV1({ dataKey: publication.dataKey, secret: material.secret, randomBytes: params.randomBytes });
    const { commentMode } = create;
    const reviewHeader = copyKind === PUBLIC_PAGE_ARTIFACT_KIND_V1 ? pendingCopy?.header ?? publication.header : resource.header;
    const mayPrepareReview = audience === 'anonymous' && resource.encryptionMode === 'e2ee'
      && hasReviewRecipient;
    const reviewKeys = mayPrepareReview && commentMode !== undefined ? await prepareArtifactPublicReviewKeys(material.secret, { ...params, header: reviewHeader }, args.signal) : undefined;
    args.signal?.throwIfAborted();
    const publish = async (workflowCopyMutation?: WorkflowPublicShareCopyMutationV1) => {
      const body = audience === 'signed_in' ? ArtifactSignedInLinkCreateRequestV1Schema.parse({ artifactId: targetArtifactId,
        lookupId: material.lookupId, ...(encryptedDataKey === undefined ? {} : { encryptedDataKey }),
        ...(create.preserveExisting ? { preserveExisting: true } : {}) })
        : StoredContentPublicShareCreateRequestV1Schema.parse({ subject: { kind: 'artifact', id: targetArtifactId },
        lookupId: material.lookupId, keyDerivation: 'fragment_v1',
        ...(sourceArtifactId === undefined ? {} : { workflowSourceArtifactId: sourceArtifactId }),
        ...(workflowCopyMutation ? { workflowCopyMutation } : {}),
        ...(reviewKeys ? { reviewKeys } : {}),
        ...(mayPrepareReview && commentMode === undefined && defaultArtifactPublicShareCommentModeV1(resource.header?.kind) === 'open'
          ? { useReviewDefaults: true } : {}),
        ...(encryptedDataKey === undefined ? {} : { encryptedDataKey }),
        ...(create.expiresAt === undefined ? {} : { expiresAt: create.expiresAt }),
        ...(create.maxUses === undefined ? {} : { maxUses: create.maxUses }),
        ...(create.isConsentRequired === undefined ? {} : { isConsentRequired: create.isConsentRequired }),
        ...(commentMode === undefined ? {} : { commentMode }),
        ...(create.commentVisibility === undefined ? {} : { commentVisibility: create.commentVisibility }),
        ...(create.networkOff === true ? { networkOff: true } : {}) });
      const request = { method: 'POST' as const,
        path: audience === 'signed_in' ? '/v1/artifact-signed-in-links' : '/v1/public-shares', body, signal: args.signal };
      const response = await params.request(request).catch(async (error: unknown) => {
        // Only a definitive refusal before publication can request review material
        // for an existing enabled link whose settings the caller left unchanged.
        if (!mayPrepareReview || reviewKeys || !requiresReviewKey(error)) throw error;
        args.signal?.throwIfAborted();
        return params.request({ ...request, body: { ...body, reviewKeys: await prepareArtifactPublicReviewKeys(material.secret, { ...params, header: reviewHeader }, args.signal) } });
      });
      return (create.preserveExisting ? ArtifactSignedInLinkEnsureResponseV1Schema : StoredContentPublicShareCreateResponseV1Schema).parse(response);
    };
    let result: Awaited<ReturnType<typeof publish>>;
    if (pendingCopy) {
      if (!params.commitPublicCopy) throw Object.assign(new Error('action_unavailable'), { code: 'action_unavailable' });
      result = await params.commitPublicCopy(pendingCopy, async mutation => {
        const acknowledged = await publish(mutation);
        if (!('workflowCopyRevision' in acknowledged) || !acknowledged.workflowCopyRevision) {
          throw Object.assign(new Error('outcome_unknown'), { code: 'outcome_unknown' });
        }
        return { result: acknowledged, revision: acknowledged.workflowCopyRevision };
      });
    } else result = await publish();
    if (result.publicShare.subject.kind !== 'artifact' || result.publicShare.subject.id !== targetArtifactId || result.publicShare.keyDerivation !== 'fragment_v1') throw Object.assign(new Error('public_share_subject_mismatch'), { code: 'public_share_subject_mismatch' });
    if (create.networkOff === true && result.publicShare.networkOff !== true) throw Object.assign(new Error('outcome_unknown'), { code: 'outcome_unknown' });
    if (audience === 'signed_in' && result.publicShare.audience !== 'signed_in') throw Object.assign(new Error('outcome_unknown'), { code: 'outcome_unknown' });
    // The server retained the current bearer; generated material was never published.
    if ('created' in result && !result.created) return ArtifactActionOutputSchemasV1['artifact.public_link.create'].parse({ publicShare: result.publicShare });
    const deliveryUnavailable = () => createActionExecuteFailureError({
      ok: false, errorCode: 'public_link_delivery_unavailable', effectAttempted: true,
      error: 'The link was created, but its URL could not be shown. Revoke the link from the Artifact’s Share sheet.',
      details: { artifactId: targetArtifactId, shareId: result.publicShare.id, audience },
    });
    let url: string;
    try {
      url = buildStoredContentPublicShareUrlV1({ ...material, origin: result.viewerOrigin,
        ...(audience === 'signed_in' ? { audience, shareableServerUrl: params.shareableServerUrl } : {}) });
      const issued = { ...material, shareId: result.publicShare.id, url, audience };
      params.rememberIssuedPublicLink?.(targetArtifactId, issued);
      await params.onPublicLinkIssued?.(issued);
    } catch {
      // The Home committed. A private presenter can throw an error containing the secret.
      throw deliveryUnavailable();
    }
    args.signal?.throwIfAborted();
    const frozen = audience === 'anonymous' ? readDesignPreviewFrozenV1(resource.header) : undefined;
    return ArtifactActionOutputSchemasV1['artifact.public_link.create'].parse({ publicShare: result.publicShare, ...(publishedVersion ? { publishedVersion } : {}),
      ...(frozen ? { frozen } : {}), ...(params.onPublicLinkIssued ? {} : { url }) });
  };
}
