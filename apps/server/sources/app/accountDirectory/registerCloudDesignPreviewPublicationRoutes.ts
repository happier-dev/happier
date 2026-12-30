import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod/mini';
import { ArtifactQuotaExceededV1Schema } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import {
    CLOUD_DESIGN_PREVIEW_PUBLICATIONS_PATH_V1, CloudDesignPreviewPublicationCreateV1Schema, CloudDesignPreviewPublicationReadQueryV1Schema,
    CloudDesignPreviewPublicationsV1Schema, CloudDesignPreviewPublicationUpdateV1Schema, CloudDesignPreviewPublicationV1Schema, PublicShareReviewCommentResultV1Schema,
    PublicShareReviewMutationResultV1Schema, PublicShareReviewOwnerCommentsV1Schema, PublicShareReviewOwnerReplyV1Schema,
    StoredContentPublicShareV1Schema,
} from '@happier-dev/protocol/sharing/storedContentPublicShareV1';

import type { Fastify } from '@/app/api/types';
import { artifactReviewOwnerPageQuerySchema, sendReviewResult, type ReviewResult } from '@/app/api/routes/share/registerStoredContentPublicShareRoutes';
import { resolveApiHotEndpointRateLimit } from '@/app/api/utils/apiRateLimitCatalog';
import { readArtifactPrivateStorageHttpRefusal } from '@/app/artifacts/artifactMutationHttpResponse';
import { discussionFailure } from '@/app/discussions/serviceTypes';
import { createServerFeatureGatePreHandler } from '@/app/features/catalog/serverFeatureGate';
import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';
import { readSessionAccessAuthenticationFromRequest } from '@/app/session/access/sessionAccessAuthentication';
import { getCloudDesignPublication, getCloudDesignPublications, publishCloudDesignPreview, readCloudDesignPublicationInTx, revokeCloudDesignPublication,
    updateCloudDesignPublication } from '@/app/share/cloudDesignPreviewPublication';
import { modifyOwnerReviewCommentInTx, readOwnerReviewCommentsInTx, replyAsReviewOwnerInTx } from '@/app/share/publicArtifactReview';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';

const collectionPath = CLOUD_DESIGN_PREVIEW_PUBLICATIONS_PATH_V1;
const publicationPath = collectionPath + '/:artifactId';
const sharePath = publicationPath + '/:shareId';
const reviewPath = publicationPath + '/review-comments';
const commentPath = reviewPath + '/:commentId';
const exactArtifact = { artifactId: z.string().check(z.minLength(1)) };
const publicationParams = z.strictObject(exactArtifact);
const commentParams = z.strictObject({ ...exactArtifact, commentId: z.string().check(z.minLength(1)) });
const shareAddressQuery = z.strictObject({ shareId: StoredContentPublicShareV1Schema.shape.id });
const shareParams = z.strictObject({ ...exactArtifact, ...shareAddressQuery.shape });
const reviewQuery = z.safeExtend(artifactReviewOwnerPageQuerySchema, shareAddressQuery.shape);
const publicationResponses = { 200: CloudDesignPreviewPublicationV1Schema, 413: ArtifactQuotaExceededV1Schema };

type RequestSignIn = Pick<FastifyRequest, 'userId' | 'authTokenKind' | 'authAuthority' | 'authSignInId'>;

async function withDirectoryPublication(request: RequestSignIn, reply: FastifyReply, run: (reply: FastifyReply) => Promise<unknown>): Promise<void> {
    reply.header('Cache-Control', 'no-store');
    if (request.authTokenKind !== 'account_directory' || request.authAuthority !== 'present_user' || !request.authSignInId) {
        await reply.code(403).send({ error: 'directory_sign_in_required' });
        return;
    }
    try {
        await run(reply);
    } catch (error) {
        const storageRefusal = readArtifactPrivateStorageHttpRefusal(error);
        if (storageRefusal) {
            await reply.code(storageRefusal.statusCode).send(storageRefusal.body);
            return;
        }
        throw error;
    }
}

type PublicationResult = Awaited<ReturnType<typeof getCloudDesignPublication | typeof getCloudDesignPublications | typeof publishCloudDesignPreview | typeof updateCloudDesignPublication>>;

function sendPublicationResult(reply: FastifyReply, result: PublicationResult) {
    if (result.ok) return reply.send(result.value);
    const { ok: _ok, ...body } = result;
    switch (result.error) {
        case 'quota_exceeded': return reply.code(413).send(body);
        case 'not-found':
        case 'public_share_unavailable': return reply.code(404).send({ error: 'public_share_unavailable' });
        case 'conflict':
        case 'version-mismatch':
        case 'artifact_binary_content_requires_explicit_update':
        case 'public_share_review_key_required': return reply.code(409).send({ error: result.error });
        case 'artifact_access_forbidden': return reply.code(403).send({ error: result.error });
        case 'public_share_isolation_unavailable': return reply.code(503).send(body);
        case 'internal': return reply.code(500).send({ error: result.error });
        default: return reply.code(400).send({ error: result.error });
    }
}

async function changeReview<T>(request: RequestSignIn & { params: { artifactId: string }; query: { shareId: string } }, reply: FastifyReply,
    change: (tx: Tx, publication: NonNullable<Awaited<ReturnType<typeof readCloudDesignPublicationInTx>>>)
        => Promise<ReviewResult<T>>) {
    return await withDirectoryPublication(request, reply, async reply => {
        const result = await inTx(async tx => {
            const publication = await readCloudDesignPublicationInTx(tx, { userId: request.userId, ...request.params, shareId: request.query.shareId });
            return publication ? await change(tx, publication) : discussionFailure('discussion_not_found');
        }, { isolationLevel: 'Serializable' });
        return sendReviewResult(reply, result);
    });
}

