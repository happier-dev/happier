import { z } from 'zod/mini';
import { ProviderOffersQueryV1Schema, ProviderOffersResponseV1Schema } from '@happier-dev/protocol/plans/providerOffersV1';

import { createServerFeatureGatePreHandler, readHomeEffectiveEnv } from '../features/catalog/serverFeatureGate';
import { listPresentQualifiedConnectedAccountServices } from '../api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import type { Fastify } from '../api/types';
import { createAccountScopedHttpEntityTagOnSend } from '../api/utils/httpEntityTagOnSend';
import { readProviderOffers, resolveProviderOffers } from './providerOffers';

const providerOffersEntityTagOnSend = createAccountScopedHttpEntityTagOnSend('provider-offers:v1');

export function registerProviderOfferRoutes(app: Fastify, env: NodeJS.ProcessEnv = process.env): void {
    app.get('/v1/provider-offers', {
        preHandler: [app.authenticate, createServerFeatureGatePreHandler('plans', env)],
        onSend: providerOffersEntityTagOnSend,
        attachValidation: true,
        schema: { querystring: ProviderOffersQueryV1Schema, response: {
            200: ProviderOffersResponseV1Schema,
            304: z.undefined(),
            400: z.strictObject({ error: z.literal('invalid_provider_offer_request') }),
            404: z.strictObject({ error: z.literal('not_found') }),
            503: z.strictObject({ error: z.literal('provider_offers_config_invalid') }),
        } },
    }, async (request, reply) => {
        if (request.validationError) return await reply.code(400).send({ error: 'invalid_provider_offer_request' as const });
        const config = readProviderOffers(await readHomeEffectiveEnv({ env, request }));
        if (!config.ok) return await reply.code(503).send({ error: 'provider_offers_config_invalid' as const });
        return await reply.send({ offers: await resolveProviderOffers(config.offers, {
            region: request.query.region, platformMode: request.query.platformMode,
            readConnectedServices: services => listPresentQualifiedConnectedAccountServices({ accountId: request.userId, services }),
            now: new Date(),
        }) });
    });
}
