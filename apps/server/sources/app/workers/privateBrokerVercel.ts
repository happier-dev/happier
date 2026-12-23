import type { HttpService } from '@happier-dev/cli-common/plugins/http';
import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import { readDeploymentTargetInspectionV1 } from '@happier-dev/deployments';
import { bindPlatformDeploymentReceipt, readPlatformDeploymentEffectFailure, readPlatformDeploymentProgress } from '@happier-dev/deployments/platform';
import { projectActionFailureCauseV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { PRIVATE_VERCEL_BROKER_PLUGIN_ID, type PrivateBrokerInspectionRequestV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { PrivateBrokerEffectResultV1Schema, type PrivateBrokerEffectRequestV1 } from '@happier-dev/protocol/deployments/deploymentBrokerEffectV1';
import {
    type DeploymentBrokerGrantV1, sameDeploymentBrokerGrantNativeSourceV1,
} from '@happier-dev/protocol/deployments/deploymentBrokerGrantV1';
import { sameScmHostingRepositoryIdentity } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

import { readPlatformDeploymentTarget, runPlatformTargetRole } from './platformTargetRole';

const key = `${PRIVATE_VERCEL_BROKER_PLUGIN_ID}/vercel` as const;
const target = readPlatformDeploymentTarget(key);
type PlatformEffectIo = Readonly<{ http: Pick<HttpService, 'request'>; signal: AbortSignal; now(): number }>;

function failure(errorCode: string): ActionExecuteFailure {
    return { ok: false, errorCode, error: errorCode };
}

type VercelInspection = Pick<PrivateBrokerInspectionRequestV1,
    'homeId' | 'accountId' | 'repository' | 'providerAccountId' | 'providerProjectId' | 'providerEnvironment' | 'resourceId' | 'resourceRevision'>;
type VercelEffect = VercelInspection & Pick<PrivateBrokerEffectRequestV1,
    'sourceRevision' | 'projectSourceId' | 'environmentId' | 'targetLinkId' | 'expectedTargetLinkRevision' | 'operationId'> & (
    | Pick<Extract<PrivateBrokerEffectRequestV1, { operation: 'vercel.deploy' }>, 'operation' | 'branch' | 'commitSha'>
    | Pick<Extract<PrivateBrokerEffectRequestV1, { operation: 'vercel.rollback' }>, 'operation' | 'priorDeploymentId'>
);

export function projectPrivateBrokerVercelInspection(input: VercelInspection) {
    return {
        v: 1 as const, serverId: input.homeId, repository: input.repository, sourceMethod: 'gitIntegration' as const,
        providerAccountId: input.providerAccountId, projectId: input.providerProjectId, providerEnvironment: input.providerEnvironment,
        credentialPrincipal: { kind: 'account' as const, accountId: input.accountId, purpose: {
            consumer: { pluginId: PRIVATE_VERCEL_BROKER_PLUGIN_ID, localId: target.inspectActionId }, purpose: target.purpose,
        }, target: { kind: 'hosted' as const, hostedCredential: { resourceId: input.resourceId, resourceRevision: input.resourceRevision } } },
    };
}

function bindBrokerReceipt(input: VercelEffect, inspection = projectPrivateBrokerVercelInspection(input)) {
    return bindPlatformDeploymentReceipt({
        v: 1 as const, serverId: input.homeId, environmentId: input.environmentId, expectedRevision: input.expectedTargetLinkRevision,
        targetLinkId: input.targetLinkId, expectedTargetLinkRevision: input.expectedTargetLinkRevision,
        credentialPrincipal: inspection.credentialPrincipal, providerEnvironment: input.providerEnvironment,
    }, { id: input.operationId, actionOperationId: input.operationId, revision: 1 });
}

/** Execute an admitted native effect from broker-owned pins and the installed review. */
export async function runPrivateBrokerDeploymentEffect(input: VercelEffect, io: PlatformEffectIo,
    priorProviderDeploymentId?: string, grant?: DeploymentBrokerGrantV1) {
    const inspection = projectPrivateBrokerVercelInspection(input);
    const common = bindBrokerReceipt(input, inspection);
    try {
        let output: unknown;
        if (input.operation === 'vercel.deploy') {
            // The token holder confirms native repository coordinates. A Home write cannot supply a different native repo ID.
            const inspected = readDeploymentTargetInspectionV1(await runPlatformTargetRole(key, 'inspect', inspection, io));
            if ('errorCode' in inspected) return inspected;
            if (inspected.kind !== 'ready') return failure('needsGitAccess');
            const { provider } = inspected;
            if (!sameStrictJsonValue(provider.providerEnvironment, input.providerEnvironment)) return failure('deployment_conflict');
            if (grant && (!sameStrictJsonValue(grant.providerIdentity, provider.providerIdentity)
                || !sameScmHostingRepositoryIdentity(grant.repository, provider.repositoryAccess?.repository)
                || !sameDeploymentBrokerGrantNativeSourceV1(grant, {
                    branch: provider.preparedNative?.gitBranch, gitSource: provider.preparedNative?.gitSource,
                }))) return failure('deployment_conflict');
            output = await runPlatformTargetRole(key, 'deploy', { ...common, providerIdentity: provider.providerIdentity,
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
            output = await runPlatformTargetRole(key, 'rollback', { ...common, providerIdentity: {
                providerAccountId: input.providerAccountId, providerResourceId: input.providerProjectId, providerEnvironment: 'production',
            }, priorDeployment: { environmentId: input.environmentId, deploymentId: input.priorDeploymentId,
                expectedRevision: 1, providerDeploymentId: priorProviderDeploymentId } }, io);
        }
        return projectBrokerResult(input, output);
    } catch (error) {
        return projectBrokerError(error);
    }
}

async function runPrivateBrokerProviderLifecycle(
    role: 'observe' | 'cancel',
    input: VercelEffect,
    providerDeploymentId: string,
    io: PlatformEffectIo,
) {
    try {
        return projectBrokerResult(input, await runPlatformTargetRole(key, role, {
            ...bindBrokerReceipt(input), providerDeploymentId,
            operation: input.operation === 'vercel.rollback' ? 'rollback' : 'deploy',
            providerIdentity: { providerAccountId: input.providerAccountId, providerResourceId: input.providerProjectId,
                providerEnvironment: input.providerEnvironment.selection.kind },
        }, io));
    } catch (error) {
        return projectBrokerError(error);
    }
}

export async function observePrivateBrokerDeploymentEffect(input: VercelEffect, providerDeploymentId: string, io: PlatformEffectIo) {
    return runPrivateBrokerProviderLifecycle('observe', input, providerDeploymentId, io);
}

export async function cancelPrivateBrokerDeploymentEffect(input: VercelEffect, providerDeploymentId: string, io: PlatformEffectIo) {
    return runPrivateBrokerProviderLifecycle('cancel', input, providerDeploymentId, io);
}

function projectBrokerFailureDetails(retryable: boolean, details?: unknown): Record<string, unknown> {
    if (details !== null && typeof details === 'object' && !Array.isArray(details)) {
        return { ...(details as Record<string, unknown>), retryable };
    }
    return details === undefined ? { retryable } : { retryable, details };
}

function projectBrokerResult(input: Pick<VercelEffect, 'environmentId'>, output: unknown) {
    const result = readPlatformDeploymentProgress(output);
    if (result.success) return PrivateBrokerEffectResultV1Schema.parse({ ok: true, environmentId: input.environmentId, result: result.data });
    const refused = readPlatformDeploymentEffectFailure(output);
    if (!refused.success) return failure('broker_operation_outcome_uncertain');
    const code = refused.data.code === 'outcome_unknown' ? 'broker_operation_outcome_uncertain' : refused.data.code;
    return {
        ...failure(code),
        failureCause: projectActionFailureCauseV1(output, 'deployment.vercel.broker'),
        details: projectBrokerFailureDetails(refused.data.retryable),
    };
}

function projectBrokerError(error: unknown) {
    if (!isPluginError(error)) return failure('broker_operation_outcome_uncertain');
    const code = error.code === 'outcome_unknown' ? 'broker_operation_outcome_uncertain' : error.code;
    const failureCause = projectActionFailureCauseV1(error, 'deployment.vercel.broker');
    return {
        ...failure(code),
        failureCause,
        details: projectBrokerFailureDetails(error.retryable, error.data.details),
    };
}
