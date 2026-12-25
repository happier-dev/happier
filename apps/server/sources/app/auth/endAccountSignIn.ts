import { eventRouter } from "@/app/events/eventRouter";
import { completeAccountContentRootUpgradeInTx } from "@/app/encryption/completeAccountContentRootUpgrade";
import { acquireAccountSessionOwnerMetadataFenceInTx } from "@/app/encryption/accountSessionOwnerMetadataFence";
import { inTx, type Tx } from "@/storage/inTx";
import { revokeAccountSignInInTx } from "./accountSignIns";

/** Ends the one sign-in of this Account that `select` still names inside the transaction, with its open connections. */
export async function endAccountSignIn(accountId: string, select: (tx: Tx) => Promise<string | null>): Promise<boolean> {
    const endedId = await inTx(async tx => {
        await acquireAccountSessionOwnerMetadataFenceInTx(tx, accountId, "exclusive");
        const signInId = await select(tx);
        if (signInId === null || !await revokeAccountSignInInTx(tx, accountId, signInId)) return null;
        await completeAccountContentRootUpgradeInTx(tx, accountId);
        return signInId;
    });
    if (endedId !== null) eventRouter.disconnectSignInSockets(accountId, endedId);
    return endedId !== null;
}
