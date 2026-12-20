import {
    UNSPLASH_MEDIA_SOURCE_PATHS_V1,
    UnsplashMediaSourceErrorV1Schema,
    UnsplashPhotoAcquireInputV1Schema,
    UnsplashPhotoAcquireResponseV1Schema,
    UnsplashPhotoSearchInputV1Schema,
    UnsplashPhotoSearchResponseV1Schema,
    type UnsplashMediaSourceErrorV1,
} from '@happier-dev/protocol/plugins/contributions/media-source';
import { INTEGRATIONS_SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/entries/integrationsEntries';
import { UNSPLASH_MEDIA_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';

import type { Fastify } from '@/app/api/types';
import { PresentUserRequiredResponseSchema } from '@/app/api/utils/requirePresentUser';
import { createServerFeatureGatePreHandler } from '@/app/features/catalog/serverFeatureGate';

import { serveHomeMediaSource } from './serveHomeMediaSource';
import { acquireUnsplashPhoto, searchUnsplashPhotos, type UnsplashPhotoServiceResult } from './unsplashPhotoService';

const unavailable = { error: 'unsplash_unavailable' } as const;
const errorStatus = {
    unsplash_unavailable: 404,
    unsplash_not_found: 404,
    unsplash_rate_limited: 429,
    unsplash_provider_unavailable: 502,
    unsplash_download_registration_failed: 502,
    unsplash_image_unavailable: 502,
    unsplash_image_too_large: 502,
} satisfies Record<UnsplashMediaSourceErrorV1['error'], number>;

const errors = {
    403: PresentUserRequiredResponseSchema,
    404: UnsplashMediaSourceErrorV1Schema,
    429: UnsplashMediaSourceErrorV1Schema,
    502: UnsplashMediaSourceErrorV1Schema,
};

function formatResult<T>(result: UnsplashPhotoServiceResult<T>, reply: import('fastify').FastifyReply) {
    if (!result.ok) return reply.code(errorStatus[result.error]).send({ error: result.error });
    return reply.send(result.value);
}

export function registerUnsplashMediaSourceRoutes(app: Fastify): void {
    const preHandler = [
        app.authenticate,
        createServerFeatureGatePreHandler('happierCloud.builtInContentServices', process.env, unavailable),
    ];
    app.get(UNSPLASH_MEDIA_SOURCE_PATHS_V1.search, {
        config: { allowAdmittedRemoteMcpAction: UNSPLASH_MEDIA_ACTION_IDS_V1.search },
        preHandler,
        schema: { querystring: UnsplashPhotoSearchInputV1Schema, response: { 200: UnsplashPhotoSearchResponseV1Schema, ...errors } },
    }, (request, reply) => serveHomeMediaSource(request, reply, INTEGRATIONS_SERVER_CONFIG.HAPPIER_UNSPLASH_ACCESS_KEY, unavailable,
        (key, signal) => searchUnsplashPhotos(request.query, key, signal), formatResult));

    app.post(UNSPLASH_MEDIA_SOURCE_PATHS_V1.acquire, {
        config: { allowAdmittedRemoteMcpAction: UNSPLASH_MEDIA_ACTION_IDS_V1.acquire },
        preHandler,
        schema: { body: UnsplashPhotoAcquireInputV1Schema, response: { 200: UnsplashPhotoAcquireResponseV1Schema, ...errors } },
    }, (request, reply) => serveHomeMediaSource(request, reply, INTEGRATIONS_SERVER_CONFIG.HAPPIER_UNSPLASH_ACCESS_KEY, unavailable,
        (key, signal) => acquireUnsplashPhoto(request.body, key, signal), formatResult));
}
