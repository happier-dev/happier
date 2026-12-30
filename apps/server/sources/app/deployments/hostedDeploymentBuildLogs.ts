import { isDeepStrictEqual } from 'node:util';
import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import { PROVIDER_REDACTION_REPLACEMENT, redactPluginInvocationResultData } from '@happier-dev/cli-common/plugins/http';
import { projectHostedDeploymentRoleAddressV1 } from '@happier-dev/protocol/deployments/deploymentDeployIntentV1';
import { DeploymentLogsReadSuccessV1Schema, type DeploymentLogsReadInputV1 } from '@happier-dev/protocol/deployments/deploymentReadsV1';

import { readAdmittedHostedDeploymentCredentialInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { createHostedDeploymentHttp } from '@/app/workers/hostedDeploymentTargetRead';
import { readPlatformDeploymentTarget, runPlatformTargetRole } from '@/app/workers/platformTargetRole';
import { inTx } from '@/storage/inTx';
import { canAdmitHostedDeployment, deploymentFailure, type DeploymentAuthentication } from './deploymentAdmission';
import { loadDeploymentEnvironmentInTx } from './deploymentEnvironmentService';
import { readHostedDeploymentReceipt, readHostedDeploymentRoleTargetInTx } from './deploymentHostedOperation';
import { isPrivateDeploymentBrokerConfigured } from './privateBroker/submitPrivateBrokerOperation';

type Input = Extract<DeploymentLogsReadInputV1, { kind: 'build' }>;

export async function readHostedDeploymentBuildLogs(accountId: string, authentication: DeploymentAuthentication,
    input: Input, requestId: string, signal: AbortSignal) {
    if (isPrivateDeploymentBrokerConfigured() || input.machineId !== undefined || input.installationId !== undefined) {
        return deploymentFailure('unsupported_action');
    }
    const { serverId, environmentId, deploymentId, cursor, ref, tail } = input;
    const role = 'logs.build';
    const admitted = await inTx(async tx => {
        const loaded = await loadDeploymentEnvironmentInTx(tx, accountId, serverId, environmentId, authentication);
        if (!loaded.ok) return loaded;
        if (!canAdmitHostedDeployment(loaded.admission.owner, accountId, authentication)) return deploymentFailure('deployment_access_denied');
        const account = await tx.account.findUnique({ where: { id: accountId }, select: { encryptionMode: true } });
        if (account?.encryptionMode !== 'plain') return deploymentFailure('unsupported_action');
        const row = await tx.deployment.findFirst({ where: { id: deploymentId, environmentId },
            select: { revision: true, targetLinkId: true, acceptedHostedOperation: true } });
        if (!row) return deploymentFailure('deployment_unavailable');
        if (input.targetLinkId !== undefined && input.targetLinkId !== row.targetLinkId) return deploymentFailure('deployment_conflict');
        const receipt = readHostedDeploymentReceipt(row.acceptedHostedOperation);
        if (!receipt || receipt.brokerJob || receipt.brokerEffect || receipt.brokerGrantEffect) {
            return deploymentFailure('unsupported_action');
        }
        const selected = await readHostedDeploymentRoleTargetInTx(tx, accountId, loaded, row.targetLinkId, role);
        if (!selected.ok) return selected;
        const { target, claim } = selected.target;
        const original = receipt.operation.operands;
        if (receipt.target !== target || !isDeepStrictEqual(original.providerIdentity, claim.providerIdentity)
            || !isDeepStrictEqual(original.providerEnvironment, claim.providerEnvironment)) return deploymentFailure('deployment_conflict');
        const providerDeploymentId = receipt.pendingAtProvider?.providerDeploymentId
            ?? (receipt.outcome && 'result' in receipt.outcome ? receipt.outcome.result.providerDeploymentId : undefined);
        if (!providerDeploymentId) return deploymentFailure('deployment_content_unavailable');
        const credential = await readAdmittedHostedDeploymentCredentialInTx(tx, {
            requesterAccountId: accountId, bindingId: environmentId, jobId: requestId,
        }, selected.pin);
        if (!credential.ok) return { ok: false as const, error: credential.error, errorCode: credential.error };
        const targetLinkId = selected.link.id;
        const operands = {
            ...projectHostedDeploymentRoleAddressV1({ serverId, environmentId, environmentRevision: loaded.row.revision,
                targetLinkId, targetLinkRevision: selected.link.revision, claim }),
            deploymentId, expectedDeploymentRevision: row.revision, actionOperationId: original.actionOperationId,
            providerDeploymentId, cursor, ref, tail,
        };
        return { ok: true as const, target, targetLinkId, operands, secret: credential.value.secretValue };
    });
    if (!admitted.ok) return admitted;
    try {
        signal.throwIfAborted();
        const http = createHostedDeploymentHttp(readPlatformDeploymentTarget(admitted.target), admitted.secret, globalThis.fetch);
        const logs = await runPlatformTargetRole(admitted.target, role, admitted.operands, { http, signal, now: Date.now });
        return DeploymentLogsReadSuccessV1Schema.parse({ ok: true, kind: 'build', environmentId, deploymentId,
            targetLinkId: admitted.targetLinkId,
            logs: redactPluginInvocationResultData(logs, text =>
                text.replaceAll(admitted.secret, PROVIDER_REDACTION_REPLACEMENT)) });
    } catch (error) {
        const code = signal.aborted ? 'cancelled' : isPluginError(error) ? error.code : 'deployment_log_unavailable';
        return { ok: false as const, error: code, errorCode: code };
    }
}
