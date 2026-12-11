import { admitAccountWritePolicy, type AdmittedAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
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
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from './accountEncryptionMode';
import type { ReadyAccountEncryptionTransitionFence } from './accountEncryptionTransition';
import { acquireAccountSessionOwnerMetadataFenceInTx } from './accountSessionOwnerMetadataFence';

export type AccountScopedWrite = Readonly<{ kind: AccountScopedBlobKind | 'raw_kv'; ciphertext: string }>;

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

function matchesWriteRule(policy: AdmittedAccountWritePolicy, write: AccountScopedWrite): boolean {
    const hasV2Prefix = write.ciphertext.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX);
    if (policy.writeRule === 'predecessor') return !hasV2Prefix;
    const kindByte = write.kind === 'raw_kv' ? ACCOUNT_SCOPED_RAW_KV_KIND_BYTE : getAccountScopedBlobKindByte(write.kind);
    return hasV2Prefix && readAccountScopedCiphertextKindByte(write.ciphertext, 'canonical') === kindByte;
}

function admitsWrites(mode: 'plain' | 'e2ee', accountScopedWriteV2At: number | null, writes: readonly AccountScopedWrite[]): boolean {
    if (mode === 'plain') return true;
    const policy = admitAccountWritePolicy({ mode, accountScopedWriteV2At });
    return writes.every(write => matchesWriteRule(policy, write));
}

/** Use a row projection already observed under the Account admission fence in this transaction. */
export function areAccountScopedWritesAllowedForFencedRow(
    account: Readonly<{ encryptionMode: unknown; accountScopedWriteV2At: Date | null }>,
    writes: readonly AccountScopedWrite[],
): boolean {
    const mode = resolveEffectiveAccountEncryptionModeFromAccountRow(account);
    return mode.status === 'ready' && admitsWrites(mode.mode, account.accountScopedWriteV2At?.getTime() ?? null, writes);
}

/** Use this when the caller can express a stale write through its own refusal contract. */
export function areAccountScopedWritesAllowedForFence(
    tx: Tx,
    accountId: string,
    fence: ReadyAccountEncryptionTransitionFence,
    writes: readonly AccountScopedWrite[],
): boolean {
    fence.assertOwner(tx, accountId);
    return admitsWrites(fence.account.currentness.encryptionMode, fence.account.accountScopedWriteV2At, writes);
}

type CurrentnessRow = Parameters<typeof projectAccountEncryptionCurrentnessFromRow>[0];

function rejectWrite(account: CurrentnessRow): AccountScopedWritePolicyChanged {
    const currentness = projectAccountEncryptionCurrentnessFromRow(account);
    if (!currentness) throw new Error('Account encryption currentness changed under admission fence');
    return { status: 'account_scoped_write_policy_changed', currentness };
}

async function readRejectionInTx(tx: Tx, accountId: string): Promise<AccountScopedWritePolicyChanged> {
    return rejectWrite(await tx.account.findUniqueOrThrow({ where: { id: accountId }, select: accountEncryptionCurrentnessSelect }));
}

/** Runs under the Account admission fence held by the mutation owner. Historical reads never use it. */
export async function readAccountScopedWritePolicyRejectionInTx(
    tx: Tx,
    accountId: string,
    fence: ReadyAccountEncryptionTransitionFence,
    write: AccountScopedWrite,
): Promise<AccountScopedWritePolicyChanged | null> {
    return await readAccountScopedWritesRejectionInTx(tx, accountId, [write], fence);
}

/** Use the same write rule when the mutation already admits Account access but has no transition observation. */
export async function readAccountScopedWritesRejectionInTx(
    tx: Tx,
    accountId: string,
    writes: readonly AccountScopedWrite[],
    fence?: ReadyAccountEncryptionTransitionFence,
): Promise<AccountScopedWritePolicyChanged | null> {
    return await readAccountScopedAdmissionInTx(tx, accountId, writes, fence);
}

/** Account conversion checks replaced records in the target mode, preserving the Account's retained stamp. */
export async function readAccountScopedTargetWritesRejectionInTx(
    tx: Tx,
    accountId: string,
    targetMode: 'plain' | 'e2ee',
    writes: readonly AccountScopedWrite[],
    fence?: ReadyAccountEncryptionTransitionFence,
): Promise<AccountScopedWritePolicyChanged | null> {
    return await readAccountScopedAdmissionInTx(tx, accountId, writes, fence, targetMode);
}

async function readAccountScopedAdmissionInTx(
    tx: Tx,
    accountId: string,
    writes: readonly AccountScopedWrite[],
    fence?: ReadyAccountEncryptionTransitionFence,
    targetMode?: 'plain' | 'e2ee',
): Promise<AccountScopedWritePolicyChanged | null> {
    fence?.assertOwner(tx, accountId);
    if (writes.length === 0) return null;
    if (fence) {
        const { currentness: { encryptionMode: mode }, accountScopedWriteV2At } = fence.account;
        if (admitsWrites(targetMode ?? mode, accountScopedWriteV2At, writes)) return null;
        return await readRejectionInTx(tx, accountId);
    }
    await acquireAccountSessionOwnerMetadataFenceInTx(tx, accountId, 'content');
    const account = await tx.account.findUniqueOrThrow({ where: { id: accountId }, select: accountEncryptionCurrentnessSelect });
    const admission = { ...account, encryptionMode: targetMode ?? account.encryptionMode };
    return areAccountScopedWritesAllowedForFencedRow(admission, writes) ? null : rejectWrite(account);
}
