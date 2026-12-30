import { isDeepStrictEqual } from 'node:util';
import { DeploymentTargetRoleResultV1Schema } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import type { DeploymentReceiptHeaderV1 } from '@happier-dev/protocol';

import { readAdmittedHostedDeploymentCredentialInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { createHostedDeploymentHttp } from '@/app/workers/hostedDeploymentTargetRead';
import { readPlatformDeploymentTarget, runPlatformTargetRole } from '@/app/workers/platformTargetRole';
import { inTx, type Tx } from '@/storage/inTx';
import { canAdmitHostedDeployment, deploymentFailure, type DeploymentAuthentication } from './deploymentAdmission';
import { deploymentWriteIsolationLevel, loadDeploymentEnvironmentInTx } from './deploymentEnvironmentService';
import { readHostedDeploymentReceipt, readHostedDeploymentRoleTargetInTx, readHostedProviderDeploymentId } from './deploymentHostedOperation';
import { settleRecoveredHostedObservationInTx } from './deploymentService';
import { projectHostedDeploymentLifecycleOperands } from './hostedDeploymentOperationContract';
import { isPrivateDeploymentBrokerConfigured } from './privateBroker/submitPrivateBrokerOperation';

/** Admit a read of the exact accepted deployment using the current matching Link credential. */
export async function admitHostedDeploymentReceiptReadInTx(tx: Tx, accountId: string, authentication: DeploymentAuthentication,
    input: Readonly<{ serverId: string; environmentId: string; deploymentId: string; targetLinkId?: string; revision?: number }>,
    role: 'observe' | 'logs.build', requestId: string,
) {
    const { serverId, environmentId, deploymentId } = input;
    const loaded = await loadDeploymentEnvironmentInTx(tx, accountId, serverId, environmentId, authentication);
    if (!loaded.ok) return loaded;
    if (!canAdmitHostedDeployment(loaded.admission.owner, accountId, authentication)) return deploymentFailure('deployment_access_denied');
    const account = await tx.account.findUnique({ where: { id: accountId }, select: { encryptionMode: true } });
    if (account?.encryptionMode !== 'plain') return deploymentFailure('unsupported_action');
    const row = await tx.deployment.findFirst({ where: { id: deploymentId, environmentId },
        select: { revision: true, targetLinkId: true, acceptedHostedOperation: true } });
    if (!row) return deploymentFailure('deployment_unavailable');
    if ((input.targetLinkId !== undefined && input.targetLinkId !== row.targetLinkId)
        || (input.revision !== undefined && input.revision !== row.revision)) return deploymentFailure('deployment_conflict');
    const receipt = readHostedDeploymentReceipt(row.acceptedHostedOperation);
    if (!receipt || receipt.brokerJob || receipt.brokerEffect || receipt.brokerGrantEffect) {
        return deploymentFailure('unsupported_action');
    }
    if (role === 'observe' && (!receipt.outcome || !('error' in receipt.outcome))) return deploymentFailure('unsupported_action');
    const selected = await readHostedDeploymentRoleTargetInTx(tx, accountId, loaded, row.targetLinkId, role);
    if (!selected.ok) return selected;
    const { target, claim } = selected.target;
    const original = receipt.operation.operands;
    if (receipt.target !== target || !isDeepStrictEqual(original.providerIdentity, claim.providerIdentity)
        || !isDeepStrictEqual(original.providerEnvironment, claim.providerEnvironment)) return deploymentFailure('deployment_conflict');
    const providerDeploymentId = readHostedProviderDeploymentId(receipt);
    if (!providerDeploymentId) return deploymentFailure('deployment_content_unavailable');
    const credential = await readAdmittedHostedDeploymentCredentialInTx(tx, {
        requesterAccountId: accountId, bindingId: environmentId, jobId: requestId,
    }, selected.pin);
    if (!credential.ok) return { ok: false as const, error: credential.error, errorCode: credential.error };
    return { ok: true as const, row, receipt, selected, environmentRevision: loaded.row.revision,
        providerDeploymentId, secret: credential.value.secretValue };
}

/** A reopened unknown receipt can read its provider result once with restored access. */
export async function recoverHostedDeploymentReceipt(accountId: string, authentication: DeploymentAuthentication, serverId: string,
    deployment: DeploymentReceiptHeaderV1, requestId: string, abortSignal: () => AbortSignal,
) {
    if (deployment.state !== 'outcome_unknown' || deployment.acceptedExecution || isPrivateDeploymentBrokerConfigured()) return;
    const { id, environmentId, revision, actionOperationId } = deployment;
    const admitted = await inTx(tx => admitHostedDeploymentReceiptReadInTx(tx, accountId, authentication, {
        serverId, environmentId, deploymentId: id, revision,
    }, 'observe', requestId));
    if (!admitted.ok) return;
    const signal = abortSignal();
    const { target, operation } = admitted.receipt;
    const operands = projectHostedDeploymentLifecycleOperands(operation, { id, revision, actionOperationId }, admitted.providerDeploymentId);
    const http = createHostedDeploymentHttp(readPlatformDeploymentTarget(target), admitted.secret, globalThis.fetch);
    if (signal.aborted) return;
    let result;
    try {
        result = DeploymentTargetRoleResultV1Schema.parse(await runPlatformTargetRole(target, 'observe', operands, {
            http, signal, now: Date.now,
        }));
    } catch {
        // Whatever kept the platform from answering, the stored refusal is still the receipt's result.
        return;
    }
    const { state } = result;
    if (signal.aborted || (state !== 'succeeded' && state !== 'failed' && state !== 'cancelled' && state !== 'running_unverified')) return;
    return inTx(tx => settleRecoveredHostedObservationInTx(tx, accountId, deployment, result, state),
        { isolationLevel: deploymentWriteIsolationLevel() });
}
