import { z } from 'zod';
import { asProtocolZod } from '@happier-dev/protocol/plugins/actions/internalProtocolZodAdapter';
import {
    COPIED_STOCK_MEDIA_V1,
    PluginMediaSourceAcquireInputV1Schema,
    PluginMediaSourceAcquireResultV1Schema,
    PluginMediaSourceSearchResultV1Schema,
} from '@happier-dev/protocol/plugins/contributions/media-source';
import { INTEGRATIONS_SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/entries/integrationsEntries';

import type { Fastify } from '@/app/api/types';
import { PresentUserRequiredResponseSchema, requirePresentUser } from '@/app/api/utils/requirePresentUser';
import { createServerFeatureGatePreHandler } from '@/app/features/catalog/serverFeatureGate';

import { acquireCopiedStockMedia, searchCopiedStockMedia } from './copyStockMedia';
import { serveHomeMediaSource } from './serveHomeMediaSource';

const providers = [
    { id: 'pexels', key: INTEGRATIONS_SERVER_CONFIG.HAPPIER_PEXELS_ACCESS_KEY },
    { id: 'pixabay', key: INTEGRATIONS_SERVER_CONFIG.HAPPIER_PIXABAY_ACCESS_KEY },
] as const;
const searchInput = z.strictObject({ query: z.string(), cursor: z.string().optional(), collection: z.string().optional() });
const denied = (code: string) => ({ kind: 'refused', code }) as const;

export function registerCopiedStockMediaRoutes(app: Fastify): void {
    const searchResponse = asProtocolZod(PluginMediaSourceSearchResultV1Schema);
    const acquireResponse = asProtocolZod(PluginMediaSourceAcquireResultV1Schema);
    for (const { id, key } of providers) {
        const { paths } = COPIED_STOCK_MEDIA_V1[id];
        const preHandler = [app.authenticate, requirePresentUser,
            createServerFeatureGatePreHandler('happierCloud.builtInContentServices', process.env, denied(`${id}_unavailable`))];
        const unavailable = denied(`${id}_not_configured`);
        app.get(paths.search, { preHandler, schema: { querystring: searchInput,
            response: { 200: searchResponse, 403: PresentUserRequiredResponseSchema, 404: searchResponse } } },
        (request, reply) => serveHomeMediaSource(request, reply, key, unavailable,
            (accessKey, signal) => searchCopiedStockMedia(id, request.query, accessKey, signal)));
        app.post(paths.acquire, { preHandler, schema: { body: asProtocolZod(PluginMediaSourceAcquireInputV1Schema),
            response: { 200: acquireResponse, 403: PresentUserRequiredResponseSchema, 404: acquireResponse } } },
        (request, reply) => serveHomeMediaSource(request, reply, key, unavailable,
            (accessKey, signal) => acquireCopiedStockMedia(id, request.body.itemRef, accessKey, signal)));
    }
}
