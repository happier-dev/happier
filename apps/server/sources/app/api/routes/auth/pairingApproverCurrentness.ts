import { auth } from '@/app/auth/auth';
import { acquireAccountSessionOwnerMetadataFenceInTx, AccountSessionOwnerMetadataFenceAccountNotFoundError } from '@/app/encryption/accountSessionOwnerMetadataFence';
import type { Tx } from '@/storage/inTx';

export async function admitPairingApproverInTx(tx: Tx, request: Readonly<{
    userId: string;
    authTokenEpoch?: number;
    authSignInId?: string;
    authLegacySignIn?: true;
}>): Promise<boolean> {
    try {
        await acquireAccountSessionOwnerMetadataFenceInTx(tx, request.userId, 'exclusive');
    } catch (error) {
        if (error instanceof AccountSessionOwnerMetadataFenceAccountNotFoundError) return false;
        throw error;
    }
    return Boolean(await auth.isSignedCredentialCurrent(tx, {
        accountId: request.userId, tokenEpoch: request.authTokenEpoch,
        signInId: request.authSignInId, legacySignIn: request.authLegacySignIn,
    }));
}
