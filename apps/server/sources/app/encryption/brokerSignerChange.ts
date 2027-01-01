import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    BROKER_ENTRIES_PATH_V1, BROKER_SIGNER_CHANGE_UNDELIVERED_V1, BrokerSignerChangeSuccessV1Schema, SignedBrokerSignerChangeV1Schema,
    type BrokerSignerChangeDeliveryV1, type SignedBrokerSignerChangeV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import { decodePlainBrokerSigningPublicKeyV1 } from '@happier-dev/protocol/broker/plainBrokerSigningDirectoryV1';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { z } from 'zod/mini';

import { isPrivateDeploymentBrokerConfigured, submitPrivateBrokerRequestWithStatus } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { carryTeamBrokerPermissionsInTx } from '@/app/teams/credentials/privateBrokerRecipient';
import { db } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { getActivePrismaRuntime } from '@/storage/prisma';

import { acquireAccountSessionOwnerMetadataFenceInTx } from './accountSessionOwnerMetadataFence';

/** Changes the Broker hasn't decided yet, in the order the keys replaced each other. Normally there is one; null when there is none. */
const undeliveredChanges = z.array(SignedBrokerSignerChangeV1Schema);
const readUndelivered = (stored: unknown) => stored === null ? [] : undeliveredChanges.parse(stored);

/** Rolls the whole switch back. */
export class BrokerSignerChangeRefusedError extends Error {
    constructor(readonly reason: typeof BROKER_SIGNER_CHANGE_UNDELIVERED_V1 | 'invalid') {
        super(`Signer change refused: ${reason}`);
        this.name = 'BrokerSignerChangeRefusedError';
    }
}

export function readConfirmedBrokerPermissions(change: SignedBrokerSignerChangeV1 | undefined): ReadonlySet<string> | undefined {
    return change && new Set(change.statement.confirmed);
}

/**
 * The switch stores the change with the next signing key, in one transaction under the exclusive Account fence.
 * A new recovery key signs every later sign-in out, so the App could not send the change again.
 * The Broker alone judges the former key's signature. The Home checks that the change names the key this switch commits.
 */
export async function adoptBrokerSignerChangeInTx(tx: Tx, { accountId, change, toPlain, follows }: Readonly<{
    accountId: string; change: SignedBrokerSignerChangeV1 | undefined;
    /** Encryption was turned off: the change itself names the key that this device made for the Plain Account. */
    toPlain?: boolean;
    /** A new recovery key may come while an earlier change still waits. The Broker gets both, one after the other. */
    follows?: boolean;
}>): Promise<void> {
    const account = await tx.account.findUniqueOrThrow({ where: { id: accountId },
        select: { pqSigningPublicKey: true, brokerSignerChange: true } });
    const waiting = readUndelivered(account.brokerSignerChange);
    // On a Home whose private service was taken away nothing can be delivered. The changes stay, so they still end the
    // former keys there if the same service comes back.
    if (waiting.length && !(follows && change) && isPrivateDeploymentBrokerConfigured()) throw new BrokerSignerChangeRefusedError(BROKER_SIGNER_CHANGE_UNDELIVERED_V1);
    if (!change) return;
    const { statement } = change;
    const next = decodePlainBrokerSigningPublicKeyV1(statement.nextSigningPublicKey);
    const committed = account.pqSigningPublicKey && encodeBase64(account.pqSigningPublicKey, 'base64url');
    if (!next || statement.accountId !== accountId || statement.homeId !== await readCurrentServerIdentityId(process.env, tx)
        || (!toPlain && statement.nextSigningPublicKey !== committed)) {
        throw new BrokerSignerChangeRefusedError('invalid');
    }
    await tx.account.update({ where: { id: accountId }, data: {
        brokerSignerChange: [...waiting, change],
        ...(toPlain ? { plainBrokerSigningPublicKey: decodeBase64(statement.nextSigningPublicKey, 'base64url') } : {}),
    }, select: { id: true } });
    await carryTeamBrokerPermissionsInTx(tx, change);
}

/** Codes of a Broker that could not be asked, or that answered without deciding. The change stays and is sent again. */
const undecided = new Set(['broker_operation_unavailable', 'broker_operation_outcome_uncertain']);

/**
 * Sends the stored changes in order. Each needs what the one before hands over, so the first that stays undecided stops the
 * rest, and the first refusal ends the rest with it.
 * The answer is that of the last one sent. `sent` is the change of a switch whose answer was lost after the Broker had
 * accepted it: the same statement again returns the same answer.
 */
export async function deliverBrokerSignerChange(accountId: string, signal: AbortSignal, sent?: SignedBrokerSignerChangeV1): Promise<Readonly<{
    delivery: BrokerSignerChangeDeliveryV1;
    response: Awaited<ReturnType<typeof submitPrivateBrokerRequestWithStatus<typeof BrokerSignerChangeSuccessV1Schema>>>;
}> | null> {
    const account = await db.account.findUnique({ where: { id: accountId }, select: { brokerSignerChange: true } });
    const stored = readUndelivered(account?.brokerSignerChange ?? null);
    let last: Awaited<ReturnType<typeof deliverBrokerSignerChange>> = null;
    for (const change of stored.length || !sent ? stored : [sent]) {
        const response = await submitPrivateBrokerRequestWithStatus(
            BROKER_ENTRIES_PATH_V1, { signerChange: change }, BrokerSignerChangeSuccessV1Schema, signal,
        );
        const failure = ActionExecuteFailureSchema.safeParse(response.body);
        if (failure.success && undecided.has(failure.data.errorCode)) return { delivery: { status: 'undelivered' }, response };
        if (stored.length) await inTx(tx => removeDecidedInTx(tx, accountId, change, failure.success));
        if (failure.success) return { delivery: { status: 'refused', reason: failure.data.errorCode }, response };
        last = { delivery: { status: 'delivered', reconnect: BrokerSignerChangeSuccessV1Schema.parse(response.body).reconnect }, response };
    }
    return last;
}

/** A new recovery key may have stored a later change while this one was on its way. */
async function removeDecidedInTx(tx: Tx, accountId: string, change: SignedBrokerSignerChangeV1, refused: boolean): Promise<void> {
    await acquireAccountSessionOwnerMetadataFenceInTx(tx, accountId, 'exclusive');
    const account = await tx.account.findUniqueOrThrow({ where: { id: accountId }, select: { brokerSignerChange: true } });
    const decided = createCanonicalJsonSigningInput(change.statement);
    const waiting = readUndelivered(account.brokerSignerChange);
    const at = waiting.findIndex(({ statement }) => createCanonicalJsonSigningInput(statement) === decided);
    if (at < 0) return;
    const left = refused ? waiting.slice(0, at) : waiting.toSpliced(at, 1);
    await tx.account.update({ where: { id: accountId }, data: { brokerSignerChange: left.length ? left : getActivePrismaRuntime().DbNull },
        select: { id: true } });
}
