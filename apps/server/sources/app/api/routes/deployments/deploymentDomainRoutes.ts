import { z } from 'zod/mini';
import { DeploymentDomainAddAdmissionInputV1Schema, DeploymentDomainRemoveAdmissionInputV1Schema,
    DeploymentDomainGetInputV1Schema, DeploymentDomainListInputV1Schema, DeploymentDomainTransitionInputV1Schema,
    DeploymentDomainMutationResultV1Schema, DeploymentDomainListResultV1Schema, DeploymentDomainPreparedContentInputV1Schema } from '@happier-dev/protocol';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { deploymentWriteIsolationLevel } from '@/app/deployments/deploymentEnvironmentService';
import { readTeamOperationAuthenticationFromRequest } from '@/app/teams/actorContext';
import { createDeploymentDomainInTx, removeDeploymentDomainInTx, readDeploymentDomainInTx,
    listDeploymentDomainsInTx, transitionDeploymentDomainInTx, prepareDeploymentDomainContentInTx, DeploymentDomainPreparationError } from '@/app/deployments/deploymentDomainService';
import type { Fastify } from '../../types';
import { httpEntityTagOnSend } from '@/app/api/utils/httpEntityTagOnSend';
import { deploymentNewWorkFeatureGate } from './deploymentFeatureGate';
import { PresentUserRequiredResponseSchema } from '../../utils/requirePresentUser';
import { readDeploymentExecutionBindingFromRequest, readDeploymentExecutionEffectFromRequest } from '@/app/deployments/deploymentAcceptedExecution';

const environmentParams = z.strictObject({ environmentId: z.string().check(z.minLength(1)) });
const domainParams = z.extend(environmentParams, { domainId: z.string().check(z.minLength(1)) });
const invalid = { ok: false as const, error: 'deployment_invalid' as const };
function responses<T extends z.ZodMiniType>(schema: T) {
    // A restricted API token refused at route admission answers the shared present-user body.
    return { 200: schema, 304: z.undefined(), 400: schema, 403: z.union([schema, PresentUserRequiredResponseSchema]), 404: schema, 409: schema, 413: schema, 503: schema };
}
function status(result: { ok: boolean; error?: string; errorCode?: string }) {
    const code = result.errorCode ?? result.error;
    return result.ok ? 200 : code === 'deployment_unavailable' ? 404 : code === 'deployment_access_denied' || code === 'team_authentication_required' ? 403
        : code === 'deployment_conflict' || code === 'deployment_content_unavailable' ? 409
            : code === 'machine_unavailable' ? 503 : code === 'quota_exceeded' ? 413 : 400;
}

