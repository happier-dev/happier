import {
    MACHINE_REPAIR_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1,
    MachineRepairBrokerPublicEnrollmentResultV1Schema,
} from '@happier-dev/protocol/machines/managed/repairBrokerV1';

import { submitPrivateBrokerRequest } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';

/** Enables the transport for a broker that can reach this Home's daemon relay. */
export function readPrivateRepairBrokerRelayToken(env: NodeJS.ProcessEnv): string | undefined {
    const token = env.HAPPIER_PRIVATE_REPAIR_BROKER_RELAY_TOKEN?.trim();
    return token && /^[A-Za-z0-9_-]{43}$/u.test(token) && Buffer.from(token, 'base64url').toString('base64url') === token
        ? token : undefined;
}

export function readPrivateRepairBrokerEnrollment(
    input: Readonly<{ homeId: string; accountId: string; machineId: string }>,
    signal: AbortSignal,
) {
    return submitPrivateBrokerRequest(MACHINE_REPAIR_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1,
        { operation: 'read_public_enrollment', ...input }, MachineRepairBrokerPublicEnrollmentResultV1Schema, signal);
}
