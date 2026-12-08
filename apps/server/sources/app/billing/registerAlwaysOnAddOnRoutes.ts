import { ALWAYS_ON_ADD_ON_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
    AlwaysOnAddOnSetFailureV1Schema, AlwaysOnAddOnSetInputV1Schema, AlwaysOnAddOnSetResultV1Schema,
} from '@happier-dev/protocol/plans/accountPlanV1';

import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import type { Fastify } from '@/app/api/types';
import { PresentUserRequiredResponseSchema, requirePresentUser } from '@/app/api/utils/requirePresentUser';
import { readHomeEffectiveEnv } from '@/app/features/catalog/serverFeatureGate';
import { acceptHostedTermsOptInInTx, HostedTermsOptInRequiredError } from '@/app/legal/termsAcceptance';
import { resolveLimitTable } from '@/app/plans/accountLimits';
import {
    alwaysOnLimitFailure, alwaysOnUnitsPerPack, countAccountManagedServersInTx, countAccountServerMonitorsInTx,
    readAccountAlwaysOnCapacityInTx,
} from '@/app/plans/accountPlanEntitlement';
import { DEFAULT_PLAN_RETURN_URL } from '@/app/plans/planReturnUrl';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { readTransactionDatabaseTime } from '@/storage/transactionDatabaseTime';

import { PolarRequestError, type createPolarClient } from './polarClient';
import { syncPolarSubscriptionUnits } from './polarSubscriptionQuantity';
import { applyConfirmedPolarAddOnDecrease, readPolarAddOnSubscription } from './reconcileBilling';

export function registerAlwaysOnAddOnRoutes(app: Fastify, input: Readonly<{
    env?: NodeJS.ProcessEnv;
    polar: ReturnType<typeof createPolarClient>;
}>): void {
    app.post(homeDomainActionPathForMethod(ALWAYS_ON_ADD_ON_SET_ACTION_ID_V1, 'POST'), {
        preHandler: [app.authenticate, requirePresentUser],
        schema: {
            body: AlwaysOnAddOnSetInputV1Schema,
            response: {
                200: AlwaysOnAddOnSetResultV1Schema, 403: PresentUserRequiredResponseSchema,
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
        try {
            const capacity = await inReadSnapshot(async tx =>
                await readAccountAlwaysOnCapacityInTx(tx, accountId, table, await readTransactionDatabaseTime(tx)));
            if (!capacity || (capacity.status !== 'active' && units > 0)) return reply.code(409).send(unavailable);
            const allowance = capacity[addOn];
            const { polarProductId: productId } = addOns[addOn];
            // Keep Polar HTTP calls outside the DB capacity lock.
            const subscription = readPolarAddOnSubscription(await input.polar.listSubscriptionsForRef(accountId, 'units'), productId);
            if (subscription === null) return reply.code(409).send(unavailable);
            if (units > (subscription?.units ?? 0)) {
                await inTx(tx => acceptHostedTermsOptInInTx(tx, {
                    accountId, context: 'always_on', acceptance: termsAcceptance, env,
                }));
            }
            const decrease = units < Math.max(subscription?.units ?? 0, allowance.addOnUnits);
            if (decrease) {
                const limitFailure = await inReadSnapshot(async tx => {
                    const active = await (addOn === 'managedServers' ? countAccountManagedServersInTx(tx, accountId)
                        : countAccountServerMonitorsInTx(tx, accountId));
                    return (allowance.included ?? 0) + units * alwaysOnUnitsPerPack(addOn) < active
                        ? alwaysOnLimitFailure(capacity, addOn, active) : null;
                }, { singleStatementRead: true });
                if (limitFailure) return reply.code(409).send(limitFailure);
            }
            if (!subscription && units > 0) {
                const url = await input.polar.createCheckout({ accountId, productId, units,
                    successUrl: DEFAULT_PLAN_RETURN_URL });
                return reply.send({ ok: true, kind: 'checkout', url } as const);
            }
            let verifiedUnits = subscription?.units ?? 0;
            if (subscription && units === 0) {
                for (const subscriptionId of [subscription.id, ...subscription.duplicateIds]) {
                    await input.polar.revokeSubscription(subscriptionId);
                }
                verifiedUnits = 0;
            } else if (subscription) {
                verifiedUnits = await syncPolarSubscriptionUnits(input.polar, { id: subscription.id, units: subscription.primaryUnits }, units);
                if (verifiedUnits !== units) return reply.code(502).send({ ok: false, error: 'provider_unavailable' });
                for (const duplicateId of subscription.duplicateIds) {
                    await input.polar.revokeSubscription(duplicateId);
                }
            }
            // Only signed webhook readback can raise capacity. Apply confirmed reductions
            // here under the capacity lock so another admission cannot consume the old allowance.
            if (decrease) await applyConfirmedPolarAddOnDecrease({ accountId, addOns, addOn, units: verifiedUnits });
            return reply.send({ ok: true, kind: 'updated', units: verifiedUnits } as const);
        } catch (error) {
            if (error instanceof HostedTermsOptInRequiredError) return reply.code(409).send({ ok: false, error: 'terms_acceptance_required' });
            if (error instanceof PolarRequestError) return reply.code(502).send({ ok: false, error: 'provider_unavailable' });
            throw error;
        }
    });
}
