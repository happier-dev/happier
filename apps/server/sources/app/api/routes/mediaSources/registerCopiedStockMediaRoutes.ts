import { COPIED_STOCK_MEDIA_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import { asProtocolZod } from '@happier-dev/protocol/plugins/actions/internalProtocolZodAdapter';
import {
    COPIED_STOCK_MEDIA_V1,
    CopiedStockMediaAcquireResultV1Schema,
    CopiedStockMediaHomeRefusalV1Schema,
    CopiedStockMediaSearchInputV1Schema,
    PluginMediaSourceAcquireInputV1Schema,
    PluginMediaSourceSearchResultV1Schema,
    type CopiedStockMediaHomeRefusalV1,
} from '@happier-dev/protocol/plugins/contributions/media-source';
import { INTEGRATIONS_SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/entries/integrationsEntries';

import type { Fastify } from '@/app/api/types';
import { PresentUserRequiredResponseSchema } from '@/app/api/utils/requirePresentUser';
import { createServerFeatureGatePreHandler } from '@/app/features/catalog/serverFeatureGate';

import { acquireCopiedStockMedia, searchCopiedStockMedia } from './copyStockMedia';
import { serveHomeMediaSource } from './serveHomeMediaSource';

const providers = [
    { id: 'pexels', key: INTEGRATIONS_SERVER_CONFIG.HAPPIER_PEXELS_ACCESS_KEY },
    { id: 'pixabay', key: INTEGRATIONS_SERVER_CONFIG.HAPPIER_PIXABAY_ACCESS_KEY },
] as const;
const denied = (code: CopiedStockMediaHomeRefusalV1['code']) => ({ kind: 'refused', code }) as const;

export function registerCopiedStockMediaRoutes(app: Fastify): void {
    const searchResponse = asProtocolZod(PluginMediaSourceSearchResultV1Schema);
    const acquireResponse = asProtocolZod(CopiedStockMediaAcquireResultV1Schema);
    for (const { id, key } of providers) {
        const { paths } = COPIED_STOCK_MEDIA_V1[id];
        const actions = COPIED_STOCK_MEDIA_ACTION_IDS_V1[id];
        const preHandler = [app.authenticate,
            createServerFeatureGatePreHandler('happierCloud.builtInContentServices', process.env, denied(`${id}_unavailable`))];
        const unavailable = denied(`${id}_not_configured`);
        // Only the exact admitted Action can carry a scoped token into each provider read.
        app.get(paths.search, { config: { allowAdmittedRemoteMcpAction: actions.search }, preHandler,
            schema: { querystring: CopiedStockMediaSearchInputV1Schema,
                response: { 200: searchResponse, 403: PresentUserRequiredResponseSchema, 404: CopiedStockMediaHomeRefusalV1Schema } } },
        (request, reply) => serveHomeMediaSource(request, reply, key, unavailable,
            (accessKey, signal) => searchCopiedStockMedia(id, request.query, accessKey, signal)));
        app.post(paths.acquire, { config: { allowAdmittedRemoteMcpAction: actions.acquire }, preHandler,
            schema: { body: asProtocolZod(PluginMediaSourceAcquireInputV1Schema),
                response: { 200: acquireResponse, 403: PresentUserRequiredResponseSchema, 404: CopiedStockMediaHomeRefusalV1Schema } } },
        (request, reply) => serveHomeMediaSource(request, reply, key, unavailable,
            (accessKey, signal) => acquireCopiedStockMedia(id, request.body.itemRef, accessKey, signal)));
    }
}
