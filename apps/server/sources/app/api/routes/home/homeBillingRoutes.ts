import { z } from "zod/mini";
import { HomeBillingPeopleListInputV1Schema, HomeBillingPeopleListResultV1Schema, HomeBillingQueueListInputV1Schema, HomeBillingQueueListResultV1Schema, HomeBillingPersonGetInputV1Schema, HomeBillingPersonGetResultV1Schema, HomeBillingPlanSetInputV1Schema, HomeBillingPlanSetResultV1Schema, HomeBillingPlanCancelInputV1Schema, HomeBillingPlanCancelResultV1Schema, type HomeBillingPlanCancelResultV1, HomeBillingCreditsAdjustInputV1Schema, HomeBillingCreditsAdjustResultV1Schema, HOME_BILLING_QUEUE_LIST_ACTION_ID_V1, HOME_BILLING_RESYNC_ACTION_ID_V1, HomeBillingResyncActionInputV1Schema, HomeBillingResyncActionResultV1Schema, HomeBillingResetGrantInputV1Schema, HomeBillingResetGrantResultV1Schema, HomeBillingBulkInputV1Schema, HomeBillingBulkApplyInputV1Schema, HomeBillingBulkPreviewResultV1Schema, HomeBillingBulkApplyResultV1Schema, HomeGovernanceErrorV1Schema, homeGovernanceErrorHttpStatusV1 } from '@happier-dev/protocol/home/governance';

import { PresentUserRequiredResponseSchema } from '@/app/api/utils/requirePresentUser';
import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { isServerFeatureEnabledForRequest } from '@/app/features/catalog/serverFeatureGate';
import { adjustHomeBillingCreditsInTx, applyHomeBillingBulk, grantHomeBillingResetInTx, listHomeBillingPeopleInTx, listHomeBillingQueueInTx, prepareHomeBillingPlanCancellationInTx, prepareHomeBillingPlanSetInTx, previewHomeBillingBulkInTx, readHomeBillingPersonInTx } from '@/app/home/governance/homeGovernanceService';
import { cancelPolarAccountPlanSubscription, changePolarAccountPlanSubscription, readPolarAccountPlanRevocation } from '@/app/billing/accountPlanSubscription';
import { createPolarClient, PolarChangeUnconfirmedError, PolarRequestError } from '@/app/billing/polarClient';
import { createRevenueCatClient, RevenueCatRequestError } from '@/app/billing/revenueCatClient';
import { readBillingConfig } from '@/app/billing/readBillingConfig';
import { readPlansConfig } from '@/app/plans/plansConfig';
import { reconcileBillingForRef } from '@/app/billing/reconcileBilling';
import { resyncHomeBilling } from '@/app/home/governance/resyncHomeBilling';
import { refundLastVerifiedPolarOrder } from '@/app/billing/refundLastPolarOrder';
import { recordHomeAdministrationEventInTx } from '@/app/home/audit/homeAdministrationEvents';
import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import type { Fastify } from '../../types';

function polarMutationError(error: PolarRequestError) {
    const status = error.status;
    if (status !== null && status >= 400 && status < 500) {
        return { statusCode: status === 402 ? 402 as const : 409 as const,
            body: { error: 'home_billing_provider_rejected' as const, providerStatus: status } };
    }
    return { statusCode: 503 as const, body: { error: 'home_billing_provider_unavailable' as const } };
}

/** Returns whether Home still needs a provider read after a Polar plan operation. */
async function reconcileHomePolarBilling(accountId: string, { billingConfig, env, polar }: Readonly<{
    billingConfig: ReturnType<typeof readBillingConfig>;
    env: NodeJS.ProcessEnv;
    polar: ReturnType<typeof createPolarClient>;
}>, markUnverifiedOnProviderError = false): Promise<boolean> {
    try {
        const revenueCat = billingConfig.revenueCat ? createRevenueCatClient(billingConfig.revenueCat.secret) : null;
        const reconciled = await reconcileBillingForRef(accountId, { env, polar, revenueCat, markUnverifiedOnProviderError });
        return reconciled.providerRecoveryNeeded === true;
    } catch (error) {
        if (!(error instanceof PolarRequestError || error instanceof RevenueCatRequestError)) throw error;
        return true;
    }
}

