import type { FastifyReply, FastifyRequest } from 'fastify';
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
import { readServerConfig } from '@happier-dev/protocol/serverConfig/serverConfigCodec';

import type { Fastify } from '@/app/api/types';
import { PresentUserRequiredResponseSchema, requirePresentUser } from '@/app/api/utils/requirePresentUser';
import { createServerFeatureGatePreHandler } from '@/app/features/catalog/serverFeatureGate';
import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';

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

async function serveUnsplash<T>(
    request: FastifyRequest,
    reply: FastifyReply,
    run: (accessKey: string, signal: AbortSignal) => Promise<UnsplashPhotoServiceResult<T>>,
) {
    reply.header('Cache-Control', 'no-store');
    const key = readServerConfig(await readRequestHomeEnv(request), INTEGRATIONS_SERVER_CONFIG.HAPPIER_UNSPLASH_ACCESS_KEY);
    if (!key) return reply.code(404).send(unavailable);

    const disconnected = new AbortController();
    const abort = () => disconnected.abort();
    reply.raw.once('close', abort);
    try {
        const signal = AbortSignal.any([request.signal, disconnected.signal]);
        const result = await run(key, signal);
        if (!result.ok) return reply.code(errorStatus[result.error]).send({ error: result.error });
        return reply.send(result.value);
    } finally {
        reply.raw.off('close', abort);
    }
}

export function registerUnsplashMediaSourceRoutes(app: Fastify): void {
    const preHandler = [
        app.authenticate,
        requirePresentUser,
        createServerFeatureGatePreHandler('happierCloud.builtInContentServices', process.env, unavailable),
    ];
    app.get(UNSPLASH_MEDIA_SOURCE_PATHS_V1.search, {
        preHandler,
        schema: { querystring: UnsplashPhotoSearchInputV1Schema, response: { 200: UnsplashPhotoSearchResponseV1Schema, ...errors } },
    }, (request, reply) => serveUnsplash(request, reply, (key, signal) => searchUnsplashPhotos(request.query, key, signal)));

    app.post(UNSPLASH_MEDIA_SOURCE_PATHS_V1.acquire, {
        preHandler,
        schema: { body: UnsplashPhotoAcquireInputV1Schema, response: { 200: UnsplashPhotoAcquireResponseV1Schema, ...errors } },
    }, (request, reply) => serveUnsplash(request, reply, (key, signal) => acquireUnsplashPhoto(request.body, key, signal)));
}
