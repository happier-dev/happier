import { z } from 'zod';
import { scheduledPosts } from '@happier-dev/plugins-social/scheduled-posts';
import { SOCIAL_SCHEDULED_POST_ACTION_V1 } from '@happier-dev/protocol/growth/actionIdsSocialPostsV1';
import { PLUGIN_COLLECTION_QUERY_DEFAULT_ROWS_V1 } from '@happier-dev/protocol/plugins/data/collectionLimitsV1';
import {
    SocialScheduledPostCreateWireV1Schema, SocialScheduledPostPutWireV1Schema,
    SocialScheduledPostDeleteWireV1Schema, SocialScheduledPostRowWireV1Schema,
    SocialScheduledPostListWireV1Schema, SocialScheduledPostErrorWireV1Schema,
    SOCIAL_SCHEDULED_POST_BODY_PATH_V1 as base, SOCIAL_SCHEDULED_POST_METADATA_TRANSPORT_V1,
    SocialScheduledPostActionOutputSchemasV1, SocialScheduledPostPageSizeV1Schema,
} from '@happier-dev/protocol/growth/socialScheduledPostActionsV1';

import type { Fastify } from '@/app/api/types';
import { admitResponse } from '@/app/api/utils/enableSchemaValidation';
import { createHostedGrowthStore, type CloudScheduledSocialPost } from './growthStore';

const postParams = z.strictObject({ scheduledPostId: z.string().min(1) });
const listQuery = z.strictObject({ take: z.coerce.number().pipe(SocialScheduledPostPageSizeV1Schema), afterId: z.string().min(1).optional() });


function parsePost(value: unknown): CloudScheduledSocialPost | null {
    try { return scheduledPosts.schema.parse(value); }
    catch { return null; }
}

/** Host-only transport: Action inputs and outputs contain metadata, while this authenticated route carries opted-in content. */
export function registerCloudScheduledSocialPostRoutes(app: Fastify): void {
    const { get, list } = SOCIAL_SCHEDULED_POST_ACTION_V1;
    app.get(SOCIAL_SCHEDULED_POST_METADATA_TRANSPORT_V1[list].path, {
        config: { allowAdmittedRemoteMcpAction: list },
        preHandler: app.authenticate,
        schema: { querystring: listQuery.partial(), response: { 200: SocialScheduledPostActionOutputSchemasV1[list] } },
    }, async request => createHostedGrowthStore(request.userId).listScheduledSocialPostMetadata({
        ...request.query, take: request.query.take ?? PLUGIN_COLLECTION_QUERY_DEFAULT_ROWS_V1,
    }));

    app.get(SOCIAL_SCHEDULED_POST_METADATA_TRANSPORT_V1[get].path, {
        config: { allowAdmittedRemoteMcpAction: get },
        preHandler: app.authenticate,
        schema: { params: postParams, response: { 200: SocialScheduledPostActionOutputSchemasV1[get] } },
    }, async request => {
        const revision = await createHostedGrowthStore(request.userId).readScheduledSocialPostRevision(request.params.scheduledPostId);
        return revision === null ? { found: false as const } : { found: true as const, revision };
    });

    app.post(base, {
        preHandler: app.authenticate,
        schema: { body: SocialScheduledPostCreateWireV1Schema, response: {
            201: SocialScheduledPostRowWireV1Schema, 400: SocialScheduledPostErrorWireV1Schema,
            403: SocialScheduledPostErrorWireV1Schema, 409: SocialScheduledPostErrorWireV1Schema,
            503: SocialScheduledPostErrorWireV1Schema,
        } },
    }, async (request, reply) => {
        const value = parsePost(request.body.value);
        if (!value?.siteId) return reply.code(400).send({ error: 'invalid_input' });
        const store = createHostedGrowthStore(request.userId);
        const created = await store.createScheduledSocialPost(value);
        if (!created.ok) {
            const status = created.error === 'team_forbidden' || created.error === 'growth_social_plan_required' ? 403
                : created.error === 'plan_config_unavailable' ? 503
                : created.error === 'scheduled_occurrence_mismatch' ? 400 : 409;
            return reply.code(status).send({ error: created.error });
        }
        return reply.code(201).send(admitResponse(SocialScheduledPostRowWireV1Schema, { value, revision: created.revision }));
    });

    app.get(base, {
        preHandler: app.authenticate,
        schema: { querystring: listQuery, response: { 200: SocialScheduledPostListWireV1Schema } },
    }, async request => admitResponse(SocialScheduledPostListWireV1Schema,
        await createHostedGrowthStore(request.userId).listScheduledSocialPosts(request.query)));

    app.get(`${base}/:scheduledPostId`, {
        preHandler: app.authenticate,
        schema: { params: postParams, response: {
            200: SocialScheduledPostRowWireV1Schema, 404: SocialScheduledPostErrorWireV1Schema,
        } },
    }, async (request, reply) => {
        const row = await createHostedGrowthStore(request.userId).readScheduledSocialPost(request.params.scheduledPostId);
        return row ? reply.code(200).send(admitResponse(SocialScheduledPostRowWireV1Schema, row)) : reply.code(404).send({ error: 'scheduled_post_not_found' });
    });

    app.put(`${base}/:scheduledPostId`, {
        preHandler: app.authenticate,
        schema: { params: postParams, body: SocialScheduledPostPutWireV1Schema, response: {
            200: SocialScheduledPostRowWireV1Schema, 400: SocialScheduledPostErrorWireV1Schema,
            409: SocialScheduledPostErrorWireV1Schema,
        } },
    }, async (request, reply) => {
        const value = parsePost(request.body.value);
        if (!value || value.id !== request.params.scheduledPostId) {
            return reply.code(400).send({ error: 'scheduled_occurrence_mismatch' });
        }
        const result = await createHostedGrowthStore(request.userId).putAuthoringScheduledSocialPost(value, request.body.expectedRevision);
        return result.ok ? reply.code(200).send(admitResponse(SocialScheduledPostRowWireV1Schema, { value, revision: result.revision }))
            : reply.code(result.error === 'scheduled_occurrence_mismatch' ? 400 : 409).send({ error: result.error });
    });

    app.delete(`${base}/:scheduledPostId`, {
        preHandler: app.authenticate,
        schema: { params: postParams, body: SocialScheduledPostDeleteWireV1Schema, response: {
            200: z.strictObject({ ok: z.literal(true) }), 409: SocialScheduledPostErrorWireV1Schema,
        } },
    }, async (request, reply) => {
        const result = await createHostedGrowthStore(request.userId).deleteScheduledSocialPost(
            request.params.scheduledPostId, request.body.expectedRevision);
        return result.ok ? reply.code(200).send(result) : reply.code(409).send({ error: result.error });
    });
}
