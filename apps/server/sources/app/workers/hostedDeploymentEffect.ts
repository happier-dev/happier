import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import { readDeploymentTargetInspectionV1 } from '@happier-dev/deployments';
import { projectActionFailureCauseV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { PRIVATE_VERCEL_BROKER_PLUGIN_ID, type PrivateBrokerInspectionRequestV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { PrivateBrokerEffectResultV1Schema, type PrivateBrokerEffectRequestV1 } from '@happier-dev/protocol/deployments/deploymentBrokerEffectV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { DeploymentTargetRoleFailureV1Schema, DeploymentTargetRoleResultV1Schema } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';

import { hostedApiDeploymentTargets } from './hostedApiDeploymentTargets';
import { createHostedDeploymentHttp } from './hostedDeploymentTargetRead';

const target = hostedApiDeploymentTargets[`${PRIVATE_VERCEL_BROKER_PLUGIN_ID}/vercel`];

function failure(errorCode: string): ActionExecuteFailure {
    return { ok: false, errorCode, error: errorCode };
}

export function projectPrivateBrokerVercelInspection(input: PrivateBrokerInspectionRequestV1 | PrivateBrokerEffectRequestV1) {
    return {
        v: 1 as const, serverId: input.homeId, repository: input.repository, sourceMethod: 'gitIntegration' as const,
        providerAccountId: input.providerAccountId, projectId: input.providerProjectId, providerEnvironment: input.providerEnvironment,
        credentialPrincipal: { kind: 'account' as const, accountId: input.accountId, purpose: {
            consumer: { pluginId: PRIVATE_VERCEL_BROKER_PLUGIN_ID, localId: target.inspectActionId }, purpose: target.purpose,
        }, target: { kind: 'hosted' as const, hostedCredential: { resourceId: input.resourceId, resourceRevision: input.resourceRevision } } },
    };
}

/** Execute an admitted native effect from broker-owned pins and the installed review. */
export async function runPrivateBrokerDeploymentEffect(input: PrivateBrokerEffectRequestV1, credential: string,
    signal: AbortSignal, fetchProvider: typeof fetch = globalThis.fetch, priorProviderDeploymentId?: string) {
    const inspection = projectPrivateBrokerVercelInspection(input);
    const common = {
        v: 1 as const, serverId: input.homeId, environmentId: input.environmentId, expectedRevision: input.expectedTargetLinkRevision,
        targetLinkId: input.targetLinkId, expectedTargetLinkRevision: input.expectedTargetLinkRevision,
        // The native adapter needs the lifecycle envelope. The broker operation is its stable receipt identity.
        deploymentId: input.operationId, actionOperationId: input.operationId, expectedDeploymentRevision: 1,
        credentialPrincipal: inspection.credentialPrincipal, providerEnvironment: input.providerEnvironment,
    };
    try {
        signal.throwIfAborted();
        const { run } = await target.load();
        const io = { http: createHostedDeploymentHttp(target, credential, fetchProvider), signal, now: Date.now };
        let output: unknown;
        if (input.operation === 'vercel.deploy') {
            // The token holder confirms native repository coordinates. A Home write cannot supply a different native repo ID.
            const inspected = readDeploymentTargetInspectionV1(await run('inspect', inspection, io));
            if ('errorCode' in inspected) return inspected;
            if (inspected.kind !== 'ready') return failure('needsGitAccess');
            const { provider } = inspected;
            if (!sameStrictJsonValue(provider.providerEnvironment, input.providerEnvironment)) return failure('deployment_conflict');
            output = await run('deploy', { ...common, providerIdentity: provider.providerIdentity,
                repositoryAccess: provider.repositoryAccess, preparedNative: provider.preparedNative,
                sourceMethod: 'gitIntegration', sourceIntent: {
                    kind: 'repositoryRef', projectSourceId: input.projectSourceId, sourceRevision: input.sourceRevision,
                    ...(input.branch === undefined ? {} : { branch: input.branch }),
                    ...(input.commitSha === undefined ? {} : { commitSha: input.commitSha }),
                },
            }, io);
        } else {
            if (input.providerEnvironment.selection.kind !== 'production') return failure('unsupported_action');
            if (!priorProviderDeploymentId) return failure('deployment_conflict');
            output = await run('rollback', { ...common, providerIdentity: {
                providerAccountId: input.providerAccountId, providerResourceId: input.providerProjectId, providerEnvironment: 'production',
            }, priorDeployment: { environmentId: input.environmentId, deploymentId: input.priorDeploymentId,
                expectedRevision: 1, providerDeploymentId: priorProviderDeploymentId } }, io);
        }
        const result = DeploymentTargetRoleResultV1Schema.safeParse(output);
        if (result.success) return PrivateBrokerEffectResultV1Schema.parse({ ok: true, environmentId: input.environmentId, result: result.data });
        const refused = DeploymentTargetRoleFailureV1Schema.safeParse(output);
        if (!refused.success) return failure('broker_operation_outcome_uncertain');
        const code = refused.data.code === 'outcome_unknown' ? 'broker_operation_outcome_uncertain' : refused.data.code;
        return { ...failure(code), failureCause: projectActionFailureCauseV1(output, 'deployment.vercel.broker') };
    } catch (error) {
        if (!isPluginError(error)) return failure('broker_operation_outcome_uncertain');
        const code = error.code === 'outcome_unknown' ? 'broker_operation_outcome_uncertain' : error.code;
        return { ...failure(code), failureCause: projectActionFailureCauseV1(error, 'deployment.vercel.broker') };
    }
}
