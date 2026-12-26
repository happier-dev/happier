import { eventRouter } from "@/app/events/eventRouter";
import { completeAccountContentRootUpgradeInTx } from "@/app/encryption/completeAccountContentRootUpgrade";
import { acquireAccountSessionOwnerMetadataFenceInTx } from "@/app/encryption/accountSessionOwnerMetadataFence";
import { inTx, type Tx } from "@/storage/inTx";
import { clearRequesterSignInRenewalInTx } from '@/app/session/secretGrants/requesterSignInRenewal';
import { readSignedInOtherComputerIdInTx, revokeAccountSignInInTx } from "./accountSignIns";

/** Ends the one sign-in of this Account that `select` still names inside the transaction, with its open connections. */
export async function endAccountSignIn(accountId: string, select: (tx: Tx) => Promise<string | null>,
    options?: Readonly<{ accessWithdrawal: true }>): Promise<boolean> {
    const endedId = await inTx(async tx => {
        await acquireAccountSessionOwnerMetadataFenceInTx(tx, accountId, "exclusive");
        const signInId = await select(tx);
        if (signInId === null) return null;
        const machineId = options?.accessWithdrawal ? null : await readSignedInOtherComputerIdInTx(tx, accountId, signInId);
        if (!await revokeAccountSignInInTx(tx, accountId, signInId)) return null;
        if (machineId) await clearRequesterSignInRenewalInTx(tx, new Map([[accountId, [machineId]]]));
        await completeAccountContentRootUpgradeInTx(tx, accountId);
        return signInId;
    });
    if (endedId !== null) eventRouter.disconnectSignInSockets(accountId, endedId);
    return endedId !== null;
}
