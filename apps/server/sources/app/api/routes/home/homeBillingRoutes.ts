import { HomeBillingPeopleListInputV1Schema, HomeBillingPeopleListResultV1Schema, HomeGovernanceErrorV1Schema, homeGovernanceErrorHttpStatusV1 } from '@happier-dev/protocol/home/governance';

import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { isServerFeatureEnabledForRequest } from '@/app/features/catalog/serverFeatureGate';
import { listHomeBillingPeopleInTx } from '@/app/home/governance/homeGovernanceService';
import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';
import { inReadSnapshot } from '@/storage/inTx';
import type { Fastify } from '../../types';

/** Billing administration enters through the canonical Home Action transport. */
export function registerHomeBillingRoutes(app: Fastify): void {
    app.post(homeDomainActionPathForMethod('home.billing.people.list', 'POST'), {
        preHandler: [app.authenticate],
        attachValidation: true,
        schema: {
            body: HomeBillingPeopleListInputV1Schema,
            response: {
                200: HomeBillingPeopleListResultV1Schema,
                400: HomeGovernanceErrorV1Schema,
                403: HomeGovernanceErrorV1Schema,
                404: HomeGovernanceErrorV1Schema,
                409: HomeGovernanceErrorV1Schema,
            },
        },
    }, async (request, reply) => {
        if (request.validationError) return await reply.code(400).send({ error: 'invalid_home_input' as const });
        const env = await readRequestHomeEnv(request);
        if (!isServerFeatureEnabledForRequest('plans', env)) return await reply.code(404).send({ error: 'home_plans_unavailable' as const });
        const outcome = await inReadSnapshot((tx) => listHomeBillingPeopleInTx(tx, {
            actorAccountId: request.userId,
            filter: request.body.filter,
            ...(request.body.cursor !== undefined ? { cursor: request.body.cursor } : {}),
            ...(request.body.limit !== undefined ? { limit: request.body.limit } : {}),
        }));
        if (outcome.status === 'rejected') return await reply.code(homeGovernanceErrorHttpStatusV1(outcome.code)).send({ error: outcome.code });
        return await reply.send(outcome.result);
    });
}
