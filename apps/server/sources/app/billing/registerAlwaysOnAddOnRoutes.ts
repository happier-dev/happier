import { ALWAYS_ON_ADD_ON_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
    AlwaysOnAddOnSetFailureV1Schema, AlwaysOnAddOnSetInputV1Schema, AlwaysOnAddOnSetResultV1Schema,
} from '@happier-dev/protocol/plans/accountPlanV1';

import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import type { Fastify } from '@/app/api/types';
import { PresentUserRequiredResponseSchema, requirePresentUser } from '@/app/api/utils/requirePresentUser';
import { readHomeEffectiveEnv } from '@/app/features/catalog/serverFeatureGate';
import {
    lockAlwaysOnCapacityInTx, readAccountPlanAddOnsInTx, writeVerifiedAccountPlanAddOnsInTx,
} from '@/app/plans/accountPlanAddOns';
import { resolveLimitTable } from '@/app/plans/accountLimits';
import {
    alwaysOnLimitFailure, alwaysOnUnitsPerPack, countAccountManagedServersInTx, countAccountServerMonitorsInTx,
    readAccountAlwaysOnCapacityInTx,
} from '@/app/plans/accountPlanEntitlement';
import { DEFAULT_PLAN_RETURN_URL } from '@/app/plans/planReturnUrl';
import { markAccountChangedForPlanInTx } from '@/app/plans/accountPlanState';
import { inTx } from '@/storage/inTx';
import { readTransactionDatabaseTime } from '@/storage/transactionDatabaseTime';

import { PolarRequestError, type createPolarClient } from './polarClient';
import { syncPolarSubscriptionUnits } from './polarSubscriptionQuantity';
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
                200: AlwaysOnAddOnSetResultV1Schema, 403: PresentUserRequiredResponseSchema,
                409: AlwaysOnAddOnSetFailureV1Schema, 502: AlwaysOnAddOnSetFailureV1Schema,
            },
        },
    }, async (request, reply) => {
        const accountId = request.userId;
        const { addOn, units } = request.body;
        const table = resolveLimitTable(await readHomeEffectiveEnv({ env: input.env, request }));
        const unavailable = { ok: false, error: 'always_on_unavailable' } as const;
        if (!table.ok || !table.config?.alwaysOn) return reply.code(409).send(unavailable);
        const addOns = table.config.alwaysOn;
        try {
            const capacity = await inTx(async tx =>
                await readAccountAlwaysOnCapacityInTx(tx, accountId, table, await readTransactionDatabaseTime(tx)));
            if (!capacity || (capacity.status !== 'active' && units > 0)) return reply.code(409).send(unavailable);
            const allowance = capacity[addOn];
            const { polarProductId: productId } = addOns[addOn];
            // Keep Polar HTTP calls outside the DB capacity lock.
            const subscription = readPolarAddOnSubscription(await input.polar.listSubscriptionsForRef(accountId, 'units'), productId);
            if (subscription === null) return reply.code(409).send(unavailable);
            if (units < Math.max(subscription?.units ?? 0, allowance.addOnUnits)) {
                const limitFailure = await inTx(async tx => {
                    const active = await (addOn === 'managedServers' ? countAccountManagedServersInTx(tx, accountId)
                        : countAccountServerMonitorsInTx(tx, accountId));
                    return (allowance.included ?? 0) + units * alwaysOnUnitsPerPack(addOn) < active
                        ? alwaysOnLimitFailure(capacity, addOn, active) : null;
                });
                if (limitFailure) return reply.code(409).send(limitFailure);
            }
            if (!subscription && units > 0) {
                const url = await input.polar.createCheckout({ accountId, productId, units, successUrl: DEFAULT_PLAN_RETURN_URL });
                return reply.send({ ok: true, kind: 'checkout', url } as const);
            }
            let verifiedUnits = subscription?.units ?? 0;
            if (subscription && units === 0) {
                for (const subscriptionId of [subscription.id, ...subscription.duplicateIds]) {
                    await input.polar.revokeSubscription(subscriptionId);
                }
                verifiedUnits = 0;
            } else if (subscription) {
                verifiedUnits = await syncPolarSubscriptionUnits(input.polar, subscription, units);
                for (const duplicateId of subscription.duplicateIds) {
                    await input.polar.revokeSubscription(duplicateId);
                }
            }
            // Only signed webhook readback can raise capacity. Apply confirmed reductions
            // here under the capacity lock so another admission cannot consume the old allowance.
            if (verifiedUnits < allowance.addOnUnits) {
                await inTx(async tx => {
                    await lockAlwaysOnCapacityInTx(tx, [accountId]);
                    const readback = await readAccountPlanAddOnsInTx(tx, accountId, addOns);
                    if (verifiedUnits < (readback[addOn]?.units ?? 0)) {
                        const changed = await writeVerifiedAccountPlanAddOnsInTx(tx, accountId, {
                            ...readback, [addOn]: verifiedUnits === 0 ? null : { productId, units: verifiedUnits },
                        });
                        if (changed) await markAccountChangedForPlanInTx(tx, accountId);
                    }
                });
            }
            return reply.send({ ok: true, kind: 'updated', units: verifiedUnits } as const);
        } catch (error) {
            if (error instanceof PolarRequestError) return reply.code(502).send({ ok: false, error: 'provider_unavailable' });
            throw error;
        }
    });
}
