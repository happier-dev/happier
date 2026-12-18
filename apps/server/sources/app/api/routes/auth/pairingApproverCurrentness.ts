import { auth } from '@/app/auth/auth';
import { isPairingPresentUserSignIn } from '@/app/api/utils/requirePresentUser';
import { acquireAccountSessionOwnerMetadataFenceInTx, AccountSessionOwnerMetadataFenceAccountNotFoundError } from '@/app/encryption/accountSessionOwnerMetadataFence';
import type { Tx } from '@/storage/inTx';

export async function admitPairingApproverInTx(tx: Tx, request: Parameters<typeof isPairingPresentUserSignIn>[0] & Readonly<{
    userId: string;
    authTokenEpoch?: number;
    authSignInId?: string;
    authLegacySignIn?: true;
}>): Promise<"admitted" | "invalid_token" | "present_user_required"> {
    try {
        await acquireAccountSessionOwnerMetadataFenceInTx(tx, request.userId, 'content');
    } catch (error) {
        if (error instanceof AccountSessionOwnerMetadataFenceAccountNotFoundError) return "invalid_token";
        throw error;
    }
    const current = await auth.isSignedCredentialCurrent(tx, {
        accountId: request.userId, tokenEpoch: request.authTokenEpoch,
        signInId: request.authSignInId, legacySignIn: request.authLegacySignIn,
    });
    if (!current) return "invalid_token";
    return isPairingPresentUserSignIn(request, current.signIn?.machineId, current.signIn?.machineDriveReach)
        ? "admitted"
        : "present_user_required";
}
