import { usesAccountScopedV2Writes } from '@happier-dev/protocol/crypto/accountScopedCipher';
import {
    ACCOUNT_SCOPED_BLOB_V2_PREFIX,
    ACCOUNT_SCOPED_RAW_KV_KIND_BYTE,
    getAccountScopedBlobKindByte,
    readAccountScopedCiphertextKindByte,
    type AccountScopedBlobKind,
} from '@happier-dev/protocol/crypto/accountScopedCipherEnvelope';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';

import type { Tx } from '@/storage/inTx';

import { accountEncryptionCurrentnessSelect, projectAccountEncryptionCurrentnessFromRow } from './accountEncryptionCurrentness';
import type { ReadyAccountEncryptionTransitionFence } from './accountEncryptionTransition';

export type AccountScopedWritePolicyChanged = Readonly<{
    status: 'account_scoped_write_policy_changed';
    currentness: AccountEncryptionCurrentnessResponse;
}>;

export class AccountScopedWritePolicyChangedError extends Error {
    readonly code = 'account_scoped_write_policy_changed' as const;

    constructor(readonly currentness: AccountEncryptionCurrentnessResponse) {
        super('Account-scoped ciphertext does not match the current write policy');
        this.name = 'AccountScopedWritePolicyChangedError';
    }
}

/** Runs under the Account admission fence held by the mutation owner. Historical reads never use it. */
export async function readAccountScopedWritePolicyRejectionInTx(
    tx: Tx,
    accountId: string,
    fence: ReadyAccountEncryptionTransitionFence,
    write: Readonly<{ kind: AccountScopedBlobKind | 'raw_kv'; ciphertext: string }>,
): Promise<AccountScopedWritePolicyChanged | null> {
    fence.assertOwner(tx, accountId);
    if (fence.account.currentness.encryptionMode !== 'e2ee') return null;
    const requiresV2 = usesAccountScopedV2Writes(fence.account);
    const hasV2Prefix = write.ciphertext.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX);
    if (!requiresV2 && !hasV2Prefix) return null;
    if (requiresV2 && hasV2Prefix) {
        const kindByte = write.kind === 'raw_kv' ? ACCOUNT_SCOPED_RAW_KV_KIND_BYTE : getAccountScopedBlobKindByte(write.kind);
        if (readAccountScopedCiphertextKindByte(write.ciphertext, 'canonical') === kindByte) return null;
    }
    const account = await tx.account.findUniqueOrThrow({
        where: { id: accountId }, select: accountEncryptionCurrentnessSelect,
    });
    const currentness = projectAccountEncryptionCurrentnessFromRow(account);
    if (!currentness) throw new Error('Account encryption currentness changed under admission fence');
    return { status: 'account_scoped_write_policy_changed', currentness };
}
