import type { FastifyContextConfig, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod/mini';
import { COMMUNITY_INDEX_ACTION_IDS_V1 as action, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import {
    COMMUNITY_INDEX_CATALOG_HTTP_PATH_V1,
    COMMUNITY_INDEX_HTTP_PATH_V1,
    COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1,
    CommunityIndexActionErrorV1Schema,
    CommunityIndexAdoptionReceiptV1Schema,
    CommunityIndexCreatorParamsV1Schema,
    CommunityIndexEngagementV1Schema,
    CommunityIndexFollowInputV1Schema,
    CommunityIndexFollowingV1Schema,
    CommunityIndexLikeInputV1Schema,
    CommunityIndexListingReadQueryV1Schema,
    CommunityIndexListingReadV1Schema,
    CommunityIndexListingUpdateReceiptV1Schema,
    CommunityIndexListingUpdatesInputV1Schema,
    CommunityIndexListingUpdatesV1Schema,
    CommunityIndexMetadataPatchV1Schema,
    CommunityIndexMineQueryV1Schema,
    CommunityIndexMineV1Schema,
    CommunityIndexModerateInputV1Schema,
    CommunityIndexVerificationGrantInputV1Schema,
    CommunityIndexModerationReceiptV1Schema,
    CommunityIndexPurgeInputV1Schema,
    CommunityIndexNotFoundV1Schema,
    CommunityIndexPresentUserReportInputV1Schema,
    CommunityIndexPublicReportInputV1Schema,
    CommunityIndexPublishInputV1Schema,
    CommunityIndexPublishReceiptV1Schema,
    CommunityIndexRepublishReceiptV1Schema,
    CommunityIndexPublisherPreviewQueryV1Schema,
    CommunityIndexPublisherPreviewV1Schema,
    CommunityIndexReportDetailsInputV1Schema,
    CommunityIndexReportParamsV1Schema,
    CommunityIndexReportReceiptV1Schema,
    CommunityIndexReportsQueryV1Schema,
    CommunityIndexReportsV1Schema,
    CommunityIndexRestrictedV1Schema,
    CommunityIndexSlugParamsV1Schema,
    CommunityIndexRepublishInputV1Schema,
    CommunityIndexVersionParamsV1Schema,
    HappierCatalogV1Schema,
    RegistryItemV1Schema,
} from '@happier-dev/protocol/registries';

import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import type { Fastify } from '@/app/api/types';
import { resolveApiHotEndpointRateLimit } from '@/app/api/utils/apiRateLimitCatalog';
import { SESSION_RUNTIME_PUBLIC_AUTH_FORBIDDEN_ERROR, SessionRuntimePublicAuthForbiddenResponseSchema } from '@/app/api/utils/apiTokenRouteAdmission';
import { AccountRouteAuthenticationForbiddenResponseSchema } from '@/app/api/utils/enableAuthentication';
import { readOptionalPublicAuthDisposition } from '@/app/api/utils/optionalPublicAuth';
import { requirePresentUser } from '@/app/api/utils/requirePresentUser';
import { recordCommunityIndexAdoption, setCommunityIndexCreatorFollow } from '@/app/communityIndex/adoption';
import { moderateCommunityIndex, readCommunityIndexOperatorReports, submitCommunityIndexReport } from '@/app/communityIndex/moderation';
import {
    addCommunityIndexVersion, deleteCommunityIndexListing, publishCommunityIndexListing, readCommunityIndexPublisherPublicByline,
    readOwnedCommunityIndexListings, readOwnedCommunityIndexVersionPreview,
    updateCommunityIndexListing, withdrawCommunityIndexListing,
} from '@/app/communityIndex/publish';
import {
    readCommunityIndexCatalog, readCommunityIndexEngagement, readCommunityIndexListing, readCommunityIndexListingUpdates, readCommunityIndexVersion,
    readCommunityIndexListingMediaInTx, readFollowedCommunityIndexListings, readPublishedCommunityAssetMemberInTx,
} from '@/app/communityIndex/read';
import { createServerFeatureGatePreHandler } from '@/app/features/catalog/serverFeatureGate';
import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';

import { registerExactAssetReadRoutes } from './registerExactAssetReadRoutes';

const publicReadRefusals = { 403: CommunityIndexRestrictedV1Schema, 404: CommunityIndexNotFoundV1Schema };
type ConditionalRead =
    | { status: 'not_found' }
    | { status: 'restricted'; reason: string }
    | { status: 'not_modified'; etag: string }
    | { status: 'ready'; etag: string; value: unknown };

function sendPublicRead(reply: FastifyReply, result: ConditionalRead) {
    if (result.status === 'restricted' || result.status === 'not_found') {
        return reply.header('Cache-Control', 'no-store').code(result.status === 'restricted' ? 403 : 404).send(result);
    }
    reply.header('Cache-Control', 'public, no-cache, must-revalidate').header('ETag', result.etag);
    if (result.status === 'not_modified') return reply.code(304).send();
    return reply.send(result.value);
}

function sendResult(reply: FastifyReply, result: Readonly<{ status: number; body: unknown }>) {
    return reply.header('Cache-Control', 'no-store').code(result.status).send(result.body);
}

export function registerCommunityIndexRoutes(app: Fastify): void {
    const root = COMMUNITY_INDEX_HTTP_PATH_V1;
    const listings = `${root}/listings`;
    const listing = `${listings}/:slug`;
    const likePath = homeDomainActionPathForMethod(action.like, 'POST');
    const followPath = homeDomainActionPathForMethod(action.follow, 'POST');
    const engagementPath = homeDomainActionPathForMethod(action.engagementRead, 'GET');
    const publicGate = createServerFeatureGatePreHandler('communityIndex', process.env, { status: 'not_found' });
    const gate = createServerFeatureGatePreHandler('communityIndex');
    const publisher = {
        preHandler: [gate, app.authenticate],
        config: { allowCommunityIndexPublisherToken: true as const },
    };
    type AdmittedRoute = Readonly<{ preHandler: typeof publisher.preHandler; config: FastifyContextConfig }>;
    const publisherAction = (actionId: ActionId): AdmittedRoute => ({
        ...publisher,
        config: { ...publisher.config, allowAdmittedRemoteMcpAction: actionId },
    });
    const native = { preHandler: [gate, app.authenticate, requirePresentUser] };
    const admittedAction = (actionId: ActionId): AdmittedRoute => ({
        preHandler: [gate, app.authenticate],
        config: { allowAdmittedRemoteMcpAction: actionId },
    });
    const publicReport = {
        preHandler: [gate],
        config: { rateLimit: resolveApiHotEndpointRateLimit(process.env, 'share.public.read') },
    };
    const params = CommunityIndexSlugParamsV1Schema;
    const listingProjection = async (request: FastifyRequest<{ Querystring: z.infer<typeof CommunityIndexListingReadQueryV1Schema> }>) => ({
        ...(request.query.creatorProfile === '1' ? { creatorProfileEnv: await readRequestHomeEnv(request) } : {}),
        includeListingDetails: request.query.listingDetails === '1',
        includeWorkflowPreview: request.query.workflowPreview === '1',
    });

    app.get(COMMUNITY_INDEX_CATALOG_HTTP_PATH_V1, {
        preHandler: [publicGate],
        schema: { response: { 200: HappierCatalogV1Schema, 404: CommunityIndexNotFoundV1Schema } },
    }, async (request, reply) => sendPublicRead(reply, await readCommunityIndexCatalog(request.headers['if-none-match'])));
    app.post(COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1, {
        preHandler: [publicGate],
        schema: { body: CommunityIndexListingUpdatesInputV1Schema,
            response: { 200: CommunityIndexListingUpdatesV1Schema, 404: CommunityIndexNotFoundV1Schema } },
    }, async (request, reply) => sendResult(reply, { status: 200, body: await readCommunityIndexListingUpdates(request.body.slugs) }));
    app.get(listing, {
        preHandler: [publicGate],
        schema: { params, querystring: CommunityIndexListingReadQueryV1Schema,
            response: { 200: CommunityIndexListingReadV1Schema, ...publicReadRefusals } },
    }, async (request, reply) => sendPublicRead(reply,
        await readCommunityIndexListing(request.params.slug, request.headers['if-none-match'], await listingProjection(request))));
    app.get(`${listing}/versions`, {
        preHandler: [publicGate],
        schema: { params, querystring: CommunityIndexListingReadQueryV1Schema,
            response: { 200: RegistryItemV1Schema, ...publicReadRefusals } },
    }, async (request, reply) => sendPublicRead(reply,
        await readCommunityIndexVersion(request.params.slug, undefined, request.headers['if-none-match'], await listingProjection(request))));
    app.get(`${listing}/versions/:version`, {
        preHandler: [publicGate],
        schema: { params: CommunityIndexVersionParamsV1Schema, querystring: CommunityIndexListingReadQueryV1Schema,
            response: { 200: RegistryItemV1Schema, ...publicReadRefusals } },
    }, async (request, reply) => sendPublicRead(reply,
        await readCommunityIndexVersion(request.params.slug, request.params.version, request.headers['if-none-match'], await listingProjection(request))));
    registerExactAssetReadRoutes(app, readPublishedCommunityAssetMemberInTx, readCommunityIndexListingMediaInTx);

    app.post(homeDomainActionPathForMethod(action.publish, 'POST'), { ...publisher, schema: {
        body: CommunityIndexPublishInputV1Schema, response: { 201: CommunityIndexPublishReceiptV1Schema },
    } }, async (request, reply) =>
        sendResult(reply, await publishCommunityIndexListing(request.userId, request.body, await readRequestHomeEnv(request))));
    app.patch(homeDomainActionPathForMethod(action.updateMetadata, 'PATCH'), { ...publisher, schema: {
        params, body: CommunityIndexMetadataPatchV1Schema,
        response: { 200: CommunityIndexListingUpdateReceiptV1Schema, 409: CommunityIndexActionErrorV1Schema },
    } }, async (request, reply) =>
        sendResult(reply, await updateCommunityIndexListing(request.userId, request.params.slug, request.body, await readRequestHomeEnv(request))));
    app.post(homeDomainActionPathForMethod(action.publishVersion, 'POST'), { ...publisher, schema: {
        params, body: CommunityIndexRepublishInputV1Schema, response: { 201: CommunityIndexRepublishReceiptV1Schema },
    } }, async (request, reply) =>
        sendResult(reply, await addCommunityIndexVersion(request.userId, request.params.slug, request.body)));
    app.delete(homeDomainActionPathForMethod(action.withdraw, 'DELETE'), { ...publisher, schema: {
        params, response: { 200: CommunityIndexListingUpdateReceiptV1Schema },
    } }, async (request, reply) =>
        sendResult(reply, await withdrawCommunityIndexListing(request.userId, request.params.slug)));
    app.delete(listing, { ...publisher, schema: { params } }, async (request, reply) =>
        sendResult(reply, await deleteCommunityIndexListing(request.userId, request.params.slug)));
    app.get(homeDomainActionPathForMethod(action.mine, 'GET'), { ...publisherAction(action.mine),
        schema: {
            querystring: CommunityIndexMineQueryV1Schema,
            response: { 200: CommunityIndexMineV1Schema },
        },
    }, async (request, reply) =>
        reply.header('Cache-Control', 'no-store').send(await readOwnedCommunityIndexListings(request.userId, request.query.slug, request.query.gallery === '1')));
    app.get(homeDomainActionPathForMethod(action.publisherPreview, 'GET'), { ...publisherAction(action.publisherPreview),
        schema: {
            querystring: CommunityIndexPublisherPreviewQueryV1Schema,
            response: { 200: CommunityIndexPublisherPreviewV1Schema, 404: CommunityIndexActionErrorV1Schema },
        },
    }, async (request, reply) => {
        if (request.query.slug) {
            const existing = await readOwnedCommunityIndexVersionPreview(request.userId, request.query.slug);
            return existing ? sendResult(reply, { status: 200, body: { listing: existing } })
                : sendResult(reply, { status: 404, body: { error: 'not_found' } });
        }
        const publicByline = await readCommunityIndexPublisherPublicByline(request.userId, await readRequestHomeEnv(request));
        return sendResult(reply, { status: 200, body: { publicByline } });
    });

    app.post(homeDomainActionPathForMethod(action.use, 'POST'), { ...publisherAction(action.use), schema: { params, response: { 200: CommunityIndexAdoptionReceiptV1Schema } } },
        async (request, reply) => sendResult(reply, await recordCommunityIndexAdoption(request.userId, request.params.slug, 'use')));
    app.post(likePath, {
        ...publisherAction(action.like), schema: { params, body: CommunityIndexLikeInputV1Schema, response: { 200: CommunityIndexAdoptionReceiptV1Schema } },
    }, async (request, reply) => sendResult(reply, await recordCommunityIndexAdoption(
        request.userId, request.params.slug, request.body.liked ? 'like' : 'unlike',
    )));
    app.post(followPath, {
        ...publisherAction(action.follow), schema: { params: CommunityIndexCreatorParamsV1Schema, body: CommunityIndexFollowInputV1Schema,
            response: { 200: CommunityIndexAdoptionReceiptV1Schema } },
    }, async (request, reply) => sendResult(reply, await setCommunityIndexCreatorFollow(
        request.userId, request.params.accountId, request.body.following,
    )));
    for (const method of ['PUT', 'DELETE'] as const) {
        app.route({
            ...publisher, method, url: likePath, schema: { params, response: { 200: CommunityIndexAdoptionReceiptV1Schema } },
            handler: async (request, reply) => sendResult(reply,
                await recordCommunityIndexAdoption(request.userId, request.params.slug, method === 'PUT' ? 'like' : 'unlike')),
        });
        app.route({
            ...publisher, method, url: followPath,
            schema: { params: CommunityIndexCreatorParamsV1Schema, response: { 200: CommunityIndexAdoptionReceiptV1Schema } },
            handler: async (request, reply) => sendResult(reply,
                await setCommunityIndexCreatorFollow(request.userId, request.params.accountId, method === 'PUT')),
        });
    }
    app.get(homeDomainActionPathForMethod(action.following, 'GET'), {
        ...publisherAction(action.following),
        schema: { response: { 200: CommunityIndexFollowingV1Schema } },
    }, async (request, reply) =>
        reply.header('Cache-Control', 'no-store').send(await readFollowedCommunityIndexListings(request.userId)));
    app.get(engagementPath, { ...publisherAction(action.engagementRead), schema: { params, response: {
        200: CommunityIndexEngagementV1Schema,
        ...publicReadRefusals,
        403: z.union([CommunityIndexRestrictedV1Schema, AccountRouteAuthenticationForbiddenResponseSchema]),
    } } }, async (request, reply) => {
        const result = await readCommunityIndexEngagement(request.userId, request.params.slug);
        if ('status' in result) return sendResult(reply, {
            status: result.status === 'restricted' ? 403 : 404,
            body: result,
        });
        return reply.header('Cache-Control', 'no-store').send(result);
    });

    const reportResponses = { 201: CommunityIndexReportReceiptV1Schema, 404: CommunityIndexActionErrorV1Schema };
    const publicReportResponses = { ...reportResponses, 403: SessionRuntimePublicAuthForbiddenResponseSchema };
    app.post(`${listing}/report`, { ...publicReport,
        schema: { params, body: CommunityIndexPublicReportInputV1Schema, response: publicReportResponses },
    }, async (request, reply) => {
        const auth = await readOptionalPublicAuthDisposition(request.headers.authorization);
        if (auth.status === 'session_runtime_forbidden') return reply.code(403).send({ error: SESSION_RUNTIME_PUBLIC_AUTH_FORBIDDEN_ERROR });
        return sendResult(reply, await submitCommunityIndexReport({ ...request.body, slug: request.params.slug,
            reporterAccountId: auth.status === 'authenticated' ? auth.principal.userId : null,
        }));
    });
    app.post(`${listing}/dmca`, { ...publicReport,
        schema: { params, body: CommunityIndexReportDetailsInputV1Schema, response: publicReportResponses },
    }, async (request, reply) => {
        const auth = await readOptionalPublicAuthDisposition(request.headers.authorization);
        if (auth.status === 'session_runtime_forbidden') return reply.code(403).send({ error: SESSION_RUNTIME_PUBLIC_AUTH_FORBIDDEN_ERROR });
        return sendResult(reply, await submitCommunityIndexReport({ ...request.body, slug: request.params.slug, kind: 'copyright_dmca',
            reporterAccountId: auth.status === 'authenticated' ? auth.principal.userId : null,
        }));
    });
    app.post(homeDomainActionPathForMethod(action.report, 'POST'), { ...native, config: publicReport.config,
        schema: { params, body: CommunityIndexPresentUserReportInputV1Schema, response: reportResponses },
    }, async (request, reply) => sendResult(reply, await submitCommunityIndexReport({
        ...request.body, slug: request.params.slug, reporterAccountId: request.userId,
    })));
    app.post(homeDomainActionPathForMethod(action.appeal, 'POST'), { ...publisher,
        schema: { params, body: CommunityIndexReportDetailsInputV1Schema, response: reportResponses },
    }, async (request, reply) => sendResult(reply, await submitCommunityIndexReport({
        ...request.body, slug: request.params.slug, kind: 'appeal_counter_notice', reporterAccountId: request.userId,
    })));

    app.get(homeDomainActionPathForMethod(action.reports, 'GET'), {
        ...admittedAction(action.reports),
        schema: { querystring: CommunityIndexReportsQueryV1Schema, response: { 200: CommunityIndexReportsV1Schema } },
    }, async (request, reply) => {
        return sendResult(reply, await readCommunityIndexOperatorReports(request.userId, request.query));
    });
    app.post(homeDomainActionPathForMethod(action.verificationGrant, 'POST'), {
        ...admittedAction(action.verificationGrant),
        schema: { params, body: CommunityIndexVerificationGrantInputV1Schema,
            response: { 200: CommunityIndexModerationReceiptV1Schema, 409: CommunityIndexActionErrorV1Schema } },
    }, async (request, reply) => sendResult(reply, await moderateCommunityIndex(request.userId, {
        operation: 'verificationGrant', slug: request.params.slug, ...request.body,
    })));
    for (const operation of ['restrict', 'restore', 'verificationRevoke'] as const) {
        app.post(homeDomainActionPathForMethod(action[operation], 'POST'), {
            ...admittedAction(action[operation]), schema: { params, body: CommunityIndexModerateInputV1Schema, response: { 200: CommunityIndexModerationReceiptV1Schema } },
        }, async (request, reply) => sendResult(reply, await moderateCommunityIndex(request.userId, {
            operation, slug: request.params.slug, reason: request.body.reason,
        })));
    }
    app.post(homeDomainActionPathForMethod(action.dismiss, 'POST'), {
        ...admittedAction(action.dismiss), schema: { params: CommunityIndexReportParamsV1Schema, body: CommunityIndexModerateInputV1Schema,
            response: { 200: CommunityIndexModerationReceiptV1Schema } },
    }, async (request, reply) => sendResult(reply, await moderateCommunityIndex(request.userId, {
        operation: 'dismiss', reportId: request.params.reportId, reason: request.body.reason,
    })));
    app.post(homeDomainActionPathForMethod(action.purge, 'POST'), {
        ...admittedAction(action.purge), schema: { params, body: CommunityIndexPurgeInputV1Schema,
            response: { 200: CommunityIndexModerationReceiptV1Schema } },
    }, async (request, reply) => sendResult(reply, await moderateCommunityIndex(request.userId, {
        operation: 'purge', slug: request.params.slug, ...request.body,
    })));
}
