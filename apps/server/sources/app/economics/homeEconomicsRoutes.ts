import { HomeEconomicsPeriodInputV1Schema, HomeEconomicsPeriodV1Schema } from '@happier-dev/protocol/home/economics';
import { z } from 'zod/mini';

import type { Fastify } from '@/app/api/types';
import { resolveApiHotEndpointRateLimit } from '@/app/api/utils/apiRateLimitCatalog';
import { isServerFeatureEnabledForRequest, readHomeEffectiveEnv } from '@/app/features/catalog/serverFeatureGate';
import { authorizeHomeGovernanceMutationInTx } from '@/app/home/governance/homeCapabilities';
import { inReadSnapshot } from '@/storage/inTx';

import { readOperatorEconomicsPeriod } from './operatorEconomicsRead';

const errorSchema = z.object({ error: z.string() });

/** Owner-only complete period source for the later Economics UI and CSV. */
export function registerHomeEconomicsRoutes(app: Fastify, env: NodeJS.ProcessEnv = process.env): void {
    app.post('/v1/home/economics/period', {
        preHandler: [app.authenticate], attachValidation: true,
        schema: { body: HomeEconomicsPeriodInputV1Schema,
            response: { 200: HomeEconomicsPeriodV1Schema, 400: errorSchema, 403: errorSchema, 404: errorSchema } },
        config: { rateLimit: resolveApiHotEndpointRateLimit(env, 'account.settings') },
    }, async (request, reply) => {
        if (request.validationError || request.body.toDay <= request.body.fromDay) {
            return await reply.code(400).send({ error: 'invalid_home_input' });
        }
        const authorized = await inReadSnapshot(async tx => (await authorizeHomeGovernanceMutationInTx(tx, {
            actorAccountId: request.userId, request: { operation: 'manage_home_settings' },
        })).status !== 'rejected', { singleStatementRead: true });
        if (!authorized) return await reply.code(403).send({ error: 'home_governance_forbidden' });
        const effectiveEnv = await readHomeEffectiveEnv({ env, request });
        if (!isServerFeatureEnabledForRequest('plans', effectiveEnv)) {
            return await reply.code(404).send({ error: 'not_found' });
        }
        return await reply.send(await readOperatorEconomicsPeriod(effectiveEnv,
            request.body.fromDay, request.body.toDay, request.body.accountId));
    });
}
