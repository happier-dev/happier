import { findExistingDeploymentTargetLinkV1, readDeploymentTargetInspectionV1 } from '@happier-dev/deployments';
import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import { createActionExecuteFailureError, parseActionExecuteFailure, projectActionFailureCauseV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { DeploymentTargetCheckResultV1Schema, DeploymentTargetHostedOptionsResultV1Schema, PRIVATE_VERCEL_BROKER_PLUGIN_ID, type DeploymentBrokerInspectionInputV1,
    type DeploymentTargetCheckResultV1, type DeploymentTargetHostedCheckInputV1, type DeploymentTargetHostedOptionsInputV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { isPrivateBrokerCredentialResourceId } from '@happier-dev/protocol/deployments/deploymentIdentifiersV1';
import { readDeploymentTargetLinkArtifactV1 } from '@happier-dev/protocol/deployments/deploymentTargetLinkContentV1';
import { readProjectSourceRepositoryIdentityV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';

import { mintDeploymentTargetCheckSecretUseInTx, readHostedTargetCheckScopeInTx } from '@/app/account/savedSecrets/admittedSecretUse';
import { hostedApiDeploymentTargets, readHostedApiDeploymentTargetKey } from '@/app/workers/hostedApiDeploymentTargets';
import { prepareHostedApiDeploymentTargetRead } from '@/app/workers/hostedWorkerExecution';
import { inReadSnapshot } from '@/storage/inTx';
import type { DeploymentAuthentication } from './deploymentAdmission';
import { readPlainDeploymentContentsInTx } from './deploymentStoredContent';
import { listDeploymentTargetLinksInTx } from './deploymentTargetLinkReadService';
import { submitPrivateBrokerOperation } from './privateBroker/submitPrivateBrokerOperation';

function failure(errorCode: string): ActionExecuteFailure {
    return { ok: false, errorCode, error: errorCode };
}

export async function readHostedDeploymentTarget(input: DeploymentTargetHostedCheckInputV1 | DeploymentTargetHostedOptionsInputV1,
    requesterAccountId: string, requestId: string, authentication: DeploymentAuthentication, signal: AbortSignal,
) {
    if (isPrivateBrokerCredentialResourceId(input.hostedCredential.resourceId)) return failure('broker_operation_unavailable');
    const entry = Object.entries(hostedApiDeploymentTargets).find(([key, target]) =>
        key.startsWith(`${input.target.pluginId}/`) && target.contributionId === input.target.localId);
    if (!entry) return failure('target_unavailable');
    const targetKind = entry[0].slice(input.target.pluginId.length + 1);
    const key = readHostedApiDeploymentTargetKey(input.target.pluginId, targetKind);
    if (!key) return failure('target_unavailable');
    const target = hostedApiDeploymentTargets[key];
    const prepared = await inReadSnapshot(async tx => {
        const admitted = await mintDeploymentTargetCheckSecretUseInTx(tx, { ...input, requesterAccountId, requestId, authentication });
        if (!admitted.ok) return admitted;
        const repository = readProjectSourceRepositoryIdentityV1(admitted.source.repository);
        if (!repository) return { ok: false as const, error: 'repository_required' };
        if ('fieldPath' in input) {
            const adapter = await prepareHostedApiDeploymentTargetRead(tx, admitted.use, key, { kind: 'options', input }, signal);
            return adapter.ok ? { ...adapter, owner: admitted.owner } : adapter;
        }
        const fields = { ...input.fields };
        delete fields.environmentId;
        delete fields.expectedRevision;
        const operands = {
            ...fields, v: 1, serverId: input.serverId, repository, sourceMethod: 'gitIntegration',
            ...(admitted.environment ? { environmentId: admitted.environment.id, expectedRevision: admitted.environment.revision } : {}),
            credentialPrincipal: { kind: 'account', accountId: requesterAccountId, purpose: {
                consumer: { pluginId: input.target.pluginId, localId: target.inspectActionId }, purpose: target.purpose,
            }, target: { kind: 'hosted', hostedCredential: input.hostedCredential } },
        };
        const adapter = await prepareHostedApiDeploymentTargetRead(tx, admitted.use, key, { kind: 'inspect', input: operands }, signal);
        if (!adapter.ok) return adapter;
        return { ...adapter, owner: admitted.owner };
    });
    if (!prepared.ok) return failure(prepared.error);
    let output: unknown;
    try {
        output = await prepared.read();
    } catch (error) {
        if (!isPluginError(error)) throw error;
        return { ...failure(error.code),
            ...(error.code === 'missing_option_dependency' && error.details !== undefined ? { details: error.details } : {}),
            failureCause: projectActionFailureCauseV1(error, 'fieldPath' in input ? 'deployment.target.options' : 'deployment.target.check') };
    }
    if ('fieldPath' in input) {
        const parsed = DeploymentTargetHostedOptionsResultV1Schema.safeParse(output);
        return parsed.success ? parsed.data : failure('provider_response_invalid');
    }
    const inspection = readDeploymentTargetInspectionV1(output);
    return projectHostedTargetAssociation(inspection, input, targetKind, prepared.owner, requesterAccountId, authentication);
}

/** Broker authority is independent of this Home-side association lookup. */
export async function readBrokerHostedDeploymentTarget(input: DeploymentBrokerInspectionInputV1, requesterAccountId: string,
    authentication: DeploymentAuthentication, signal: AbortSignal,
) {
    const signed = input.brokerInspection;
    const request = signed.request;
    if (request.operation !== 'vercel.inspect') return failure('broker_operation_unavailable');
    if (request.accountId !== requesterAccountId || authentication.authenticationAuthority !== 'present_user') {
        return failure('broker_signer_unavailable');
    }
    const scope = { serverId: request.homeId, projectSourceId: request.projectSourceId,
        ...(input.environmentId === undefined ? {} : { environmentId: input.environmentId }) };
    const metadata = await inReadSnapshot(tx => readHostedTargetCheckScopeInTx(tx, { ...scope, requesterAccountId, authentication }));
    if (!metadata.ok) return failure(metadata.error);
    if (metadata.source.revision !== request.sourceRevision) return failure('resource_changed');
    const inspection = await submitPrivateBrokerOperation(signed, DeploymentTargetCheckResultV1Schema, signal);
    return projectHostedTargetAssociation(inspection, { ...scope, target: {
        pluginId: PRIVATE_VERCEL_BROKER_PLUGIN_ID, localId: hostedApiDeploymentTargets[`${PRIVATE_VERCEL_BROKER_PLUGIN_ID}/vercel`].contributionId,
    } }, 'vercel', metadata.owner, requesterAccountId, authentication);
}

async function projectHostedTargetAssociation(inspection: DeploymentTargetCheckResultV1 | ActionExecuteFailure,
    input: Pick<DeploymentTargetHostedCheckInputV1, 'serverId' | 'environmentId' | 'target'>, targetKind: string,
    owner: Extract<Awaited<ReturnType<typeof readHostedTargetCheckScopeInTx>>, { ok: true }>['owner'],
    requesterAccountId: string, authentication: DeploymentAuthentication,
): Promise<DeploymentTargetCheckResultV1 | ActionExecuteFailure> {
    if (!('kind' in inspection) || inspection.kind !== 'ready') return inspection;
    const association = await inReadSnapshot(tx => findExistingDeploymentTargetLinkV1({
        serverId: input.serverId, environmentId: input.environmentId, source: { kind: 'plugin', contribution: input.target },
        targetKind, provider: inspection.provider,
    }, {
        list: (selection, cursor) => listDeploymentTargetLinksInTx(tx, requesterAccountId, {
            serverId: input.serverId, scope: owner, selection, cursor,
        }, authentication),
        async providerIdentities(links) {
            const reads = await readPlainDeploymentContentsInTx(tx, requesterAccountId, links.map(reference => ({
                owner, reference, expectedStoredKind: DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1,
                access: 'read' as const, open: readDeploymentTargetLinkArtifactV1,
            })));
            return reads.map(read => {
                if (!read.ok || !read.content?.providerIdentity) {
                    throw createActionExecuteFailureError(failure(read.ok ? 'deployment_content_unavailable' : read.error));
                }
                return read.content.providerIdentity;
            });
        },
    })).catch((error: unknown) => {
        const refused = parseActionExecuteFailure(error);
        if (!refused) throw error;
        return refused;
    });
    if (association && 'errorCode' in association) return association;
    return association ? { kind: 'alreadyLinked' as const, association } : inspection;
}