const billingReadForbiddenResponse = z.union([HomeGovernanceErrorV1Schema, PresentUserRequiredResponseSchema]);

/** Billing administration enters through the canonical Home Action transport. */
export function registerHomeBillingRoutes(app: Fastify): void {
    app.post(homeDomainActionPathForMethod(HOME_BILLING_QUEUE_LIST_ACTION_ID_V1, 'POST'), {
        preHandler: [app.authenticate], attachValidation: true,
        schema: {
            body: HomeBillingQueueListInputV1Schema,
            response: {
                200: HomeBillingQueueListResultV1Schema,
                400: HomeGovernanceErrorV1Schema,
                403: billingReadForbiddenResponse,
                404: HomeGovernanceErrorV1Schema,
                409: HomeGovernanceErrorV1Schema,
                503: HomeGovernanceErrorV1Schema,
            },
        },
    }, async (request, reply) => {
        if (request.validationError) return await reply.code(400).send({ error: 'invalid_home_input' as const });
        const env = await readRequestHomeEnv(request);
        if (!isServerFeatureEnabledForRequest('plans.paid', env)) return await reply.code(404).send({ error: 'home_plans_unavailable' as const });
        const outcome = await inReadSnapshot((tx) => listHomeBillingQueueInTx(tx, {
            actorAccountId: request.userId, env, now: new Date(), ...request.body,
        }));
        if (outcome.status === 'rejected') return await reply.code(homeGovernanceErrorHttpStatusV1(outcome.code)).send({ error: outcome.code });
        return await reply.send(outcome.result);
    });

    app.post(homeDomainActionPathForMethod('home.billing.credits.adjust', 'POST'), {
        preHandler: [app.authenticate], attachValidation: true,
        schema: {
            body: HomeBillingCreditsAdjustInputV1Schema,
            response: {
                200: HomeBillingCreditsAdjustResultV1Schema,
                400: HomeGovernanceErrorV1Schema,
                403: HomeGovernanceErrorV1Schema,
                404: HomeGovernanceErrorV1Schema,
                409: HomeGovernanceErrorV1Schema,
                503: HomeGovernanceErrorV1Schema,
            },
        },
    }, async (request, reply) => {
        if (request.validationError) return await reply.code(400).send({ error: 'invalid_home_input' as const });
        const env = await readRequestHomeEnv(request);
        if (!isServerFeatureEnabledForRequest('plans.paid', env)) return await reply.code(404).send({ error: 'home_plans_unavailable' as const });
        const outcome = await inTx((tx) => adjustHomeBillingCreditsInTx(tx, {
            actorAccountId: request.userId, ...request.body,
        }));
        if (outcome.status === 'rejected') return await reply.code(homeGovernanceErrorHttpStatusV1(outcome.code)).send({ error: outcome.code });
        return await reply.send(outcome.result);
    });

    app.post(homeDomainActionPathForMethod(HOME_BILLING_RESYNC_ACTION_ID_V1, 'POST'), {
        preHandler: [app.authenticate], attachValidation: true,
        schema: {
            body: HomeBillingResyncActionInputV1Schema,
            response: {
                200: HomeBillingResyncActionResultV1Schema,
                400: HomeGovernanceErrorV1Schema,
                403: HomeGovernanceErrorV1Schema,
                404: HomeGovernanceErrorV1Schema,
                409: HomeGovernanceErrorV1Schema,
                503: HomeGovernanceErrorV1Schema,
            },
        },
    }, async (request, reply) => {
        if (request.validationError) return await reply.code(400).send({ error: 'invalid_home_input' as const });
        const env = await readRequestHomeEnv(request);
        if (!isServerFeatureEnabledForRequest('plans.paid', env)) return await reply.code(404).send({ error: 'home_plans_unavailable' as const });
        const outcome = await resyncHomeBilling({ actorAccountId: request.userId, env, ...request.body });
        if (outcome.status === 'rejected') return await reply.code(homeGovernanceErrorHttpStatusV1(outcome.code)).send({ error: outcome.code });
        return await reply.send(outcome.result);
    });

    app.post(homeDomainActionPathForMethod('home.billing.people.get', 'POST'), {
        preHandler: [app.authenticate], attachValidation: true,
        schema: {
            body: HomeBillingPersonGetInputV1Schema,
            response: {
                200: HomeBillingPersonGetResultV1Schema,
                400: HomeGovernanceErrorV1Schema,
                403: billingReadForbiddenResponse,
                404: HomeGovernanceErrorV1Schema,
                409: HomeGovernanceErrorV1Schema,
                503: HomeGovernanceErrorV1Schema,
            },
        },
    }, async (request, reply) => {
        if (request.validationError) return await reply.code(400).send({ error: 'invalid_home_input' as const });
        const env = await readRequestHomeEnv(request);
        if (!isServerFeatureEnabledForRequest('plans.paid', env)) return await reply.code(404).send({ error: 'home_plans_unavailable' as const });
        const outcome = await inReadSnapshot((tx) => readHomeBillingPersonInTx(tx, {
            actorAccountId: request.userId, accountId: request.body.accountId, env, now: new Date(),
        }));
        if (outcome.status === 'rejected') return await reply.code(homeGovernanceErrorHttpStatusV1(outcome.code)).send({ error: outcome.code });
        return await reply.send(outcome.result);
    });

    app.post(homeDomainActionPathForMethod('home.billing.bulk.apply', 'POST'), {
        preHandler: [app.authenticate], attachValidation: true,
        schema: {
            body: HomeBillingBulkApplyInputV1Schema,
            response: {
                200: HomeBillingBulkApplyResultV1Schema,
                400: HomeGovernanceErrorV1Schema,
                403: HomeGovernanceErrorV1Schema,
                404: HomeGovernanceErrorV1Schema,
                409: HomeGovernanceErrorV1Schema,
                503: HomeGovernanceErrorV1Schema,
            },
        },
    }, async (request, reply) => {
        if (request.validationError) return await reply.code(400).send({ error: 'invalid_home_input' as const });
        const env = await readRequestHomeEnv(request);
        if (!isServerFeatureEnabledForRequest('plans.paid', env)) return await reply.code(404).send({ error: 'home_plans_unavailable' as const });
        const outcome = await applyHomeBillingBulk({ actorAccountId: request.userId,
            filter: request.body.filter, meter: request.body.grant.meter,
            amount: request.body.grant.amount, note: request.body.note,
            batchId: request.body.batchId,
            env, now: new Date(),
        });
        if (outcome.status === 'rejected') return await reply.code(homeGovernanceErrorHttpStatusV1(outcome.code)).send({ error: outcome.code });
        return await reply.send(outcome.result);
    });

    app.post(homeDomainActionPathForMethod('home.billing.plan.cancel', 'POST'), {
        preHandler: [app.authenticate], attachValidation: true,
        schema: {
            body: HomeBillingPlanCancelInputV1Schema,
            response: {
                200: HomeBillingPlanCancelResultV1Schema,
                400: HomeGovernanceErrorV1Schema,
                403: HomeGovernanceErrorV1Schema,
                404: HomeGovernanceErrorV1Schema,
                409: HomeGovernanceErrorV1Schema,
                402: HomeGovernanceErrorV1Schema,
                503: HomeGovernanceErrorV1Schema,
            },
        },
    }, async (request, reply) => {
        if (request.validationError) return await reply.code(400).send({ error: 'invalid_home_input' as const });
        const env = await readRequestHomeEnv(request);
        if (!isServerFeatureEnabledForRequest('plans.paid', env)) return await reply.code(404).send({ error: 'home_plans_unavailable' as const });
        const outcome = await inTx((tx) => prepareHomeBillingPlanCancellationInTx(tx, {
            actorAccountId: request.userId, ...request.body, env, now: new Date(),
        }));
        if (outcome.status === 'rejected') return await reply.code(homeGovernanceErrorHttpStatusV1(outcome.code)).send({ error: outcome.code });
        if (outcome.result.kind === 'polar') {
            const { accountId, retrySubscriptionId } = outcome.result;
            const config = readPlansConfig(env);
            const billingConfig = readBillingConfig(env);
            if (!config.ok || !config.config || !billingConfig.polar) {
                return await reply.code(503).send({ error: 'home_billing_provider_unavailable' as const });
            }
            const polar = createPolarClient(billingConfig.polar);
            const reconcile = (markUnverifiedOnProviderError = false) =>
                reconcileHomePolarBilling(accountId, { billingConfig, env, polar }, markUnverifiedOnProviderError);
            const planChanged = async () => {
                await reconcile();
                return await reply.code(409).send({ error: 'home_billing_plan_changed' as const });
            };
            const timing = request.body.timing ?? 'now';
            const deferredRefund = { status: 'refused', reason: 'provider_unavailable' } as const;
            const recordCancellation = (subscriptionId: string, refund: Extract<HomeBillingPlanCancelResultV1, { kind: 'polar' }>['refund']) =>
                inTx(tx => recordHomeAdministrationEventInTx(tx, {
                    actor: { kind: 'account', accountId: request.userId },
                    target: { kind: 'account', id: accountId },
                    detail: { action: 'billing.plan.cancel', summary: {
                        reason: request.body.reason, revoked: 0, subscriptionId, timing, refundStatus: refund.status,
                        ...(refund.status === 'refused' ? { refundReason: refund.reason } : {}),
                    } },
                }));
            let subscription: { subscriptionId: string; customerId: string | null };
            let revocationObserved = false;
            try {
                if (retrySubscriptionId) {
                    const observed = await readPolarAccountPlanRevocation(polar, accountId, retrySubscriptionId, config.config, env);
                    if (observed?.status === 'ended_normally') {
                        const refund = { status: 'refused', reason: 'ended_normally' } as const;
                        await recordCancellation(retrySubscriptionId, refund);
                        return await reply.send({ kind: 'polar' as const, subscriptionId: retrySubscriptionId, providerRecoveryNeeded: false, refund });
                    }
                    if (observed?.status !== 'revocation_observed') {
                        return await reply.code(409).send({ error: 'home_billing_provider_managed' as const });
                    }
                    subscription = observed;
                } else {
                    const mutation = await cancelPolarAccountPlanSubscription(polar, accountId,
                        config.config, timing, env, { subscriptionId: request.body.subscriptionId });
                    if (mutation.status === 'replaced') return await planChanged();
                    if (mutation.status === 'none' || mutation.status === 'ambiguous' || mutation.status === 'unrecognized') {
                        return await reply.code(409).send({ error: 'home_billing_provider_managed' as const });
                    }
                    subscription = mutation;
                    revocationObserved = mutation.status === 'revocation_observed';
                }
            } catch (error) {
                if (error instanceof PolarChangeUnconfirmedError) {
                    const { subscriptionId, refundLastOrder } = request.body;
                    if (timing === 'now' && refundLastOrder && subscriptionId) {
                        await recordCancellation(subscriptionId, deferredRefund);
                    }
                    await reconcile(true).catch((readError: unknown) => {
                        request.log.error({ errorType: readError instanceof Error ? readError.name : 'Error' }, 'Home billing read deferred');
                    });
                    return await reply.code(409).send({ error: 'plan_change_unconfirmed' as const });
                }
                if (error instanceof PolarRequestError) {
                    const refusal = polarMutationError(error);
                    return await reply.code(refusal.statusCode).send(refusal.body);
                }
                throw error;
            }
            // An observed end can open recovery for the requested refund. The operator explicitly retries the money movement.
            const refund = !request.body.refundLastOrder ? { status: 'not_requested' as const }
                : revocationObserved ? deferredRefund
                : await refundLastVerifiedPolarOrder({ accountId, subscriptionId: subscription.subscriptionId,
                    subscriptionCustomerId: subscription.customerId, polar });
            const duplicateRetry = retrySubscriptionId !== undefined
                && refund.status === 'refused' && refund.reason === 'attempt_already_started';
            // The retry that owns the refund writes its outcome. A duplicate cannot reopen the retry.
            if (!duplicateRetry) await recordCancellation(subscription.subscriptionId, refund);
            const providerRecoveryNeeded = await reconcile(true);
            return await reply.send({ kind: 'polar' as const, subscriptionId: subscription.subscriptionId, providerRecoveryNeeded, refund });
        }
        return await reply.send(outcome.result);
    });

    app.post(homeDomainActionPathForMethod('home.billing.plan.set', 'POST'), {
        preHandler: [app.authenticate], attachValidation: true,
        schema: {
            body: HomeBillingPlanSetInputV1Schema,
            response: {
                200: HomeBillingPlanSetResultV1Schema,
                400: HomeGovernanceErrorV1Schema,
                403: HomeGovernanceErrorV1Schema,
                404: HomeGovernanceErrorV1Schema,
                409: HomeGovernanceErrorV1Schema,
                402: HomeGovernanceErrorV1Schema,
                503: HomeGovernanceErrorV1Schema,
            },
        },
    }, async (request, reply) => {
        if (request.validationError) return await reply.code(400).send({ error: 'invalid_home_input' as const });
        const env = await readRequestHomeEnv(request);
        if (!isServerFeatureEnabledForRequest('plans.paid', env)) return await reply.code(404).send({ error: 'home_plans_unavailable' as const });
        const now = new Date();
        const outcome = await inTx((tx) => prepareHomeBillingPlanSetInTx(tx, {
            actorAccountId: request.userId, ...request.body, env, now,
        }));
        if (outcome.status === 'rejected') return await reply.code(homeGovernanceErrorHttpStatusV1(outcome.code)).send({ error: outcome.code });
        if (outcome.result.kind === 'polar') {
            const { accountId, effectiveAt } = outcome.result;
            const config = readPlansConfig(env);
            const plan = config.ok ? config.config?.plans.find((item) => item.id === request.body.planId) : null;
            const productId = plan?.prices.find((price) => price.interval === 'month')?.polarProductId;
            const billingConfig = readBillingConfig(env);
            const polarConfig = billingConfig.polar;
            if (!config.ok || !config.config || !productId || !polarConfig) {
                return await reply.code(503).send({ error: 'home_billing_provider_unavailable' as const });
            }
            const polar = createPolarClient(polarConfig);
            const reconcile = (markUnverifiedOnProviderError = false) =>
                reconcileHomePolarBilling(accountId, { billingConfig, env, polar }, markUnverifiedOnProviderError);
            const readback = (markUnverifiedOnProviderError = false) => reconcile(markUnverifiedOnProviderError).catch((error: unknown) => {
                request.log.error({ errorType: error instanceof Error ? error.name : 'Error' }, 'Home billing read deferred');
            });
            let mutation: Awaited<ReturnType<typeof changePolarAccountPlanSubscription>>;
            try {
                mutation = await changePolarAccountPlanSubscription(polar, accountId, config.config, productId, env,
                    { effectiveAt, reviewedSource: request.body.reviewedSource, mayRenew: true });
            } catch (error) {
                if (error instanceof PolarChangeUnconfirmedError) {
                    await readback(true);
                    return await reply.code(409).send({ error: 'plan_change_unconfirmed' as const });
                }
                if (error instanceof PolarRequestError) {
                    const refusal = polarMutationError(error);
                    return await reply.code(refusal.statusCode).send(refusal.body);
                }
                throw error;
            }
            if (mutation.status === 'plan_changed' || mutation.status === 'none') {
                await readback();
                return await reply.code(409).send({ error: 'home_billing_plan_changed' as const });
            }
            if (mutation.status !== 'changed' && mutation.status !== 'unchanged') {
                return await reply.code(409).send({ error: 'home_billing_provider_managed' as const });
            }
            const providerRecoveryNeeded = await reconcile(true);
            await inTx((tx) => recordHomeAdministrationEventInTx(tx, {
                actor: { kind: 'account', accountId: request.userId },
                target: { kind: 'account', id: accountId },
                detail: { action: 'billing.plan.set', summary: {
                    planId: request.body.planId, reason: request.body.reason, subscriptionId: mutation.subscriptionId,
                    effectiveAt,
                } },
            }));
            return await reply.send({ kind: 'polar' as const, subscriptionId: mutation.subscriptionId, providerRecoveryNeeded });
        }
        return await reply.send(outcome.result);
    });

    app.post(homeDomainActionPathForMethod('home.billing.bulk.preview', 'POST'), {
        preHandler: [app.authenticate], attachValidation: true,
        schema: {
            body: HomeBillingBulkInputV1Schema,
            response: {
                200: HomeBillingBulkPreviewResultV1Schema,
                400: HomeGovernanceErrorV1Schema,
                403: HomeGovernanceErrorV1Schema,
                404: HomeGovernanceErrorV1Schema,
                409: HomeGovernanceErrorV1Schema,
                503: HomeGovernanceErrorV1Schema,
            },
        },
    }, async (request, reply) => {
        if (request.validationError) return await reply.code(400).send({ error: 'invalid_home_input' as const });
        const env = await readRequestHomeEnv(request);
        if (!isServerFeatureEnabledForRequest('plans.paid', env)) return await reply.code(404).send({ error: 'home_plans_unavailable' as const });
        const outcome = await inReadSnapshot((tx) => previewHomeBillingBulkInTx(tx, {
            actorAccountId: request.userId, filter: request.body.filter, meter: request.body.grant.meter,
            env, now: new Date(),
        }));
        if (outcome.status === 'rejected') return await reply.code(homeGovernanceErrorHttpStatusV1(outcome.code)).send({ error: outcome.code });
        return await reply.send(outcome.result);
    });

    app.post(homeDomainActionPathForMethod('home.billing.reset.grant', 'POST'), {
        preHandler: [app.authenticate], attachValidation: true,
        schema: {
            body: HomeBillingResetGrantInputV1Schema,
            response: {
                200: HomeBillingResetGrantResultV1Schema,
                400: HomeGovernanceErrorV1Schema,
                403: HomeGovernanceErrorV1Schema,
                404: HomeGovernanceErrorV1Schema,
                409: HomeGovernanceErrorV1Schema,
                503: HomeGovernanceErrorV1Schema,
            },
        },
    }, async (request, reply) => {
        if (request.validationError) return await reply.code(400).send({ error: 'invalid_home_input' as const });
        const env = await readRequestHomeEnv(request);
        if (!isServerFeatureEnabledForRequest('plans.paid', env)) return await reply.code(404).send({ error: 'home_plans_unavailable' as const });
        const outcome = await inTx((tx) => grantHomeBillingResetInTx(tx, {
            actorAccountId: request.userId, ...request.body, env, now: new Date(),
        }));
        if (outcome.status === 'rejected') return await reply.code(homeGovernanceErrorHttpStatusV1(outcome.code)).send({ error: outcome.code });
        return await reply.send(outcome.result);
    });

    app.post(homeDomainActionPathForMethod('home.billing.people.list', 'POST'), {
        preHandler: [app.authenticate],
        attachValidation: true,
        schema: {
            body: HomeBillingPeopleListInputV1Schema,
            response: {
                200: HomeBillingPeopleListResultV1Schema,
                400: HomeGovernanceErrorV1Schema,
                403: billingReadForbiddenResponse,
                404: HomeGovernanceErrorV1Schema,
                409: HomeGovernanceErrorV1Schema,
                503: HomeGovernanceErrorV1Schema,
            },
        },
    }, async (request, reply) => {
        if (request.validationError) return await reply.code(400).send({ error: 'invalid_home_input' as const });
        const env = await readRequestHomeEnv(request);
        if (!isServerFeatureEnabledForRequest('plans.paid', env)) return await reply.code(404).send({ error: 'home_plans_unavailable' as const });
        const outcome = await inReadSnapshot((tx) => listHomeBillingPeopleInTx(tx, {
            actorAccountId: request.userId,
            filter: request.body.filter,
            env, now: new Date(),
            ...(request.body.cursor !== undefined ? { cursor: request.body.cursor } : {}),
            ...(request.body.limit !== undefined ? { limit: request.body.limit } : {}),
        }));
        if (outcome.status === 'rejected') return await reply.code(homeGovernanceErrorHttpStatusV1(outcome.code)).send({ error: outcome.code });
        return await reply.send({ ...outcome.result, items: [...outcome.result.items] });
    });
}
