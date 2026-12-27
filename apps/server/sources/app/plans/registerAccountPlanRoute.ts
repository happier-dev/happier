import { AccountPlanResponseV1Schema, readServerEnabledBit } from "@happier-dev/protocol";
import { ACCOUNT_PLAN_GET_ACTION_ID } from "@happier-dev/protocol/actions/actionIds";
import { evaluateApiTokenGrantV1 } from "@happier-dev/protocol/auth/apiTokenGrant";
import { AccountPlanUnavailableV1Schema, PlanResetRedeemByGrantInputV1Schema, PlanResetRedeemResultV1Schema, withoutHostedVoiceQuotaAllowance } from '@happier-dev/protocol/plans/accountPlanV1';
import { z } from "zod/mini";

import type { Fastify } from "@/app/api/types";
import { resolveServerFeaturesForGating } from "@/app/features/catalog/serverFeatureGate";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import { readRequestHomeEnv } from "@/app/home/settings/requestHomeEnv";
import { readDeploymentCredentialCustody } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';

import { readAccountPlanInTx, readAccountPlanQuotaInTx } from "./readAccountPlan";
import { redeemUsageResetTokenInTx } from './usageGrants';

/**
 * `GET /v1/account/plan`: the session's plan, limits, usage, supporter facts and offers.
 * 404 with the Home's deployment custody offer when both `plans` and `supporter` are off.
 * Read on page open and on the plan change hint only; never at boot, never polled.
 */
export function registerAccountPlanRoute(app: Fastify): void {
    app.get("/v1/account/plan", {
        preHandler: app.authenticate,
        config: { allowApiToken: true, allowScopedApiToken: true },
        schema: {
            querystring: z.object({ includeQuota: z.optional(z.literal('1')) }),
            response: {
                200: AccountPlanResponseV1Schema,
                403: z.object({ error: z.string() }),
                404: AccountPlanUnavailableV1Schema,
            },
        },
    }, async (request, reply) => {
        const pat = request.apiTokenPrincipal;
        if (pat && (request.query.includeQuota === '1' || !evaluateApiTokenGrantV1({
            grant: pat.grant,
            actionId: ACCOUNT_PLAN_GET_ACTION_ID,
        }).ok)) return reply.code(403).send({ error: 'credential_scope_denied' });
        const env = await readRequestHomeEnv(request);
        const features = resolveServerFeaturesForGating(env);
        const bits = {
            plans: readServerEnabledBit(features, "plans") === true,
            supporter: readServerEnabledBit(features, "supporter") === true,
            hostedVoice: readServerEnabledBit(features, "voice.happierVoice") === true,
        };
        if (!bits.plans && !bits.supporter) return reply.code(404).send({
            error: "not_found", offers: { deploymentCredentialCustody: readDeploymentCredentialCustody() },
        });
        const response = await inReadSnapshot(tx => readAccountPlanInTx(tx, {
            accountId: request.userId, env, bits,
            includeQuota: request.query.includeQuota === '1',
        }));
        if (!response) return reply.code(404).send({ error: "not_found" });
        return reply.send(response);
    });

    app.post('/v1/account/plan/resets/redeem', {
        preHandler: app.authenticate,
        schema: {
            body: z.union([
                z.strictObject({ token: z.string().check(z.minLength(1)) }),
                PlanResetRedeemByGrantInputV1Schema,
            ]),
            response: {
                200: PlanResetRedeemResultV1Schema,
                404: z.object({ error: z.literal('reset_token_not_found') }),
                409: z.object({ error: z.literal('reset_meter_team_paid') }),
                410: z.object({ error: z.literal('reset_token_expired') }),
                503: z.object({ error: z.literal('plan_config_unavailable') }),
            },
        },
    }, async (request, reply) => {
        const env = await readRequestHomeEnv(request);
        const features = resolveServerFeaturesForGating(env);
        if (readServerEnabledBit(features, 'plans') !== true) {
            return reply.code(404).send({ error: 'reset_token_not_found' });
        }
        const result = await inTx(tx => redeemUsageResetTokenInTx(tx, {
            accountId: request.userId, ...request.body, env, now: new Date(),
        }));
        if (!result.ok) {
            if (result.error === 'plan_config_unavailable') return reply.code(503).send({ error: result.error });
            if (result.error === 'reset_meter_team_paid') return reply.code(409).send({ error: result.error });
            if (result.error === 'reset_token_expired') return reply.code(410).send({ error: result.error });
            return reply.code(404).send({ error: result.error });
        }
        const receipt = { amount: result.amount, meter: result.meter,
            period: result.period, expiresAt: result.expiresAt.toISOString() };
        if (!('grantId' in request.body) || request.authAuthority !== 'present_user'
            || request.externalActionExecutionAuthorized) return reply.send(receipt);

        try {
            const quota = await inReadSnapshot(tx => readAccountPlanQuotaInTx(tx, {
                accountId: request.userId, env, now: new Date(),
            }));
            if (!quota) return reply.send(receipt);
            return reply.send({ ...receipt, quota: readServerEnabledBit(features, 'voice.happierVoice') === true
                ? quota : withoutHostedVoiceQuotaAllowance(quota) });
        } catch {
            request.log.warn('Account quota projection failed after reset redemption');
            return reply.send(receipt);
        }
    });
}
