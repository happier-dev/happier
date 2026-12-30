import { z } from 'zod/mini';
import {
    DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1, DEPLOYMENT_VERSION_LIST_ACTION_ID_V1,
    DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, DEPLOYMENT_VERSION_START_ACTION_ID_V1, DEPLOYMENT_VERSION_STOP_ACTION_ID_V1,
    DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1, DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1,
    DeploymentActionFailureV1Schema,
    DeploymentVersionListInputV1Schema, DeploymentVersionListResultV1Schema, DeploymentVersionSaveInputV1Schema,
    DeploymentVersionStartInputV1Schema, DeploymentVersionStopInputV1Schema, DeploymentVersionKeepInputV1Schema,
    DeploymentVersionTurnOffInputV1Schema, DeploymentVersionSetAudienceInputV1Schema, DeploymentVersionWriteResultV1Schema,
    deploymentVersionWriteHttpPathV1,
} from '@happier-dev/protocol';
import type { DeploymentVersionWriteActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import {
    DEPLOYMENT_VERSION_HISTORY_HTTP_PATH_V1, DeploymentVersionHistoryInputV1Schema, DeploymentVersionHistoryResultV1Schema,
    DEPLOYMENT_VERSION_AUDIENCE_CHOICES_HTTP_PATH_V1, DEPLOYMENT_VERSION_EXPLANATION_HTTP_PATH_V1,
    DeploymentVersionAudienceChoicesV1Schema, DeploymentVersionExplanationInputV1Schema, DeploymentVersionExplanationV1Schema,
} from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import type { Fastify } from '@/app/api/types';
import { AccountRouteAuthenticationForbiddenResponseSchema } from '@/app/api/utils/enableAuthentication';
import { readTeamOperationAuthenticationFromRequest } from '@/app/teams/actorContext';
import { deploymentWriteIsolationLevel, loadDeploymentEnvironmentInTx } from '@/app/deployments/deploymentEnvironmentService';
import {
    readDeploymentVersionHistoryInTx, explainDeploymentVersionInTx, readDeploymentVersionAudienceChoices, changeDeploymentVersionInTx, DeploymentVersionConflictError, listDeploymentVersionsInTx, type DeploymentVersionChange,
} from '@/app/deployments/deploymentVersionService';
import { canDeployDeploymentEnvironment, deploymentFailure } from '@/app/deployments/deploymentAdmission';
import { isPrismaUniqueConstraintError } from '@/storage/prisma';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';

const environmentParams = z.object({ environmentId: z.string() });
const failures = {
    400: DeploymentActionFailureV1Schema,
    403: z.union([DeploymentActionFailureV1Schema, AccountRouteAuthenticationForbiddenResponseSchema]),
    404: DeploymentActionFailureV1Schema, 409: DeploymentActionFailureV1Schema, 413: DeploymentActionFailureV1Schema,
    429: DeploymentActionFailureV1Schema, 503: DeploymentActionFailureV1Schema,
};
type FailureStatus = (result: { ok: false; error: string }) => 200 | keyof typeof failures;

export function registerDeploymentVersionRoutes(app: Fastify, status: FailureStatus) {
    function write<Schema extends z.ZodMiniType>(
        id: DeploymentVersionWriteActionIdV1, body: Schema, change: (input: z.infer<Schema>) => DeploymentVersionChange,
    ) {
        app.post(deploymentVersionWriteHttpPathV1(id), {
            preHandler: app.authenticate, config: { allowAdmittedRemoteMcpAction: id }, attachValidation: true,
            schema: { params: environmentParams, body, response: { 200: DeploymentVersionWriteResultV1Schema, ...failures } },
        }, async (request, reply) => {
            if (request.validationError) return reply.code(400).send(deploymentFailure('deployment_invalid'));
            const next = change(request.body as z.infer<Schema>);
            if (next.input.environmentId !== request.params.environmentId) return reply.code(400).send(deploymentFailure('deployment_invalid'));
            const authentication = readTeamOperationAuthenticationFromRequest(request);
            try {
                const result = await inTx(tx => changeDeploymentVersionInTx(tx, request.userId, authentication, next),
                    { isolationLevel: deploymentWriteIsolationLevel() });
                return 'error' in result ? reply.code(status(result)).send(result) : reply.code(200).send(result);
            } catch (error) {
                if (error instanceof DeploymentVersionConflictError || (next.input.expectedRevision === null
                    && isPrismaUniqueConstraintError(error))) return reply.code(409).send(deploymentFailure('deployment_conflict'));
                throw error;
            }
        });
    }
    write(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, DeploymentVersionSaveInputV1Schema, input => ({ kind: 'save', input }));
    write(DEPLOYMENT_VERSION_START_ACTION_ID_V1, DeploymentVersionStartInputV1Schema, input => ({ kind: 'start', input }));
    write(DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, DeploymentVersionStopInputV1Schema, input => ({ kind: 'stop', input }));
    write(DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, DeploymentVersionKeepInputV1Schema, input => ({ kind: 'keep', input }));
    write(DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1, DeploymentVersionTurnOffInputV1Schema, input => ({ kind: 'turnOff', input }));
    write(DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1, DeploymentVersionSetAudienceInputV1Schema, input => ({ kind: 'setAudience', input }));

    app.post(DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1, {
        preHandler: app.authenticate, attachValidation: true, config: { allowAdmittedRemoteMcpAction: DEPLOYMENT_VERSION_LIST_ACTION_ID_V1 },
        schema: { body: DeploymentVersionListInputV1Schema, response: { 200: DeploymentVersionListResultV1Schema, ...failures } },
    }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send(deploymentFailure('deployment_invalid'));
        const authentication = readTeamOperationAuthenticationFromRequest(request);
        const result = await inReadSnapshot(tx => listDeploymentVersionsInTx(tx, request.userId, authentication, request.body));
        return 'error' in result ? reply.code(status(result)).send(result) : reply.code(200).send(result);
    });

    function privateRead<Schema extends z.ZodMiniType<{ serverId: string }>, Result>(
        url: string, body: Schema, response: z.ZodMiniType, read: (tx: Tx, environmentId: string, input: z.infer<Schema>) => Promise<Result>,
    ) {
        app.post(url, {
            preHandler: app.authenticate, attachValidation: true,
            schema: { params: environmentParams, body, response: { 200: response, ...failures } },
        }, async (request, reply) => {
            reply.header('cache-control', 'private, no-store');
            if (request.validationError) return reply.code(400).send(deploymentFailure('deployment_invalid'));
            const { environmentId } = request.params;
            const input = body.parse(request.body);
            const authentication = readTeamOperationAuthenticationFromRequest(request);
            const result = await inReadSnapshot(async tx => {
                const loaded = await loadDeploymentEnvironmentInTx(tx, request.userId, input.serverId, environmentId, authentication);
                if (!loaded.ok || loaded.row.deletedAt || !canDeployDeploymentEnvironment(loaded.admission, loaded.row)) return deploymentFailure('deployment_access_denied');
                return read(tx, environmentId, input);
            });
            if (typeof result === 'object' && result !== null && 'error' in result) {
                return reply.code(status({ ok: false, error: String(result.error) })).send(result);
            }
            return reply.code(200).send(result);
        });
    }
    privateRead(DEPLOYMENT_VERSION_HISTORY_HTTP_PATH_V1, DeploymentVersionHistoryInputV1Schema,
        DeploymentVersionHistoryResultV1Schema, readDeploymentVersionHistoryInTx);
    privateRead(DEPLOYMENT_VERSION_EXPLANATION_HTTP_PATH_V1, DeploymentVersionExplanationInputV1Schema,
        DeploymentVersionExplanationV1Schema, explainDeploymentVersionInTx);
    privateRead(DEPLOYMENT_VERSION_AUDIENCE_CHOICES_HTTP_PATH_V1, z.strictObject({ serverId: z.string() }),
        DeploymentVersionAudienceChoicesV1Schema, async (tx, environmentId) => ({
            groups: await readDeploymentVersionAudienceChoices(tx, environmentId),
        }));
}
