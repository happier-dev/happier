import { HomeBillingResetTokenIssueInputV1Schema, HomeBillingResetTokenIssueResultV1Schema,
    HomeGovernanceErrorV1Schema, homeGovernanceErrorHttpStatusV1 } from '@happier-dev/protocol/home/governance';
import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { isServerFeatureEnabledForRequest } from '@/app/features/catalog/serverFeatureGate';
import { authorizeHomeBillingPersonInTx } from '@/app/home/governance/homeGovernanceService';
import { recordHomeAdministrationEventInTx } from '@/app/home/audit/homeAdministrationEvents';
import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';
import { issueUsageResetTokenInTx, RESETTABLE_USAGE_METRICS, usageResetRequestId,
    type ResettableUsageMetric } from '@/app/plans/usageGrants';
import { inTx } from '@/storage/inTx';
import type { Fastify } from '../../types';

function isResettableUsageMetric(meter: string): meter is ResettableUsageMetric {
    return (RESETTABLE_USAGE_METRICS as readonly string[]).includes(meter);
}

/** Issue an Account-bound reset token; only its hash and secret-free audit detail persist. */
export function registerHomeBillingResetTokenRoutes(app: Fastify): void {
    app.post(homeDomainActionPathForMethod('home.billing.reset.token.issue', 'POST'), {
        preHandler: [app.authenticate], attachValidation: true,
        schema: { body: HomeBillingResetTokenIssueInputV1Schema, response: {
            200: HomeBillingResetTokenIssueResultV1Schema,
            400: HomeGovernanceErrorV1Schema,
            403: HomeGovernanceErrorV1Schema,
            404: HomeGovernanceErrorV1Schema,
            409: HomeGovernanceErrorV1Schema,
            503: HomeGovernanceErrorV1Schema,
        } },
    }, async (request, reply) => {
        if (request.validationError || !isResettableUsageMetric(request.body.meter)) {
            return await reply.code(400).send({ error: 'invalid_home_input' as const });
        }
        const { meter } = request.body;
        const env = await readRequestHomeEnv(request);
        if (!isServerFeatureEnabledForRequest('plans.paid', env)) {
            return await reply.code(404).send({ error: 'home_plans_unavailable' as const });
        }
        const { accountId, amount, reason, key } = request.body;
        const outcome = await inTx(async tx => {
            const authorized = await authorizeHomeBillingPersonInTx(tx, {
                actorAccountId: request.userId, accountId,
            });
            if (authorized.status === 'rejected') return authorized;
            const issued = await issueUsageResetTokenInTx(tx, {
                accountId: authorized.result.accountId, meter, amount, now: new Date(),
                requestId: usageResetRequestId('token', request.userId, authorized.result.accountId, key),
            });
            if (issued.token === undefined) return { status: 'ok' as const, result: { grantId: issued.grantId } };
            await recordHomeAdministrationEventInTx(tx, {
                actor: { kind: 'account', accountId: request.userId },
                target: { kind: 'account', id: authorized.result.accountId },
                detail: { action: 'billing.reset.token.issue', summary: {
                    meter, amount, reason, grantId: issued.grantId,
                } },
            });
            return { status: 'ok' as const, result: {
                token: issued.token, grantId: issued.grantId,
                claimExpiresAt: issued.claimExpiresAt.getTime(),
            } };
        });
        if (outcome.status === 'rejected') {
            return await reply.code(homeGovernanceErrorHttpStatusV1(outcome.code)).send({ error: outcome.code });
        }
        return await reply.header('Cache-Control', 'no-store').send(outcome.result);
    });
}
