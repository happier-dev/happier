import {
    HOME_ECONOMICS_OVERVIEW_READ_ACTION_ID_V1,
    HOME_ECONOMICS_ANALYSIS_READ_ACTION_ID_V1,
    HOME_ECONOMICS_CSV_EXPORT_ACTION_ID_V1,
    HOME_ECONOMICS_PERIOD_READ_ACTION_ID_V1,
    HOME_ECONOMICS_RATES_READ_ACTION_ID_V1,
    HOME_ECONOMICS_RATES_APPLY_ACTION_ID_V1,
    HOME_ECONOMICS_FIXED_COSTS_READ_ACTION_ID_V1,
    HOME_ECONOMICS_FIXED_COSTS_APPLY_ACTION_ID_V1,
} from '@happier-dev/protocol/home/governance';
import { HomeEconomicsCsvInputV1Schema, HomeEconomicsCsvV1Schema, HomeEconomicsOverviewInputV1Schema, HomeEconomicsOverviewV1Schema,
    HomeEconomicsAnalysisInputV1Schema, HomeEconomicsAnalysisV1Schema,
    HomeEconomicsPeriodInputV1Schema, HomeEconomicsPeriodV1Schema, HomeEconomicsRatesApplyInputV1Schema,
    HomeEconomicsRatesReadInputV1Schema, HomeEconomicsRatesV1Schema, HomeEconomicsFixedCostsReadInputV1Schema,
    HomeEconomicsFixedCostsV1Schema, HomeEconomicsFixedCostsApplyInputV1Schema,
    HomeEconomicsFixedCostsApplyResultV1Schema } from '@happier-dev/protocol/home/economics';
import { z } from 'zod/mini';

import type { Fastify } from '@/app/api/types';
import type { FastifyRequest } from 'fastify';
import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { resolveApiHotEndpointRateLimit } from '@/app/api/utils/apiRateLimitCatalog';
import { isServerFeatureEnabledForRequest, readHomeEffectiveEnv } from '@/app/features/catalog/serverFeatureGate';
import { authorizeHomeGovernanceMutationInTx } from '@/app/home/governance/homeCapabilities';
import { inReadSnapshot } from '@/storage/inTx';

import { readOperatorEconomicsOverviewInTx, readOperatorEconomicsPeriodInTx } from './operatorEconomicsRead';
import { readHostedVoiceConversationUsage } from './operatorEconomicsVoice';
import { readOperatorEconomicsAnalysisInTx } from './operatorEconomicsAnalysis';
import { applyOperatorCostRates, readOperatorCostRateHistoryInTx } from './operatorCosts';
import { buildOperatorEconomicsCsv, buildOperatorEconomicsGroupCsv } from './operatorEconomicsCsv';
import { applyOperatorFixedCost, readOperatorFixedCostsInTx } from './operatorFixedCosts';
import type { Tx } from '@/storage/inTx';

const errorSchema = z.object({ error: z.string() });

