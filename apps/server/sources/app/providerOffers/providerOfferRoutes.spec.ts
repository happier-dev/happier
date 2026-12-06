import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { expect, it } from 'vitest';

import type { Fastify as HappierFastify } from '../api/types';
import { registerProviderOfferRoutes } from './providerOfferRoutes';

it('does not publish provider offers when the plans feature is disabled', async () => {
    const app = Fastify().withTypeProvider<ZodTypeProvider>();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    app.decorate('authenticate', async () => undefined);
    registerProviderOfferRoutes(app as unknown as HappierFastify, {
        HAPPIER_PROVIDER_OFFERS__CONFIG: JSON.stringify({ v: 1, offers: [] }),
        HAPPIER_FEATURE_PLANS__ENABLED: 'false',
    });
    const response = await app.inject('/v1/provider-offers?region=NL&platformMode=web');
    expect(response.statusCode).toBe(404);
    await app.close();
});

it('publishes an empty catalog when plans are configured but no offers are configured', async () => {
    const app = Fastify().withTypeProvider<ZodTypeProvider>();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    app.decorate('authenticate', async () => undefined);
    registerProviderOfferRoutes(app as unknown as HappierFastify, {
        HAPPIER_PLANS__CONFIG: 'cloud', HAPPIER_FEATURE_PLANS__ENABLED: 'true',
    });
    const response = await app.inject('/v1/provider-offers?region=NL&platformMode=web');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ offers: [] });
    await app.close();
});
