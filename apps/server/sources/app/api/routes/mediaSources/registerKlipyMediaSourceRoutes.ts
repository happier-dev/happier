import { acquireKlipyGif, searchKlipyGifs, manifest as klipyManifest } from '@happier-dev/plugins-klipy';
import { asProtocolZod } from '@happier-dev/protocol/plugins/actions/internalProtocolZodAdapter';
import {
    KLIPY_HOME_MEDIA_REQUESTS_V1,
    PluginMediaSourceAcquireResultV1Schema,
    PluginMediaSourceSearchResultV1Schema,
} from '@happier-dev/protocol/plugins/contributions/media-source';
import { INTEGRATIONS_SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/entries/integrationsEntries';

import type { Fastify } from '@/app/api/types';
import { PresentUserRequiredResponseSchema } from '@/app/api/utils/requirePresentUser';
import { requireRouteActionAuthority } from '@/app/api/utils/requireRouteActionAuthority';
import { createServerFeatureGatePreHandler } from '@/app/features/catalog/serverFeatureGate';
import { serveHomeMediaSource } from './serveHomeMediaSource';

const unavailable = { kind: 'refused', code: 'klipy_unavailable' } as const;

const unconfigured = { kind: 'refused', code: 'klipy_not_configured' } as const;

async function requestJson(url: string, signal?: AbortSignal): Promise<unknown> {
    const response = await fetch(url, { method: 'GET', redirect: 'error', signal });
    return response.ok ? response.json() : null;
}

export function registerKlipyMediaSourceRoutes(app: Fastify): void {
    const { search, acquire } = KLIPY_HOME_MEDIA_REQUESTS_V1;
    const preHandler = (contributedActionId: string) => [
        app.authenticate,
        requireRouteActionAuthority({ contributedActionId }, 'account'),
        createServerFeatureGatePreHandler('happierCloud.builtInContentServices', process.env, unavailable),
    ];
    const keyConfig = INTEGRATIONS_SERVER_CONFIG.HAPPIER_KLIPY_APP_KEY;
    const searchResponse = asProtocolZod(PluginMediaSourceSearchResultV1Schema);
    const acquireResponse = asProtocolZod(PluginMediaSourceAcquireResultV1Schema);
    app.post(search.path, {
        preHandler: preHandler(search.actionId(klipyManifest)),
        schema: {
            body: asProtocolZod(search.inputSchema),
            response: { 200: searchResponse, 403: PresentUserRequiredResponseSchema, 404: searchResponse },
        },
    }, (request, reply) => serveHomeMediaSource(request, reply, keyConfig, unconfigured,
        (key, signal) => searchKlipyGifs(request.body, key, { signal, requestJson })));

    app.post(acquire.path, {
        preHandler: preHandler(acquire.actionId(klipyManifest)),
        schema: {
            body: asProtocolZod(acquire.inputSchema),
            response: { 200: acquireResponse, 403: PresentUserRequiredResponseSchema, 404: acquireResponse },
        },
    }, (request, reply) => serveHomeMediaSource(request, reply, keyConfig, unconfigured,
        (key, signal) => acquireKlipyGif(request.body.itemRef, key, { signal, requestJson })));
}
