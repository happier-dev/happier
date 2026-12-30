import type { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { z } from 'zod/mini';
import { BROKER_JOBS_PATH_V1, type BrokerJobV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { BrokerSavedSecretWithdrawalSuccessV1Schema, readBrokerSavedSecretWithdrawalV1 } from '@happier-dev/protocol/broker/brokerSavedSecretWithdrawalV1';

import { submitPrivateBrokerRequestWithStatus } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { brokerFailure, brokerUnavailable } from '@/app/deployments/privateBroker/runPrivateBrokerOperation';

export type SavedSecretBrokerWithdrawal = Readonly<{
    brokerWithdrawal?: BrokerJobV1;
    brokerWithdrawalSignal?: AbortSignal;
}>;

export class SavedSecretBrokerWithdrawalRefused extends Error {
    constructor(readonly status: 403 | 409 | 503, readonly failure: z.output<typeof ActionExecuteFailureSchema>) {
        super(failure.errorCode);
    }
}

/** Recheck the Broker acknowledgement against the same held entry in the Home write. */
export function readSavedSecretBrokerWithdrawalRefusal(
    entryDigest: string | undefined,
    acknowledgedDigest: string | null | undefined,
    removeWithoutBrokerWithdrawal?: true,
): 'forbidden' | 'resource_changed' | null {
    if (acknowledgedDigest) return acknowledgedDigest === entryDigest ? null : 'resource_changed';
    if (!entryDigest || removeWithoutBrokerWithdrawal) return null;
    if (acknowledgedDigest === undefined) return 'forbidden';
    throw new SavedSecretBrokerWithdrawalRefused(403, brokerFailure('broker_signer_unavailable'));
}

/** The Home finishes its admission transaction before asking the Broker to end the entry. */
export async function settleSavedSecretBrokerWithdrawal(input: SavedSecretBrokerWithdrawal & Readonly<{
    accountId: string;
    entryDigest?: string;
    replacementEntryDigest?: string;
    removeWithoutBrokerWithdrawal?: true;
}>) {
    const { entryDigest, brokerWithdrawal: job, removeWithoutBrokerWithdrawal } = input;
    if (!job) {
        readSavedSecretBrokerWithdrawalRefusal(entryDigest, null, removeWithoutBrokerWithdrawal);
        return null;
    }
    const { requester, entries } = job.press.request;
    const withdrawal = readBrokerSavedSecretWithdrawalV1(job);
    if (!entryDigest || removeWithoutBrokerWithdrawal || requester.accountId !== input.accountId
        || !withdrawal || entries.length !== 1 || entries[0]?.entryDigest !== entryDigest
        || (withdrawal.replacementEntryDigest !== undefined && withdrawal.replacementEntryDigest !== input.replacementEntryDigest)) {
        throw new SavedSecretBrokerWithdrawalRefused(403, brokerFailure('broker_signer_unavailable'));
    }
    const { status, body } = await submitPrivateBrokerRequestWithStatus(BROKER_JOBS_PATH_V1, job,
        BrokerSavedSecretWithdrawalSuccessV1Schema, input.brokerWithdrawalSignal ?? new AbortController().signal);
    if (!body.ok) {
        throw new SavedSecretBrokerWithdrawalRefused(status === 403 || status === 409 ? status : 503, body);
    }
    if (status !== 200 || body.result.entryDigest !== entryDigest) {
        throw new SavedSecretBrokerWithdrawalRefused(503, brokerUnavailable());
    }
    return entryDigest;
}
