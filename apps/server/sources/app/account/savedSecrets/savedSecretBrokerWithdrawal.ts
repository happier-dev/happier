import type { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { z } from 'zod/mini';
import { BROKER_WITHDRAW_ENTRY_PATH_V1, BrokerWithdrawalReceiptV1Schema, type SignedBrokerWithdrawalV1 } from '@happier-dev/protocol/broker/brokerJobV1';

import { submitPrivateBrokerRequestWithStatus } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { brokerFailure, brokerUnavailable } from '@/app/deployments/privateBroker/runPrivateBrokerOperation';

export type SavedSecretBrokerWithdrawal = Readonly<{
    brokerWithdrawal?: SignedBrokerWithdrawalV1;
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
    resourceId: string;
    entryDigest?: string;
    replacementEntryDigest?: string;
    removeWithoutBrokerWithdrawal?: true;
}>) {
    const { entryDigest, brokerWithdrawal: withdrawal, removeWithoutBrokerWithdrawal } = input;
    if (!withdrawal) {
        readSavedSecretBrokerWithdrawalRefusal(entryDigest, null, removeWithoutBrokerWithdrawal);
        return null;
    }
    const { request } = withdrawal;
    if (!request.answerKey) throw new SavedSecretBrokerWithdrawalRefused(403, brokerFailure('client_update_required'));
    if (!entryDigest || removeWithoutBrokerWithdrawal || request.accountId !== input.accountId
        || request.savedSecret?.savedSecret !== input.resourceId || request.entryDigest !== entryDigest
        || request.replacementEntryDigest !== input.replacementEntryDigest) {
        throw new SavedSecretBrokerWithdrawalRefused(403, brokerFailure('broker_signer_unavailable'));
    }
    const { status, body } = await submitPrivateBrokerRequestWithStatus(BROKER_WITHDRAW_ENTRY_PATH_V1, withdrawal,
        BrokerWithdrawalReceiptV1Schema, input.brokerWithdrawalSignal ?? new AbortController().signal);
    if (!body.ok) {
        throw new SavedSecretBrokerWithdrawalRefused(status === 403 || status === 409 ? status : 503, body);
    }
    if (status !== 200 || body.entryDigest !== entryDigest) {
        throw new SavedSecretBrokerWithdrawalRefused(503, brokerUnavailable());
    }
    return body;
}
