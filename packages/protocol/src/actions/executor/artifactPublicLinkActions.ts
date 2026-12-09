import { pqcWriterActivationEnabled } from '../../crypto/pqcWriterActivation.js';
import { DiscussionErrorCodeV1Schema, type DiscussionErrorCodeV1 } from '../../discussions/errors.js';
import { ArtifactActionInputSchemasV1, ArtifactActionOutputSchemasV1, ArtifactDocumentV1Schema,
  ArtifactSignedInLinkCreateRequestV1Schema, ArtifactSignedInLinkEnsureResponseV1Schema, ArtifactSignedInLinkJoinReadV1Schema, ArtifactSignedInLinkJoinCommitInputV1Schema,
  ArtifactSignedInLinkJoinCommitResultV1Schema, type ArtifactSignedInLinkJoinReadV1 } from '../../artifacts/artifactActionsV1.js';
import { defaultArtifactPublicShareCommentModeV1, getArtifactUseTargetV1, type ArtifactSharingResourceV1 } from '../../artifacts/artifactSharingV1.js';
import type { ArtifactHtmlBundleV1 } from '../../artifacts/artifactHtmlV1.js';
import { sealPublicShareDataKeyV1, openPublicShareDataKeyV1 } from '../../crypto/publicShareEncryptedDataKeyEnvelopeV0.js';
import { decodeBase64, encodeBase64 } from '../../crypto/base64.js';
import { sealEncryptedDataKeyEnvelopeV1 } from '../../crypto/encryptedDataKeyEnvelopeV1.js';
import { sealSessionDataKeyBundleV0 } from '../../crypto/sessionDataKeyBundleWebCrypto.js';
import type { ArtifactPublicLinkReviewActionIdV1 } from '../../artifacts/artifactActionIdsV1.js';
import { computeContentPublicKeyFingerprint } from '../../machines/identity/contentPublicKeyFingerprint.js';
import { AccountRecipientKeyUnavailableError, prepareResourceRecipientKeyEnvelopesV1,
  requireOwnAccountSealRecipientV1, sealAccountRecipientDataKey, type AdmittedAccountSealRecipient } from '../../teams/resourceRecipientKeyPreparationV1.js';
import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { buildStoredContentPublicShareUrlV1, generateStoredContentPublicShareMaterialV1,
  ArtifactPublicShareUpdateRequestV1Schema, ArtifactPublicShareUpdateResponseV1Schema,
  StoredContentPublicShareCreateRequestV1Schema, StoredContentPublicShareCreateResponseV1Schema,
  StoredContentPublicSharesListResponseV1Schema, PublicShareReviewOwnerCommentsV1Schema } from '../../sharing/storedContentPublicShareV1.js';
import { DiscussionTextMessageContentV1Schema } from '../../discussions/content.js';
import type { StrictSessionStoredMessageContentEnvelope } from '../../sessions/messages/sessionStoredMessageContent.js';
import { ArtifactAccessErrorCodeV1Schema, type ArtifactAccessErrorCodeV1 } from '../../artifacts/artifactAccessV1.js';
import { AccountRecipientEnvelopeUnavailableReasonSchema, type AccountRecipientEnvelopeUnavailableReason } from '../../account/encryptionMode.js';

export type ArtifactPublicLinkActionIdV1 = 'artifact.public_link.create' | ArtifactPublicLinkReviewActionIdV1 | 'artifact.public_link.list' | 'artifact.public_link.revoke' | 'artifact.public_link.audit';
/** Complete link issued by the keyholding host after approved creation; never an HTTP payload. */
export type ArtifactPublicLinkIssuedV1 = Readonly<{ lookupId: string; secret: string; shareId: string; url: string; audience: 'anonymous' | 'signed_in' }>;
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
  seal(value: unknown): Promise<StrictSessionStoredMessageContentEnvelope | null>;
}>;

