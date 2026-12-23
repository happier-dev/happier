import type { AccountErasureRepairCleanupV1 } from '@happier-dev/protocol/auth/accountErasureReview';
import {
    MACHINE_REPAIR_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1,
    MachineRepairBrokerAccountWithdrawalResultV1Schema,
    MachineRepairBrokerPublicEnrollmentResultV1Schema,
} from '@happier-dev/protocol/machines/managed/repairBrokerV1';

import { submitPrivateBrokerRequest } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { warn } from '@/utils/logging/log';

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

/**
 * Which of the Account's servers may still hold a Repair key, read from the Broker for each one. The installed app
 * withdraws these with its own signature before erasure; a Machine the Broker did not answer for is `unknown`.
 */
export async function readAccountRepairCleanup(
    input: Readonly<{ accountId: string; machineIds: readonly string[]; env: NodeJS.ProcessEnv; signal: AbortSignal }>,
): Promise<AccountErasureRepairCleanupV1 | undefined> {
    if (!readPrivateRepairBrokerRelayToken(input.env)) return undefined;
    const homeId = await readCurrentServerIdentityId(input.env);
    if (!homeId) return undefined;
    const machines = await Promise.all(input.machineIds.map(async machineId => {
        const result = await readPrivateRepairBrokerEnrollment({ homeId, accountId: input.accountId, machineId }, input.signal);
        const state = !('kind' in result) ? 'unknown' as const
            : result.kind === 'withdrawn' ? result.remoteCleanup.kind === 'pending' ? 'cleanup_pending' as const : null
                : result.kind === 'not_enrolled' ? null : result.kind;
        return state ? [{ machineId, state }] : [];
    }));
    return { machines: machines.flat() };
}

export async function withdrawPrivateRepairBrokerAccount(accountId: string, env: NodeJS.ProcessEnv): Promise<boolean> {
    if (!readPrivateRepairBrokerRelayToken(env)) return false;
    const homeId = await readCurrentServerIdentityId(env);
    if (!homeId) return false;
    const result = await submitPrivateBrokerRequest(MACHINE_REPAIR_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1,
        { operation: 'withdraw_account', homeId, accountId }, MachineRepairBrokerAccountWithdrawalResultV1Schema,
        new AbortController().signal, env);
    if ('ok' in result) return false;
    if (result.pending > 0) {
        warn({ module: 'private-repair-broker', pending: result.pending }, 'Withdrawn Repair bindings await guest key removal');
    }
    return true;
}
