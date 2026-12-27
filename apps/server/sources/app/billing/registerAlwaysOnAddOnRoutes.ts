import { z } from 'zod/mini';

import { ALWAYS_ON_ADD_ON_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
    AlwaysOnAddOnSetFailureV1Schema, AlwaysOnAddOnSetInputV1Schema, AlwaysOnAddOnSetResultV1Schema,
} from '@happier-dev/protocol/plans/accountPlanV1';

import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import type { Fastify } from '@/app/api/types';
import { PresentUserRequiredResponseSchema, requirePresentUser } from '@/app/api/utils/requirePresentUser';
import { isServerFeatureEnabledForRequest, readHomeEffectiveEnv } from '@/app/features/catalog/serverFeatureGate';
import { acceptHostedTermsOptInInTx, HostedTermsOptInRequiredError } from '@/app/legal/termsAcceptance';
import { resolveLimitTable } from '@/app/plans/accountLimits';
import type { PendingAlwaysOnAddOnChange } from '@/app/plans/alwaysOnAddOnChange';
import { DEFAULT_PLAN_RETURN_URL } from '@/app/plans/planReturnUrl';
import { log } from '@/utils/logging/log';

import { admitPolarAddOnChange, beginPolarAddOnChange, completePolarAddOnChange, finishPolarAddOnPreflight } from './polarAddOnChange';
import { PolarRequestError, type createPolarClient } from './polarClient';
import { readPolarAddOnSubscription } from './reconcileBilling';

export function registerAlwaysOnAddOnRoutes(app: Fastify, input: Readonly<{
    env?: NodeJS.ProcessEnv;
    polar: ReturnType<typeof createPolarClient>;
}>): void {
    app.post(homeDomainActionPathForMethod(ALWAYS_ON_ADD_ON_SET_ACTION_ID_V1, 'POST'), {
        preHandler: [app.authenticate, requirePresentUser],
        schema: {
            body: AlwaysOnAddOnSetInputV1Schema,
            response: {
                200: AlwaysOnAddOnSetResultV1Schema, 402: z.object({ error: z.literal('payment_failed') }),
                403: PresentUserRequiredResponseSchema,
                409: AlwaysOnAddOnSetFailureV1Schema, 502: AlwaysOnAddOnSetFailureV1Schema,
            },
        },
    }, async (request, reply) => {
        const accountId = request.userId;
        const { addOn, units, termsAcceptance } = request.body;
        const env = await readHomeEffectiveEnv({ env: input.env, request });
        const table = resolveLimitTable(env);
        const unavailable = { ok: false, error: 'always_on_unavailable' } as const;
        if (!table.ok || !table.config?.alwaysOn) return reply.code(409).send(unavailable);
        const addOns = table.config.alwaysOn;
        const pending = { ok: false, error: 'add_on_change_pending' } as const;
        const providerUnavailable = { ok: false, error: 'provider_unavailable' } as const;
        const { polar } = input;
        const productId = addOns[addOn].polarProductId;
        let preflightId: string | undefined;
        let admitted = false;
        try {
            const begun = await beginPolarAddOnChange({ accountId, addOn, productId, units, table });
            if (begun.kind === 'unavailable') return reply.code(409).send(unavailable);
            if (begun.kind === 'pending') return reply.code(409).send(pending);
            if (begun.kind === 'preflight') preflightId = begun.id;
            else admitted = true;

            // Both the fresh read and the verified provider effects are outside the DB lock.
            const subscriptions = await polar.listSubscriptionsForRef(accountId, 'units');
            let change: PendingAlwaysOnAddOnChange;
            if (begun.kind === 'resume') {
                change = begun.change;
            } else {
                const subscription = readPolarAddOnSubscription(subscriptions, productId);
                if (subscription === null) return reply.code(409).send(unavailable);
                const decision = await admitPolarAddOnChange({
                    id: begun.id, accountId, table, subscription,
                    increasesOffered: isServerFeatureEnabledForRequest('plans', env),
                    acceptIncreaseInTx: tx => acceptHostedTermsOptInInTx(tx, {
                        accountId, context: 'always_on', acceptance: termsAcceptance, env,
                    }),
                });
                switch (decision.kind) {
                    case 'pending': return reply.code(409).send(pending);
                    case 'unavailable': return reply.code(409).send(unavailable);
                    case 'refused': return reply.code(409).send(decision.failure);
                    case 'checkout': {
                        const { url } = await polar.createCheckout({
                            accountId, productId: decision.productId, units, successUrl: DEFAULT_PLAN_RETURN_URL,
                        });
                        return reply.send({ ok: true, kind: 'checkout', url } as const);
                    }
                    case 'admitted': change = decision.change;
                }
            }
            admitted = true;
            const result = await completePolarAddOnChange({ addOns, polar, subscriptions, change });
            if (result === 'pending') return reply.code(409).send(pending);
            if (result === 'rejected') return reply.code(502).send(providerUnavailable);
            if (result === 'payment_failed') return reply.code(402).send({ error: result });
            return reply.send({ ok: true, kind: 'updated', units } as const);
        } catch (error) {
            if (error instanceof HostedTermsOptInRequiredError) return reply.code(409).send({ ok: false, error: 'terms_acceptance_required' });
            if (error instanceof PolarRequestError) {
                if (admitted) return reply.code(409).send(pending);
                return reply.code(502).send(providerUnavailable);
            }
            throw error;
        } finally {
            if (preflightId && !admitted) {
                await finishPolarAddOnPreflight(preflightId).catch(() => {
                    log({ module: 'billing', level: 'warn', accountId, addOn }, 'Could not discard supersedable add-on preflight');
                });
            }
        }
    });
}