/** Source-admitted desired writes and exact installation-signed observations share the Domain owner. */
export function registerDeploymentDomainRoutes(app: Fastify): void {
    app.post('/v1/deployments/environments/:environmentId/domains', {
        preHandler: [app.authenticate, deploymentNewWorkFeatureGate], config: { allowApiToken: true }, attachValidation: true,
        schema: { params: environmentParams, body: DeploymentDomainAddAdmissionInputV1Schema,
            response: responses(DeploymentDomainMutationResultV1Schema) },
    }, async (request, reply) => {
        if (request.validationError || request.params.environmentId !== request.body.environmentId) return reply.code(400).send(invalid);
        const execution = readDeploymentExecutionEffectFromRequest(request);
        const value = await inTx(tx => createDeploymentDomainInTx(tx, request.userId, request.body,
            readTeamOperationAuthenticationFromRequest(request), execution?.binding, execution?.actionId), { isolationLevel: deploymentWriteIsolationLevel() });
        return reply.code(status(value)).send(value);
    });
    app.post('/v1/deployments/environments/:environmentId/domains/:domainId/remove', {
        preHandler: app.authenticate, config: { allowApiToken: true }, attachValidation: true,
        schema: { params: domainParams, body: DeploymentDomainRemoveAdmissionInputV1Schema,
            response: responses(DeploymentDomainMutationResultV1Schema) },
    }, async (request, reply) => {
        if (request.validationError || request.params.environmentId !== request.body.environmentId
            || request.params.domainId !== request.body.domainId) return reply.code(400).send(invalid);
        const value = await inTx(tx => removeDeploymentDomainInTx(tx, request.userId, request.body,
            readTeamOperationAuthenticationFromRequest(request), readDeploymentExecutionBindingFromRequest(request) ?? undefined), { isolationLevel: deploymentWriteIsolationLevel() });
        return reply.code(status(value)).send(value);
    });
    app.get('/v1/deployments/environments/:environmentId/domains/:domainId', { onSend: httpEntityTagOnSend,
        preHandler: app.authenticate, config: { allowApiToken: true }, attachValidation: true,
        schema: { params: domainParams, querystring: z.omit(DeploymentDomainGetInputV1Schema, { environmentId: true, domainId: true }),
            response: responses(DeploymentDomainMutationResultV1Schema) },
    }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send(invalid);
        const value = await inReadSnapshot(tx => readDeploymentDomainInTx(tx, request.userId, { ...request.query, ...request.params },
            readTeamOperationAuthenticationFromRequest(request), request.externalActionAcceptedDeploymentRead));
        return reply.code(status(value)).send(value);
    });
    app.get('/v1/deployments/environments/:environmentId/domains', { onSend: httpEntityTagOnSend,
        preHandler: app.authenticate, config: { allowApiToken: true }, attachValidation: true,
        schema: { params: environmentParams, querystring: z.extend(z.omit(DeploymentDomainListInputV1Schema, { environmentId: true }), {
            limit: z.optional(z.coerce.number().check(z.int(), z.positive())),
        }), response: responses(DeploymentDomainListResultV1Schema) },
    }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send(invalid);
        const value = await inReadSnapshot(tx => listDeploymentDomainsInTx(tx, request.userId, { ...request.query, ...request.params },
            readTeamOperationAuthenticationFromRequest(request), request.externalActionDeploymentChildAdmission,
            request.externalActionAcceptedDeploymentRead));
        return reply.code(status(value)).send(value);
    });
    app.post('/v1/deployments/environments/:environmentId/domains/:domainId/prepared-content', {
        preHandler: app.authenticate, config: { allowApiToken: true }, attachValidation: true,
        schema: { params: domainParams, body: DeploymentDomainPreparedContentInputV1Schema,
            response: responses(DeploymentDomainMutationResultV1Schema) },
    }, async (request, reply) => {
        if (request.validationError || request.params.environmentId !== request.body.environmentId
            || request.params.domainId !== request.body.domainId) return reply.code(400).send(invalid);
        const value = await inTx(tx => prepareDeploymentDomainContentInTx(tx, request.userId, request.body,
            readDeploymentExecutionBindingFromRequest(request) ?? undefined), { isolationLevel: deploymentWriteIsolationLevel() })
            .catch((error: unknown) => {
                if (error instanceof DeploymentDomainPreparationError) return error.failure;
                throw error;
            });
        return reply.code(status(value)).send(value);
    });
    app.post('/v1/deployments/environments/:environmentId/domains/:domainId/transitions', {
        preHandler: app.authenticate, config: { allowApiToken: true }, attachValidation: true,
        schema: { params: domainParams, body: DeploymentDomainTransitionInputV1Schema,
            response: responses(DeploymentDomainMutationResultV1Schema) },
    }, async (request, reply) => {
        if (request.validationError || request.params.environmentId !== request.body.environmentId
            || request.params.domainId !== request.body.domainId) return reply.code(400).send(invalid);
        const value = await inTx(tx => transitionDeploymentDomainInTx(tx, request.body), { isolationLevel: deploymentWriteIsolationLevel() });
        return reply.code(status(value)).send(value);
    });
}
