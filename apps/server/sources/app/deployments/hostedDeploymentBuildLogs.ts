import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import { PROVIDER_REDACTION_REPLACEMENT, redactPluginInvocationResultData } from '@happier-dev/cli-common/plugins/http';
import { projectHostedDeploymentRoleAddressV1 } from '@happier-dev/protocol/deployments/deploymentDeployIntentV1';
import { DeploymentLogsReadSuccessV1Schema, type DeploymentLogsReadInputV1 } from '@happier-dev/protocol/deployments/deploymentReadsV1';

import { createHostedDeploymentHttp } from '@/app/workers/hostedDeploymentTargetRead';
import { readPlatformDeploymentTarget, runPlatformTargetRole } from '@/app/workers/platformTargetRole';
import { inTx } from '@/storage/inTx';
import { deploymentFailure, type DeploymentAuthentication } from './deploymentAdmission';
import { admitHostedDeploymentReceiptReadInTx } from './hostedDeploymentReceiptRead';
import { readDeploymentCredentialCustody } from './privateBroker/submitPrivateBrokerOperation';

type Input = Extract<DeploymentLogsReadInputV1, { kind: 'build' }>;

export async function readHostedDeploymentBuildLogs(accountId: string, authentication: DeploymentAuthentication,
    input: Input, requestId: string, signal: AbortSignal) {
    if (readDeploymentCredentialCustody() === 'broker' || input.machineId !== undefined || input.installationId !== undefined) {
        return deploymentFailure('unsupported_action');
    }
    const { serverId, environmentId, deploymentId, cursor, ref, tail } = input;
    const role = 'logs.build';
    const admitted = await inTx(tx => admitHostedDeploymentReceiptReadInTx(tx, accountId, authentication, input, role, requestId));
    if (!admitted.ok) return admitted;
    const { selected, row, receipt, providerDeploymentId, environmentRevision, secret } = admitted;
    const { target, claim } = selected.target;
    const targetLinkId = selected.link.id;
    const operands = {
        ...projectHostedDeploymentRoleAddressV1({ serverId, environmentId, environmentRevision,
            targetLinkId, targetLinkRevision: selected.link.revision, claim }),
        deploymentId, expectedDeploymentRevision: row.revision, actionOperationId: receipt.operation.operands.actionOperationId,
        providerDeploymentId, cursor, ref, tail,
    };
    try {
        signal.throwIfAborted();
        const http = createHostedDeploymentHttp(readPlatformDeploymentTarget(target), secret, globalThis.fetch);
        const logs = await runPlatformTargetRole(target, role, operands, { http, signal, now: Date.now });
        return DeploymentLogsReadSuccessV1Schema.parse({ ok: true, kind: 'build', environmentId, deploymentId,
            targetLinkId,
            logs: redactPluginInvocationResultData(logs, text =>
                text.replaceAll(secret, PROVIDER_REDACTION_REPLACEMENT)) });
    } catch (error) {
        const code = signal.aborted ? 'cancelled' : isPluginError(error) ? error.code : 'deployment_log_unavailable';
        return { ok: false as const, error: code, errorCode: code };
    }
}
