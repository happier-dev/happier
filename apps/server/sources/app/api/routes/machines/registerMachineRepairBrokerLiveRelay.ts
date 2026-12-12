import { createHash, timingSafeEqual } from 'node:crypto';
import {
    MACHINE_REPAIR_BROKER_CHALLENGE_RPC_METHOD_V1,
    MACHINE_REPAIR_BROKER_LIVE_RELAY_HTTP_PATH_V1,
    MACHINE_REPAIR_BROKER_LIVE_RPC_METHOD_V1,
    MachineRepairBrokerLiveRelayRequestV1Schema,
    SignedMachineRepairBrokerDaemonChallengeV1Schema,
    SignedMachineRepairBrokerDaemonReceiptV1Schema,
    SignedMachineRepairBrokerKeyRemovalReceiptV1Schema,
    type MachineRepairBrokerLiveRelayResultV1,
} from '@happier-dev/protocol/machines/managed/repairBrokerV1';

import { readPrivateRepairBrokerRelayToken } from '@/app/machines/privateRepairBrokerHome';
import type { Fastify } from '../../types';

const uncertain = { kind: 'outcome_uncertain' } as const satisfies MachineRepairBrokerLiveRelayResultV1;

export function registerMachineRepairBrokerLiveRelay(app: Fastify, env: NodeJS.ProcessEnv): void {
    const token = readPrivateRepairBrokerRelayToken(env);
    if (!token) return;
    const tokenHash = createHash('sha256').update(token).digest();

    app.post(MACHINE_REPAIR_BROKER_LIVE_RELAY_HTTP_PATH_V1, async (request, reply) => {
        const authorization = request.headers.authorization;
        if (!authorization?.startsWith('Bearer ')
            || !timingSafeEqual(tokenHash, createHash('sha256').update(authorization.slice(7)).digest())) {
            return reply.code(403).send(uncertain);
        }
        const command = MachineRepairBrokerLiveRelayRequestV1Schema.safeParse(request.body);
        if (!command.success) return reply.code(400).send(uncertain);
        const { data } = command;
        const { accountId, machineId } = data.kind === 'probe' ? data.probe : data.dispatch.dispatch.request;
        const method = data.kind === 'probe' ? MACHINE_REPAIR_BROKER_CHALLENGE_RPC_METHOD_V1 : MACHINE_REPAIR_BROKER_LIVE_RPC_METHOD_V1;
        try {
            const result = await app.forwardRpcForUser({
                userId: accountId,
                method: `${machineId}:${method}`,
                params: data.kind === 'probe' ? data.probe : data.dispatch,
            });
            if (!result.ok) {
                // Only a no-effect probe leaves the broker free to ask the independently trusted guest.
                return data.kind === 'probe' && result.errorCode === 'target_unavailable'
                    ? { kind: 'delivery_unavailable' } : uncertain;
            }
            if (data.kind === 'probe') {
                const challenge = SignedMachineRepairBrokerDaemonChallengeV1Schema.safeParse(result.result);
                return challenge.success ? { kind: 'daemon_challenge', challenge: challenge.data } : uncertain;
            }
            if (data.dispatch.dispatch.request.operation === 'machine.repair.withdraw') {
                const receipt = SignedMachineRepairBrokerKeyRemovalReceiptV1Schema.safeParse(result.result);
                return receipt.success ? { kind: 'key_removal_result', receipt: receipt.data } : uncertain;
            }
            const receipt = SignedMachineRepairBrokerDaemonReceiptV1Schema.safeParse(result.result);
            return receipt.success ? { kind: 'daemon_result', receipt: receipt.data } : uncertain;
        } catch {
            return uncertain;
        }
    });
}