export type ArtifactPublicLinkHttpFailureV1 = Readonly<{
  code: ArtifactAccessErrorCodeV1 | 'public_share_isolation_unavailable' | 'public_share_request_failed'
    | 'public_share_review_key_required' | 'public_share_invalid_review_key' | 'public_share_review_email_invalid'
    | DiscussionErrorCodeV1;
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
    || body.error === 'public_share_invalid_review_key') return { code: body.error };
  if (input.path.includes('/review-comments')) {
    if (body.error === 'public_share_review_email_invalid') return { code: body.error };
    const discussion = DiscussionErrorCodeV1Schema.safeParse(body.error);
    if (discussion.success) return { code: discussion.data };
  }
  if (!input.path.startsWith('/v1/artifact-signed-in-links')) return { code: 'public_share_request_failed' };
  return { code: input.status === 404 || input.status === 405 ? 'artifact_access_unavailable' : 'artifact_access_failed' };
}

const signedInLinkOpenedArtifactSchema = lazyZodSchema(() => z.pick(ArtifactDocumentV1Schema, {
  artifactId: true, ownerAccountId: true, header: true, body: true, revision: true,
}));
export type ArtifactSignedInLinkOpenedArtifactV1 = z.infer<typeof signedInLinkOpenedArtifactSchema>;
export type ArtifactSignedInLinkOpenedV1 = Readonly<{
  artifact: ArtifactSignedInLinkOpenedArtifactV1;
  documentInfo?: ArtifactSignedInLinkJoinReadV1['documentInfo'];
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
  onOpened: (opened: ArtifactSignedInLinkOpenedV1) => void | Promise<void>;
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
    const artifact = signedInLinkOpenedArtifactSchema.parse(await params.openContent({ read, dataKey }));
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
      if (pqcWriterActivationEnabled) {
        if (!recipient.homeId) throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
        const current = await requireOwnAccountSealRecipientV1({ signedXWingRecipient: read.signedXWingRecipient, homeId: recipient.homeId,
          own: recipient.xWingPublicKey ? { accountId: recipient.accountId, xWingPublicKey: recipient.xWingPublicKey } : null });
        args.signal?.throwIfAborted();
        keyEnvelope = await sealAccountRecipientDataKey({ recipient: current,
          purpose: 'artifact', dataKey, randomBytes: params.randomBytes });
      } else {
        if (read.recipientContentKey.status === 'unavailable') throw Object.assign(new Error('recipient_key_unavailable'), { code: 'recipient_key_unavailable', reason: read.recipientContentKey.reason });
        if (!recipient.contentPublicKey || encodeBase64(recipient.contentPublicKey) !== read.recipientContentKey.contentPublicKey)
          throw Object.assign(new Error('recipient_key_unavailable'), { code: 'recipient_key_unavailable' });
        keyEnvelope = prepareResourceRecipientKeyEnvelopesV1({ purpose: 'artifact', dataKey, randomBytes: params.randomBytes, recipients: [{
          recipientAccountId: read.recipientAccountId, contentKey: read.recipientContentKey,
          contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(decodeBase64(read.recipientContentKey.contentPublicKey)),
          encryptedDataKey: null, recipientContentPublicKeyFingerprint: null,
        }] })[0];
      }
      if (!keyEnvelope) throw Object.assign(new Error('recipient_key_unavailable'), { code: 'recipient_key_unavailable' });
    }
    args.signal?.throwIfAborted();
    const body = ArtifactSignedInLinkJoinCommitInputV1Schema.parse({ ...(keyEnvelope ? { keyEnvelope } : {}) });
    const committed = ArtifactSignedInLinkJoinCommitResultV1Schema.parse(await params.request({ method: 'POST', path, body, signal: args.signal }));
    if (committed.artifactId !== read.artifactId || committed.ownerAccountId !== read.authorAccountId) {
      throw Object.assign(new Error('artifact_content_unavailable'), { code: 'artifact_content_unavailable' });
    }
    await params.onOpened({ artifact, ...(read.documentInfo ? { documentInfo: read.documentInfo } : {}), source, follow: true });
    return ArtifactActionOutputSchemasV1['artifact.public_link.join'].parse({ ...source, follow: true });
  };
}