/** Owner-only complete period source for the later Economics UI and CSV. */
export function registerHomeEconomicsRoutes(app: Fastify, env: NodeJS.ProcessEnv = process.env): void {
    const config = { rateLimit: resolveApiHotEndpointRateLimit(env, 'account.settings') };
    const responses = { 400: errorSchema, 403: errorSchema, 404: errorSchema };
    async function readEconomicsInSnapshot<T>(
        request: FastifyRequest,
        read: (tx: Tx, effectiveEnv: NodeJS.ProcessEnv) => Promise<T>,
    ) {
        const effectiveEnv = await readHomeEffectiveEnv({ env, request });
        const plansPaid = isServerFeatureEnabledForRequest('plans.paid', effectiveEnv);
        return await inReadSnapshot(async tx => {
            const authorized = (await authorizeHomeGovernanceMutationInTx(tx, {
                actorAccountId: request.userId, request: { operation: 'manage_home_settings' },
            })).status !== 'rejected';
            if (!authorized) return { status: 403, error: 'home_governance_forbidden' } as const;
            if (!plansPaid) return { status: 404, error: 'not_found' } as const;
            return { status: 200, value: await read(tx, effectiveEnv) } as const;
        });
    }
    app.post(homeDomainActionPathForMethod(HOME_ECONOMICS_PERIOD_READ_ACTION_ID_V1, 'POST'), {
        preHandler: [app.authenticate], attachValidation: true,
        schema: { body: HomeEconomicsPeriodInputV1Schema,
            response: { 200: HomeEconomicsPeriodV1Schema, ...responses } },
        config: { ...config, allowAdmittedRemoteMcpAction: true },
    }, async (request, reply) => {
        if (request.validationError || request.body.toDay <= request.body.fromDay) {
            return await reply.code(400).send({ error: 'invalid_home_input' });
        }
        const { fromDay, toDay, accountId, voiceConversationId } = request.body;
        const outcome = await readEconomicsInSnapshot(request, async tx => {
            const period = await readOperatorEconomicsPeriodInTx(tx, fromDay, toDay, accountId);
            if (!voiceConversationId) return period;
            const voiceConversation = await readHostedVoiceConversationUsage(tx, voiceConversationId, fromDay, toDay, accountId);
            return { ...period, voiceConversation };
        });
        if (outcome.status !== 200) return await reply.code(outcome.status).send({ error: outcome.error });
        return await reply.send(outcome.value);
    });
    app.post(homeDomainActionPathForMethod(HOME_ECONOMICS_OVERVIEW_READ_ACTION_ID_V1, 'POST'), {
        preHandler: [app.authenticate], attachValidation: true,
        schema: { body: HomeEconomicsOverviewInputV1Schema,
            response: { 200: HomeEconomicsOverviewV1Schema, ...responses } },
        config: { ...config, allowAdmittedRemoteMcpAction: true },
    }, async (request, reply) => {
        if (request.validationError || request.body.toDay <= request.body.fromDay) {
            return await reply.code(400).send({ error: 'invalid_home_input' });
        }
        const outcome = await readEconomicsInSnapshot(request, tx => readOperatorEconomicsOverviewInTx(
            tx, request.body.fromDay, request.body.toDay));
        if (outcome.status !== 200) return await reply.code(outcome.status).send({ error: outcome.error });
        return await reply.send(outcome.value);
    });
    app.post(homeDomainActionPathForMethod(HOME_ECONOMICS_ANALYSIS_READ_ACTION_ID_V1, 'POST'), {
        preHandler: [app.authenticate], attachValidation: true,
        schema: { body: HomeEconomicsAnalysisInputV1Schema, response: { 200: HomeEconomicsAnalysisV1Schema, ...responses } },
        config: { ...config, allowAdmittedRemoteMcpAction: true },
    }, async (request, reply) => {
        if (request.validationError || request.body.toDay <= request.body.fromDay) {
            return await reply.code(400).send({ error: 'invalid_home_input' });
        }
        const outcome = await readEconomicsInSnapshot(request, (tx, effectiveEnv) =>
            readOperatorEconomicsAnalysisInTx(tx, request.body, effectiveEnv));
        if (outcome.status !== 200) return await reply.code(outcome.status).send({ error: outcome.error });
        return await reply.send(outcome.value);
    });
    app.post(homeDomainActionPathForMethod(HOME_ECONOMICS_CSV_EXPORT_ACTION_ID_V1, 'POST'), {
        preHandler: [app.authenticate], attachValidation: true,
        schema: { body: HomeEconomicsCsvInputV1Schema,
            response: { 200: HomeEconomicsCsvV1Schema, ...responses } },
        config: { ...config, allowAdmittedRemoteMcpAction: true },
    }, async (request, reply) => {
        if (request.validationError || request.body.toDay <= request.body.fromDay) {
            return await reply.code(400).send({ error: 'invalid_home_input' });
        }
        const { fromDay, toDay, view } = request.body;
        const fileName = `economics-${view ? view + '-' : ''}${fromDay}-to-${toDay}.csv`;
        const outcome = await readEconomicsInSnapshot(request, async (tx, effectiveEnv) => view
            ? buildOperatorEconomicsGroupCsv(await readOperatorEconomicsAnalysisInTx(tx, { fromDay, toDay, view }, effectiveEnv))
            : buildOperatorEconomicsCsv(await readOperatorEconomicsPeriodInTx(tx, fromDay, toDay, undefined)));
        if (outcome.status !== 200) return await reply.code(outcome.status).send({ error: outcome.error });
        return await reply.send({ fileName, csv: outcome.value });
    });
    app.post(homeDomainActionPathForMethod(HOME_ECONOMICS_RATES_READ_ACTION_ID_V1, 'POST'), {
        preHandler: [app.authenticate], attachValidation: true,
        schema: { body: HomeEconomicsRatesReadInputV1Schema,
            response: { 200: HomeEconomicsRatesV1Schema, ...responses } },
        config: { ...config, allowAdmittedRemoteMcpAction: true },
    }, async (request, reply) => {
        if (request.validationError) return await reply.code(400).send({ error: 'invalid_home_input' });
        const outcome = await readEconomicsInSnapshot(request, tx => readOperatorCostRateHistoryInTx(tx));
        if (outcome.status !== 200) return await reply.code(outcome.status).send({ error: outcome.error });
        return await reply.send(outcome.value);
    });
    app.post(homeDomainActionPathForMethod(HOME_ECONOMICS_RATES_APPLY_ACTION_ID_V1, 'POST'), {
        preHandler: [app.authenticate], attachValidation: true,
        schema: { body: HomeEconomicsRatesApplyInputV1Schema,
            response: { 200: HomeEconomicsRatesV1Schema, ...responses, 409: errorSchema } }, config,
    }, async (request, reply) => {
        if (request.validationError) return await reply.code(400).send({ error: 'invalid_home_input' });
        const effectiveEnv = await readHomeEffectiveEnv({ env, request });
        if (!isServerFeatureEnabledForRequest('plans.paid', effectiveEnv)) return await reply.code(404).send({ error: 'not_found' });
        const outcome = await applyOperatorCostRates(request.userId, request.body);
        if (outcome.status === 'forbidden') return await reply.code(403).send({ error: 'home_governance_forbidden' });
        if (outcome.status === 'conflict') return await reply.code(409).send({ error: 'operator_cost_rate_version_conflict' });
        return await reply.send(outcome.result);
    });
    app.post(homeDomainActionPathForMethod(HOME_ECONOMICS_FIXED_COSTS_READ_ACTION_ID_V1, 'POST'), {
        preHandler: [app.authenticate], attachValidation: true,
        schema: { body: HomeEconomicsFixedCostsReadInputV1Schema, response: { 200: HomeEconomicsFixedCostsV1Schema, ...responses } },
        config: { ...config, allowAdmittedRemoteMcpAction: true },
    }, async (request, reply) => {
        if (request.validationError) return await reply.code(400).send({ error: 'invalid_home_input' });
        const outcome = await readEconomicsInSnapshot(request, tx => readOperatorFixedCostsInTx(tx, request.body.monthKey));
        if (outcome.status !== 200) return await reply.code(outcome.status).send({ error: outcome.error });
        return await reply.send(outcome.value);
    });
    app.post(homeDomainActionPathForMethod(HOME_ECONOMICS_FIXED_COSTS_APPLY_ACTION_ID_V1, 'POST'), {
        preHandler: [app.authenticate], attachValidation: true,
        schema: { body: HomeEconomicsFixedCostsApplyInputV1Schema,
            response: { 200: HomeEconomicsFixedCostsApplyResultV1Schema, ...responses } }, config,
    }, async (request, reply) => {
        if (request.validationError) return await reply.code(400).send({ error: 'invalid_home_input' });
        const effectiveEnv = await readHomeEffectiveEnv({ env, request });
        if (!isServerFeatureEnabledForRequest('plans.paid', effectiveEnv)) return await reply.code(404).send({ error: 'not_found' });
        const outcome = await applyOperatorFixedCost(request.userId, request.body);
        if (outcome.status === 'forbidden') return await reply.code(403).send({ error: 'home_governance_forbidden' });
        return await reply.send({ changed: outcome.changed });
    });
}
