import { HomePlansEditorApplyInputV1Schema, HomePlansEditorPreviewInputV1Schema,
    HomePlansEditorPreviewV1Schema, HomePlansEditorReadInputV1Schema,
    HomePlansEditorReadV1Schema } from '@happier-dev/protocol/home/governance';
import { readServerConfigRaw } from '@happier-dev/protocol/serverConfig/serverConfigCodec';
import { z } from 'zod/mini';

import type { Fastify } from '@/app/api/types';
import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { resolveApiHotEndpointRateLimit } from '@/app/api/utils/apiRateLimitCatalog';
import { FEATURE_CONFIG } from '@/app/features/catalog/featureServerConfig';
import { isServerFeatureEnabledForRequest } from '@/app/features/catalog/serverFeatureGate';
import { authorizeHomeGovernanceMutationInTx } from '@/app/home/governance/homeCapabilities';
import { HomeSettingsMutationAbortError, PLANS_ROUTED_SETTING_KEYS, setHomeSettingsInTx } from '@/app/home/settings/homeSettings';
import { readRequestHomeEnv, readRequestHomeEnvAndSettingsRevision } from '@/app/home/settings/requestHomeEnv';
import { inReadSnapshot, inTx } from '@/storage/inTx';

import { preparePlanEditorChange, projectPlanEditor, readPlanEditorState } from './planEditor';
import { previewPlanConfigImpactInTx } from './planConfigImpact';

const errorSchema = z.object({ error: z.string() });
const responses = { 400: errorSchema, 403: errorSchema, 404: errorSchema, 409: errorSchema };

/** Owner-only Plans edit transport. The Plans config reader remains the live limit authority. */
export function registerHomePlanEditorRoutes(app: Fastify): void {
    const config = { rateLimit: resolveApiHotEndpointRateLimit(process.env, 'account.settings') };
    app.post(homeDomainActionPathForMethod('home.plans.editor.read', 'POST'), {
        preHandler: [app.authenticate], attachValidation: true,
        schema: { body: HomePlansEditorReadInputV1Schema,
            response: { 200: HomePlansEditorReadV1Schema, ...responses } }, config,
    }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send({ error: 'invalid_home_input' });
        const { env, revision } = await readRequestHomeEnvAndSettingsRevision(request);
        if (!isServerFeatureEnabledForRequest('plans', env)) return reply.code(404).send({ error: 'not_found' });
        const now = new Date();
        const result = await inReadSnapshot(async tx => {
            const authorization = await authorizeHomeGovernanceMutationInTx(tx, {
                actorAccountId: request.userId, request: { operation: 'manage_home_settings' },
            });
            if (authorization.status === 'rejected') return { status: 'forbidden' as const };
            const read = readPlanEditorState(env, now);
            return read.ok ? { status: 'ok' as const, result: projectPlanEditor(read.state, revision) }
                : { status: 'invalid' as const };
        });
        if (result.status === 'forbidden') return reply.code(403).send({ error: 'home_governance_forbidden' });
        if (result.status === 'invalid') return reply.code(409).send({ error: 'plans_config_invalid' });
        return reply.send(result.result);
    });

    app.post(homeDomainActionPathForMethod('home.plans.editor.preview', 'POST'), {
        preHandler: [app.authenticate], attachValidation: true,
        schema: { body: HomePlansEditorPreviewInputV1Schema,
            response: { 200: HomePlansEditorPreviewV1Schema, ...responses } }, config,
    }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send({ error: 'invalid_home_input' });
        const env = await readRequestHomeEnv(request);
        if (!isServerFeatureEnabledForRequest('plans', env)) return reply.code(404).send({ error: 'not_found' });
        const now = new Date();
        const result = await inReadSnapshot(async tx => {
            const authorization = await authorizeHomeGovernanceMutationInTx(tx, {
                actorAccountId: request.userId, request: { operation: 'manage_home_settings' },
            });
            if (authorization.status === 'rejected') return { status: 'forbidden' as const };
            const read = readPlanEditorState(env, now);
            if (!read.ok) return { status: 'invalid' as const, error: 'invalid_plan_change' };
            const prepared = preparePlanEditorChange(read.state, request.body, now);
            if (!prepared.ok) return { status: 'invalid' as const, error: prepared.error };
            const impact = await previewPlanConfigImpactInTx(tx, { env, candidate: prepared.candidate, now });
            return { status: 'ok' as const, candidate: prepared.candidate, impact };
        });
        if (result.status === 'forbidden') return reply.code(403).send({ error: 'home_governance_forbidden' });
        if (result.status === 'invalid') return reply.code(400).send({ error: result.error });
        return reply.send({ candidate: result.candidate, impact: result.impact });
    });

    app.post(homeDomainActionPathForMethod('home.plans.editor.apply', 'POST'), {
        preHandler: [app.authenticate], attachValidation: true,
        schema: { body: HomePlansEditorApplyInputV1Schema,
            response: { 200: HomePlansEditorReadV1Schema, ...responses } }, config,
    }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send({ error: 'invalid_home_input' });
        const { env, revision } = await readRequestHomeEnvAndSettingsRevision(request);
        if (!isServerFeatureEnabledForRequest('plans', env)) return reply.code(404).send({ error: 'not_found' });
        if (readServerConfigRaw(process.env, FEATURE_CONFIG.plansOverrides)) {
            return reply.code(409).send({ error: 'plans_overrides_deployment_locked' });
        }
        const now = new Date();
        const read = readPlanEditorState(env, now);
        if (!read.ok) return reply.code(409).send({ error: 'plans_config_invalid' });
        const prepared = preparePlanEditorChange(read.state, request.body, now);
        if (!prepared.ok) return reply.code(400).send({ error: prepared.error });
        const storedDocument = JSON.stringify(prepared.document);
        const overrideKey = FEATURE_CONFIG.plansOverrides.key;
        const outcome = await inTx(tx => setHomeSettingsInTx(tx, {
            actorAccountId: request.userId, routedKeys: PLANS_ROUTED_SETTING_KEYS,
            basisRevision: revision,
            write: { expectedRevision: request.body.expectedRevision,
                values: { [overrideKey]: storedDocument } },
        }), { isolationLevel: 'ReadCommitted' }).catch((error: unknown) => {
            if (error instanceof HomeSettingsMutationAbortError) return { status: error.status };
            throw error;
        });
        if (outcome.status === 'forbidden') return reply.code(403).send({ error: 'home_governance_forbidden' });
        if (outcome.status === 'revision_conflict') return reply.code(409).send({ error: 'home_settings_revision_conflict' });
        if (outcome.status !== 'applied') return reply.code(400).send({ error: 'invalid_plan_change' });
        const updated = readPlanEditorState({ ...env, [overrideKey]: storedDocument }, now);
        if (!updated.ok) return reply.code(409).send({ error: 'plans_config_invalid' });
        const hook = process.env.HAPPIER_PLANS_REBUILD_HOOK_URL;
        if (hook) void fetch(hook, { method: 'POST' }).catch(() => undefined);
        return reply.send(projectPlanEditor(updated.state, outcome.projection.revision));
    });
}
