import { admitArtifactAnonymousPublicationV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import { decodeStoredSessionMessage } from "@/storage/sessionMessageContent";
import { type Fastify } from "../../types";
import { z } from "zod/mini";
import { artifactReviewOwnerPageQuerySchema, pageQueryShape } from '@/app/share/publicShareReviewPageQuery';
import { MessageReactionMutationV1Schema } from '@happier-dev/protocol/expressions/reactionsV1';
import { ArtifactPublicShareUpdateRequestV1Schema, ArtifactPublicShareUpdateResponseV1Schema, PublicShareReviewCommentEditV1Schema, PublicShareReviewCommentInputV1Schema,
    PublicShareReviewOwnerCommentTargetV1Schema, PublicShareReviewOwnerModerationV1Schema, PublicShareReviewOwnerReplyV1Schema,
    PublicShareReviewGuestCommentsV1Schema, PublicShareReviewOwnerCommentsV1Schema, PublicShareReviewCommentResultV1Schema,
    PublicShareReviewMutationResultV1Schema, PublicShareReviewDiscussionHistoryV1Schema, PublicShareReviewReactionMutationResponseV1Schema,
    StoredContentPublicShareCreateRequestV1Schema } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { db } from "@/storage/db";
import { inReadSnapshot, inTx, type Tx } from "@/storage/inTx";
import { createHash } from "node:crypto";
import { writeSessionPublicShare, writeArtifactPublicShare, updateArtifactPublicShare, deleteSessionPublicShare, projectStoredContentPublicShare, projectManagedStoredContentPublicShare, MANAGED_STORED_CONTENT_PUBLIC_SHARE_PROJECTION_SELECT, checkStoredContentPublicShareRateLimit, markLinkedPublicShareSourceChanged } from "@/app/share/storedContentPublicShare";
import { resolveStoredContentPublicShareSubjectOrigin } from "@/app/share/storedContentPublicShareOrigin";
import { assertSessionCapabilityInTx } from "@/app/session/access/sessionAccess";
import { readSessionAccessAuthenticationFromRequest } from "@/app/session/access/sessionAccessAuthentication";
import { createSessionMetadataPrivacyUpgradeRequiredResponse, deriveSessionMetadataOwnerAccountMode, projectSessionMetadataForRecipient, sessionMetadataOwnerAccountCurrentnessSelect, isSessionMetadataPrivacyUpgradeRequiredError } from "@/app/session/metadata/sessionMetadataRecipientProjection";
import { artifactVisibleWhere } from "@/app/artifacts/artifactClassification";
import { decodeArtifactKindV1, PUBLIC_PAGE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { readPublicPageV1 } from '@happier-dev/protocol/artifacts/publicPageV1';
import { openArtifactStoredContentBytes } from "@/app/artifacts/artifactStoredContent";
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from "@/app/encryption/accountEncryptionMode";
import { isPublicSessionShareActive } from "@/app/share/publicSessionSharePublication";
import { logPublicShareAccess, getUserAgent } from "@/app/share/accessLogger";
import { consumePublicShareUse, publicShareMessagesMatchSessionMode } from "./registerPublicShareReadRoutes";
import { tryParseEncryptedDataKeyV0Bytes } from "./encryptedDataKeyValidation";
import {
    buildShareableSessionMessagePublicationWhere, isPublicLinkSessionMessageVisible, isSessionTranscriptShareable,
    projectSessionDiagnosticContentForRecipient, readPublicLinkSessionMessagePage, SESSION_TRANSCRIPT_PUBLICATION_SELECT,
} from "@/app/session/sessionTranscriptPublicationPolicy";
import { parseSessionMessageRole } from "@/app/session/messageRole/resolveSessionMessageRole";
import { hashPublicShareGuestSecret, hasPublicShareGuestContinuationInTx, recordPublicShareGuestContinuationInTx, PUBLIC_SHARE_GUEST_SECRET_HEADER, createPublicShareMessagesAccessToken, validatePublicShareMessagesAccessToken, PUBLIC_SHARE_MESSAGES_ACCESS_TOKEN_HEADER } from "./publicShareMessageAccessGrant";
import { markAccountChanged } from "@/app/changes/markAccountChanged";
import { acquireArtifactPublicationLocksInTx } from "@/app/artifacts/artifactAccessService";
import { readArtifactBlob } from '@/app/artifacts/artifactBlobService';
import { SessionTranscriptSurfaceItemReferenceInputV1Schema, readSessionTranscriptSurfaceItemReferencesV1 } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import { readPublishedSessionSurfaceItemInTx } from '@/app/session/systemRecords/sessionSystemRecordService';
import { isSessionSystemRecordRevisionAtLeastAcknowledged } from '@/app/session/systemRecords/sessionSystemRecordRevision';
import { readGuestArtifactReviewInTx, readGuestReviewCommentsInTx, postGuestReviewCommentInTx, modifyGuestReviewCommentInTx,
    setGuestReviewCommentReactionInTx, projectPublicArtifactReview, readOwnedArtifactReviewShareInTx, readOwnerReviewCommentsInTx,
    modifyOwnerReviewCommentInTx, replyAsReviewOwnerInTx, listOwnedArtifactReviewDiscussionsInTx,
} from '@/app/share/publicArtifactReview';
import type { MessageReactionMutationError } from '@/app/expressions/messageReactions';
import { isMessageReactionMutationError, statusForMessageReactionMutationError } from '../messageReactionHttpResponse';
import { statusForDiscussionFailure } from '@/app/api/routes/discussions/registerDiscussionRoutes';
import { discussionFailure, discussionSuccess, type DiscussionFailureCode } from '@/app/discussions/serviceTypes';
import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';
import { readCommittedHomeSessionInputPicture } from '@/app/session/inputPictures/readCommittedHomeSessionInputPicture';

const subjectId = z.string().check(z.minLength(1));
const subjectQuery = z.union([
    z.object({ subjectKind: z.literal("session"), subjectId }),
    z.object({ subjectKind: z.literal("artifact"), subjectId, shareId: z.optional(subjectId) }),
    z.object({ subjectKind: z.literal("artifact"), subjectId: z.array(subjectId).check(z.minLength(1)) }),
]);
// Admission in front of a route answers with these statuses too, so its other fields stay.
const routeError = z.looseObject({ error: z.optional(z.string()) });
const shareParams = z.object({ shareId: z.string().check(z.minLength(1)) });
type Authentication = ReturnType<typeof readSessionAccessAuthenticationFromRequest>;

const ownedVisibleArtifact = (accountId: string) => ({ accountId, ...artifactVisibleWhere });

async function canManageSubject(tx: Tx, subject: { kind: "session" | "artifact"; id: string }, userId: string, authentication: Authentication) {
    if (subject.kind === "session") {
        const access = await assertSessionCapabilityInTx({ tx, accountId: userId, sessionId: subject.id, capability: "managePublicLink", authentication });
        return access.ok;
    }
    return !!await tx.artifact.findFirst({ where: { id: subject.id, ...ownedVisibleArtifact(userId) }, select: { id: true } });
}

const consentQuery = z.optional(z.enum(['true', 'false']));
export { artifactReviewOwnerPageQuerySchema };
const lookupParams = z.object({ lookupId: z.string().check(z.minLength(1)) });
const commentId = z.string().check(z.minLength(1));
const exactArtifact = { artifactId: z.string().check(z.minLength(1)) };

async function admitFragmentPublicShareInTx(tx: Tx, input: Readonly<{
    hash: Uint8Array<ArrayBuffer>; hostname: string; ip: string; consent?: string; configEnv: NodeJS.ProcessEnv;
}>) {
    const share = await tx.publicSessionShare.findUnique({
        where: { tokenHash: input.hash },
        include: { artifact: { select: { id: true, accountId: true, kind: true, header: true, headerVersion: true,
            dataEncryptionKey: true, account: { select: { encryptionMode: true } } } } },
    });
    const origin = share && resolveStoredContentPublicShareSubjectOrigin(share, input.configEnv);
    if (!share || share.keyDerivation !== 'fragment_v1' || !isPublicSessionShareActive(share)
        || !origin || new URL(origin).hostname !== input.hostname) return { type: 'missing' as const };
    const rate = checkStoredContentPublicShareRateLimit(share.id, input.ip, input.configEnv);
    if (rate !== 'allowed') return { type: rate };
    let artifactDelivery: Readonly<{ mode: 'plain' | 'e2ee'; kind: string | null; header: Uint8Array; headerVersion: number }> | null = null;
    if (share.artifactId) {
        const artifact = share.artifact;
        if (!artifact?.account || artifact.accountId !== share.createdByUserId) return { type: 'missing' as const };
        const mode = resolveEffectiveAccountEncryptionModeFromAccountRow(artifact.account);
        if (mode.status !== 'ready') return { type: 'missing' as const };
        const header = openArtifactStoredContentBytes({ accountId: artifact.accountId, artifactId: artifact.id, dataEncryptionKey: artifact.dataEncryptionKey,
            mode: mode.mode, field: 'header', content: artifact.header });
        if (!header) return { type: 'missing' as const };
        const plain = mode.mode === 'plain' ? decodePlainArtifactStoredContent(header) : undefined;
        const publication = admitArtifactAnonymousPublicationV1(decodeArtifactKindV1(artifact.kind), plain);
        // Deleting the source removes these links in the Artifact deletion transaction.
        if (!publication || (publication.requiresSource && !share.workflowSourceArtifactId)) return { type: 'missing' as const };
        artifactDelivery = { mode: mode.mode, kind: publication.kind, header, headerVersion: artifact.headerVersion };
    }
    return share.isConsentRequired && input.consent !== 'true' ? { type: 'consent' as const } : { type: 'ok' as const, share, artifactDelivery };
}

/** A public link never carries where the owner listed the item. The Home can't open an encrypted header, so that one stays as sealed. */
function publicArtifactHeader(mode: 'plain' | 'e2ee', header: Uint8Array): string {
    const plain = mode === 'plain' ? decodePlainArtifactStoredContent(header) : null;
    if (!plain || typeof plain !== 'object' || !('publishedAs' in plain)) return Buffer.from(header).toString('base64');
    const { publishedAs: _publishedAs, ...publicHeader } = plain;
    return encodePlainArtifactStoredContent(publicHeader);
}

type ReviewRequest = Pick<import('fastify').FastifyRequest, 'headers' | 'hostname' | 'ip'>
    & { params: { lookupId: string }; query: { consent?: string } };

export type ReviewResult<T> = { ok: true; value: T } | { ok: false; error: DiscussionFailureCode | MessageReactionMutationError | 'public_share_review_email_invalid' };

async function withGuestReview<T>(request: ReviewRequest, options: { writable: boolean; includeEmail?: boolean },
    operation: (tx: Tx, access: NonNullable<Awaited<ReturnType<typeof readGuestArtifactReviewInTx>>>) => Promise<ReviewResult<T>>) {
    if (request.headers.authorization || request.headers.cookie) return { type: 'credentials' as const };
    const guestHash = hashPublicShareGuestSecret(request.headers[PUBLIC_SHARE_GUEST_SECRET_HEADER]);
    if (!guestHash) return { type: 'missing' as const };
    const hash = createHash('sha256').update(request.params.lookupId).digest();
    const configEnv = await readRequestHomeEnv(request);
    const run = async (tx: Tx) => {
        const admitted = await admitFragmentPublicShareInTx(tx, { hostname: request.hostname, ip: request.ip, hash, configEnv, consent: request.query.consent });
        if (admitted.type !== 'ok') return admitted;
        const access = await readGuestArtifactReviewInTx(tx, admitted.share, guestHash, options.includeEmail === true);
        if (!access) return { type: 'missing' as const };
        const mode = access.review.commentMode;
        if (mode !== 'open' && (options.writable || mode !== 'view_only')) return { type: 'disabled' as const };
        return { type: 'review' as const, result: await operation(tx, access) };
    };
    return options.writable
        ? await inTx(run, { isolationLevel: 'Serializable' })
        : await inReadSnapshot(run);
}

function sendGuestReview<T>(reply: import('fastify').FastifyReply, result: Awaited<ReturnType<typeof withGuestReview<T>>>) {
    reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer');
    if (result.type === 'review') return sendReviewResult(reply, result.result);
    if (result.type === 'credentials') return reply.code(403).send({ error: 'public_share_credentials_forbidden' });
    if (result.type === 'consent') return reply.code(403).send({ error: 'consent_required', requiresConsent: true });
    if (result.type === 'disabled') return reply.code(403).send({ error: 'public_share_comments_disabled' });
    if (result.type === 'limited') return reply.code(429).send({ error: 'rate_limited' });
    return reply.code(result.type === 'unavailable' ? 503 : 404).send({ error: 'public_share_unavailable' });
}

export function sendReviewResult<T>(reply: import('fastify').FastifyReply, result: ReviewResult<T>) {
    if (result.ok) return reply.send(result.value);
    const status = result.error === 'public_share_review_email_invalid' ? 400
        : isMessageReactionMutationError(result.error) ? statusForMessageReactionMutationError(result.error)
        : statusForDiscussionFailure(result.error);
    return reply.code(status).send({ error: result.error });
}

function registerArtifactReviewRoutes(app: Fastify): void {
    const guestCommentParams = z.object({ lookupId: lookupParams.shape.lookupId, commentId });
    const guestConsent = z.object({ consent: consentQuery });
    const ownerCommentParams = z.object({ shareId: shareParams.shape.shareId, commentId });
    app.get('/v1/public-shares/:lookupId/comments', { schema: {
        params: lookupParams, querystring: z.object({ consent: consentQuery, ...pageQueryShape }),
        response: { 200: PublicShareReviewGuestCommentsV1Schema },
    } }, async (request, reply) => sendGuestReview(reply,
        await withGuestReview(request, { writable: false, includeEmail: true },
            async (tx, access) => discussionSuccess(await readGuestReviewCommentsInTx(tx, access, request.query)))));
    app.post('/v1/public-shares/:lookupId/comments', { schema: {
        params: lookupParams, querystring: guestConsent, body: PublicShareReviewCommentInputV1Schema,
        response: { 200: PublicShareReviewCommentResultV1Schema },
    } }, async (request, reply) => sendGuestReview(reply, await withGuestReview(request,
        { writable: true, includeEmail: request.body.email !== undefined },
        (tx, access) => postGuestReviewCommentInTx(tx, access, request.body))));
    app.patch('/v1/public-shares/:lookupId/comments/:commentId', { schema: {
        params: guestCommentParams, querystring: guestConsent, body: PublicShareReviewCommentEditV1Schema,
        response: { 200: PublicShareReviewMutationResultV1Schema },
    } }, async (request, reply) => sendGuestReview(reply,
        await withGuestReview(request, { writable: true }, (tx, access) =>
            modifyGuestReviewCommentInTx(tx, access, request.params.commentId, request.body.content))));
    app.delete('/v1/public-shares/:lookupId/comments/:commentId', { schema: {
        params: guestCommentParams, querystring: guestConsent,
        response: { 200: PublicShareReviewMutationResultV1Schema },
    } }, async (request, reply) => sendGuestReview(reply,
        await withGuestReview(request, { writable: true }, (tx, access) => modifyGuestReviewCommentInTx(tx, access, request.params.commentId))));
    app.put('/v1/public-shares/:lookupId/comments/:messageId/reactions', { schema: {
        params: z.object({ lookupId: lookupParams.shape.lookupId, messageId: commentId }),
        querystring: guestConsent,
        body: MessageReactionMutationV1Schema,
        response: { 200: PublicShareReviewReactionMutationResponseV1Schema },
    } }, async (request, reply) => sendGuestReview(reply,
        await withGuestReview(request, { writable: true }, (tx, access) =>
            setGuestReviewCommentReactionInTx(tx, access, request.params.messageId, request.body))));

    app.get('/v1/artifacts/:artifactId/public-review-discussions', { preHandler: app.authenticate, schema: {
        params: z.object(exactArtifact), querystring: z.object({ after: z.optional(commentId), limit: pageQueryShape.limit }),
        response: { 200: PublicShareReviewDiscussionHistoryV1Schema, 404: routeError },
    } }, async (request, reply) => {
        const result = await inReadSnapshot(tx => listOwnedArtifactReviewDiscussionsInTx(tx, {
            ...request.params, ...request.query, accountId: request.userId,
        }));
        return result ? reply.header('Cache-Control', 'no-store').send(result)
            : reply.code(404).send({ error: 'discussion_not_found' });
    });

    app.get('/v1/public-shares/:shareId/review-comments', { preHandler: app.authenticate, schema: {
        params: shareParams, querystring: z.safeExtend(artifactReviewOwnerPageQuerySchema, exactArtifact),
        response: { 200: PublicShareReviewOwnerCommentsV1Schema, 403: routeError },
    } }, async (request, reply) => {
        const result = await inReadSnapshot(async tx => {
            const share = await readOwnedArtifactReviewShareInTx(tx, { ...request.params, ...request.query, accountId: request.userId });
            return share ? await readOwnerReviewCommentsInTx(tx, share, request.query) : null;
        });
        return result ? reply.header('Cache-Control', 'no-store').send(result)
            : reply.code(403).send({ error: 'artifact_access_forbidden' });
    });
    app.post('/v1/public-shares/:shareId/review-comments', { preHandler: app.authenticate, schema: {
        params: shareParams, body: PublicShareReviewOwnerReplyV1Schema,
        response: { 200: PublicShareReviewCommentResultV1Schema },
    } }, async (request, reply) => {
        const result = await inTx(async tx => {
            const share = await readOwnedArtifactReviewShareInTx(tx, { ...request.params, ...request.body, accountId: request.userId });
            return share ? await replyAsReviewOwnerInTx(tx, share, request.body.comment) : discussionFailure('discussion_not_found');
        }, { isolationLevel: 'Serializable' });
        return sendReviewResult(reply, result);
    });
    app.patch('/v1/public-shares/:shareId/review-comments/:commentId', { preHandler: app.authenticate, schema: {
        params: ownerCommentParams, body: PublicShareReviewOwnerModerationV1Schema,
        response: { 200: PublicShareReviewMutationResultV1Schema },
    } }, async (request, reply) => {
        const result = await inTx(async tx => {
            const share = await readOwnedArtifactReviewShareInTx(tx, { ...request.params, ...request.body, accountId: request.userId });
            return share ? await modifyOwnerReviewCommentInTx(tx, share, request.params.commentId, request.body.hidden) : discussionFailure('discussion_not_found');
        }, { isolationLevel: 'Serializable' });
        return sendReviewResult(reply, result);
    });
    app.delete('/v1/public-shares/:shareId/review-comments/:commentId', { preHandler: app.authenticate, schema: {
        params: ownerCommentParams, body: PublicShareReviewOwnerCommentTargetV1Schema,
        response: { 200: PublicShareReviewMutationResultV1Schema },
    } }, async (request, reply) => {
        const result = await inTx(async tx => {
            const share = await readOwnedArtifactReviewShareInTx(tx, { ...request.params, ...request.body, accountId: request.userId });
            return share ? await modifyOwnerReviewCommentInTx(tx, share, request.params.commentId) : discussionFailure('discussion_not_found');
        }, { isolationLevel: 'Serializable' });
        return sendReviewResult(reply, result);
    });
}

type PublicSessionMessageRequest = ReviewRequest & { params: { messageId: string } };

async function admitPublicSessionMessageInTx(tx: Tx, request: PublicSessionMessageRequest, configEnv: NodeJS.ProcessEnv) {
    const hash = createHash('sha256').update(request.params.lookupId, 'utf8').digest();
    const admitted = await admitFragmentPublicShareInTx(tx, {
        hash, configEnv, hostname: request.hostname, ip: request.ip, consent: request.query.consent,
    });
    if (admitted.type !== 'ok') return admitted;
    const { share } = admitted;
    const header = request.headers[PUBLIC_SHARE_MESSAGES_ACCESS_TOKEN_HEADER];
    if (!share.sessionId || share.artifactId || !validatePublicShareMessagesAccessToken({
        token: typeof header === 'string' ? header : undefined, publicShareId: share.id, sessionId: share.sessionId, tokenHashHex: hash.toString('hex'),
    })) return { type: 'missing' as const };
    const session = await tx.session.findUnique({
        where: { id: share.sessionId }, select: withSessionContentSelect({ encryptionMode: true, ...SESSION_TRANSCRIPT_PUBLICATION_SELECT }),
    }).then(decodeSessionStoredContent);
    if (!session || !isSessionTranscriptShareable(session) || (session.encryptionMode !== 'plain' && session.encryptionMode !== 'e2ee')) return { type: 'missing' as const };
    if (session.encryptionMode === 'e2ee' ? tryParseEncryptedDataKeyV0Bytes(share.encryptedDataKey).type === 'error' : share.encryptedDataKey !== null) return { type: 'missing' as const };
    const message = await tx.sessionMessage.findFirst({ where: buildShareableSessionMessagePublicationWhere({
        where: { sessionId: share.sessionId, id: request.params.messageId, sidechainId: null }, publication: session,
    }), select: { contentBytes: true, id: true, content: true, surfaceItemReference: true,
        localId: true, authorAccountId: true, messageRole: true, inputAdmissionReceipt: true,
    } }).then(row => decodeStoredSessionMessage(row));
    if (!message || !isPublicLinkSessionMessageVisible(message) || !publicShareMessagesMatchSessionMode([message], session.encryptionMode)) return { type: 'missing' as const };
    return { type: 'ok' as const, sessionId: share.sessionId, networkOff: share.networkOff, accountId: session.accountId,
        encryptionMode: session.encryptionMode === 'e2ee' ? 'e2ee' as const : 'plain' as const, message };
}

function sendPublicSessionMessageError(reply: import('fastify').FastifyReply, type: 'consent' | 'limited' | 'unavailable' | 'missing') {
    if (type === 'consent') return reply.code(403).send({ error: 'consent_required', requiresConsent: true });
    return reply.code(type === 'limited' ? 429 : type === 'unavailable' ? 503 : 404).send({ error: 'public_share_unavailable' });
}

export function registerStoredContentPublicShareRoutes(app: Fastify): void {
    registerArtifactReviewRoutes(app);
    app.get('/v1/public-shares/:lookupId/visual/:messageId', { schema: {
        params: z.strictObject({ lookupId: z.string().check(z.minLength(1)), messageId: z.string().check(z.minLength(1)) }),
        querystring: z.strictObject({ consent: z.optional(z.enum(['true', 'false'])), referenceIndex: z.optional(z.coerce.number().check(z.int(), z.nonnegative())) }),
    } }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer');
        if (request.headers.authorization || request.headers.cookie) return reply.code(403).send({ error: 'public_share_credentials_forbidden' });
        const configEnv = await readRequestHomeEnv(request);
        const result = await inReadSnapshot(async tx => {
            const admitted = await admitPublicSessionMessageInTx(tx, request, configEnv);
            if (admitted.type !== 'ok') return admitted;
            const { message, accountId, sessionId, encryptionMode, networkOff } = admitted;
            const reference = readSessionTranscriptSurfaceItemReferencesV1(message.surfaceItemReference)?.[request.query.referenceIndex ?? 0];
            if (!reference) return { type: 'missing' as const };
            const record = await readPublishedSessionSurfaceItemInTx(tx, { accountId, sessionId, itemId: reference.itemId, encryptionMode });
            if (!record || !isSessionSystemRecordRevisionAtLeastAcknowledged(record.revision, reference.itemRevision)) return { type: 'missing' as const };
            return { type: 'ok' as const, value: { messageId: message.id, encryptionMode, networkOff, reference, record } };
        });
        return result.type === 'ok' ? reply.send(result.value) : sendPublicSessionMessageError(reply, result.type);
    });
    app.get('/v1/public-shares/:lookupId/pictures/:messageId/:uploadId', { schema: {
        params: z.strictObject({ ...lookupParams.shape, messageId: subjectId, uploadId: subjectId }),
        querystring: z.strictObject({ consent: consentQuery }),
    } }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer');
        if (request.headers.authorization || request.headers.cookie) return reply.code(403).send({ error: 'public_share_credentials_forbidden' });
        const configEnv = await readRequestHomeEnv(request);
        const admitted = await inReadSnapshot(tx => admitPublicSessionMessageInTx(tx, request, configEnv));
        if (admitted.type !== 'ok') return sendPublicSessionMessageError(reply, admitted.type);
        if (admitted.encryptionMode !== 'plain') return sendPublicSessionMessageError(reply, 'missing');
        const picture = await readCommittedHomeSessionInputPicture({ sessionId: admitted.sessionId,
            uploadId: request.params.uploadId, row: admitted.message });
        if (!picture) return sendPublicSessionMessageError(reply, 'missing');
        return reply.header('X-Content-Type-Options', 'nosniff').type(picture.mimeType).send(picture.bytes);
    });
    app.post("/v1/public-shares", { preHandler: app.authenticate,
        config: { apiTokenSessionAction: 'session.public_link.create',
            restrictedCredentialBinding: { scope: 'session', session: 'body.subject.id', allowSessionRuntime: false } },
        schema: { body: StoredContentPublicShareCreateRequestV1Schema } }, async (request, reply) => {
        const { subject, ...material } = request.body;
        if (subject.kind === 'session' && (material.workflowCopyMutation || material.workflowSourceArtifactId)) return reply.code(400).send({ error: 'invalid_parameters' });
        if (subject.kind === "session" && (material.commentMode !== undefined || material.commentVisibility !== undefined || material.reviewKeys !== undefined || material.useReviewDefaults !== undefined))
            return reply.code(400).send({ error: "public_share_review_requires_artifact" });
        const configEnv = await readRequestHomeEnv(request);
        const input = { ...material, encryptedDataKey: material.encryptedDataKey ?? undefined, userId: request.userId, authentication: readSessionAccessAuthenticationFromRequest(request), configEnv };
        const result = subject.kind === "session"
            ? await writeSessionPublicShare({ ...input, sessionId: subject.id })
            : await writeArtifactPublicShare({ ...input, artifactId: subject.id });
        if (result.type === "forbidden") return reply.code(403).send({ error: "public_share_forbidden" });
        if (result.type === "privacy-error") return reply.code(409).send(createSessionMetadataPrivacyUpgradeRequiredResponse());
        if (result.type === "publication-error") return reply.code(409).send({ error: result.error, code: result.code });
        if (result.type === 'workflow-copy-error') return reply.code(result.error === 'version_mismatch' ? 409 : 400).send({ error: result.error });
        if (result.type === "external-sharing-error") return reply.code(result.error === "session_access_authentication_unavailable" ? 503 : 403).send({ error: result.error });
        if (result.type === "error") return reply.code(result.error === "public_share_isolation_unavailable" ? 503 : 400).send({
            error: result.error,
            ...("missingPrerequisites" in result ? { missingPrerequisites: result.missingPrerequisites } : {}),
        });
        return reply.send({ publicShare: projectManagedStoredContentPublicShare(result.publicShare),
            viewerOrigin: resolveStoredContentPublicShareSubjectOrigin(result.publicShare, configEnv)!,
            ...('workflowCopyRevision' in result ? { workflowCopyRevision: result.workflowCopyRevision } : {}) });
    });
    app.patch("/v1/public-shares/:shareId", { preHandler: app.authenticate, schema: {
        params: shareParams, body: ArtifactPublicShareUpdateRequestV1Schema,
        response: { 200: ArtifactPublicShareUpdateResponseV1Schema,
            400: routeError,
            403: routeError,
            409: routeError },
    } }, async (request, reply) => {
        const updated = await updateArtifactPublicShare({ ...request.body, shareId: request.params.shareId, userId: request.userId,
            authentication: readSessionAccessAuthenticationFromRequest(request) });
        if (updated.type === 'forbidden') return reply.code(403).send({ error: "artifact_access_forbidden" });
        if (updated.type === 'review-key-required') return reply.code(409).send({ error: 'public_share_review_key_required' });
        if (updated.type === 'invalid-review-key') return reply.code(400).send({ error: 'public_share_invalid_review_key' });
        return reply.send(ArtifactPublicShareUpdateResponseV1Schema.parse({ publicShare: projectManagedStoredContentPublicShare(updated.share) }));
    });
    app.get("/v1/public-shares", { preHandler: app.authenticate, schema: { querystring: subjectQuery } }, async (request, reply) => {
        const { subjectKind, subjectId } = request.query;
        const result = await inReadSnapshot(async tx => {
            if (Array.isArray(subjectId)) return tx.publicSessionShare.findMany({
                where: { artifactId: { in: subjectId }, artifact: ownedVisibleArtifact(request.userId) },
                select: MANAGED_STORED_CONTENT_PUBLIC_SHARE_PROJECTION_SELECT,
            });
            const subject = { kind: subjectKind, id: subjectId };
            if (!await canManageSubject(tx, subject, request.userId, readSessionAccessAuthenticationFromRequest(request))) return null;
            return tx.publicSessionShare.findMany({
                where: "shareId" in request.query ? { artifactId: subject.id, id: request.query.shareId }
                    : subject.kind === "session" ? { sessionId: subject.id } : { artifactId: subject.id },
                select: MANAGED_STORED_CONTENT_PUBLIC_SHARE_PROJECTION_SELECT,
            });
        });
        return result === null ? reply.code(403).send({ error: "public_share_forbidden" }) : reply.send({ publicShares: result.map(projectManagedStoredContentPublicShare) });
    });
    app.get("/v1/public-shares/:shareId/access-log", { preHandler: app.authenticate, schema: { params: shareParams } }, async (request, reply) => {
        const result = await inReadSnapshot(async tx => {
            const share = await tx.publicSessionShare.findUnique({
                where: { id: request.params.shareId },
                select: { id: true, sessionId: true, artifactId: true },
            });
            if (!share) return { type: "missing" as const };
            if (request.externalActionArtifactPublicShare && !share.artifactId) return { type: "forbidden" as const };
            const subject = share.artifactId
                ? { kind: "artifact" as const, id: share.artifactId }
                : { kind: "session" as const, id: share.sessionId! };
            if (!await canManageSubject(tx, subject, request.userId, readSessionAccessAuthenticationFromRequest(request))) return { type: "forbidden" as const };
            const logs = await tx.publicShareAccessLog.findMany({
                where: { publicShareId: share.id },
                orderBy: { accessedAt: "desc" },
                take: 50,
                select: { id: true, accessedAt: true, ipAddress: true, userAgent: true },
            });
            return { type: "ok" as const, accessLog: logs.map(log => ({ id: log.id, accessedAt: log.accessedAt.getTime(), ipAddress: log.ipAddress, userAgent: log.userAgent })) };
        });
        if (result.type !== "ok") return reply.code(result.type === "missing" ? 404 : 403).send({ error: "public_share_unavailable" });
        return reply.send({ accessLog: result.accessLog });
    });
    app.delete("/v1/public-shares/:shareId", { preHandler: app.authenticate, schema: { params: shareParams } }, async (request, reply) => {
        const share = await db.publicSessionShare.findUnique({
            where: { id: request.params.shareId },
            select: { id: true, sessionId: true, artifactId: true },
        });
        if (!share) return reply.code(404).send({ error: "public_share_unavailable" });
        const authentication = readSessionAccessAuthenticationFromRequest(request);
        if (share.sessionId) {
            if (request.externalActionArtifactPublicShare) return reply.code(403).send({ error: "public_share_unavailable" });
            const result = await deleteSessionPublicShare({ userId: request.userId, sessionId: share.sessionId, authentication });
            return result.type === "ok" ? reply.send({ success: true }) : reply.code(result.type === "forbidden" ? 403 : 404).send({ error: "public_share_unavailable" });
        }
        const removed = await inTx(async tx => {
            if (!share.artifactId) return false;
            await acquireArtifactPublicationLocksInTx(tx, share.artifactId, [request.userId]);
            if (!await canManageSubject(tx, { kind: "artifact", id: share.artifactId }, request.userId, authentication)) return false;
            const where = { id: share.id, artifactId: share.artifactId, cloudDesignSourceHasContentKey: null };
            const previous = await tx.publicSessionShare.findUnique({ where, select: { workflowSourceArtifactId: true, expiresAt: true } });
            const result = await tx.publicSessionShare.deleteMany({ where });
            if (result.count !== 1) return false;
            await markAccountChanged(tx, { accountId: request.userId, kind: "artifact", entityId: share.artifactId });
            await markLinkedPublicShareSourceChanged(tx, request.userId, previous, null);
            return true;
        }, { isolationLevel: "ReadCommitted" });
        return removed ? reply.send({ success: true }) : reply.code(403).send({ error: "public_share_forbidden" });
    });
    app.get("/v1/public-shares/:lookupId/content", { schema: { params: z.object({ lookupId: z.string().check(z.minLength(1)) }), querystring: z.object({
        consent: consentQuery, ...pageQueryShape,
    }) } }, async (request, reply) => {
        // Public content never treats application credentials as public capabilities.
        if (request.headers.authorization || request.headers.cookie) return reply.code(403).send({ error: "public_share_credentials_forbidden" });
        const hash = createHash("sha256").update(request.params.lookupId, "utf8").digest();
        const configEnv = await readRequestHomeEnv(request);
        const grantHeader = request.headers[PUBLIC_SHARE_MESSAGES_ACCESS_TOKEN_HEADER];
        const isPagedReadOnly = request.query.beforeSeq !== undefined || grantHeader !== undefined;
        const loadPublicShareContent = async (tx: Tx) => {
            const admitted = await admitFragmentPublicShareInTx(tx, { hostname: request.hostname, ip: request.ip, hash, configEnv, consent: request.query.consent });
            if (admitted.type !== 'ok') return admitted;
            const { share } = admitted;
            let encryptionMode: "plain" | "e2ee";
            let content;
            let review;
            let messagesAccessToken: string | null = null;
            let pageGrant = false;
            let guestSecretHash: string | null = null;
            let artifactBlob: { actorAccountId: string; artifactId: string; blobId: string } | null = null;
            if (share.artifactId && !share.sessionId) {
                if (isPagedReadOnly) return { type: "missing" as const };
                const guestHeader = request.headers[PUBLIC_SHARE_GUEST_SECRET_HEADER];
                guestSecretHash = hashPublicShareGuestSecret(guestHeader);
                if (guestHeader !== undefined && guestSecretHash === null) return { type: 'missing' as const };
                const artifact = await tx.artifact.findFirst({
                    where: { id: share.artifactId, accountId: share.createdByUserId, ...artifactVisibleWhere },
                    select: {
                        id: true,
                        body: true,
                        bodyVersion: true,
                        dataEncryptionKey: true,
                        currentBlobId: true,
                    },
                });
                if (!artifact || !admitted.artifactDelivery) return { type: "missing" as const };
                const delivery = admitted.artifactDelivery;
                encryptionMode = delivery.mode;
                const body = openArtifactStoredContentBytes({ accountId: share.createdByUserId, artifactId: artifact.id, dataEncryptionKey: artifact.dataEncryptionKey,
                    mode: encryptionMode, field: 'body', content: artifact.body });
                if (!body) return { type: "missing" as const };
                if (encryptionMode === 'plain' && delivery.kind === PUBLIC_PAGE_ARTIFACT_KIND_V1) {
                    const page = decodePlainArtifactStoredContent(body);
                    if (!page || typeof page !== 'object' || !('body' in page)
                        || !readPublicPageV1(decodePlainArtifactStoredContent(delivery.header), page.body)) {
                        return { type: 'missing' as const };
                    }
                }
                if (guestSecretHash) review = await projectPublicArtifactReview(tx, share, encryptionMode, true);
                content = { kind: "artifact" as const, header: publicArtifactHeader(delivery.mode, delivery.header), body: Buffer.from(body).toString("base64"), headerVersion: delivery.headerVersion, bodyVersion: artifact.bodyVersion };
                if (artifact.currentBlobId && delivery.kind !== PUBLIC_PAGE_ARTIFACT_KIND_V1) artifactBlob = { actorAccountId: share.createdByUserId, artifactId: artifact.id, blobId: artifact.currentBlobId };
            } else if (share.sessionId && !share.artifactId) {
                const session = await tx.session.findUnique({ where: { id: share.sessionId }, select: withSessionContentSelect({
                    id: true, encryptionMode: true, runtimeMachineTarget: true, metadata: true, metadataVersion: true,
                    metadataLayoutVersion: true, ownerMetadata: true, agentState: true, agentStateVersion: true,
                    account: { select: sessionMetadataOwnerAccountCurrentnessSelect },
                    ...SESSION_TRANSCRIPT_PUBLICATION_SELECT,
                }) }).then(decodeSessionStoredContent);
                if (!session || !isSessionTranscriptShareable(session) || (session.encryptionMode !== "plain" && session.encryptionMode !== "e2ee")) return { type: "missing" as const };
                encryptionMode = session.encryptionMode;
                let metadata;
                try { metadata = projectSessionMetadataForRecipient({ session, recipient: { type: "shared", accountId: null, ownerAccountMode: session.metadataLayoutVersion === 1 ? deriveSessionMetadataOwnerAccountMode(session.account) : undefined } }); }
                catch (error) { if (isSessionMetadataPrivacyUpgradeRequiredError(error)) return { type: "privacy-error" as const }; throw error; }
                if (isPagedReadOnly) {
                    pageGrant = validatePublicShareMessagesAccessToken({ token: typeof grantHeader === "string" ? grantHeader : undefined, publicShareId: share.id, sessionId: share.sessionId, tokenHashHex: hash.toString("hex") });
                    if (!pageGrant) return { type: "missing" as const };
                }
                messagesAccessToken = createPublicShareMessagesAccessToken({ publicShareId: share.id, sessionId: share.sessionId, tokenHashHex: hash.toString("hex") });
                const { messages: rows, hasMore } = await readPublicLinkSessionMessagePage({
                    sessionId: share.sessionId,
                    publication: session,
                    limit: request.query.limit,
                    beforeSeq: request.query.beforeSeq,
                    readRows: query => tx.sessionMessage.findMany({
                        ...query,
                        select: {
                            id: true,
                            seq: true,
                            localId: true,
                            content: true,
                            contentBytes: true,
                            surfaceItemReference: true,
                            messageRole: true,
                            createdAt: true,
                            updatedAt: true,
                        },
                    }),
                });
                if (!publicShareMessagesMatchSessionMode(rows, encryptionMode)) return { type: "missing" as const };
                const messages = rows.map(row => {
                    const reference = SessionTranscriptSurfaceItemReferenceInputV1Schema.safeParse(row.surfaceItemReference);
                    return { id: row.id, seq: row.seq, localId: row.localId, content: projectSessionDiagnosticContentForRecipient(row.content, false),
                        ...(reference.success ? { surfaceItemReference: reference.data } : {}),
                        ...(parseSessionMessageRole(row.messageRole) ? { messageRole: parseSessionMessageRole(row.messageRole)! } : {}), createdAt: row.createdAt.getTime(), updatedAt: row.updatedAt.getTime() };
                });
                // Public transcript readers consume this closed wire projection, not
                // the Session-list display or owner-only metadata projection.
                content = { kind: "session" as const, metadata: metadata.metadata,
                    metadataVersion: metadata.metadataVersion, metadataLayoutVersion: metadata.metadataLayoutVersion,
                    agentState: metadata.agentState, agentStateVersion: metadata.agentStateVersion,
                    messages, hasMore, nextBeforeSeq: hasMore ? messages.at(-1)!.seq : null };
            } else return { type: "missing" as const };
            if (encryptionMode === "e2ee" ? tryParseEncryptedDataKeyV0Bytes(share.encryptedDataKey).type === "error" : share.encryptedDataKey !== null) return { type: "missing" as const };
            const guestContinuation = guestSecretHash !== null && await hasPublicShareGuestContinuationInTx(tx, share.id, guestSecretHash);
            if (!pageGrant) {
                if (!guestContinuation) {
                    if (!await consumePublicShareUse(tx, share, hash)) return { type: "missing" as const };
                    if (guestSecretHash) await recordPublicShareGuestContinuationInTx(tx, share.id, guestSecretHash);
                }
                await logPublicShareAccess(share.id, null, share.isConsentRequired ? request.ip : undefined,
                    share.isConsentRequired ? getUserAgent(request.headers) : undefined, tx);
            }
            return { type: "ok" as const, artifactBlob, value: { subject: projectStoredContentPublicShare(share).subject, encryptionMode, encryptedDataKey: share.encryptedDataKey ? Buffer.from(share.encryptedDataKey).toString("base64") : null, keyDerivation: "fragment_v1" as const, isConsentRequired: share.isConsentRequired, networkOff: share.networkOff, messagesAccessToken, ...(review ? { review } : {}), content } };
        };
        const result = isPagedReadOnly
            ? await inReadSnapshot(loadPublicShareContent)
            : await inTx(loadPublicShareContent, { /* Public share token/key, subject access and disclosed content must stay coherent. */ isolationLevel: "Serializable" });
        reply.header("Cache-Control", "no-store").header("Referrer-Policy", "no-referrer");
        if (result.type === "consent") return reply.code(403).send({ error: "consent_required", requiresConsent: true });
        if (result.type === "privacy-error") return reply.code(409).send(createSessionMetadataPrivacyUpgradeRequiredResponse());
        if (result.type !== "ok") return reply.code(result.type === "limited" ? 429 : result.type === "unavailable" ? 503 : 404).send({ error: "public_share_unavailable" });
        if (result.artifactBlob && result.value.content.kind === 'artifact') {
            try {
                const blob = await readArtifactBlob(result.artifactBlob);
                if (!blob.ok) return reply.code(503).send({ error: 'public_share_unavailable' });
                return reply.send({ ...result.value, content: { ...result.value.content, blob: blob.value } });
            } catch { return reply.code(503).send({ error: 'public_share_unavailable' }); }
        }
        return reply.send(result.value);
    });
}
