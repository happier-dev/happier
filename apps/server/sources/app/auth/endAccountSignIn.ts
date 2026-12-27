import { eventRouter } from "@/app/events/eventRouter";
import { completeAccountContentRootUpgradeInTx } from "@/app/encryption/completeAccountContentRootUpgrade";
import { acquireAccountSessionOwnerMetadataFenceInTx } from "@/app/encryption/accountSessionOwnerMetadataFence";
import { inTx, type Tx } from "@/storage/inTx";
import { clearRequesterSignInRenewalInTx } from '@/app/session/secretGrants/requesterSignInRenewal';
import { readSignedInOtherComputerIdInTx, restrictOtherComputerSignInInTx,
    revokeAccountSignInInTx, revokeOtherComputerSignInsInTx } from "./accountSignIns";

type SignInEnd = string | Readonly<{ machineId: string; retainRestrictedSignInId?: string }>;

/** Ending an other-computer sign-in ends all of the Account's sign-in scopes on that computer. */
export async function endAccountSignIn(accountId: string, select: (tx: Tx) => Promise<SignInEnd | null>): Promise<boolean> {
    const endedIds = await inTx(async tx => {
        await acquireAccountSessionOwnerMetadataFenceInTx(tx, accountId, "exclusive");
        const ending = await select(tx);
        if (ending === null) return [];
        const machineId = typeof ending === "string"
            ? await readSignedInOtherComputerIdInTx(tx, accountId, ending) : ending.machineId;
        const narrowed = typeof ending === "object" ? ending.retainRestrictedSignInId : undefined;
        if (narrowed && machineId) {
            if (!await restrictOtherComputerSignInInTx(tx, accountId, machineId, narrowed)) return [];
            await completeAccountContentRootUpgradeInTx(tx, accountId);
            return [narrowed];
        }
        const revoked = machineId ? await revokeOtherComputerSignInsInTx(tx, accountId, machineId)
            : typeof ending === "string" && await revokeAccountSignInInTx(tx, accountId, ending) ? [ending] : [];
        if (revoked.length === 0) return revoked;
        if (machineId && typeof ending === "string") {
            await clearRequesterSignInRenewalInTx(tx, new Map([[accountId, [machineId]]]));
        }
        await completeAccountContentRootUpgradeInTx(tx, accountId);
        return revoked;
    });
    for (const id of endedIds) eventRouter.disconnectSignInSockets(accountId, id);
    return endedIds.length > 0;
}