/** The authenticated publication-list transport shared by management and audience admission. */
export async function readArtifactPublicLinksV1(params: Readonly<{
  artifactId: string;
  audience?: 'anonymous' | 'signed_in';
  request: (request: ArtifactPublicLinkRequestV1) => Promise<unknown>;
  signal?: AbortSignal;
}>) {
  params.signal?.throwIfAborted();
  const path = params.audience === 'signed_in' ? `/v1/artifact-signed-in-links?${new URLSearchParams({ artifactId: params.artifactId })}`
    : `/v1/public-shares?${new URLSearchParams({ subjectKind: 'artifact', subjectId: params.artifactId })}`;
  const result = StoredContentPublicSharesListResponseV1Schema.parse(await params.request({ method: 'GET', path, signal: params.signal }));
  params.signal?.throwIfAborted();
  if (result.publicShares.some(row => row.subject.kind !== 'artifact' || row.subject.id !== params.artifactId)) {
    throw Object.assign(new Error('public_share_subject_mismatch'), { code: 'public_share_subject_mismatch' });
  }
  return result;
}

function requiresReviewKey(error: unknown): boolean {
  return typeof error === 'object' && error !== null && Reflect.get(error, 'code') === 'public_share_review_key_required';
}

/** One logical owner; host adapters supply authenticated HTTP and already-opened Artifact keys. */
export function createArtifactPublicLinkActionsV1(params: Readonly<{
  read: (artifactId: string, signal?: AbortSignal) => Promise<ArtifactPublicLinkKeyholdingResourceV1 | null>;
  request: (request: ArtifactPublicLinkRequestV1) => Promise<unknown>;
  randomBytes: (length: number) => Uint8Array;
  resolveOwnerContentPublicKey?: (signal?: AbortSignal) => Promise<Uint8Array | null>;
  resolveOwnerSealRecipient?: (signal?: AbortSignal) => Promise<AdmittedAccountSealRecipient>;
  /** An answering host may already hold this exact fragment in its current share view. */
  resolveReviewLinkMaterial?: (link: Readonly<{ artifactId: string; shareId: string }>, signal?: AbortSignal) =>
    Promise<Pick<ArtifactPublicLinkIssuedV1, 'lookupId' | 'secret'> | null>;
  onPublicLinkIssued?: (link: ArtifactPublicLinkIssuedV1) => void | Promise<void>;
  shareableServerUrl?: string | null;
  /** Opens a link's review Discussion for its owner; hosts without Discussion keys leave encrypted content unreadable. */
  openReviewDiscussion?: (discussionId: string, signal?: AbortSignal) => Promise<ArtifactPublicLinkReviewDiscussionV1 | null>;
  /** Opens a guest's owner-only email box with the owner's content key; null when it cannot. */
  openOwnerBox?: (box: string, signal?: AbortSignal) => Promise<string | null>;
}>) {
  const hasReviewRecipient = pqcWriterActivationEnabled ? params.resolveOwnerSealRecipient !== undefined
    : params.resolveOwnerContentPublicKey !== undefined;
  const prepareReviewKeys = async (secret: string, signal?: AbortSignal) => {
    const dataKey = params.randomBytes(32);
    try {
      let owner: { encryptedDataKey: string; recipientContentPublicKeyFingerprint: string };
      let sealedDiscussionKey: string;
      if (pqcWriterActivationEnabled) {
        const recipient = await params.resolveOwnerSealRecipient?.(signal);
        if (!recipient) throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
        signal?.throwIfAborted();
        sealedDiscussionKey = sealPublicShareDataKeyV1({ dataKey, secret, randomBytes: params.randomBytes });
        owner = await sealAccountRecipientDataKey({ recipient, purpose: 'discussion', dataKey, randomBytes: params.randomBytes });
      } else {
        const recipientPublicKey = await params.resolveOwnerContentPublicKey?.(signal);
        if (!recipientPublicKey) throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
        sealedDiscussionKey = sealPublicShareDataKeyV1({ dataKey, secret, randomBytes: params.randomBytes });
        owner = {
          encryptedDataKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'discussion', suite: 'legacy', dataKey,
            recipientPublicKey, randomBytes: params.randomBytes })),
          recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(recipientPublicKey),
        };
      }
      signal?.throwIfAborted();
      return { sealedDiscussionKey, dataEncryptionKey: owner.encryptedDataKey,
        expectedOwnerContentPublicKeyFingerprint: owner.recipientContentPublicKeyFingerprint,
        titleContent: { t: 'encrypted' as const, c: encodeBase64(await sealSessionDataKeyBundleV0({ v: 1, title: 'Link review' }, dataKey)) } };
    } finally {
      dataKey.fill(0);
    }
  };
  const reviewPath = (shareId: string) => `/v1/public-shares/${encodeURIComponent(shareId)}/review-comments`;
  const readOwnerReview = async (input: Readonly<{ artifactId: string; shareId: string; beforeSeq?: number; limit?: number }>, signal?: AbortSignal) => {
    const query = new URLSearchParams({ artifactId: input.artifactId,
      ...(input.beforeSeq === undefined ? {} : { beforeSeq: String(input.beforeSeq) }),
      ...(input.limit === undefined ? {} : { limit: String(input.limit) }) });
    const page = PublicShareReviewOwnerCommentsV1Schema.parse(await params.request({ method: 'GET', path: `${reviewPath(input.shareId)}?${query}`, signal }));
    signal?.throwIfAborted();
    return page;
  };
  return async (args: Readonly<{ actionId: ArtifactPublicLinkActionIdV1; input: unknown; signal?: AbortSignal }>): Promise<unknown> => {
    args.signal?.throwIfAborted();
    const input = ArtifactActionInputSchemasV1[args.actionId].parse(args.input);
    const audience = 'audience' in input ? input.audience ?? 'anonymous' : 'anonymous';
    const resource = await params.read(input.artifactId, args.signal);
    args.signal?.throwIfAborted();
    if (!resource || resource.artifactId !== input.artifactId) throw Object.assign(new Error('artifact_not_found'), { code: 'artifact_not_found' });
    if (resource.access !== 'owner') throw Object.assign(new Error('artifact_access_forbidden'), { code: 'artifact_access_forbidden' });
    // Existing publications must remain revocable even if the current kind no longer admits new links.
    if (args.actionId === 'artifact.public_link.create' && !getArtifactUseTargetV1(resource, audience).publicLinkAllowed) {
      throw Object.assign(new Error('artifact_kind_not_shareable'), { code: 'artifact_kind_not_shareable' });
    }
    if (args.actionId === 'artifact.public_link.list') {
      return readArtifactPublicLinksV1({ ...params, artifactId: input.artifactId, audience, signal: args.signal });
    }
    if (args.actionId === 'artifact.public_link.update') {
      const { shareId, ...settings } = ArtifactActionInputSchemasV1[args.actionId].parse(input);
      const body = ArtifactPublicShareUpdateRequestV1Schema.parse(settings);
      const request = { method: 'PATCH' as const, path: `/v1/public-shares/${encodeURIComponent(shareId)}`, body, signal: args.signal };
      const response = await params.request(request).catch(async (error: unknown) => {
        if (!requiresReviewKey(error) || !hasReviewRecipient || !params.resolveReviewLinkMaterial) throw error;
        args.signal?.throwIfAborted();
        const material = await params.resolveReviewLinkMaterial({ artifactId: settings.artifactId, shareId }, args.signal);
        if (!material) throw error;
        const keys = await prepareReviewKeys(material.secret, args.signal);
        args.signal?.throwIfAborted();
        return params.request({ ...request, body: { ...body, activation: { lookupId: material.lookupId, keys } } });
      });
      const result = ArtifactPublicShareUpdateResponseV1Schema.parse(response);
      args.signal?.throwIfAborted();
      if (result.publicShare.id !== shareId || result.publicShare.subject.kind !== 'artifact'
        || result.publicShare.subject.id !== input.artifactId || result.publicShare.audience !== undefined) {
        throw Object.assign(new Error('public_share_subject_mismatch'), { code: 'public_share_subject_mismatch' });
      }
      return result;
    }
    if (args.actionId === 'artifact.public_link.comments.list') {
      const page = await readOwnerReview(ArtifactActionInputSchemasV1[args.actionId].parse(input), args.signal);
      const discussion = page.discussionId && page.comments.some(row => row.content.t === 'encrypted')
        ? await params.openReviewDiscussion?.(page.discussionId, args.signal) ?? null : null;
      const comments = await Promise.all(page.comments.map(async ({ id, replyTo, createdAt, hidden, author, content, email }) => {
        const opened = content.t === 'plain' ? content.v : await discussion?.open(content) ?? null;
        const text = DiscussionTextMessageContentV1Schema.safeParse(opened);
        const address = email?.t === 'plain' ? email.v : email ? await params.openOwnerBox?.(email.c, args.signal) ?? null : null;
        return { id, ...(replyTo === undefined ? {} : { replyTo }), createdAt, hidden, author,
          content: text.success && text.data.publicReview ? text.data : null, ...(address ? { email: address } : {}) };
      }));
      args.signal?.throwIfAborted();
      return ArtifactActionOutputSchemasV1[args.actionId].parse({ discussionId: page.discussionId, nextBeforeSeq: page.nextBeforeSeq, comments });
    }
    if (args.actionId === 'artifact.public_link.comments.set_hidden' || args.actionId === 'artifact.public_link.comments.delete'
      || args.actionId === 'artifact.public_link.comments.reply') {
      const comment = ArtifactActionInputSchemasV1[args.actionId].parse(input);
      const { shareId, ...body } = comment;
      const path = reviewPath(shareId);
      // A plain reply is sealed for the link's Discussion by the host that holds its key.
      if ('comment' in body && body.comment.content.t === 'plain' && params.openReviewDiscussion) {
        const { discussionId } = await readOwnerReview({ artifactId: body.artifactId, shareId, limit: 1 }, args.signal);
        const discussion = discussionId ? await params.openReviewDiscussion(discussionId, args.signal) : null;
        const content = await discussion?.seal(body.comment.content.v);
        args.signal?.throwIfAborted();
        if (!content) throw Object.assign(new Error('artifact_encryption_material_unavailable'), { code: 'artifact_encryption_material_unavailable' });
        if (content.t === 'encrypted') body.comment = { ...body.comment, content };
      }
      const payload = 'commentId' in body
        ? await params.request({ method: 'hidden' in body ? 'PATCH' : 'DELETE',
          path: `${path}/${encodeURIComponent(body.commentId)}`,
          body: { artifactId: body.artifactId, ...('hidden' in body ? { hidden: body.hidden } : {}) }, signal: args.signal })
        : await params.request({ method: 'POST', path, body, signal: args.signal });
      args.signal?.throwIfAborted();
      return ArtifactActionOutputSchemasV1[args.actionId].parse(payload);
    }
    if (args.actionId === 'artifact.public_link.revoke' || args.actionId === 'artifact.public_link.audit') {
      const revoke = ArtifactActionInputSchemasV1[args.actionId].parse(input);
      const owned = await readArtifactPublicLinksV1({ ...params, artifactId: input.artifactId, audience, signal: args.signal });
      if (!owned.publicShares.some(row => row.id === revoke.shareId && row.subject.kind === 'artifact' && row.subject.id === input.artifactId)) throw Object.assign(new Error('public_share_not_found'), { code: 'public_share_not_found' });
      if (args.actionId === 'artifact.public_link.audit') {
        const result = await params.request({ method: 'GET', path: `/v1/public-shares/${encodeURIComponent(revoke.shareId)}/access-log`, signal: args.signal });
        args.signal?.throwIfAborted();
        return ArtifactActionOutputSchemasV1[args.actionId].parse(result);
      }
      await params.request({ method: 'DELETE', path: audience === 'signed_in' ? `/v1/artifact-signed-in-links/${encodeURIComponent(input.artifactId)}`
        : `/v1/public-shares/${encodeURIComponent(revoke.shareId)}`, signal: args.signal });
      return { artifactId: input.artifactId, shareId: revoke.shareId, revoked: true };
    }
    const create = ArtifactActionInputSchemasV1['artifact.public_link.create'].parse(input);
    if ((resource.encryptionMode === 'e2ee') !== (resource.dataKey !== null)) throw Object.assign(new Error('artifact_encryption_material_unavailable'), { code: 'artifact_encryption_material_unavailable' });
    const material = generateStoredContentPublicShareMaterialV1(params.randomBytes);
    const encryptedDataKey = resource.dataKey === null ? undefined : sealPublicShareDataKeyV1({ dataKey: resource.dataKey, secret: material.secret, randomBytes: params.randomBytes });
    const { commentMode } = create;
    const mayPrepareReview = audience === 'anonymous' && resource.encryptionMode === 'e2ee' && commentMode !== 'off'
      && hasReviewRecipient;
    const reviewKeys = mayPrepareReview && commentMode !== undefined ? await prepareReviewKeys(material.secret, args.signal) : undefined;
    args.signal?.throwIfAborted();
    const body = audience === 'signed_in' ? ArtifactSignedInLinkCreateRequestV1Schema.parse({ artifactId: create.artifactId,
      lookupId: material.lookupId, ...(encryptedDataKey === undefined ? {} : { encryptedDataKey }),
      ...(create.preserveExisting ? { preserveExisting: true } : {}) })
      : StoredContentPublicShareCreateRequestV1Schema.parse({ subject: { kind: 'artifact', id: create.artifactId },
      lookupId: material.lookupId, keyDerivation: 'fragment_v1',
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
      return params.request({ ...request, body: { ...body, reviewKeys: await prepareReviewKeys(material.secret, args.signal) } });
    });
    const result = (create.preserveExisting ? ArtifactSignedInLinkEnsureResponseV1Schema : StoredContentPublicShareCreateResponseV1Schema).parse(response);
    if (result.publicShare.subject.kind !== 'artifact' || result.publicShare.subject.id !== create.artifactId || result.publicShare.keyDerivation !== 'fragment_v1') throw Object.assign(new Error('public_share_subject_mismatch'), { code: 'public_share_subject_mismatch' });
    if (create.networkOff === true && result.publicShare.networkOff !== true) throw Object.assign(new Error('outcome_unknown'), { code: 'outcome_unknown' });
    if (audience === 'signed_in' && result.publicShare.audience !== 'signed_in') throw Object.assign(new Error('outcome_unknown'), { code: 'outcome_unknown' });
    // The server retained the current bearer; generated material was never published.
    if ('created' in result && !result.created) return ArtifactActionOutputSchemasV1[args.actionId].parse({ publicShare: result.publicShare });
    const url = buildStoredContentPublicShareUrlV1({ ...material, origin: result.viewerOrigin,
      ...(audience === 'signed_in' ? { audience, shareableServerUrl: params.shareableServerUrl } : {}) });
    try {
      await params.onPublicLinkIssued?.({ ...material, shareId: result.publicShare.id, url, audience });
    } catch {
      // The Home committed; a host custody exception cannot disclose the secret or prove rollback.
      throw Object.assign(new Error('outcome_unknown'), { code: 'outcome_unknown' });
    }
    args.signal?.throwIfAborted();
    return ArtifactActionOutputSchemasV1[args.actionId].parse({ publicShare: result.publicShare,
      ...(params.onPublicLinkIssued ? {} : { url }) });
  };
}
