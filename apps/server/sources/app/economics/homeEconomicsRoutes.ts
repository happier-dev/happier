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

import { readOperatorEconomicsOverview, readOperatorEconomicsPeriod } from './operatorEconomicsRead';
import { readOperatorEconomicsAnalysis } from './operatorEconomicsAnalysis';
import { applyOperatorCostRates, readOperatorCostRateHistory } from './operatorCosts';
import { buildOperatorEconomicsCsv, buildOperatorEconomicsGroupCsv } from './operatorEconomicsCsv';
import { applyOperatorFixedCost, readOperatorFixedCosts } from './operatorFixedCosts';

const errorSchema = z.object({ error: z.string() });

/** Owner-only complete period source for the later Economics UI and CSV. */
export function registerHomeEconomicsRoutes(app: Fastify, env: NodeJS.ProcessEnv = process.env): void {
    const config = { rateLimit: resolveApiHotEndpointRateLimit(env, 'account.settings') };
    const responses = { 400: errorSchema, 403: errorSchema, 404: errorSchema };
    async function admitEconomicsRead(request: FastifyRequest) {
        const authorized = await inReadSnapshot(async tx => (await authorizeHomeGovernanceMutationInTx(tx, {
            actorAccountId: request.userId, request: { operation: 'manage_home_settings' },
        })).status !== 'rejected', { singleStatementRead: true });
        if (!authorized) return { status: 403, error: 'home_governance_forbidden' } as const;
        const effectiveEnv = await readHomeEffectiveEnv({ env, request });
        if (!isServerFeatureEnabledForRequest('plans.paid', effectiveEnv)) return { status: 404, error: 'not_found' } as const;
        return { status: 200, effectiveEnv } as const;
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
        const access = await admitEconomicsRead(request);
        if (access.status !== 200) return await reply.code(access.status).send({ error: access.error });
        return await reply.send(await readOperatorEconomicsPeriod(
            request.body.fromDay, request.body.toDay, request.body.accountId));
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
        const access = await admitEconomicsRead(request);
        if (access.status !== 200) return await reply.code(access.status).send({ error: access.error });
        return await reply.send(await readOperatorEconomicsOverview(request.body.fromDay, request.body.toDay));
    });
    app.post(homeDomainActionPathForMethod(HOME_ECONOMICS_ANALYSIS_READ_ACTION_ID_V1, 'POST'), {
        preHandler: [app.authenticate], attachValidation: true,
        schema: { body: HomeEconomicsAnalysisInputV1Schema, response: { 200: HomeEconomicsAnalysisV1Schema, ...responses } },
        config: { ...config, allowAdmittedRemoteMcpAction: true },
    }, async (request, reply) => {
        if (request.validationError || request.body.toDay <= request.body.fromDay) {
            return await reply.code(400).send({ error: 'invalid_home_input' });
        }
        const access = await admitEconomicsRead(request);
        if (access.status !== 200) return await reply.code(access.status).send({ error: access.error });
        return await reply.send(await readOperatorEconomicsAnalysis(request.body, access.effectiveEnv));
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
        const access = await admitEconomicsRead(request);
        if (access.status !== 200) return await reply.code(access.status).send({ error: access.error });
        const { fromDay, toDay, view } = request.body;
        const fileName = `economics-${view ? view + '-' : ''}${fromDay}-to-${toDay}.csv`;
        const csv = view
            ? buildOperatorEconomicsGroupCsv(await readOperatorEconomicsAnalysis({ fromDay, toDay, view }, access.effectiveEnv))
            : buildOperatorEconomicsCsv(await readOperatorEconomicsPeriod(fromDay, toDay));
        return await reply.send({ fileName, csv });
    });
    app.post(homeDomainActionPathForMethod(HOME_ECONOMICS_RATES_READ_ACTION_ID_V1, 'POST'), {
        preHandler: [app.authenticate], attachValidation: true,
        schema: { body: HomeEconomicsRatesReadInputV1Schema,
            response: { 200: HomeEconomicsRatesV1Schema, ...responses } },
        config: { ...config, allowAdmittedRemoteMcpAction: true },
    }, async (request, reply) => {
        if (request.validationError) return await reply.code(400).send({ error: 'invalid_home_input' });
        const access = await admitEconomicsRead(request);
        if (access.status !== 200) return await reply.code(access.status).send({ error: access.error });
        return await reply.send(await readOperatorCostRateHistory());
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
        const access = await admitEconomicsRead(request);
        if (access.status !== 200) return await reply.code(access.status).send({ error: access.error });
        return await reply.send(await readOperatorFixedCosts(request.body.monthKey));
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
