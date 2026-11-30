import { HANDOFF_FINITE_EXPORT_SERVER_ORIGIN, HandoffFiniteExportPreparedV1Schema,
    type HandoffFiniteExportPrepareV1 } from '@happier-dev/protocol/socketRpc';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { SocketRpcMachineAdmissionContextV1 } from '@happier-dev/protocol/machines/machineAccessV1';

import { readVerifiedMachineSocketInstallationIdFromSocketData } from '@/app/api/socket/machineSocketInstallationProof';
import type { RpcAckResponseEmitter } from '@/app/api/socket/rpc/_types';
import { eventRouter } from '@/app/events/connectionEventRouter';
import { isServerFeatureEnabledForHome } from '@/app/features/catalog/serverFeatureGate';
import { mintAdmittedFiniteTransferCarrier } from './mintAdmittedFiniteTransferCarrier';

export async function prepareSessionHandoffFiniteCarrier(input: Readonly<{
    exporter: SocketRpcMachineAdmissionContextV1;
    receiver: HandoffFiniteExportPrepareV1['receiver'];
    sessionId: string;
    handoffId: string;
    root?: HandoffFiniteExportPrepareV1['root'];
    carrierPublicKey: string;
}>) {
    const { exporter, receiver } = input;
    const allowServerRelay = exporter.actorAccountId === exporter.custodianAccountId
        && exporter.actorAccountId === receiver.custodianAccountId
        && await isServerFeatureEnabledForHome('machines.transfer.serverRouted');
    const unavailable = { kind: 'unavailable' as const, allowServerRelay };
    const carrier = await mintAdmittedFiniteTransferCarrier({ exporter, receiver, carrierPublicKey: input.carrierPublicKey });
    if (!carrier) return unavailable;
    const request: HandoffFiniteExportPrepareV1 = {
        t: 'session_handoff_finite_export_v1', handoffId: input.handoffId, sessionId: input.sessionId,
        actorAccountId: exporter.actorAccountId, carrierGrantId: carrier.grant.payload.grantId,
        exporter: { machineId: exporter.machineId, installationId: exporter.installationId, custodianAccountId: exporter.custodianAccountId },
        receiver, ...(input.root ? { root: input.root } : {}),
    };
    const matches = (target: RpcAckResponseEmitter) => target.data?.clientType === 'machine-scoped'
        && target.data.userId === exporter.custodianAccountId && target.data.machineId === exporter.machineId
        && readVerifiedMachineSocketInstallationIdFromSocketData(target.data) === exporter.installationId;
    const response = await eventRouter.forwardServerOwnedRpc({
        method: `${exporter.machineId}:${RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE}`,
        targetUserId: exporter.custodianAccountId, callParams: request, machineAdmission: exporter,
        authorization: HANDOFF_FINITE_EXPORT_SERVER_ORIGIN,
        targetGuard: {
            filterTargets: async targets => targets.filter(matches),
            runOperation: async ({ target, readLatestTarget, operation }) => {
                const latest = await readLatestTarget();
                if (!matches(target) || !latest || !matches(latest)) return { status: 'unavailable' };
                return { status: 'current', value: await operation() };
            },
        },
    });
    if (!response?.ok) {
        return response?.errorCode === 'RPC_FORBIDDEN' ? { kind: 'refused' as const } : unavailable;
    }
    if (response.result && typeof response.result === 'object'
        && 'errorCode' in response.result && response.result.errorCode === 'handoff_export_forbidden') {
        return { kind: 'refused' as const };
    }
    const prepared = HandoffFiniteExportPreparedV1Schema.safeParse(response.result);
    return prepared.success ? { kind: 'ready' as const, carrier, prepared: prepared.data, allowServerRelay }
        : { kind: 'refused' as const };
}
