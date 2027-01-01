import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { BROKER_BUILD_LOG_READ_PATH_V1, BrokerBuildLogReadSuccessV1Schema, readBrokerBuildLogReaderAddressV1,
    type DeploymentHostedBuildLogHttpInputV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { projectHostedDeploymentRoleAddressV1 } from '@happier-dev/protocol/deployments/deploymentDeployIntentV1';
import { runHostedDeploymentBuildLogs } from '@/app/workers/hostedDeploymentTargetRead';
import { inTx } from '@/storage/inTx';
import { deploymentFailure, type DeploymentAuthentication } from './deploymentAdmission';
import { admitHostedDeploymentBuildLogsInTx } from './hostedDeploymentReceiptRead';
import { submitPrivateBrokerRequest } from './privateBroker/submitPrivateBrokerOperation';

const signerUnavailable = { ok: false, error: 'broker_signer_unavailable', errorCode: 'broker_signer_unavailable' } as const;

export async function readHostedDeploymentBuildLogs(accountId: string, authentication: DeploymentAuthentication,
    { brokerRead, ...input }: DeploymentHostedBuildLogHttpInputV1, requestId: string, signal: AbortSignal) {
    if (input.machineId !== undefined || input.installationId !== undefined) {
        return deploymentFailure('unsupported_action');
    }
    const { serverId, environmentId, deploymentId, cursor, ref, tail } = input;
    const admitted = await inTx(tx => admitHostedDeploymentBuildLogsInTx(tx, accountId, authentication, input, requestId));
    if (!admitted.ok) return admitted;
    if (admitted.kind === 'broker') {
        if (!brokerRead) return signerUnavailable;
        const address = readBrokerBuildLogReaderAddressV1(brokerRead);
        if (!address || address.accountId !== accountId || address.homeId !== serverId
            || (brokerRead.kind === 'owner' && !sameStrictJsonValue(brokerRead.request.selection, input))) {
            return signerUnavailable;
        }
        return submitPrivateBrokerRequest(BROKER_BUILD_LOG_READ_PATH_V1, {
            reader: brokerRead, selection: input, original: admitted.brokerJob,
        }, BrokerBuildLogReadSuccessV1Schema, signal);
    }
    const { selected, row, receipt, providerDeploymentId, environmentRevision, secret } = admitted;
    const { target, claim } = selected.target;
    const targetLinkId = selected.link.id;
    const operands = {
        ...projectHostedDeploymentRoleAddressV1({ serverId, environmentId, environmentRevision,
            targetLinkId, targetLinkRevision: selected.link.revision, claim }),
        deploymentId, expectedDeploymentRevision: row.revision, actionOperationId: receipt.operation.operands.actionOperationId,
        providerDeploymentId, cursor, ref, tail,
    };
    return runHostedDeploymentBuildLogs(target, operands, secret, signal);
}
