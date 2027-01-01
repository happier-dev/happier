import { isDeepStrictEqual } from 'node:util';
import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DeploymentReceiptObserveInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { VERCEL_DEPLOYMENT_TARGET_KEY_V1 } from '@happier-dev/protocol/deployments/vercelDeploymentIdentityV1';
import type { z } from 'zod';
import { DeploymentTargetRoleResultV1Schema } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';

import { readAdmittedHostedDeploymentCredentialInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { runHostedDeploymentLifecycle } from '@/app/workers/hostedDeploymentTargetRead';
import { inTx, type Tx } from '@/storage/inTx';
import { canAdmitHostedDeployment, canAdmitHostedTeamDeployment, canDeployDeploymentEnvironment, deploymentFailure, type DeploymentAuthentication } from './deploymentAdmission';
import { deploymentWriteIsolationLevel, loadDeploymentEnvironmentInTx } from './deploymentEnvironmentService';
import { readHostedDeploymentReceipt, readHostedDeploymentRoleTargetInTx, readHostedProviderDeploymentId } from './deploymentHostedOperation';
import { settleRecoveredHostedObservationInTx } from './deploymentService';
import { observePrivateDeploymentJob } from './hostedDeploymentOperationContract';
import { isTeamHostedDeploymentEnvironmentInTx } from './deploymentStoredContent';
import { readDeploymentCredentialCustody } from './privateBroker/submitPrivateBrokerOperation';

/** Admit a read of the exact accepted deployment using the current matching Link credential. */
async function admitHostedDeploymentReceiptReadInTx(tx: Tx, accountId: string, authentication: DeploymentAuthentication,
    input: Readonly<{ serverId: string; environmentId: string; deploymentId: string; targetLinkId?: string }>,
    role: 'observe' | 'logs.build',
) {
    const { serverId, environmentId, deploymentId } = input;
    const loaded = await loadDeploymentEnvironmentInTx(tx, accountId, serverId, environmentId, authentication);
    if (!loaded.ok) return loaded;
    const { owner } = loaded.admission;
    if (owner.kind === 'team') {
        if (!canAdmitHostedTeamDeployment(authentication)
            || !canDeployDeploymentEnvironment(loaded.admission, loaded.row)
            || !await isTeamHostedDeploymentEnvironmentInTx(tx, owner, loaded.row)) {
            return deploymentFailure('deployment_access_denied');
        }
    } else if (!canAdmitHostedDeployment(owner, accountId, authentication)) {
        return deploymentFailure('deployment_access_denied');
    }
    const row = await tx.deployment.findFirst({ where: { id: deploymentId, environmentId },
        select: { id: true, environmentId: true, revision: true, actionOperationId: true, state: true,
            targetLinkId: true, acceptedHostedOperation: true } });
    if (!row) return deploymentFailure('deployment_unavailable');
    if (input.targetLinkId !== undefined && input.targetLinkId !== row.targetLinkId) return deploymentFailure('deployment_conflict');
    const receipt = readHostedDeploymentReceipt(row.acceptedHostedOperation);
    if (!receipt || receipt.brokerEffect) return deploymentFailure('unsupported_action');
    const brokerJob = receipt.brokerJob ?? receipt.brokerPush;
    if (role === 'logs.build' && brokerJob) return { ok: true as const, kind: 'broker' as const, brokerJob };
    const custody = readDeploymentCredentialCustody();
    if (role === 'logs.build' && custody === 'broker') return deploymentFailure('unsupported_action');
    if (owner.kind === 'team' && custody !== 'home') return deploymentFailure('deployment_access_denied');
    if (role === 'observe' && (row.state !== 'outcome_unknown' || !receipt.outcome)) return deploymentFailure('unsupported_action');
    if (!brokerJob) {
        const account = await tx.account.findUnique({ where: { id: accountId }, select: { encryptionMode: true } });
        if (account?.encryptionMode !== 'plain') return deploymentFailure('unsupported_action');
    }
    const selected = await readHostedDeploymentRoleTargetInTx(tx, accountId, loaded, row.targetLinkId, role, authentication);
    if (!selected.ok) return selected;
    const { target, claim } = selected.target;
    const original = receipt.operation.operands;
    if (receipt.target !== target || !isDeepStrictEqual(original.providerIdentity, claim.providerIdentity)
        || !isDeepStrictEqual(original.providerEnvironment, claim.providerEnvironment)) return deploymentFailure('deployment_conflict');
    return { ok: true as const, kind: 'target' as const, row, receipt, selected, environmentRevision: loaded.row.revision,
        providerDeploymentId: readHostedProviderDeploymentId(receipt) };
}

async function readHostedReceiptCredentialInTx(tx: Tx, accountId: string, environmentId: string, requestId: string,
    pin: Parameters<typeof readAdmittedHostedDeploymentCredentialInTx>[2],
) {
    const credential = await readAdmittedHostedDeploymentCredentialInTx(tx, {
        requesterAccountId: accountId, bindingId: environmentId, jobId: requestId,
    }, pin);
    if (!credential.ok) return { ok: false as const, error: credential.error, errorCode: credential.error };
    return { ok: true as const, secret: credential.value.secretValue };
}

export async function admitHostedDeploymentBuildLogsInTx(tx: Tx, accountId: string, authentication: DeploymentAuthentication,
    input: Parameters<typeof admitHostedDeploymentReceiptReadInTx>[3], requestId: string,
) {
    const admitted = await admitHostedDeploymentReceiptReadInTx(tx, accountId, authentication, input, 'logs.build');
    if (!admitted.ok || admitted.kind === 'broker') return admitted;
    if (!admitted.providerDeploymentId) return deploymentFailure('deployment_content_unavailable');
    const credential = await readHostedReceiptCredentialInTx(tx, accountId, input.environmentId, requestId, admitted.selected.pin);
    if (!credential.ok) return credential;
    return { ...admitted, providerDeploymentId: admitted.providerDeploymentId, secret: credential.secret };
}

/** Check the exact admitted receipt once through its existing provider reader. */
export async function observeHostedDeploymentReceipt(accountId: string, authentication: DeploymentAuthentication,
    input: z.output<typeof DeploymentReceiptObserveInputV1Schema>, requestId: string, signal: AbortSignal,
) {
    const admitted = await inTx(async tx => {
        const admitted = await admitHostedDeploymentReceiptReadInTx(tx, accountId, authentication, input, 'observe');
        if (!admitted.ok) return admitted;
        if (admitted.kind === 'broker') return deploymentFailure('unsupported_action');
        const { receipt, selected, providerDeploymentId } = admitted;
        if (receipt.brokerJob && receipt.brokerJob.press.request.requester.accountId !== accountId) {
            return deploymentFailure('deployment_access_denied');
        }
        const job = receipt.brokerJob ?? receipt.brokerPush;
        if (job) return { ...admitted, job };
        if (readDeploymentCredentialCustody() === 'broker') return deploymentFailure('unsupported_action');
        if (!providerDeploymentId && (receipt.target !== VERCEL_DEPLOYMENT_TARGET_KEY_V1 || receipt.operation.role !== 'deploy')) {
            return { ok: false as const, error: 'outcome_unknown', errorCode: 'outcome_unknown' };
        }
        const credential = await readHostedReceiptCredentialInTx(tx, accountId, input.environmentId, requestId, selected.pin);
        return credential.ok ? { ...admitted, job: undefined, secret: credential.secret } : credential;
    });
    if (!admitted.ok) return admitted;
    const { row, receipt, providerDeploymentId } = admitted;
    let result;
    try {
        signal.throwIfAborted();
        if (admitted.job !== undefined) {
            const observed = await observePrivateDeploymentJob(admitted.job, signal);
            if (!observed.ok) return observed;
            result = observed.result;
        } else {
            result = DeploymentTargetRoleResultV1Schema.parse(await runHostedDeploymentLifecycle(receipt.target, receipt.operation,
                row, providerDeploymentId, 'observe', admitted.secret, signal));
        }
    } catch (error) {
        if (signal.aborted) return { ok: false as const, error: 'cancelled', errorCode: 'cancelled' };
        if (isPluginError(error)) return { ok: false as const, error: error.code, errorCode: error.code,
            failureCause: projectActionFailureCauseV1(error, 'deployment.hosted.observe') };
        return { ok: false as const, error: 'outcome_unknown', errorCode: 'outcome_unknown' };
    }
    if (signal.aborted) return { ok: false as const, error: 'cancelled', errorCode: 'cancelled' };
    if (result.state === 'outcome_unknown' || !result.providerDeploymentId) return { ok: false as const, error: 'outcome_unknown', errorCode: 'outcome_unknown' };
    return inTx(tx => settleRecoveredHostedObservationInTx(tx, accountId, row, result),
        { isolationLevel: deploymentWriteIsolationLevel() });
}