export function registerCloudDesignPreviewPublicationRoutes(app: Fastify): void {
    const readConfig = {
        allowAccountDirectoryToken: true as const,
        rateLimit: resolveApiHotEndpointRateLimit(process.env, 'accountDirectory.read'),
    };
    const writeConfig = {
        allowAccountDirectoryToken: true as const,
        rateLimit: resolveApiHotEndpointRateLimit(process.env, 'accountDirectory.mutate'),
    };
    app.post(collectionPath, {
        config: writeConfig,
        preHandler: [createServerFeatureGatePreHandler('happierCloud.hostLinks'), app.authenticate],
        schema: { body: CloudDesignPreviewPublicationCreateV1Schema, response: publicationResponses },
    }, async (request, reply) => withDirectoryPublication(request, reply, async reply =>
        sendPublicationResult(reply, await publishCloudDesignPreview({
            artifactId: request.body.artifactId, userId: request.userId,
            authentication: readSessionAccessAuthenticationFromRequest(request), configEnv: await readRequestHomeEnv(request),
        }, request.body))));

    app.get(publicationPath, {
        config: readConfig,
        preHandler: [app.authenticate],
        schema: { params: publicationParams, querystring: CloudDesignPreviewPublicationReadQueryV1Schema,
            response: { 200: z.union([CloudDesignPreviewPublicationV1Schema, CloudDesignPreviewPublicationsV1Schema]) } },
    }, async (request, reply) => withDirectoryPublication(request, reply, async reply => {
        const address = { ...request.params, userId: request.userId, configEnv: await readRequestHomeEnv(request) };
        const { additionalArtifactId, includeBody, previewBodyVersion } = request.query;
        const result = additionalArtifactId === undefined
            ? await getCloudDesignPublication({ ...address, includeBody: includeBody === 'true', previewBodyVersion })
            : await getCloudDesignPublications({ ...address, additionalArtifactIds: [additionalArtifactId].flat() });
        return sendPublicationResult(reply, result);
    }));

    app.patch(sharePath, {
        config: writeConfig,
        preHandler: [app.authenticate],
        schema: { params: shareParams, body: CloudDesignPreviewPublicationUpdateV1Schema, response: publicationResponses },
    }, async (request, reply) => withDirectoryPublication(request, reply, async reply =>
        sendPublicationResult(reply, await updateCloudDesignPublication({
            ...request.params, userId: request.userId,
            authentication: readSessionAccessAuthenticationFromRequest(request), configEnv: await readRequestHomeEnv(request),
        }, request.body))));

    app.delete(sharePath, {
        config: writeConfig,
        preHandler: [app.authenticate],
        schema: { params: shareParams, response: { 200: PublicShareReviewMutationResultV1Schema } },
    }, async (request, reply) => withDirectoryPublication(request, reply, async reply => {
        const result = await revokeCloudDesignPublication({ userId: request.userId, ...request.params });
        if (result.ok) return reply.send({ success: true });
        if (result.error === 'not-found') return reply.code(404).send({ error: 'public_share_unavailable' });
        if (result.error === 'version-mismatch') return reply.code(409).send({ error: result.error });
        return reply.code(result.error === 'invalid-params' ? 400 : 500).send({ error: result.error });
    }));

    app.get(reviewPath, {
        config: readConfig,
        preHandler: [app.authenticate],
        schema: { params: publicationParams, querystring: reviewQuery, response: { 200: PublicShareReviewOwnerCommentsV1Schema } },
    }, async (request, reply) => withDirectoryPublication(request, reply, async reply => {
        const comments = await inReadSnapshot(async tx => {
            const publication = await readCloudDesignPublicationInTx(tx, { userId: request.userId, ...request.params, shareId: request.query.shareId });
            return publication ? await readOwnerReviewCommentsInTx(tx, publication, request.query) : null;
        });
        return comments ? reply.send(comments) : reply.code(404).send({ error: 'discussion_not_found' });
    }));

    app.post(reviewPath, {
        config: writeConfig,
        preHandler: [app.authenticate],
        schema: { params: publicationParams, querystring: shareAddressQuery, body: z.omit(PublicShareReviewOwnerReplyV1Schema, { artifactId: true }),
            response: { 200: PublicShareReviewCommentResultV1Schema } },
    }, async (request, reply) => changeReview(request, reply, (tx, publication) =>
        replyAsReviewOwnerInTx(tx, publication, request.body.comment)));

    app.patch(commentPath, {
        config: writeConfig,
        preHandler: [app.authenticate],
        schema: { params: commentParams, querystring: shareAddressQuery, body: z.strictObject({ hidden: z.boolean() }),
            response: { 200: PublicShareReviewMutationResultV1Schema } },
    }, async (request, reply) => changeReview(request, reply, (tx, publication) =>
        modifyOwnerReviewCommentInTx(tx, publication, request.params.commentId, request.body.hidden)));

    app.delete(commentPath, {
        config: writeConfig,
        preHandler: [app.authenticate],
        schema: { params: commentParams, querystring: shareAddressQuery, response: { 200: PublicShareReviewMutationResultV1Schema } },
    }, async (request, reply) => changeReview(request, reply, (tx, publication) =>
        modifyOwnerReviewCommentInTx(tx, publication, request.params.commentId)));
}
