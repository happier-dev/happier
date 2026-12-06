import { z } from 'zod/mini';

import { createServerFeatureGatePreHandler, readHomeEffectiveEnv } from '../features/catalog/serverFeatureGate';
import { listAllQualifiedConnectedAccountsInTx } from '../api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { inReadSnapshot } from '../../storage/inTx';
import type { Fastify } from '../api/types';
import { readProviderOffers, resolveProviderOffers } from './providerOffers';

const querySchema = z.strictObject({
    region: z.string().check(z.regex(/^[A-Z]{2}$/)),
    platformMode: z.enum(['web', 'ios', 'android', 'desktop']),
});

const publicOfferSchema = z.strictObject({
    pluginId: z.string(), descriptorId: z.string(),
    kind: z.enum(['affiliate', 'referral_credit', 'promo']),
    url: z.string(), userBenefit: z.optional(z.string()), validUntil: z.string(),
});

export function registerProviderOfferRoutes(app: Fastify, env: NodeJS.ProcessEnv = process.env): void {
    app.get('/v1/provider-offers', {
        preHandler: [app.authenticate, createServerFeatureGatePreHandler('plans', env)],
        attachValidation: true,
        schema: { querystring: querySchema, response: {
            200: z.strictObject({ offers: z.array(publicOfferSchema) }),
            400: z.strictObject({ error: z.literal('invalid_provider_offer_request') }),
            404: z.strictObject({ error: z.literal('not_found') }),
            503: z.strictObject({ error: z.literal('provider_offers_config_invalid') }),
        } },
    }, async (request, reply) => {
        if (request.validationError) return await reply.code(400).send({ error: 'invalid_provider_offer_request' as const });
        const config = readProviderOffers(await readHomeEffectiveEnv({ env, request }));
        if (!config.ok) return await reply.code(503).send({ error: 'provider_offers_config_invalid' as const });
        if (config.offers.length === 0) return await reply.send({ offers: [] });
        const connectedServices = await inReadSnapshot(async tx =>
            (await listAllQualifiedConnectedAccountsInTx(tx, { accountId: request.userId }))
                .map(profile => ({ pluginId: profile.ref.service.pluginId, descriptorId: profile.ref.service.localId })),
            { singleStatementRead: true });
        return await reply.send({ offers: resolveProviderOffers(config.offers, {
            region: request.query.region, platformMode: request.query.platformMode,
            connectedServices, now: new Date(),
        }) });
    });
}
