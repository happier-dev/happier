import { BROKER_JOBS_PATH_V1, BrokerJobSuccessV1Schema } from '@happier-dev/protocol/broker/brokerJobV1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { projectHostedDeploymentInspectionOperands } from '@happier-dev/protocol/deployments/deploymentTargetInspectionV1';
import { findExistingDeploymentTargetLinkV1, readDeploymentTargetInspectionV1 } from '@happier-dev/deployments';
import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import { createActionExecuteFailureError, parseActionExecuteFailure, projectActionFailureCauseV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { DEPLOYMENT_BROKER_PRIVATE_INSPECT_HTTP_PATH_V1, DeploymentTargetCheckResultV1Schema, DeploymentTargetHostedOptionsResultV1Schema, PRIVATE_VERCEL_BROKER_PLUGIN_ID, type DeploymentBrokerInspectionInputV1,
    type DeploymentHostedTargetReadV1, type DeploymentTargetCheckResultV1, type DeploymentTargetHostedCheckInputV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { isPrivateBrokerCredentialResourceId } from '@happier-dev/protocol/deployments/deploymentIdentifiersV1';
import { readProjectSourceRepositoryIdentityV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';

import { mintDeploymentTargetCheckSecretUseInTx, readHostedTargetCheckScopeInTx } from '@/app/account/savedSecrets/admittedSecretUse';
import { readPinnedHostedDeploymentBrokerEntryDigestInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { readPlatformDeploymentContributionKey, readPlatformDeploymentTarget } from '@/app/workers/platformTargetRole';
import { prepareHostedApiDeploymentTargetRead } from '@/app/workers/hostedWorkerExecution';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import type { DeploymentAuthentication } from './deploymentAdmission';
import { plainDeploymentTargetLinkReadInput, readPlainDeploymentContentsInTx } from './deploymentStoredContent';
import { listDeploymentTargetLinksInTx } from './deploymentTargetLinkReadService';
import { submitPrivateBrokerRequest } from './privateBroker/submitPrivateBrokerOperation';

function failure(errorCode: string): ActionExecuteFailure {
    return { ok: false, errorCode, error: errorCode };
}

export async function readHostedDeploymentTarget({ brokerJob, ...input }: DeploymentHostedTargetReadV1,
    requesterAccountId: string, requestId: string, authentication: DeploymentAuthentication, signal: AbortSignal,
) {
    if (isPrivateBrokerCredentialResourceId(input.hostedCredential.resourceId)) return failure('broker_operation_unavailable');
    const key = readPlatformDeploymentContributionKey(input.target.pluginId, input.target.localId);
    if (!key) return failure('target_unavailable');
    const target = readPlatformDeploymentTarget(key);
    // The Saved Secret open records Home Activity before the provider call.
    const prepared = await inTx(async tx => {
        const scope = { ...input, requesterAccountId, authentication };
        const admitted = brokerJob
            ? await readHostedTargetCheckScopeInTx(tx, scope, { privateBroker: true })
            : await mintDeploymentTargetCheckSecretUseInTx(tx, {
                ...scope, requestId, reportCheckSignerUnavailable: !('fieldPath' in input),
            });
        if (!admitted.ok) return admitted;
        const repository = readProjectSourceRepositoryIdentityV1(admitted.repository);
        if (!repository) return { ok: false as const, error: 'repository_required' };
        const operation = 'fieldPath' in input
            ? { kind: 'options' as const, input }
            : { kind: 'inspect' as const, input: projectHostedDeploymentInspectionOperands({
                selection: input, repository, requesterAccountId, target, environment: admitted.environment,
            }) };
        const pinned = await readPinnedHostedDeploymentBrokerEntryDigestInTx(tx, requesterAccountId, input.hostedCredential, authentication);
        if (!pinned.ok) return pinned;
        const { entryDigest } = pinned;
        if (entryDigest || brokerJob) {
            if (!entryDigest || !brokerJob || authentication.authenticationAuthority !== 'present_user') {
                return { ok: false as const, error: 'broker_signer_unavailable' };
            }
            const { actionId, homeId, requester, entries } = brokerJob.press.request;
            if (actionId !== DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1 || homeId !== input.serverId
                || requester.accountId !== requesterAccountId || requester.sessionId !== null
                || entries.length !== 1 || entries[0]?.entryDigest !== entryDigest) {
                return { ok: false as const, error: 'broker_signer_unavailable' };
            }
            const expected = operation.kind === 'options'
                ? { kind: 'options', selection: input }
                : { kind: 'check', selection: input, operands: operation.input };
            if (createCanonicalJsonSigningInput(brokerJob.input) !== createCanonicalJsonSigningInput(expected)) {
                return { ok: false as const, error: 'deployment_conflict' };
            }
            return { ok: true as const, owner: admitted.owner, read: async () => {
                const result = await submitPrivateBrokerRequest(BROKER_JOBS_PATH_V1, brokerJob, BrokerJobSuccessV1Schema, signal);
                if (!result.ok) throw createActionExecuteFailureError(result);
                return result.result;
            } };
        }
        if (admitted.use === undefined) return { ok: false as const, error: 'broker_signer_unavailable' };
        const adapter = await prepareHostedApiDeploymentTargetRead(tx, admitted.use, key, operation, signal);
        return adapter.ok ? { ...adapter, owner: admitted.owner } : adapter;
    });
    if (!prepared.ok) return failure(prepared.error);
    let output: unknown;
    try {
        output = await prepared.read();
    } catch (error) {
        const refusal = parseActionExecuteFailure(error);
        if (refusal) return refusal;
        if (!isPluginError(error)) throw error;
        return { ...failure(error.code),
            ...(error.code === 'missing_option_dependency' && error.details !== undefined ? { details: error.details } : {}),
            failureCause: projectActionFailureCauseV1(error, 'fieldPath' in input ? 'deployment.target.options' : 'deployment.target.check') };
    }
    if ('fieldPath' in input) {
        const parsed = DeploymentTargetHostedOptionsResultV1Schema.safeParse(output);
        return parsed.success ? parsed.data : failure('provider_response_invalid');
    }
    const inspection = brokerJob
        ? DeploymentTargetCheckResultV1Schema.safeParse(output).data ?? failure('provider_response_invalid')
        : readDeploymentTargetInspectionV1(output);
    const result = await projectHostedTargetAssociation(inspection, input, target.targetKind, prepared.owner, requesterAccountId, authentication);
    if (input.branch !== undefined && 'kind' in result && result.kind === 'ready') {
        const checkedBranch = result.provider.preparedNative?.gitBranch;
        // A platform that names no branch has nothing to compare for a key the Home holds.
        if ((brokerJob || checkedBranch !== undefined) && input.branch !== checkedBranch) return { ...failure('deployment_conflict'), details: {
            branch: input.branch, ...(checkedBranch === undefined ? {} : { checkedBranch }),
        } };
    }
    return result;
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
    const metadata = await inReadSnapshot(tx => readHostedTargetCheckScopeInTx(tx, { ...scope, requesterAccountId, authentication }, { privateBroker: true }));
    if (!metadata.ok) return failure(metadata.error);
    if (!metadata.source || metadata.source.revision !== request.sourceRevision) return failure('resource_changed');
    const inspection = await submitPrivateBrokerRequest(
        DEPLOYMENT_BROKER_PRIVATE_INSPECT_HTTP_PATH_V1, signed, DeploymentTargetCheckResultV1Schema, signal,
    );
    return projectHostedTargetAssociation(inspection, { ...scope, target: {
        pluginId: PRIVATE_VERCEL_BROKER_PLUGIN_ID, localId: readPlatformDeploymentTarget(`${PRIVATE_VERCEL_BROKER_PLUGIN_ID}/vercel`).contributionId,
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
            const reads = await readPlainDeploymentContentsInTx(tx, requesterAccountId,
                links.map(reference => plainDeploymentTargetLinkReadInput(owner, reference, 'read')), authentication);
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
