import { createHash, randomUUID } from 'node:crypto';

import type { Prisma } from '@prisma/client';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { BOX_BUNDLE_MIN_BYTES, BOX_BUNDLE_PUBLIC_KEY_BYTES, isValidBoxBundlePublicKey } from '@happier-dev/protocol/crypto/boxBundle';
import { isXWingBoxEnvelopeV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { DEFAULT_PUBLIC_SHARE_COMMENT_VISIBILITY_V1, PublicShareCommentModeV1Schema, PublicShareCommentVisibilityV1Schema, PublicShareReviewCommentV1Schema, PublicShareReviewEmailV1Schema, readPublicReviewDiscussionTitleV1, type PublicShareReviewCommentInputV1,
    type PublicShareReviewCommentV1, type PublicShareReviewKeyMaterialV1, type PublicShareReviewOpenV1 } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import type { MessageReactionMutationV1 } from '@happier-dev/protocol/expressions/reactionsV1';
import type { StrictSessionStoredMessageContentEnvelope } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';

import { openArtifactStoredContentBytes } from '@/app/artifacts/artifactStoredContent';
import { artifactVisibleWhere } from '@/app/artifacts/artifactClassification';
import { validateInitialDiscussionGrantsInTx } from '@/app/discussions/accessService';
import { markDiscussionReadersChangedInTx } from '@/app/discussions/changes';
import { appendPublicReviewDiscussionMessageInTx, changePublicReviewDiscussionMessageInTx } from '@/app/discussions/mutations';
import { discussionFailure, discussionSuccess } from '@/app/discussions/serviceTypes';
import { initializeDiscussionReadBaselinesInTx } from '@/app/discussions/readState';
import { admitDiscussionStoredContent } from '@/app/discussions/projection';
import {
    mutatePublicShareGuestReactionInTx,
    projectPublicShareGuestReviewReactions,
    projectPublicShareReviewReactions,
    readMessageReactionsForTargetsInTx,
    readPublicShareGuestReactionsForTargetsInTx,
} from '@/app/expressions/messageReactions';
import { readAccountSealRecipientInTx } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from '@/app/encryption/accountEncryptionMode';
import { readPublicShareGuestGrantIdInTx, readPublicShareGuestGrantIdsInTx } from '@/app/api/routes/share/publicShareMessageAccessGrant';
import { tryParseEncryptedDataKeyV0 } from '@/app/api/routes/share/encryptedDataKeyValidation';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import type { Tx } from '@/storage/inTx';

import { ownedArtifactReviewShareWhere } from './ownedArtifactReviewShare';

export const OWNED_ARTIFACT_REVIEW_SHARE_SELECT = {
    id: true,
    artifactId: true,
    createdByUserId: true,
    reviewDiscussionId: true,
    commentMode: true,
    commentVisibility: true,
} as const satisfies Prisma.PublicSessionShareSelect;

export type OwnedArtifactReviewShare = Prisma.PublicSessionShareGetPayload<{
    select: typeof OWNED_ARTIFACT_REVIEW_SHARE_SELECT;
}>;

function exactOwnedArtifactReviewShareWhere(input: Readonly<{
    shareId: string; artifactId: string; accountId: string;
}>): Prisma.PublicSessionShareWhereInput {
    return {
        ...ownedArtifactReviewShareWhere(input.accountId),
        id: input.shareId,
        artifactId: input.artifactId,
    };
}

export async function readOwnedArtifactReviewShareInTx(tx: Tx, input: Readonly<{
    shareId: string; artifactId: string; accountId: string;
}>): Promise<OwnedArtifactReviewShare | null> {
    return await tx.publicSessionShare.findFirst({
        where: exactOwnedArtifactReviewShareWhere(input),
        select: OWNED_ARTIFACT_REVIEW_SHARE_SELECT,
    });
}

/** Full row read reserved for settings/key-material updates that inspect bearer & encryption columns. */
export async function readOwnedArtifactReviewShareForUpdateInTx(tx: Tx, input: Readonly<{
    shareId: string; artifactId: string; accountId: string;
}>) {
    return await tx.publicSessionShare.findFirst({ where: exactOwnedArtifactReviewShareWhere(input) });
}

async function createLinkDiscussionInTx(tx: Tx, input: Readonly<{
    shareId: string; artifactId: string; ownerAccountId: string; mode: 'plain' | 'e2ee'; dataEncryptionKey: Uint8Array<ArrayBuffer>;
    titleContent: StrictSessionStoredMessageContentEnvelope; sealedDiscussionKey?: Uint8Array<ArrayBuffer>;
}>) {
    const discussion = await tx.discussion.create({ data: {
        publicReviewArtifactId: input.artifactId, ownerAccountId: input.ownerAccountId, createdByAccountId: input.ownerAccountId, encryptionMode: input.mode,
        dataEncryptionKey: input.dataEncryptionKey, creationLocalId: randomUUID(),
        creationEqualityEvidenceV1: { kind: 'plainDigest', digest: createHash('sha256').update(input.shareId).digest('hex') },
        titleContent: input.titleContent, lastMessageAt: new Date(),
    }, select: { id: true } });
    await initializeDiscussionReadBaselinesInTx(tx, { discussionId: discussion.id, accountIds: [input.ownerAccountId], lastReadSeq: 0 });
    await tx.publicSessionShare.update({ where: { id: input.shareId }, data: {
        reviewDiscussionId: discussion.id, sealedDiscussionKey: input.sealedDiscussionKey,
    }, select: { id: true } });
    return discussion.id;
}

export async function prepareEncryptedArtifactReviewInTx(tx: Tx, input: Readonly<{
    accountId: string; authentication: SessionAccessAuthentication; keys: PublicShareReviewKeyMaterialV1;
}>) {
    const guestKey = tryParseEncryptedDataKeyV0(input.keys.sealedDiscussionKey);
    const grants = await validateInitialDiscussionGrantsInTx(tx, { actorAccountId: input.accountId,
        authentication: input.authentication, request: input.keys });
    const title = admitDiscussionStoredContent(input.keys.titleContent, 'e2ee', 'title');
    if (guestKey.type !== 'ok' || !grants.ok || grants.value.storageMode !== 'e2ee' || !title.ok) return null;
    return {
        ownerAccountId: input.accountId, mode: 'e2ee' as const, dataEncryptionKey: grants.value.dataEncryptionKey,
        titleContent: title.value, sealedDiscussionKey: guestKey.encryptedDataKey,
    };
}

export async function bindEncryptedArtifactReviewInTx(tx: Tx, shareId: string, artifactId: string, review: NonNullable<
    Awaited<ReturnType<typeof prepareEncryptedArtifactReviewInTx>>>) {
    return await createLinkDiscussionInTx(tx, { shareId, artifactId, ...review });
}

type FullReviewShare = NonNullable<Awaited<ReturnType<typeof readOwnedArtifactReviewShareForUpdateInTx>>>;
type ReviewAccess = Readonly<{
    share: FullReviewShare; mode: 'plain' | 'e2ee'; guestHash: string; guestGrantId: string;
    review: PublicShareReviewOpenV1;
}>;

export function readArtifactPublicReviewSettings(share: Pick<OwnedArtifactReviewShare, 'commentMode' | 'commentVisibility'>) {
    const mode = PublicShareCommentModeV1Schema.safeParse(share.commentMode);
    const visibility = PublicShareCommentVisibilityV1Schema.safeParse(share.commentVisibility);
    return {
        commentMode: mode.success ? mode.data : 'off' as const,
        commentVisibility: visibility.success ? visibility.data : DEFAULT_PUBLIC_SHARE_COMMENT_VISIBILITY_V1,
    };
}

export async function projectPublicArtifactReview(tx: Tx, share: FullReviewShare, mode: 'plain' | 'e2ee',
    includeEmail: boolean): Promise<PublicShareReviewOpenV1 | null> {
    if (share.cloudDesignSourceHasContentKey != null && mode !== 'e2ee') return null;
    const settings = readArtifactPublicReviewSettings(share);
    if (settings.commentMode !== 'off' && mode === 'e2ee' && (!share.reviewDiscussionId || !share.sealedDiscussionKey)) return null;
    let email: PublicShareReviewOpenV1['email'] = { mode: 'hidden' };
    if (includeEmail && settings.commentMode !== 'off' && share.cloudDesignSourceHasContentKey !== false) {
        if (mode === 'plain') {
            email = { mode: 'plain' };
        } else {
            const recipient = await readAccountSealRecipientInTx(tx, share.createdByUserId);
            if (recipient.kind === 'legacy') {
                email = { mode: 'encrypted', publicKey: Buffer.from(recipient.binding.contentPublicKey).toString('base64') };
            } else if (recipient.kind === 'other') {
                email = { mode: 'encrypted-other', publicKey: Buffer.from(recipient.recipient.publicKey).toString('base64') };
            }
        }
    }
    return { ...settings, email,
        sealedDiscussionKey: settings.commentMode !== 'off' && share.sealedDiscussionKey
            ? Buffer.from(share.sealedDiscussionKey).toString('base64') : null };
}

export async function readGuestArtifactReviewInTx(tx: Tx, share: FullReviewShare, guestHash: string,
    includeEmail: boolean): Promise<ReviewAccess | null> {
    if (!share.artifactId || share.sessionId) return null;
    const guestGrantId = await readPublicShareGuestGrantIdInTx(tx, share.id, guestHash);
    if (!guestGrantId) return null;
    const artifact = await tx.artifact.findFirst({ where: { id: share.artifactId, accountId: share.createdByUserId, ...artifactVisibleWhere },
        select: { account: { select: { encryptionMode: true } } } });
    if (!artifact?.account) return null;
    const mode = resolveEffectiveAccountEncryptionModeFromAccountRow(artifact.account);
    if (mode.status !== 'ready') return null;
    const review = await projectPublicArtifactReview(tx, share, mode.mode, includeEmail);
    return review ? { share, mode: mode.mode, guestHash, guestGrantId, review } : null;
}

const reviewMessageSelect = {
    id: true, seq: true, createdAt: true, content: true, replyTargetV1: true,
    publicReviewGuestHash: true,
} as const;

function reviewCommentAuthor(row: Pick<Prisma.DiscussionMessageGetPayload<{ select: typeof reviewMessageSelect }>, 'publicReviewGuestHash'>): 'guest' | 'owner' {
    return row.publicReviewGuestHash === null ? 'owner' : 'guest';
}

function projectReviewComment(row: Prisma.DiscussionMessageGetPayload<{ select: typeof reviewMessageSelect }>, guestHash?: string): PublicShareReviewCommentV1 {
    const reply = row.replyTargetV1 as { kind?: unknown; messageId?: unknown } | null;
    return PublicShareReviewCommentV1Schema.parse({
        id: row.id, content: row.content,
        replyTo: reply?.kind === 'message' ? reply.messageId : undefined,
        mine: guestHash !== undefined && guestHash === row.publicReviewGuestHash, createdAt: row.createdAt.getTime(),
    });
}

const reviewMessageOnly: Prisma.DiscussionMessageWhereInput = { OR: [
    { publicReviewGuestHash: { not: null } }, { publicReviewReplyGuestHash: { not: null } },
] };

function visibleGuestMessages(access: ReviewAccess): Prisma.DiscussionMessageWhereInput {
    return { publicReviewHidden: false,
        ...(access.review.commentVisibility === 'everyone' ? reviewMessageOnly : { OR: [
            { publicReviewGuestHash: access.guestHash },
            { publicReviewReplyGuestHash: access.guestHash },
        ] }),
    };
}

type ReviewPage = Readonly<{ limit: number; beforeSeq?: number }>;
function reviewPageWhere(beforeSeq?: number) {
    return beforeSeq === undefined ? {} : { seq: { lt: beforeSeq } };
}

export async function readGuestReviewCommentsInTx(tx: Tx, access: ReviewAccess, page: ReviewPage) {
    const { share } = access;
    const rows = share.reviewDiscussionId ? await tx.discussionMessage.findMany({
        where: { discussionId: share.reviewDiscussionId, ...visibleGuestMessages(access), ...reviewPageWhere(page.beforeSeq) },
        select: reviewMessageSelect, orderBy: { seq: 'desc' }, take: page.limit + 1,
    }) : [];
    const selected = rows.slice(0, page.limit);
    const matching = selected.flatMap(row => {
        const comment = projectReviewComment(row, access.guestHash);
        return (comment.content.t === 'plain') === (access.mode === 'plain')
            ? [{ comment, guestHash: row.publicReviewGuestHash, author: reviewCommentAuthor(row) }] : [];
    });
    const otherGuestHashes = matching.flatMap(({ comment, guestHash }) => comment.mine ? [] : guestHash ?? []);
    const otherGuestActorIds = otherGuestHashes.length > 0
        ? await readPublicShareGuestGrantIdsInTx(tx, share.id, otherGuestHashes)
        : new Map<string, string>();
    const targetIds = matching.map(({ comment }) => comment.id);
    let accountFactsByTarget: Awaited<ReturnType<typeof readMessageReactionsForTargetsInTx>> = new Map();
    let guestFactsByTarget: Awaited<ReturnType<typeof readPublicShareGuestReactionsForTargetsInTx>> = new Map();
    if (targetIds.length > 0) {
        accountFactsByTarget = await readMessageReactionsForTargetsInTx(tx, 'discussion_message', targetIds);
        guestFactsByTarget = await readPublicShareGuestReactionsForTargetsInTx(tx, targetIds);
    }
    return {
        ...access.review,
        guestActorId: access.guestGrantId,
        comments: matching.map(({ comment, guestHash, author }) => {
            const guestActorId = comment.mine ? access.guestGrantId
                : guestHash === null ? undefined : otherGuestActorIds.get(guestHash);
            return {
                ...comment, author, ...(guestActorId ? { guestActorId } : {}),
                ...projectPublicShareGuestReviewReactions({
                    ownerAccountId: share.createdByUserId,
                    accountFacts: accountFactsByTarget.get(comment.id),
                    guestFacts: guestFactsByTarget.get(comment.id),
                    contentKind: comment.content.t,
                    viewerGuestGrantId: access.guestGrantId,
                }),
            };
        }),
        nextBeforeSeq: rows.length > page.limit ? selected.at(-1)!.seq : null,
    };
}

export async function setGuestReviewCommentReactionInTx(
    tx: Tx,
    access: ReviewAccess,
    messageId: string,
    request: MessageReactionMutationV1,
) {
    const discussionId = access.share.reviewDiscussionId;
    if (!discussionId) return discussionFailure('discussion_not_found');
    const target = await tx.discussionMessage.findFirst({
        where: { id: messageId, discussionId, ...visibleGuestMessages(access) },
        select: { id: true, seq: true },
    });
    if (!target) return discussionFailure('discussion_not_found');
    const edited = await mutatePublicShareGuestReactionInTx(tx, {
        targetId: target.id,
        ownerAccountId: access.share.createdByUserId,
        guestGrantId: access.guestGrantId,
        mode: access.mode,
        request,
    });
    if (edited.ok && edited.changed) {
        await markDiscussionReadersChangedInTx({
            tx,
            discussionId,
            messageSeq: target.seq,
            audienceAccountIds: [access.share.createdByUserId],
        });
    }
    return edited;
}

async function readPlainArtifactReviewTitleInTx(tx: Tx, accountId: string, artifactId: string) {
    const artifact = await tx.artifact.findUnique({ where: { id: artifactId }, select: { header: true, dataEncryptionKey: true } });
    const header = artifact && openArtifactStoredContentBytes({ accountId, artifactId, mode: 'plain', field: 'header',
        dataEncryptionKey: artifact.dataEncryptionKey, content: artifact.header });
    return readPublicReviewDiscussionTitleV1(header && decodePlainArtifactStoredContent(header));
}

export async function postGuestReviewCommentInTx(tx: Tx, access: ReviewAccess, comment: PublicShareReviewCommentInputV1) {
    const { share, mode, guestHash, review } = access;
    const admitted = admitDiscussionStoredContent(comment.content, mode, 'message');
    if (!admitted.ok) return discussionFailure(admitted.error);
    const invalidEmail = { ok: false as const, error: 'public_share_review_email_invalid' as const };
    if (comment.email && review.email.mode !== comment.email.t) return invalidEmail;
    if (comment.email?.t === 'encrypted') {
        const box = Buffer.from(comment.email.c, 'base64');
        if (box.length < BOX_BUNDLE_MIN_BYTES || !isValidBoxBundlePublicKey(box.subarray(0, BOX_BUNDLE_PUBLIC_KEY_BYTES))) return invalidEmail;
    }
    if (comment.email?.t === 'encrypted-other' && !isXWingBoxEnvelopeV1(Buffer.from(comment.email.c, 'base64'))) return invalidEmail;
    if (comment.replyTo && !share.reviewDiscussionId) return discussionFailure('discussion_invalid_reply_target');
    if (!share.artifactId || (!share.reviewDiscussionId && mode !== 'plain')) return discussionFailure('discussion_not_found');
    const discussionId = share.reviewDiscussionId ?? await createLinkDiscussionInTx(tx, {
        shareId: share.id, artifactId: share.artifactId, ownerAccountId: share.createdByUserId, mode: 'plain',
        dataEncryptionKey: new Uint8Array(Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64')),
        titleContent: { t: 'plain', v: { v: 1, title: await readPlainArtifactReviewTitleInTx(tx, share.createdByUserId, share.artifactId) } },
    });
    const reply = comment.replyTo ? await tx.discussionMessage.findFirst({
        where: { id: comment.replyTo, discussionId, ...visibleGuestMessages(access) },
        select: { id: true },
    }) : null;
    if (comment.replyTo && !reply) return discussionFailure('discussion_invalid_reply_target');
    const row = await appendPublicReviewDiscussionMessageInTx(tx, { shareId: share.id, discussionId, guestHash, actorAccountId: null,
        replyGuestHash: null, comment });
    return row.ok ? discussionSuccess({ comment: projectReviewComment(row.value, guestHash) }) : row;
}

export async function modifyGuestReviewCommentInTx(tx: Tx, access: ReviewAccess, id: string, content?: StrictSessionStoredMessageContentEnvelope) {
    const discussionId = access.share.reviewDiscussionId;
    if (!discussionId) return discussionFailure('discussion_not_found');
    if (content) {
        const admitted = admitDiscussionStoredContent(content, access.mode, 'message');
        if (!admitted.ok) return discussionFailure(admitted.error);
    }
    return changePublicReviewDiscussionMessageInTx(tx, {
        discussionId, where: { id, publicReviewGuestHash: access.guestHash, publicReviewHidden: false },
        change: content ? { kind: 'edit', content } : { kind: 'delete' },
    });
}

export async function readOwnerReviewCommentsInTx(tx: Tx, share: OwnedArtifactReviewShare, page: ReviewPage & Readonly<{ messageSeq?: number; localId?: string }>) {
    const { localId } = page;
    if (localId !== undefined) {
        const row = share.reviewDiscussionId ? await tx.discussionMessage.findUnique({
            where: {
                discussionId_localId: { discussionId: share.reviewDiscussionId, localId },
                authorAccountId: share.createdByUserId, publicReviewGuestHash: null, publicReviewReplyGuestHash: { not: null },
            },
            select: { ...reviewMessageSelect, publicReviewHidden: true },
        }) : null;
        return {
            discussionId: share.reviewDiscussionId, nextBeforeSeq: null,
            ...(row ? { matchedLocalId: localId } : {}),
            comments: row ? [{ ...projectReviewComment(row), hidden: row.publicReviewHidden, author: 'owner' as const }] : [],
        };
    }
    const rows = share.reviewDiscussionId ? await tx.discussionMessage.findMany({
        where: { discussionId: share.reviewDiscussionId, ...reviewMessageOnly,
            ...(page.messageSeq === undefined ? reviewPageWhere(page.beforeSeq) : { seq: page.messageSeq }) },
        select: { ...reviewMessageSelect, publicReviewEmail: true, publicReviewHidden: true },
        orderBy: { seq: 'desc' }, take: page.limit + 1,
    }) : [];
    const selected = rows.slice(0, page.limit);
    const guestHashes = selected.flatMap(row => row.publicReviewGuestHash ?? []);
    const guestActorIds = guestHashes.length ? await readPublicShareGuestGrantIdsInTx(tx, share.id, guestHashes) : undefined;
    const targetIds = selected.map(row => row.id);
    let accountFactsByTarget: Awaited<ReturnType<typeof readMessageReactionsForTargetsInTx>> = new Map();
    let guestFactsByTarget: Awaited<ReturnType<typeof readPublicShareGuestReactionsForTargetsInTx>> = new Map();
    if (targetIds.length > 0) {
        accountFactsByTarget = await readMessageReactionsForTargetsInTx(tx, 'discussion_message', targetIds);
        guestFactsByTarget = await readPublicShareGuestReactionsForTargetsInTx(tx, targetIds);
    }
    return {
        comments: selected.map(row => {
            const comment = projectReviewComment(row);
            const email = PublicShareReviewEmailV1Schema.safeParse(row.publicReviewEmail);
            const guestActorId = row.publicReviewGuestHash ? guestActorIds?.get(row.publicReviewGuestHash) : undefined;
            return {
                ...comment,
                ...projectPublicShareReviewReactions({
                    accountFacts: accountFactsByTarget.get(comment.id),
                    guestFacts: guestFactsByTarget.get(comment.id),
                    contentKind: comment.content.t,
                    viewerAccountId: share.createdByUserId,
                }),
                hidden: row.publicReviewHidden,
                author: reviewCommentAuthor(row),
                ...(guestActorId ? { guestActorId } : {}),
                ...(email.success ? { email: email.data } : {}),
            };
        }),
        discussionId: share.reviewDiscussionId,
        nextBeforeSeq: rows.length > page.limit ? selected.at(-1)!.seq : null,
    };
}

export async function modifyOwnerReviewCommentInTx(tx: Tx, share: OwnedArtifactReviewShare, id: string, hidden?: boolean) {
    const discussionId = share.reviewDiscussionId;
    if (!discussionId) return discussionFailure('discussion_not_found');
    return changePublicReviewDiscussionMessageInTx(tx, {
        discussionId, where: { id, ...reviewMessageOnly },
        change: hidden === undefined ? { kind: 'delete' } : { kind: 'visibility', hidden },
    });
}

export async function replyAsReviewOwnerInTx(tx: Tx, share: OwnedArtifactReviewShare, comment: PublicShareReviewCommentInputV1) {
    const discussionId = share.reviewDiscussionId;
    if (!discussionId) return discussionFailure('discussion_not_found');
    if (!comment.replyTo) return discussionFailure('discussion_invalid_reply_target');
    if (comment.email) return { ok: false as const, error: 'public_share_review_email_invalid' as const };
    const discussion = await tx.discussion.findUnique({ where: { id: discussionId }, select: { encryptionMode: true } });
    if (!discussion || discussion.encryptionMode !== 'plain' && discussion.encryptionMode !== 'e2ee') return discussionFailure('discussion_not_found');
    const admitted = admitDiscussionStoredContent(comment.content, discussion.encryptionMode, 'message');
    if (!admitted.ok) return discussionFailure(admitted.error);
    const target = await tx.discussionMessage.findFirst({
        where: { id: comment.replyTo, discussionId, ...reviewMessageOnly },
        select: { publicReviewGuestHash: true, publicReviewReplyGuestHash: true },
    });
    const replyGuestHash = target?.publicReviewGuestHash ?? target?.publicReviewReplyGuestHash;
    if (!replyGuestHash) return discussionFailure('discussion_invalid_reply_target');
    const row = await appendPublicReviewDiscussionMessageInTx(tx, { shareId: share.id, discussionId,
        guestHash: null, actorAccountId: share.createdByUserId, replyGuestHash, comment });
    return row.ok ? discussionSuccess({ comment: projectReviewComment(row.value) }) : row;
}

/** Studio opens these IDs through the ordinary, owner-admitted Discussion reader. */
export async function listOwnedArtifactReviewDiscussionsInTx(tx: Tx, input: Readonly<{
    artifactId: string; accountId: string; after?: string; limit: number;
}>) {
    const artifact = await tx.artifact.findFirst({
        where: { id: input.artifactId, accountId: input.accountId, ...artifactVisibleWhere },
        select: { id: true },
    });
    if (!artifact) return null;
    const rows = await tx.discussion.findMany({
        where: { ownerAccountId: input.accountId, publicReviewArtifactId: artifact.id,
            ...(input.after ? { id: { gt: input.after } } : {}) },
        orderBy: { id: 'asc' }, take: input.limit + 1, select: { id: true },
    });
    const discussions = rows.slice(0, input.limit);
    return { discussions, next: rows.length > input.limit ? discussions.at(-1)!.id : null };
}
