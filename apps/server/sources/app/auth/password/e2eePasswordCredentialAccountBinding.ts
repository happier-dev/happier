import { decodePasswordCredentialFieldV1, type E2eeAccountPasswordCredentialV1, type PasswordWrappedRecoverySecret } from '@happier-dev/protocol/auth/accountPasswordCredential';
import * as privacyKit from "privacy-kit";
import type { Tx } from '@/storage/inTx';

export async function isCurrentE2eePasswordEnvelopeBindingInTx(tx: Tx, input: Readonly<{
    accountId: string;
    publicKey: string | null;
    envelope: PasswordWrappedRecoverySecret;
}>): Promise<boolean> {
    if (!isE2eePasswordEnvelopeBoundToAccount(input.envelope, input.publicKey)) return false;
    const { envelope } = input;
    if (envelope.v === 1) {
        const account = await tx.account.findUnique({
            where: { id: input.accountId }, select: { pqRecoveryRotationProofV1: true },
        });
        return account?.pqRecoveryRotationProofV1 === null;
    }
    const { readCurrentAccountPqBindingInTx } = await import('@/app/encryption/accountContentKeyAdmission');
    const current = await readCurrentAccountPqBindingInTx(tx, input.accountId);
    return current?.binding.v === 2 && envelope.homeId === current.binding.homeId
        && envelope.accountId === current.binding.accountId
        && envelope.accountSigningPublicKey === current.binding.ed25519Pk
        && envelope.mlDsa65Pk === current.binding.mlDsa65Pk;
}


/** An E2EE password envelope must wrap the secret for its owning Account identity. */
export function isE2eePasswordEnvelopeBoundToAccount(
    envelope: PasswordWrappedRecoverySecret,
    accountPublicKey: string | null,
): boolean {
    if (!accountPublicKey) return false;
    return privacyKit.encodeHex(new Uint8Array(decodePasswordCredentialFieldV1(
        envelope.accountSigningPublicKey,
    ))).toLowerCase() === accountPublicKey.toLowerCase();
}

export function isE2eePasswordCredentialBoundToAccount(
    credential: E2eeAccountPasswordCredentialV1,
    accountPublicKey: string | null,
): boolean {
    return isE2eePasswordEnvelopeBoundToAccount(credential.envelope, accountPublicKey);
}
